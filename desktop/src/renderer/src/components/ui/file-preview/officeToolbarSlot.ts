import { createContext } from 'react'

// The body owns the Office session; each viewer has its own header target.
export const OfficeToolbarSlot = createContext<HTMLDivElement | null>(null)
