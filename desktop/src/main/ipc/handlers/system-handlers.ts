import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { promisify } from 'node:util'
import log from 'electron-log'
import si from 'systeminformation'
import { fileSystemRoots, windowsDriveRoots } from '../../../shared/filesystem-volumes'

const runFile = promisify(execFile)

export async function handleGetFileSystemRoots(_event?: unknown, mode?: 'names') {
    log.info('IPC: getFileSystemRoots')

    try {
        // Enumerate drive letters without waiting for WMI to query each volume.
        if (mode === 'names' && process.platform === 'win32' && process.env.SystemRoot) {
            const tool = join(process.env.SystemRoot, 'System32', 'fsutil.exe')
            const result = await runFile(tool, ['fsinfo', 'drives'], { windowsHide: true, timeout: 1500 }).catch(() => null)
            const roots = windowsDriveRoots(result?.stdout ?? '')
            if (roots.length) return { success: true, roots }
        }
        const fsList = await si.fsSize().catch(() => [])
        return { success: true, ...fileSystemRoots(fsList, process.platform === 'win32') }
    } catch (err: any) {
        log.error('Failed to get file system roots:', err)
        return { success: false, error: err.message }
    }
}
