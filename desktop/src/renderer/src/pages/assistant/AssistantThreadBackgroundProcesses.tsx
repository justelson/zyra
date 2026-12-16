import { useEffect, useRef, useState } from 'react'
import type { AssistantBackgroundProcess } from '@shared/assistant/contracts'

/** The keyed owner discards all UI and request state when the selected chat changes. */
export function AssistantThreadBackgroundProcesses(props: { sessionId: string; threadId: string }) {
    const [allChats, setAllChats] = useState(false)
    return <BackgroundProcessOwner key={JSON.stringify([props.sessionId, props.threadId, allChats])} {...props}
        allChats={allChats} toggle={() => setAllChats(value => !value)} />
}

const workKey = (job: AssistantBackgroundProcess) => JSON.stringify([job.sessionKey, job.jobId, job.startedAt, job.attemptId])

function describeWork(job: AssistantBackgroundProcess) {
    const elapsed = Math.floor(Math.max(0, Date.now() - Date.parse(job.startedAt)) / 1000)
    const duration = elapsed < 60 ? elapsed + 's' : elapsed < 3600 ? Math.floor(elapsed / 60) + 'm'
        : Math.floor(elapsed / 3600) + 'h ' + Math.floor(elapsed % 3600 / 60) + 'm'
    const expires = job.expiresAt && new Date(job.expiresAt)
    const lifetime = expires ? 'ends ' + expires.toLocaleString(undefined, {
        hour: 'numeric', minute: '2-digit', ...(expires.toDateString() !== new Date().toDateString() ? { weekday: 'short' } : {})
    }) : null
    return [job.kind === 'agent' ? job.phase : job.persistent ? 'Persistent' : job.persistent === false ? 'Turn' : null,
        duration, lifetime, job.tokens ? job.tokens.toLocaleString() + ' tokens' : null].filter(Boolean).join(' · ')
}

function BackgroundProcessOwner({ sessionId, threadId, allChats, toggle }: {
    sessionId: string; threadId: string; allChats: boolean; toggle: () => void
}) {
    const [jobs, setJobs] = useState<AssistantBackgroundProcess[]>([])
    const [loading, setLoading] = useState(true)
    const [runtimeAvailable, setRuntimeAvailable] = useState<boolean | null>(null)
    const [readError, setReadError] = useState<string | null>(null)
    const [stopError, setStopError] = useState<string | null>(null)
    const [stopping, setStopping] = useState<string | null>(null)
    const [confirmAll, setConfirmAll] = useState(false)
    const owner = useRef<{ disposed: boolean; revision: number; stopping: boolean } | null>(null)

    useEffect(() => {
        const current = { disposed: false, revision: 0, stopping: false }
        owner.current = current
        let timer: ReturnType<typeof setTimeout> | undefined
        const poll = async () => {
            const revision = current.revision
            try {
                if (!current.stopping) {
                    const result = await window.devscope.assistant.listBackgroundProcesses({ sessionId, threadId, ...(allChats ? { allChats } : {}) })
                    if (current.disposed || current.revision !== revision) return
                    if (!result.success) throw new Error(result.error || 'Could not load background processes.')
                    setJobs(result.jobs)
                    setRuntimeAvailable(result.runtimeAvailable)
                    setReadError(null)
                }
            } catch (failure) {
                if (!current.disposed && current.revision === revision) {
                    setReadError(failure instanceof Error ? failure.message : 'Could not load background processes.')
                }
            } finally {
                if (!current.disposed) {
                    setLoading(false)
                    // Schedule only after settlement: even a slow request cannot overlap the next read.
                    timer = setTimeout(() => void poll(), 3000)
                }
            }
        }
        void poll()
        return () => {
            current.disposed = true
            if (timer !== undefined) clearTimeout(timer)
        }
    }, [sessionId, threadId, allChats])

    const stop = async (job?: AssistantBackgroundProcess) => {
        const jobId = job?.jobId
        if (allChats && !job?.sessionKey) return
        const current = owner.current
        if (!current || current.disposed || current.stopping) return
        current.stopping = true
        ++current.revision // An older in-flight list must never replace this mutation's result.
        setStopping(job ? workKey(job) : '*')
        setStopError(null)
        setConfirmAll(false)
        try {
            const result = await window.devscope.assistant.stopBackgroundProcesses({
                sessionId, threadId, ...(jobId ? { jobId } : { all: true }),
                ...(allChats && job?.sessionKey ? { allChats, target: { sessionKey: job.sessionKey,
                    jobId: job.jobId, startedAt: job.startedAt, attemptId: job.attemptId } } : {})
            })
            if (current.disposed) return
            if (!result.success) throw new Error(result.error || 'Could not stop background processes.')
            setJobs(result.jobs)
            setRuntimeAvailable(result.runtimeAvailable)
            setReadError(null)
        } catch (failure) {
            if (!current.disposed) setStopError(failure instanceof Error ? failure.message : 'Could not stop background processes.')
        } finally {
            current.stopping = false
            if (!current.disposed) setStopping(null)
        }
    }

    const processes = jobs.filter(job => ((allChats || job.background) && job.status === 'running') || job.cleanupFailed)
    const runningCount = processes.filter(job => job.status === 'running').length
    const buttonClass = 'shrink-0 rounded-md border border-white/10 bg-white/[0.03] px-2 py-1.5 text-sparkle-text-secondary transition-colors hover:border-white/20 hover:bg-white/[0.05] hover:text-sparkle-text disabled:cursor-not-allowed disabled:opacity-50'
    return <section className="space-y-2 border-t border-white/5 pt-3 text-xs" aria-label="Background processes" aria-busy={loading || Boolean(stopping)}>
        <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-sparkle-text">{allChats ? 'Running work' : 'Background processes'}
                {runningCount > 0 && <span className="ml-1 text-sparkle-text-muted">{runningCount}</span>}
            </span>
            <button type="button" disabled={Boolean(stopping)} onClick={toggle}
                className="shrink-0 rounded px-1.5 py-1 text-sparkle-text-secondary hover:bg-white/5 hover:text-sparkle-text">
                {allChats ? 'This chat' : 'All chats'}
            </button>
        </div>
        {loading && <p role="status" className="text-sparkle-text-muted">Loading processes…</p>}
        {!loading && runtimeAvailable === false && <p className="text-sparkle-text-muted">Process runtime unavailable.</p>}
        {!loading && !readError && runtimeAvailable === true && processes.length === 0 && <p className="text-sparkle-text-muted">{allChats ? 'No running agents or commands.' : 'No running background processes.'}</p>}
        {processes.length > 0 && <ul className="max-h-72 divide-y divide-white/5 overflow-y-auto">
            {processes.map((job, index) => <li key={workKey(job)} className="space-y-1 py-2">
                {(index === 0 || processes[index - 1]?.sessionKey !== job.sessionKey) && (job.chatTitle || job.workerBytes) &&
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-[11px] text-sparkle-text-muted">
                        {job.chatTitle && <span className="min-w-0 truncate font-medium text-sparkle-text-secondary" title={job.chatTitle}>{job.chatTitle}</span>}
                        {job.workerBytes !== undefined && <span title="Memory used by the chat worker, excluding command processes">
                            Chat worker · {Math.round(job.workerBytes / 1048576)} MiB
                        </span>}
                    </div>}
                <div className={job.kind === 'agent' ? 'break-words font-medium text-sparkle-text' : 'line-clamp-3 break-all font-mono text-sparkle-text'} title={job.command}>{job.command}</div>
                {job.ownerAgentRunId && job.kind !== 'agent' && <div className="truncate text-[11px] text-sparkle-text-muted">{job.ownerLabel || 'Agent process'}</div>}
                {!job.cleanupFailed && <div className="text-[11px] tabular-nums text-sparkle-text-muted">{describeWork(job)}</div>}
                {job.cleanupFailed && <div role="alert" className="space-y-1 text-amber-300">
                    <div className="font-medium">Cleanup unconfirmed</div>
                    <p className="break-words">{job.errorMessage || 'Could not confirm that this process stopped.'}</p>
                </div>}
                <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate font-mono text-[11px] text-sparkle-text-muted" title={job.jobId}>{job.kind === 'agent' ? 'Agent' : job.jobId}</span>
                    <button type="button" disabled={Boolean(stopping) || runtimeAvailable === false} onClick={() => void stop(job)} className={buttonClass} aria-label={job.kind === 'agent' ? 'Stop agent ' + job.command : 'Stop process ' + job.jobId}>
                        {stopping === workKey(job) || stopping === '*' ? 'Stopping…' : job.kind === 'agent' ? 'Stop agent' : 'Stop process'}
                    </button>
                </div>
            </li>)}
        </ul>}
        {!allChats && processes.length > 0 && !confirmAll && <button type="button" disabled={Boolean(stopping) || runtimeAvailable === false} onClick={() => setConfirmAll(true)} className={buttonClass}>
            {stopping === '*' ? 'Stopping processes…' : 'Stop all processes'}
        </button>}
        {confirmAll && <div className="space-y-2 rounded-md border border-amber-400/20 bg-amber-500/[0.05] p-2">
            <p className="text-sparkle-text-secondary">Stop all background processes for this thread? Servers will stop.</p>
            <div className="flex gap-2">
                <button type="button" className={buttonClass} onClick={() => void stop()}>Confirm stop all</button>
                <button type="button" className={buttonClass} onClick={() => setConfirmAll(false)}>Cancel</button>
            </div>
        </div>}
        {readError && <p role="alert" className="break-words text-red-400">{readError}</p>}
        {stopError && <p role="alert" className="break-words text-red-400">{stopError}</p>}
    </section>
}
