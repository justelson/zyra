import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

const desktop = dirname(dirname(fileURLToPath(import.meta.url)))
const root = await mkdtemp(join(tmpdir(), 'zyra-google-profile-test-'))
async function run(profile, mode) {
    const env = { ...process.env, ZYRA_CREDENTIAL_TEST_PROFILE: join(root, profile), ZYRA_CREDENTIAL_TEST_FILE: join(root, 'registration.enc'), ZYRA_CREDENTIAL_TEST_MODE: mode }
    delete env.ELECTRON_RUN_AS_NODE
    await mkdir(join(env.ZYRA_CREDENTIAL_TEST_PROFILE, 'session'), { recursive: true })
    return new Promise((resolve, reject) => {
        const child = spawn(electron, [join(desktop, 'scripts/fixtures/plugin-credential-profile-electron.cjs')], { cwd: desktop, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
        let output = ''
        let diagnosticOutput = ''
        let interrupted = false
        const marker = join(env.ZYRA_CREDENTIAL_TEST_PROFILE, 'written')
        const watch = mode === 'write-abrupt' ? setInterval(() => {
            if (!interrupted && existsSync(marker)) interrupted = child.kill('SIGTERM')
        }, 10) : undefined
        child.stdout.on('data', chunk => { output += chunk })
        child.stderr.on('data', chunk => { diagnosticOutput = (diagnosticOutput + chunk).slice(-4_000) })
        let timedOut = false
        let processError = false
        let shutdownDeadline
        const timer = setTimeout(() => {
            timedOut = true
            clearInterval(watch)
            shutdownDeadline = setTimeout(() => {
                child.unref()
                reject(new Error(`Credential profile fixture ${profile}/${mode} did not terminate after timeout.`))
            }, 2_000)
            child.kill('SIGKILL')
            child.stdout.destroy()
            child.stderr.destroy()
        }, 20_000)
        child.once('error', () => { processError = true })
        // Wait for both shutdown and the output pipes before reusing the profile
        // or letting the finally block remove the temporary test directory.
        child.once('close', (code, signal) => {
            clearTimeout(timer)
            clearTimeout(shutdownDeadline)
            clearInterval(watch)
            const value = output.trim()
            const valid = ['ENCRYPTED', 'READABLE', 'UNREADABLE'].includes(value)
            const phase = valid ? 'shutdown' : diagnosticOutput.includes('PROFILE_STORAGE') ? 'storage'
                : diagnosticOutput.includes('PROFILE_READY') ? 'ready' : 'startup'
            const where = `Credential profile fixture ${profile}/${mode} (${phase})`
            if (timedOut) return reject(new Error(`${where} timed out.`))
            if (processError) return reject(new Error(`${where} process error.`))
            if (mode === 'write-abrupt') {
                if (interrupted && code === null && signal === 'SIGTERM') return resolve(readFile(marker, 'utf8'))
                return reject(new Error(`${where} did not interrupt the completed write (${signal || code}).`))
            }
            if (code !== 0) {
                const diagnostic = diagnosticOutput.match(/Synthetic credential profile fixture failed\. \{"encryptionAvailable":(?:true|false),"storageBackend":"(?:win32|darwin|basic_text|gnome_libsecret|kwallet5?|kwallet6|unknown)"\}/)?.[0] || ''
                return reject(new Error(`${where} exited ${signal || code}. ${diagnostic}`))
            }
            if (!valid) return reject(new Error(`${where} unexpected output.`))
            resolve(value)
        })
    })
}
try {
    if (process.platform === 'win32') {
        assert.equal(await run('abrupt', 'write-abrupt'), 'ENCRYPTED')
        assert.equal(await run('abrupt', 'read'), 'UNREADABLE', 'interrupting before the first profile flush must reproduce the missing registration')
    }
    assert.equal(await run('provisioner', 'write'), 'ENCRYPTED')
    assert.equal(await run('provisioner', 'read'), 'READABLE')
    if (process.platform === 'win32') assert.equal(await run('zyra', 'read'), 'UNREADABLE', 'Windows safeStorage keys belong to the Chromium profile')
    const source = await readFile(join(desktop, 'scripts/configure-google-plugin-mcp-client.ts'), 'utf8')
    const profileSelection = source.indexOf("app.setPath('userData',")
    assert.ok(profileSelection >= 0 && profileSelection < source.indexOf('app.whenReady()'), 'provisioning must select the Zyra profile before Electron initializes encryption')
    assert.match(source, /join\(app\.getPath\('userData'\), 'assistant', 'plugins', 'credentials', 'google-mcp-client\.enc'\)/u, 'registration must be saved in the encryption profile')
    assert.match(source, /app\.quit\(\)/u, 'provisioning must flush the encryption key on graceful shutdown')
    assert.doesNotMatch(source, /app\.exit\(0\)/u, 'successful provisioning must not bypass profile persistence')
    console.log('Google MCP provisioning encryption-profile and shutdown regressions passed.')
} finally { await rm(root, { recursive: true, force: true }) }
