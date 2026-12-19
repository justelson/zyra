import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Editor, defaultValueCtx, editorViewCtx, editorViewOptionsCtx, rootCtx, serializerCtx } from '@milkdown/kit/core'
import { commonmark } from '@milkdown/kit/preset/commonmark'
import { gfm } from '@milkdown/kit/preset/gfm'
import { clipboard } from '@milkdown/kit/plugin/clipboard'
import { history } from '@milkdown/kit/plugin/history'
import { undoDepth, redoDepth } from '@milkdown/kit/prose/history'
import { registerEditorHistory } from './previewEditorHistory'
import { indent } from '@milkdown/kit/plugin/indent'
import type { EditorView } from '@milkdown/kit/prose/view'
import { toggleMark } from '@milkdown/kit/prose/commands'
import { Bold, Italic, Strikethrough } from 'lucide-react'
import { MarkdownInteractionLayer } from '../markdown/MarkdownInteractionLayer'
import { MARKDOWN_PREVIEW_NAVIGATE_EVENT, scanMarkdownHeadingTargets } from '../markdown/markdownHeadingIds'
import { milkdownLinks } from './milkdownLinks'
import { PreviewMarkdownSelection } from './PreviewMarkdownSelection'
import { createDocumentSource, markdownRanges } from './markdownDocumentSource'
import type { MarkdownEditing } from './MarkdownEditing'
import '@milkdown/kit/prose/view/style/prosemirror.css'
import './milkdown-document.css'

interface Props {
    editing: MarkdownEditing
    filePath: string
    linkSearchRoot?: string
    onInternalLinkClick?: (href: string) => Promise<boolean | void> | boolean | void
    onLinkNotice?: (message: string, tone: 'info' | 'error') => void
    initialSourceLine?: number | null
}

function indexDocument(view: EditorView, source: string, ranges = markdownRanges(source)) {
    const headings = scanMarkdownHeadingTargets(source)
    let heading = 0
    view.state.doc.forEach((node, pos, index) => {
        const element = view.nodeDOM(pos) as HTMLElement | null
        if (!element?.dataset) return
        const range = ranges[index]
        if (range) {
            element.dataset.markdownStart = String(range.start)
            element.dataset.markdownEnd = String(range.end)
        }
        if (node.type.name === 'heading') element.id = headings[heading++]?.id ?? ''
    })
}

function FormatSelection({ view }: {view: EditorView}) {
    return <div className="flex items-center border-r border-[var(--surface-divider)] pr-1">
        {([['strong', 'Bold', Bold], ['emphasis', 'Italic', Italic], ['strike_through', 'Strikethrough', Strikethrough]] as const).map(([name,label,Icon]) => {
            const mark = view.state.schema.marks[name]
            if (!mark) return null
            const {from,to} = view.state.selection
            return <button key={name} type="button" title={label} aria-label={label} className="viewer-icon" aria-pressed={view.state.doc.rangeHasMark(from,to,mark)} onClick={() => {
                toggleMark(mark)(view.state,view.dispatch)
                view.focus()
            }}><Icon size={14}/></button>
        })}
    </div>
}

export default function MilkdownDocument({editing, filePath, linkSearchRoot, initialSourceLine, onInternalLinkClick, onLinkNotice}: Props) {
    const rootRef = useRef<HTMLDivElement>(null)
    const mount = useRef<HTMLDivElement>(null)
    const latest = useRef(editing)
    latest.current = editing
    const [view, setView] = useState<EditorView | null>(null)
    useLayoutEffect(() => {
        if (view) return registerEditorHistory(view.dom, action => (action === 'undo' ? undoDepth(view.state) : redoDepth(view.state)) > 0)
    }, [view])
    const [failed, setFailed] = useState(false)
    const [inlineViews,setInlineViews] = useState<ReactNode[]>([])
    const published = useRef(editing.draft)
    const [revision, setRevision] = useState(0)
    useLayoutEffect(() => {
        // Edits, selection changes and saves keep one view and one undo stack.
        // Recreate only when a reload or discard replaces our actual source.
        if (published.current !== editing.draft) {
            published.current = editing.draft
            setRevision(n => n + 1)
        }
    }, [editing.draft])
    useLayoutEffect(() => {
        const host = mount.current
        if (!host) return
        const target = host.ownerDocument.createElement('div')
        host.appendChild(target)
        const source = published.current
        let disposed = false
        let pending = 0
        const links = milkdownLinks(host,filePath,setInlineViews)
        const editor = Editor.make().config(ctx => {
            ctx.set(rootCtx,target)
            ctx.set(defaultValueCtx,source.replace(/^\uFEFF/,''))
            ctx.update(editorViewOptionsCtx, options => ({ ...options,
                attributes: { 'aria-label': 'Markdown document', 'aria-multiline':'true', role:'textbox', spellcheck:'true' },
                ...links.props
            }))
        }).use(commonmark).use(gfm).use(history).use(indent).use(clipboard)
        const ready = editor.create().then(() => {
            if (disposed) return
            const instance = editor.ctx.get(editorViewCtx)
            const ranges = markdownRanges(source)
            const write = createDocumentSource(source,instance.state.doc,editor.ctx.get(serializerCtx),ranges)
            instance.setProps({ dispatchTransaction(transaction) {
                if (disposed) return
                const before = instance.state.doc
                const next = instance.state.apply(transaction)
                instance.updateState(next)
                if (before.eq(next.doc)) return
                const value = write(next.doc)
                published.current = value
                latest.current.onChange(value)
                window.clearTimeout(pending)
                pending = window.setTimeout(() => indexDocument(instance,value),200)
            }})
            indexDocument(instance,source,ranges)
            setView(instance)
            const active = host.ownerDocument.activeElement
            if (active === host.ownerDocument.body || active?.closest('.viewer-frame') && !active.matches('input,textarea,[contenteditable=true]')) {
                instance.dom.focus({preventScroll:true})
            }
        }).catch(error => {
            if (disposed) return
            console.warn('Markdown editor could not initialize',error)
            setFailed(true)
        })
        return () => {
            disposed = true
            window.clearTimeout(pending)
            links.dispose()
            target.remove()
            void ready.then(() => editor.destroy()).catch(() => {})
        }
    }, [filePath,revision])

    const navigate = useCallback((href:string) => {
        const id = href.replace(/^#/,'')
        const heading = Array.from(rootRef.current?.querySelectorAll<HTMLElement>('h1,h2,h3,h4,h5,h6') ?? []).find(node=>node.id===id)
        heading?.scrollIntoView({block:'start'})
        return !!heading
    },[])
    useLayoutEffect(() => {
        if (!view) return
        const listener = (event: Event) => {
            const detail = (event as CustomEvent).detail
            if (detail?.filePath === filePath && detail.headingId) navigate(detail.headingId)
        }
        window.addEventListener(MARKDOWN_PREVIEW_NAVIGATE_EVENT,listener)
        if (initialSourceLine && initialSourceLine > 1) {
            const source = published.current
            const offset = source.split('\n',initialSourceLine-1).reduce((n,line)=>n+line.length+1,0)
            const block = Array.from(view.dom.querySelectorAll<HTMLElement>('[data-markdown-start]')).find(el=> Number(el.dataset.markdownEnd)>=offset)
            block?.scrollIntoView({block:'center'})
        }
        return () => window.removeEventListener(MARKDOWN_PREVIEW_NAVIGATE_EVENT,listener)
    },[view, filePath,initialSourceLine,navigate])
    if (failed) return <p role="alert" className="text-xs text-sparkle-text-secondary">Document editing unavailable. Use Code to edit.</p>
    return <div ref={rootRef} className="viewer-document markdown-body" data-zyra-diagnostic-surface="markdown-preview">
        <div ref={mount}/>
        {inlineViews}
        {view && <>
            <PreviewMarkdownSelection rootRef={rootRef} formatting={<FormatSelection view={view}/>}/>
            <MarkdownInteractionLayer rootRef={rootRef} filePath={filePath} searchRootPath={linkSearchRoot} contentKey={filePath}
                onInternalLinkClick={onInternalLinkClick} onLinkNotice={onLinkNotice} onAnchorLinkClick={navigate}/>
        </>}
    </div>
}
