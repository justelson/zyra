import { loadOfficeRenderer, type OfficePreviewType } from './officePreviewViewer'

// Use the same Vite asset URLs as the native OOXML workers. Holding the compiled
// modules lets Chromium reuse WASM code across workers without sharing documents.
const warming = new Map<OfficePreviewType, Promise<unknown>>()
function parserUrl(type: OfficePreviewType) {
    if (type === 'docx') return new URL('../../../../../../node_modules/@silurus/ooxml/dist/docx_parser_bg.wasm', import.meta.url)
    if (type === 'pptx') return new URL('../../../../../../node_modules/@silurus/ooxml/dist/pptx_parser_bg.wasm', import.meta.url)
    return new URL('../../../../../../node_modules/@silurus/ooxml/dist/xlsx_parser_bg.wasm', import.meta.url)
}

export function warmOfficeRenderer(type: OfficePreviewType) {
    const existing = warming.get(type)
    if (existing) return existing
    const request = Promise.all([loadOfficeRenderer(type), WebAssembly.compileStreaming(fetch(parserUrl(type)))])
        .catch(() => { warming.delete(type) })
    warming.set(type, request)
    return request
}

// Bounded, idle-time scan of the listing only. Never open files speculatively.
export function warmOfficeListing(nodes: readonly { name: string; type: string }[]) {
    if (!nodes.length || warming.size === 3 || typeof requestIdleCallback === 'undefined') return
    const callback = requestIdleCallback(() => {
        const formats = new Set<OfficePreviewType>()
        for (const node of nodes.slice(0, 128)) {
            if (node.type !== 'file') continue
            const ext = node.name.split('.').pop()?.toLowerCase()
            if (ext === 'docx' || ext === 'pptx' || ext === 'xlsx') formats.add(ext)
        }
        for (const format of formats) void warmOfficeRenderer(format)
    })
    return () => cancelIdleCallback(callback)
}
