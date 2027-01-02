const sections = ['About you', 'Preferences', 'Projects', 'Decisions', 'Recent memories'] as const

type SummaryItem = { text: string; folder?: string }

// The raw layer retains the full source pointers. Keep each project scope with its fact.
function summaryItem(line: string): SummaryItem {
    const item = line.replace(/^(?:[-*+•]|\d+[.)])(?:\s+|$)/, '')
    const scope = item.match(/^\[cwd:\s*([^\]]+)\]\s*/i)
    const text = item.slice(scope?.[0].length ?? 0)
        .replace(/\s*\[source:\s*rollout_summaries\/[^\]]+\.md\]/gi, '')
        .replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').trim()
    return scope ? { text, folder: scope[1].trim() } : { text }
}

/** Only project recognized v1 sections. Never interpret saved text as HTML, images or links. */
export function memorySummarySections(content: string) {
    const [version, ...lines] = content.split(/\r?\n/)
    if (version.trim() !== 'v1') return []
    const entries = new Map<string, SummaryItem[]>()
    let current: string | undefined
    let fence: string | undefined
    for (const line of lines) {
        const text = line.trim()
        if (fence) {
            if (text.startsWith(fence) && !text.replaceAll(fence[0], '')) fence = undefined
            continue
        }
        fence = text.match(/^(`{3,}|~{3,})/)?.[1]
        if (fence || !text) continue
        if (/^#{1,6}(?:\s|$)/.test(text)) {
            const heading = text.match(/^##\s+(.+?)\s*#*$/)?.[1].replace(/:$/, '').toLowerCase()
            current = sections.find(section => section.toLowerCase() === heading)
            continue
        }
        if (!current) continue
        const item = summaryItem(text)
        if (!item.text) continue
        const list = entries.get(current) ?? []
        list.push(item)
        entries.set(current, list)
    }
    return sections.filter(section => entries.has(section)).map(title => ({ title, items: entries.get(title)! }))
}
