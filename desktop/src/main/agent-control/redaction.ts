import type { ControlAuditEvent, ControlElement, ControlObservation } from '../../shared/agent-control/contracts'
import { isAuthenticationBrowserUrl, isSensitiveBrowserQueryKey } from '../../shared/browser-url-sanitization'

const sensitiveName = /pass(word|code)|secret|token|api[\s_-]?key|credit[\s_-]?card|cvv|cvc|social[\s_-]?security|one[\s_-]?time|otp/i
const sensitiveRole = /password/i

export function redactControlUrl(value: string | undefined): string | undefined {
    if (!value) return value
    try {
        const url = new URL(value)
        const auth = isAuthenticationBrowserUrl(url)
        for (const key of [...url.searchParams.keys()]) {
            if (auth || isSensitiveBrowserQueryKey(key)) url.searchParams.set(key, '[REDACTED]')
        }
        url.username = url.password = ''
        url.hash = ''
        return url.toString()
    } catch {
        return undefined
    }
}

export function redactControlElement(element: ControlElement): ControlElement {
    const sensitive = Boolean(element.sensitive || sensitiveRole.test(element.role) || sensitiveName.test(`${element.name || ''} ${element.description || ''}`))
    if (!sensitive) {
        return {
            ...element,
            name: element.name?.slice(0, 512),
            text: element.text?.slice(0, 2_048),
            value: element.value?.slice(0, 2_048),
            description: element.description?.slice(0, 512)
        }
    }
    return {
        ...element,
        sensitive: true,
        name: undefined,
        description: undefined,
        text: element.text ? '[REDACTED]' : undefined,
        value: element.value ? '[REDACTED]' : undefined,
        states: [...new Set([...(element.states || []), 'redacted'])]
    }
}

export function redactObservation(observation: ControlObservation): ControlObservation {
    const elements = observation.elements.map(redactControlElement)
    const redacted = elements.some((element) => element.sensitive)
    return {
        ...observation,
        url: redactControlUrl(observation.url),
        elements,
        redactions: [...new Set([...(observation.redactions || []), ...(redacted ? ['sensitive-control-values'] : []), 'url-query-secrets'])]
    }
}

export function redactAuditEvent(event: ControlAuditEvent): ControlAuditEvent {
    return {
        ...event,
        origin: event.origin ? redactControlUrl(event.origin) : undefined,
        message: event.message?.replace(/(password|secret|token|credential)\s*[:=]\s*\S+/gi, '$1=[REDACTED]').slice(0, 1_024),
        redactions: [...new Set([...(event.redactions || []), 'typed-text', 'url-query-secrets', 'pairing-secrets'])]
    }
}
