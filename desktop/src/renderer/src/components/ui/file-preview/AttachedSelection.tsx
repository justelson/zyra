import { Check, Copy } from 'lucide-react'
import { useEffect, useMemo, useState, type RefObject } from 'react'
import type { editor } from 'monaco-editor'
import { codeRevision } from '@/pages/assistant/assistant-code-context'
import type { PreviewFocusSelection } from './types'
import { usePreviewPathCopy } from './usePreviewPathCopy'

// Don't turn opening a reference into an active text selection (and another Ask toolbar).
function highlightMarkdown(root: HTMLElement, source: string, selection: PreviewFocusSelection) {
    const doc = root.ownerDocument
    const from = source.split('\n', selection.startLine - 1).reduce((n, line) => n + line.length + 1, 0) + (selection.startColumn ?? 1) - 1
    let cleanup: (() => void) | undefined
    const reveal = () => {
        const blocks = Array.from(root.querySelectorAll<HTMLElement>('[data-markdown-start]'))
        const block = blocks.reverse().find(node => Number(node.dataset.markdownStart) <= from && Number(node.dataset.markdownEnd) > from)
        const candidates = block ? [block] : Array.from(root.querySelectorAll<HTMLElement>('.markdown-body'))
        for (const node of candidates) {
            const search = selection.text.trim()
            const walker = doc.createTreeWalker(node, NodeFilter.SHOW_TEXT)
            const texts: Text[] = []
            let content = ''
            for (let leaf = walker.nextNode(); leaf; leaf = walker.nextNode()) {
                if (leaf.parentElement?.closest('button, [aria-hidden=true], textarea')) continue
                texts.push(leaf as Text)
                content += leaf.textContent
            }
            const offsetHint = selection.renderedStart ?? 0
            const index = content.startsWith(search, offsetHint) ? offsetHint : content.indexOf(search)
            if (index < 0 || !search) continue
            const range = doc.createRange()
            let offset = 0
            for (const text of texts) {
                if (index >= offset && index < offset + text.length) range.setStart(text, index - offset)
                if (index + search.length <= offset + text.length) {
                    range.setEnd(text, index + search.length - offset)
                    break
                }
                offset += text.length
            }
            const highlights = doc.defaultView?.CSS.highlights
            const mark = new Highlight(range)
            highlights?.set('zyra-attached-text', mark)
            cleanup = () => { if (highlights?.get('zyra-attached-text') === mark) highlights.delete('zyra-attached-text') }
            range.startContainer.parentElement?.scrollIntoView({block:'center'})
            return true
        }
        if (!block) return false
        block.dataset.attachedBlock = 'true'
        block.scrollIntoView({block:'center'})
        cleanup = () => { delete block.dataset.attachedBlock }
        return true
    }
    const observer = new MutationObserver(() => { if (reveal()) observer.disconnect() })
    if (!reveal()) observer.observe(root, { childList: true, subtree: true })
    const timeout = window.setTimeout(() => observer.disconnect(), 8000)
    return () => { window.clearTimeout(timeout); observer.disconnect(); cleanup?.() }
}

export function AttachedSelection({ selection, source, instance, markdownRef, dirty }: {
    selection: PreviewFocusSelection
    source: string
    instance: editor.IStandaloneCodeEditor | null
    markdownRef: RefObject<HTMLDivElement | null>
    dirty: boolean
}) {
    const { copyPath: copyText, copied, copyFailed } = usePreviewPathCopy(selection.text)
    const [expanded, setExpanded] = useState(false)
    const stale = useMemo(() => selection.stale || codeRevision(source) !== selection.sourceRevision, [selection, source])
    useEffect(() => {
        if (dirty || stale) return
        if (selection.renderedMarkdown && markdownRef.current) return highlightMarkdown(markdownRef.current, source, selection)
        const model = instance?.getModel()
        if (!model || !instance) return
        const line = selection.startLine
        if (line < 1 || line > model.getLineCount()) return
        const snippet = selection.text.replace(/\r\n/g, '\n')
        const column = selection.startColumn ?? model.getLineContent(line).indexOf(snippet.split('\n')[0]) + 1
        if (column < 1) return
        const pieces = snippet.split('\n')
        const range = {startLineNumber:line, startColumn:column, endLineNumber:line+pieces.length-1,
            endColumn:pieces.length === 1 ? column+snippet.length : pieces[pieces.length-1].length+1}
        if (model.getValueInRange(range).replace(/\r\n/g, '\n') !== snippet) return
        const decorations = instance.createDecorationsCollection([{range, options:{inlineClassName:'viewer-attached-text'}}])
        instance.revealRangeInCenter(range)
        return () => decorations.clear()
    }, [selection, dirty, stale, source, instance, markdownRef])
    const lineLabel = selection.endLine === selection.startLine ? `Line ${selection.startLine}` : `Lines ${selection.startLine}–${selection.endLine}`
    return <div className="shrink-0 border-b border-[var(--surface-divider)] bg-[var(--surface-topbar)] px-3 text-[11px] text-sparkle-text-secondary">
        <div className="flex h-8 items-center gap-2">
            <button type="button" className="min-w-0 flex-1 truncate text-left hover:text-sparkle-text" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                {stale || dirty ? 'File changed · ' : ''}{lineLabel} · {expanded ? 'Hide attached text' : 'Show attached text'}
            </button>
            <button type="button" onClick={() => void copyText()} className="inline-flex shrink-0 items-center gap-1.5 hover:text-sparkle-text">
                {copied ? <Check size={12}/> : <Copy size={12}/>}{copied ? 'Copied' : copyFailed ? 'Copy failed' : 'Copy text'}
            </button>
        </div>
        {expanded && <pre className="mb-2 max-h-32 select-text overflow-auto whitespace-pre-wrap text-sparkle-text">{selection.text}</pre>}
    </div>
}
