// Loading="lazy" alone eagerly requests our whole virtual window, including cards
// that last only a frame. Once sent, native shell jobs can outlive their cards.
const LIMIT = 6
const SETTLE_MS = 85
const FAST_SCROLL_PX_PER_MS = 2.5

export function createGridThumbnailQueue() {
    const waiting = new Map<HTMLImageElement, string>()
    let active = 0
    let timer: number | undefined
    let resumeAt = 0
    let lastTop = 0
    let lastTime = -Infinity

    function schedule() {
        if (timer !== undefined || active >= LIMIT || !waiting.size) return
        timer = window.setTimeout(pump, Math.max(0, resumeAt - performance.now()))
    }

    function start(image: HTMLImageElement, source: string) {
        waiting.delete(image)
        active++
        // A detached lazy image may never dispatch an event. Don't let it block
        // a slot indefinitely, or release it immediately and flood the host.
        const timeout = window.setTimeout(finish, 5000)
        function finish() {
            window.clearTimeout(timeout)
            image.removeEventListener('load', finish)
            image.removeEventListener('error', finish)
            active--
            schedule()
        }
        image.addEventListener('load', finish)
        image.addEventListener('error', finish)
        image.src = source
    }

    function pump() {
        timer = undefined
        if (performance.now() < resumeAt) return schedule()
        // Read geometry in a single batch before starting requests. Visible
        // cards take priority over the one overscan row in either direction.
        const visible: HTMLImageElement[] = []
        const extra: HTMLImageElement[] = []
        let bounds: DOMRect | undefined
        for (const image of waiting.keys()) {
            if (!image.isConnected) { waiting.delete(image); continue }
            bounds ??= image.closest('[role="grid"]')?.getBoundingClientRect()
            const rect = image.parentElement!.getBoundingClientRect()
            if (!rect.width || !rect.height) continue
            if (bounds && (rect.bottom <= bounds.top || rect.top >= bounds.bottom)) extra.push(image)
            else visible.push(image)
            if (visible.length >= LIMIT - active) break
        }
        for (const image of [...visible, ...extra]) {
            if (active >= LIMIT) break
            start(image, waiting.get(image)!)
        }
    }

    return {
        attach(image: HTMLImageElement, source: string) {
            waiting.set(image, source)
            schedule()
            return () => {
                waiting.delete(image)
                if (!waiting.size && timer !== undefined) {
                    window.clearTimeout(timer)
                    timer = undefined
                }
            }
        },
        scroll(top: number) {
            const now = performance.now()
            const distance = Math.abs(top - lastTop)
            if (distance >= 100 || distance > Math.max(1, now - lastTime) * FAST_SCROLL_PX_PER_MS) resumeAt = now + SETTLE_MS
            lastTop = top
            lastTime = now
            schedule()
        },
        wake: schedule
    }
}
