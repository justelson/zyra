import type { InstallRecoveryProof } from '../../../../src/agent-server/install-guard.mjs'
import type { DevScopeUpdateState } from '../../shared/contracts/devscope-api'

type Status = DevScopeUpdateState['installationRecovery']
type RecoveryDependencies = {
    inspect(): Promise<{ proof: InstallRecoveryProof | null } | null>
    absent(): Promise<boolean>
    busy(): boolean
    publish(status: Status): void
    recover(proof: InstallRecoveryProof): Promise<string>
    recheckMs?: number
}

// A stopped agent and an installer can briefly coexist. Only poll while there
// is a handoff. Normal startup does no shell or network work for this check.
export function createInstallRecovery(deps: RecoveryDependencies) {
    let timer: ReturnType<typeof setTimeout> | undefined
    let scan: Promise<void> | null = null
    let approved: InstallRecoveryProof | null = null
    let status: Status
    let disposed = false
    let recovering = false
    let inconclusive = 0

    function publish(next: Status, proof: InstallRecoveryProof | null = null) {
        if (disposed) return
        status = next
        approved = proof
        deps.publish(status)
        if (timer) clearTimeout(timer)
        timer = undefined
        if (status === 'waiting') {
            timer = setTimeout(() => { void refresh() }, deps.recheckMs ?? 3000)
            timer.unref()
        }
    }

    async function inspect() {
        if (disposed || recovering || deps.busy()) return
        try {
            const pending = await deps.inspect()
            if (disposed || recovering || deps.busy()) return
            if (!pending) {
                inconclusive = 0
                publish(undefined)
                return
            }
            const absent = await deps.absent()
            if (disposed || recovering || deps.busy()) return
            if (!absent) {
                inconclusive = 0
                publish('waiting')
            } else if (pending.proof) {
                inconclusive = 0
                publish('available', pending.proof)
            } else {
                // Startup may be about to consume the success receipt. Allow it
                // to settle before advising a repair of an incomplete swap.
                publish(++inconclusive > 1 ? 'repair' : 'waiting')
            }
        } catch {
            if (status) publish('waiting')
        }
    }

    function refresh() {
        return scan ??= inspect().finally(() => { scan = null })
    }

    async function resume() {
        const proof = approved
        if (!proof || disposed || recovering || deps.busy()) throw new Error('Review the previous update before resuming.')
        recovering = true
        try {
            if (!await deps.absent() || disposed || deps.busy() || proof !== approved) {
                throw new Error('Wait for the installer to close before resuming.')
            }
            const version = await deps.recover(proof)
            publish(undefined)
            return version
        } finally {
            recovering = false
            if (approved) void refresh()
        }
    }

    return {
        refresh, resume, active: () => Boolean(status || recovering), recovering: () => recovering,
        dispose() { disposed = true; if (timer) clearTimeout(timer) }
    }
}
