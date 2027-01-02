/** Serialized into a dedicated, unprivileged isolated world. Keep all dependencies local. */
export function installVideoPip(icons: string[]): void {
    const world = globalThis as typeof globalThis & { __zyraVideoPip?: { dispose(): void } }
    if (world.__zyraVideoPip || !/^https?:$/.test(location.protocol) || !document.pictureInPictureEnabled
        || typeof HTMLVideoElement.prototype.requestPictureInPicture !== 'function'
        || typeof document.exitPictureInPicture !== 'function') return

    const events = new AbortController()
    const listen = { signal: events.signal, capture: true }
    const host = document.createElement('span')
    const root = host.attachShadow({ mode: 'closed' })
    const sheet = new CSSStyleSheet()
    const size = 30
    sheet.replaceSync(`
        :host { all:initial!important; position:fixed!important; inset:0 auto auto 0!important;
            width:0!important; height:0!important; pointer-events:none!important; z-index:2147483647!important }
        button { position:absolute; display:grid; place-items:center; box-sizing:border-box; width:${size}px; height:${size}px;
            padding:0; border:1px solid #ffffff40; border-radius:7px; background:#101318ba; color:white;
            box-shadow:0 1px 3px #0004; pointer-events:auto; cursor:pointer }
        button:hover { background:#101318ee }
        button:focus-visible { outline:2px solid white; outline-offset:2px; box-shadow:0 0 0 5px #15181c }
        svg { pointer-events:none }
    `)
    root.adoptedStyleSheets = [sheet]
    const button = document.createElement('button')
    button.type = 'button'
    root.append(button)
    let hovered: HTMLVideoElement | null = null
    let current: HTMLVideoElement | null = null
    let pending = false
    let frame = 0
    let timer = 0
    const changes = new MutationObserver(schedule)
    const sizes = new ResizeObserver(schedule)

    const visible = (element: Element) => element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    function eligible(video: HTMLVideoElement) {
        // Chromium retargets focus from its top-layer overflow menu to the video, outside :focus-within.
        if (video.controls && document.activeElement === video && !video.matches(':focus-within')) return false
        return !document.hidden && !document.fullscreenElement && document.pictureInPictureEnabled
            && video.isConnected && !video.disablePictureInPicture && !video.error && video.readyState >= video.HAVE_METADATA
            && video.videoWidth > 0 && video.videoHeight > 0 && visible(video)
            && !video.closest('[hidden], [inert], [aria-hidden="true"]')
    }

    // Some players receive every click on a transparent surface over the video. Only
    // treat wide, unpainted layout boxes as empty space. Their controls still count.
    function playerSurface(element: Element, rect: DOMRect, box: DOMRect) {
        if (Math.abs(rect.left - box.left) > 2 || Math.abs(rect.right - box.right) > 2
            || !element.matches('div,span') || element.matches('[role],[tabindex],[contenteditable],[title]')
            || element.childNodes.length > 80 || Array.from(element.childNodes).some(n => n.nodeType === 3 && n.textContent?.trim())) return false
        const style = getComputedStyle(element)
        return style.backgroundImage === 'none' && style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.boxShadow === 'none'
            && style.borderStyle === 'none' && getComputedStyle(element, '::before').content === 'none'
            && getComputedStyle(element, '::after').content === 'none'
    }

    // Hit testing misses pointer-transparent badges, and a small control can fall between probes.
    // Inspect nearby player layers only, with a hard bound even for feed-sized containers.
    function playerLayers(video: HTMLVideoElement, box: DOMRect) {
        const layers: DOMRect[] = []
        const surfaces = new Set<Element>()
        let remaining = 80
        function visit(parent: Element, skip?: Element) {
            for (const child of parent.children) {
                if (--remaining < 0) return
                if (child === skip || child === host) continue
                const rect = child.getBoundingClientRect()
                if (!rect.width || !rect.height) { visit(child); continue }
                if (rect.right < box.right - 144 || rect.left > box.right || rect.bottom < box.top || rect.top > box.top + 132) continue
                if (!visible(child)) continue
                if (parent !== document.body && playerSurface(child, rect, box)) {
                    surfaces.add(child)
                    visit(child)
                } else layers.push(rect)
            }
        }
        for (let node: Element = video; node.parentElement && remaining > 0; node = node.parentElement) {
            visit(node.parentElement, node)
            if (node.parentElement === document.body) break
        }
        return { layers, surfaces }
    }

    const slots = [[0, 0], [42, 0], [0, 42], [42, 42], [84, 0], [0, 84]]
    let lastSlot = slots[0]
    function position(video: HTMLVideoElement) {
        const box = video.getBoundingClientRect()
        if (box.width < 160 || box.height < 112) return null
        const { layers, surfaces } = playerLayers(video, box)
        const clear = (x: number, y: number) => document.elementsFromPoint(x, y).find(el => el !== host && !surfaces.has(el)) === video
        // Entering our host can dismiss the player's :hover controls. Keep the target still if it's safe.
        const pinned = current === video && button.matches(':hover, :focus-visible')
        for (const slot of pinned ? [lastSlot, ...slots] : slots) {
            const [dx, dy] = slot
            const x = Math.floor(box.right - 12 - size - dx)
            const y = Math.ceil(box.top + 12 + dy)
            if (x < box.left + box.width / 2 || y + size > box.top + box.height / 2
                || (video.controls && y + size > box.bottom - 84)) continue
            if (layers.some(r => r.left < x + size + 5 && r.right > x - 5 && r.top < y + size + 5 && r.bottom > y - 5)) continue
            if (clear(x - 4, y - 4) && clear(x + size + 4, y - 4) && clear(x + size / 2, y + size / 2)
                && clear(x - 4, y + size + 4) && clear(x + size + 4, y + size + 4)) return { x, y, slot }
        }
        return null
    }

    function hide() {
        current = null
        host.remove()
    }
    function update() {
        cancelAnimationFrame(frame)
        frame = 0
        clearTimeout(timer)
        const video = button.matches(':focus-visible') ? current : hovered
        if (!video?.isConnected || document.hidden) { clear(); return }
        // Backstop for CSS-only movement and overlays outside the player. Only while hovered/focused.
        timer = window.setTimeout(update, 350)
        const point = eligible(video) && position(video)
        if (!point) { hide(); return }
        current = video
        lastSlot = point.slot
        const returning = document.pictureInPictureElement === video
        const label = returning ? 'Return video to tab' : 'Enter picture-in-picture'
        if (button.title !== label) {
            button.title = label
            button.setAttribute('aria-label', label)
            button.innerHTML = icons[returning ? 1 : 0]
        }
        button.style.left = `${point.x}px`
        button.style.top = `${point.y}px`
        if (!host.isConnected) document.documentElement.append(host)
        // A transformed document root can move even a fixed-position host.
        const actual = button.getBoundingClientRect()
        if (Math.abs(actual.x - point.x) > 1 || Math.abs(actual.y - point.y) > 1) hide()
    }
    function schedule() {
        if (!frame && (hovered || current)) frame = requestAnimationFrame(update)
    }
    function track(event: PointerEvent) {
        if (!event.isTrusted || event.pointerType === 'touch') return
        const target = event.target
        let video = target === host ? current : target instanceof HTMLVideoElement ? target : null
        if (!video && target instanceof Element && target.matches('div,span')) {
            // Never scan a feed on mousemove. Resolve the stack only when entering a new layer.
            if (event.type === 'pointermove') return
            const stack = document.elementsFromPoint(event.clientX, event.clientY)
            const candidate = stack.find(el => el instanceof HTMLVideoElement)
            if (candidate instanceof HTMLVideoElement) {
                const { surfaces } = playerLayers(candidate, candidate.getBoundingClientRect())
                if (stack.find(el => !surfaces.has(el)) === candidate) video = candidate
            }
        }
        if (hovered === video) return
        hovered = video
        changes.disconnect()
        sizes.disconnect()
        if (!video) { update(); return }
        sizes.observe(video)
        const player = video.parentElement
        changes.observe(player && player !== document.body ? player : video, {
            childList: true, subtree: true, attributes: true,
            attributeFilter: ['style', 'class', 'hidden', 'inert', 'aria-hidden', 'disablepictureinpicture', 'controls']
        })
        schedule()
    }
    function clear() {
        changes.disconnect()
        sizes.disconnect()
        hovered = null
        cancelAnimationFrame(frame)
        frame = 0
        clearTimeout(timer)
        hide()
    }
    function dispose() {
        events.abort()
        clear()
        delete world.__zyraVideoPip
    }

    button.addEventListener('click', async event => {
        event.stopPropagation()
        const video = current
        if (!event.isTrusted || !navigator.userActivation.isActive || pending || !video || !eligible(video)) return
        const point = position(video)
        const actual = button.getBoundingClientRect()
        if (!point || Math.abs(actual.x - point.x) > 1 || Math.abs(actual.y - point.y) > 1) { update(); return }
        pending = true
        try {
            if (document.pictureInPictureElement === video) await document.exitPictureInPicture()
            else await video.requestPictureInPicture()
        } catch (error) {
            // Some embedders expose the API but cannot create a native window. Never retry a gesture.
            if (error instanceof DOMException && error.name === 'NotSupportedError') dispose()
            else clear()
        } finally {
            pending = false
            schedule()
        }
    }, listen)
    button.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
    }, listen)
    button.addEventListener('blur', schedule, listen)
    window.addEventListener('pointerover', track, listen)
    window.addEventListener('pointermove', track, listen)
    window.addEventListener('pointerout', event => { if (!event.relatedTarget) clear() }, listen)
    window.addEventListener('pointercancel', clear, listen)
    window.addEventListener('blur', clear, { signal: events.signal })
    document.addEventListener('visibilitychange', clear, listen)
    for (const type of ['scroll', 'resize', 'loadedmetadata', 'emptied', 'enterpictureinpicture', 'leavepictureinpicture', 'fullscreenchange', 'focusin', 'focusout']) {
        window.addEventListener(type, schedule, listen)
    }
    window.addEventListener('pagehide', event => event.persisted ? clear() : dispose(), listen)
    world.__zyraVideoPip = { dispose }
}
