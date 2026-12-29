import type { AccessoryKind, AccessoryWindowState } from '../shared/accessories'

export const accessoryLabels = {
    browser: 'Browser',
    terminal: 'Terminal',
    files: 'File Explorer',
    devscope: 'DevScope'
} as const satisfies Record<AccessoryKind, string>

export function accessoryFromArgs(argv: readonly string[]): AccessoryKind | null {
    // A shortcut can choose one app. Never interpret a path, URL, profile or shell command here.
    const arg = argv.find(value => value.startsWith('--zyra-accessory='))
    const key = arg?.slice('--zyra-accessory='.length)
    return key && Object.hasOwn(accessoryLabels, key) ? key as AccessoryKind : null
}

export function accessoryDisplayName(kind: AccessoryKind, preview: boolean): string {
    return 'Zyra ' + accessoryLabels[kind] + (preview ? ' (Preview)' : '')
}

export function accessoryWindowTitle(state: Pick<AccessoryWindowState, 'kind' | 'sessionMode' | 'profile' | 'chooseProfile'>, preview: boolean): string {
    const name = accessoryDisplayName(state.kind, preview)
    if (state.kind !== 'browser') return name
    const context = state.chooseProfile ? 'Choose a profile' : state.sessionMode === 'incognito' ? 'Incognito' : state.profile?.name
    return context ? name + ' — ' + context : name
}

export function accessoryAppDetails(kind: AccessoryKind, appId: string, exe: string, iconPath: string, preview: boolean) {
    return {
        appId: appId + '.' + kind,
        appIconPath: iconPath,
        appIconIndex: 0,
        relaunchCommand: '"' + exe + '" --zyra-accessory=' + kind,
        relaunchDisplayName: accessoryDisplayName(kind, preview)
    }
}
