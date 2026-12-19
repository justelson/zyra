import type { Node as ProseNode } from '@milkdown/kit/prose/model'
import { Fragment } from '@milkdown/kit/prose/model'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'

const parser = unified().use(remarkParse).use(remarkGfm)

export function markdownRanges(source: string) {
    const bom = source.startsWith('\uFEFF') ? 1 : 0
    return parser.parse(source.slice(bom)).children.flatMap(child => {
        const start = child.position?.start.offset, end = child.position?.end.offset
        return start == null || end == null || child.type === 'definition' ? [] : [{start:start+bom, end:end+bom}]
    })
}

// ProseMirror shares unchanged blocks between transactions. Keep their original
// spelling, whitespace, and delimiters instead of reprinting the whole file.
export function createDocumentSource(source: string, initial: ProseNode, serialize: (doc: ProseNode) => string, ranges = markdownRanges(source)) {
    const eol = source.match(/\r\n?|\n/)?.[0] ?? '\n'
    const original = new Map<ProseNode, number>()
    const printed = new WeakMap<ProseNode, string>()
    initial.forEach((node, _, i) => original.set(node, i))
    const matched = ranges.length === initial.childCount
    const prefix = source.slice(0, ranges[0]?.start ?? (source.startsWith('\uFEFF') ? 1 : 0))
    const suffix = ranges.length ? source.slice(ranges[ranges.length-1].end) : ''
    function print(node: ProseNode) {
        const cached = printed.get(node)
        if (cached !== undefined) return cached
        const text = serialize(initial.copy(Fragment.from(node))).replace(/\r?\n$/, '').replace(/\r?\n/g,eol)
        printed.set(node,text)
        return text
    }
    return (next: ProseNode) => {
        if (initial.eq(next)) return source
        if (!matched) return prefix + serialize(next).replace(/\r?\n$/, '').replace(/\r?\n/g,eol) + suffix
        const parts = [prefix]
        let previous = -1
        next.forEach((node, _, i) => {
            const index = original.get(node) ?? (i < initial.childCount && initial.child(i).eq(node) ? i : -1)
            const slot = index >= 0 ? index : next.childCount === initial.childCount ? i : -1
            if (i > 0) parts.push(previous >= 0 && slot === previous+1 ? source.slice(ranges[previous].end,ranges[slot].start) : eol+eol)
            parts.push(index >= 0 ? source.slice(ranges[index].start, ranges[index].end) : print(node))
            previous = slot
        })
        return parts.join('') + suffix
    }
}
