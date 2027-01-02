// Real virtualized React grid → isolated Electron custom protocol → native thumbnails.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import electron from 'electron'
import postcss from 'postcss'
import tailwind from 'tailwindcss'
import config from '../tailwind.config.js'

const desktop = resolve(import.meta.dirname, '..')
const renderer = join(desktop, 'src/renderer/src')
const grid = join(renderer, 'components/ui/file-preview/PreviewFileIconGrid.tsx')
const dir = await mkdtemp(join(tmpdir(), 'zyra-grid-'))
const captures = process.argv.includes('--screenshots') ? resolve(desktop, '../docs.local/reviews/explorer-thumbnails') : ''
try {
    if (captures) await mkdir(captures, { recursive: true })
    await build({ entryPoints: [join(import.meta.dirname, 'fixtures/explorer-thumbnail-main.cjs')], bundle: true, platform: 'node',
        external: ['electron'], outfile: join(dir, 'main.cjs') })
    await build({ entryPoints: [join(import.meta.dirname, 'fixtures/explorer-thumbnail-scroll.tsx')], bundle: true, jsx: 'automatic',
        outfile: join(dir, 'grid.js'), alias: { '@': renderer, '@shared': join(desktop, 'src/shared') }, loader: {'.svg':'dataurl'},
        define: { 'import.meta.env.DEV': 'false', 'process.env.NODE_ENV': '"production"' }, plugins: [{ name:'skip-unopened-editors',setup(b) {
            b.onResolve({ filter:/^\.\/(QuickLook|editorStartup|PreviewTreeContextMenu|FileSystemEntryIcon)$/ }, x => ({ path:x.path, namespace:'unused' }))
            b.onLoad({ filter:/.*/,namespace:'unused' }, () => ({contents:'export const FileSystemEntryIcon=()=>null,useQuickLook=()=>({}),warmMarkdownOnIntent=()=>{},PreviewTreeContextMenu=()=>null'}))
        }}] })
    const css = await postcss([tailwind({ ...config, content:[grid] })]).process('@tailwind base;@tailwind utilities;', {from: undefined})
    await writeFile(join(dir, 'grid.css'), css.css+'\nbody{margin:0;background:#141414;color:white;--accent-primary:#3877ff;--color-text-secondary:#ccc}#root{display:flex;height:100vh}')
    await writeFile(join(dir, 'index.html'),`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'unsafe-inline' 'self';img-src zyra: data:"><link rel="stylesheet" href="grid.css"><div id="root"></div><script src="grid.js"></script>`)
    const env = { ...process.env, ZYRA_GRID_CAPTURE:captures }
    delete env.ELECTRON_RUN_AS_NODE
    const code = await new Promise((ok, fail) => {
        const child=spawn(electron,[join(dir,'main.cjs')],{env,stdio:'inherit',windowsHide:true})
        child.once('error',fail);child.once('exit',ok)
    })
    assert.equal(code,0)
} finally {await rm(dir,{recursive:true,force:true,maxRetries:5,retryDelay:150})}
