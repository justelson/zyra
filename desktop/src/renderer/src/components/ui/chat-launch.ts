export function isChatLaunch(pathOrHash: string): boolean {
    const path = pathOrHash.replace(/^#/, '').split(/[?#]/, 1)[0].toLowerCase().replace(/\/+$/, '')
    return !path || (path !== '/assistant/instructor' && /^\/assistant(?:\/|$)/.test(path))
}
