import { createContext, useContext } from 'react'

export type MarkdownEditing = {
    draft: string
    onChange: (next: string) => void
}

const MarkdownEditingContext = createContext<MarkdownEditing | null>(null)
export const MarkdownEditingProvider = MarkdownEditingContext.Provider
export const useMarkdownEditing = () => useContext(MarkdownEditingContext)
