import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import MarkdownRenderer, { prepareMarkdownRender, type MarkdownMediaMode } from '@/components/ui/MarkdownRenderer'
import { VisualizationMessage } from '@/components/ui/visualization/VisualizationMessage'
import { useStreamingMarkdownContent } from './useStreamingMarkdownContent'
import { useResponseTextDisplay } from '@/lib/assistant/use-response-text-display'
import {
    TIMELINE_TEXT_LINE_HEIGHT,
    USER_MESSAGE_COLLAPSED_LINE_COUNT
} from './assistant-timeline-text-metrics'

type StreamingAssistantTextProps = {
    content: string
    className?: string
}

type AssistantMarkdownInteractionProps = {
    turnId?: string | null
    timestamp?: ReactNode
    renderFooter?: (showTimestamp: boolean) => ReactNode
    onInternalLinkClick?: (href: string) => Promise<boolean | void> | boolean | void
    onLinkNotice?: (message: string, tone: 'info' | 'error') => void
    mediaMode?: MarkdownMediaMode
}

type StreamingAssistantMarkdownProps = AssistantMarkdownInteractionProps & {
    content: string
    filePath?: string
    className?: string
    cacheKey: string
    fadeStreamingText?: boolean
}

type CompletedAssistantMarkdownProps = AssistantMarkdownInteractionProps & {
    content: string
    filePath?: string
    className?: string
    cacheKey: string
    deferInitialRender?: boolean
}

type CollapsibleUserMessageBodyProps = {
    content: string
}

export const StreamingAssistantText = memo(function StreamingAssistantText({
    content,
    className
}: StreamingAssistantTextProps) {
    return (
        <div className={className || 'whitespace-pre-wrap break-words text-[13px] leading-6 text-sparkle-text [overflow-wrap:anywhere]'}>
            {content || ' '}
        </div>
    )
})

/** Keep artifact children mounted when narration settles; only text rendering changes. */
export const AssistantMessageMarkdown = memo(function AssistantMessageMarkdown(props: StreamingAssistantMarkdownProps & { streaming: boolean; deferInitialRender?: boolean }) {
    return <VisualizationMessage content={props.content} streaming={props.streaming} timestamp={props.timestamp} renderFooter={props.renderFooter} renderMarkdown={(content, key) => props.streaming
        ? <StreamingAssistantMarkdownText {...props} content={content} cacheKey={key ? `${props.cacheKey}:${key}` : props.cacheKey}/>
        : <CompletedAssistantMarkdownText {...props} content={content} cacheKey={key ? `${props.cacheKey}:${key}` : props.cacheKey}/>}/>
})

export const StreamingAssistantMarkdown = memo(function StreamingAssistantMarkdown(props: StreamingAssistantMarkdownProps) {
    return <VisualizationMessage content={props.content} streaming timestamp={props.timestamp} renderFooter={props.renderFooter} renderMarkdown={(content, key) => <StreamingAssistantMarkdownText {...props} content={content} cacheKey={key ? `${props.cacheKey}:${key}` : props.cacheKey} />} />
})

const StreamingAssistantMarkdownText = memo(function StreamingAssistantMarkdownText({
    content,
    filePath,
    className,
    cacheKey,
    turnId,
    onInternalLinkClick,
    onLinkNotice,
    mediaMode,
    fadeStreamingText = false
}: StreamingAssistantMarkdownProps) {
    const renderedContent = useStreamingMarkdownContent(content, cacheKey)
    const displayRef = useResponseTextDisplay(turnId, Boolean(renderedContent.trim()))
    if (!renderedContent.trim()) return <StreamingAssistantText content=" " className={className} />

    return (
        <div ref={displayRef} data-assistant-streaming-markdown="true">
            <MarkdownRenderer
                content={renderedContent}
                filePath={filePath}
                className={className}
                cacheKey={cacheKey}
                transient
                deferCodeHighlighting
                fadeStreamingText={fadeStreamingText}
                onInternalLinkClick={onInternalLinkClick}
                onLinkNotice={onLinkNotice}
                mediaMode={mediaMode}
            />
        </div>
    )
})

export const CompletedAssistantMarkdown = memo(function CompletedAssistantMarkdown(props: CompletedAssistantMarkdownProps) {
    return <VisualizationMessage content={props.content} streaming={false} timestamp={props.timestamp} renderFooter={props.renderFooter} renderMarkdown={(content, key) => <CompletedAssistantMarkdownText {...props} content={content} cacheKey={key ? `${props.cacheKey}:${key}` : props.cacheKey} />} />
})

const CompletedAssistantMarkdownText = memo(function CompletedAssistantMarkdownText({
    content,
    filePath,
    className,
    cacheKey,
    turnId,
    deferInitialRender = false,
    onInternalLinkClick,
    onLinkNotice,
    mediaMode
}: CompletedAssistantMarkdownProps) {
    const [renderReady, setRenderReady] = useState(!deferInitialRender)
    const displayRef = useResponseTextDisplay(turnId, renderReady && Boolean(content.trim()))

    useEffect(() => {
        if (!deferInitialRender) {
            setRenderReady(true)
            return
        }

        let cancelled = false
        setRenderReady(false)
        const prepare = () => {
            prepareMarkdownRender({ content, filePath, cacheKey, mediaMode, deferCodeHighlighting: true })
            if (!cancelled) setRenderReady(true)
        }
        if (typeof window.requestIdleCallback === 'function') {
            const idleId = window.requestIdleCallback(prepare, { timeout: 180 })
            return () => {
                cancelled = true
                window.cancelIdleCallback(idleId)
            }
        }
        const timeoutId = window.setTimeout(prepare, 0)
        return () => {
            cancelled = true
            window.clearTimeout(timeoutId)
        }
    }, [cacheKey, content, deferInitialRender, filePath, mediaMode])

    if (!renderReady) {
        return (
            <StreamingAssistantMarkdown
                content={content}
                filePath={filePath}
                className={className}
                cacheKey={`${cacheKey}:handoff`}
                turnId={turnId}
                onInternalLinkClick={onInternalLinkClick}
                onLinkNotice={onLinkNotice}
                mediaMode={mediaMode}
            />
        )
    }

    return (
        <div ref={displayRef}><MarkdownRenderer
            content={content}
            filePath={filePath}
            cacheKey={cacheKey}
            deferCodeHighlighting
            onInternalLinkClick={onInternalLinkClick}
            onLinkNotice={onLinkNotice}
            className={className}
            mediaMode={mediaMode}
        /></div>
    )
})

export const CollapsibleUserMessageBody = memo(function CollapsibleUserMessageBody({
    content
}: CollapsibleUserMessageBodyProps) {
    const renderedBodyRef = useRef<HTMLDivElement | null>(null)
    const [renderedBodyHeight, setRenderedBodyHeight] = useState(0)
    const [showFullUserBody, setShowFullUserBody] = useState(false)
    const collapsedUserBodyMaxHeight = USER_MESSAGE_COLLAPSED_LINE_COUNT * TIMELINE_TEXT_LINE_HEIGHT

    useLayoutEffect(() => {
        const node = renderedBodyRef.current
        if (!node) return
        setShowFullUserBody(false)

        // Clamp from the first layout. The inner Markdown body is never clipped
        // itself, so the observer sees its full height on edits and reflow.
        // Short messages stay at zero and need no second render or width read.
        const measure = (height: number) =>
            setRenderedBodyHeight(height > collapsedUserBodyMaxHeight + 1 ? Math.ceil(height) : 0)
        if (typeof ResizeObserver === 'undefined') {
            measure(node.getBoundingClientRect().height)
            return
        }
        const observer = new ResizeObserver(([entry]) => {
            if (entry) measure(entry.contentRect.height)
        })
        observer.observe(node)
        return () => observer.disconnect()
    }, [content, collapsedUserBodyMaxHeight])

    const shouldCollapseUserBody = renderedBodyHeight > collapsedUserBodyMaxHeight
    const expanded = shouldCollapseUserBody && showFullUserBody

    return (
        <div>
            <div
                className="motion-reduce:transition-none"
                style={{
                    maxHeight: expanded ? renderedBodyHeight : collapsedUserBodyMaxHeight,
                    overflow: 'clip',
                    transition: shouldCollapseUserBody ? 'max-height 240ms cubic-bezier(0.16, 1, 0.3, 1)' : undefined
                }}
            >
                <div ref={renderedBodyRef}>
                    <MarkdownRenderer
                        content={content}
                        skillReferenceChips
                        className="text-[13px] leading-6 text-sparkle-text [overflow-wrap:anywhere] [&_h1]:text-sparkle-text [&_h2]:text-sparkle-text [&_h3]:text-sparkle-text [&_li]:whitespace-pre-wrap [&_li]:leading-6 [&_li]:text-sparkle-text [&_p]:whitespace-pre-wrap [&_p]:leading-6 [&_p]:text-sparkle-text"
                    />
                </div>
            </div>
            {shouldCollapseUserBody ? (
                <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setShowFullUserBody((current) => !current)}
                    className="mt-2 text-[12px] text-sparkle-text-muted transition-colors hover:text-sparkle-text"
                >
                    {showFullUserBody ? 'Show less' : 'Show more'}
                </button>
            ) : null}
        </div>
    )
})
