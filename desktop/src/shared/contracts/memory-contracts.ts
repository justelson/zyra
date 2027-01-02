export type ZyraMemoryLayer = {
    id: string
    title: string
    filePath: string
    size: number
    updatedAt: number
    summary: string
    content: string
}

export type ZyraMemoryOverview = {
    rootPath: string
    memoryDirectory: string
    sessionsDirectory: string
    cliPath: string
    defaultModel: string
    defaultThinking: string
    memoryLayers: ZyraMemoryLayer[]
    recommendedPrompts: string[]
}

export type ZyraMemoryJobStatus = {
    phase: 'offline' | 'running' | 'waiting' | 'low_quota' | 'error' | 'idle'
    queued: number
    lastSuccessAt: number | null
    lastCheckedAt: number | null
    lastError: string | null
}

export type ZyraMemoryPolicy = {
    allowToolChats: boolean
    minRemainingPercent: number
    consolidationModel: string
}

export type MemoryPolicyResult = { success: true; policy: ZyraMemoryPolicy } | { success: false; error: string }
export const DELETE_SAVED_MEMORY_CONFIRMATION = 'delete-saved-memory' as const

export type SavedMemoryNote = { id: string; revision: string; text: string }
export type MemoryNoteAction = { action: 'remember'; text: string }
    | { action: 'update'; id: string; revision: string; text: string }
    | { action: 'forget'; id: string; revision: string }
export type MemoryNotesResult = { success: true; notes: SavedMemoryNote[] } | { success: false; error: string }

export interface ZyraMemoryApi {
    listSavedNotes: () => Promise<MemoryNotesResult>
    changeSavedNote: (change: MemoryNoteAction) => Promise<MemoryNotesResult>
    getPolicy: () => Promise<MemoryPolicyResult>
    setPolicy: (patch: Partial<ZyraMemoryPolicy>) => Promise<MemoryPolicyResult>
    clearSavedMemory: (confirmation: typeof DELETE_SAVED_MEMORY_CONFIRMATION) => Promise<{ success: true } | { success: false; error: string }>
    getJobStatus: () => Promise<{ success: true; status: ZyraMemoryJobStatus } | { success: false; error: string }>
    getOverview: () => Promise<{ success: true; overview: ZyraMemoryOverview } | { success: false; error: string }>
    getModelPreference: () => Promise<{ success: true; preference: string } | { success: false; error: string }>
    setModelPreference: (preference: string) => Promise<{ success: true; preference: string } | { success: false; error: string }>
}
