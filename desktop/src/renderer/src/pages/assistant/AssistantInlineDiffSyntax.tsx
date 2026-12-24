import { memo } from 'react'
import { SyntaxHighlighter } from '@/components/ui/markdown/codeLanguages'
import createSyntaxElement from 'react-syntax-highlighter/dist/esm/create-element'
import oneDark from 'react-syntax-highlighter/dist/esm/styles/prism/one-dark'
import oneLight from 'react-syntax-highlighter/dist/esm/styles/prism/one-light'
import { cn } from '@/lib/utils'
import { useMarkdownVisualTheme } from '@/components/ui/markdown/markdownTheme'
import type { InlineDiffLine } from './AssistantInlineDiffPreview'

function createSyntaxTheme(theme: typeof oneDark) {
    return Object.fromEntries(
        Object.entries(theme).map(([selector, style]) => [selector, {
            ...(style as Record<string, unknown>),
            background: 'transparent',
            backgroundColor: 'transparent',
            fontFamily: 'inherit',
            textShadow: 'none'
        }])
    )
}

const syntaxThemes = {
    dark: createSyntaxTheme(oneDark),
    light: createSyntaxTheme(oneLight)
}

const rowToneClassName: Record<InlineDiffLine['kind'], string> = {
    context: 'bg-[var(--color-card)] text-sparkle-text',
    addition: 'bg-[color-mix(in_srgb,var(--status-success)_10%,var(--color-bg))] text-sparkle-text',
    deletion: 'bg-[color-mix(in_srgb,var(--status-danger)_10%,var(--color-bg))] text-sparkle-text',
    hunk: 'bg-[color-mix(in_srgb,var(--accent-primary)_10%,var(--color-bg))] text-sparkle-text-dark',
    notice: 'bg-[color-mix(in_srgb,var(--color-card)_82%,var(--color-bg))] text-sparkle-text-dark'
}

const languageByExtension: Record<string, string> = {
    bash: 'bash',
    cjs: 'javascript',
    css: 'css',
    htm: 'markup',
    html: 'markup',
    js: 'javascript',
    json: 'json',
    json5: 'json',
    jsonc: 'json',
    jsx: 'jsx',
    markdown: 'markdown',
    md: 'markdown',
    mdx: 'markdown',
    mjs: 'javascript',
    mts: 'typescript',
    py: 'python',
    python: 'python',
    scss: 'scss',
    sh: 'bash',
    ts: 'typescript',
    tsx: 'tsx',
    vue: 'markup',
    xml: 'markup',
    yaml: 'yaml',
    yml: 'yaml'
}

function resolveLanguage(filePath: string): string {
    const normalized = filePath.toLowerCase().split(/[?#]/, 1)[0]
    const extension = normalized.includes('.') ? normalized.slice(normalized.lastIndexOf('.') + 1) : ''
    return languageByExtension[extension] || 'text'
}

function getSyntaxSource(line: InlineDiffLine): string {
    if (line.kind === 'hunk' || line.kind === 'notice') return line.text
    return line.text.length > 0 ? line.text.slice(1) : ''
}

function getDiffMarker(line: InlineDiffLine): string {
    if (line.kind === 'addition') return '+'
    if (line.kind === 'deletion') return '-'
    if (line.kind === 'context') return ' '
    return ''
}

function withoutTrailingNewline<T extends { value?: string | number; children?: T[] }>(node: T): T {
    if (typeof node.value === 'string' && node.value.endsWith('\n')) {
        return { ...node, value: node.value.slice(0, -1) }
    }
    if (!node.children?.length) return node

    const children = [...node.children]
    children[children.length - 1] = withoutTrailingNewline(children[children.length - 1])
    return { ...node, children }
}

export const AssistantInlineDiffSyntax = memo(function AssistantInlineDiffSyntax({
    lines,
    displayPath
}: {
    lines: InlineDiffLine[]
    displayPath: string
}) {
    const visualTheme = useMarkdownVisualTheme()
    const source = lines.map(getSyntaxSource).join('\n')

    return (
        <SyntaxHighlighter
            language={resolveLanguage(displayPath)}
            style={syntaxThemes[visualTheme]}
            PreTag="div"
            CodeTag="div"
            customStyle={{
                margin: 0,
                padding: 0,
                minWidth: '100%',
                width: 'max-content',
                background: 'transparent',
                fontFamily: 'inherit',
                fontSize: 'inherit',
                lineHeight: 'inherit',
                textShadow: 'none'
            }}
            codeTagProps={{ style: { display: 'block', fontFamily: 'inherit', textShadow: 'none' } }}
            renderer={({ rows, stylesheet, useInlineStyles }) => (
                <>
                    {lines.map((line, index) => {
                        const syntaxRow = rows[index]
                        return (
                            <div
                                key={index}
                                className={cn('grid min-h-5 grid-cols-[3.25rem_3.25rem_minmax(max-content,1fr)]', rowToneClassName[line.kind])}
                            >
                                <span className="select-none border-r border-white/[0.05] bg-black/10 pr-2 text-right text-sparkle-text-muted tabular-nums">
                                    {line.oldLine ?? ''}
                                </span>
                                <span className="select-none border-r border-white/[0.06] bg-black/10 pr-2 text-right text-sparkle-text-muted tabular-nums">
                                    {line.newLine ?? ''}
                                </span>
                                <span className="whitespace-pre px-2">
                                    <span className={cn(
                                        'inline-block w-[1ch] select-none',
                                        line.kind === 'addition' && 'text-[var(--status-success)]',
                                        line.kind === 'deletion' && 'text-[var(--status-danger)]'
                                    )}>{getDiffMarker(line)}</span>
                                    {syntaxRow
                                        ? createSyntaxElement({
                                            node: withoutTrailingNewline(syntaxRow),
                                            stylesheet,
                                            useInlineStyles,
                                            key: `syntax-${index}`
                                        })
                                        : getSyntaxSource(line)}
                                </span>
                            </div>
                        )
                    })}
                </>
            )}
        >
            {source}
        </SyntaxHighlighter>
    )
})
