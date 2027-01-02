import { build } from 'esbuild'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import electron from 'electron'

const run = promisify(execFile)
const root = await mkdtemp(join(tmpdir(), 'zyra-video-pip-'))
try {
    const main = join(root, 'main.cjs')
    const images = process.argv.includes('--screenshots')
        ? fileURLToPath(new URL('../../docs.local/reviews/claude-subscription/video/', import.meta.url)) : ''
    if (images) await mkdir(images, { recursive: true })
    await run('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'smptehdbars=size=512x288:rate=5',
        '-t', '6', '-an', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(root, 'bars.mp4')], { windowsHide: true, timeout: 15000 })
    await build({ entryPoints: [fileURLToPath(new URL('fixtures/browser-video-pip.ts', import.meta.url))],
        outfile: main, bundle: true, platform: 'node', format: 'cjs', external: ['electron'] })
    const env = { ...process.env, ZYRA_VIDEO_PIP_IMAGES: images }
    delete env.ELECTRON_RUN_AS_NODE
    const result = await run(electron, [main, `--user-data-dir=${join(root, 'profile')}`, '--disable-background-networking', '--mute-audio'],
        { env, windowsHide: true, timeout: 60000 }).catch(error => { throw Error(error.stdout + error.stderr + String(error.code)) })
    console.log(result.stdout.trim())
} finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
}
