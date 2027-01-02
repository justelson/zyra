import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { CLAUDE_CODE_PROVIDER_ID, type ClaudeCodeConnectInput } from '../../shared/onboarding/contracts'
import { getSharedProviderWorkerClient } from './provider-worker-client'

function parseConnectInput(value: unknown): ClaudeCodeConnectInput {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype
        || Reflect.ownKeys(value).length !== 2 || Object.getOwnPropertyDescriptor(value, 'riskAcknowledged')?.value !== true) {
        throw new Error('Confirm the Claude Code subscription risks before connecting.')
    }
    const signIn = Object.getOwnPropertyDescriptor(value, 'signIn')?.value
    if (typeof signIn !== 'boolean') throw new Error('Choose whether to sign in to Claude Code.')
    return { riskAcknowledged: true, signIn }
}

// The CLI and the transport can each end a login. Expose one Desktop error contract
// without forwarding process output, local paths or SDK diagnostics to the renderer.
function connectionError(error: unknown) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
    if (code === 'ABORT_ERR') {
        return Object.assign(new Error('Claude Code authentication was cancelled.'), { code: 'ZYRA_CLAUDE_CODE_CANCELLED' })
    }
    if (code === 'CLAUDE_CODE_LOGIN_TIMEOUT' || code === 'CLAUDE_CODE_TIMEOUT') {
        return Object.assign(new Error('Claude Code sign-in timed out. Try again.'), { code: 'ZYRA_CLAUDE_CODE_TIMEOUT' })
    }
    return new Error('Could not verify the Claude Code subscription.')
}

export function createClaudeCodeSetup(
    getMainWindow: () => BrowserWindow | null,
    onChanged: () => void,
    setDefaultModel: (model: string) => Promise<unknown>
) {
    // The trusted IPC facade also knows about auxiliary windows. Only the current
    // Desktop setup window owns sign-in, its cancellation and the resulting default.
    function requireOwner({ sender }: IpcMainInvokeEvent) {
        const window = getMainWindow()
        if (!window || window.isDestroyed() || sender !== window.webContents) {
            throw new Error('Manage Claude Code in the main Zyra Desktop window.')
        }
        return window
    }

    let action: 'connecting' | 'committing' | 'disconnecting' | null = null
    return {
        async detect(event: IpcMainInvokeEvent) {
            requireOwner(event)
            try {
                return await getSharedProviderWorkerClient().providers.detectClaudeCode()
            } catch {
                throw new Error('Could not check Claude Code status.')
            }
        },
        async connect(event: IpcMainInvokeEvent, value: unknown) {
            const window = requireOwner(event)
            const input = parseConnectInput(value)
            if (action) throw new Error('A Claude Code connection action is already in progress.')
            const { providers } = getSharedProviderWorkerClient()
            const { sender } = event
            const cancel = providers.cancelClaudeCode
            const navigate = (details: { isMainFrame: boolean }) => { if (details.isMainFrame) cancel() }
            action = 'connecting'
            window.once('close', cancel)
            sender.once('destroyed', cancel).once('render-process-gone', cancel).on('did-start-navigation', navigate)
            try {
                const connection = await providers.connectClaudeCode(input).catch(error => { throw connectionError(error) })
                requireOwner(event)
                // The provider has already saved this connection. A late cancel must
                // not claim to have stopped a completed login during preference I/O.
                action = 'committing'
                onChanged()
                await setDefaultModel(connection.model)
                return { connection }
            } finally {
                window.off('close', cancel)
                sender.off('destroyed', cancel).off('render-process-gone', cancel).off('did-start-navigation', navigate)
                action = null
            }
        },
        cancel(event: IpcMainInvokeEvent) {
            requireOwner(event)
            if (action === 'committing') throw new Error('Claude Code is already connected.')
            if (action === 'connecting') getSharedProviderWorkerClient().providers.cancelClaudeCode()
            return {}
        },
        async disconnect(event: IpcMainInvokeEvent) {
            requireOwner(event)
            if (action) throw new Error('A Claude Code connection action is already in progress.')
            action = 'disconnecting'
            try {
                const result = await getSharedProviderWorkerClient().providers.disconnect(CLAUDE_CODE_PROVIDER_ID)
                onChanged()
                return result
            } catch {
                throw new Error('Could not disconnect the Claude Code subscription.')
            } finally {
                action = null
            }
        }
    }
}
