import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { avatarSize, type BrowserAvatar, type BrowserProfile, type ProfileEdit } from '../shared/accessories'
import { writeJsonAtomically } from './setup/atomic-json'

export const localBrowserProfile: BrowserProfile = Object.freeze({ id: 'local', name: 'Local' })
export const namedBrowserId = (id: unknown): id is string =>
    typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id)

function profileName(value: unknown) {
    if (typeof value !== 'string' || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)) throw new Error('Enter a profile name.')
    const name = value.trim().replace(/\s+/g, ' ')
    if (!name || name.length > 36) throw new Error('Use a profile name of 1 to 36 characters.')
    return name
}

function validAvatar(value: unknown): value is BrowserAvatar {
    return typeof value === 'string' && (['automatic', 'initials', 'cat', 'leaf', 'moon'].includes(value)
        || (value.length === 5 + avatarSize ** 2 * 4 / 3 * 4 && /^rgba:[A-Za-z0-9+/]+$/.test(value)))
}

async function readRows(file: string): Promise<unknown> {
    return JSON.parse(await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '[]'
        throw error
    }))
}

const localDisplayFile = (userData: string) => join(userData, 'browser-preview', 'local-display-v1.json')

function displayProfile(row: BrowserProfile): BrowserProfile {
    return { id: row.id, name: profileName(row.name), ...(validAvatar(row.avatar) ? { avatar: row.avatar } : {}) }
}

async function readLocalProfile(file: string): Promise<BrowserProfile> {
    const rows = await readRows(file)
    if (!Array.isArray(rows) || rows.length > 1) throw new Error('Could not read the Browser profile list.')
    const row = rows[0] ?? localBrowserProfile
    if (row.id !== 'local') throw new Error('Invalid Browser profile.')
    return displayProfile(row)
}

// Display metadata is optional for older profiles and never determines extension access.
export async function localBrowserDisplayName(userData: string): Promise<string> {
    try { return (await readLocalProfile(localDisplayFile(userData))).name }
    catch { return localBrowserProfile.name }
}

/** Read only on an explicit profile request. Names never become directory names or partition keys. */
export class BrowserProfileStore {
    private profiles: BrowserProfile[] | undefined
    private readonly localFile: string
    private readonly file: string
    private pending: Promise<unknown> = Promise.resolve()
    constructor(userData: string) {
        this.localFile = localDisplayFile(userData)
        this.file = join(userData, 'browser-preview', 'profiles-v1.json')
    }

    private serialize<T>(work: () => Promise<T>) {
        const operation = this.pending.then(work, work)
        this.pending = operation
        return operation
    }

    private async load() {
        if (this.profiles) return this.profiles
        const [rows, local] = await Promise.all([readRows(this.file), readLocalProfile(this.localFile)])
        if (!Array.isArray(rows) || rows.length > 48) throw new Error('Could not read the Browser profile list.')
        const seen = new Set<string>()
        this.profiles = [local, ...rows.map(row => {
            if (!namedBrowserId(row?.id) || seen.has(row.id)) throw new Error('Invalid Browser profile.')
            seen.add(row.id)
            return displayProfile(row)
        })]
        return this.profiles
    }

    list() {
        return this.serialize(async () => (await this.load()).map(item => ({ ...item })))
    }

    resolve(id: unknown): BrowserProfile {
        if (id == null || id === 'local') return { ...(this.profiles?.[0] ?? localBrowserProfile) }
        const profile = this.profiles?.find(item => item.id === id)
        if (!profile) throw new Error('Choose an existing Browser profile.')
        return { ...profile }
    }

    save(input: ProfileEdit) {
        return this.serialize(async () => {
            const rows = await this.load()
            const previous = rows.find(row => row.id === input?.id)
            if (input?.id !== undefined && !previous) throw new Error('Choose an existing profile.')
            if (!previous && rows.length >= 49) throw new Error('You can have up to 48 named profiles.')
            let item: BrowserProfile
            if (input?.avatar !== undefined) {
                if (!previous || input.name !== undefined || !validAvatar(input.avatar)) throw new Error('Choose a valid avatar.')
                item = { ...previous, avatar: input.avatar }
            } else {
                const name = profileName(input?.name)
                const duplicate = [...rows, localBrowserProfile, { id: 'private', name: 'Incognito' }]
                    .some(row => row.id !== input.id && row.name.toLowerCase() === name.toLowerCase())
                if (duplicate) throw new Error('That name is already in use.')
                item = previous ? { ...previous, name } : { id: randomUUID(), name }
            }
            const next = input.id ? rows.map(row => row.id === input.id ? item : row) : [...rows, item]
            if (item.id === 'local') await writeJsonAtomically(this.localFile, [item])
            else await writeJsonAtomically(this.file, next.slice(1))
            this.profiles = next
            return { ...item }
        })
    }
}
