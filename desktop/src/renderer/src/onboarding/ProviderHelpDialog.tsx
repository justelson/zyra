import { useState } from 'react'
import { SettingsButton, SettingsDialog } from '@/pages/settings/settings-layout'
import { useSetupDialogFocus } from './useSetupDialogFocus'

export function ProviderHelpDialog({ onClose, onSkip }: { onClose: () => void; onSkip?: () => Promise<void> }) {
    const content = useSetupDialogFocus('help')
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')
    async function skip() {
        if (saving || !onSkip) return
        setError('')
        setSaving(true)
        try {
            await onSkip()
            onClose()
        } catch (failure) {
            setError(failure instanceof Error ? failure.message : 'Could not save your choice. Try again.')
            setSaving(false)
        }
    }
    return <SettingsDialog open title="Why connect a provider?" className="provider-setup-dialog"
        onClose={() => { if (!saving) onClose() }} contentClassName="provider-setup-body"
        footer={<>
            {onSkip && <SettingsButton variant="outline" disabled={saving} onClick={() => void skip()}>{saving ? 'Saving…' : 'Skip for now'}</SettingsButton>}
            <SettingsButton variant="accent" disabled={saving} onClick={onClose}>Back to providers</SettingsButton>
        </>}>
        <div ref={content} tabIndex={-1} className="space-y-3 text-[13px] leading-5 text-[var(--settings-text)] outline-none">
            <p>A provider runs the AI model that answers your questions in Zyra. When you send a message, the model receives it along with relevant context, such as files you attach.</p>
            <p>Usage counts toward your plan or may cost money, depending on the provider and how you connect.</p>
            <p>You can explore Zyra and open projects without a provider. When you’re ready to chat, go to <strong className="font-medium">Settings → Providers → Connections</strong>.</p>
            {error && <p role="alert" className="text-[var(--status-danger)]">{error}</p>}
        </div>
    </SettingsDialog>
}
