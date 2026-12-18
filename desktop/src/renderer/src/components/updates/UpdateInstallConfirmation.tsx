import { useAppUpdates } from '@/lib/app-updates'
import { AgentUpdateDialog } from './AgentUpdateDialog'

export function UpdateInstallConfirmation() {
    const { installConfirmationVersion, installPlan, installPreflightPending, pendingAction, actionError,
        cancelInstallUpdate, confirmInstallUpdate, refreshInstallPlan } = useAppUpdates()
    // The accepted IPC result can arrive before Electron finishes persisting
    // and quitting. Keep the installation surface up through that handoff.
    return installConfirmationVersion || pendingAction === 'install' ? <AgentUpdateDialog kind="install" plan={installPlan}
        checking={installPreflightPending} busy={pendingAction === 'install'} error={actionError}
        onLater={cancelInstallUpdate} onRefresh={() => void refreshInstallPlan()}
        onConfirm={stopBlockers => { void confirmInstallUpdate(stopBlockers) }} /> : null
}
