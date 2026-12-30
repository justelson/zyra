import { randomUUID } from 'node:crypto'
import { chromeWebStoreIdFromUrl, type WebStoreInstallPresentation, type WebStoreInstallState } from '../shared/browser-web-store'
import type { BrowserExtensionRecord } from '../shared/browser-extensions'

type InstallTarget = { url: string; document: number; available: boolean; owner?: object; active?: boolean }
type Installer = {
    inspectWebStore(id: string): Promise<BrowserExtensionRecord>
    approveWebStore(id: string, valid: () => boolean): Promise<BrowserExtensionRecord>
    discardWebStore(id: string): Promise<void>
}
type Options = {
    current(): InstallTarget
    installer: Installer
    present(value: WebStoreInstallPresentation | null): Promise<void>
    confirm(extension: BrowserExtensionRecord, valid: () => boolean): Promise<boolean>
    reportError(message: string, valid: () => boolean): Promise<void>
}

/** No page IPC or filesystem authority. A single-use request belongs to one exact listing/document. */
export class BrowserWebStoreInstall {
    private offer?: { owner?: object; url: string; id: string; document: number; requestUrl: string; state: WebStoreInstallState }
    private busy = false
    constructor(private readonly options: Options) {}

    invalidate() { this.offer = undefined }

    checkOwner() {
        if (!this.offer) return
        const target = this.options.current()
        if (this.offer.owner !== target.owner) this.invalidate()
        else if (target.active === false && this.busy && this.offer.state !== 'ready') {
            // Replace the consumed offer, so a quick switch back cannot resurrect a decision.
            this.invalidate()
            void this.refresh().catch(() => undefined)
        }
    }

    async requestActive() {
        if (!this.offer || this.busy || this.options.current().active === false || !['ready', 'error'].includes(this.offer.state)) return false
        await this.request(this.offer.requestUrl)
        return true
    }

    async refresh(): Promise<void> {
        const target = this.options.current()
        const id = target.available ? chromeWebStoreIdFromUrl(target.url) : null
        if (!id) { this.offer = undefined; await this.options.present(null); return }
        if (this.offer?.id !== id || this.offer.document !== target.document || this.offer.owner !== target.owner || this.offer.url !== target.url) {
            this.offer = { id, owner: target.owner, url: target.url, document: target.document, requestUrl: `zyra-extension://install/${id}?request=${randomUUID()}`, state: 'ready' }
        }
        await this.options.present(this.presentation(this.offer))
    }

    private presentation({ id, requestUrl, state }: WebStoreInstallPresentation) {
        return { id, requestUrl, state }
    }

    async request(url: string): Promise<void> {
        const offer = this.offer
        const ownsDocument = () => {
            const current = this.options.current()
            return current.available && current.active !== false && current.owner === offer?.owner && current.url === offer?.url && this.offer === offer && current.document === offer?.document && chromeWebStoreIdFromUrl(current.url) === offer?.id
        }
        if (!offer || this.busy || url !== offer.requestUrl || !ownsDocument() || !['ready', 'error'].includes(offer.state)) return
        this.busy = true
        // Consume the request before any asynchronous work. Retrying gets a fresh token.
        offer.requestUrl = `zyra-extension://install/${offer.id}?request=${randomUUID()}`
        let pending: string | undefined
        const present = async (state: WebStoreInstallState) => {
            offer.state = state
            if (ownsDocument()) await this.options.present(this.presentation(offer))
        }
        try {
            await present('downloading')
            if (!ownsDocument()) return
            const review = await this.options.installer.inspectWebStore(offer.id)
            pending = review.reviewId
            if (!pending || review.id !== offer.id) throw new Error('Invalid extension review.')
            if (!ownsDocument()) return
            await present('reviewing')
            if (!ownsDocument()) return
            const approved = await this.options.confirm(review, ownsDocument)
            if (!ownsDocument()) return
            if (!approved) { await present('ready'); return }
            await this.options.installer.approveWebStore(pending, ownsDocument)
            pending = undefined
            await present('installed')
        } catch (error) {
            await present('error')
            if (ownsDocument()) await this.options.reportError(error instanceof Error ? error.message : 'The extension could not be installed.', ownsDocument)
        } finally {
            if (pending) await this.options.installer.discardWebStore(pending).catch(() => undefined)
            this.busy = false
        }
    }
}
