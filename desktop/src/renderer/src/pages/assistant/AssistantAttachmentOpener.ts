import { createContext } from 'react'
import type { ComposerContextFile } from './assistant-composer-types'

import type { InspectorAttachment } from './assistant-attachment-navigation'

export type AssistantAttachmentOpener = (file: ComposerContextFile, update?: InspectorAttachment['update'], read?: InspectorAttachment['read']) => void
export const AssistantAttachmentOpener = createContext<AssistantAttachmentOpener | null>(null)

export const AssistantPreviewSource = createContext<{
    messages: import('@shared/assistant/contracts').AssistantMessage[]
    activities: import('@shared/assistant/contracts').AssistantActivity[]
    projectPath: string | null
    showToast: import('../../components/ui/file-preview/modalTypes').FilePreviewModalProps['onShowToast']
} | null>(null)
