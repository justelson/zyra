import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Fixed per-installation directory. CLI flags never supply a path or executable. */
export function createInstallerRequests(directory: string, now = Date.now) {
    let current: { id: string; version: string; expiresAt: number } | null = null
    const file = (id: string, suffix: string) => join(directory, `${id}.${suffix}`)
    function assertCurrent() {
        if (current && current.expiresAt > now()) {
            try {
                const request = file(current.id, 'request')
                const info = statSync(request)
                if (!existsSync(file(current.id, 'later')) && !existsSync(file(current.id, 'ready'))
                    && info.isFile() && info.size <= 128 && info.mtimeMs + 240_000 === current.expiresAt
                    && readFileSync(request, 'utf8').trim() === current.version) return current
            } catch { /* An installer that already exited cannot authorize a quit. */ }
        }
        throw new Error('The installer request expired or changed. Open the installer again.')
    }
    return {
        current: () => current,
        accept(argv: string[], _installedVersion: string): boolean {
            const flag = argv.find(value => value.startsWith('--zyra-prepare-update='))
            if (!flag) return false
            if (current && (current.expiresAt <= now() || !existsSync(file(current.id, 'request')))) current = null
            if (current) return false
            const id = flag.slice('--zyra-prepare-update='.length)
            if (id.startsWith('{') !== id.endsWith('}') || !/^\{?[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\}?$/i.test(id)) return false
            try {
                const request = file(id, 'request'), info = statSync(request)
                if (existsSync(file(id, 'later')) || existsSync(file(id, 'ready'))) return false
                if (!info.isFile() || info.size > 128 || now() - info.mtimeMs > 240_000 || info.mtimeMs > now() + 5_000) return false
                const version = readFileSync(request, 'utf8').trim()
                if (!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version)) return false
                current = { id, version, expiresAt: info.mtimeMs + 240_000 }
                return true
            } catch { return false }
        },
        assertCurrent,
        ready() {
            const request = assertCurrent()
            // Called only from will-quit, after normal Desktop save/shutdown.
            writeFileSync(file(request.id, 'ready'), request.version, { mode: 0o600, flag: 'wx' })
        },
        later() {
            if (current) writeFileSync(file(current.id, 'later'), '', { mode: 0o600 })
            current = null
        }
    }
}
