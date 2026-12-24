import { useLayoutEffect, useRef, type RefObject } from 'react'

const COMPOSER_PLACEMENT_MOTION_MS = 460
const COMPOSER_PLACEMENT_MOTION_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

type ComposerPlacement = 'bottom' | 'center'

function prefersReducedMotion(): boolean {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

export function useAssistantComposerPlacementMotion(
    paneRef: RefObject<HTMLDivElement | null> | undefined,
    placement: ComposerPlacement,
    ownerKey: string
): boolean {
    const previousOwnerRef = useRef(ownerKey)
    // New Chat goes from the outgoing owner to a local draft to a real ID.
    // Keep one uninterrupted motion across both changes, including the width.
    const animatePlacement = placement === 'center' || previousOwnerRef.current === ownerKey
    const previousPlacementRef = useRef<ComposerPlacement>(placement)
    const previousRectRef = useRef<DOMRect | null>(null)
    const animationRef = useRef<Animation | null>(null)

    useLayoutEffect(() => {
        const element = paneRef?.current
        previousOwnerRef.current = ownerKey
        if (!element) return
        const placementChanged = previousPlacementRef.current !== placement
        previousPlacementRef.current = placement
        // Opening history still goes straight to the docked position.
        if (!animatePlacement || placementChanged) {
            animationRef.current?.cancel()
            animationRef.current = null
        }

        // ResizeObserver keeps the origin current between transitions.
        // A normal thread switch doesn't need to flush layout to read it.
        const previousRect = previousRectRef.current
        if (!placementChanged && previousRect) return
        const nextRect = element.getBoundingClientRect()
        previousRectRef.current = nextRect
        if (!animatePlacement || !placementChanged || !previousRect || prefersReducedMotion()) return

        const deltaX = previousRect.left - nextRect.left
        const deltaY = previousRect.top - nextRect.top
        const scaleX = nextRect.width > 0 ? previousRect.width / nextRect.width : 1
        if (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) < 0.5 && Math.abs(scaleX - 1) < 0.002) return

        const animation = element.animate([
            {
                translate: `${deltaX}px ${deltaY}px`,
                scale: `${scaleX} 1`,
                transformOrigin: 'center center'
            },
            {
                translate: '0 0',
                scale: '1 1',
                transformOrigin: 'center center'
            }
        ], {
            duration: COMPOSER_PLACEMENT_MOTION_MS,
            easing: COMPOSER_PLACEMENT_MOTION_EASING
        })
        animationRef.current = animation
        const clear = () => {
            if (animationRef.current !== animation) return
            animationRef.current = null
            if (element.isConnected) previousRectRef.current = element.getBoundingClientRect()
        }
        animation.addEventListener('finish', clear, { once: true })
        animation.addEventListener('cancel', clear, { once: true })
    }, [animatePlacement, ownerKey, paneRef, placement])

    useLayoutEffect(() => {
        const element = paneRef?.current
        if (!element) return
        const measure = () => {
            if (!animationRef.current) previousRectRef.current = element.getBoundingClientRect()
        }
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
        observer?.observe(element)
        window.addEventListener('resize', measure)
        return () => {
            observer?.disconnect()
            window.removeEventListener('resize', measure)
            animationRef.current?.cancel()
            animationRef.current = null
            previousRectRef.current = null
        }
    }, [paneRef])
    return animatePlacement
}
