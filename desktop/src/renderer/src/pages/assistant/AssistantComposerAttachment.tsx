import { memo, useState } from 'react'
import { FileCode2, FileText, Film, ImageIcon, PencilLine, Play, Quote, X } from 'lucide-react'
import { getFileUrl } from '@/components/ui/file-preview/utils'
import { cn } from '@/lib/utils'
import { parseAssistantBrowserAnnotation } from './assistant-browser-annotation-composer'
import { getContextFileMeta, isAudioAttachment, isPastedTextAttachment, toKbLabel } from './assistant-composer-utils'
import { mediaTime, useAttachmentPath, useAudioWaveform } from './assistant-attachment-media'
import type { ComposerContextFile } from './assistant-composer-types'

function AudioCard({ file, name }: { file: ComposerContextFile; name: string }) {
    const path = useAttachmentPath(file.path)
    const wave = useAudioWaveform(path, file.sizeBytes)
    const [metadata, setMetadata] = useState<{ path: string; duration: number }>()
    const duration = wave?.duration ?? (metadata?.path === path ? metadata?.duration : undefined)
    return <span className="flex h-full flex-col gap-1.5 p-2.5">
        <span className="grid min-h-0 flex-1 items-center">
            {wave ? <svg data-audio-waveform aria-hidden="true" className="h-full w-full text-[var(--accent-primary)]" viewBox="0 0 96 32" preserveAspectRatio="none">
                <path fill="currentColor" d={wave.contour} />
            </svg> : path && <audio hidden preload="metadata" src={getFileUrl(path)} onLoadedMetadata={event => setMetadata({ path, duration: event.currentTarget.duration })} />}
        </span>
        <span className="flex items-baseline gap-2 text-xs">
            <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
            {duration !== undefined && <span className="shrink-0 text-[11px] tabular-nums text-sparkle-text-secondary">{mediaTime(duration)}</span>}
        </span>
    </span>
}

function Thumbnail({ file, video }: { file: ComposerContextFile; video: boolean }) {
    const path = useAttachmentPath(file.previewDataUrl && !video ? '' : file.path)
    const [failed, setFailed] = useState(false)
    const [duration, setDuration] = useState('')
    const url = path && getFileUrl(path)
    const Icon = video ? Film : ImageIcon
    if (failed || (!url && !file.previewDataUrl)) return <span className="flex h-full flex-col items-start justify-between p-3"><Icon size={20} /><span className="w-full truncate text-xs">{file.name}</span></span>
    return video ? <>
        <video className="size-full object-cover" src={url} muted playsInline preload="metadata" aria-hidden="true" onError={() => setFailed(true)}
            onLoadedMetadata={({ currentTarget: node }) => {
                setDuration(mediaTime(node.duration))
                if (Number.isFinite(node.duration)) node.currentTime = Math.min(1, node.duration / 5)
            }} />
        <span className="absolute inset-0 grid place-items-center"><span className="rounded-full bg-black/55 p-2 text-white"><Play size={14} fill="currentColor" /></span></span>
        {duration && <span className="absolute bottom-1.5 right-1.5 rounded bg-black/70 px-1 text-[10px] tabular-nums text-white">{duration}</span>}
    </> : <img src={file.previewDataUrl || url} alt="" className="size-full object-cover" onError={() => setFailed(true)} />
}

export const AssistantComposerAttachment = memo(function AssistantComposerAttachment({ file, pending, removing, onOpen, onRemove }: {
    file: ComposerContextFile; pending?: boolean; removing?: boolean; onOpen?: () => void; onRemove?: () => void
}) {
    const { name, category, ext } = getContextFileMeta(file)
    const annotation = parseAssistantBrowserAnnotation(file.content)
    const citation = file.citation
    const audio = isAudioAttachment(file)
    const media = !annotation && (category === 'image' || category === 'video')
    const text = file.selection?.text || (isPastedTextAttachment(file) ? file.content : file.source === 'paste' ? file.previewText : '')
    const size = file.sizeBytes && file.sizeBytes >= 1048576 ? `${(file.sizeBytes / 1048576).toFixed(1)} MB` : toKbLabel(file.sizeBytes)
    const label = citation ? 'Citation' : annotation ? 'Annotation' : name
    const Doc = category === 'code' ? FileCode2 : FileText
    return <article data-composer-attachment-item={onRemove ? 'true' : undefined} data-message-attachment={!onRemove ? 'true' : undefined}
        data-attachment-pending={pending || undefined} aria-busy={pending}
        style={pending && !removing ? { opacity: 0.55 } : undefined} className={cn(
        'group relative h-24 shrink-0 overflow-hidden rounded-xl border border-[var(--surface-divider)] bg-[var(--color-card)] text-sparkle-text transition-[opacity,transform] duration-200 motion-reduce:transition-none',
        media ? 'w-24' : audio ? 'w-40' : citation || annotation ? 'w-32' : 'w-[116px]', removing && 'pointer-events-none scale-95 opacity-0'
    )}>
        <button type="button" title={citation?.text || annotation?.comment || name} aria-label={`Open preview for ${label}`} disabled={removing || !onOpen} onClick={onOpen}
            className="relative block size-full overflow-hidden rounded-[inherit] text-left transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-offset-[-2px]">
            {citation ? <span className="flex h-full flex-col gap-2 p-2.5">
                <span className="flex items-center gap-1.5 text-[11px] text-sparkle-text-secondary"><Quote size={14} className="text-[var(--accent-primary)]" />Citation</span>
                <span className="line-clamp-3 break-words text-xs leading-[17px]">{citation.text}</span>
            </span> : annotation ? <span className="flex h-full flex-col">
                {file.previewDataUrl && <img src={file.previewDataUrl} alt="" className="h-[54px] w-full object-cover" />}
                <span className="flex min-h-0 flex-1 items-center gap-1.5 px-2"><PencilLine size={13} className="shrink-0 text-[var(--accent-primary)]" /><span className="line-clamp-2 break-words text-[11px] leading-[14px]">{annotation.comment || annotation.title || 'Annotation'}</span></span>
            </span> : audio ? <AudioCard file={file} name={name} /> : media ? <Thumbnail key={file.path} file={file} video={category === 'video'} /> :
            <span className="flex h-full flex-col justify-between gap-1 p-2.5">
                <span className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wide text-sparkle-text-secondary"><Doc size={20} className={ext === 'pdf' ? 'text-red-400' : 'text-[var(--accent-primary)]'} />{text ? 'Text' : ext.slice(0, 6) || 'File'}</span>
                <span className="line-clamp-2 break-words text-xs font-medium leading-4">{text || name}</span>
                <span className="truncate text-[10px] text-sparkle-text-muted">{file.selection ? `L${file.selection.startLine}–${file.selection.endLine}` : size || name}</span>
            </span>}
        </button>
        {onRemove && <button data-hover-actions="chat.composer" type="button" title={`Remove ${label}`} aria-label={`Remove ${label}`} disabled={removing} onClick={onRemove}
            className="absolute right-1 top-1 grid size-5 place-items-center rounded-full bg-black/65 text-white opacity-0 transition-opacity hover:bg-black/90 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100"><X size={13} /></button>}
    </article>
})
