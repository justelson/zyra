export function pathKey(path: string): string {
    const normalized = path.replace(/[\\/]+$/, '').replace(/\\/g, '/')
    return /^(?:[a-z]:|\/\/)/i.test(normalized) ? normalized.toLowerCase() : normalized
}

const SYSTEM_PARTS = new Set([
    'appdata', 'programdata', 'program files', 'program files (x86)',
    'windows', 'node_modules', '.git', '.zyra-worktrees', '.venv', 'venv',
    'dist', 'build', 'target', '__pycache__'
])

export function isSystemProjectPath(path: string): boolean {
    return pathKey(path).toLowerCase().split('/').some(part => SYSTEM_PARTS.has(part))
}
