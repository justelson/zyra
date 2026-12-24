/// <reference types="vite/client" />

// The package types cover individual Prism grammars but omit their index.
declare module 'react-syntax-highlighter/dist/esm/languages/prism'

declare module '*.svg' {
    const src: string
    export default src
}

declare module '*.png' {
    const src: string
    export default src
}

declare module '*.ico' {
    const src: string
    export default src
}
