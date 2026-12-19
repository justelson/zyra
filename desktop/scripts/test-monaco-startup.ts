import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { monacoEditorStylesPlugin } from './maint/monaco-editor-styles.mjs'

const desktop = fileURLToPath(new URL('../', import.meta.url))
const renderer = resolve(desktop, 'src/renderer/src')
const preview = resolve(renderer, 'components/ui/file-preview')
const read = (path: string) => readFileSync(path, 'utf8')
const syntax = read(resolve(preview, 'SyntaxPreview.tsx'))
assert.doesNotMatch(syntax, /lazy\(\(\) => import\('\.\/MonacoPreviewEditor'\)/, 'mount must reuse the intent import')

// Follow static Monaco ESM imports only. Check registration parity against the installed
// entry point, including contributions not listed in features/register.all in 0.56.
const root = resolve(desktop, 'node_modules/monaco-editor/esm/vs')
function staticGraph(entries: string[]) {
    const seen = new Set<string>()
    function visit(path: string) {
        if (seen.has(path)) return
        seen.add(path)
        if (!path.endsWith('.js')) return
        for (const [, child] of read(path).matchAll(/^(?:import|export) (?:.*? from )?'(\.[^']+)'/gm)) {
            visit(resolve(dirname(path), child))
        }
    }
    for (const entry of entries) visit(resolve(root, entry))
    return seen
}
const runtime = read(resolve(renderer, 'lib/monaco/runtime.ts'))
const entries = Array.from(runtime.matchAll(/from 'monaco-editor\/([^']+)'|import 'monaco-editor\/([^']+)'/g), m => m[1] || m[2])
const actual = staticGraph(entries)
const baseline = staticGraph(['index.js'])
assert.ok(baseline.size > 500)
for (const path of baseline) {
    if (path.startsWith(root) && path !== resolve(root, 'index.js')) assert.ok(actual.has(path), `Missing Monaco contribution: ${path}`)
}
assert.doesNotMatch(runtime, /from 'monaco-editor'/)
assert.ok(![...actual].some(path => path.includes('monaco-lsp-client')))

const styles = monacoEditorStylesPlugin()
assert.equal(styles.apply, 'serve')
assert.equal(styles.resolveId('/app/styles.css'), undefined)
assert.equal(styles.resolveId('/app/node_modules/monaco-editor/esm/vs/editor.css?raw'), undefined)
const originals = [...actual].filter(path => path.endsWith('.css'))
const combined = new Set(originals.map(path => styles.resolveId(path) ?? path))
assert.equal(combined.size, 3, 'dev styles use the combined sheet plus two ESM-specific files')
const classes = (text: string) => text.match(/\.[a-zA-Z][\w-]{4,}/g) ?? []
const available = new Set([...combined].flatMap(path => classes(read(path))))
for (const file of originals) {
    for (const name of classes(read(file))) assert.ok(available.has(name), `Missing style ${name} in ${file}`)
}

const { createEditorStartup } = await import('../src/renderer/src/components/ui/file-preview/editorStartup.ts')
let requests = 0
const component = { default: () => null }
const startup = createEditorStartup(async () => {
    if (++requests === 1) throw Error('speculative load failed')
    return component
})
assert.equal(requests, 0, 'plain preview import must stay cold')
startup.preload()
startup.preload()
assert.equal(requests, 1, 'hover and focus share one request')
await assert.rejects(startup.load(), /speculative load failed/)
const retry = startup.load()
assert.equal(startup.load(), retry, 'simultaneous opens join the retry')
assert.equal(await retry, component)
assert.equal(startup.ready(), component)
startup.preload()
assert.equal(requests, 2, 'warm opens never restart the import')
console.log(`Monaco editor startup: ok (all contributions retained; ${originals.length} → ${combined.size} dev stylesheets)`)
