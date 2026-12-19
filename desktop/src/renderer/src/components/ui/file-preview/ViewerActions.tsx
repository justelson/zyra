import { ExternalLink, Maximize2, Minimize2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { AskZyraButton } from '../AskZyraButton'
import { usePreviewAskZyra } from './PreviewAskZyra'
import type { PreviewFile } from './types'

export function ViewerActions({ file, dirty, expanded, onToggleExpanded, onOpenInBrowser }: {
    file: PreviewFile
    dirty: boolean
    expanded: boolean
    onToggleExpanded?: () => void
    onOpenInBrowser?: () => void
}) {
    const { canAsk, askFile } = usePreviewAskZyra()
    const [error, setError] = useState('')
    // The provider denies attachments while dirty. Keep the same toolbar slots without granting access.
    const [askVisibleWhenClean, setAskVisibleWhenClean] = useState(canAsk)
    useEffect(() => {
        if (!dirty) setAskVisibleWhenClean(canAsk)
    }, [canAsk, dirty])
    const external = file.type !== 'directory' && /^(?:[a-z]:[\\/]|\/|\\\\)/i.test(file.path) && typeof window !== 'undefined' && !!window.devscope?.openWith
    const externalLabel = onOpenInBrowser ? 'Open in browser' : 'Open with another app'
    const focusLabel = expanded ? 'Exit focus mode' : 'Enter focus mode'
    async function openWith() {
        try {
            const result = await window.devscope.openWith(file.path)
            if (!result.success) setError(result.error || 'Could not open this file.')
        } catch { setError('Could not open this file.') }
    }
    return <>
        {(canAsk || (dirty && askVisibleWhenClean)) && <AskZyraButton disabled={dirty || !canAsk} onClick={askFile}
            title={dirty ? 'Save changes before attaching this file' : 'Attach to this chat and focus the draft'}/>}
        {(onToggleExpanded || external || onOpenInBrowser) && <div className="ml-1 flex shrink-0 items-center gap-0.5 border-l border-[var(--surface-divider)] pl-1">
            {(external || onOpenInBrowser) && <button type="button" className="viewer-icon viewer-action-secondary disabled:opacity-50"
                disabled={dirty && !onOpenInBrowser} onClick={onOpenInBrowser ?? openWith} title={externalLabel} aria-label={externalLabel}><ExternalLink size={14}/></button>}
            {onToggleExpanded && <button type="button" className="viewer-icon" onClick={onToggleExpanded} title={focusLabel} aria-label={focusLabel} aria-pressed={expanded}>
                {expanded ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}
            </button>}
        </div>}
        {error && <button type="button" className="absolute right-2 top-10 z-50 max-w-full rounded-md bg-[var(--surface-floating)] px-3 py-2 text-xs text-sparkle-text shadow-lg" onClick={() => setError('')}><span role="alert">{error}</span> ×</button>}
    </>
}
