import { validateUiPartConfig } from '@shared/ui-parts'

// Only these owned selectors and validated literals can reach the stylesheet.
export function rowStyle(input: unknown, reduceMotion: boolean): string {
    let overrides
    try { overrides = validateUiPartConfig(input).overrides } catch { return '' }
    const rules: string[] = []
    for (const [id, values] of Object.entries(overrides)) {
        // Match only the action groups registered by the UI. A single attribute
        // adjusts the resting state without defeating focus or open-menu rules.
        if (values.actionVisibility) {
            const actions = `[data-hover-actions="${id}"]`
            const opacity = values.actionVisibility === 'always' ? 1 : values.actionVisibility === 'dim' ? .55 : 0
            rules.push(`@media (hover: hover) { ${actions} { opacity:${opacity}; } }`)
            // Only these two surfaces suppress pointer events while invisible.
            if (opacity && (id === 'sidebar.chatRow' || id === 'chat.composer')) {
                rules.push(`${actions}:where(:not(:disabled)) { pointer-events:auto; }`)
            }
            rules.push(`@media (hover: none) { ${actions} { opacity:1; } }`)
        }
        if (id === 'sidebar.chatRow') continue
        const selector = `[data-zyra-part="${id}"]`
        if (values.background) rules.push(`${selector} { background-color:${values.background} !important }`)
        if (values.radius !== undefined) rules.push(`${selector} { border-radius:${values.radius}px !important }`)
    }
    const row = overrides['sidebar.chatRow']
    if (!row) return rules.join('\n')
    const sel = '[data-zyra-part="sidebar.chatRow"]'
    if (row.actionVisibility) {
        // Persistently visible buttons cannot cover the time or a device badge.
        rules.push(`${sel} [data-inbox-actions] { transform:translateY(-50%); }`,
            `${sel} [data-presence-action-slot] { transform:none; }`,
            `${sel} [data-row-recency] { opacity:1 !important; visibility:visible !important; margin-inline-end:max(3.25rem,52px); }`,
            `${sel}[data-row-layout="standard"] [data-row-recency] { margin-inline-end:1.5rem; }`)
    }
    if (row.radius !== undefined) rules.push(`${sel} { border-radius:${row.radius}px }`)
    if (row.background) rules.push(`${sel}:not(:hover):not([data-zyra-state~="selected"]) { background-color:${row.background} }`)
    if (row.motion !== undefined && !reduceMotion) rules.push(`@media (prefers-reduced-motion:no-preference) { ${sel} { transition:background-color ${row.motion}ms, border-radius ${row.motion}ms } }`)
    if (row.density) {
        const compact = row.density === 'compact'
        rules.push(`${sel}[data-row-layout="card"] > div:first-child { min-height:${compact ? 4.25 : 5.5}rem; padding-block:${compact ? .2 : .75}rem }`, `${sel}[data-row-layout="card"] > [data-custom-row]:first-child { min-height:auto; gap:${compact ? .1 : .4}rem }`, `${sel}:not([data-row-layout="card"]) { height:${compact ? 1.65 : 2.65}rem }`)
    }
    return rules.join('\n')
}
