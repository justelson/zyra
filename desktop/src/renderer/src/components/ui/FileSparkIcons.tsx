type IconProps = { size?: number; className?: string }

// Tabler outline: file-text-spark and message-2-sparkle.
function Spark() {
    return <path d="M19 22.5a4.75 4.75 0 0 1 3.5 -3.5a4.75 4.75 0 0 1 -3.5 -3.5a4.75 4.75 0 0 1 -3.5 3.5a4.75 4.75 0 0 1 3.5 3.5"/>
}

export function FileTextSpark({ size = 16, className }: IconProps) {
    return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
        <path d="M14 3v4a1 1 0 0 0 1 1h4"/>
        <path d="M12 21h-5a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v3.5"/>
        <path d="M9 9h1"/><path d="M9 13h6"/><path d="M9 17h3"/>
        <Spark/>
    </svg>
}

export function Message2Sparkle({ size = 16, className }: IconProps) {
    return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className}>
        <path d="M8 9h8"/><path d="M8 13h6"/>
        <path d="M12 21l-3 -3h-3a3 3 0 0 1 -3 -3v-8a3 3 0 0 1 3 -3h12a3 3 0 0 1 3 3v5"/>
        <Spark/>
    </svg>
}
