import { ImagePlus } from 'lucide-react'
import { useRef, useState } from 'react'
import { NO_CHAT_WALLPAPER, type ChatWallpaper } from '@shared/chat-wallpaper'
import { useSettings } from '@/lib/settings'
import { importChatWallpaper } from '@/lib/chat-wallpaper-assets'
import { useChatWallpaperResource } from '@/lib/use-chat-wallpaper'
import { SettingsRow, SettingsSection, SettingsSlider, SettingsSegmented } from '../settings-layout'

export function ChatWallpaperSettings() {
    const { settings, updateSettings } = useSettings()
    const fileInput = useRef<HTMLInputElement>(null)
    const [selection, setSelection] = useState<{asset:string;name:string}|null>(null)
    const saved = settings.appearanceChatWallpaper ?? NO_CHAT_WALLPAPER
    const [draft, stage] = useState<ChatWallpaper | null>(null), [base, setBase] = useState(saved)
    const [busy, setBusy] = useState(false), [notice, report] = useState('')
    const value = draft ?? saved
    const { missing, style } = useChatWallpaperResource(value)
    function edit(next: ChatWallpaper) { if (!draft) setBase(saved); stage(next); report('') }
    async function select(file: File) {
        setBusy(true)
        try { const asset = await importChatWallpaper(file); edit({ ...NO_CHAT_WALLPAPER, asset }); setSelection({asset,name:file.name}) }
        catch (error) { report(error instanceof Error ? error.message : 'Could not import this image.') } finally { setBusy(false) }
    }
    async function apply() {
        if (!draft || missing) return
        if (JSON.stringify(saved) !== JSON.stringify(base)) { report('Wallpaper changed elsewhere. Discard this preview and try again.'); return }
        setBusy(true)
        try { await updateSettings({ appearanceChatWallpaper: draft }); stage(null); report('Wallpaper saved.') }
        catch { report('Wallpaper could not be saved.') } finally { setBusy(false) }
    }
    const secondary = 'rounded-md border border-[var(--settings-border)] bg-[var(--settings-control)] px-3 py-1.5 text-xs font-medium text-[var(--settings-text)] hover:bg-[var(--settings-control-hover)] focus-visible:ring-2 focus-visible:ring-[var(--accent-primary)]'
    return <SettingsSection title="Conversation wallpaper" hideHeader>
        <fieldset disabled={busy} className="min-w-0">
            <input ref={fileInput} hidden type="file" accept="image/png,image/jpeg,image/webp" onChange={event => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void select(file)
            }} />
            <SettingsRow title="Background image"
                description={value.asset ? 'Only the area behind messages changes.' : 'Choose a PNG, JPEG or WebP up to 12 MB. It stays on this device.'}
                control={<button type="button" className={secondary + ' inline-flex items-center gap-2'} onClick={() => fileInput.current?.click()}>
                    <ImagePlus size={15} />{value.asset ? 'Change image' : 'Choose image'}
                </button>} />
            {value.asset && <>
                <figure className="mx-4 my-3 overflow-hidden rounded-lg border border-[var(--settings-border)]">
                    <figcaption className="flex items-center justify-between gap-3 bg-[var(--settings-control)] px-3 py-2 text-xs">
                        <span className="shrink-0">Chat preview</span>
                        <span className="min-w-0 truncate text-[var(--settings-text-secondary)]">
                            {selection?.asset === value.asset ? selection.name : 'Local image'}
                        </span>
                    </figcaption>
                    <div aria-label="Wallpaper framing preview" className="relative isolate flex h-44 flex-col justify-center gap-3 bg-sparkle-bg px-[8%] text-sm sm:h-48">
                        {missing ? <p className="text-center text-xs text-sparkle-text-secondary" role="alert">
                            This image is unavailable on this device. Choose another image or remove it.
                        </p> : <>
                            {style && <div aria-hidden="true" data-wallpaper-image className="pointer-events-none absolute inset-0 -z-10" style={style} />}
                            <span className="max-w-[78%] self-end rounded-xl bg-[var(--surface-floating)] px-3 py-1.5">How does this look?</span>
                            <span className="max-w-[82%] self-start rounded-xl bg-[var(--surface-floating)] px-3 py-1.5">Here’s a sample reply.</span>
                        </>}
                    </div>
                </figure>
                {!missing && <>
                    <SettingsRow title="Wallpaper opacity" description={null} control={
                        <SettingsSlider label="Wallpaper opacity" min={0} max={100} unit="%" value={value.opacity ?? 100}
                            onChange={opacity => edit({ ...value, opacity })} />
                    } />
                    <SettingsRow title="Image fit" description={null} control={
                        <SettingsSegmented label="Image fit" value={value.fit} options={[{value:'cover',label:'Fill'},{value:'contain',label:'Fit'}]}
                            onChange={fit => edit({ ...value, fit })} />
                    } />
                    {(['x','y'] as const).map(key => {
                        const label = key === 'x' ? 'Horizontal position' : 'Vertical position'
                        return <SettingsRow key={key} title={label} description={null} control={
                            <SettingsSlider label={label} min={0} max={100} unit="%" value={value[key]} onChange={n => edit({ ...value, [key]:n })} />
                        } />
                    })}
                </>}
            </>}
            {(value.asset || draft) && <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-end gap-2 rounded-b-xl border-t border-[var(--settings-border)] bg-[var(--settings-bg)] px-4 py-3 text-xs">
                {value.asset && <button type="button" className="mr-auto text-[var(--settings-text-secondary)] underline-offset-4 hover:underline"
                    onClick={() => edit(NO_CHAT_WALLPAPER)}>Remove image</button>}
                {draft && <>
                    <button type="button" className={secondary} onClick={() => { stage(null); report('') }}>Discard</button>
                    <button type="button" disabled={missing} className="rounded-md bg-[var(--accent-primary)] px-3 py-1.5 font-semibold text-[var(--accent-contrast)] disabled:opacity-50"
                        onClick={() => void apply()}>{value.asset ? 'Apply wallpaper' : 'Apply removal'}</button>
                </>}
            </div>}
            <small role="status" className={notice ? 'block px-4 pb-3 text-xs text-[var(--settings-text-secondary)]' : 'sr-only'}>
                {notice || (draft ? 'Unsaved changes' : '')}
            </small>
        </fieldset>
    </SettingsSection>
}
