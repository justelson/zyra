import type { BrowserWindow, IpcMainInvokeEvent } from 'electron'
import { isLocalAgentId } from '../../shared/onboarding/contracts'
import { assertTrustedIpcEvent } from '../ipc/trusted-ipc'
import type { OnboardingService } from './onboarding-service'
import { getSharedProviderWorkerClient } from './provider-worker-client'

export function requireProviderWindow(event: IpcMainInvokeEvent, window: BrowserWindow | null) {
    if (!window || window.isDestroyed() || window.webContents !== event.sender) {
        throw new Error('Manage providers in the main Zyra Desktop window.')
    }
    return window
}

export function createLocalAgentSetup(
    getMainWindow: () => BrowserWindow | null,
    onboarding: OnboardingService,
    requireProviderStep: () => Promise<void>,
    onChanged: (provider: string) => void
) {
    return async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
        const [provider] = args
        if (args.length !== 1 || !isLocalAgentId(provider)) throw new Error('Choose a supported local agent.')
        const window = requireProviderWindow(event, getMainWindow())
        const { sender } = event
        const controller = new AbortController()
        const cancel = () => controller.abort(Object.assign(new Error('Local agent connection was cancelled.'), { code: 'ABORT_ERR' }))
        const navigate = (details: { isMainFrame: boolean }) => { if (details.isMainFrame) cancel() }
        window.once('close', cancel)
        sender.once('destroyed', cancel).once('render-process-gone', cancel).on('did-start-navigation', navigate)
        const unsubscribe = onboarding.subscribe(snapshot => {
            if (!snapshot.accessAllowed && snapshot.record?.currentStep !== 'connect-openai') cancel()
        })
        try {
            await requireProviderStep()
            controller.signal.throwIfAborted()
            assertTrustedIpcEvent(event)
            requireProviderWindow(event, getMainWindow())
            const connection = await getSharedProviderWorkerClient().providers.connectLocalAgent(provider, controller.signal)
            controller.signal.throwIfAborted()
            requireProviderWindow(event, getMainWindow())
            onChanged(provider)
            await onboarding.providerConnected(provider, connection.model)
            return { connection }
        } finally {
            unsubscribe()
            window.off('close', cancel)
            sender.off('destroyed', cancel).off('render-process-gone', cancel).off('did-start-navigation', navigate)
        }
    }
}
