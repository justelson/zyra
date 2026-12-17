import { useCallback, useId } from 'react'
import type { editor } from 'monaco-editor'
import type { VisualizationKind } from '@shared/visualization-resources'
import MonacoPreviewEditor from '../file-preview/MonacoPreviewEditor'

const formats = { html: ['html','html'], mermaid: ['plaintext','mmd'], scene3d: ['json','json'] } as const

export default function VisualizationEditor({ kind, value, readOnly, wrap, find, onChange, onSave }: {
    kind: VisualizationKind
    value: string
    readOnly: boolean
    wrap: boolean
    find: number
    onChange: (source: string) => void
    onSave: () => void
}) {
    const id = useId()
    const [language, ext] = formats[kind]
    const mount = useCallback((instance: editor.IStandaloneCodeEditor | null) => {
        if (!instance) return
        instance.updateOptions({ folding: true, showFoldingControls: 'mouseover', guides: { indentation: true, bracketPairs: 'active' }, bracketPairColorization: {enabled: true}, ariaLabel: 'Visualization source', renderLineHighlight: 'all' })
    }, [])
    return <div className="visualization-code relative min-h-0 min-w-0 flex-1" onKeyDownCapture={event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault()
            event.stopPropagation()
            if (!readOnly) onSave()
        }
    }}>
        <div className="absolute inset-0">
            <MonacoPreviewEditor modelPath={`inmemory://visualization/${encodeURIComponent(id)}/source.${ext}`} language={language} value={value} isLargeFile={false} readOnly={readOnly} onChange={readOnly ? undefined : onChange} onEditorMount={mount} findRequestToken={find} wordWrap={wrap ? 'on' : 'off'} minimapEnabled={false} fontSize={13}/>
        </div>
    </div>
}
