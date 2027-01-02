import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, Copy } from 'lucide-react'
import type { ChatGptDeviceCode } from '@shared/onboarding/contracts'
import { SettingsButton, SettingsDialog } from '../settings-layout'
import { SettingsProviderIcon } from '../SettingsProviderIcon'

export function ChatGptDeviceCodeDialog({ open, deviceCode, onClose, onCancel }: { open: boolean; deviceCode: ChatGptDeviceCode | null; onClose: () => void; onCancel: () => void }) {
    const [copyState, setCopyState] = useState<'idle' | 'copied' | 'error'>('idle')
    const copyTimerRef = useRef<number | null>(null)
    useEffect(() => {
        setCopyState('idle')
        return () => { if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current) }
    }, [deviceCode?.userCode, open])
    const copyCode = async () => {
        const code = deviceCode?.userCode || ''
        if (!code) return
        try {
            const result = await window.devscope.copyToClipboard?.(code)
            if (result?.success === false) throw new Error(result.error || 'Could not copy the device code.')
            if (!result) {
                if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable.')
                await navigator.clipboard.writeText(code)
            }
            setCopyState('copied')
            if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current)
            copyTimerRef.current = window.setTimeout(() => setCopyState('idle'), 1_500)
        } catch {
            setCopyState('error')
        }
    }
    return <SettingsDialog
        open={open && deviceCode !== null}
        title="ChatGPT device code" titleIcon={<SettingsProviderIcon provider="chatgpt" size={17} />}
        className="provider-setup-dialog" contentClassName="provider-setup-body"
        onClose={onClose}
    >
        <div className="provider-setup-fields">
            <p>Enter this one-time code in your browser to sign in.</p>
            <div className="provider-actions justify-between">
                <code className="text-lg font-semibold tracking-[0.12em] text-[var(--settings-text)]">{deviceCode?.userCode}</code>
                <SettingsButton variant="accent" autoFocus onClick={() => void copyCode()} aria-label="Copy device code">
                    {copyState === 'copied' ? <Check size={13} /> : <Copy size={13} />}<span role="status">{copyState === 'copied' ? 'Copied' : copyState === 'error' ? 'Try again' : 'Copy'}</span>
                </SettingsButton>
            </div>
            <div className="provider-actions justify-between">
                <a href={deviceCode?.verificationUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-4">Open sign-in page<ArrowUpRight size={13} aria-hidden="true" /></a>
                <SettingsButton variant="ghost" onClick={onCancel}>Cancel sign-in</SettingsButton>
            </div>
        </div>
    </SettingsDialog>
}
