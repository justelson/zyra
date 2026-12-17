export type PredictionFeedback = 'shown' | 'dismissed' | 'restored' | { preview: number } | number
export type PredictionPreview = { suggestions: string[]; index: number; dismissed: boolean }
export const emptyPredictionUsage = () => ({
    turns: 0, offered: 0, suggestions: 0, shown: 0, accepted: 0, dismissed: 0, alternatives: 0,
    requests: 0, metered: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheSamples: 0, hits: 0,
    estimatedOutput: 0, estimatedInstructions: 0
})
export type PredictionUsage = ReturnType<typeof emptyPredictionUsage>
