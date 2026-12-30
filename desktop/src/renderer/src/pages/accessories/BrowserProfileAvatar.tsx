import { Cat, Leaf, Moon } from 'lucide-react'
import { avatarSize, type BrowserAvatar, type BrowserProfile } from '@shared/accessories'

export const icons = { cat: Cat, leaf: Leaf, moon: Moon }

export async function readAvatar(file: File): Promise<BrowserAvatar> {
    if (!file.size || file.size > 4 * 1024 ** 2 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
        throw new Error('Choose a PNG, JPEG or WebP up to 4 MB.')
    }
    const bitmap = await createImageBitmap(file).catch(() => { throw new Error('Could not read this picture.') })
    try {
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = avatarSize
        const ctx = canvas.getContext('2d')!
        const { width, height } = bitmap
        const size = Math.min(width, height)
        ctx.drawImage(bitmap, (width-size)/2, (height-size)/2, size, size, 0, 0, avatarSize, avatarSize)
        const pixels = ctx.getImageData(0, 0, avatarSize, avatarSize).data
        return `rgba:${btoa(String.fromCharCode(...pixels))}`
    } finally { bitmap.close() }
}

export function BrowserProfileAvatar({ profile }: { profile: BrowserProfile }) {
    const avatar = profile.avatar
    if (avatar?.startsWith('rgba:')) return <canvas className="h-full w-full rounded-full" width={avatarSize} height={avatarSize} ref={node => {
        if (!node) return
        const pixels = Uint8ClampedArray.from(atob(avatar.slice(5)), c => c.charCodeAt(0))
        node.getContext('2d')?.putImageData(new ImageData(pixels, avatarSize), 0, 0)
    }}/>
    if (avatar && avatar in icons) {
        const Icon = icons[avatar as keyof typeof icons]
        return <Icon size={16}/>
    }
    return <>{Array.from(profile.name)[0]?.toUpperCase()}</>
}
