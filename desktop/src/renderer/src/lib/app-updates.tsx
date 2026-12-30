import {
    createContext,
    useContext,
    useEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode
} from 'react'
import type {
    DevScopeUpdateActionResult,
    DevScopeUpdateState
} from '@shared/contracts/devscope-api'
import type { AgentUpdatePlan } from '@shared/agent-update'
import { reportHostDesktopVersion } from './release-build-metadata'

import { installableUpdateVersion, type UpdatePendingAction } from './app-update-presentation'

interface UpdateSuccessToastState {
    versionLabel: string
    isVisible: boolean
}

interface AppUpdatesContextValue {
    updateState: DevScopeUpdateState | null
    pendingAction: UpdatePendingAction
    actionError: string | null
    installConfirmationVersion: string | null
    installPlan: AgentUpdatePlan | null
    installPreflightPending: boolean
    refreshInstallPlan: () => Promise<void>
    resumePreviousAgent: () => Promise<DevScopeUpdateActionResult | null>
    confirmInstallUpdate: (stopBlockers?: boolean) => Promise<DevScopeUpdateActionResult | null>
    cancelInstallUpdate: () => void
    isModalOpen: boolean
    shouldShowPrompt: boolean
    skippedVersion: string | null
    updateSuccessToast: UpdateSuccessToastState | null
    statusTone: 'neutral' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'up-to-date' | 'error'
    openModal: () => void
    closeModal: () => void
    dismissUpdateSuccessToast: () => void
    checkForUpdates: () => Promise<DevScopeUpdateActionResult | null>
    downloadUpdate: () => Promise<DevScopeUpdateActionResult | null>
    installUpdate: () => Promise<DevScopeUpdateActionResult | null>
    skipAvailableVersion: () => void
    remindLater: () => void
    clearSkippedVersion: () => void
}

const UPDATE_SKIPPED_VERSION_KEY = 'devscope:update-skipped-version:v1'
const UPDATE_SUCCESS_SEEN_PREFIX = 'devscope:update-success-seen:'

const AppUpdatesContext = createContext<AppUpdatesContextValue | null>(null)

function readSkippedVersion(): string | null {
    try {
        const raw = String(localStorage.getItem(UPDATE_SKIPPED_VERSION_KEY) || '').trim()
        return raw || null
    } catch {
        return null
    }
}

function writeSkippedVersion(version: string | null): void {
    try {
        if (!version) {
            localStorage.removeItem(UPDATE_SKIPPED_VERSION_KEY)
            return
        }
        localStorage.setItem(UPDATE_SKIPPED_VERSION_KEY, version)
    } catch {
        // Ignore storage write failures.
    }
}

function hasSeenUpdateSuccess(version: string): boolean {
    try {
        return localStorage.getItem(`${UPDATE_SUCCESS_SEEN_PREFIX}${version}`) === '1'
    } catch {
        return true
    }
}

function writeSeenUpdateSuccess(version: string): void {
    try {
        localStorage.setItem(`${UPDATE_SUCCESS_SEEN_PREFIX}${version}`, '1')
    } catch {
        // Ignore storage write failures.
    }
}

function resolveUpdateTone(updateState: DevScopeUpdateState | null): AppUpdatesContextValue['statusTone'] {
    if (!updateState || !updateState.enabled) return 'neutral'

    switch (updateState.status) {
        case 'checking':
            return 'checking'
        case 'available':
            return 'available'
        case 'downloading':
            return 'downloading'
        case 'downloaded':
            return 'downloaded'
        case 'up-to-date':
            return 'up-to-date'
        case 'error':
            return 'error'
        default:
            return 'neutral'
    }
}

export function AppUpdatesProvider({ children }: { children: ReactNode }) {
    const [updateState, setUpdateState] = useState<DevScopeUpdateState | null>(null)
    const [pendingAction, setPendingAction] = useState<UpdatePendingAction>(null)
    const pendingActionRef = useRef<UpdatePendingAction>(null)
    const stateRef = useRef<DevScopeUpdateState | null>(null)
    const eventRevision = useRef(0)
    const [actionError, setActionError] = useState<string | null>(null)
    const [installConfirmationVersion, setInstallConfirmationVersion] = useState<string | null>(null)
    const installConfirmationRef = useRef<string | null>(null)
    const [installPlan, setInstallPlan] = useState<AgentUpdatePlan | null>(null)
    const installPlanRef = useRef<AgentUpdatePlan | null>(null)
    const [installPreflightPending, setInstallPreflightPending] = useState(false)
    const preflightGeneration = useRef(0)
    const externalInstallerRef = useRef<string | null>(null)
    const [isModalOpen, setIsModalOpen] = useState(false)
    const [skippedVersion, setSkippedVersion] = useState<string | null>(() => readSkippedVersion())
    const [laterDownloadedVersion, setLaterDownloadedVersion] = useState<string | null>(null)
    const [updateSuccessToast, setUpdateSuccessToast] = useState<UpdateSuccessToastState | null>(null)

    const receiveState = (state: DevScopeUpdateState) => {
        if (state.errorContext === 'install' && state.message && pendingActionRef.current === 'install') {
            pendingActionRef.current = null; setPendingAction(null); setActionError(state.message)
        }
        stateRef.current = reportHostDesktopVersion(state)
        setUpdateState(stateRef.current)
        const externalId = state.externalInstaller?.id || null
        const externalChanged = externalId !== externalInstallerRef.current
        externalInstallerRef.current = externalId
        if (externalChanged || installConfirmationRef.current !== installableUpdateVersion(state)) {
            installConfirmationRef.current = null
            setInstallConfirmationVersion(null)
            installPlanRef.current = null; setInstallPlan(null)
            preflightGeneration.current++; setInstallPreflightPending(false)
        }
    }

    useEffect(() => {
        let mounted = true
        const initialRevision = eventRevision.current

        void window.devscope.updates.getState().then((state) => {
            if (mounted && eventRevision.current === initialRevision) receiveState(state)
        }).catch(() => {
            if (mounted && eventRevision.current === initialRevision) setActionError('Could not read update status. Try again.')
        })

        const unsubscribe = window.devscope.updates.onStateChange((state) => {
            if (mounted) {
                eventRevision.current += 1
                setActionError(null)
                receiveState(state)
            }
        })

        return () => {
            mounted = false
            unsubscribe()
        }
    }, [])

    useEffect(() => {
        if (!updateState?.availableVersion) return
        if (updateState.availableVersion === skippedVersion) return
        if (updateState.status === 'available') {
            setLaterDownloadedVersion(null)
        }
    }, [skippedVersion, updateState?.availableVersion, updateState?.status])

    useEffect(() => {
        if (!updateState?.downloadedVersion) return
        if (laterDownloadedVersion && laterDownloadedVersion !== updateState.downloadedVersion) {
            setLaterDownloadedVersion(null)
        }
    }, [laterDownloadedVersion, updateState?.downloadedVersion])

    useEffect(() => {
        const recovery = updateState?.installationRecovery
        if ((recovery === 'available' || recovery === 'repair') && !updateState?.externalInstaller) {
            setIsModalOpen(true)
            setUpdateSuccessToast(null)
        }
    }, [updateState?.installationRecovery, updateState?.externalInstaller?.id])

    useEffect(() => {
        if (!updateState?.enabled || !updateState.currentVersion || updateState.installationRecovery) return
        if (hasSeenUpdateSuccess(updateState.currentVersion)) return

        writeSeenUpdateSuccess(updateState.currentVersion)
        setUpdateSuccessToast({
            versionLabel: updateState.currentDisplayVersion || `v${updateState.currentVersion}`,
            isVisible: true
        })
    }, [updateState?.currentDisplayVersion, updateState?.currentVersion, updateState?.enabled, updateState?.installationRecovery])

    useEffect(() => {
        if (!updateSuccessToast?.isVisible) return
        const timeoutId = window.setTimeout(() => {
            setUpdateSuccessToast((current) => current ? { ...current, isVisible: false } : current)
        }, 5200)

        return () => window.clearTimeout(timeoutId)
    }, [updateSuccessToast?.isVisible])

    useEffect(() => {
        if (!updateSuccessToast || updateSuccessToast.isVisible) return
        const timeoutId = window.setTimeout(() => {
            setUpdateSuccessToast(null)
        }, 180)

        return () => window.clearTimeout(timeoutId)
    }, [updateSuccessToast])

    const runAction = async (
        action: Exclude<UpdatePendingAction, null>,
        callback: () => Promise<DevScopeUpdateActionResult>
    ): Promise<DevScopeUpdateActionResult | null> => {
        if (pendingActionRef.current) return null
        pendingActionRef.current = action
        setPendingAction(action)
        setActionError(null)
        const startingRevision = eventRevision.current
        let awaitingRestart = false
        try {
            const result = await callback()
            // Live progress is newer than a delayed action response or initial read.
            awaitingRestart = action === 'install' && result.accepted && result.completed
            // A successful retry may still carry the previous failure in its
            // cached state. Only a new failure event should cancel the handoff.
            if (!awaitingRestart && eventRevision.current === startingRevision) receiveState(result.state)
            if (!result.accepted || !result.completed) {
                setActionError(result.state.message || 'The update action could not finish. Try again.')
                setIsModalOpen(true)
            }
            return result
        } catch {
            setActionError(action === 'install' ? 'Could not start the installation. Try again.' : action === 'download' ? 'Could not download the update. Try again.' : 'Could not check for updates. Try again.')
            setIsModalOpen(true)
            return null
        } finally {
            if (!awaitingRestart) {
                pendingActionRef.current = null
                setPendingAction(null)
            }
        }
    }

    const resumePreviousAgent = async () => {
        if (!window.devscope.updates.resumePreviousAgent) return null
        const result = await runAction('check', () => window.devscope.updates.resumePreviousAgent!())
        if (result?.accepted && result.completed) setIsModalOpen(false)
        return result
    }
    const checkForUpdates = () => runAction('check', () => window.devscope.updates.checkForUpdates())
    const downloadUpdate = () => {
        setLaterDownloadedVersion(null)
        return runAction('download', () => window.devscope.updates.downloadUpdate())
    }
    const refreshInstallPlan = async () => {
        const version = installConfirmationRef.current
        if (!version || pendingActionRef.current) return
        const generation = ++preflightGeneration.current
        setInstallPreflightPending(true); setActionError(null)
        installPlanRef.current = null; setInstallPlan(null)
        try {
            if (!window.devscope.updates.preflightInstall) throw new Error('Use the updated Desktop app to review this installation.')
            const plan = await window.devscope.updates.preflightInstall()
            if (generation !== preflightGeneration.current || installConfirmationRef.current !== version) return
            if (plan.version !== version || plan.agentServerUpdate !== true) throw new Error('The update changed. Review it again.')
            installPlanRef.current = plan; setInstallPlan(plan)
        } catch (error) {
            if (generation !== preflightGeneration.current) return
            setActionError(error instanceof Error ? error.message : 'Could not check the agent.')
        } finally { if (generation === preflightGeneration.current) setInstallPreflightPending(false) }
    }
    // A backgrounded review may outlive its one-minute plan. Renew only
    // the observation, never consent or a stop-blockers decision.
    useEffect(() => {
        if (!installConfirmationVersion || !installPlan || installPlan.state === 'unknown' || pendingAction || installPreflightPending) return
        const expires = Date.parse(installPlan.expiresAt)
        if (!Number.isFinite(expires)) return
        const timer = window.setTimeout(() => {
            if (installPlanRef.current === installPlan) void refreshInstallPlan()
        }, Math.max(1_000, expires - Date.now() - 10_000))
        return () => window.clearTimeout(timer)
    }, [installPlan, installConfirmationVersion, pendingAction, installPreflightPending])
    // Every renderer entry point reviews the agent before any installer IPC.
    const installUpdate = async (): Promise<DevScopeUpdateActionResult | null> => {
        if (pendingActionRef.current) return null
        const version = installableUpdateVersion(stateRef.current)
        if (!version) { setIsModalOpen(true); return null }
        installConfirmationRef.current = version
        setInstallConfirmationVersion(version)
        setIsModalOpen(false)
        await refreshInstallPlan()
        return null
    }
    const cancelInstallUpdate = () => {
        if (pendingActionRef.current === 'install') return
        preflightGeneration.current++
        if (installConfirmationRef.current) setLaterDownloadedVersion(installConfirmationRef.current)
        installPlanRef.current = null; setInstallPlan(null); setInstallPreflightPending(false)
        void window.devscope.updates.deferInstall?.().catch(() => undefined)
        installConfirmationRef.current = null
        setInstallConfirmationVersion(null)
    }
    const confirmInstallUpdate = async (stopBlockers = false): Promise<DevScopeUpdateActionResult | null> => {
        const version = installConfirmationRef.current
        const plan = installPlanRef.current
        if (!version || version !== installableUpdateVersion(stateRef.current) || pendingActionRef.current || installPreflightPending || !plan || plan.state === 'unknown') return null
        if (plan !== installPlan || (plan.state === 'blocked') !== stopBlockers) return null
        const expires = Date.parse(plan.expiresAt)
        if (!Number.isFinite(expires) || expires <= Date.now() + 2_000) {
            await refreshInstallPlan()
            return null
        }
        const result = await runAction('install', () => window.devscope.updates.installUpdate({ planId: plan.id, stopBlockers }))
        if (result?.accepted && result.completed) {
            installConfirmationRef.current = null; setInstallConfirmationVersion(null)
        } else {
            installPlanRef.current = null; setInstallPlan(null)
            // A live confirmation can show its own error and Refresh action.
            // An expired native request needs the status/error modal instead.
            if (installConfirmationRef.current) setIsModalOpen(false)
        }
        return result
    }

    useEffect(() => {
        if (updateState?.externalInstaller && !installConfirmationRef.current) void installUpdate()
    }, [updateState?.externalInstaller?.id, pendingAction])

    const skipAvailableVersion = () => {
        if (!updateState?.availableVersion) return
        writeSkippedVersion(updateState.availableVersion)
        setSkippedVersion(updateState.availableVersion)
        setIsModalOpen(false)
    }

    const clearSkippedVersion = () => {
        writeSkippedVersion(null)
        setSkippedVersion(null)
    }

    const dismissUpdateSuccessToast = () => {
        setUpdateSuccessToast((current) => current ? { ...current, isVisible: false } : current)
    }

    const remindLater = () => {
        if (updateState?.downloadedVersion) {
            setLaterDownloadedVersion(updateState.downloadedVersion)
        }
        setIsModalOpen(false)
    }

    const shouldShowPrompt = useMemo(() => {
        if (!updateState?.enabled || updateState.installationRecovery || updateState.externalInstaller) return false

        if (updateState.status === 'available') {
            return Boolean(updateState.availableVersion && updateState.availableVersion !== skippedVersion)
        }

        if (updateState.status === 'downloading') {
            return true
        }

        if (updateState.status === 'downloaded') {
            return Boolean(
                updateState.downloadedVersion
                && updateState.downloadedVersion !== laterDownloadedVersion
            )
        }

        return false
    }, [
        laterDownloadedVersion,
        skippedVersion,
        updateState?.availableVersion,
        updateState?.downloadedVersion,
        updateState?.enabled,
        updateState?.installationRecovery,
        updateState?.externalInstaller,
        updateState?.status
    ])

    const value: AppUpdatesContextValue = {
        updateState,
        pendingAction,
        actionError,
        installConfirmationVersion,
        installPlan,
        installPreflightPending,
        refreshInstallPlan,
        resumePreviousAgent,
        confirmInstallUpdate,
        cancelInstallUpdate,
        isModalOpen,
        shouldShowPrompt,
        skippedVersion,
        updateSuccessToast,
        statusTone: resolveUpdateTone(updateState),
        openModal: () => setIsModalOpen(true),
        closeModal: () => setIsModalOpen(false),
        dismissUpdateSuccessToast,
        checkForUpdates,
        downloadUpdate,
        installUpdate,
        skipAvailableVersion,
        remindLater,
        clearSkippedVersion
    }

    return (
        <AppUpdatesContext.Provider value={value}>
            {children}
        </AppUpdatesContext.Provider>
    )
}

function useAppUpdatesContext(): AppUpdatesContextValue {
    const context = useContext(AppUpdatesContext)
    if (!context) {
        throw new Error('useAppUpdates must be used within AppUpdatesProvider')
    }
    return context
}

export function useAppUpdates(): AppUpdatesContextValue {
    return useAppUpdatesContext()
}

export function useAppUpdateState(): DevScopeUpdateState | null {
    return useAppUpdatesContext().updateState
}

export function getUpdateActionLabel(updateState: DevScopeUpdateState | null): string {
    if (!updateState) return 'Updates unavailable'
    if (updateState.installationRecovery === 'available') return 'Resume the previous agent'
    if (updateState.installationRecovery === 'waiting') return 'Verifying installation'
    if (updateState.installationRecovery === 'repair') return 'Repair installation'
    if (!updateState.enabled) {
        return 'Automatic updates unavailable'
    }
    switch (updateState.status) {
        case 'checking':
            return 'Checking for updates...'
        case 'available':
            return updateState.availableDisplayVersion
                ? `Update available: ${updateState.availableDisplayVersion}`
                : 'Update available'
        case 'downloading':
            return updateState.downloadPercent !== null
                ? `Downloading ${Math.round(updateState.downloadPercent)}%`
                : 'Downloading update...'
        case 'downloaded':
            return updateState.downloadedDisplayVersion
                ? `Ready to install: ${updateState.downloadedDisplayVersion}`
                : 'Ready to install'
        case 'up-to-date':
            return updateState.checkedAt ? 'Up to date' : 'Check for updates'
        case 'error':
            return updateState.message || 'Update failed'
        default:
            return 'Check for updates'
    }
}
