import { createRoot } from 'react-dom/client'
import { ExtensionReview } from '../../src/renderer/src/components/ExtensionReview'
import { extensionAccess } from '../../src/main/browser-extension-access'

const root = createRoot(document.body)
const access = extensionAccess({ permissions: ['storage'], optional_permissions: ['proxy'], optional_host_permissions: ['https://optional.test/*'], content_scripts: [{ matches: ['https://www.youtube.com/*'], exclude_matches: ['https://www.youtube.com/exclude/*'] }] })
const extension = { name: 'Synthetic Looper – lange Übersetzung', version: '6.0.0', id: 'a'.repeat(32), enabled: false, path: '', permissions: ['storage'], hostPermissions: [], ...access }
const decisions: boolean[] = []
function render(mode: string) {
    root.render(<ExtensionReview key={mode} prompt={mode === 'error' ? { request: mode, error: 'Invalid package' } : { request: mode, extension: mode === 'narrow' ? { ...extension, name: extension.name.repeat(5) } : extension }} respond={approved => decisions.push(approved)} />)
}
Object.assign(window, { render, decisions })

import { ExtensionReviewHost } from '../../src/renderer/src/components/ExtensionReviewHost'
Object.assign(window, { listen: () => root.render(<ExtensionReviewHost />) })
