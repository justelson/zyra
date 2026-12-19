/**
 * Vite serves Monaco's optimized JS with ~100 absolute CSS imports, each of which
 * otherwise enters the app's PostCSS pipeline separately. Reuse Monaco's own
 * combined stylesheet in dev. Production already extracts the original CSS.
 * @returns {import('vite').Plugin}
 */
export function monacoEditorStylesPlugin() {
    return {
        name: 'zyra:monaco-editor-styles',
        apply: 'serve',
        enforce: 'pre',
        resolveId(id) {
            if (!id.endsWith('.css')) return
            const path = id.replaceAll('\\', '/')
            const match = /^((?:[A-Za-z]:)?\/.*\/node_modules\/monaco-editor)\/esm\/vs\/(.+\.css)$/.exec(path)
            if (!match) return
            // These two files have additional selectors absent in the 0.56 min distribution.
            if (match[2] === 'editor/browser/widget/codeEditor/editor.css' ||
                match[2] === 'editor/browser/widget/multiDiffEditor/style.css') return
            return `${match[1]}/min/vs/editor/editor.main.css`
        }
    }
}
