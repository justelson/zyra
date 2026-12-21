import { lstat, realpath } from 'node:fs/promises'

const DEVICE_NAME = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i
const PRIVATE_NAME = /^(?:\.(?:aws|azure|env|git|gnupg|kube|ssh|zyra)|\.?(?:secrets?|credentials?|passwords?))(?:\.|$)/i

function isLocalHtmlPath(path: string): boolean {
    if (!/^[a-z]:\\/i.test(path) || !/\.html?$/i.test(path)) return false
    return path.slice(3).split('\\').every(part => (
        part.length > 0 && !/[\u0000-\u001f\u007f<>:"/|?*]|[. ]$/.test(part)
        && !DEVICE_NAME.test(part) && !PRIVATE_NAME.test(part)
    ))
}

/** Explicit shell address submissions only. Never reinterpret a guest URL as a path. */
export function parseBrowserLocalAddress(input: unknown): string | null {
    if (typeof input !== 'string' || input.length > 32767 || /[\u0000-\u001f\u007f]/.test(input)) return null
    let value = input.trim()
    if ((value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) value = value.slice(1, -1)
    if (/^file:/i.test(value)) {
        // Validate the literal authority and segments before any URL normalization can erase them.
        if (!/^file:\/\/\/[a-z]:\//i.test(value) || /[\\?#]|%2f|%5c/i.test(value)) return null
        try { value = decodeURIComponent(value.slice('file:///'.length)) } catch { return null }
    }
    const path = value.replaceAll('/', '\\')
    return isLocalHtmlPath(path) ? path : null
}

/** Check each component before following it, including on reload after a file or folder was replaced. */
export async function resolveBrowserLocalHtmlPath(path: string): Promise<string | null> {
    if (process.platform !== 'win32' || !isLocalHtmlPath(path)) return null
    try {
        let current = path.slice(0, 2)
        for (const part of path.slice(3).split('\\')) {
            current += `\\${part}`
            const info = await lstat(current)
            if (info.isSymbolicLink() || (current === path ? !info.isFile() : !info.isDirectory())) return null
        }
        const resolved = await realpath(path)
        return isLocalHtmlPath(resolved) && resolved.toLowerCase() === path.toLowerCase() ? resolved : null
    } catch {
        // Never send filesystem errors containing a private path back through IPC.
        return null
    }
}
