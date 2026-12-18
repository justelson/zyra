import { useAppUpdates } from '@/lib/app-updates'
import { createPortal } from 'react-dom'
import { AgentUpdateDialog, InstallHandoff } from './AgentUpdateDialog'

export function UpdateInstallConfirmation() {
    const { installConfirmationVersion, installPlan, installPreflightPending, pendingAction, actionError,
        cancelInstallUpdate, confirmInstallUpdate, refreshInstallPlan } = useAppUpdates()
    const installing = pendingAction === 'install'
    if (!installConfirmationVersion && !installing) return null
    // The native dialog lives in a separate window. Cover the owner as well
    // while saving, including a portal reset or a delayed Electron shutdown.
    return <>
        {installing && createPortal(<div className="install-owner-cover" aria-hidden="true">
            <InstallHandoff />
        </div>, document.body)}
        <AgentUpdateDialog kind="install" plan={installPlan}
            checking={installPreflightPending} busy={installing} error={actionError}
            onLater={cancelInstallUpdate} onRefresh={() => void refreshInstallPlan()}
            onConfirm={stopBlockers => { void confirmInstallUpdate(stopBlockers) }} />
    </>
}
