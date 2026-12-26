import { createPreloadedModule } from '@/lib/preloaded-module'

// Share the same lazy chunk between launch and the timeline boundary.
export const { preload: preloadAssistantTimeline, useModule: useAssistantTimelineModule } =
    createPreloadedModule(() => import('./AssistantTimeline'))
