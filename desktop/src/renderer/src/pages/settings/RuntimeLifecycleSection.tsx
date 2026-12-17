import { useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { runtimeLifecyclePresentation, type RuntimeActivationStatus } from '@shared/runtime-activation'
import type { AgentUpdatePlan } from '@shared/agent-update'
import { AgentUpdateDialog, updateBlockerRows } from '@/components/updates/AgentUpdateDialog'
import { useRuntimeConnection } from '@/lib/runtime-connection'
import { SettingsButton, SettingsRow, SettingsSection } from './settings-layout'
import { SettingsInfoTooltip } from './SettingsInfoTooltip'
import { SettingsDetails } from './SettingsDetails'
import { createSettingsRowTargetId } from './settings-search'
import { SettingsKeyValueList } from './SettingsKeyValueList'

export function RuntimeLifecycleSection() {
    const runtime = useRuntimeConnection()
    const lifecycle = runtimeLifecyclePresentation(runtime.state)
    const api = window.devscope.runtimeActivation
    const [pending, setPending] = useState<'refresh' | 'activate' | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [review, setReview] = useState(false)
    const [plan, setPlan] = useState<AgentUpdatePlan | null>(null)
    const inFlight = useRef(false)
    const activating = useRef(false)
    const reviewGeneration = useRef(0)
    const toPlan = (state: RuntimeActivationStatus): AgentUpdatePlan => {
        const view = runtimeLifecyclePresentation(state)
        return { id: state.instance?.instanceId || '', version: state.installation?.appVersion || '', agentServerUpdate: true,
            state: view.codeState !== 'pending' || !view.activityKnown ? 'unknown' : view.blockers.length ? 'blocked' : 'ready',
            instanceId: state.instance?.instanceId, namespaceId: state.instance?.namespaceId, activity: state.activity,
            expiresAt: new Date(Date.now() + 60_000).toISOString() }
    }
    const refresh = async (forReview = false) => {
        if (inFlight.current || !api?.refresh) return
        const generation = ++reviewGeneration.current
        inFlight.current = true; setPending('refresh'); setError(null)
        if (forReview) { setReview(true); setPlan(null) }
        try {
            const state = await api.refresh()
            if (forReview && generation === reviewGeneration.current) setPlan(toPlan(state))
        } catch (reason) { setError(reason instanceof Error ? reason.message : 'Could not confirm agent status.') }
        finally { inFlight.current = false; setPending(null) }
    }
    const activate = async (stopBlockers: boolean) => {
        if (inFlight.current || !api?.activateUpdate || !plan?.instanceId) return
        if (Date.parse(plan.expiresAt) <= Date.now()) { setError('The check expired. Review again.'); setPlan(null); return }
        inFlight.current = true; activating.current = true; setPending('activate'); setError(null)
        try {
            const result = await api.activateUpdate({ expectedInstanceId: plan.instanceId, stopBlockers })
            if (runtimeLifecyclePresentation(result).codeState !== 'current') throw new Error('Work changed. Refresh and review again.')
            setReview(false); setPlan(null)
        } catch (reason) { setError(reason instanceof Error ? reason.message : 'The agent update did not finish.'); setPlan(null) }
        finally { inFlight.current = false; activating.current = false; setPending(null) }
    }
    const updateReady = lifecycle.codeState === 'pending'
    const canReview = updateReady && Boolean(api?.activateUpdate && api.refresh)
    const connecting = runtime.state.connection === 'connecting' || runtime.state.phase === 'checking' || runtime.state.phase === 'restarting'
    const delayed = runtime.state.errorCode === 'AGENT_SERVER_HEARTBEAT_DELAYED'
    const tone = pending || connecting ? 'info' : error && !review ? 'danger' : delayed && runtime.live ? 'warning' : runtime.tone
    const status = pending === 'refresh' ? 'Refreshing' : pending === 'activate' ? 'Updating' : error && !review ? 'Check failed' : runtime.detail
    const title = <span role="status" aria-label={`Agent background server: ${status}`} title={status} style={{ color: `var(--status-${tone})` }}>Agent background server</span>
    const description = !api?.activateUpdate ? 'This connection is read-only.'
        : !runtime.live ? (connecting ? 'Connecting to the server…' : runtime.detail)
        : delayed ? 'The last status update was delayed.'
        : updateReady ? lifecycle.blockers.length ? 'Update ready. Work is still running.' : 'Update ready. Review before updating.'
        : lifecycle.codeState === 'current' ? 'Chats continue when you close this window.' : 'Active code is not confirmed.'
    const short = (value?: string | null) => value ? <span className="font-mono" title={value}>{value.slice(0, 12)}</span> : 'Not confirmed'
    return <>
        <SettingsSection title="Background agent">
            <SettingsRow searchTargetId={createSettingsRowTargetId('Background agent', 'Connection')}
                title={title} description={description} info={runtime.message}
                control={canReview ? <SettingsButton disabled={pending !== null} onClick={() => void refresh(true)}>{pending === 'refresh' ? 'Refreshing…' : pending === 'activate' ? 'Updating…' : 'Review update'}</SettingsButton>
                    : api?.refresh ? <SettingsButton disabled={pending !== null || connecting} onClick={() => void refresh()}>
                        <RefreshCw size={12} className={pending === 'refresh' ? 'animate-spin motion-reduce:animate-none' : ''} />
                        {pending === 'refresh' ? 'Refreshing…' : connecting ? 'Connecting…' : runtime.live ? 'Refresh' : 'Reconnect'}
                    </SettingsButton> : undefined} />
            {error && !review ? <div role="alert" className="flex items-center gap-1 px-4 py-2 text-[12px] text-[var(--status-danger)]">Agent check failed.<SettingsInfoTooltip label="Agent error">{error}</SettingsInfoTooltip></div> : null}
            <SettingsDetails label="Agent details">
                <SettingsKeyValueList label="Agent details" items={[
                    { id: 'code', label: 'Agent update', searchTargetId: createSettingsRowTargetId('Background agent', 'Agent update'),
                        value: updateReady ? 'Update ready' : lifecycle.codeState === 'current' ? 'Installed code is running.' : 'Active code is not confirmed.',
                        info: 'Installed and active code are checked separately. Updates never stop work without your confirmation.' },
                    ...(lifecycle.blockers.length ? updateBlockerRows.flatMap(([key, label]) => {
                        const count = runtime.state.activity?.[key]
                        return count ? [{ id: key, label, value: count }] : []
                    }) : []),
                    { id: 'app', label: 'Desktop version', value: runtime.state.installation?.appVersion || 'Not confirmed' },
                    { id: 'installed', label: 'Installed agent code', value: short(runtime.state.expectedRuntimeRevision) },
                    { id: 'active', label: 'Last observed agent code', value: short(runtime.state.instance?.runtimeRevision) },
                    { id: 'instance', label: 'Last observed instance', value: runtime.state.instance?.instanceId.slice(0, 12) || 'Not confirmed' },
                    { id: 'confirmed', label: 'Last confirmed', value: runtime.state.lastConfirmedAt ? new Date(runtime.state.lastConfirmedAt).toLocaleString() : 'Not confirmed' }
                ]} />
            </SettingsDetails>
        </SettingsSection>
        {review ? <AgentUpdateDialog kind="runtime" plan={plan} checking={pending === 'refresh'} busy={pending === 'activate'} error={error}
            onLater={() => { if (!activating.current) { reviewGeneration.current++; setReview(false); setPlan(null); setError(null) } }}
            onRefresh={() => void refresh(true)} onConfirm={stop => void activate(stop)} /> : null}
    </>
}
