import log from 'electron-log'
import si from 'systeminformation'
import { fileSystemRoots } from '../../../shared/filesystem-volumes'

export async function handleGetFileSystemRoots() {
    log.info('IPC: getFileSystemRoots')

    try {
        const fsList = await si.fsSize().catch(() => [])
        return { success: true, ...fileSystemRoots(fsList, process.platform === 'win32') }
    } catch (err: any) {
        log.error('Failed to get file system roots:', err)
        return { success: false, error: err.message }
    }
}
