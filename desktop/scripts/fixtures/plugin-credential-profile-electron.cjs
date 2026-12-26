const { app, safeStorage } = require('electron')
const { readFileSync, renameSync, writeFileSync, writeSync } = require('node:fs')
const { setImmediate: nextTurn } = require('node:timers/promises')
const { join } = require('node:path')

app.disableHardwareAcceleration()
app.setPath('userData', process.env.ZYRA_CREDENTIAL_TEST_PROFILE)
app.setPath('sessionData', join(process.env.ZYRA_CREDENTIAL_TEST_PROFILE, 'session'))
app.whenReady().then(async () => {
    writeSync(2, 'PROFILE_READY\n')
    // The interrupted case must write before Electron's first profile flush.
    // Normal processes finish dispatching ready before asking the app to quit.
    const interrupt = process.env.ZYRA_CREDENTIAL_TEST_MODE === 'write-abrupt'
    if (!interrupt) await nextTurn()
    writeSync(2, 'PROFILE_STORAGE\n')
    const file = process.env.ZYRA_CREDENTIAL_TEST_FILE
    if (process.env.ZYRA_CREDENTIAL_TEST_MODE.startsWith('write')) {
        writeFileSync(file, safeStorage.encryptString('synthetic-public-registration'))
        if (interrupt) {
            // Standard streams can be buffered until ready returns on Windows.
            const marker = join(process.env.ZYRA_CREDENTIAL_TEST_PROFILE, 'written')
            writeFileSync(marker + '.tmp', 'ENCRYPTED', { flag: 'wx' })
            renameSync(marker + '.tmp', marker)
            // Keep the flush pending until the parent observes the write. Calling
            // app.exit() during ready can itself crash the native message loop.
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10_000)
            throw new Error('Parent did not interrupt the synthetic writer.')
        }
        writeSync(1, 'ENCRYPTED\n')
    } else {
        const registration = readFileSync(file)
        let readable = false
        try {
            readable = safeStorage.decryptString(registration) === 'synthetic-public-registration'
        } catch { /* Only a failed decryption is an expected negative result. */ }
        writeSync(1, readable ? 'READABLE\n' : 'UNREADABLE\n')
    }
    app.quit()
}).catch(() => {
    console.error('Synthetic credential profile fixture failed.', JSON.stringify({
        encryptionAvailable: safeStorage.isEncryptionAvailable(),
        storageBackend: process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : process.platform
    }))
    app.exit(1)
})
