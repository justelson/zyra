import type { ComposerContextFile } from './assistant-composer-types'
import type { CodeSelectionSnapshot } from './assistant-code-context'
import type { PreviewOpenOptions } from '../../components/ui/file-preview/types'

/** Renderer-only. Never spread this into a workspace tab, capsule, or telemetry. */
export type InspectorAttachment = {
    id: string
    sessionId: string | null
    threadId: string | null
    file: ComposerContextFile
    preview?: { ext: string; options: PreviewOpenOptions; inNewTab: boolean }
    read?: { activity: import('@shared/assistant/contracts').AssistantActivity; projectRootPath?: string | null }
    update?: (file: ComposerContextFile) => void
}

export function attachmentBelongsToChat(request: InspectorAttachment, sessionId: string | null, threadId: string | null) {
    return request.sessionId === sessionId && request.threadId === threadId
}

// Restore the location already carried by a sent selection. Never use a path
// parsed from the snapshot body as a file target: only the attachment owns it.
export function attachmentSelection(file: ComposerContextFile): CodeSelectionSnapshot | undefined {
    if (file.selection) return file.selection.filePath === file.path ? file.selection : undefined
    const content = file.content
    if (!content?.startsWith('Selected ')) return
    const separator = content.indexOf('\n\n')
    if (separator === -1) return
    const header = content.slice(0, separator).split('\n')
    const renderedMarkdown = header[0] === 'Selected rendered Markdown'
    if ((!renderedMarkdown && header[0] !== 'Selected code snapshot') || header[1] !== `File: ${file.path}`) return
    const lines = /^Lines: (\d+)–(\d+)$/.exec(header[2])
    const columns = header.map(line => /^Columns: (\d+)–(\d+)$/.exec(line)).find(Boolean)
    const offset = header.find(line => /^Rendered offset: \d+$/.test(line))
    const sourceRevision = header.find(line => line.startsWith('Source revision: '))?.slice(17)
    const text = content.slice(separator + 2)
    if (!lines || !sourceRevision || !text.trim() || text.length > 64_000) return
    const startLine = Number(lines[1]), endLine = Number(lines[2])
    if (startLine < 1 || endLine < startLine || endLine > 2_147_483_647) return
    return { filePath: file.path, startLine, endLine, sourceRevision, text, renderedMarkdown,
        renderedStart: offset ? Number(offset.slice(17)) : undefined,
        stale: header.includes('Source changed since selection; use this preserved snapshot.'),
        ...(columns ? { startColumn: Number(columns[1]), endColumn: Number(columns[2]) } : {}) }
}

export function attachmentFileTarget(file: ComposerContextFile, resolvedPath: string | null | undefined) {
    if (!resolvedPath || !/^(?:[a-z]:[\\/]|[\\/])/i.test(resolvedPath) || /(?:^|[\\/])\.{1,2}(?:[\\/]|$)|\0/.test(resolvedPath)) return
    const name = resolvedPath.split(/[\\/]/).pop()
    if (!name) return
    const ext = /\.([^.]+)$/.exec(name)?.[1].toLowerCase() || ''
    const selection = attachmentSelection(file)
    const options: PreviewOpenOptions = {
        displayName: !selection && file.name !== name ? file.name : undefined,
        focusLine: selection?.startLine,
        focusSelection: selection
    }
    return { file: { path: resolvedPath, name }, ext, options }
}
