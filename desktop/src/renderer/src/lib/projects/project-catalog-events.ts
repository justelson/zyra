export const PROJECT_CATALOG_CHANGED = 'zyra:project-catalog-changed'

type Assistant = typeof window.devscope.assistant
export type ProjectCatalogRequest = ReturnType<Assistant['listProjects']>
type Listener = (request: ProjectCatalogRequest) => void
const listeners = new Set<Listener>()
let mounting: { assistant: Assistant; request: ProjectCatalogRequest } | undefined

async function readCatalog(assistant: Assistant) {
    return assistant.listProjects()
}

function changed() {
    mounting = undefined
    const request = readCatalog(window.devscope?.assistant)
    for (const listener of listeners) listener(request)
}

// Share a single read across sibling mount effects and one per dispatch.
// Never retain a response or wait for a previous refresh to finish.
export function subscribeProjectCatalog(listener: Listener): () => void {
    const assistant = window.devscope?.assistant
    if (!mounting || mounting.assistant !== assistant) {
        const batch = { assistant, request: readCatalog(assistant) }
        mounting = batch
        queueMicrotask(() => { if (mounting === batch) mounting = undefined })
    }
    if (listeners.size === 0) window.addEventListener(PROJECT_CATALOG_CHANGED, changed)
    listeners.add(listener)
    listener(mounting.request)
    return () => {
        listeners.delete(listener)
        if (!listeners.size) {
            mounting = undefined
            window.removeEventListener(PROJECT_CATALOG_CHANGED, changed)
        }
    }
}

export function notifyProjectCatalogChanged(): void {
    window.dispatchEvent(new Event(PROJECT_CATALOG_CHANGED))
}
