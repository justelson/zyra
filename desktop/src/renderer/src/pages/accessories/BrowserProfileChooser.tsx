import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, ChevronRight, LoaderCircle, Pencil, Plus, UserRound } from 'lucide-react'
import type { BrowserProfile } from '@shared/accessories'
import { IncognitoIcon } from '@/components/ui/IncognitoIcon'
import './browser-profiles.css'

export function BrowserProfileChooser() {
    const [profiles, setProfiles] = useState<BrowserProfile[] | null>(null)
    const [edit, setEdit] = useState<{ id?: string; name: string } | null>(null)
    const [error, setError] = useState('')
    const [busy, setBusy] = useState('')
    const locked = useRef(false)
    const api = window.devscope.accessories

    const load = useCallback(async () => {
        setError('')
        try {
            const result = await api.listProfiles()
            if (!result.success) throw new Error(result.error)
            setProfiles(result.profiles)
        } catch { setError('Could not load your profiles. Your saved data is unchanged.') }
    }, [api])
    useEffect(() => { void load() }, [load])

    async function open(id: string) {
        const result = await api.open(id === 'incognito'
            ? { kind: 'browser', sessionMode: 'incognito' }
            : { kind: 'browser', sessionMode: 'normal', profileId: id })
        if (!result.success) throw new Error(result.error)
        await window.devscope.window.close()
    }

    async function perform(id: string, action: () => Promise<void>) {
        if (locked.current) return
        locked.current = true
        setBusy(id)
        setError('')
        try { await action() }
        catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not open the Browser.') }
        finally { setBusy(''); locked.current = false }
    }

    function save(event: FormEvent) {
        event.preventDefault()
        if (!edit?.name.trim()) return
        void perform('save', async () => {
            const result = await api.saveProfile(edit)
            if (!result.success) throw new Error(result.error)
            const saved = result.profile
            setProfiles(list => edit.id ? (list || []).map(p => p.id === saved.id ? saved : p) : [...list || [], saved])
            setEdit(null)
            if (!edit.id) await open(saved.id)
        })
    }

    return <section aria-label="Browser profiles" className="browser-profiles">
        <div className="browser-profiles-inner">
            <h1>{edit ? edit.id ? 'Rename profile' : 'New profile' : 'Choose a profile'}</h1>
            <p>{edit?.id ? 'Your sign-ins, history and bookmarks stay with this profile.' : 'Each profile keeps its own sign-ins, history and bookmarks.'}</p>
            {error && <div role="alert" className="mt-3 text-xs text-red-400">{error}
                {!profiles && <button className="ml-2 underline" type="button" onClick={() => void load()}>Try again</button>}
            </div>}
            {edit ? <form onSubmit={save} onKeyDown={event => {
                if (event.key === 'Escape' && !busy) { event.preventDefault(); setEdit(null); setError('') }
            }}>
                <label htmlFor="profile-name">Profile name</label>
                <input id="profile-name" maxLength={36} value={edit.name} autoFocus autoComplete="off"
                    onChange={event => setEdit({ ...edit, name: event.target.value })} placeholder="Work, personal…" />
                <div className="mt-4 flex justify-end gap-2">
                    <button type="button" disabled={!!busy} onClick={() => { setEdit(null); setError('') }}>Cancel</button>
                    <button type="submit" disabled={!!busy || !edit.name.trim()}>{edit.id ? 'Save' : 'Create and open'}<ArrowRight size={14}/></button>
                </div>
            </form> : <>
                <div className="browser-profiles-list">
                    {!profiles && !error && <LoaderCircle size={18} role="status" aria-label="Loading profiles" className="animate-spin motion-reduce:animate-none" />}
                    {profiles?.map(profile => <div key={profile.id} className="browser-profile-row">
                        <button type="button" disabled={!!busy} onClick={() => void perform(profile.id, () => open(profile.id))}>
                            <span className="browser-profile-avatar">{profile.id === 'local' ? <UserRound size={17} /> : Array.from(profile.name)[0]?.toUpperCase()}</span>
                            <span className="min-w-0 flex-1 truncate text-left" title={profile.name}>{profile.name}</span>
                            {busy === profile.id ? <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none"/> : <ChevronRight size={15}/>}
                        </button>
                        {profile.id !== 'local' && <button type="button" aria-label={'Rename ' + profile.name} title="Rename profile"
                            disabled={!!busy} onClick={() => { setEdit(profile); setError('') }}><Pencil size={14}/></button>}
                    </div>)}
                </div>
                <footer>
                    <button type="button" disabled={!!busy || !profiles} onClick={() => { setEdit({ name: '' }); setError('') }}><Plus size={16}/>Add profile</button>
                    <button type="button" disabled={!!busy} onClick={() => void perform('incognito', () => open('incognito'))}>
                        <IncognitoIcon size={17} />Incognito
                    </button>
                </footer>
            </>}
        </div>
    </section>
}
