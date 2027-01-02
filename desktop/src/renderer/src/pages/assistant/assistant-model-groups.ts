import type { AssistantModelInfo } from '@shared/assistant/contracts'

const providerLabels: Record<string, string> = {
    'openai-codex': 'ChatGPT',
    openai: 'OpenAI API',
    'claude-code': 'Claude subscription',
    anthropic: 'Claude API',
    'grok-build': 'Grok Build',
    antigravity: 'Google Antigravity',
    muse: 'Meta Muse Code',
    'opencode-harness': 'OpenCode',
    opencode: 'OpenCode Zen'
}

export function groupAssistantModels<T extends Pick<AssistantModelInfo, 'id'> & { providerLabel?: string }>(models: readonly T[]) {
    const groups = new Map<string, { id: string; label: string; models: Array<{ model: T; index: number }> }>()
    models.forEach((model, index) => {
        const provider = model.id.split('/')[0] || 'other'
        let group = groups.get(provider)
        if (!group) {
            group = { id: provider, label: providerLabels[provider] || model.providerLabel?.trim() || provider, models: [] }
            groups.set(provider, group)
        }
        group.models.push({ model, index })
    })
    return [...groups.values()].sort((left, right) => {
        const order = ['openai-codex', 'openai', 'claude-code', 'anthropic', 'opencode-harness', 'opencode']
        const leftIndex = order.indexOf(left.id)
        const rightIndex = order.indexOf(right.id)
        return (leftIndex < 0 ? order.length : leftIndex) - (rightIndex < 0 ? order.length : rightIndex)
            || left.label.localeCompare(right.label)
    })
}

export function modelRouteLabel(id: string) {
    const provider = id.split('/')[0]
    return providerLabels[provider] || provider
}

export type OpenCodeSpeeds = { standard: string; fast?: string; ultrafast?: string }

// A speed is a real route on the same OpenCode provider, never a Codex tier.
export function pairOpenCodeModels<T extends { id: string }>(models: readonly T[]) {
    const byId = new Map(models.map(model => [model.id, model]))
    const routes = new Map<string, OpenCodeSpeeds>()
    for (const { id } of models) {
        if (!id.startsWith('opencode-harness/')) continue
        const suffix = id.match(/-(ultra-?fast|fast)$/)
        if (!suffix) continue
        const standard = id.slice(0, -suffix[0].length)
        if (!byId.has(standard)) continue
        const family: OpenCodeSpeeds = routes.get(standard) ?? { standard }
        const tier = suffix[1] === 'fast' ? 'fast' : 'ultrafast'
        if (family[tier]) continue // Keep ambiguous additional IDs selectable.
        family[tier] = id
        routes.set(standard, family)
        routes.set(id, family)
    }
    return { routes, models: models.filter(({ id }) => !routes.has(id) || routes.get(id)?.standard === id) }
}

export function defaultExpandedAssistantModelGroup(groups: ReturnType<typeof groupAssistantModels>, selectedModel: string): string | null {
    const smallestFirst = [...groups].sort((left, right) => left.models.length - right.models.length
        || Number(right.models.some(({ model }) => model.id === selectedModel)) - Number(left.models.some(({ model }) => model.id === selectedModel)))
    return smallestFirst[0]?.id || null
}

export function supportsAssistantFastMode(modelId: string): boolean {
    return modelId.startsWith('openai-codex/')
}

// Existing drafts store Standard/Fast as booleans.
export type AssistantSpeedPreference = boolean | 'ultrafast'

export function selectedComposerModel(
    catalog: readonly AssistantModelInfo[],
    selected: string,
    confirmedModel?: string,
    confirmedSpeed?: AssistantSpeedPreference
): AssistantModelInfo | null {
    const model = catalog.find(entry => entry.id === selected)
    // A cold shell may know the selected tier before the full catalog arrives.
    // Never infer additional tiers from the model name or a global preference.
    if (model?.serviceTiers !== undefined || !confirmedSpeed || confirmedModel !== selected || !supportsAssistantFastMode(selected)) {
        return model ?? null
    }
    return { ...model, id: selected, label: model?.label ?? selected, serviceTiers: [confirmedSpeed === 'ultrafast' ? 'ultrafast' : 'fast'] }
}

export function threadModelSpeed(thread: Pick<import('@shared/assistant/contracts').AssistantThread, 'model' | 'codexServiceTier' | 'latestTurn'>): AssistantSpeedPreference {
    if (thread.model.startsWith('opencode-harness/')) return /-ultra-?fast$/.test(thread.model) ? 'ultrafast' : thread.model.endsWith('-fast')
    if (!supportsAssistantFastMode(thread.model)) return false
    const tier = thread.codexServiceTier ?? thread.latestTurn?.serviceTier
    return tier === 'ultrafast' ? tier : tier === 'priority' || tier === 'fast'
}

export function resolveComposerSpeed(model: Pick<AssistantModelInfo, 'id' | 'serviceTiers'> | null | undefined, preference: AssistantSpeedPreference): AssistantSpeedPreference {
    if (!model || !supportsAssistantFastMode(model.id) || !preference) return false
    if (preference === 'ultrafast') return model.serviceTiers?.includes('ultrafast') ? preference : false
    return model.serviceTiers?.includes('fast') === true
}

export function composerServiceTier(preference: AssistantSpeedPreference): 'fast' | 'ultrafast' | undefined {
    return preference === 'ultrafast' ? preference : preference ? 'fast' : undefined
}
