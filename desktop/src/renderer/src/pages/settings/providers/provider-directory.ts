import type { ChatGptAccountProfile, ModelProviderConnection, OpenAIConnectionsStatus } from '@shared/onboarding/contracts'
import { availableProviderAddChoices } from './provider-add-options'

// A view of the host's existing connections. Account selection and the default
// model are separate: making a subscription primary never changes the model.
export type DirectoryModel = { id: string; label: string }
export type DirectorySource = {
    accounts: readonly ChatGptAccountProfile[] | null
    openAI: Pick<OpenAIConnectionsStatus, 'chatgpt' | 'apiKey'> | null
    connections: readonly ModelProviderConnection[]
    models: readonly DirectoryModel[]
    defaultModel: string
}
export type ProviderState = ChatGptAccountProfile['state'] | 'unverified'
export type DirectoryEntry = {
    id: string
    name: string
    state: ProviderState
    models: DirectoryModel[]
    current: boolean
    accounts: readonly ChatGptAccountProfile[]
}

export function accountState(account: ChatGptAccountProfile) {
    return account.enabled ? account.state : 'paused'
}

function poolState(accounts: readonly ChatGptAccountProfile[]): ProviderState {
    const states = new Set(accounts.map(accountState))
    if (states.has('ready')) return 'ready'
    if (states.has('limited')) return 'limited'
    if (states.has('needs-sign-in')) return 'needs-sign-in'
    return 'paused'
}

export function providerDirectory(source: DirectorySource) {
    const entries: DirectoryEntry[] = []
    const models = new Map<string, DirectoryModel[]>()
    const seen = new Set<string>()
    for (const model of source.models) {
        const slash = model.id.indexOf('/')
        if (slash <= 0 || slash === model.id.length - 1 || seen.has(model.id)) continue
        seen.add(model.id)
        const key = model.id.slice(0, slash)
        const list = models.get(key) ?? []
        list.push(model)
        models.set(key, list)
    }
    const add = (id: string, name: string, state: ProviderState, accounts: readonly ChatGptAccountProfile[] = []) => {
        if (entries.some(entry => entry.id === id)) return
        entries.push({ id, name, state, models: models.get(id) ?? [], accounts, current: source.defaultModel.startsWith(id + '/') })
    }
    if (source.accounts?.length) {
        add('openai-codex', 'ChatGPT', poolState(source.accounts), source.accounts)
    } else if (source.accounts === null && source.openAI?.chatgpt.configured) {
        // Older hosts can report a subscription without the per-account pool.
        add('openai-codex', 'ChatGPT', source.openAI.chatgpt.verified ? 'ready' : 'needs-sign-in')
    }
    if (source.openAI?.apiKey.configured) add('openai', 'OpenAI API', source.openAI.apiKey.verified ? 'ready' : 'unverified')
    for (const item of source.connections) {
        add(item.provider, item.label, item.verified ? 'ready' : 'unverified')
    }
    const ids = entries.map(entry => entry.id)
    // Additional accounts belong to the existing subscription row. Every
    // named custom endpoint is independent, so the add option stays available.
    const available = availableProviderAddChoices(ids, ids.includes('openai-codex'), ids.includes('openai'))
        .filter(choice => !ids.includes(choice.id))
    const usable = entries.flatMap(entry => entry.state === 'ready' ? entry.models : [])
    const current = entries.find(entry => entry.current)
    return { entries, available, usable, current, selected: usable.find(model => model.id === source.defaultModel) }
}
