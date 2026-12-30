import { assertBrowserAvailable, checkBrowserPrivacy, onSensitiveBrowserChange, pauseSensitiveBrowser } from '../../browser-sensitive-handoff'
import { browserDisplayUrl, isAuthenticationBrowserUrl } from '../../../shared/browser-url-sanitization'
import { dispatchPageInput } from '../../browser-input-ownership'
import { randomUUID } from 'crypto'
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { nativeImage, type NativeImage, type WebContents } from 'electron'
import type { ControlAction, ControlElement, ControlObservation } from '../../../shared/agent-control/contracts'
import { CONTROL_BOUNDS, normalizedOrigin } from '../../../shared/agent-control/policy'
import { browserCdpKeyDescriptor, buildBrowserPointerPath } from '../browser-input'
import { wakeBrowserPage } from '../../browser-page-idle'
import { getManagedBrowserControlViewport, subscribeManagedBrowserControlViewport } from '../../browser-view-presentation'
import { AgentControlError } from '../control-errors'
import type { RegisteredControlTarget } from '../target-registry'
import type { AgentControlDriver, DriverActionContext, DriverObservationOptions } from './driver'

export const ZYRA_BROWSER_CDP_ALLOWLIST = new Set([
    'Accessibility.enable',
    'Accessibility.getFullAXTree',
    'DOM.enable',
    'DOM.getBoxModel',
    'DOM.focus',
    'Page.enable',
    'Page.captureScreenshot',
    'Page.getLayoutMetrics',
    'Page.navigate',
    'Emulation.setDeviceMetricsOverride',
    'Emulation.clearDeviceMetricsOverride',
    'Emulation.setFocusEmulationEnabled',
    'Input.dispatchMouseEvent',
    'Input.dispatchKeyEvent',
    'Input.insertText'
])

type AxNode = {
    nodeId?: string
    backendDOMNodeId?: number
    role?: { value?: unknown }
    name?: { value?: unknown }
    value?: { value?: unknown }
    description?: { value?: unknown }
    properties?: Array<{ name?: string; value?: { value?: unknown } }>
    ignored?: boolean
}

type RevisionElements = { revision: number; refs: Map<string, { backendNodeId: number; role: string }> }

export class ZyraBrowserDriver implements AgentControlDriver {
    private readonly actionEpoch = new WeakMap<DriverActionContext, number>()
    readonly kind = 'zyra-browser' as const
    private readonly revisions = new Map<string, RevisionElements>()
    private readonly pointerByTarget = new Map<string, { x: number; y: number }>()
    private readonly inputFocusByTarget = new Set<string>()
    private readonly attached = new Set<number>()
    private readonly attachedGuests = new Map<number, WebContents>()
    private readonly controlPresentations = new Map<number, string>()
    private readonly presentationTasks = new Map<number, Promise<void>>()
    private readonly presentationSubscriptions = new Map<number, () => void>()
    private readonly artifacts = new Map<string, { file: string; unsubscribe: () => void }>()
    private lastDisconnectReason: string | undefined

    constructor(private readonly artifactDirectory: string) {}

    async observe(target: RegisteredControlTarget, options: DriverObservationOptions): Promise<ControlObservation> {
        const guest = this.getGuest(target)
        const epoch = assertBrowserAvailable(guest)
        await this.ensureAttached(guest)
        await checkBrowserPrivacy(guest, epoch)
        const mode = options.mode || 'both'
        const [response, metrics] = await Promise.all([
            this.command(guest, 'Accessibility.getFullAXTree') as Promise<{ nodes?: AxNode[] }>,
            this.command(guest, 'Page.getLayoutMetrics') as Promise<{
                cssVisualViewport?: { clientWidth?: number; clientHeight?: number; scale?: number }
                cssLayoutViewport?: { clientWidth?: number; clientHeight?: number }
            }>
        ])
        assertBrowserAvailable(guest, epoch)
        const inspected = Array.isArray(response.nodes) ? response.nodes : []
        if (inspected.some(node => /password/i.test(stringAx(node.role?.value)) ||
            (/textbox|button|combobox|listbox|option|spinbutton/i.test(stringAx(node.role?.value)) &&
            /pass(word|code|key)|credential|one[\s_-]?time|\botp\b|verification code|authorize|consent|allow access|choose an account/i.test(`${stringAx(node.name?.value)} ${stringAx(node.description?.value)}`)))) {
            pauseSensitiveBrowser(guest)
            assertBrowserAvailable(guest, epoch)
        }
        const nodes = mode === 'visual' ? [] : inspected
        const viewport = {
            width: Math.max(1, Math.round(Number(metrics.cssVisualViewport?.clientWidth || metrics.cssLayoutViewport?.clientWidth || 1))),
            height: Math.max(1, Math.round(Number(metrics.cssVisualViewport?.clientHeight || metrics.cssLayoutViewport?.clientHeight || 1))),
            scale: Number(metrics.cssVisualViewport?.scale || 1)
        }
        const refs = new Map<string, { backendNodeId: number; role: string }>()
        const elements: ControlElement[] = []
        for (const node of nodes) {
            if (elements.length >= CONTROL_BOUNDS.maxObservationElements) break
            if (node.ignored || !Number.isInteger(node.backendDOMNodeId)) continue
            const role = stringAx(node.role?.value) || 'generic'
            const name = stringAx(node.name?.value)
            const value = stringAx(node.value?.value)
            const description = stringAx(node.description?.value)
            if (!name && !value && !isUsefulRole(role)) continue
            const elementRef = `element:${options.revision}:${elements.length + 1}`
            refs.set(elementRef, { backendNodeId: node.backendDOMNodeId!, role })
            const states = (node.properties || []).flatMap((property) => {
                const propertyValue = property.value?.value
                return propertyValue === true ? [String(property.name || '')] : []
            }).filter(Boolean).slice(0, 24)
            const sensitive = /password/i.test(role) || /pass(word|code)|secret|token|credential/i.test(`${name} ${description}`)
            elements.push({
                elementRef,
                role: role.slice(0, 128),
                name: name.slice(0, 512) || undefined,
                value: sensitive ? undefined : value.slice(0, 2_048) || undefined,
                description: description.slice(0, 512) || undefined,
                states,
                actions: actionsForRole(role),
                sensitive
            })
        }
        this.revisions.set(target.target.targetId, { revision: options.revision, refs })
        trimRevisionMap(this.revisions)

        let screenshotRef: string | undefined
        const redactions: string[] = []
        if (options.includeScreenshot) {
            const sourceImage = await this.captureRenderedPage(guest, epoch)
            await checkBrowserPrivacy(guest, epoch)
            assertBrowserAvailable(guest, epoch)
            const visualImage = sourceImage.resize({ width: viewport.width, height: viewport.height, quality: 'good' })
            let bytes: Buffer<ArrayBufferLike> = Buffer.alloc(0)
            for (const quality of [65, 50, 35]) {
                bytes = visualImage.toJPEG(quality)
                if (bytes.length <= CONTROL_BOUNDS.maxVisualScreenshotBytes) break
            }
            if (bytes.length > CONTROL_BOUNDS.maxVisualScreenshotBytes) {
                redactions.push('screenshot-size-limit')
            } else if (bytes.length > 0) {
                mkdirSync(this.artifactDirectory, { recursive: true })
                screenshotRef = `control-artifact:${randomUUID()}`
                const filePath = join(this.artifactDirectory, `${screenshotRef.slice('control-artifact:'.length)}.jpg`)
                writeFileSync(filePath, bytes, { mode: 0o600 })
                const ref = screenshotRef
                const unsubscribe = onSensitiveBrowserChange(changed => {
                    if (changed === guest) this.retireScreenshot(ref)
                })
                this.artifacts.set(ref, { file: filePath, unsubscribe })
                while (this.artifacts.size > 20) {
                    const oldest = this.artifacts.keys().next().value
                    if (!oldest) break
                    this.retireScreenshot(oldest)
                }
            }
        }

        const rawUrl = guest.getURL()
        const url = rawUrl === 'about:blank' ? undefined : browserDisplayUrl(rawUrl, false)
        const origin = url ? normalizedOrigin(url) || undefined : undefined
        if (target.target.kind === 'zyra-browser') target.target.origin = origin || null
        return {
            version: 1,
            observationId: `control-observation:${randomUUID()}`,
            revision: options.revision,
            targetId: target.target.targetId,
            capturedAt: new Date().toISOString(),
            targetState: guest.isLoadingMainFrame() ? 'navigating' : 'ready',
            url,
            title: isAuthenticationBrowserUrl(rawUrl) ? undefined : guest.getTitle().slice(0, 512) || undefined,
            origin,
            viewport,
            elements,
            screenshotRef,
            truncation: nodes.length > elements.length ? { totalElements: nodes.length, returnedElements: elements.length } : undefined,
            redactions
        }
    }

    async act(target: RegisteredControlTarget, action: ControlAction, context: DriverActionContext): Promise<{ changed: boolean }> {
        const guest = this.getGuest(target)
        const targetId = target.target.targetId
        const epoch = assertBrowserAvailable(guest)
        await this.ensureAttached(guest)
        await checkBrowserPrivacy(guest, epoch)
        assertBrowserAvailable(guest, epoch)
        this.actionEpoch.set(context, epoch)
        if (context.signal?.aborted) throw new AgentControlError('CONTROL_CANCELLED', 'Browser action was cancelled.')
        switch (action.type) {
            case 'navigate':
                this.releaseInputFocus(target)
                await this.command(guest, 'Page.navigate', { url: action.url })
                try { await this.waitForReady(guest, context.signal) }
                catch (error) {
                    if (context.signal?.aborted && !guest.isDestroyed()) guest.stop()
                    throw error
                }
                return { changed: true }
            case 'focus':
                throw new AgentControlError('CONTROL_CAPABILITY_DENIED', 'Integrated Browser control never takes physical keyboard focus. Click or focus an observed page element instead.')
            case 'wait':
                await this.waitForCondition(guest, action, context)
                return { changed: false }
            case 'move': {
                const point = { x: action.x, y: action.y }
                await this.movePointer(guest, targetId, point, action.durationMs, context)
                context.updateCursor?.({ ...point, phase: 'idle', visible: true, durationMs: 0 })
                return { changed: false }
            }
            case 'click': {
                const point = action.x !== undefined && action.y !== undefined
                    ? { x: action.x, y: action.y }
                    : await this.elementPoint(guest, targetId, context.revision, action.elementRef!)
                await this.movePointer(guest, targetId, point, 180, context)
                const button = action.button || 'left'
                const clickCount = action.clickCount || 1
                await this.inputCommand(guest, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button, clickCount }, context)
                let completed = false
                try {
                    context.updateCursor?.({ ...point, phase: 'pressing', visible: true, durationMs: 0 })
                    await delay(70, context.signal)
                    completed = true
                } finally {
                    await this.inputCommand(guest, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button, clickCount }, context, true)
                    context.updateCursor?.({ ...point, phase: 'idle', visible: true, durationMs: 0 })
                }
                if (completed) this.inputFocusByTarget.add(targetId)
                return { changed: true }
            }
            case 'drag': {
                const from = { x: action.fromX, y: action.fromY }
                const to = { x: action.toX, y: action.toY }
                const button = action.button || 'left'
                const durationMs = Math.max(120, Math.min(2_000, action.durationMs || 420))
                await this.movePointer(guest, targetId, from, 160, context)
                const path = buildBrowserPointerPath(from, to, durationMs)
                const completed = await this.dispatchStroke(guest, targetId, from, path, durationMs, button, context)
                if (completed) this.inputFocusByTarget.add(targetId)
                return { changed: true }
            }
            case 'stroke': {
                const [from, ...path] = action.points
                const button = action.button || 'left'
                const durationMs = Math.max(120, Math.min(12_000, action.durationMs || Math.max(240, path.length * 16)))
                await this.movePointer(guest, targetId, from, 120, context)
                const completed = await this.dispatchStroke(guest, targetId, from, path, durationMs, button, context)
                if (completed) this.inputFocusByTarget.add(targetId)
                return { changed: true }
            }
            case 'type': {
                let point: { x: number; y: number } | undefined
                if (action.elementRef) {
                    point = await this.elementPoint(guest, targetId, context.revision, action.elementRef)
                    await this.movePointer(guest, targetId, point, 160, context)
                    const reference = this.element(targetId, context.revision, action.elementRef)
                    await this.inputCommand(guest, 'DOM.focus', { backendNodeId: reference.backendNodeId }, context)
                    this.inputFocusByTarget.add(targetId)
                } else if (action.x !== undefined && action.y !== undefined) {
                    point = { x: action.x, y: action.y }
                    await this.movePointer(guest, targetId, point, 160, context)
                    await this.inputCommand(guest, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 }, context)
                    try {
                        context.updateCursor?.({ ...point, phase: 'pressing', visible: true, durationMs: 0 })
                        await delay(70, context.signal)
                    } finally {
                        await this.inputCommand(guest, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 }, context, true)
                        context.updateCursor?.({ ...point, phase: 'idle', visible: true, durationMs: 0 })
                    }
                    this.inputFocusByTarget.add(targetId)
                }
                if (!point && !this.inputFocusByTarget.has(targetId)) {
                    throw new AgentControlError('CONTROL_TARGET_BLOCKED', 'Click or focus an observed page element before sending target-local keyboard input.')
                }
                if (!action.elementRef) await this.assertFocusedTypingSafe(guest)
                context.updateCursor?.({ ...point, phase: 'typing', visible: true, durationMs: 0 })
                if (action.replace) await this.dispatchKey(guest, 'a', ['control'], context)
                await this.inputCommand(guest, 'Input.insertText', { text: action.text }, context)
                context.updateCursor?.({ ...point, phase: 'idle', visible: true, durationMs: 0 })
                return { changed: true }
            }
            case 'key':
                if (!this.inputFocusByTarget.has(targetId)) {
                    throw new AgentControlError('CONTROL_TARGET_BLOCKED', 'Click or focus an observed page element before sending target-local keyboard input.')
                }
                context.updateCursor?.({ phase: 'typing', visible: true, durationMs: 0 })
                await this.dispatchKey(guest, action.key, action.modifiers, context)
                context.updateCursor?.({ phase: 'idle', visible: true, durationMs: 0 })
                return { changed: true }
            case 'scroll': {
                const point = action.x !== undefined && action.y !== undefined
                    ? { x: action.x, y: action.y }
                    : action.elementRef
                        ? await this.elementPoint(guest, targetId, context.revision, action.elementRef)
                        : { x: 10, y: 10 }
                await this.movePointer(guest, targetId, point, 120, context)
                await this.inputCommand(guest, 'Input.dispatchMouseEvent', {
                    type: 'mouseWheel', x: point.x, y: point.y, deltaX: action.deltaX, deltaY: action.deltaY
                }, context)
                context.updateCursor?.({ ...point, phase: 'idle', visible: true, durationMs: 0 })
                return { changed: true }
            }
            case 'select': {
                const point = await this.elementPoint(guest, targetId, context.revision, action.elementRef)
                await this.movePointer(guest, targetId, point, 160, context)
                const reference = this.element(targetId, context.revision, action.elementRef)
                await this.inputCommand(guest, 'DOM.focus', { backendNodeId: reference.backendNodeId }, context)
                this.inputFocusByTarget.add(targetId)
                await this.dispatchKey(guest, 'Home', [], context)
                for (const value of action.values) {
                    await this.inputCommand(guest, 'Input.insertText', { text: value }, context)
                    await this.dispatchKey(guest, 'Enter', [], context)
                }
                context.updateCursor?.({ ...point, phase: 'idle', visible: true, durationMs: 0 })
                return { changed: true }
            }
        }
    }

    private retireScreenshot(ref: string) {
        const artifact = this.artifacts.get(ref)
        if (!artifact) return
        this.artifacts.delete(ref)
        artifact.unsubscribe()
        try { unlinkSync(artifact.file) } catch { /* Already retired or temporarily locked. */ }
    }

    readScreenshot(screenshotRef: string) {
        const file = this.artifacts.get(screenshotRef)?.file
        if (!file) return undefined
        try {
            const bytes = readFileSync(file)
            if (bytes.length === 0 || bytes.length > CONTROL_BOUNDS.maxVisualScreenshotBytes) return undefined
            return { data: bytes.toString('base64'), mimeType: 'image/jpeg' as const, bytes: bytes.length }
        } catch {
            return undefined
        }
    }

    releaseInputFocus(target: RegisteredControlTarget): void {
        this.inputFocusByTarget.delete(target.target.targetId)
    }

    async release(target: RegisteredControlTarget): Promise<void> {
        const guest = this.getGuest(target, false)
        this.revisions.delete(target.target.targetId)
        this.pointerByTarget.delete(target.target.targetId)
        this.releaseInputFocus(target)
        if (!guest || guest.isDestroyed() || !this.attached.has(guest.id)) return
        this.presentationSubscriptions.get(guest.id)?.()
        this.presentationSubscriptions.delete(guest.id)
        await this.presentationTasks.get(guest.id)?.catch(() => undefined)
        try {
            await this.resetControlPresentation(guest)
            guest.debugger.detach()
        } catch {
            // Already detached is an expected lifecycle state.
        }
        this.attached.delete(guest.id)
        this.attachedGuests.delete(guest.id)
        this.controlPresentations.delete(guest.id)
    }

    async emergencyStop(): Promise<void> {
        for (const unsubscribe of this.presentationSubscriptions.values()) unsubscribe()
        this.presentationSubscriptions.clear()
        await Promise.allSettled([...this.presentationTasks.values()])
        await Promise.allSettled([...this.attachedGuests.values()].map(async guest => {
            if (!guest.isDestroyed() && guest.debugger.isAttached()) {
                await this.resetControlPresentation(guest)
                guest.debugger.detach()
            }
        }))
        this.attached.clear()
        this.attachedGuests.clear()
        this.controlPresentations.clear()
        for (const ref of this.artifacts.keys()) this.retireScreenshot(ref)
        this.pointerByTarget.clear()
        this.inputFocusByTarget.clear()
        for (const targetId of this.revisions.keys()) this.revisions.delete(targetId)
        this.lastDisconnectReason = 'emergency-stop'
    }

    health() {
        return { state: this.lastDisconnectReason ? 'degraded' as const : 'ready' as const, lastDisconnectReason: this.lastDisconnectReason }
    }

    private getGuest(target: RegisteredControlTarget, required = true): WebContents {
        const guest = target.trustedIdentity as WebContents
        if (!guest || guest.isDestroyed()) {
            if (required) throw new AgentControlError('CONTROL_TARGET_NOT_FOUND', 'The Browser tab was closed.')
            return guest
        }
        return guest
    }

    private async ensureAttached(guest: WebContents): Promise<void> {
        await wakeBrowserPage(guest)
        if (guest.isDestroyed()) throw new AgentControlError('CONTROL_TARGET_NOT_FOUND', 'The Browser tab was closed.')
        if (this.attached.has(guest.id) && guest.debugger.isAttached()) {
            await this.syncControlPresentation(guest)
            return
        }
        try {
            if (!guest.debugger.isAttached()) guest.debugger.attach('1.3')
            this.attached.add(guest.id)
            this.attachedGuests.set(guest.id, guest)
            this.presentationSubscriptions.set(guest.id, subscribeManagedBrowserControlViewport(guest, () => {
                void this.syncControlPresentation(guest).catch(error => { this.lastDisconnectReason = String(error?.message || error) })
            }))
            guest.debugger.once('detach', (_event, reason) => {
                this.attached.delete(guest.id)
                this.attachedGuests.delete(guest.id)
                this.controlPresentations.delete(guest.id)
                this.presentationSubscriptions.get(guest.id)?.()
                this.presentationSubscriptions.delete(guest.id)
                this.lastDisconnectReason = String(reason || 'debugger-detached')
            })
            await this.command(guest, 'Accessibility.enable')
            await this.command(guest, 'DOM.enable')
            await this.command(guest, 'Page.enable')
            // Target-local focus emulation delivers CDP input to hidden pages
            // without activating a native window or moving OS keyboard focus.
            await this.command(guest, 'Emulation.setFocusEmulationEnabled', { enabled: true })
            await this.syncControlPresentation(guest)
            this.lastDisconnectReason = undefined
        } catch (error) {
            this.attached.delete(guest.id)
            this.attachedGuests.delete(guest.id)
            this.controlPresentations.delete(guest.id)
            this.presentationSubscriptions.get(guest.id)?.()
            this.presentationSubscriptions.delete(guest.id)
            throw new AgentControlError('CONTROL_DRIVER_UNAVAILABLE', 'Browser control could not attach.', { retryable: true })
        }
    }

    private async syncControlPresentation(guest: WebContents): Promise<void> {
        const previous = this.presentationTasks.get(guest.id) || Promise.resolve()
        const task = previous.catch(() => undefined).then(() => this.applyControlPresentation(guest))
        this.presentationTasks.set(guest.id, task)
        try { await task }
        finally { if (this.presentationTasks.get(guest.id) === task) this.presentationTasks.delete(guest.id) }
    }

    private async applyControlPresentation(guest: WebContents): Promise<void> {
        const viewport = getManagedBrowserControlViewport(guest)
        const key = !viewport || viewport.visible ? 'native' : `${viewport.width}:${viewport.height}`
        if (this.controlPresentations.get(guest.id) === key) return
        if (viewport && !viewport.visible) {
            await this.command(guest, 'Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: false })
        } else if (this.controlPresentations.has(guest.id)) {
            await this.command(guest, 'Emulation.clearDeviceMetricsOverride')
        }
        this.controlPresentations.set(guest.id, key)
    }

    private async resetControlPresentation(guest: WebContents): Promise<void> {
        await Promise.allSettled([
            this.command(guest, 'Emulation.setFocusEmulationEnabled', { enabled: false }),
            this.command(guest, 'Emulation.clearDeviceMetricsOverride')
        ])
    }

    private command(
        guest: WebContents,
        method: string,
        params: Record<string, unknown> = {},
        timeoutMs: number = CONTROL_BOUNDS.defaultActionTimeoutMs
    ): Promise<unknown> {
        if (!ZYRA_BROWSER_CDP_ALLOWLIST.has(method)) throw new AgentControlError('CONTROL_CAPABILITY_DENIED', `CDP command ${method} is not allowed.`)
        return withTimeout(
            guest.debugger.sendCommand(method, params),
            timeoutMs,
            `Browser command ${method} timed out.`
        ).catch(() => { throw new AgentControlError('CONTROL_DRIVER_UNAVAILABLE', 'Browser command failed.') })
    }

    private async captureRenderedPage(guest: WebContents, epoch: number): Promise<NativeImage> {
        const viewport = getManagedBrowserControlViewport(guest)
        if (viewport && !viewport.visible) {
            // CDP can return the occluded parent's blank surface. Electron's
            // owned-page capture wakes this widget without revealing its view.
            assertBrowserAvailable(guest, epoch)
            await withTimeout(guest.capturePage(undefined, { stayHidden: false, stayAwake: true }), 4_000, 'Hidden Browser wake timed out.')
            // The wake can return the preceding surface. Two animation frames
            // let the pending DOM/canvas paint commit before the owned readback.
            await withTimeout(guest.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))'), 4_000, 'Hidden Browser paint timed out.')
            assertBrowserAvailable(guest, epoch)
            const image = await withTimeout(guest.capturePage(undefined, { stayHidden: false, stayAwake: true }), 4_000, 'Hidden Browser capturePage timed out.')
            if (!image.isEmpty()) return image
            throw new AgentControlError('CONTROL_TIMEOUT', 'The hidden Browser page did not produce a painted frame.', { retryable: true })
        }
        const errors: string[] = []
        for (const fromSurface of [true, false]) {
            try {
                assertBrowserAvailable(guest, epoch)
                const screenshot = await this.command(guest, 'Page.captureScreenshot', {
                    format: 'jpeg', quality: 70, fromSurface, captureBeyondViewport: false
                }, 4_000) as { data?: string }
                const bytes = Buffer.from(String(screenshot.data || ''), 'base64')
                const image = nativeImage.createFromBuffer(bytes)
                if (!image.isEmpty()) return image
                errors.push(`CDP fromSurface=${fromSurface} returned an empty frame`)
            } catch (error) {
                errors.push('Browser capture failed.')
            }
        }

        try {
            guest.invalidate()
            await delay(50)
            assertBrowserAvailable(guest, epoch)
            const image = await withTimeout(guest.capturePage(), 4_000, 'Browser capturePage timed out.')
            if (!image.isEmpty()) return image
            errors.push('Electron capturePage returned an empty frame')
        } catch (error) {
            errors.push('Browser capture failed.')
        }

        throw new AgentControlError(
            'CONTROL_TIMEOUT',
            `Browser screenshot capture failed across bounded rendered-frame paths: ${errors.slice(0, 3).join('; ')}`,
            { retryable: true }
        )
    }

    private async assertFocusedTypingSafe(guest: WebContents): Promise<void> {
        const response = await this.command(guest, 'Accessibility.getFullAXTree', { depth: 8 }) as { nodes?: AxNode[] }
        const focused = (response.nodes || []).find((node) => node.properties?.some((property) => (
            property.name === 'focused' && property.value?.value === true
        )))
        if (!focused) return
        const semantics = `${stringAx(focused.role?.value)} ${stringAx(focused.name?.value)} ${stringAx(focused.description?.value)}`
        const protectedValue = focused.properties?.some((property) => (
            /protected|password/i.test(String(property.name || '')) && property.value?.value === true
        ))
        if (protectedValue || /password|passcode|secret|token|credential/i.test(semantics)) {
            throw new AgentControlError('CONTROL_CAPABILITY_DENIED', 'Model control cannot type into the focused password or sensitive field. Pause control and enter it manually.')
        }
    }

    private element(targetId: string, revision: number, elementRef: string) {
        const current = this.revisions.get(targetId)
        if (!current || current.revision !== revision) throw new AgentControlError('CONTROL_STALE_OBSERVATION', 'Element references expired with the observation revision.', { retryable: true })
        const reference = current.refs.get(elementRef)
        if (!reference) throw new AgentControlError('CONTROL_STALE_OBSERVATION', 'The element reference is no longer valid.', { retryable: true })
        return reference
    }

    private async elementPoint(guest: WebContents, targetId: string, revision: number, elementRef: string): Promise<{ x: number; y: number }> {
        const reference = this.element(targetId, revision, elementRef)
        const response = await this.command(guest, 'DOM.getBoxModel', { backendNodeId: reference.backendNodeId }) as { model?: { content?: number[]; border?: number[] } }
        const coordinates = response.model?.content || response.model?.border
        if (!coordinates || coordinates.length < 8) throw new AgentControlError('CONTROL_TARGET_BLOCKED', 'The element has no actionable on-screen bounds.')
        const xs = coordinates.filter((_value, index) => index % 2 === 0)
        const ys = coordinates.filter((_value, index) => index % 2 === 1)
        return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
    }

    private async dispatchStroke(
        guest: WebContents,
        targetId: string,
        from: { x: number; y: number },
        path: Array<{ x: number; y: number }>,
        durationMs: number,
        button: 'left' | 'middle' | 'right',
        context: DriverActionContext
    ): Promise<boolean> {
        let current = from
        let completed = false
        await this.inputCommand(guest, 'Input.dispatchMouseEvent', { type: 'mousePressed', ...from, button, clickCount: 1 }, context)
        try {
            context.updateCursor?.({ ...from, phase: 'dragging', visible: true, durationMs: 0 })
            for (const [index, point] of path.entries()) {
                await this.inputCommand(guest, 'Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, button, buttons: 1 }, context)
                current = point
                this.pointerByTarget.set(targetId, point)
                context.updateCursor?.({ ...point, phase: 'dragging', visible: true, durationMs: 0 })
                if (index < path.length - 1) await delay(durationMs / Math.max(1, path.length), context.signal)
            }
            completed = true
        } finally {
            await this.inputCommand(guest, 'Input.dispatchMouseEvent', { type: 'mouseReleased', ...current, button, clickCount: 1 }, context, true)
            this.pointerByTarget.set(targetId, current)
            context.updateCursor?.({ ...current, phase: 'idle', visible: true, durationMs: 0 })
        }
        return completed
    }

    private async movePointer(
        guest: WebContents,
        targetId: string,
        point: { x: number; y: number },
        durationValue: number | undefined,
        context: DriverActionContext
    ): Promise<void> {
        const durationMs = Math.max(0, Math.min(2_000, durationValue ?? 180))
        const path = buildBrowserPointerPath(this.pointerByTarget.get(targetId), point, durationMs)
        for (const [index, current] of path.entries()) {
            await this.inputCommand(guest, 'Input.dispatchMouseEvent', { type: 'mouseMoved', ...current }, context)
            this.pointerByTarget.set(targetId, current)
            context.updateCursor?.({ ...current, phase: 'moving', visible: true, durationMs: 0 })
            if (index < path.length - 1) await delay(durationMs / path.length, context.signal)
        }
    }

    private async inputCommand(
        guest: WebContents,
        method: 'Input.dispatchMouseEvent' | 'Input.dispatchKeyEvent' | 'Input.insertText' | 'DOM.focus',
        params: Record<string, unknown>,
        context: DriverActionContext,
        cleanup = false
    ): Promise<unknown> {
        const operation = async () => {
            const epoch = this.actionEpoch.get(context)
            assertBrowserAvailable(guest, epoch)
            if (params.type !== 'mouseMoved') await checkBrowserPrivacy(guest, epoch)
            assertBrowserAvailable(guest, epoch)
            if (!cleanup && context.signal?.aborted) throw new AgentControlError('CONTROL_CANCELLED', 'Browser action was cancelled.')
            return dispatchPageInput(guest, () => this.command(guest, method, params))
        }
        return context.runAgentInput ? context.runAgentInput(operation) : operation()
    }

    private async dispatchKey(guest: WebContents, key: string, modifiers: string[] = [], context?: DriverActionContext): Promise<void> {
        const modifierMask = modifiers.reduce((mask, modifier) => mask | ({ alt: 1, control: 2, ctrl: 2, meta: 4, shift: 8 }[modifier.toLowerCase()] || 0), 0)
        const descriptor = browserCdpKeyDescriptor(key)
        const dispatch = (params: Record<string, unknown>, cleanup = false) => context
            ? this.inputCommand(guest, 'Input.dispatchKeyEvent', params, context, cleanup)
            : this.command(guest, 'Input.dispatchKeyEvent', params)
        await dispatch({ type: 'keyDown', ...descriptor, modifiers: modifierMask })
        try {
            if (context?.signal?.aborted) throw new AgentControlError('CONTROL_CANCELLED', 'Browser action was cancelled.')
        } finally { await dispatch({ type: 'keyUp', ...descriptor, modifiers: modifierMask }, true) }
    }

    private async waitForReady(guest: WebContents, signal?: AbortSignal): Promise<void> {
        const started = Date.now()
        while (guest.isLoadingMainFrame() && Date.now() - started < CONTROL_BOUNDS.defaultActionTimeoutMs) await delay(50, signal)
    }

    private async waitForCondition(guest: WebContents, action: Extract<ControlAction, { type: 'wait' }>, context: DriverActionContext): Promise<void> {
        if (action.condition.type === 'delay') {
            await delay(action.condition.durationMs, context.signal)
            return
        }
        const started = Date.now()
        while (Date.now() - started < action.timeoutMs) {
            if (action.condition.type === 'target-ready' && !guest.isLoadingMainFrame()) return
            if (action.condition.type === 'url-changed' && guest.getURL() !== (action.condition.from || context.previousObservation.url)) return
            await delay(75, context.signal)
        }
        throw new AgentControlError('CONTROL_TIMEOUT', 'The Browser wait condition timed out.', { retryable: true })
    }
}

function stringAx(value: unknown): string {
    if (typeof value === 'string') return value
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    return ''
}

function isUsefulRole(role: string): boolean {
    return /button|checkbox|combobox|dialog|heading|image|link|list|menu|option|radio|search|slider|switch|tab|textbox|tree/i.test(role)
}

function actionsForRole(role: string): string[] {
    const actions: string[] = []
    if (/button|checkbox|link|menuitem|option|radio|switch|tab/i.test(role)) actions.push('click')
    if (/textbox|searchbox|combobox/i.test(role)) actions.push('type')
    if (/combobox|listbox/i.test(role)) actions.push('select')
    return actions
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => reject(new AgentControlError('CONTROL_TIMEOUT', message, { retryable: true })), timeoutMs)
        promise.then(
            (value) => {
                clearTimeout(timer)
                resolve(value)
            },
            (error) => {
                clearTimeout(timer)
                reject(error)
            }
        )
    })
}

async function delay(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw new AgentControlError('CONTROL_CANCELLED', 'Browser action was cancelled.')
    await new Promise<void>((resolve, reject) => {
        const finish = () => {
            signal?.removeEventListener('abort', abort)
            resolve()
        }
        const timer = setTimeout(finish, Math.max(0, ms))
        const abort = () => {
            clearTimeout(timer)
            signal?.removeEventListener('abort', abort)
            reject(new AgentControlError('CONTROL_CANCELLED', 'Browser action was cancelled.'))
        }
        signal?.addEventListener('abort', abort, { once: true })
    })
}

function trimRevisionMap(map: Map<string, RevisionElements>): void {
    while (map.size > 100) map.delete(map.keys().next().value!)
}
