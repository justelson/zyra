// Produce a local, network-free review of provider settings. Never bundled with the app.
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'
import postcss from 'postcss'
import tailwind from 'tailwindcss'
import config from '../tailwind.config.js'

const root = resolve(import.meta.dirname, '..')
const renderer = join(root, 'src/renderer/src')
const source = join(renderer, 'reviews/provider-workspace')
const target = resolve(root, '../docs.local/reviews/provider-workspace')
const text = path => readFile(path, 'utf8')
const { outputFiles, metafile } = await build({
    entryPoints: [join(source, 'main.tsx')], absWorkingDir: root, write: false,
    bundle: true, minify: true, format: 'iife', target: 'es2022', jsx: 'automatic',
    metafile: true, legalComments: 'inline', loader: { '.svg': 'dataurl', '.png': 'dataurl' },
    alias: { '@': renderer, '@shared': join(root, 'src/shared') },
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.hot': 'false' },
    plugins: [{
        name: 'review-only-routes',
        setup(context) {
            // Match Vite's handling of static artwork in the shared model picker.
            context.onLoad({ filter: /RouteMark\.tsx$/ }, async ({ path }) => {
                let contents = await text(path)
                for (const match of contents.matchAll(/new URL\('([^']+\.svg)', import\.meta\.url\)\.href/g)) {
                    const data = await readFile(resolve(dirname(path), match[1]))
                    contents = contents.replace(match[0], JSON.stringify('data:image/svg+xml;base64,' + data.toString('base64')))
                }
                return { contents, loader: 'tsx' }
            })
            // Tabs are the real navigation. Production-only route prefetch would
            // also include pages and live host services outside this preview.
            context.onResolve({ filter: /\/settings-route-loaders$/ }, () => ({ path: 'routes', namespace: 'sample' }))
            context.onLoad({ filter: /.*/, namespace: 'sample' }, () => ({ contents: 'export function preloadSettingsRoute() {}' }))
        }
    }]
})
const content = Object.keys(metafile.inputs).filter(file => file.startsWith('src/') && /\.tsx?$/.test(file)).map(file => resolve(root, file))
const globalCss = postcss.parse(await text(join(renderer, 'index.css')))
const shell = globalCss.nodes.filter(node => node.type === 'rule' &&
    /(?:zyra-settings-|settings-content-scrollbar|settings-sidebar-scrollbar)/.test(node.selector)).map(node => node.toString()).join('\n')
const fonts = await Promise.all([['Hanken Grotesk','hanken-grotesk'], ['Bricolage Grotesque','font']].map(async ([name, file]) => {
    const data = await readFile(resolve(root, '../extensions/zyra-browser-control/assets', file + '.woff2'))
    return '@font-face{font-family:"' + name + '";font-style:normal;font-weight:100 900;font-display:swap;src:url(data:font/woff2;base64,' + data.toString('base64') + ') format("woff2")}'
}))
const styles = await postcss([tailwind({ ...config, content })]).process([
    await text(join(renderer, 'styles/theme-tokens.css')), '@tailwind base; @tailwind components; @tailwind utilities;', shell,
    ...fonts, await text(join(source, 'workspace.css')), await text(join(source, 'surfaces.css'))
].join('\n'), { from: undefined })
const js = outputFiles[0].text.replace(/<\/script/gi, '<\\/script')
const file = join(target, 'index.html')
const html = `<!doctype html><html lang="en" class="dark"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Providers · Zyra Preview</title>
<style>${styles.css}</style></head><body><div id="root"></div><script>${js}</script></body></html>`
await mkdir(dirname(file), { recursive: true })
await writeFile(file, html)
console.log(file, Buffer.byteLength(html), 'bytes,', content.length, 'app modules')
