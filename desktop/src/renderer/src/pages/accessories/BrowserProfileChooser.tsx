import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, ChevronRight, LoaderCircle, Pencil, Plus, Camera, Check, X } from 'lucide-react'
import { BrowserProfileAvatar, icons, readAvatar } from './BrowserProfileAvatar'
import type { BrowserAvatar, BrowserProfile } from '@shared/accessories'
import { IncognitoIcon } from '@/components/ui/IncognitoIcon'
import './browser-profiles.css'

export function BrowserProfileChooser() {
    const [profiles, setProfiles] = useState<BrowserProfile[] | null>(null)
    const [edit, setEdit] = useState<{ id?: string; name: string } | null>(null)
    const [picker, setPicker] = useState('')
    const file = useRef<HTMLInputElement>(null)
    useEffect(() => {
        if (picker) file.current?.parentElement?.scrollIntoView({ block: 'nearest' })
    }, [picker])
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
        if (!edit) return
        void perform('save', async () => {
            const result = await api.saveProfile(edit)
            if (!result.success) throw new Error(result.error)
            const saved = result.profile
            setProfiles(list => edit.id ? (list || []).map(p => p.id === saved.id ? saved : p) : [...list || [], saved])
            setEdit(null)
            if (!edit.id) await open(saved.id)
        })
    }

    function choose(id: string, choice: BrowserAvatar | File) {
        void perform('avatar', async () => {
            const avatar = typeof choice === 'string' ? choice : await readAvatar(choice)
            const result = await api.saveProfile({ id, avatar })
            if (!result.success) throw new Error(result.error)
            setProfiles(list => list?.map(p => p.id === id ? result.profile : p) ?? null)
            setPicker('')
        })
    }

    return <section aria-label="Browser profiles" className="browser-profiles">
        <div className="browser-profiles-inner">
            <h1>{edit && !edit.id ? 'New profile' : 'Choose a profile'}</h1>
            <p>{edit?.id ? 'Your sign-ins, history and bookmarks stay with this profile.' : 'Each profile keeps its own sign-ins, history and bookmarks.'}</p>
            {error && !edit?.id && !picker && <div role="alert" className="mt-3 text-xs text-red-400">{error}
                {!profiles && <button className="ml-2 underline" type="button" onClick={() => void load()}>Try again</button>}
            </div>}
            {edit && !edit.id ? <form onSubmit={save} onKeyDown={event => {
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
                    {profiles?.map(profile => {
                        const { id, name } = profile
                        const editing = edit?.id === id
                        const expanded = picker === id
                        return <div key={id} onKeyDown={event => {
                            if (event.key === 'Escape' && !busy) { setEdit(null); setPicker(''); setError('') }
                        }}>
                            <div className="browser-profile-row">
                                <button className="browser-profile-avatar" aria-label={'Change avatar for ' + name} title="Change avatar"
                                    aria-expanded={expanded} disabled={!!busy} onClick={() => { setPicker(expanded ? '' : id); setEdit(null); setError('') }}>
                                    <BrowserProfileAvatar profile={profile}/><Camera size={15}/>
                                </button>
                                {editing ? <form key={id} onSubmit={save}>
                                    <input autoFocus id="profile-name" aria-label="Profile name" aria-invalid={!!error} disabled={!!busy}
                                        value={edit.name} onChange={event => { setEdit({ id, name: event.target.value }); setError('') }}/>
                                    <button disabled={!!busy} type="submit" aria-label="Save"><Check size={15}/></button>
                                    <button disabled={!!busy} type="button" aria-label="Cancel" onClick={() => { setEdit(null); setError('') }}><X size={15}/></button>
                                </form> : <>
                                    <button className="profile-open" disabled={!!busy} onClick={() => void perform(id, () => open(id))}>
                                        <span className="truncate" title={name}>{name}</span><ChevronRight size={15}/>
                                    </button>
                                    <button className="profile-pencil" aria-label={'Rename ' + name} title="Rename profile" disabled={!!busy}
                                        onClick={() => { setEdit({ id, name }); setPicker(''); setError('') }}><Pencil size={14}/></button>
                                </>}
                            </div>
                            {expanded && <div className="profile-options" role="group" aria-label="Avatar choices">
                                {(['automatic','initials','cat','leaf','moon'] as const).map(value => {
                                    const Icon = value === 'initials' || value === 'automatic' ? null : icons[value]
                                    const label = value[0].toUpperCase() + value.slice(1)
                                    return <button key={value} disabled={!!busy} aria-label={label} title={label}
                                        aria-pressed={(profile.avatar ?? 'automatic') === value} onClick={() => choose(id, value)}>
                                        {Icon ? <Icon size={16}/> : label}
                                    </button>
                                })}
                                <button disabled={!!busy} aria-pressed={!!profile.avatar?.startsWith('rgba:')} onClick={() => file.current?.click()}>Upload image</button>
                                <input hidden ref={file} type="file" accept="image/jpeg,image/png,image/webp" onChange={event => {
                                    const image = event.target.files?.[0]
                                    event.target.value = ''
                                    if (image) choose(id, image)
                                }}/>
                                <p>Automatic uses initials. Google photos are unavailable.</p>
                            </div>}
                            {(expanded || editing) && error && <div role="alert" className="text-xs text-red-500">{error}</div>}
                        </div>
                    })}
                </div>
                <footer>
                    <button type="button" disabled={!!busy || !profiles} onClick={() => { setPicker(''); setEdit({ name: '' }); setError('') }}><Plus size={16}/>Add profile</button>
                    <button type="button" disabled={!!busy} onClick={() => void perform('incognito', () => open('incognito'))}>
                        <IncognitoIcon size={17} />Incognito
                    </button>
                </footer>
            </>}
        </div>
    </section>
}
