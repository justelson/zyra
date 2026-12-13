import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import { useAssistantStoreSelector } from '@/lib/assistant/store'
import { isElectronRendererRuntime } from '@/lib/browser-file-url'
import appIcon from '../../../../../resources/icons/128x128.png'
import { isChatLaunch } from './chat-launch'

export function AppBootSplash() {
    return <div className="zyra-boot" role="status" aria-label="Opening Zyra">
        <img src={appIcon} width={60} height={60} alt="" draggable={false} />
        <span>Zyra</span>
    </div>
}

const BootPending = createContext<((pending: boolean) => void) | null>(null)

// Inside Assistant's Suspense boundary: the workspace has a real thread and the
// lazy page has committed. Reveal both it and the title bar in this same paint.
export function BootContentReady() {
    const setPending = useContext(BootPending)
    useLayoutEffect(() => { setPending?.(false) }, [setPending])
    return null
}

export function DesktopBoot({ children }: { children: ReactNode }) {
    const { pathname } = useLocation()
    const [pending, setPending] = useState(() => isElectronRendererRuntime() && isChatLaunch(pathname))
    const failed = useAssistantStoreSelector(state => pending && Boolean(state.error))
    const showSplash = pending && !failed && isChatLaunch(pathname)
    // Never cover a retry action or bring the splash back on later navigation.
    useLayoutEffect(() => { if (pending && !showSplash) setPending(false) }, [pending, showSplash])
    return <BootPending.Provider value={pending ? setPending : null}>
        {showSplash && <AppBootSplash />}
        <div className="contents" inert={showSplash}>{children}</div>
    </BootPending.Provider>
}
