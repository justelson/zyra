import { CodeXml, FileText, Save } from 'lucide-react'
import type { DevScopeFileTreeNode } from '@shared/contracts/devscope-project-contracts'
import { preloadMonacoPreviewEditor } from './editorStartup'
import type { PreviewFile } from './types'

export function PreviewFileStatus({ file, dirty }: {
    file: PreviewFile & Pick<DevScopeFileTreeNode, 'gitStatus'>
    dirty: boolean
}) {
    // Preview files don't always carry tree metadata. Never infer Git state from a draft or path.
    const status = dirty || file.gitStatus === 'modified' ? 'M' : file.gitStatus === 'untracked' ? 'U'
        : file.gitStatus === 'renamed' ? 'R' : file.gitStatus === 'deleted' ? 'D' : file.gitStatus === 'added' ? 'A' : null
    if (!status) return null
    const label = dirty ? 'Unsaved changes' : { M: 'Git: Modified', U: 'Git: Untracked', R: 'Git: Renamed', D: 'Git: Deleted', A: 'Git: Added' }[status]
    return <span className="grid size-4 shrink-0 place-items-center rounded-[4px] border font-mono text-[10px] font-bold leading-none" role="img"
        data-file-preview-status={status} aria-label={label} title={label}>{status}</span>
}

export function PreviewMarkdownModeAction({ mode, loading, onModeChange }: {
    mode: 'preview' | 'edit'
    loading?: boolean
    onModeChange: (mode: 'preview' | 'edit') => void
}) {
    const toCode = mode === 'preview'
    const Icon = toCode ? CodeXml : FileText
    const label = toCode ? 'Code' : 'Document'
    const preload = toCode && !loading ? preloadMonacoPreviewEditor : undefined
    return <button type="button" data-file-preview-markdown-action={label} disabled={loading}
        aria-label={label} aria-keyshortcuts="Control+E Meta+E" title={`Switch to ${label} (Ctrl+E)`}
        onPointerEnter={preload} onFocus={preload} onClick={() => onModeChange(toCode ? 'edit' : 'preview')}
        className="viewer-icon disabled:opacity-50">
        <Icon size={15} aria-hidden="true"/>
    </button>
}

export function PreviewSaveAction({ isSaving, onSave }: { isSaving: boolean; onSave: () => void }) {
    return <button type="button" className="viewer-icon disabled:opacity-50" disabled={isSaving} onClick={onSave}
        title={isSaving ? 'Saving…' : 'Save changes (Ctrl+S)'} aria-label="Save changes" aria-busy={isSaving}>
        <Save size={14}/>
    </button>
}
