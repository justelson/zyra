import { useEffect, useState } from 'react'
import { nativeLocations, projectLocations, recentLimit, restoreFolders, type Location } from './general-files-model'

export function useSavedFolders(group: 'favorites' | 'recent') {
    const key = `zyra.general-files.${group}.v1`
    const [paths, setPaths] = useState<string[]>(() => {
        try {
            const saved = restoreFolders(localStorage.getItem(key))
            return group === 'recent' ? saved.slice(0, recentLimit) : saved
        } catch { return [] }
    })
    useEffect(() => {
        try { localStorage.setItem(key, JSON.stringify(paths)) } catch { /* Keep session-only state if storage is unavailable. */ }
    }, [key, paths])
    return [paths, setPaths] as const
}

export function useHomeLocations(home: string) {
    const [locations, setLocations] = useState(() => nativeLocations(home, []))
    const [projects, setProjects] = useState<Location[]>([])
    useEffect(() => {
        let current = true
        if (home) {
            void window.devscope.getFileTree(home, {
                rootPath: home, maxDepth: 0, showHidden: false,
                includeFileSize: false, includeGitStatus: false, includeDirectoryChildHint: false
            }).then(result => {
                if (current && result.success) setLocations(nativeLocations(home, result.tree))
            }).catch(() => { /* The user folder and native picker remain available. */ })
        }
        void window.devscope.assistant?.listProjects?.().then(result => {
            if (current && result.success) setProjects(projectLocations(result.catalog.projects))
        }).catch(() => { /* Project shortcuts are optional on this host. */ })
        return () => { current = false }
    }, [home])
    return { locations, projects }
}

export async function chooseFolder() {
    const result = await window.devscope.selectFolder()
    // Native cancellation can also arrive as a failure with no error.
    if ('cancelled' in result && result.cancelled) return
    if (!result.success) throw Error(result.error || 'Could not choose a folder.')
    return result.folderPath
}

export async function checkFolder(path: string) {
    const info = await window.devscope.getPathInfo(path)
    if (!info.success || !info.exists || info.type !== 'directory') throw Error(`Folder unavailable: ${path}`)
    return path
}
