import { ipcRenderer } from 'electron'
import type { ZyraMemoryApi } from '../../shared/contracts/memory-contracts'

export function createMemoryAdapter(): { memory: ZyraMemoryApi } {
    return {
        memory: {
            listSavedNotes: () => ipcRenderer.invoke('zyra:memory:listSavedNotes'),
            changeSavedNote: (change) => ipcRenderer.invoke('zyra:memory:changeSavedNote', change),
            getPolicy: () => ipcRenderer.invoke('zyra:memory:getPolicy'),
            setPolicy: (patch) => ipcRenderer.invoke('zyra:memory:setPolicy', patch),
            clearSavedMemory: (confirmation) => ipcRenderer.invoke('zyra:memory:clearSavedMemory', confirmation),
            getJobStatus: () => ipcRenderer.invoke('zyra:memory:getJobStatus'),
            getOverview: () => ipcRenderer.invoke('zyra:memory:getOverview'),
            getModelPreference: () => ipcRenderer.invoke('zyra:memory:getModelPreference'),
            setModelPreference: (preference: string) => ipcRenderer.invoke('zyra:memory:setModelPreference', preference)
        }
    }
}
