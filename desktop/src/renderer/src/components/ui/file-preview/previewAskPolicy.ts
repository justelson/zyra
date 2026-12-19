import type { AssistantSession } from '@shared/assistant/contracts'
import type { ComposerContextFile } from '../../../pages/assistant/assistant-composer-types'
import { owningRoot } from '../../../pages/assistant/assistant-files-priorities'
import { codeRevision } from '../../../pages/assistant/assistant-code-context'
import type { PreviewFile } from './types'

export function previewAskRoot(session: AssistantSession | null, sessionId: string | null | undefined, file: PreviewFile) {
    if (!sessionId || session?.id !== sessionId || session.archived || file.readError || file.type === 'directory') return
    if (!/^(?:[a-z]:[\\/]|[\\/])/i.test(file.path) || /(?:^|[\\/])\.{1,2}(?:[\\/]|$)|\0/.test(file.path)) return
    const path = session.workingRoot || session.projectPath
    const roots = session.chatScope?.roots ?? (path ? [{ id: 'working', kind: 'project-home' as const, path, label: path, access: 'read-write' as const }] : [])
    return owningRoot(roots.filter(root => Boolean(root.path)), file.path)
}

export type MarkdownSelectionAnchor = { start: number; end: number; renderedStart: number; occurrence: number }

function markdownLocation(content: string, text: string, anchor?: MarkdownSelectionAnchor) {
    const { start = 0, end = content.length, occurrence = 0 } = anchor || {}
    if (start < 0 || end > content.length || end <= start) return
    const source = content.slice(start, end)
    // An occurrence is relative to the selected block, not the whole document.
    // Across markup boundaries use the real block range and rendered offset.
    let match = source.indexOf(text)
    for (let n = 0; n < occurrence && match >= 0; n++) match = source.indexOf(text, match + text.length)
    if (!anchor && (match < 0 || source.indexOf(text, match + text.length) >= 0)) return
    const from = match < 0 ? start : start + match
    const to = match < 0 ? start + source.trimEnd().length : from + text.length
    const startLine = content.slice(0, from).split('\n').length
    const endLine = startLine + content.slice(from, to).split('\n').length - 1
    return { startLine, endLine, startColumn: from - content.lastIndexOf('\n', from - 1), endColumn: to - content.lastIndexOf('\n', to - 1), renderedStart: anchor?.renderedStart }
}

export function markdownSelectionContext(file: PreviewFile, content: string, text: string, anchor?: MarkdownSelectionAnchor): ComposerContextFile {
    if (file.type !== 'md' || !text.trim() || text.length > 64_000) throw new Error('Select up to 64,000 characters of Markdown.')
    const sourceRevision = codeRevision(content)
    const range = markdownLocation(content, text, anchor)
    const location = range ? `Lines: ${range.startLine}–${range.endLine}\nColumns: ${range.startColumn}–${range.endColumn}\n${anchor ? `Rendered offset: ${anchor.renderedStart}\n` : ''}` : ''
    return {
        id: `selection-${crypto.randomUUID()}`, path: file.path, name: `${file.name} · Selection`,
        kind: 'doc', mimeType: 'text/plain', source: 'manual', animateIn: true,
        selection: range && { ...range, filePath: file.path, side: 'file', text, sourceRevision, renderedMarkdown: true },
        content: `Selected rendered Markdown\nFile: ${file.path}\n${location}Source revision: ${sourceRevision}\n\n${text}`,
        previewText: text.slice(0, 180)
    }
}
