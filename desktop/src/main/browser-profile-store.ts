import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserProfile } from '../shared/accessories'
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

/** Read only on an explicit profile request. Names never become directory names or partition keys. */
export class BrowserProfileStore {
    private profiles: BrowserProfile[] | undefined
    private readonly file: string
    private pending: Promise<unknown> = Promise.resolve()
    constructor(userData: string) {
        this.file = join(userData, 'browser-preview', 'profiles-v1.json')
    }

    private serialize<T>(work: () => Promise<T>) {
        const operation = this.pending.then(work, work)
        this.pending = operation
        return operation
    }

    private async load() {
        if (this.profiles) return this.profiles
        const data = await readFile(this.file, 'utf8').catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return '[]'
            throw error
        })
        const rows: unknown = JSON.parse(data)
        if (!Array.isArray(rows) || rows.length > 48) throw new Error('Could not read the Browser profile list.')
        const seen = new Set<string>()
        this.profiles = rows.map(row => {
            if (!namedBrowserId(row?.id) || seen.has(row.id)) throw new Error('Invalid Browser profile.')
            seen.add(row.id)
            return { id: row.id, name: profileName(row.name) }
        })
        return this.profiles
    }

    list() {
        return this.serialize(async () => [localBrowserProfile, ...await this.load()].map(item => ({ ...item })))
    }

    resolve(id: unknown): BrowserProfile {
        if (id == null || id === localBrowserProfile.id) return localBrowserProfile
        const profile = this.profiles?.find(item => item.id === id)
        if (!profile) throw new Error('Choose an existing Browser profile.')
        return { ...profile }
    }

    save(input: { id?: string; name: string }) {
        return this.serialize(async () => {
            const name = profileName(input?.name)
            const rows = await this.load()
            if (input.id !== undefined && (!namedBrowserId(input.id) || !rows.some(row => row.id === input.id))) {
                throw new Error('Choose an existing named profile.')
            }
            if (!input.id && rows.length >= 48) throw new Error('You can have up to 48 named profiles.')
            const duplicate = [...rows, localBrowserProfile, { id: 'private', name: 'Incognito' }]
                .some(row => row.id !== input.id && row.name.toLowerCase() === name.toLowerCase())
            if (duplicate) throw new Error('That name is already in use.')
            const item = { id: input.id ?? randomUUID(), name }
            const next = input.id ? rows.map(row => row.id === input.id ? item : row) : [...rows, item]
            await writeJsonAtomically(this.file, next)
            this.profiles = next
            return { ...item }
        })
    }
}
