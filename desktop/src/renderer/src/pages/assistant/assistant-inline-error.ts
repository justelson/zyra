import type { AssistantActivity } from '@shared/assistant/contracts'

function settingsAction(text: string) {
    if (/providers\s*>\s*limits|no chatgpt account is available|\bcredits?\b|insufficient[_ ]quota|quota exceeded|(?:usage|spending|billing) limit|insufficient balance|payment required|\b402\b/i.test(text)) {
        return { label: 'Check limits', to: '/settings/providers/limits' }
    }
    if (/\b(?:sign(?:ed)?[ -]?(?:in|out)|log(?:ged)?[ -]?(?:in|out)|unauthori[sz]ed|authentication|unauthenticated|401)\b|connect a .*account in providers|(?:token|credentials?|session) (?:has |have |is )?(?:expired|invalid|revoked)|api[ _-]?key|invalid_grant/i.test(text)) {
        return { label: 'Sign in', to: '/settings/providers' }
    }
    return null
}

/** Only assistant failures, never tool output or stderr. Keep raw diagnostics in Details. */
export function inlineAssistantError(activity: AssistantActivity) {
    if (activity.tone !== 'error' || (activity.kind !== 'error' && activity.kind !== 'runtime.error')) return null
    const detail = (activity.detail || activity.summary).replace(/\u001b\[[0-9;]*m/g, '').trim()
    let message = detail.split(/\r?\n\s*at\s/)[0].trim()
    const json = message.indexOf('{')
    if (json >= 0) {
        try {
            const data = JSON.parse(message.slice(json))
            const reason = data?.error?.message || data?.message || data?.error
            message = typeof reason === 'string' ? reason : message.slice(0, json)
        } catch { message = message.slice(0, json) }
    }
    message = message.replace(/\bBearer\s+\S+|\bsk-[\w-]{8,}|(?:api[_ -]?key|access_token|refresh_token|authorization)\s*[:=]\s*\S+/gi, '[redacted]')
        .replace(/\s+/g, ' ').trim() || activity.summary
    const action = settingsAction(message)
    // The link already gives the destination. Keep any retry time and the original log.
    message = message.replace(/No ChatGPT account is available for this model\. Check accounts and usage rules in Providers > Limits\./i,
        'No ChatGPT account available for this model.')
    if (!action && activity.turnTerminalOutcome !== 'failed') return null
    return { message: message.length > 600 ? `${message.slice(0, 600)}…` : message, action }
}
