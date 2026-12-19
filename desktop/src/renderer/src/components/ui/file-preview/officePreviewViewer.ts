import type { PreviewFile } from './types'

export type OfficePreviewType = Extract<PreviewFile['type'], 'docx' | 'xlsx' | 'pptx'>

export type OfficePreviewPosition = {
    index: number
    total: number
    unit: 'page' | 'sheet' | 'slide'
}

export type OfficePreviewViewerCallbacks = {
    onPositionChange: (position: OfficePreviewPosition) => void
    onScaleChange: (scale: number) => void
    onRenderError: (error: Error) => void
}

export type OfficePreviewViewer = {
    destroy: () => void
    getScale: () => number
    zoomIn: () => void | Promise<void>
    zoomOut: () => void | Promise<void>
    fitWidth: () => void | Promise<void>
    fitPage: () => void | Promise<void>
    findText: (query: string) => Promise<number>
    findNext: () => Promise<void>
    findPrevious: () => Promise<void>
    clearFind: () => void
    getPosition: () => OfficePreviewPosition
}

const DESK_BACKGROUND = 'var(--office-preview-desk)'
const PAGE_SHADOW = '0 0 0 1px var(--office-preview-page-border), 0 12px 30px var(--office-preview-page-shadow)'

export function loadOfficeRenderer(type: OfficePreviewType) {
    if (type === 'docx') return import('@silurus/ooxml/docx').then(({ DocxDocument, DocxScrollViewer }) =>
        async (data: ArrayBuffer) => ({ type, model: await DocxDocument.load(data, { mode: 'worker', useGoogleFonts: false }), DocxScrollViewer } as const))
    if (type === 'pptx') return import('@silurus/ooxml/pptx').then(({ PptxPresentation, PptxScrollViewer }) =>
        async (data: ArrayBuffer) => ({ type, model: await PptxPresentation.load(data, { mode: 'worker', useGoogleFonts: false }), PptxScrollViewer } as const))
    return import('@silurus/ooxml/xlsx').then(({ XlsxWorkbook, XlsxViewer }) =>
        async (data: ArrayBuffer) => ({ type, model: await XlsxWorkbook.load(data, { mode: 'worker', useGoogleFonts: false }), XlsxViewer } as const))
}

export type OfficeDocument = Awaited<ReturnType<Awaited<ReturnType<typeof loadOfficeRenderer>>>>

export function createOfficePreviewViewer(
    source: OfficeDocument,
    container: HTMLElement,
    callbacks: OfficePreviewViewerCallbacks
): OfficePreviewViewer {
    if (source.type === 'docx') {
        const viewer = source.DocxScrollViewer.fromDocument(container, source.model, {
            background: DESK_BACKGROUND,
            gap: 20,
            paddingTop: 20,
            paddingBottom: 28,
            paddingLeft: 20,
            paddingRight: 20,
            overscan: 0,
            pageShadow: PAGE_SHADOW,
            enableTextSelection: true,
            enableElementSelection: true,
            enableHyperlinks: true,
            onVisiblePageChange: (index, total) => callbacks.onPositionChange({ index, total, unit: 'page' }),
            onScaleChange: callbacks.onScaleChange,
            onError: callbacks.onRenderError
        })
        return {
            destroy: () => viewer.destroy(),
            getScale: () => viewer.getScale(),
            zoomIn: () => viewer.zoomIn(),
            zoomOut: () => viewer.zoomOut(),
            fitWidth: () => viewer.fitWidth(),
            fitPage: () => viewer.fitPage(),
            findText: async (query) => (await viewer.findText(query)).length,
            findNext: async () => { await viewer.findNext() },
            findPrevious: async () => { await viewer.findPrev() },
            clearFind: () => viewer.clearFind(),
            getPosition: () => ({ index: viewer.topVisiblePage, total: viewer.pageCount, unit: 'page' })
        }
    }

    if (source.type === 'pptx') {
        const viewer = source.PptxScrollViewer.fromPresentation(container, source.model, {
            background: DESK_BACKGROUND,
            gap: 22,
            paddingTop: 22,
            paddingBottom: 30,
            paddingLeft: 22,
            paddingRight: 22,
            overscan: 0,
            mediaOverscan: 0,
            pageShadow: PAGE_SHADOW,
            enableMediaPlayback: false,
            enableTextSelection: true,
            enableElementSelection: true,
            enableHyperlinks: true,
            onVisibleSlideChange: (index, total) => callbacks.onPositionChange({ index, total, unit: 'slide' }),
            onScaleChange: callbacks.onScaleChange,
            onError: callbacks.onRenderError
        })
        return {
            destroy: () => viewer.destroy(),
            getScale: () => viewer.getScale(),
            zoomIn: () => viewer.zoomIn(),
            zoomOut: () => viewer.zoomOut(),
            fitWidth: () => viewer.fitWidth(),
            fitPage: () => viewer.fitPage(),
            findText: async (query) => (await viewer.findText(query)).length,
            findNext: async () => { await viewer.findNext() },
            findPrevious: async () => { await viewer.findPrev() },
            clearFind: () => viewer.clearFind(),
            getPosition: () => ({ index: viewer.topVisibleSlide, total: viewer.slideCount, unit: 'slide' })
        }
    }

    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent-primary').trim() || '#8b5cf6'
    const viewer = source.XlsxViewer.fromWorkbook(container, source.model, {
        resizable: true,
        showScrollbars: true,
        showZoomSlider: false,
        selectionColor: accent,
        enableElementSelection: true,
        enableHyperlinks: true,
        onSheetChange: (index, total) => callbacks.onPositionChange({ index, total, unit: 'sheet' }),
        onScaleChange: callbacks.onScaleChange,
        onError: callbacks.onRenderError
    })
    return {
        destroy: () => viewer.destroy(),
        getScale: () => viewer.getScale(),
        zoomIn: () => viewer.zoomIn(),
        zoomOut: () => viewer.zoomOut(),
        fitWidth: () => viewer.fitWidth(),
        fitPage: () => viewer.fitPage(),
        findText: async (query) => (await viewer.findText(query)).length,
        findNext: async () => { await viewer.findNext() },
        findPrevious: async () => { await viewer.findPrev() },
        clearFind: () => viewer.clearFind(),
        getPosition: () => ({ index: viewer.sheetIndex, total: viewer.sheetCount, unit: 'sheet' })
    }
}
