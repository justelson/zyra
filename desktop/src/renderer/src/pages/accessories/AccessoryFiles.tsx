import { useCallback, useEffect, useReducer, useRef, useState, type Dispatch } from 'react'
import { AssistantFilesWorkspace } from '../assistant/AssistantFilesWorkspace'
import { ExplorerLocationsContext } from './GeneralFilesHome'
import { useExplorerDrives } from './GeneralFilesDrives'
import { readInspectorExplorerPreferences, writeInspectorExplorerPreferences, type InspectorExplorerView } from '@/components/ui/file-preview/inspectorExplorerPreferences'
import { GeneralFilesTabs } from './GeneralFilesTabs'
import { checkFolder, chooseFolder, useHomeLocations, useSavedFolders } from './general-files-locations'
import { folderKey, initialFolders, recordVisit, toggleFavorite, updateFolders, type FolderTab } from './general-files-model'

type Props = { workspaceId: string; rootPath: string; onError: (message: string) => void; onPreviewOpenChange: (open: boolean) => void }

export function AccessoryFiles(props: Props) {
    return <GeneralFiles key={props.workspaceId} {...props} />
}

function GeneralFiles({ rootPath, onError, onPreviewOpenChange }: Props) {
    const [{ tabs, active, previous, next }, dispatch] = useReducer(updateFolders, initialFolders)
    const [preferences] = useState(() => readInspectorExplorerPreferences(rootPath, undefined, ':general'))
    const [paneWidth,setPaneWidth] = useState(preferences.navigationPaneWidth)
    const [view, setView] = useState(preferences.view)
    const changeView = (next: InspectorExplorerView) => {
        setView(next)
        writeInspectorExplorerPreferences('zyra:explorer-home', { view: next }, undefined, ':general')
    }
    const current = tabs.find(tab => tab.id === active)?.current
    const hasPreview = tabs.some(tab => tab.preview)
    const { locations, projects } = useHomeLocations(rootPath)
    const storage = useExplorerDrives(active)
    const [favorites, setFavorites] = useSavedFolders('favorites')
    const [recent, setRecent] = useSavedFolders('recent')
    const [busy, setBusy] = useState(false)
    const request = useRef(0)
    useEffect(() => () => { request.current++ }, [])
    useEffect(() => {
        onPreviewOpenChange(hasPreview)
        return () => onPreviewOpenChange(false)
    }, [hasPreview, onPreviewOpenChange])
    useEffect(() => {
        if (current) setRecent(paths => recordVisit(paths, current))
    }, [current, setRecent])

    const favorite = (path: string) => setFavorites(paths => toggleFavorite(paths, path))
    const activate = (id: number | null) => {
        request.current++
        setBusy(false)
        dispatch({ type: 'activate', id })
    }
    const travel = (type: 'back' | 'forward') => {
        request.current++
        setBusy(false)
        dispatch({ type })
    }
    const open = async (path?: string) => {
        const revision = ++request.current
        setBusy(true)
        try {
            const folder = path ? await checkFolder(path) : await chooseFolder()
            if (revision === request.current && folder) dispatch({ type: 'open', path: folder })
        } catch (cause) {
            if (revision === request.current) onError(cause instanceof Error ? cause.message : 'Could not open folder.')
        } finally {
            if (revision === request.current) setBusy(false)
        }
    }
    const choose = () => void open()
    return <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <GeneralFilesTabs tabs={tabs} active={active} busy={busy} onActivate={activate} onChoose={choose}
            onClose={id => dispatch({ type: 'close', id })} onFavorite={() => current && favorite(current)}
            pinned={!!current && favorites.some(path => folderKey(path) === folderKey(current))} />
        <ExplorerLocationsContext.Provider value={{ locations, projects, favorites, recent, storage, busy, paneWidth, setPaneWidth, view, changeView,
            home:active === null, goHome:()=>activate(null), back:previous.length ? () => travel('back') : undefined,
            forward:next.length ? () => travel('forward') : undefined, onOpen:open, onChoose:choose, onFavorite:favorite, onClear:()=>setRecent([]) }}>
            {active === null && <AssistantFilesWorkspace general projectPath={rootPath} active />}
            {tabs.map(tab => <FolderWorkspace key={tab.id} tab={tab} active={active === tab.id} dispatch={dispatch} />)}
        </ExplorerLocationsContext.Provider>
    </div>
}

// Keep each workspace and its preview edit session mounted across Home and tab switches.
function FolderWorkspace({ tab: { id, root }, active, dispatch }: {
    tab: FolderTab; active: boolean; dispatch: Dispatch<Parameters<typeof updateFolders>[1]>
}) {
    const previewChanged = useCallback((open: boolean) => dispatch({ type: 'preview', id, open }), [dispatch, id])
    const folderChanged = useCallback((path: string) => dispatch({ type: 'navigate', id, path }), [dispatch, id])
    return <div className={active ? 'flex min-h-0 min-w-0 flex-1 overflow-hidden' : 'hidden'}>
        <AssistantFilesWorkspace general projectPath={root} active={active} onFolderChange={folderChanged} onPreviewOpenChange={previewChanged} />
    </div>
}
