import SyntaxHighlighter from 'react-syntax-highlighter/dist/esm/prism-light'
import bash from 'react-syntax-highlighter/dist/esm/languages/prism/bash'
import css from 'react-syntax-highlighter/dist/esm/languages/prism/css'
import javascript from 'react-syntax-highlighter/dist/esm/languages/prism/javascript'
import jsx from 'react-syntax-highlighter/dist/esm/languages/prism/jsx'
import json from 'react-syntax-highlighter/dist/esm/languages/prism/json'
import markdown from 'react-syntax-highlighter/dist/esm/languages/prism/markdown'
import markup from 'react-syntax-highlighter/dist/esm/languages/prism/markup'
import python from 'react-syntax-highlighter/dist/esm/languages/prism/python'
import scss from 'react-syntax-highlighter/dist/esm/languages/prism/scss'
import tsx from 'react-syntax-highlighter/dist/esm/languages/prism/tsx'
import typescript from 'react-syntax-highlighter/dist/esm/languages/prism/typescript'
import yaml from 'react-syntax-highlighter/dist/esm/languages/prism/yaml'

// Fences and inline diffs share Prism's registry. Register the common set
// once. Building all grammars at startup blocks even a plain-text chat.
type Grammar = { displayName: string; aliases?: string[] }
const ready = new Set(['text', 'txt', 'plain', 'plaintext'])

function register(grammar: Grammar) {
    SyntaxHighlighter.registerLanguage(grammar.displayName, grammar)
    ready.add(grammar.displayName)
    for (const alias of grammar.aliases ?? []) ready.add(alias)
}

for (const grammar of [bash, css, javascript, jsx, json, markdown, markup, python, scss, tsx, typescript, yaml]) {
    register(grammar)
}

let catalog: Map<string, Grammar> | undefined
let loading: Promise<void> | undefined

async function loadCatalog() {
    // This local chunk exports grammar functions. Importing the full Prism
    // renderer instead would *run* every function on the first code block.
    const languages = await import('react-syntax-highlighter/dist/esm/languages/prism')
    const index = new Map<string, Grammar>()
    for (const grammar of Object.values(languages) as Grammar[]) {
        index.set(grammar.displayName, grammar)
        for (const alias of grammar.aliases ?? []) index.set(alias, grammar)
    }
    catalog = index
}

export function codeLanguageReady(language?: string): boolean {
    return !language || ready.has(language) || (catalog !== undefined && !catalog.has(language))
}

export async function prepareCodeLanguage(language?: string): Promise<void> {
    if (!language || codeLanguageReady(language)) return
    if (!catalog) {
        loading ??= loadCatalog().finally(() => { loading = undefined })
        await loading
    }
    const grammar = catalog?.get(language)
    if (grammar && !ready.has(language)) register(grammar)
}

export { SyntaxHighlighter }
