import type { AccessoryWindowState } from '../shared/accessories'
import type { BrowserSessionMode } from '../shared/browser-view'
import { namedBrowserId } from './browser-profile-store'

// Main owns this mapping for the lifetime of a window. Renderers can't supply
// partition paths or override a profile on a history, bookmark or tab request.
type BrowserScope = { mode: BrowserSessionMode | 'chooser'; profileId?: string }
const owners = new Map<number, BrowserScope>()

export function registerBrowserScope(contentsId: number, state: AccessoryWindowState) {
    const scope: BrowserScope = { mode: state.chooseProfile ? 'chooser' : state.sessionMode }
    if (state.profile && state.profile.id !== 'local') {
        if (scope.mode !== 'normal' || !namedBrowserId(state.profile.id)) throw new Error('Invalid Browser profile.')
        scope.profileId = state.profile.id
    }
    owners.set(contentsId, scope)
    return () => { if (owners.get(contentsId) === scope) owners.delete(contentsId) }
}

export function ownerBrowserScope(contentsId?: number) {
    return contentsId == null ? undefined : owners.get(contentsId)
}

export function browserProfileId(contentsId?: number) {
    return ownerBrowserScope(contentsId)?.profileId
}

export function assertBrowserScope(contentsId: number, mode: BrowserSessionMode, sourceId?: number) {
    const scope = ownerBrowserScope(contentsId)
    if ((scope && scope.mode !== mode) || (sourceId != null && browserProfileId(sourceId) !== scope?.profileId)) {
        throw new Error('Browser tabs must stay in their original profile and session mode.')
    }
}
