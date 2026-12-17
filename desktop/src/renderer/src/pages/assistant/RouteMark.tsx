import { OpenAiLogo } from '@/components/ui/OpenAiLogo'
import { OpenCodeLogo } from '@/components/ui/OpenCodeLogo'
import { cn } from '@/lib/utils'
import { Zap } from 'lucide-react'
import { modelRouteLabel, type AssistantSpeedPreference } from './assistant-model-groups'
import { SettingsProviderIcon } from '../settings/SettingsProviderIcon'

export function SpeedBolt({ speed, size = 14 }: { speed: AssistantSpeedPreference; size?: number }) {
    return <span aria-hidden="true" className="relative inline-flex shrink-0 items-center justify-center" style={{ width: size, height: size }}>
        {speed === 'ultrafast' && <Zap size={size} strokeWidth={2.2} fill="currentColor" className="absolute -top-0.5 -right-0.5" />}
        <Zap size={size} strokeWidth={2.2} fill={speed ? 'currentColor' : 'transparent'} className={cn(
            'relative transition-[fill,transform] duration-200 ease-out motion-reduce:transition-none',
            speed === 'ultrafast' && '-translate-x-0.5 translate-y-0.5 [filter:drop-shadow(1px_-1px_0_var(--color-bg))]',
            !speed && 'scale-90 -rotate-[8deg]'
        )} />
    </span>
}

export function RouteMark({ id, speed, summary }: { id: string; speed?: AssistantSpeedPreference; summary?: boolean }) {
    if (!speed && !summary) return <ProviderMark id={id} />
    const label = speed === 'ultrafast' ? 'Ultra Fast' : 'Fast'
    return <span className="relative isolate inline-flex shrink-0 items-center pr-1">
        <span className={cn('inline-flex', summary && 'opacity-80')}><ProviderMark id={id} /></span>
        {speed && <span data-model-speed={label} title={label} className={cn('absolute right-0 z-10 inline-flex text-[#ffb000] [filter:drop-shadow(-1px_0_0_var(--color-bg))_drop-shadow(0_-1px_0_var(--color-bg))]', id.startsWith('opencode-harness/') ? '-top-0.5' : '-bottom-0.5')}>
            <SpeedBolt speed={speed} size={11} />
            <span className="sr-only">{label}</span>
        </span>}
    </span>
}

function ProviderMark({ id }: { id: string }) {
    const harness = id.startsWith('opencode-harness/')
    const maker = /gemini|gemma/i.test(id) ? 'gemini' : /claude|anthropic/i.test(id) ? 'claude' : null
    const openai = isGptFamilyModel({id}) || /openai[/-]|\/gpt-/i.test(id)
    if (!maker && !openai && !harness) {
        const provider = id.split('/')[0]
        if (!provider || !id.includes('/')) return null
        return <span role="img" aria-label={modelRouteLabel(id)} className="inline-flex shrink-0"><SettingsProviderIcon provider={provider} size={13} /></span>
    }
    return <span role="img" aria-label={modelRouteLabel(id)} title={modelRouteLabel(id)} className="relative inline-flex h-4 shrink-0 items-center" style={{width: harness && (maker || openai) ? 20 : 15}}>
        {maker ? <img width={14} height={14} alt="" src={maker === 'gemini' ? new URL('../../assets/provider-logos/gemini.svg', import.meta.url).href : new URL('../../assets/provider-logos/claude.svg', import.meta.url).href} /> : openai ? <OpenAiLogo width={14} height={14} aria-hidden="true" /> : null}
        {harness ? <span className={cn('inline-flex', (maker || openai) && 'absolute -bottom-0.5 right-0 rounded-sm bg-[var(--color-bg)] p-px')}><OpenCodeLogo width={maker || openai ? 8 : 11} height={maker || openai ? 10 : 14} aria-hidden="true" /></span> : null}
    </span>
}

function isGptFamilyModel(model: { id: string; label?: string }): boolean {
    return /^gpt-/i.test(model.id.split('/').at(-1) || '') || /^gpt-/i.test(model.label || '')
}
