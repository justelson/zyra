export function newChatDefaults(root: string): Record<string, unknown>
export function readComposerDefault(root: string, key: string): string | boolean | undefined
export function readComposerDefaults(root: string): Record<string, unknown>
export function writeComposerDefaults(root: string, patch: Record<string, unknown>): void
export function watchComposerDefaults(root: string, onChange: () => void): () => void
