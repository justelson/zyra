const { app, safeStorage } = require('electron')
const { readFileSync, writeFileSync, writeSync } = require('node:fs')
const { setImmediate: nextTurn } = require('node:timers/promises')
const { join } = require('node:path')

app.disableHardwareAcceleration()
app.setPath('userData', process.env.ZYRA_CREDENTIAL_TEST_PROFILE)
app.setPath('sessionData', join(process.env.ZYRA_CREDENTIAL_TEST_PROFILE, 'session'))
app.whenReady().then(async () => {
    writeSync(2, 'PROFILE_READY\n')
    // Let Electron finish dispatching ready before this windowless fixture
    // shuts down. Do not yield between encryption and the abrupt-exit check.
    await nextTurn()
    writeSync(2, 'PROFILE_STORAGE\n')
    const file = process.env.ZYRA_CREDENTIAL_TEST_FILE
    if (process.env.ZYRA_CREDENTIAL_TEST_MODE.startsWith('write')) {
        writeFileSync(file, safeStorage.encryptString('synthetic-public-registration'))
        writeSync(1, 'ENCRYPTED\n')
        if (process.env.ZYRA_CREDENTIAL_TEST_MODE === 'write-abrupt') { app.exit(0); return }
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
