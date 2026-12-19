import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { Node as DocNode } from '@milkdown/kit/prose/model'
import { Decoration, DecorationSet, type EditorProps } from '@milkdown/kit/prose/view'
import { markdownUrlTransform, splitAutoPathText } from '../MarkdownRenderer'
import { MarkdownExternalLinkContent } from '../markdown/InlineTargets'
import { MarkdownImage, MarkdownPlayableMedia, markdownInlineMediaKind } from '../markdown/components'
import { resolveMarkdownLinkTarget } from '../markdown/linkNavigation'
import { looksLikeMarkdownFileReference, resolveMarkdownPackageReference } from '../markdown/fileReferences'
import { resolveImageSrc } from '../markdown/paths'
import { materialFileIconUrl, resolveMaterialFileIconAsset } from './materialFileIconTheme'

// Only presentation belongs here. The link mark, its editable label and the
// original path stay in ProseMirror, so icons and players never enter Markdown.
export function milkdownLinks(host: HTMLElement, filePath: string, publish: (children: ReactNode[]) => void) {
    const doc = host.ownerDocument
    const portals = new Map<Node,ReactNode>()
    let serial = 0, disposed = false, queued = false
    function refresh() {
        if (queued || disposed) return
        queued = true
        queueMicrotask(() => {
            queued = false
            if (!disposed) publish([...portals.values()])
        })
    }
    function mount(child: ReactNode) {
        const span = doc.createElement('span')
        span.contentEditable = 'false'
        span.dataset.markdownChrome = ''
        portals.set(span,createPortal(child,span,`md-${++serial}`))
        refresh()
        return span
    }
    function remove(node: Node) {
        if (portals.delete(node)) refresh()
    }
    function fileAttrs(href: string) {
        const target = resolveMarkdownLinkTarget(href,filePath)
        if (!target && !looksLikeMarkdownFileReference(href)) return null
        const icon = resolveMaterialFileIconAsset({path:target?.path || href, kind:'file', light:doc.body.classList.contains('light')})
        const attrs: Record<string,string> = {
            class:'markdown-inline-file-tag milkdown-file',
            style:`--milkdown-file-icon:url("${materialFileIconUrl(icon.fileName)}")`
        }
        if (target?.focusLine) attrs['data-file-line'] = `L${target.focusLine}`
        return attrs
    }
    function preview(href:string,label:string,kind:'image'|'audio'|'video') {
        return kind === 'image'
            ? <MarkdownImage src={resolveImageSrc(href,filePath)} rawSrc={href} alt={label}/>
            : <MarkdownPlayableMedia href={href} label={label} filePath={filePath} kind={kind}/>
    }
    function widget(at:number, key:string, render:()=>ReactNode) {
        return Decoration.widget(at,()=>mount(render()),{key,marks:[],side:-1,ignoreSelection:true,stopEvent:()=>true,destroy:remove})
    }
    function decorate(document: DocNode) {
        const items: Decoration[] = []
        document.descendants((node,pos,parent,index) => {
            if (node.type.spec.code) return false
            if (!node.isText || !node.text) return
            const text = node.text
            const link = node.marks.find(mark => mark.type.name==='link')
            if (link) {
                const href = markdownUrlTransform(String(link.attrs.href || ''))
                const kind = markdownInlineMediaKind(href)
                if (kind && !parent?.maybeChild(index+1)?.marks.some(mark=>mark.eq(link))) {
                    items.push(widget(pos+node.nodeSize,`media:${href}:${text}`,()=>preview(href,text,kind)))
                }
                return
            }
            const inline = node.marks.some(mark=>mark.type.name==='inlineCode')
            const pkg = inline && resolveMarkdownPackageReference(text)
            if (pkg) {
                items.push(Decoration.inline(pos,pos+text.length,{nodeName:'a',href:pkg.href,draggable:'false',
                    class:'markdown-inline-package-tag','data-markdown-package-link':pkg.packageName,
                    title:`Open ${pkg.packageName} on npm`,target:'_blank',rel:'noopener noreferrer'}))
                return
            }
            function path(value:string,offset:number) {
                const attrs = fileAttrs(value)
                if (!attrs) return
                items.push(Decoration.inline(pos+offset,pos+offset+value.length,{...attrs,nodeName:'code',draggable:'false',
                    'data-devscope-file-reference':value,'data-markdown-copy':inline ? `\`${value}\`` : value}))
            }
            if (inline) {
                if (looksLikeMarkdownFileReference(text)) path(text,0)
                return
            }
            if (!/[.%/\\]/.test(text)) return
            let offset=0
            for (const part of splitAutoPathText(text)) {
                if (part.type==='text') offset+=part.value.length
                else if (part.children[0]?.type==='text') {
                    const value=part.children[0].value
                    path(value,offset)
                    offset+=value.length
                }
            }
        })
        return DecorationSet.create(document,items)
    }
    let last: DocNode | null = null
    let cached = DecorationSet.empty
    const props: EditorProps = {
        decorations(state) {
            if (last !== state.doc) {
                cached = decorate(state.doc)
                last = state.doc
            }
            return cached
        },
        markViews:{link(mark) {
            const href = markdownUrlTransform(String(mark.attrs.href || ''))
            const dom = doc.createElement(href ? 'a' : 'span')
            const contentDOM = doc.createElement('span')
            let leading: HTMLElement | undefined
            if (href) {
                dom.setAttribute('href',href)
                dom.draggable=false
                const attrs = !href.startsWith('#') && fileAttrs(href)
                if (attrs) {
                    for (const [name,value] of Object.entries(attrs)) dom.setAttribute(name,value)
                    dom.dataset.markdownFileLink=''
                    contentDOM.className='markdown-inline-file-label'
                } else if (/^https?:\/\//i.test(href)) {
                    dom.title=href
                    dom.setAttribute('target','_blank')
                    dom.setAttribute('rel','noopener noreferrer')
                    leading=mount(<MarkdownExternalLinkContent href={href}>{null}</MarkdownExternalLinkContent>)
                    dom.append(leading)
                }
            }
            dom.append(contentDOM)
            return {dom,contentDOM,ignoreMutation:mutation=>mutation.type!=='selection' && !contentDOM.contains(mutation.target),
                destroy(){if (leading) remove(leading)}}
        }},
        nodeViews:{image(node) {
            const src=markdownUrlTransform(String(node.attrs.src || ''))
            const dom=mount(src ? preview(src,String(node.attrs.alt || ''),'image') : String(node.attrs.alt || ''))
            return {dom,ignoreMutation:()=>true,stopEvent:()=>true,destroy(){remove(dom)}}
        }}
    }
    return {props,dispose(){disposed=true;portals.clear()}}
}
