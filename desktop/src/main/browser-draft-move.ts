import { randomUUID } from 'node:crypto'
import type { IpcMainEvent, WebFrameMain } from 'electron'
import { BROWSER_VIEW_IPC, type BrowserDraftTarget, type BrowserTabDraft } from '../shared/browser-view'

/** Lives only on the pending native-view transfer. No per-keystroke IPC or persistent draft cache. */
export class BrowserDraftMove {
    private token: string | undefined = randomUUID()
    private draft?: BrowserTabDraft
    private timer?: ReturnType<typeof setTimeout>

    constructor(private source: WebFrameMain, private destination: WebFrameMain, private resume: () => void) {}

    collect(target: BrowserDraftTarget) {
        // A closed or unmounted source cannot answer. Never retain a request for its replacement.
        this.timer = setTimeout(() => { this.dispose(); this.resume() }, 750)
        try { this.source.send(BROWSER_VIEW_IPC.readDraft, this.token, target) }
        catch { this.dispose(); this.resume() }
    }

    reply(event: IpcMainEvent, token: string, input: BrowserTabDraft | null) {
        if (!this.token || token !== this.token || event.senderFrame !== this.source || event.sender.mainFrame !== this.source) return
        this.dispose()
        if (input && [input.address, input.search].every(value => value === undefined || (typeof value === 'string' && value.length <= 65_536))) {
            this.draft = { address: input.address, search: input.search }
        }
        this.resume()
    }

    get waiting() { return !!this.token }

    deliver(frame: WebFrameMain, target: BrowserDraftTarget) {
        const draft = this.draft
        this.dispose()
        if (!draft || frame !== this.destination || frame.isDestroyed() || frame.detached) return
        try { frame.send(BROWSER_VIEW_IPC.moveDraft, target, draft) } catch { /* Never retry into a replacement document. */ }
    }

    dispose() {
        clearTimeout(this.timer)
        this.token = undefined
        this.draft = undefined
    }
}
