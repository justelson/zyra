import { areComposerContextFilesEqual, readAssistantComposerSessionState, writeAssistantComposerSessionState, type AssistantComposerSessionState } from './assistant-composer-session-state'

export type AssistantDictationOwner = {
    read: () => AssistantComposerSessionState
    apply: (state: AssistantComposerSessionState) => void
}
const owners = new Map<string, AssistantDictationOwner>()

export function registerAssistantDictationOwner(key: string, owner: AssistantDictationOwner): () => void {
    owners.set(key, owner)
    return () => { if (owners.get(key) === owner) owners.delete(key) }
}

export function appendAssistantDictation(text: string, transcript: string): string {
    const spoken = transcript.trim()
    if (!spoken) return text
    return !text.trim() ? spoken : `${text}${/\s$/.test(text) ? '' : ' '}${spoken}`
}

type LiveSegment = { before: string; start: number; value: string; original: string }

/** Resolve just the owned words across an edit before or after them. */
function locateSegment(current: string, segment: LiveSegment): number {
    const previous = segment.before
    const end = segment.start + segment.value.length
    if (current.startsWith(previous.slice(0, end))) return segment.start
    if (current.endsWith(previous.slice(segment.start))) return segment.start + current.length - previous.length
    // An edited or ambiguous segment belongs to the user now.
    return -1
}

/** A recording owns its target and dispatch closure, never the currently selected composer. */
export function createAssistantDictationJob(input: {
    ownerKey: string
    sessionId?: string | null
    initialState: AssistantComposerSessionState
    send?: (draft: string, files: NonNullable<AssistantComposerSessionState['contextFiles']>) => Promise<boolean>
    sentContextFiles?: AssistantComposerSessionState['contextFiles']
    canSubmit?: () => boolean
}) {
    let cancelled = false
    let fallback = input.initialState
    let segment: LiveSegment | null = null
    // After a manual correction, subsequent deltas own only the new suffix.
    let correctedThrough = ''
    const afterCorrection = (spoken: string, prefix: string) => {
        const text = spoken.trim()
        if (text.startsWith(prefix)) return text.slice(prefix.length).trim()
        // Final transcripts can repunctuate a preview. Match only the original
        // words, and never replace the corresponding user-edited segment.
        const words = /[\p{L}\p{M}\p{N}]+/gu
        const expected = prefix.match(words)
        if (!expected) return ''
        const actual = text.matchAll(words)
        for (const word of expected) {
            if (actual.next().value?.[0].toLowerCase() !== word.toLowerCase()) return ''
        }
        const start = actual.next().value?.index
        return start === undefined ? '' : text.slice(start)
    }
    let dispatched = false
    const read = () => owners.get(input.ownerKey)?.read()
        || (input.sessionId ? readAssistantComposerSessionState(input.sessionId, fallback) : fallback)
    const apply = (state: AssistantComposerSessionState) => {
        fallback = state
        const owner = owners.get(input.ownerKey)
        if (owner) owner.apply(state)
        else if (input.sessionId) writeAssistantComposerSessionState(input.sessionId, state)
    }
    const submit = async (draft: string, snapshot?: AssistantComposerSessionState['contextFiles']) => {
        if (cancelled || dispatched || !input.send) return
        dispatched = true
        const submitted = read()
        // Do not optimistically clear: a rejected send keeps the complete transcript.
        const sentFiles = snapshot ?? input.sentContextFiles ?? submitted.contextFiles ?? []
        if (!await input.send(draft, sentFiles) || cancelled) return
        const latest = read()
        if ((latest.draft || '') !== draft) return
        // Attachments added or changed while dispatch awaited acceptance belong to the user.
        if (!areComposerContextFilesEqual(latest.contextFiles, submitted.contextFiles)) return
        apply({ ...latest, draft: '', contextFiles: (latest.contextFiles || []).filter(file =>
            !sentFiles.some(sent => areComposerContextFilesEqual([sent], [file]))) })
    }
    return {
        cancel() {
            if (cancelled || dispatched) return
            cancelled = true
            if (!segment) return
            const state = read()
            const current = state.draft || ''
            const start = locateSegment(current, segment)
            if (start < 0) return
            // Restore any replaced whitespace and remove only our inserted separator.
            const prefix = current.slice(0, start)
            const original = prefix === segment.before.slice(0, segment.start) ? segment.original : prefix
            apply({ ...state, draft: original + current.slice(start + segment.value.length) })
        },
        get cancelled() { return cancelled },
        /** Both interim updates and the full-recording result replace the same live segment. */
        transcript(spoken: string, live = false): string {
            const state = read()
            const current = state.draft || ''
            let value = afterCorrection(spoken, correctedThrough)
            if (cancelled || !value) return current
            if (segment && locateSegment(current, segment) < 0) {
                const previous = appendAssistantDictation(correctedThrough, segment.value)
                value = afterCorrection(spoken, previous)
                if (!value) return current
                correctedThrough = previous
                segment = null
            }
            let next: string
            if (segment) {
                const start = locateSegment(current, segment)
                if (start < 0) return current
                const prefix = current.slice(0, start)
                const original = prefix === segment.before.slice(0, segment.start) ? segment.original : prefix
                next = prefix + value + current.slice(start + segment.value.length)
                segment = live ? { before: next, start, value, original } : null
            } else {
                next = appendAssistantDictation(current, value)
                if (live) segment = { before: next, start: next.length - value.length, value, original: current }
            }
            if (next !== current) apply({ ...state, draft: next })
            return next
        },
        submit,
        /** Capture text at the explicit send gesture, before the transcription awaits. */
        captureSubmission() {
            if (input.canSubmit && !input.canSubmit()) return undefined
            const captured = read()
            const capturedDraft = captured.draft || ''
            const files = (captured.contextFiles ?? []).map(file => ({ ...file }))
            const preview = segment
            const start = preview ? locateSegment(capturedDraft, preview) : -1
            const prefix = preview && start < 0 ? appendAssistantDictation(correctedThrough, preview.value) : correctedThrough
            return (spoken: string) => {
                const remainder = afterCorrection(spoken, prefix)
                if (!preview || start < 0) return submit(appendAssistantDictation(capturedDraft, remainder), files)
                if (!remainder) return submit(capturedDraft, files)
                return submit(capturedDraft.slice(0, start) + remainder + capturedDraft.slice(start + preview.value.length), files)
            }
        }
    }
}
export type AssistantDictationJob = ReturnType<typeof createAssistantDictationJob>
