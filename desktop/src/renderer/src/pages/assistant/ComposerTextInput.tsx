import { PromptPredictionPreview } from './PromptPredictionPreview'
import type { VisiblePrediction } from './usePromptPrediction'
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState, type TextareaHTMLAttributes } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Box, Folder, SquareTerminal, X } from 'lucide-react'
import { FileEntryIcon } from '@/components/ui/FileEntryIcon'
import { INLINE_REFERENCE_CHIP_GEOMETRY, SKILL_REFERENCE_CHIP_TONE } from '@/components/ui/SkillReferenceChip'
import { composerNodeText, composerSelection, composerTokenDeletionRange, setComposerSelection } from './composer-rich-text'
import { sortInlineMentionTags, type InlineMentionTag } from './assistant-composer-inline-mentions'

// Geometry ported from T3's composerInlineChip: font-relative height, icon, gap,
// baseline and dismiss target, so changing the prompt font preserves alignment.
const geometry = `${INLINE_REFERENCE_CHIP_GEOMETRY} select-none`
const iconClass = 'block size-[1.17em] shrink-0 self-center opacity-85 [&>svg]:block'

type Props = TextareaHTMLAttributes<HTMLTextAreaElement> & {
    liveDictation?: boolean
    prediction?: VisiblePrediction | null
    reducePredictionMotion?: boolean
    tags: InlineMentionTag[]; theme: 'light' | 'dark'; onRemoveTag: (tag: InlineMentionTag) => void; onTagsChange: (tags: InlineMentionTag[]) => void
}

/** A text editor with real noneditable token chips and a textarea-compatible caret API. */
export const ComposerTextInput = forwardRef<HTMLTextAreaElement, Props>(function ComposerTextInput({ value = '', liveDictation, prediction, reducePredictionMotion, tags, theme, onRemoveTag, onTagsChange, onChange, onPaste, onCopy, onCut, onKeyDown, rows = 3, disabled, placeholder, ...props }, forwardedRef) {
    const rootRef = useRef<HTMLDivElement>(null)
    const chipRoots = useRef<Root[]>([])
    const composing = useRef(false)
    const renderedTheme = useRef(theme)
    const onRemove = useRef(onRemoveTag); onRemove.current = onRemoveTag
    // Chromium keeps filler <br> nodes after native deletion. Placeholder state
    // follows meaningful editor text, while native DOM/Undo remain untouched.
    const syncPlaceholder = () => {
        const root = rootRef.current
        if (root) root.dataset.composerEmpty = String(!composing.current && !composerNodeText(root).trim())
    }
    useImperativeHandle(forwardedRef, () => rootRef.current as unknown as HTMLTextAreaElement, [])

    useLayoutEffect(() => {
        const root = rootRef.current!
        Object.defineProperties(root, {
            value: { configurable: true, get: () => composerNodeText(root) },
            selectionStart: { configurable: true, get: () => composerSelection(root)[0] },
            selectionEnd: { configurable: true, get: () => composerSelection(root)[1] },
            setSelectionRange: { configurable: true, value: (start: number, end: number) => setComposerSelection(root, start, end) }
        })
        return () => { const roots = chipRoots.current; chipRoots.current = []; queueMicrotask(() => roots.forEach(chip => chip.unmount())) }
    }, [])

    useLayoutEffect(() => {
        const root = rootRef.current!, text = String(value)
        syncPlaceholder()
        const signature = JSON.stringify(tags.map(tag => [tag.id, tag.kind, tag.path]))
        const domSignature = JSON.stringify(readTags(root).map(tag => [tag.id, tag.kind, tag.path]))
        const existing = composerNodeText(root)
        if (composing.current || (existing === text && signature === domSignature && theme === renderedTheme.current)) return
        // Keep earlier words and the native selection in place. Never animate typed input or a final correction.
        if (liveDictation && signature === domSignature && theme === renderedTheme.current && text.startsWith(existing)
            && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            const added = text.slice(existing.length)
            if (added && !added.includes('\n')) {
                if (!existing) root.replaceChildren()
                const normal = getComputedStyle(root).color
                const accent = getComputedStyle(root).getPropertyValue('--accent-primary').trim() || normal
                const words = added.match(/\s*\S+|\s+$/g) || []
                words.forEach((content, index) => {
                    const span = document.createElement('span')
                    span.textContent = content
                    root.append(span)
                    span.animate([{ opacity: 0, color: accent }, { opacity: 1, color: accent, offset: .32 },
                        { opacity: 1, color: normal }], { duration: 740, delay: Math.min(200, index * 55), fill: 'backwards', easing: 'ease-out' })
                })
                syncPlaceholder()
                return
            }
        }
        // A native Browser guest can own the keyboard while this document's
        // activeElement still points at its last focused composer.
        const focused = root.ownerDocument.hasFocus() && root.ownerDocument.activeElement === root, caret = composerSelection(root)
        const oldRoots = chipRoots.current; chipRoots.current = []; queueMicrotask(() => oldRoots.forEach(chip => chip.unmount()))
        const nodes: Node[] = []
        const addText = (content: string) => content.split('\n').forEach((line, index) => { if (index) nodes.push(document.createElement('br')); nodes.push(document.createTextNode(line)) })
        let cursor = 0
        for (const tag of sortInlineMentionTags(tags)) {
            if (tag.start < cursor || tag.end > text.length) continue
            addText(text.slice(cursor, tag.start))
            const chip = document.createElement('span')
            chip.contentEditable = 'false'; chip.dataset.composerToken = text.slice(tag.start, tag.end)
            chip.dataset.composerTag = JSON.stringify(tag)
            chip.dataset.composerChip = tag.kind
            chip.className = `relative inline-flex align-[-0.125em] leading-none ${geometry} ${tag.kind === 'skill' ? SKILL_REFERENCE_CHIP_TONE : tag.kind === 'command' ? 'border-amber-500/25 bg-amber-500/[0.12] text-amber-700 dark:text-amber-300' : 'border-[var(--surface-divider)] bg-[var(--surface-active)] text-sparkle-text'}`
            chip.title = tag.kind === 'skill' ? `Skill: ${tag.label}` : tag.relativePath
            const chipRoot = createRoot(chip); chipRoots.current.push(chipRoot)
            const icon = tag.kind === 'skill' ? <Box className={iconClass} /> : tag.kind === 'command' ? <SquareTerminal className={iconClass} /> : tag.kind === 'directory' ? <Folder className={iconClass} /> : <FileEntryIcon pathValue={tag.path} kind="file" theme={theme} size={14} className={iconClass} />
            chipRoot.render(<>{icon}<span className="block max-w-[24ch] self-center truncate leading-tight">{tag.label}</span><button type="button" tabIndex={-1} aria-label={`Remove ${tag.label}`} onMouseDown={event => event.preventDefault()} onClick={() => { root.focus(); const live = readTags(root).find(entry => entry.id === tag.id); if (!live) return; setComposerSelection(root, live.start, live.end); if (!document.execCommand('delete')) onRemove.current(live) }} className="ml-[0.17em] inline-flex size-[1.17em] shrink-0 items-center justify-center rounded-sm text-sparkle-text-muted/70 transition-colors hover:bg-white/10 hover:text-sparkle-text"><X size={11} /></button></>)
            nodes.push(chip); cursor = tag.end
        }
        addText(text.slice(cursor)); root.replaceChildren(...nodes)
        syncPlaceholder()
        renderedTheme.current = theme
        if (focused) setComposerSelection(root, Math.min(caret[0], text.length), Math.min(caret[1], text.length))
    }, [value, tags, theme, liveDictation])

    const emit = (event: unknown) => { syncPlaceholder(); onChange?.(event as Parameters<NonNullable<Props['onChange']>>[0]); onTagsChange(readTags(rootRef.current!)) }
    const insert = (text: string) => { rootRef.current?.focus(); const escaped = document.createElement('div'); escaped.textContent = text; document.execCommand('insertHTML', false, escaped.innerHTML.replace(/\r?\n/g, '<br>')) }
    const copySelection = (event: React.ClipboardEvent<HTMLDivElement>, cut = false) => {
        const [start, end] = composerSelection(rootRef.current!)
        if (start === end) return
        event.preventDefault()
        event.clipboardData.setData('text/plain', composerNodeText(rootRef.current!).slice(start, end))
        if (cut && !disabled) document.execCommand('delete')
    }
    const [ime, setIme] = useState(false)
    const offer = !disabled && !value && !ime && prediction ? prediction : null
    const suggestion = offer && !offer.dismissed ? offer.items[offer.index] : null
    const held = useRef<{ items: string[]; previewed: boolean } | null>(null)
    const insertSuggestion = (index: number) => {
        const root = rootRef.current
        const text = offer?.items[index]
        if (!root || !text || composing.current || composerNodeText(root) || root.ownerDocument.activeElement !== root) return
        if (root.ownerDocument.execCommand('insertText', false, text)) offer.finish(index)
    }
    const hint = offer && offer.items.length > 1
        ? 'Suggestion ' + (offer.index + 1) + ' of ' + offer.items.length + '. Left or right to preview, Tab to insert, hold Tab and press a number to preview. Escape to dismiss.'
        : 'Tab to insert, Escape to dismiss'
    return <>
    <div role="textbox" aria-multiline="true" {...props as React.HTMLAttributes<HTMLDivElement>} ref={rootRef} style={{ ...props.style, minHeight: `${rows}lh` }} contentEditable={!disabled} suppressContentEditableWarning aria-disabled={disabled || undefined} data-composer-text-input data-composer-empty={!String(value).trim()} aria-description={suggestion ? suggestion + ' · ' + hint : offer?.dismissed ? 'Tab to restore suggestions' : undefined} data-placeholder={suggestion ? '' : placeholder} className={`${props.className || ''} ${suggestion ? '[grid-area:1/1] min-w-0' : ''} relative whitespace-pre-wrap break-words before:pointer-events-none before:absolute before:font-normal before:text-sparkle-text-muted before:opacity-80 data-[composer-empty=true]:before:content-[attr(data-placeholder)]`}
        onInput={event => { if (composing.current) syncPlaceholder(); else emit(event) }}
        onCompositionStart={() => { held.current = null; setIme(true); composing.current = true; syncPlaceholder() }} onCompositionEnd={event => { composing.current = false; setIme(false); emit(event) }}
        onBlur={event => { held.current = null; props.onBlur?.(event as unknown as React.FocusEvent<HTMLTextAreaElement>) }}
        onKeyUp={event => {
            if (event.key === 'Tab' && held.current) {
                const active = held.current
                held.current = null
                if (active.items === offer?.items && !active.previewed && !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
                    if (offer.dismissed) offer.restore()
                    else insertSuggestion(offer.index)
                }
            }
            props.onKeyUp?.(event as unknown as React.KeyboardEvent<HTMLTextAreaElement>)
        }}
        onKeyDown={event => {
            if (composing.current || event.nativeEvent.isComposing) return
            if (offer && !event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey
                && !composerNodeText(event.currentTarget)) {
                const digit = held.current?.items === offer.items && /^[0-9]$/.test(event.key)
                const arrow = !offer.dismissed && offer.items.length > 1 && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
                if (digit || arrow || event.key === 'Tab' || (!offer.dismissed && event.key === 'Escape')) {
                    event.preventDefault()
                    event.stopPropagation()
                    if (event.repeat) return
                    if (event.key === 'Tab') {
                        held.current = { items: offer.items, previewed: false }
                    } else if (digit) {
                        // A number only changes the preview. Even invalid digits consume this chord.
                        held.current!.previewed = true
                        const index = Number(event.key) - 1
                        if (index >= 0 && index < offer.items.length) offer.select(index)
                    } else {
                        held.current = null
                        if (arrow) offer.select(offer.index + (event.key === 'ArrowLeft' ? -1 : 1))
                        else offer.finish()
                    }
                    return
                }
            }
            if (!disabled && (event.key === 'Backspace' || event.key === 'Delete')) {
                const root = rootRef.current!
                const [start, end] = composerSelection(root)
                const range = composerTokenDeletionRange(readTags(root), start, end, event.key)
                if (range) {
                    event.preventDefault()
                    setComposerSelection(root, ...range)
                    // Native editing keeps the prompt, chip metadata and undo history together.
                    root.ownerDocument.execCommand('delete')
                    return
                }
            }
            if (event.key !== 'Backspace' && event.key !== 'Delete') onKeyDown?.(event as unknown as Parameters<NonNullable<Props['onKeyDown']>>[0])
            if (!event.defaultPrevented && event.key === 'Enter') { event.preventDefault(); document.execCommand('insertLineBreak') }
        }}
        onPaste={event => {
            onPaste?.(event as unknown as Parameters<NonNullable<Props['onPaste']>>[0])
            if (!event.defaultPrevented) { event.preventDefault(); insert(event.clipboardData.getData('text/plain')) }
        }}
        onCopy={event => { onCopy?.(event as unknown as Parameters<NonNullable<Props['onCopy']>>[0]); if (!event.defaultPrevented) copySelection(event) }}
        onCut={event => { onCut?.(event as unknown as Parameters<NonNullable<Props['onCut']>>[0]); if (!event.defaultPrevented) copySelection(event, true) }}
    />
    {offer && !offer.dismissed && <PromptPredictionPreview prediction={offer} placeholder={placeholder} className={props.className} reduceMotion={reducePredictionMotion} />}
    </>
})

function readTags(root: HTMLElement): InlineMentionTag[] {
    const result: InlineMentionTag[] = []
    let offset = 0
    const visit = (node: Node) => {
        if (node instanceof HTMLElement && node.dataset.composerTag) {
            const tag = JSON.parse(node.dataset.composerTag) as InlineMentionTag
            const length = composerNodeText(node).length
            result.push({ ...tag, start: offset, end: offset + length }); offset += length
        } else if (node.nodeType === Node.TEXT_NODE || node instanceof HTMLBRElement) offset += composerNodeText(node).length
        else node.childNodes.forEach(visit)
    }
    root.childNodes.forEach(visit)
    return result
}
