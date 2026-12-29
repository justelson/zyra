import { useEffect, useState, type CSSProperties } from 'react'
import type { ChatWallpaper } from '@shared/chat-wallpaper'
import { getChatWallpaper } from './chat-wallpaper-assets'

export function useChatWallpaperResource(value: ChatWallpaper | undefined) {
    const asset = value?.asset
    const [loaded, setLoaded] = useState<{ id: string; url: string | null } | null>(null)
    useEffect(() => {
        if (!asset) return
        let live = true, url = ''
        void getChatWallpaper(asset).then(blob => {
            if (!live) return
            if (blob) url = URL.createObjectURL(blob)
            setLoaded({ id: asset, url: url || null })
        }).catch(() => { if (live) setLoaded({ id: asset, url: null }) })
        return () => { live = false; if (url) URL.revokeObjectURL(url); setLoaded(null) }
    }, [asset])
    if (!value || !loaded || loaded.id !== asset) return { missing: false, style: undefined }
    if (!loaded.url) return { missing: true, style: undefined }
    return { missing: false, style: { opacity: (value.opacity ?? 100) / 100, backgroundImage: `url("${loaded.url}")`, backgroundSize: value.fit, backgroundPosition: `${value.x}% ${value.y}%`, backgroundRepeat: 'no-repeat' } satisfies CSSProperties }
}

export function useChatWallpaper(value: ChatWallpaper | undefined) {
    return useChatWallpaperResource(value).style
}
