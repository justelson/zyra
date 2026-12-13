import { useEffect, useState } from 'react'
import { getFileUrl } from '@/components/ui/file-preview/utils'

export function useAttachmentPath(reference: string) {
    const [resolved, setResolved] = useState<{ reference: string; path: string }>()
    const staged = reference.startsWith('clipboard://')
    useEffect(() => {
        if (!staged) return
        let stale = false
        void window.devscope.assistant.resolveClipboardAttachment({ reference }).then(result => {
            if (!stale) setResolved({ reference, path: result.success && result.path || '' })
        }).catch(() => { if (!stale) setResolved({ reference, path: '' }) })
        return () => { stale = true }
    }, [reference, staged])
    return staged ? (resolved?.reference === reference ? resolved.path : undefined) : reference
}

export function mediaTime(seconds: number) {
    if (!Number.isFinite(seconds) || seconds < 0) return ''
    return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`
}

// Measure every channel in each time bin so stereo cancellation cannot hide speech.
function waveformPath(buffer: AudioBuffer) {
    const bins = 96
    const peaks = new Float32Array(bins)
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        const samples = buffer.getChannelData(channel)
        for (let bin = 0; bin < bins; bin++) {
            const end = Math.floor(samples.length * (bin + 1) / bins)
            let peak = peaks[bin]
            for (let i = Math.floor(samples.length * bin / bins); i < end; i++) peak = Math.max(peak, Math.abs(samples[i]))
            peaks[bin] = peak
        }
    }
    const maximum = Math.max(0.001, ...peaks)
    // Mirror a single filled envelope. Horizontal tangents preserve peak heights
    // without overshooting into silent intervals between sounds.
    const edge = (sign: number) => {
        let d = 'M0 16'
        let y = 16
        for (let i = 0; i < bins; i++) {
            const next = Math.round((16 + sign * 14 * peaks[i] / maximum) * 100) / 100
            d += ` C${i} ${y} ${i} ${next} ${i + 0.5} ${next}`
            y = next
        }
        return `${d} L${bins} 16 Z`
    }
    return edge(-1) + edge(1)
}

const limit = 24 * 1024 * 1024
// Serialize the expensive part and keep only the contour in React, never decoded audio.
let decoding = Promise.resolve()
export function useAudioWaveform(path: string | undefined, size?: number) {
    const [wave, setWave] = useState<{ path: string; contour: string; duration: number }>()
    useEffect(() => {
        if (!path || (size && size > limit)) return
        const request = new AbortController()
        const { signal } = request
        decoding = decoding.then(async () => {
            if (signal.aborted) return
            let bytes: ArrayBuffer
            if (window.devscope.readBinaryFile) {
                const result = await window.devscope.readBinaryFile(path)
                if (!result.success) return
                bytes = result.data
            } else {
                const response = await fetch(getFileUrl(path), { signal })
                if (!response.ok || Number(response.headers.get('content-length')) > limit) return
                bytes = await response.arrayBuffer()
            }
            if (!bytes.byteLength || bytes.byteLength > limit || signal.aborted) return
            const buffer = await new OfflineAudioContext(1, 1, 16000).decodeAudioData(bytes)
            if (!signal.aborted) setWave({ path, contour: waveformPath(buffer), duration: buffer.duration })
        }).catch(() => { /* Keep the filename if decoding fails; never invent a waveform. */ })
        return () => request.abort()
    }, [path, size])
    return wave?.path === path ? wave : undefined
}
