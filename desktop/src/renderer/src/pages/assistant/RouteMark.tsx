import { OpenAiLogo } from '@/components/ui/OpenAiLogo'
import { OpenCodeLogo } from '@/components/ui/OpenCodeLogo'
import { cn } from '@/lib/utils'
import { modelRouteLabel } from './assistant-model-groups'
import { SettingsProviderIcon } from '../settings/SettingsProviderIcon'

export function RouteMark({ id }: { id: string }) {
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
