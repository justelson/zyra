import { useEffect, useState } from 'react'
import wordmark from '@/assets/branding/zyra-wordmark.svg'
import { AnimatedHeight } from '@/components/ui/AnimatedHeight'
import { buildMetadata } from '@shared/distribution-identity'
import { addOverlayEventListener, createOverlayPortal as createPortal } from '@/components/ui/native-overlay-portal'
import {
    ArrowUpRight,
    CheckCircle2,
    ChevronDown,
    Copy,
    Download,
    ExternalLink,
    RefreshCw,
    Rocket,
    X
} from 'lucide-react'
import type { DevScopeUpdateState } from '@shared/contracts/devscope-api'
import { getUpdateActionLabel, useAppUpdates } from '@/lib/app-updates'
import { cn } from '@/lib/utils'

function formatCheckedAt(checkedAt: string | null): string | null {
    if (!checkedAt) return null

    const parsed = new Date(checkedAt)
    if (Number.isNaN(parsed.getTime())) return null

    return parsed.toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
    })
}

function resolveStatusAccent(statusTone: ReturnType<typeof useAppUpdates>['statusTone']): string {
    switch (statusTone) {
        case 'checking':
        case 'downloading':
            return 'text-sky-300'
        case 'available':
            return 'text-amber-300'
        case 'downloaded':
            return 'text-emerald-300'
        case 'up-to-date':
            return 'text-emerald-200'
        case 'error':
            return 'text-red-300'
        default:
            return 'text-white/80'
    }
}

function resolveStatusOrb(statusTone: ReturnType<typeof useAppUpdates>['statusTone']): string {
    switch (statusTone) {
        case 'checking':
        case 'downloading':
            return 'bg-sky-400'
        case 'available':
            return 'bg-amber-400'
        case 'downloaded':
            return 'bg-emerald-400'
        case 'up-to-date':
            return 'bg-emerald-300'
        case 'error':
            return 'bg-red-400'
        default:
            return 'bg-white/35'
    }
}

const preview = buildMetadata?.distribution === 'preview'
const productName = preview ? 'Zyra Preview' : import.meta.env.DEV ? 'Zyra Dev' : 'Zyra'

function InstalledVersion({ version }: { version: string }) {
    const [notice, setNotice] = useState('')
    useEffect(() => {
        if (!notice) return
        const timer = window.setTimeout(() => setNotice(''), 1800)
        return () => window.clearTimeout(timer)
    }, [notice])
    return <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[13px] text-[var(--settings-text-secondary)]">
        <code className="select-text [overflow-wrap:anywhere]">{version}</code>
        <button type="button" className="inline-flex h-6 w-7 items-center justify-center rounded hover:bg-[var(--settings-control-hover)]" title="Copy version" aria-label="Copy version"
            onClick={async () => {
                try { await navigator.clipboard.writeText(version); setNotice('Copied') }
                catch { setNotice('Select the version to copy it') }
            }}><Copy size={13} /></button>
        <span role="status" className="text-xs">{notice}</span>
    </div>
}

function resolveUpdateDescription(updateState: DevScopeUpdateState): string {
    if (updateState.installationRecovery === 'waiting') return 'Waiting for the installer to close and checking the installed files.'
    if (updateState.installationRecovery === 'repair') return 'Zyra could not verify the previous installation. Run the installer again to repair it before starting the agent.'
    if (updateState.installationRecovery === 'available') return 'The update didn’t finish. Zyra verified your previous installation. Resume the agent to return to your chats.'
    switch (updateState.status) {
        case 'disabled':
            return preview ? 'Preview builds skip automatic updates. Install the next preview manually.'
                : updateState.disabledReason || 'Use the release page to download updates manually.'
        case 'checking':
            return 'Looking for a newer build on the selected release channel.'
        case 'available':
            return updateState.availableDisplayVersion ? `${updateState.availableDisplayVersion} is available to download.` : 'An update is available to download.'
        case 'downloading':
            return 'The update package is downloading in the background.'
        case 'downloaded':
            return 'An update is ready. Zyra will restart to finish installing it.'
        case 'up-to-date':
            return 'This installation matches the latest published build.'
        case 'error':
            return 'Zyra could not complete the update operation.'
        default:
            return 'Check the release channel without leaving the app.'
    }
}

const updateActionBase = 'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45'
const updateActionSecondary = `${updateActionBase} border border-[var(--settings-border)] bg-[var(--settings-control)] text-[var(--settings-text-secondary)] hover:border-[var(--settings-border-strong)] hover:bg-[var(--settings-control-hover)] hover:text-[var(--settings-text)]`
const updateActionGhost = `${updateActionBase} text-[var(--settings-text-muted)] hover:bg-[var(--settings-control-hover)] hover:text-[var(--settings-text)]`
const updateActionPrimary = 'inline-flex min-h-[34px] items-center justify-center gap-1.5 rounded-[7px] bg-[var(--accent-primary)] px-3.5 text-[13px] font-semibold text-[var(--accent-on-primary)] hover:brightness-110 disabled:opacity-45 max-[460px]:px-3 max-[460px]:text-[13px] max-[355px]:w-full'

function ExternalReleaseButton({
    href,
    label,
    className
}: {
    href: string
    label: string
    className?: string
}) {
    return (
        <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(updateActionSecondary, className)}
        >
            <ExternalLink size={13} />
            {label}
        </a>
    )
}

function UpdateActionRow() {
    const {
        updateState,
        pendingAction,
        resumePreviousAgent,
        checkForUpdates,
        downloadUpdate,
        installUpdate,
        skipAvailableVersion,
        remindLater,
        clearSkippedVersion
    } = useAppUpdates()

    if (!updateState) return null

    const isBusy = pendingAction !== null
    if (updateState.installationRecovery === 'available') {
        return <button type="button" disabled={isBusy} onClick={() => { void resumePreviousAgent() }} className={updateActionPrimary}>
            {isBusy ? 'Resuming…' : 'Resume agent'}
        </button>
    }
    if (updateState.installationRecovery === 'waiting') return <span className={updateActionSecondary}>Verifying installation…</span>
    if (updateState.installationRecovery === 'repair') return <ExternalReleaseButton href={updateState.releasePageUrl} label="View releases" />

    switch (updateState.status) {
        case 'disabled':
            return <a className={updateActionPrimary} href={updateState.releasePageUrl} target="_blank" rel="noopener noreferrer">View releases <ArrowUpRight size={16} /></a>
        case 'available':
            return (
                <div className="flex flex-wrap items-center justify-end gap-2">
                    <button type="button" onClick={skipAvailableVersion} className={updateActionGhost}>Skip version</button>
                    <ExternalReleaseButton href={updateState.releasePageUrl} label="Release notes" />
                    <button type="button" disabled={isBusy} onClick={() => { void downloadUpdate() }} className={updateActionPrimary}>
                        <Download size={13} />
                        {pendingAction === 'download' ? 'Downloading…' : 'Download update'}
                    </button>
                </div>
            )
        case 'downloading':
            return (
                <div className="flex flex-wrap items-center justify-end gap-2">
                    <ExternalReleaseButton href={updateState.releasePageUrl} label="Release notes" />
                    <span className={cn(updateActionSecondary, 'text-[var(--status-info)]')}>
                        <RefreshCw size={13} className="animate-spin" />
                        Downloading…
                    </span>
                </div>
            )
        case 'downloaded':
            return (
                <div className="flex flex-wrap items-center justify-end gap-2">
                    <button type="button" onClick={remindLater} className={updateActionGhost}>Later</button>
                    <button type="button" disabled={isBusy} onClick={() => { void installUpdate() }} className={updateActionPrimary}>
                        {pendingAction === 'install' ? 'Preparing…' : 'Install update'}
                    </button>
                </div>
            )
        case 'checking':
            return (
                <div className="flex flex-wrap items-center justify-end gap-2">
                    <ExternalReleaseButton href={updateState.releasePageUrl} label="Release page" />
                    <span className={cn(updateActionSecondary, 'text-[var(--status-info)]')}>
                        <RefreshCw size={13} className="animate-spin" />
                        Checking…
                    </span>
                </div>
            )
        case 'error':
            return (
                <div className="flex flex-wrap items-center justify-end gap-2">
                    <ExternalReleaseButton href={updateState.releasePageUrl} label="Latest release" />
                    {updateState.availableVersion ? (
                        <button type="button" disabled={isBusy} onClick={() => { void downloadUpdate() }} className={updateActionSecondary}>Download again</button>
                    ) : null}
                    {updateState.downloadedVersion ? (
                        <button type="button" disabled={isBusy} onClick={() => { void installUpdate() }} className={updateActionSecondary}>Install again</button>
                    ) : null}
                    <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                            clearSkippedVersion()
                            void checkForUpdates()
                        }}
                        className={updateActionPrimary}
                    >
                        <RefreshCw size={13} className={cn(pendingAction === 'check' && 'animate-spin')} />
                        Check again
                    </button>
                </div>
            )
        default:
            return (
                <div className="flex flex-wrap items-center justify-end gap-2">
                    <ExternalReleaseButton href={updateState.releasePageUrl} label="Release page" />
                    <button
                        type="button"
                        disabled={isBusy || !updateState.enabled}
                        onClick={() => {
                            clearSkippedVersion()
                            void checkForUpdates()
                        }}
                        className={updateActionPrimary}
                    >
                        <RefreshCw size={13} className={cn(pendingAction === 'check' && 'animate-spin')} />
                        {updateState.status === 'up-to-date' ? 'Check again' : 'Check for updates'}
                    </button>
                </div>
            )
    }
}

export function UpdatePromptCenter() {
    const [detailsOpen, setDetailsOpen] = useState(false)
    const {
        updateState,
        actionError,
        isModalOpen,
        shouldShowPrompt,
        pendingAction,
        closeModal,
        openModal,
        downloadUpdate,
        installUpdate,
        remindLater,
        skipAvailableVersion,
        updateSuccessToast,
        dismissUpdateSuccessToast,
        statusTone
    } = useAppUpdates()

    useEffect(() => {
        if (!isModalOpen) return
        return addOverlayEventListener('keydown', event => {
            if ((event.target as Node | null)?.ownerDocument?.querySelector('dialog[open]')) return
            if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); closeModal() }
        })
    }, [isModalOpen, closeModal])

    useEffect(() => {
        if (!isModalOpen) { setDetailsOpen(false); return }
        const originalOverflow = document.body.style.overflow
        document.body.style.overflow = 'hidden'
        return () => {
            document.body.style.overflow = originalOverflow
        }
    }, [isModalOpen])

    if (!updateState) return null

    const checkedAtLabel = formatCheckedAt(updateState.checkedAt)
    const statusLabel = getUpdateActionLabel(updateState)
    const statusAccent = resolveStatusAccent(statusTone)
    const statusOrb = resolveStatusOrb(statusTone)
    const downloadPercent = Math.max(0, Math.min(100, updateState.downloadPercent ?? 0))
    const detailMessage = actionError || (updateState.message && updateState.message !== updateState.disabledReason
        ? updateState.message
        : null)
    const offeredVersion = updateState.downloadedDisplayVersion
        || updateState.availableDisplayVersion
        || updateState.downloadedVersion
        || updateState.availableVersion
        || null
    const offeredVersionLabel = updateState.status === 'downloaded' ? 'Ready to install' : 'Available version'

    const prompt = shouldShowPrompt ? (
        <div className="fixed bottom-4 right-4 z-[140] w-full max-w-md rounded-2xl border border-white/10 bg-sparkle-card/95 p-4 shadow-2xl backdrop-blur-xl">
            <div className="flex items-start gap-3">
                <div className={cn('mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/[0.03]', statusAccent)}>
                    {updateState.status === 'downloaded' ? (
                        <CheckCircle2 size={18} />
                    ) : updateState.status === 'available' ? (
                        <Rocket size={18} />
                    ) : (
                        <RefreshCw size={18} className="animate-spin" />
                    )}
                </div>
                <div className="min-w-0 flex-1">
                    <button
                        type="button"
                        onClick={openModal}
                        className="w-full text-left"
                    >
                        <div className="flex items-center gap-2">
                            <p className="text-sm font-semibold text-sparkle-text">
                                {updateState.status === 'downloaded'
                                    ? 'Download ready'
                                    : updateState.status === 'available'
                                        ? 'Update available'
                                        : 'Downloading update'}
                            </p>
                            <span className={cn('h-2 w-2 rounded-full', statusOrb)} />
                        </div>
                        <p className="mt-1 text-sm text-sparkle-text-secondary">
                            {statusLabel}
                        </p>
                    </button>

                    {updateState.status === 'downloading' && (
                        <div className="mt-3">
                            <div className="h-2 overflow-hidden rounded-full bg-white/[0.06]">
                                <div
                                    className="h-full bg-sky-400 transition-[width] duration-300"
                                    style={{ width: `${downloadPercent}%` }}
                                />
                            </div>
                            <p className="mt-2 text-xs text-sparkle-text-muted">
                                {Math.round(downloadPercent)}% downloaded
                            </p>
                        </div>
                    )}

                    {updateState.status === 'available' && (
                        <div className="mt-3 flex items-center justify-end gap-2">
                            <button
                                type="button"
                                onClick={skipAvailableVersion}
                                className="rounded-lg border border-white/10 px-3 py-1.5 text-sm text-white/70 transition-colors hover:border-white/20 hover:bg-white/[0.03] hover:text-white"
                            >
                                Skip
                            </button>
                            <button
                                type="button"
                                disabled={pendingAction === 'download'}
                                onClick={() => { void downloadUpdate() }}
                                className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-amber-500/15 px-3 py-1.5 text-sm text-amber-200 transition-colors hover:border-white/20 hover:bg-amber-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                                <Download size={15} />
                                {pendingAction === 'download' ? 'Downloading...' : 'Download'}
                            </button>
                        </div>
                    )}

                    {updateState.status === 'downloaded' && (
                        <div className="mt-3 flex items-center justify-end gap-2">
                            <button
                                type="button"
                                onClick={remindLater}
                                className="rounded-lg border border-white/10 px-3 py-1.5 text-sm text-white/70 transition-colors hover:border-white/20 hover:bg-white/[0.03] hover:text-white"
                            >
                                Later
                            </button>
                            <button
                                type="button"
                                disabled={pendingAction === 'install'}
                                onClick={() => { void installUpdate() }}
                                className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-emerald-500/15 px-3 py-1.5 text-sm text-emerald-200 transition-colors hover:border-white/20 hover:bg-emerald-500/20 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                                <Rocket size={15} />
                                {pendingAction === 'install' ? 'Restarting...' : 'Install & restart'}
                            </button>
                        </div>
                    )}
                </div>
            </div>
        </div>
    ) : null

    const successToast = updateSuccessToast && !updateState.installationRecovery ? (
        <div
            className={cn(
                'fixed bottom-4 right-4 z-[145] w-full max-w-sm rounded-xl border border-emerald-400/20 bg-sparkle-card/95 p-3 shadow-2xl backdrop-blur-xl transition-all duration-150',
                updateSuccessToast.isVisible
                    ? 'translate-y-0 opacity-100'
                    : 'translate-y-2 opacity-0'
            )}
        >
            <div className="flex items-start gap-3">
                <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-emerald-400/20 bg-emerald-500/12 text-emerald-200">
                    <CheckCircle2 size={17} />
                </div>
                <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-sparkle-text">
                        Update successful
                    </p>
                    <p className="mt-0.5 truncate text-sm text-sparkle-text-secondary">
                        Running {updateSuccessToast.versionLabel}
                    </p>
                </div>
                <button
                    type="button"
                    onClick={dismissUpdateSuccessToast}
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-white/55 transition-colors hover:bg-white/[0.05] hover:text-white"
                    aria-label="Dismiss update success"
                >
                    <X size={15} />
                </button>
            </div>
        </div>
    ) : null

    const modal = isModalOpen && typeof document !== 'undefined'
        ? createPortal(
            <div
                className="fixed inset-0 z-[150] flex items-center justify-center bg-[color-mix(in_srgb,var(--color-bg)_68%,transparent)] p-4 backdrop-blur-[3px] animate-fadeIn max-[460px]:p-2.5"
                onClick={closeModal}
            >
                <section
                    role="dialog"
                    aria-modal="true"
                    aria-labelledby="update-center-title"
                    className="flex max-h-[calc(100vh-40px)] w-full max-w-[448px] flex-col overflow-hidden rounded-xl border border-[var(--settings-border-strong)] bg-[var(--settings-popover)] text-[var(--settings-text)] shadow-[0_24px_80px_color-mix(in_srgb,var(--color-bg)_70%,transparent)]"
                    onClick={(event) => event.stopPropagation()}
                >
                    <header className="flex shrink-0 items-center justify-between pl-5 pr-3 pt-3">
                        <h2 id="update-center-title" className="text-sm font-semibold">Update Center</h2>
                        <button
                            type="button"
                            onClick={closeModal}
                            aria-label="Close Update Center"
                            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--settings-text-muted)] transition-colors hover:bg-[var(--settings-control-hover)] hover:text-[var(--settings-text)]"
                        >
                            <X size={17} />
                        </button>
                    </header>

                    <div className="min-h-0 overflow-y-auto px-5 py-5">
                        <div>
                            <div className="flex items-center gap-3">
                                <span aria-hidden="true" className="mx-[13px] my-[7px] h-[42px] w-[30px] shrink-0 bg-[var(--accent-primary)]"
                                    style={{ mask: `url(${JSON.stringify(wordmark)}) left center / auto 100% no-repeat` }} />
                                <div className="min-w-0">
                                    <h3 className="text-[19px] font-semibold leading-tight tracking-[-0.4px]">{productName}</h3>
                                    <InstalledVersion version={updateState.currentDisplayVersion} />
                                </div>
                            </div>
                            <p role="status" className="mt-3 text-pretty text-[13px] leading-5 text-[var(--settings-text-secondary)]">{resolveUpdateDescription(updateState)}</p>

                            {detailMessage ? (
                                <div className={cn(
                                    'mt-4 border-l-2 px-3 py-2 text-[12px] leading-5',
                                    updateState.status === 'error'
                                        ? 'border-[var(--status-danger)] bg-[color-mix(in_srgb,var(--status-danger)_7%,transparent)] text-[color-mix(in_srgb,var(--status-danger)_78%,var(--settings-text))]'
                                        : 'border-[var(--status-warning)] bg-[color-mix(in_srgb,var(--status-warning)_7%,transparent)] text-[color-mix(in_srgb,var(--status-warning)_78%,var(--settings-text))]'
                                )}>
                                    {detailMessage}
                                </div>
                            ) : null}

                            {updateState.status === 'downloading' ? (
                                <div className="mt-5 border-t border-[var(--settings-divider)] pt-4">
                                    <div className="flex items-center justify-between gap-3 text-[11px] font-medium text-[var(--settings-text-secondary)]">
                                        <span>Downloading update package</span>
                                        <span className="font-mono text-[var(--settings-text)]">{Math.round(downloadPercent)}%</span>
                                    </div>
                                    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--settings-track)]">
                                        <div
                                            className="h-full rounded-full bg-[var(--status-info)] transition-[width] duration-300"
                                            style={{ width: `${downloadPercent}%` }}
                                        />
                                    </div>
                                </div>
                            ) : null}
                        </div>

                        <AnimatedHeight isOpen={detailsOpen} duration={240}>
                        <dl id="update-build-details" className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 border-t border-[var(--settings-divider)] pt-3.5 text-[13px] [&>dt]:text-[var(--settings-text-secondary)] [&>dd]:text-right [&>dd]:[overflow-wrap:anywhere]">
                            {offeredVersion && <><dt>{offeredVersionLabel}</dt><dd className="font-mono">{offeredVersion}</dd></>}
                            <dt>{updateState.enabled ? 'Release channel' : 'Configured channel'}</dt>
                            <dd><span className="capitalize">{updateState.channel}</span>{!updateState.enabled && ' (inactive)'}</dd>
                            <dt>Last checked</dt><dd>{checkedAtLabel || 'Never'}</dd>
                            <dt>Release source</dt><dd className="font-mono text-xs">{updateState.repository}</dd>
                        </dl>
                        </AnimatedHeight>
                    </div>

                    <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--settings-divider)] px-5 py-3 max-[355px]:flex-col-reverse">
                        <button type="button" aria-expanded={detailsOpen} aria-controls="update-build-details" onClick={() => setDetailsOpen(open => !open)}
                            className="inline-flex h-8 items-center gap-1 text-[13px] text-[var(--settings-text-secondary)] hover:text-[var(--settings-text)]">
                            Build details <ChevronDown size={15} className={cn('transition-transform motion-reduce:transition-none', detailsOpen && 'rotate-180')} />
                        </button>
                        <UpdateActionRow />
                    </footer>
                </section>
            </div>,
            document.body
        )
        : null

    return (
        <>
            {successToast}
            {prompt}
            {modal}
        </>
    )
}
