import type { ChatGptAccountProfile, ModelProviderConnection, OpenAIConnectionMethodStatus } from '@shared/onboarding/contracts'
import type { ProviderAddKind } from '../../pages/settings/providers/provider-add-options'
import { providerDirectory, type DirectoryModel, type DirectorySource } from '../../pages/settings/providers/provider-directory'

export const scenes = {
    standard: 'Sample accounts', empty: 'First setup', attention: 'Needs attention',
    busy: 'Many accounts', error: 'Connection error', loading: 'Slow loading'
}
export type Scene = keyof typeof scenes
export type SampleMethod = Exclude<ProviderAddKind, 'anthropic'>
export const methods: Record<SampleMethod, { name: string; detail: string; models: string[] }> = {
    'openai-codex': { name: 'ChatGPT', detail: 'Subscription', models: ['GPT-6.3-Astra', 'GPT-6.2-Sol', 'GPT-5.4 mini'] },
    'openai': { name: 'OpenAI API', detail: 'Pay per token', models: ['GPT-5.4', 'GPT-5.4 mini'] },
    'opencode-harness': { name: 'OpenCode', detail: 'Installed app', models: ['Big Pickle', 'MiniMax M2.5'] },
    'opencode': { name: 'OpenCode Zen', detail: 'API key', models: ['Kimi K2.5', 'GLM-5'] },
    'custom': { name: 'Custom endpoint', detail: 'Local or hosted models', models: ['Qwen3 8B', 'Gemma 3 12B'] }
}
export const sampleId = (id: string) => id.startsWith('custom-') ? 'custom' : id as SampleMethod
const modelKey = (id: string, label: string) => id + '/' + label.toLowerCase().replaceAll(' ', '-')
const forProvider = (id: string): DirectoryModel[] => methods[sampleId(id)].models.map(label => ({ id: modelKey(id, label), label }))
const two = (n: number) => String(n).padStart(2, '0')
export function account(n: number, primary: boolean): ChatGptAccountProfile {
    const alias = n === 1 ? 'Personal' : n === 2 ? 'Studio' : 'Design team ' + two(n)
    const window = (seconds: number, percent: number) => ({
        usedPercent: percent, resetAt: new Date(Date.now() + seconds * 600).toISOString(), windowSeconds: seconds
    })
    return {
        id: 'preview-' + n, alias, plan: n % 2 ? 'Plus' : 'Pro', primary,
        email: 'demo' + n + '@example.test', enabled: true, state: 'ready',
        resetAt: null, lastUsedAt: null, requestCount: 0, tokenExpiresAt: null,
        usage: n <= 2 ? { primary: window(18000, n === 1 ? 24 : 57), secondary: window(604800, n === 1 ? 46 : 15), updatedAt: new Date().toISOString() } : null
    }
}
export type Sample = {
    accounts: ChatGptAccountProfile[]
    providers: ModelProviderConnection[]
    openAiKey: boolean
    defaultModel: string
    titleModel: string
    hidden: string[]
    nextId: number
    voice: boolean
    git: 'off' | 'groq' | 'gemini'
}

function connection(id: string, label: string): ModelProviderConnection {
    return { provider: id, model: forProvider(id)[0].id, label, verified: true }
}
export function startSample(scene: Scene): Sample {
    const count = scene === 'empty' ? 0 : scene === 'busy' ? 24 : 2
    const accounts = Array.from({ length: count }, (_, index) => account(index + 1, index === 0))
    const providers = count ? [connection('opencode-harness', 'OpenCode'), connection('custom-studio', 'LM Studio')] : []
    if (scene === 'attention') {
        accounts[0].state = 'needs-sign-in'
        accounts[1].enabled = false
        providers[1].verified = false
    }
    if (scene === 'busy') {
        accounts[2].state = 'limited'
        accounts[4].state = 'needs-sign-in'
        accounts[1].alias = 'Engineering and design for the international development workspace'
        for (let i = 1; i <= 9; i++) providers.push(connection('custom-' + two(i), 'Local server ' + two(i)))
    }
    return {
        accounts, providers, openAiKey: scene === 'busy',
        defaultModel: count ? forProvider('openai-codex')[0].id : '', titleModel: '',
        nextId: count + 1, hidden: [], voice: false, git: 'off'
    }
}

export function snapshot(state: Sample): DirectorySource {
    const method = (key: boolean, configured: boolean): OpenAIConnectionMethodStatus => ({
        method: key ? 'api-key' : 'chatgpt', provider: key ? 'openai' : 'openai-codex',
        configured, verified: configured, label: key ? 'OpenAI API' : 'ChatGPT', detail: null, checkedAt: ''
    })
    const ids = [...(state.accounts.length ? ['openai-codex'] : []), ...(state.openAiKey ? ['openai'] : []), ...state.providers.map(item => item.provider)]
    return {
        accounts: state.accounts, openAI: { chatgpt: method(false, !!state.accounts.length), apiKey: method(true, state.openAiKey) },
        connections: state.providers, models: ids.flatMap(forProvider), defaultModel: state.defaultModel
    }
}

type AccountPatch = Partial<Pick<ChatGptAccountProfile, 'alias' | 'enabled' | 'state'>>
export type Edit =
    | { type: 'add'; kind: SampleMethod; label?: string }
    | { type: 'remove' | 'repair' | 'primary' | 'forget'; id: string }
    | { type: 'account'; id: string; patch: AccountPatch }
    | { type: 'model' | 'title' | 'visibility'; id: string }
    | { type: 'voice'; enabled: boolean }
    | { type: 'git'; choice: Sample['git'] }

export function change(state: Sample, edit: Edit): Sample {
    const { providers, accounts, nextId } = state
    const directory = providerDirectory(snapshot(state))
    switch (edit.type) {
        case 'add': {
            if (!directory.available.some(row => row.id === edit.kind) && edit.kind !== 'openai-codex') return state
            const newId = edit.kind === 'custom' ? 'custom-demo-' + nextId : edit.kind
            const next = { ...state, nextId: nextId + 1 }
            if (edit.kind === 'openai-codex') next.accounts = [...accounts, account(nextId, !accounts.length)]
            else if (edit.kind === 'openai') next.openAiKey = true
            else next.providers = [...providers, connection(newId, edit.label || methods[edit.kind].name)]
            if (!directory.entries.length && !state.defaultModel) next.defaultModel = forProvider(newId)[0].id
            return next
        }
        case 'account': return { ...state, accounts: accounts.map(a => a.id === edit.id ? { ...a, ...edit.patch } : a) }
        case 'primary':
            if (!accounts.some(a => a.id === edit.id && a.enabled && a.state === 'ready')) return state
            return { ...state, accounts: accounts.map(a => ({ ...a, primary: a.id === edit.id })) }
        case 'forget': {
            const remaining = accounts.filter(a => a.id !== edit.id)
            const next = remaining.find(a => a.primary) ?? remaining.find(a => a.enabled && a.state === 'ready') ?? remaining[0]
            return { ...state, accounts: remaining.map(a => ({ ...a, primary: a === next })), voice: state.voice && !!remaining.length }
        }
        case 'repair': return { ...state, providers: providers.map(p => p.provider === edit.id ? { ...p, verified: true } : p) }
        case 'remove':
            return { ...state, openAiKey: state.openAiKey && edit.id !== 'openai', providers: providers.filter(p => p.provider !== edit.id) }
        case 'visibility': {
            if (edit.id === state.defaultModel || edit.id === state.titleModel) return state
            const hidden = state.hidden.includes(edit.id) ? state.hidden.filter(id => id !== edit.id) : [...state.hidden, edit.id]
            return { ...state, hidden }
        }
        case 'title':
        case 'model': {
            if (!(edit.type === 'title' && edit.id === '') && !directory.usable.some(m => m.id === edit.id && !state.hidden.includes(m.id))) return state
            return edit.type === 'model' ? { ...state, defaultModel: edit.id } : { ...state, titleModel: edit.id }
        }
        case 'voice': return { ...state, voice: edit.enabled && !!accounts.length }
        case 'git': return { ...state, git: edit.choice }
    }
}
