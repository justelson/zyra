export function monacoEditorStylesPlugin(): {
    name: string
    apply: 'serve'
    enforce: 'pre'
    resolveId(id: string): string | undefined
}
