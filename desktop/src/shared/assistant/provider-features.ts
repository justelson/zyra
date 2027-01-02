/** App integrations only. Runtime capability evidence remains a separate, stricter gate. */
export type ProviderFeatures = {
    id: string
    label: string
    authentication: readonly ('subscription' | 'api-key')[]
    voice: 'chatgpt' | null
    subscriptionUsage: boolean
    modelDiscovery: 'catalog' | 'endpoint'
}
const catalog: Record<string, ProviderFeatures> = {
    'openai-codex': { id: 'openai-codex', label: 'ChatGPT', authentication: ['subscription'], voice: 'chatgpt', subscriptionUsage: true, modelDiscovery: 'catalog' },
    openai: { id: 'openai', label: 'OpenAI API', authentication: ['api-key'], voice: null, subscriptionUsage: false, modelDiscovery: 'catalog' },
    opencode: { id: 'opencode', label: 'OpenCode Zen', authentication: ['api-key'], voice: null, subscriptionUsage: false, modelDiscovery: 'endpoint' },
    'opencode-harness': { id: 'opencode-harness', label: 'OpenCode harness', authentication: [], voice: null, subscriptionUsage: false, modelDiscovery: 'endpoint' },
    'claude-code': { id: 'claude-code', label: 'Claude subscription', authentication: ['subscription'], voice: null, subscriptionUsage: true, modelDiscovery: 'catalog' },
    'grok-build': { id: 'grok-build', label: 'Grok Build', authentication: [], voice: null, subscriptionUsage: false, modelDiscovery: 'catalog' },
    antigravity: { id: 'antigravity', label: 'Google Antigravity', authentication: [], voice: null, subscriptionUsage: false, modelDiscovery: 'catalog' },
    muse: { id: 'muse', label: 'Meta Muse Code', authentication: [], voice: null, subscriptionUsage: false, modelDiscovery: 'catalog' },
    anthropic: { id: 'anthropic', label: 'Claude API', authentication: ['api-key'], voice: null, subscriptionUsage: false, modelDiscovery: 'endpoint' }
}
export function providerFeatures(provider: string): ProviderFeatures {
    return catalog[provider] || { id: provider, label: 'Custom endpoint', authentication: ['api-key'], voice: null, subscriptionUsage: false, modelDiscovery: 'endpoint' }
}
export function providerForAppFeature(feature: 'voice' | 'subscriptionUsage'): string {
    return Object.values(catalog).find(provider => feature === 'voice' ? provider.voice !== null : provider.subscriptionUsage)!.id
}
