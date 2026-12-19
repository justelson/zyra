export type PreviewMediaType = 'image' | 'video' | 'audio'
export type PreviewOfficeType = 'docx' | 'xlsx' | 'pptx'
export type PreviewFileType = 'directory' | 'md' | 'html' | 'pdf' | PreviewOfficeType | PreviewMediaType | 'text' | 'code' | 'json' | 'csv'

export interface PreviewHtmlLocation { search: string; hash: string }

/** Transient source location. Never include the selection in persisted tab or workspace state. */
export interface PreviewFocusSelection {
    startLine: number
    endLine: number
    startColumn?: number
    endColumn?: number
    text: string
    sourceRevision: string
    stale?: boolean
    renderedMarkdown?: boolean
    renderedStart?: number
}

export interface PreviewFile {
    gitStatus?: import('@shared/contracts/devscope-git-contracts').DevScopeGitFileStatus
    name: string
    displayName?: string
    path: string
    type: PreviewFileType
    language?: string
    startInEditMode?: boolean
    focusSelection?: PreviewFocusSelection
    focusLine?: number | null
    focusLineRequestId?: number | null
    openNavigator?: boolean
    navigatorRevealRequestId?: string | null
    htmlLocation?: PreviewHtmlLocation
    readError?: string
}

export interface PreviewTab {
    id: string
    file: PreviewFile
}

export interface PreviewMediaSource {
    name: string
    path: string
    extension: string
    thumbnailPath?: string | null
}

export interface PreviewMediaItem extends PreviewMediaSource {
    type: PreviewMediaType
}

export interface PreviewOpenOptions {
    gitStatus?: PreviewFile['gitStatus']
    displayName?: string
    startInEditMode?: boolean
    mediaItems?: PreviewMediaSource[]
    focusSelection?: PreviewFocusSelection
    focusLine?: number
    targetKind?: 'file' | 'directory'
    openNavigator?: boolean
    revealNavigatorTarget?: boolean
    htmlLocation?: PreviewHtmlLocation
}

export interface PreviewMeta {
    truncated?: boolean
    size?: number | null
    previewBytes?: number | null
    modifiedAt?: number | null
}
