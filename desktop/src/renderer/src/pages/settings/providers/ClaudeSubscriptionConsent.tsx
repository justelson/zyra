import { useId } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { SettingsInfoTooltip } from '../SettingsInfoTooltip'

const access = 'Anthropic requires prior approval for third-party subscription access. Approval for Zyra is unconfirmed, so your access could be restricted or suspended.'
const usage = 'Chats count toward your plan. Extra usage may cost money if enabled. Zyra never switches to API billing automatically.'

export function ClaudeAccessHelp() {
    return <SettingsInfoTooltip interactive glyph="question" label="About Claude subscription access">
        <div className="provider-access-help">
            <p>{access}</p>
            <p>{usage}</p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
                <a href="https://code.claude.com/docs/en/legal-and-compliance" target="_blank" rel="noopener noreferrer">
                    Claude Code terms <ArrowUpRight size={13} aria-hidden="true" />
                </a>
                <a href="https://code.claude.com/docs/en/agent-sdk/overview#get-started" target="_blank" rel="noopener noreferrer">
                    Approval policy <ArrowUpRight size={13} aria-hidden="true" />
                </a>
            </div>
        </div>
    </SettingsInfoTooltip>
}

export function ClaudeSubscriptionConsent({ disabled, checked, onChange }: {
    disabled: boolean
    checked: boolean
    onChange: (value: boolean) => void
}) {
    const details = useId()
    return <div className="provider-consent">
        <label>
            <input type="checkbox" aria-describedby={details} disabled={disabled} checked={checked}
                onChange={event => onChange(event.currentTarget.checked)} />
            I agree to use Claude at my own risk.
        </label>
        <ClaudeAccessHelp />
        <span hidden id={details}>{access} {usage}</span>
    </div>
}
