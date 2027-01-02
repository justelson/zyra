import { Folder, FolderSync, Plug } from 'lucide-react'
import { OpenAiLogo } from '@/components/ui/OpenAiLogo'
import { OpenCodeLogo } from '@/components/ui/OpenCodeLogo'
import zyraMark from '@/assets/branding/zyra-icon.png'
import claudeMark from '@/assets/provider-logos/claude.svg'
import geminiMark from '@/assets/provider-logos/gemini.svg'
import groqMark from '@/assets/provider-logos/groq.svg'
import piMark from '@/assets/provider-logos/pi.svg'
import grokMark from '@/assets/provider-logos/grok.svg'
import museMark from '@/assets/provider-logos/muse.svg'
import antigravityMark from '@/assets/ide-icons/antigravity.svg'

export function SettingsProviderIcon({ provider, size = 16 }: { provider: string; size?: number }) {
    if (provider === 'codex' || provider === 'chatgpt' || provider === 'openai' || provider === 'openai-codex') return <OpenAiLogo width={size} height={size} className="shrink-0" aria-hidden="true" />
    if (provider === 'opencode' || provider === 'opencode-harness') return <OpenCodeLogo width={Math.max(10, Math.round(size * 0.72))} height={size} className="shrink-0" aria-hidden="true" />
    if (provider === 'grok-build' || provider === 'antigravity' || provider === 'muse') {
        const src = provider === 'muse' ? museMark : provider === 'antigravity' ? antigravityMark : grokMark
        return <img src={src} width={size} height={size} className={provider === 'grok-build' ? 'shrink-0 dark:invert' : 'shrink-0 object-contain'} alt="" aria-hidden="true" />
    }
    const mark = provider === 'zyra' ? zyraMark : provider === 'pi' ? piMark : provider === 'claude' || provider === 'anthropic' || provider === 'claude-code' ? claudeMark : provider === 'gemini' ? geminiMark : provider === 'groq' ? groqMark : null
    if (mark) return <img src={mark} width={size} height={size} className="shrink-0 object-contain" alt="" aria-hidden="true" />
    const Icon = provider === 'agents' ? FolderSync : provider === 'custom' || provider.startsWith('custom-') ? Plug : Folder
    return <Icon size={size} strokeWidth={1.7} aria-hidden="true" className="text-[var(--settings-text-muted)]" />
}
