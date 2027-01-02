import { useLayoutEffect, useRef } from 'react'
import type { ExtensionPrompt } from '@shared/browser-extensions'
import './extension-review.css'

function Access({ title, items }: { title: string; items?: string[] }) {
    if (!items?.length) return null
    return <section><strong>{title}</strong><ul>{items.map((item, i) => <li key={i}><bdi>{item}</bdi></li>)}</ul></section>
}

export function ExtensionReview({ prompt, respond }: { prompt: ExtensionPrompt; respond: (approved: boolean) => void }) {
    const extension = prompt.extension
    const cancel = useRef<HTMLButtonElement>(null)
    const settled = useRef(false)
    function finish(approved: boolean) {
        if (settled.current) return
        settled.current = true
        respond(approved)
    }
    useLayoutEffect(() => {
        const previous = cancel.current?.ownerDocument.activeElement as HTMLElement | null
        cancel.current?.focus()
        return () => previous?.focus()
    }, [])
    return <div className="extension-review-shade" onClick={event => { if (event.target === event.currentTarget) finish(false) }}>
        <div role="dialog" aria-modal="true" aria-labelledby="extension-title" className="extension-review" onKeyDown={event => {
            event.stopPropagation()
            if (event.key === 'Escape') finish(false)
            if (event.key !== 'Tab') return
            const elements = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button,[tabindex="0"]'))
            const index = elements.indexOf(event.target as HTMLElement)
            event.preventDefault()
            elements[(index + (event.shiftKey ? -1 : 1) + elements.length) % elements.length].focus()
        }}>
            <header><strong id="extension-title">{extension ? 'Review extension' : 'Extension not installed'}</strong><div>Zyra Browser · <bdi>{prompt.profileName || 'Local'}</bdi> profile</div></header>
            <div className="extension-review-content" tabIndex={0}>
                {extension ? <>
                    <strong><bdi>{extension.name}</bdi> · v<bdi>{extension.version}</bdi></strong>
                    <div>{extension.folder ? <>Unpacked folder · <bdi>{extension.folder}</bdi></> : <>Chrome Web Store · <bdi>{extension.id}</bdi></>}</div>
                    <Access title="Unavailable in Zyra" items={extension.warnings} />
                    {extension.previousVersion && <Access title={`Changes since v${extension.previousVersion}`} items={extension.newAccess?.length ? extension.newAccess : ['No new access declared.']} />}
                    <Access title="Requested access" items={extension.requiredAccess?.length ? extension.requiredAccess : ['No required permissions or page scripts declared.']} />
                    <Access title="Optional access" items={extension.optionalAccess} />
                    <p>Only add extensions you trust. Some Chrome features may not work.</p>
                </> : <div role="alert"><bdi>{prompt.error}</bdi><p>Try again from the Store listing.</p></div>}
            </div>
            <footer>
                <button type="button" data-native-overlay-autofocus ref={cancel} onClick={() => finish(false)}>{extension ? 'Cancel' : 'Close'}</button>
                {extension && <button type="button" onClick={() => finish(true)}>{extension.previousVersion ? 'Update' : 'Add to Zyra'}</button>}
            </footer>
        </div>
    </div>
}
