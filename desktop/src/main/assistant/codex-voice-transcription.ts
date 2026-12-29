import { randomBytes } from 'node:crypto'
import { VOICE_RECORDING_MAX_DURATION_MS, VOICE_RECORDING_MAX_AUDIO_BYTES } from '../../shared/assistant/voice-recording-limits'
import { splitVoiceWav } from './voice-wav-chunks'
import type {
    AssistantTranscribeVoiceInput,
    AssistantVoiceTranscriptionState
} from '../../shared/assistant/contracts'
import { getSharedProviderWorkerClient } from '../setup/provider-worker-client'

import { CHATGPT_VOICE_DISABLED, chatGptVoiceAccess } from './voice/chatgpt-voice-access'

export const CODEX_VOICE_TRANSCRIPTION_URL = 'https://chatgpt.com/backend-api/transcribe'
export const CODEX_VOICE_SAMPLE_RATE_HZ = 24_000
export const CODEX_VOICE_MAX_DURATION_MS = VOICE_RECORDING_MAX_DURATION_MS
export const CODEX_VOICE_MAX_AUDIO_BYTES = VOICE_RECORDING_MAX_AUDIO_BYTES

const CODEX_VOICE_MAX_MULTIPART_BYTES = 10 * 1024 * 1024 + 64 * 1024
const CODEX_VOICE_MAX_RESPONSE_BYTES = 1024 * 1024
const CODEX_VOICE_MAX_TRANSCRIPT_CHARS = 100_000
const CODEX_VOICE_REQUEST_TIMEOUT_MS = 30_000
const CODEX_VOICE_MAX_CONCURRENT_REQUESTS = 2
const BASE64_MAX_LENGTH = Math.ceil(CODEX_VOICE_MAX_AUDIO_BYTES / 3) * 4

type CodexVoiceCredentials = {
    accessToken: string
    accountId: string
}

type CodexVoiceRequest = {
    audio: Buffer
    accessToken: string
    accountId: string
    endpoint?: string
    fetchImpl?: typeof fetch
    signal?: AbortSignal
}

type CodexVoiceDependencies = {
    resolveCredentials: (refresh: boolean) => Promise<CodexVoiceCredentials>
    requestTranscription: (request: CodexVoiceRequest) => Promise<Response>
}

class CodexVoiceAuthError extends Error {
    constructor(readonly kind: 'signed-out' | 'unavailable', message: string) {
        super(message)
        this.name = 'CodexVoiceAuthError'
    }
}

let activeTranscriptionRequests = 0

function asRecord(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : null
}

function readNonEmptyString(value: unknown): string | null {
    const normalized = typeof value === 'string' ? value.trim() : ''
    return normalized || null
}

async function readCodexVoiceCredentials(): Promise<CodexVoiceCredentials> {
    try {
        // Loading Pi auth and OAuth modules can be expensive on a cold Windows
        // profile. Keep that dependency graph in the shared auth worker so a
        // transcription request cannot block Electron's main event loop.
        const auth = await getSharedProviderWorkerClient().account.resolveChatGptAccountAuth()
        const accessToken = readNonEmptyString(auth?.accessToken)
        const accountId = readNonEmptyString(auth?.accountId)
        if (!accessToken || !accountId) {
            throw new CodexVoiceAuthError('signed-out', 'Connect your ChatGPT account through Zyra to use ChatGPT transcription.')
        }
        return { accessToken, accountId }
    } catch (error) {
        if (error instanceof CodexVoiceAuthError) throw error
        throw new CodexVoiceAuthError('unavailable', 'Zyra could not read the ChatGPT account connected through Zyra.')
    }
}

async function refreshCodexVoiceCredentials(): Promise<CodexVoiceCredentials> {
    try {
        return await readCodexVoiceCredentials()
    } catch {
        throw new CodexVoiceAuthError('signed-out', 'Zyra could not refresh the connected ChatGPT account. Reconnect it through Zyra and try again.')
    }
}

export async function getCodexVoiceTranscriptionState(): Promise<AssistantVoiceTranscriptionState> {
    if (!chatGptVoiceAccess.enabled) return {
        provider: 'codex', status: 'unavailable', available: false, signedIn: false, message: CHATGPT_VOICE_DISABLED
    }
    try {
        await readCodexVoiceCredentials()
        return {
            provider: 'codex',
            status: 'ready',
            available: true,
            signedIn: true,
            message: 'Ready to transcribe with the ChatGPT account connected through Zyra.'
        }
    } catch (error) {
        if (error instanceof CodexVoiceAuthError) {
            return {
                provider: 'codex',
                status: error.kind,
                available: error.kind === 'signed-out',
                signedIn: false,
                message: error.message
            }
        }
        return {
            provider: 'codex',
            status: 'unavailable',
            available: false,
            signedIn: false,
            message: 'ChatGPT transcription is unavailable right now.'
        }
    }
}

function normalizeVoiceBase64(value: unknown): string {
    if (typeof value !== 'string' || value.length === 0 || value.length > BASE64_MAX_LENGTH + 1024) {
        throw new Error('The recorded audio could not be decoded.')
    }
    const normalized = value.trim().replace(/\s+/g, '')
    if (!normalized || normalized.length > BASE64_MAX_LENGTH || !/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
        throw new Error('The recorded audio could not be decoded.')
    }
    return normalized
}

function validateWav(audio: Buffer, claimedDurationMs: number): void {
    if (audio.length < 44
        || audio.toString('ascii', 0, 4) !== 'RIFF'
        || audio.toString('ascii', 8, 12) !== 'WAVE'
        || audio.readUInt32LE(4) !== audio.length - 8) {
        throw new Error('The recorded audio is not a valid WAV file.')
    }

    let offset = 12
    let formatFound = false
    let dataBytes = 0
    while (offset + 8 <= audio.length) {
        const chunkId = audio.toString('ascii', offset, offset + 4)
        const chunkSize = audio.readUInt32LE(offset + 4)
        const chunkStart = offset + 8
        const chunkEnd = chunkStart + chunkSize
        if (chunkEnd > audio.length) {
            throw new Error('The recorded audio is not a valid WAV file.')
        }

        if (chunkId === 'fmt ') {
            if (chunkSize < 16
                || audio.readUInt16LE(chunkStart) !== 1
                || audio.readUInt16LE(chunkStart + 2) !== 1
                || audio.readUInt32LE(chunkStart + 4) !== CODEX_VOICE_SAMPLE_RATE_HZ
                || audio.readUInt32LE(chunkStart + 8) !== CODEX_VOICE_SAMPLE_RATE_HZ * 2
                || audio.readUInt16LE(chunkStart + 12) !== 2
                || audio.readUInt16LE(chunkStart + 14) !== 16) {
                throw new Error('Voice transcription requires 24 kHz mono 16-bit WAV audio.')
            }
            formatFound = true
        } else if (chunkId === 'data') {
            dataBytes += chunkSize
        }

        offset = chunkEnd + (chunkSize % 2)
    }

    if (!formatFound || dataBytes <= 0 || dataBytes % 2 !== 0) {
        throw new Error('The recorded audio is not a valid WAV file.')
    }

    const audioDurationMs = (dataBytes / (CODEX_VOICE_SAMPLE_RATE_HZ * 2)) * 1000
    if (audioDurationMs > CODEX_VOICE_MAX_DURATION_MS + 1) {
        throw new Error('Voice notes are limited to eight minutes.')
    }
    if (Math.abs(audioDurationMs - claimedDurationMs) > 2_000) {
        throw new Error('The recorded audio duration is invalid.')
    }
}

export function decodeCodexVoiceInput(input: AssistantTranscribeVoiceInput): Buffer {
    if (!input || typeof input !== 'object') {
        throw new Error('A voice recording is required.')
    }
    if (input.mimeType !== 'audio/wav') {
        throw new Error('Only WAV audio is supported for voice transcription.')
    }
    if (input.sampleRateHz !== CODEX_VOICE_SAMPLE_RATE_HZ) {
        throw new Error('Voice transcription requires 24 kHz mono WAV audio.')
    }
    if (!Number.isFinite(input.durationMs) || input.durationMs <= 0) {
        throw new Error('Voice notes must include a positive duration.')
    }
    if (input.durationMs > CODEX_VOICE_MAX_DURATION_MS) {
        throw new Error('Voice notes are limited to eight minutes.')
    }

    const normalizedBase64 = normalizeVoiceBase64(input.audioBase64)
    const audio = Buffer.from(normalizedBase64, 'base64')
    if (!audio.length || audio.length > CODEX_VOICE_MAX_AUDIO_BYTES || audio.toString('base64') !== normalizedBase64) {
        throw new Error(audio.length > CODEX_VOICE_MAX_AUDIO_BYTES
            ? 'The voice recording is too large.'
            : 'The recorded audio could not be decoded.')
    }
    validateWav(audio, input.durationMs)
    return audio
}

function assertAllowedTranscriptionUrl(value: string): string {
    let parsed: URL
    try {
        parsed = new URL(value)
    } catch {
        throw new Error('The ChatGPT transcription endpoint is invalid.')
    }
    const allowed = new URL(CODEX_VOICE_TRANSCRIPTION_URL)
    if (parsed.href !== allowed.href
        || parsed.username
        || parsed.password
        || parsed.search
        || parsed.hash) {
        throw new Error('The ChatGPT transcription endpoint is not allowed.')
    }
    return parsed.href
}

function encodeMultipartWav(audio: Buffer): { body: Buffer; contentType: string } {
    const boundary = `----zyra-voice-${randomBytes(16).toString('hex')}`
    const prefix = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
        'utf8'
    )
    const suffix = Buffer.from(
        `\r\n--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nwhisper-1\r\n--${boundary}--\r\n`,
        'utf8'
    )
    const body = Buffer.concat([prefix, audio, suffix])
    if (body.length > CODEX_VOICE_MAX_MULTIPART_BYTES) {
        throw new Error('Voice notes are limited to 10 MB.')
    }
    return {
        body,
        contentType: `multipart/form-data; boundary=${boundary}`
    }
}

async function fetchCodexVoiceFromDesktopSession(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    try {
        const { session } = await import('electron')
        return await session.defaultSession.fetch(input instanceof URL ? input.href : input, {
            ...init,
            credentials: 'include'
        })
    } catch (error) {
        // Electron's session transport can fail before an HTTP response is
        // available (notably on some proxy and Windows network setups). The
        // bearer token also works with Node's fetch, so retry that transport.
        if (init?.signal?.aborted) throw error
        return await fetch(input, init)
    }
}

export async function requestCodexVoiceTranscription(request: CodexVoiceRequest): Promise<Response> {
    request.signal?.throwIfAborted()
    const endpoint = assertAllowedTranscriptionUrl(request.endpoint || CODEX_VOICE_TRANSCRIPTION_URL)
    const multipart = encodeMultipartWav(request.audio)
    const controller = new AbortController()
    const cancel = () => controller.abort(request.signal?.reason)
    request.signal?.addEventListener('abort', cancel, { once: true })
    const requestBody = Uint8Array.from(multipart.body).buffer
    const timeout = setTimeout(() => controller.abort(), CODEX_VOICE_REQUEST_TIMEOUT_MS)
    const fetchImpl = request.fetchImpl || fetchCodexVoiceFromDesktopSession

    try {
        return await fetchImpl(endpoint, {
            method: 'POST',
            redirect: 'error',
            signal: controller.signal,
            headers: {
                Accept: 'application/json',
                Authorization: `Bearer ${request.accessToken}`,
                'ChatGPT-Account-Id': request.accountId,
                'Content-Type': multipart.contentType,
                'User-Agent': 'Zyra Desktop Voice Transcription',
                originator: 'zyra_desktop'
            },
            body: requestBody
        })
    } catch (error) {
        request.signal?.throwIfAborted()
        if (controller.signal.aborted) {
            throw new Error('Voice transcription timed out. Try again.')
        }
        throw new Error('Could not reach ChatGPT transcription. Check your connection and try again.')
    } finally {
        request.signal?.removeEventListener('abort', cancel)
        clearTimeout(timeout)
    }
}

async function readBoundedResponseText(response: Response, signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) {
        await response.body?.cancel().catch(() => undefined)
        signal.throwIfAborted()
    }
    const declaredLength = Number(response.headers.get('content-length') || 0)
    if (Number.isFinite(declaredLength) && declaredLength > CODEX_VOICE_MAX_RESPONSE_BYTES) {
        throw new Error('ChatGPT returned an invalid transcription response.')
    }
    if (!response.body) return ''

    const reader = response.body.getReader()
    const cancel = () => { void reader.cancel().catch(() => undefined) }
    signal?.addEventListener('abort', cancel, { once: true })
    const readBody = async () => {
        const chunks: Uint8Array[] = []
        let totalBytes = 0
        while (true) {
            const { done, value } = await reader.read()
            signal?.throwIfAborted()
            if (done) break
            if (!value) continue
            totalBytes += value.byteLength
            if (totalBytes > CODEX_VOICE_MAX_RESPONSE_BYTES) {
                await reader.cancel().catch(() => undefined)
                throw new Error('ChatGPT returned an invalid transcription response.')
            }
            chunks.push(value)
        }

        const body = new Uint8Array(totalBytes)
        let offset = 0
        for (const chunk of chunks) {
            body.set(chunk, offset)
            offset += chunk.byteLength
        }
        return new TextDecoder().decode(body)
    }

    let timeout: ReturnType<typeof setTimeout> | null = null
    try {
        return await Promise.race([
            readBody(),
            new Promise<string>((_resolve, reject) => {
                timeout = setTimeout(() => {
                    void reader.cancel().catch(() => undefined)
                    reject(new Error('Voice transcription timed out. Try again.'))
                }, CODEX_VOICE_REQUEST_TIMEOUT_MS)
            })
        ])
    } finally {
        signal?.removeEventListener('abort', cancel)
        if (timeout) clearTimeout(timeout)
    }
}

function readStatusError(response: Response): string {
    if (response.status === 401) {
        return 'Your ChatGPT login has expired. Reconnect ChatGPT through Zyra and try again.'
    }
    if (response.status === 403) {
        const browserChallenge = response.headers.get('cf-mitigated') === 'challenge'
            || response.headers.get('content-type')?.toLowerCase().includes('text/html')
        return browserChallenge
            ? 'ChatGPT blocked transcription with a browser check. Use Browser dictation or try again later.'
            : 'ChatGPT did not allow transcription for this account. Reconnect ChatGPT or use Browser dictation.'
    }
    if (response.status === 413) return 'Voice notes are limited to 10 MB.'
    if (response.status === 429) return 'ChatGPT transcription is busy or rate-limited. Try again shortly.'
    if (response.status >= 500) return 'ChatGPT transcription is temporarily unavailable. Try again shortly.'
    return `Voice transcription failed with status ${response.status}.`
}

class NoSpeechError extends Error {}

export async function transcribeCodexVoiceWithDependencies(
    input: AssistantTranscribeVoiceInput,
    dependencies: CodexVoiceDependencies,
    signal?: AbortSignal
): Promise<string> {
    signal?.throwIfAborted()
    const audio = decodeCodexVoiceInput(input)
    let credentials: CodexVoiceCredentials | null = null
    const chunkDependencies: CodexVoiceDependencies = {
        ...dependencies,
        resolveCredentials: async refresh => {
            if (!credentials || refresh) credentials = await dependencies.resolveCredentials(refresh)
            return credentials
        }
    }
    const texts: string[] = []
    let characters = 0
    for (const chunk of splitVoiceWav(audio)) {
        signal?.throwIfAborted()
        try {
            const text = await transcribeCodexVoiceChunk(chunk, chunkDependencies, signal)
            characters += text.length + (texts.length ? 1 : 0)
            if (characters > CODEX_VOICE_MAX_TRANSCRIPT_CHARS) throw new Error('ChatGPT returned an invalid transcription response.')
            texts.push(text)
        } catch (error) {
            // A quiet segment in a long note is not a failure of the recording.
            if (!(error instanceof NoSpeechError)) throw error
        }
    }
    if (!texts.length) throw new NoSpeechError('No speech was detected. Try a longer recording.')
    return texts.join(' ')
}

async function transcribeCodexVoiceChunk(
    audio: Buffer,
    dependencies: CodexVoiceDependencies,
    signal?: AbortSignal
): Promise<string> {
    signal?.throwIfAborted()
    let credentials = await dependencies.resolveCredentials(false)
    signal?.throwIfAborted()
    let response = await dependencies.requestTranscription({
        audio,
        accessToken: credentials.accessToken,
        accountId: credentials.accountId,
        ...(signal ? { signal } : {})
    })

    if (response.status === 401) {
        await response.body?.cancel().catch(() => undefined)
        credentials = await dependencies.resolveCredentials(true)
        signal?.throwIfAborted()
        response = await dependencies.requestTranscription({
            audio,
            accessToken: credentials.accessToken,
            accountId: credentials.accountId,
            ...(signal ? { signal } : {})
        })
    }

    if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new Error(readStatusError(response))
    }

    const raw = await readBoundedResponseText(response, signal)
    let payload: Record<string, unknown> | null = null
    try {
        payload = asRecord(JSON.parse(raw))
    } catch {
        throw new Error('ChatGPT returned an invalid transcription response.')
    }
    const errorValue = asRecord(payload?.['error'])
    const detailValue = asRecord(payload?.['detail'])
    const serverError = readNonEmptyString(payload?.['detail'])
        || readNonEmptyString(detailValue?.['message'])
        || readNonEmptyString(payload?.['error'])
        || readNonEmptyString(errorValue?.['message'])
    if (serverError) {
        if (/no active organization found/i.test(serverError)) {
            throw new Error('ChatGPT transcription is unavailable for this account because no active organization was found.')
        }
        if (/error in asr api/i.test(serverError)) {
            throw new Error('ChatGPT could not process this recording. Try again or play the saved recording in Voice history.')
        }
        throw new Error(`ChatGPT transcription failed: ${serverError.slice(0, 180)}`)
    }
    const returnedTranscript = payload?.['text'] ?? payload?.['transcript']
    if (typeof returnedTranscript === 'string' && !returnedTranscript.trim()) {
        throw new NoSpeechError('No speech was detected. Try a longer recording.')
    }
    const text = readNonEmptyString(payload?.['text']) || readNonEmptyString(payload?.['transcript'])
    if (!text || text.length > CODEX_VOICE_MAX_TRANSCRIPT_CHARS) {
        throw new Error('ChatGPT returned an invalid transcription response.')
    }
    return text
}

export async function transcribeVoiceWithCodex(input: AssistantTranscribeVoiceInput, signal?: AbortSignal): Promise<string> {
    if (activeTranscriptionRequests >= CODEX_VOICE_MAX_CONCURRENT_REQUESTS) {
        throw new Error('Too many voice transcriptions are already running. Try again shortly.')
    }
    activeTranscriptionRequests += 1
    try {
        return await transcribeCodexVoiceWithDependencies(input, {
            resolveCredentials: (refresh) => refresh ? refreshCodexVoiceCredentials() : readCodexVoiceCredentials(),
            requestTranscription: requestCodexVoiceTranscription
        }, signal)
    } finally {
        activeTranscriptionRequests -= 1
    }
}
