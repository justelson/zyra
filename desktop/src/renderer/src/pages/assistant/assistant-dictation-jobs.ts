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
    send?: (draft: string) => Promise<boolean>
    sentContextFiles?: AssistantComposerSessionState['contextFiles']
}) {
    let cancelled = false
    let fallback = input.initialState
    let segment: LiveSegment | null = null
    let dispatched = false
    const read = () => owners.get(input.ownerKey)?.read()
        || (input.sessionId ? readAssistantComposerSessionState(input.sessionId, fallback) : fallback)
    const apply = (state: AssistantComposerSessionState) => {
        fallback = state
        const owner = owners.get(input.ownerKey)
        if (owner) owner.apply(state)
        else if (input.sessionId) writeAssistantComposerSessionState(input.sessionId, state)
    }
    const submit = async (draft: string) => {
        if (cancelled || dispatched || !input.send) return
        dispatched = true
        const submitted = read()
        // Do not optimistically clear: a rejected send keeps the complete transcript.
        if (!await input.send(draft) || cancelled) return
        const latest = read()
        if ((latest.draft || '') !== draft) return
        // Attachments added or changed while dispatch awaited acceptance belong to the user.
        if (!areComposerContextFilesEqual(latest.contextFiles, submitted.contextFiles)) return
        const sentFiles = input.sentContextFiles || submitted.contextFiles || []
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
            const value = spoken.trim()
            if (cancelled || !value) return current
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
            const capturedDraft = read().draft || ''
            const preview = segment
            const start = preview ? locateSegment(capturedDraft, preview) : -1
            return (spoken: string) => {
                if (!preview) return submit(appendAssistantDictation(capturedDraft, spoken))
                if (start < 0) return submit(capturedDraft)
                return submit(capturedDraft.slice(0, start) + spoken.trim() + capturedDraft.slice(start + preview.value.length))
            }
        }
    }
}
export type AssistantDictationJob = ReturnType<typeof createAssistantDictationJob>
