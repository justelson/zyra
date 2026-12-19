/** Keep the editor off ordinary preview paths, but share intent and mount work. */
export function createEditorStartup<T>(importEditor: () => Promise<T>) {
    let pending: Promise<T> | undefined
    let ready: T | undefined

    function load() {
        return pending ??= importEditor().then(module => {
            ready = module
            return module
        }, error => {
            pending = undefined
            throw error
        })
    }

    return {
        load,
        ready: () => ready,
        preload() {
            // A failed hover must not surface an unhandled rejection or poison a later open.
            if (!pending) void load().catch(() => {})
        }
    }
}

export const documentStartup = createEditorStartup(() => import('./MilkdownDocument'))
export function warmMarkdownOnIntent(node: { name: string; type: string }) {
    if (node.type === 'file' && /\.(md|markdown|mdown|mkd)$/i.test(node.name)) documentStartup.preload()
}

export const editorStartup = createEditorStartup(() => import('./MonacoPreviewEditor'))
export const preloadMonacoPreviewEditor = editorStartup.preload
