import { join } from 'node:path'
import { BrowserHistoryStore, getBrowserHistoryFilePath } from './browser-history-store'
import { BrowserBookmarksStore, getBrowserBookmarksFilePath } from './browser-bookmarks-store'
import { ExternalBrowserHistoryService } from './external-browser-history/service'
import { namedBrowserId } from './browser-profile-store'

function createStores(path: string) {
    const history = new BrowserHistoryStore(getBrowserHistoryFilePath(path))
    return {
        history,
        bookmarks: new BrowserBookmarksStore(getBrowserBookmarksFilePath(path)),
        imports: new ExternalBrowserHistoryService(history)
    }
}

/** Leave the original default files in place. Each profile owns its import scans and write queues. */
export class BrowserProfileData {
    private readonly stores = new Map<string, ReturnType<typeof createStores>>()
    constructor(private readonly root: () => string) {}

    get(profileId?: string) {
        if (profileId !== undefined && !namedBrowserId(profileId)) throw new Error('Invalid Browser profile.')
        const key = profileId ?? 'local'
        const cached = this.stores.get(key)
        if (cached) return cached
        const root = this.root()
        const stores = createStores(profileId ? join(root, 'browser-profiles', profileId) : root)
        this.stores.set(key, stores)
        return stores
    }
}
