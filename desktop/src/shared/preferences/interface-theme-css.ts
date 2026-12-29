import { UI_PARTS } from '../ui-parts'

// Accept only the documented design surface. Rebuild the rule from the validated
// atoms so no user-controlled selector, URL, escape or nested rule can leak out.
const rules = {
    'background-color': /^#[0-9a-f]{6}$/i,
    'border-color': /^#[0-9a-f]{6}$/i,
    'border-radius': /^(?:[0-9]|1[0-9]|2[0-4])px$/,
    'font-weight': /^[4-7]00$/,
    'letter-spacing': /^(?:0|0?\.[0-9]{1,2}|1)px$/
}
const permitted = new Map(UI_PARTS.filter(part => part.protection === 'normal' &&
    (Object.keys(part.properties).length || part.id === 'sidebar.chatRow.title' || part.id === 'sidebar.chatRow.context'))
    .map(part => [part.id, part]))
export const STYLE_GUIDE = {
    selectors: [...permitted.keys()].map(id => '[data-zyra-part="' + id + '"]'),
    states: 'Optional :hover or :focus-visible. Only mapped elements accept styling.',
    properties: { 'background-color': '#RRGGBB', 'border-color': '#RRGGBB', 'border-radius': '0px to 24px',
        'font-weight': '400, 500, 600 or 700', 'letter-spacing': '0px to 1px' }
}

export function compileInterfaceCss(value: unknown): string {
    if (typeof value !== 'string' || value.length > 4096) throw Error('Use up to 4096 characters of interface styles')
    let source = value.trim()
    const compiled: string[] = []
    while (source) {
        const match = /^\[data-zyra-part="([a-zA-Z0-9._-]+)"\](:hover|:focus-visible)?\s*\{([^{}]+)\}/.exec(source)
        if (!match || !permitted.has(match[1]) || compiled.length >= 32) throw Error('Choose a supported selector from the interface style guide')
        const [, id, state, body] = match
        const properties = body.split(';').map(p => p.trim()).filter(Boolean)
        if (!properties.length) throw Error('Each rule needs a style')
        const declarations = properties.map(property => {
            const [key, value, extra] = property.split(':').map(item => item.trim())
            if (extra !== undefined || !Object.hasOwn(rules, key) || !rules[key as keyof typeof rules].test(value)) {
                throw Error('Unsupported interface style. Check the properties in the guide.')
            }
            return key + ':' + value
        })
        compiled.push('[data-zyra-part="' + id + '"]' + (state || '') + '{' + declarations.join(';') + '}')
        source = source.slice(match[0].length).trimStart()
    }
    return compiled.join('\n')
}
