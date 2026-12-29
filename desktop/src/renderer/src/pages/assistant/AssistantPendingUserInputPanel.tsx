import {
    memo,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ClipboardEvent as ReactClipboardEvent,
    type KeyboardEvent as ReactKeyboardEvent,
} from 'react'
import { FileTextSpark } from '@/components/ui/FileSparkIcons'
import { getAssistantClipboardFiles } from './assistant-clipboard-files'
import AssistantAttachmentPreviewModal from './AssistantAttachmentPreviewModal'
import {
    buildTextAttachmentFromPaste,
    getContextFileMeta,
    isLargeTextPaste,
    toKbLabel,
} from './assistant-composer-utils'
import { ComposerAttachmentsShelf } from './AssistantComposerSections'
import { clearAssistantComposerSessionState } from './assistant-composer-session-state'
import { isAssistantUserInputAnswerComplete } from './assistant-pending-user-input'
import type {
    AssistantModelInfo,
    AssistantPendingUserInput,
    AssistantReasoningEffort,
    AssistantRuntimeMode,
    AssistantUserInputAnswer,
} from '@shared/assistant/contracts'
import { cn } from '@/lib/utils'
import { useSettings } from '@/lib/settings'
import { canDictate } from './assistant-voice-permissions'
import { useAssistantSpeechInput } from './useAssistantSpeechInput'
import { AssistantQuestionTransition } from './AssistantQuestionTransition'
import { ASSISTANT_COMPOSER_FOCUS_CLASS_NAME } from './assistant-composer-focus'
import {
    AssistantPendingUserInputFooter,
    AssistantPendingUserInputStage,
} from './AssistantPendingUserInputSections'
import {
    deriveAssistantComposerCapabilities,
    deriveAssistantComposerDisabledReason,
} from './assistant-composer-capabilities'
import { useAssistantComposerController } from './useAssistantComposerController'
import type { AssistantComposerSendOptions, ComposerContextFile } from './assistant-composer-types'
import {
    buildAssistantPendingUserInputAnswers,
    deriveAssistantPendingUserInputProgress,
    findFirstUnansweredAssistantPendingUserInputQuestionIndex,
    formatAssistantUserInputAnswer,
    isAssistantUserInputMultiValueQuestion,
    type AssistantPendingUserInputDraftAnswers,
} from './assistant-pending-user-input'
import {
    clearAssistantPendingUserInputDraft,
    readAssistantPendingUserInputDraft,
    writeAssistantPendingUserInputDraft,
} from './assistant-pending-user-input-drafts'

export const AssistantPendingUserInputPanel = memo(function AssistantPendingUserInputPanel(props: {
    titleActions?: React.ReactNode
    pendingUserInputs: AssistantPendingUserInput[]
    responding: boolean
    onRespond: (
        requestId: string,
        answers: Record<string, AssistantUserInputAnswer>,
        files?: ComposerContextFile[],
    ) => Promise<void> | void
    sessionId: string | null
    assistantAvailable: boolean
    assistantConnected: boolean
    selectedProjectPath: string | null
    availableModels: AssistantModelInfo[]
    activeModel: string | undefined
    activeEffort?: AssistantReasoningEffort | null
    activeServiceTier?: 'fast' | 'ultrafast'
    modelsLoading: boolean
    runtimeMode: AssistantRuntimeMode
    interactionMode: 'default' | 'plan'
    activeProfile: 'safe-dev' | 'yolo-fast'
    activeStatusLabel: string
    isConnecting?: boolean
}) {
    const { pendingUserInputs, responding, onRespond } = props
    const { settings } = useSettings()
    const questionVoiceBusyRef = useRef(false)
    const [voiceAdvance, setVoiceAdvance] = useState<{ requestId: string; questionId: string; text: string } | null>(null)
    const activePrompt = useMemo(() => {
        const prompt = pendingUserInputs[0]
        return prompt
            ? {
                  ...prompt,
                  questions: prompt.questions.map((question) => ({
                      ...question,
                      allowOther:
                          question.allowOther ||
                          question.type === 'single_select' ||
                          question.type === 'multi_select',
                  })),
              }
            : null
    }, [pendingUserInputs])
    const questionComposerSessionId = activePrompt
        ? `question:${props.sessionId}:${activePrompt.requestId}`
        : null
    const submittedComposerSessionIdRef = useRef<string | null>(null)
    const submittingRef = useRef(false)
    const [pasteError, setPasteError] = useState<string | null>(null)
    const [attaching, setAttaching] = useState(0)
    const attachmentRequestRef = useRef(questionComposerSessionId)
    attachmentRequestRef.current = questionComposerSessionId
    useEffect(() => {
        attachmentRequestRef.current = questionComposerSessionId
        setAttaching(0)
        setPasteError(null)
        return () => { attachmentRequestRef.current = null }
    }, [questionComposerSessionId])
    const composerDisabledReason = deriveAssistantComposerDisabledReason({
        sessionId: props.sessionId,
    })
    const [draftAnswersByRequestId, setDraftAnswersByRequestId] = useState<
        Record<string, AssistantPendingUserInputDraftAnswers>
    >({})
    const [questionIndex, setQuestionIndex] = useState(0)
    const [customQuestionIdByRequestId, setCustomQuestionIdByRequestId] = useState<
        Record<string, string | null>
    >({})
    const [questionShellOpen, setQuestionShellOpen] = useState(false)
    const [questionShellMinimized, setQuestionShellMinimized] = useState(false)
    const [returnToReview, setReturnToReview] = useState(false)
    const [finishingQuestions, setFinishingQuestions] = useState(false)
    const customTextareaRef = useRef<HTMLTextAreaElement | null>(null)
    const dictatedAnswerRef = useRef<HTMLDivElement | null>(null)
    const suppressDraftPersistenceRequestIdRef = useRef<string | null>(null)

    const composerController = useAssistantComposerController({
        sessionId: questionComposerSessionId,
        onSend: async (
            _prompt: string,
            _contextFiles: ComposerContextFile[],
            _options: AssistantComposerSendOptions,
        ) => false,
        disabled: Boolean(composerDisabledReason),
        disabledReason: composerDisabledReason,
        allowEmptySubmit: true,
        isSending: responding,
        isThinking: false,
        thinkingLabel: props.activeStatusLabel,
        isConnected: props.assistantConnected,
        isConnecting: props.isConnecting ?? false,
        activeModel: props.activeModel,
        activeEffort: props.activeEffort,
        activeFastModeEnabled: props.activeServiceTier === 'ultrafast' ? 'ultrafast' : props.activeServiceTier === 'fast',
        modelOptions: props.availableModels,
        modelsLoading: props.modelsLoading,
        modelsError: null,
        activeProfile: props.activeProfile,
        runtimeMode: props.runtimeMode,
        interactionMode: props.interactionMode,
        projectPath: props.selectedProjectPath,
        acceptBrowserAnnotations: false,
        onBlockedSend: (message) => setPasteError(message),
        submitLabel: 'Continue',
    })

    const hasAttachments = composerController.contextFiles.length > 0
    const activeDraftAnswers = useMemo(() => {
        if (!activePrompt) return {}
        const answers =
            draftAnswersByRequestId[activePrompt.requestId] ||
            readAssistantPendingUserInputDraft(activePrompt.requestId)?.answers ||
            {}
        if (hasAttachments) return answers
        // A file-only caption is not an answer without its evidence. Derive this
        // before progress/Submit validation, including restored review drafts.
        return Object.fromEntries(
            Object.entries(answers).map(([id, answer]) => {
                const question = activePrompt.questions.find((item) => item.id === id)
                if (question?.options.some((option) => option.label === 'See attached files.'))
                    return [id, answer]
                return [
                    id,
                    Array.isArray(answer)
                        ? answer.filter((value) => value !== 'See attached files.')
                        : answer === 'See attached files.'
                          ? ''
                          : answer,
                ]
            }),
        )
    }, [activePrompt, draftAnswersByRequestId, hasAttachments])
    const progress = useMemo(
        () =>
            deriveAssistantPendingUserInputProgress(
                activePrompt,
                activeDraftAnswers,
                questionIndex,
            ),
        [activeDraftAnswers, activePrompt, questionIndex],
    )

    useLayoutEffect(() => {
        if (!activePrompt) {
            setQuestionShellOpen(false)
            setQuestionIndex(0)
            setReturnToReview(false)
            setFinishingQuestions(false)
            setQuestionShellMinimized(false)
            return
        }
        const persistedDraft = readAssistantPendingUserInputDraft(activePrompt.requestId)
        const restoredAnswers =
            draftAnswersByRequestId[activePrompt.requestId] || persistedDraft?.answers || {}
        const restoredQuestionIndex = persistedDraft
            ? Math.min(persistedDraft.questionIndex, activePrompt.questions.length)
            : findFirstUnansweredAssistantPendingUserInputQuestionIndex(
                  activePrompt.questions,
                  restoredAnswers,
              )
        suppressDraftPersistenceRequestIdRef.current = activePrompt.requestId
        setDraftAnswersByRequestId((current) => ({
            ...current,
            [activePrompt.requestId]: restoredAnswers,
        }))
        setCustomQuestionIdByRequestId((current) => ({
            ...current,
            [activePrompt.requestId]:
                persistedDraft?.customQuestionId ?? current[activePrompt.requestId] ?? null,
        }))
        setQuestionShellOpen(true)
        setQuestionShellMinimized(false)
        setReturnToReview(persistedDraft?.returnToReview ?? false)
        setFinishingQuestions(persistedDraft?.finishingQuestions ?? false)
        setQuestionIndex(restoredQuestionIndex)
    }, [activePrompt?.requestId])

    useLayoutEffect(() => {
        if (!activePrompt) return
        if (suppressDraftPersistenceRequestIdRef.current === activePrompt.requestId) {
            suppressDraftPersistenceRequestIdRef.current = null
            return
        }
        writeAssistantPendingUserInputDraft(activePrompt.requestId, {
            answers: activeDraftAnswers,
            questionIndex,
            customQuestionId: customQuestionIdByRequestId[activePrompt.requestId] || null,
            returnToReview,
            finishingQuestions,
        })
    }, [
        activeDraftAnswers,
        activePrompt,
        customQuestionIdByRequestId,
        questionIndex,
        returnToReview,
        finishingQuestions,
    ])

    const updateDraftAnswer = useCallback(
        (questionId: string, answer: AssistantUserInputAnswer) => {
            if (!activePrompt) return
            setDraftAnswersByRequestId((current) => ({
                ...current,
                [activePrompt.requestId]: {
                    ...(current[activePrompt.requestId] || {}),
                    [questionId]: answer,
                },
            }))
        },
        [activePrompt],
    )

    const handleSelectOption = useCallback(
        (questionId: string, optionLabel: string) => {
            updateDraftAnswer(questionId, optionLabel)
            if (!activePrompt) return
            setCustomQuestionIdByRequestId((current) => ({
                ...current,
                [activePrompt.requestId]:
                    current[activePrompt.requestId] === questionId
                        ? null
                        : (current[activePrompt.requestId] ?? null),
            }))
        },
        [activePrompt, updateDraftAnswer],
    )

    const handleToggleOption = useCallback(
        (questionId: string, optionLabel: string) => {
            if (!activePrompt) return
            const question = activePrompt.questions.find((candidate) => candidate.id === questionId)
            if (!question) return
            setDraftAnswersByRequestId((current) => {
                const requestAnswers = current[activePrompt.requestId] || {}
                const currentValue = requestAnswers[questionId]
                const values = Array.isArray(currentValue) ? currentValue : []
                const nextValues = values.includes(optionLabel)
                    ? values.filter((entry) => entry !== optionLabel)
                    : [...values, optionLabel]
                if (
                    question.maxSelections !== undefined &&
                    nextValues.length > question.maxSelections
                )
                    return current
                return {
                    ...current,
                    [activePrompt.requestId]: {
                        ...requestAnswers,
                        [questionId]: nextValues,
                    },
                }
            })
        },
        [activePrompt],
    )

    const handleCustomAnswerChange = useCallback(
        (questionId: string, value: string) => {
            if (!activePrompt) return
            const question = activePrompt.questions.find((candidate) => candidate.id === questionId)
            if (!question) return
            if (
                question.type !== 'text' &&
                question.type !== 'number' &&
                question.type !== 'date'
            ) {
                setCustomQuestionIdByRequestId((current) =>
                    current[activePrompt.requestId] === questionId
                        ? current
                        : { ...current, [activePrompt.requestId]: questionId },
                )
            }
            setDraftAnswersByRequestId((current) => {
                const requestAnswers = current[activePrompt.requestId] || {}
                const currentAnswer = requestAnswers[questionId]
                const answer = isAssistantUserInputMultiValueQuestion(question)
                    ? [
                          ...(Array.isArray(currentAnswer) ? currentAnswer : []).filter((entry) =>
                              question.options.some((option) => option.label === entry),
                          ),
                          ...(value.trim() ? [value] : []),
                      ]
                    : value
                return {
                    ...current,
                    [activePrompt.requestId]: {
                        ...requestAnswers,
                        [questionId]: answer,
                    },
                }
            })
        },
        [activePrompt],
    )

    const handleRankingChange = useCallback(
        (questionId: string, value: string[]) => {
            updateDraftAnswer(questionId, value)
        },
        [updateDraftAnswer],
    )

    const stepQuestion = progress?.activeQuestion || null
    const emptyStepAnswer =
        !stepQuestion || !String(activeDraftAnswers[stepQuestion.id] || '').trim()
    const attachmentAnswer =
        stepQuestion &&
        stepQuestion.required !== false &&
        hasAttachments &&
        emptyStepAnswer &&
        (stepQuestion.type === 'text' || stepQuestion.allowOther)
            ? isAssistantUserInputMultiValueQuestion(stepQuestion)
                ? ['See attached files.']
                : 'See attached files.'
            : undefined
    const attachmentAnswerComplete = Boolean(
        stepQuestion &&
        attachmentAnswer &&
        isAssistantUserInputAnswerComplete(stepQuestion, attachmentAnswer, true),
    )
    // Evidence belongs to the whole response, not every later blank field.
    const canSkipStep = stepQuestion?.required === false && emptyStepAnswer
    const canAdvanceStep = Boolean(
        !attaching && (progress?.hasAnswer || attachmentAnswerComplete || canSkipStep),
    )

    useEffect(
        () => () => {
            if (
                questionComposerSessionId &&
                submittedComposerSessionIdRef.current === questionComposerSessionId
            )
                clearAssistantComposerSessionState(questionComposerSessionId)
        },
        [questionComposerSessionId],
    )

    const handleAdvance = useCallback(async () => {
        if (!activePrompt || !progress || attaching || responding || submittingRef.current || questionVoiceBusyRef.current) return
        const nextAnswers =
            !progress.isReviewStep && stepQuestion && !progress.hasAnswer
                ? {
                      ...activeDraftAnswers,
                      [stepQuestion.id]: attachmentAnswerComplete
                          ? attachmentAnswer!
                          : isAssistantUserInputMultiValueQuestion(stepQuestion)
                            ? []
                            : '',
                  }
                : activeDraftAnswers
        const resolvedAnswers = buildAssistantPendingUserInputAnswers(
            activePrompt.questions,
            nextAnswers,
        )

        if (progress.isReviewStep && !resolvedAnswers) {
            setQuestionIndex(findFirstUnansweredAssistantPendingUserInputQuestionIndex(activePrompt.questions, nextAnswers))
            setReturnToReview(true)
            setFinishingQuestions(true)
            return
        }

        if (progress.isReviewStep || !finishingQuestions && activePrompt.questions.length === 1 && canAdvanceStep && composerController.contextFiles.length === 0 && stepQuestion && !isAssistantUserInputMultiValueQuestion(stepQuestion)) {
            if (!resolvedAnswers) return
            submittingRef.current = true
            try {
                await onRespond(
                    activePrompt.requestId,
                    resolvedAnswers,
                    composerController.contextFiles,
                )
                submittedComposerSessionIdRef.current = questionComposerSessionId
                if (questionComposerSessionId)
                    clearAssistantComposerSessionState(questionComposerSessionId)
                suppressDraftPersistenceRequestIdRef.current = activePrompt.requestId
                clearAssistantPendingUserInputDraft(activePrompt.requestId)
            } catch (error) {
                setPasteError(error instanceof Error ? error.message : 'Could not submit. Your answer stays here.')
            } finally {
                submittingRef.current = false
            }
            return
        }

        if (!canAdvanceStep) return
        if (stepQuestion && nextAnswers !== activeDraftAnswers)
            updateDraftAnswer(stepQuestion.id, nextAnswers[stepQuestion.id])
        if (finishingQuestions) {
            if (!resolvedAnswers) {
                setQuestionIndex(findFirstUnansweredAssistantPendingUserInputQuestionIndex(activePrompt.questions, nextAnswers))
                return
            }
            setFinishingQuestions(false)
            setReturnToReview(false)
            setQuestionIndex(activePrompt.questions.length)
            return
        }
        if (returnToReview) {
            setQuestionIndex(activePrompt.questions.length)
            setReturnToReview(false)
            return
        }
        if (progress.questionIndex < activePrompt.questions.length - 1) {
            setQuestionIndex(progress.questionIndex + 1)
            return
        }
        setQuestionIndex(activePrompt.questions.length)
    }, [
        activeDraftAnswers,
        activePrompt,
        attachmentAnswer,
        attachmentAnswerComplete,
        attaching,
        canAdvanceStep,
        composerController.contextFiles,
        onRespond,
        progress,
        questionComposerSessionId,
        responding,
        returnToReview,
        finishingQuestions,
        stepQuestion,
        updateDraftAnswer,
    ])

    useEffect(() => {
        const activeQuestion = progress?.activeQuestion
        if (!activePrompt || !activeQuestion || activeQuestion.type !== 'ranking') return
        if (Object.prototype.hasOwnProperty.call(activeDraftAnswers, activeQuestion.id)) return
        updateDraftAnswer(
            activeQuestion.id,
            activeQuestion.options.map((option) => option.label),
        )
    }, [activeDraftAnswers, activePrompt, progress?.activeQuestion, updateDraftAnswer])

    useEffect(() => {
        const activeQuestion = progress?.activeQuestion
        if (!activePrompt || !activeQuestion || responding) return

        const handleKeyDown = (event: KeyboardEvent) => {
            if (questionVoiceBusyRef.current) return
            if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.key === 'Process') return
            const target = event.target
            if (target instanceof HTMLElement && target.isContentEditable) return
            if (activePrompt.mode === 'async' && (!(target instanceof Element) || !target.closest('[data-assistant-async-question]'))) return
            if (
                target instanceof HTMLTextAreaElement ||
                target instanceof HTMLInputElement ||
                target instanceof HTMLSelectElement
            )
                return

            const digit = Number.parseInt(event.key, 10)
            if (!Number.isNaN(digit) && digit >= 1 && digit <= 9) {
                const option = activeQuestion.options[digit - 1]
                if (!option) return
                event.preventDefault()
                if (
                    activeQuestion.type === 'multi_select' ||
                    (activeQuestion.type === 'file_select' && activeQuestion.multiple !== false)
                ) {
                    handleToggleOption(activeQuestion.id, option.label)
                } else {
                    handleSelectOption(activeQuestion.id, option.label)
                }
                return
            }

            if ((event.key === 'Enter' || event.key === 'NumpadEnter') && canAdvanceStep) {
                event.preventDefault()
                void handleAdvance()
            }
        }

        document.addEventListener('keydown', handleKeyDown)
        return () => document.removeEventListener('keydown', handleKeyDown)
    }, [
        activePrompt,
        canAdvanceStep,
        handleAdvance,
        handleSelectOption,
        handleToggleOption,
        progress,
        responding,
    ])

    const focusedQuestionRef = useRef<string | null>(null)
    useLayoutEffect(() => {
        if (!progress?.activeQuestion || !activePrompt || activePrompt.mode === 'async') {
            focusedQuestionRef.current = null
            return
        }
        const activeCustomQuestionId = customQuestionIdByRequestId[activePrompt.requestId] || null
        const shouldFocusCustomComposer =
            progress.activeQuestion.type === 'text' ||
            activeCustomQuestionId === progress.activeQuestion.id ||
            progress.isCustomAnswer
        if (!shouldFocusCustomComposer) { focusedQuestionRef.current = null; return }
        const focusKey = JSON.stringify([activePrompt.requestId, progress.activeQuestion.id])
        if (focusedQuestionRef.current === focusKey) return
        const textarea = customTextareaRef.current
        if (!textarea) return
        // Snapshot/object refreshes do not represent opening another question.
        focusedQuestionRef.current = focusKey
        if (textarea.ownerDocument.activeElement === textarea) return
        textarea.focus()
        const cursor = textarea.value.length
        textarea.setSelectionRange(cursor, cursor)
    }, [
        activePrompt,
        customQuestionIdByRequestId,
        progress?.activeQuestion,
        progress?.isCustomAnswer,
    ])

    useLayoutEffect(() => {
        const textarea = customTextareaRef.current
        if (!textarea) return
        textarea.style.height = 'auto'
        textarea.style.height = `${Math.min(Math.max(textarea.scrollHeight, 67.2), 120)}px`
    }, [progress?.selectedAnswer, progress?.isReviewStep])

    const activeQuestion = progress?.activeQuestion || null
    const isReviewStep = progress?.isReviewStep ?? false
    const activeCustomQuestionId = activePrompt
        ? customQuestionIdByRequestId[activePrompt.requestId] || null
        : null
    const showAnswerComposer = Boolean(activeQuestion && !['ranking', 'number', 'date'].includes(activeQuestion.type))
    const canDictateAnswer = Boolean(activeQuestion && activeQuestion.type !== 'ranking')
    const customAnswerValue =
        activeQuestion && Array.isArray(progress?.selectedAnswer)
            ? progress.selectedAnswer.find(
                  (entry) => !activeQuestion.options.some((option) => option.label === entry),
              ) || ''
            : typeof progress?.selectedAnswer === 'string' &&
                (activeQuestion?.type === 'text' ||
                    progress.isCustomAnswer ||
                    activeCustomQuestionId === activeQuestion?.id)
              ? progress.selectedAnswer
              : ''
    const animatedStageKey = `${activePrompt?.requestId}:${isReviewStep ? 'review' : activeQuestion?.id || questionIndex}`
    const answeredAllQuestions = Boolean(
        progress && activePrompt && progress.answeredQuestionCount >= activePrompt.questions.length,
    )
    const actionLabel = responding
        ? 'Submitting'
        : isReviewStep
          ? answeredAllQuestions ? 'Submit' : 'Finish questions'
          : attaching
            ? 'Adding files'
            : canSkipStep
              ? 'Skip'
              : !finishingQuestions && activePrompt?.questions.length === 1 && composerController.contextFiles.length === 0 && activeQuestion && !isAssistantUserInputMultiValueQuestion(activeQuestion) ? 'Submit answer' : 'Continue'
    const canAdvance = isReviewStep ? !attaching : canAdvanceStep
    const reviewAnswers = (activePrompt?.questions || []).map((question, index) => {
        const complete = isAssistantUserInputAnswerComplete(question, activeDraftAnswers[question.id], Object.prototype.hasOwnProperty.call(activeDraftAnswers, question.id))
        const answer = formatAssistantUserInputAnswer(question, activeDraftAnswers[question.id])
        return { question, index, answer: !complete && answer === 'Skipped' ? 'Not answered' : answer, complete }
    })
    const composerCapabilities = deriveAssistantComposerCapabilities({
        mode: 'guided',
        disabled: composerController.disabled,
        disabledReason: composerDisabledReason,
        isConnected: composerController.isConnected,
        isConnecting: props.isConnecting ?? false,
        isSending: false,
        isThinking: false,
        allowEmptySubmit: false,
        hasContent: canAdvance,
        controlsLocked: true,
        attachmentsLocked: Boolean(activePrompt?.requestId.startsWith('permission:')),
        isResponding: responding,
        isReviewStep,
    })
    const questionVoiceEnabled = canDictate(settings)
    const questionVoiceDisabled = !questionVoiceEnabled || !canDictateAnswer || composerCapabilities.voiceDisabled
    const setDictatedAnswer = useCallback((value: string | ((current: string) => string)) => {
        if (!activeQuestion) return
        handleCustomAnswerChange(activeQuestion.id, typeof value === 'function' ? value(customAnswerValue) : value)
    }, [activeQuestion, customAnswerValue, handleCustomAnswerChange])
    const questionVoiceInput = useAssistantSpeechInput({
        text: customAnswerValue,
        setText: setDictatedAnswer,
        setComposerCursor: composerController.setComposerCursor,
        textareaRef: customTextareaRef,
        disabled: questionVoiceDisabled,
        enabled: questionVoiceEnabled,
        isConnected: props.assistantConnected,
        engine: settings.assistantTranscriptionEngine,
        scopeKey: `${questionComposerSessionId}:${activeQuestion?.id || 'review'}`,
        onSubmitTranscript: text => {
            if (activePrompt && activeQuestion) setVoiceAdvance({ requestId: activePrompt.requestId, questionId: activeQuestion.id, text })
        },
    })
    const questionVoiceBusy = questionVoiceInput.isStarting || questionVoiceInput.isRecording || questionVoiceInput.isTranscribing
    questionVoiceBusyRef.current = questionVoiceBusy
    const showQuestionRecorder = settings.assistantTranscriptionEngine === 'codex' && (questionVoiceInput.isRecording || questionVoiceInput.isTranscribing)
    useLayoutEffect(() => {
        const answer = dictatedAnswerRef.current
        if (showQuestionRecorder && answer) answer.scrollTop = answer.scrollHeight
    }, [showQuestionRecorder, customAnswerValue])
    useEffect(() => {
        if (!voiceAdvance) return
        if (voiceAdvance.requestId !== activePrompt?.requestId || voiceAdvance.questionId !== activeQuestion?.id || questionVoiceDisabled) {
            setVoiceAdvance(null)
            return
        }
        if (questionVoiceBusy || customAnswerValue !== voiceAdvance.text) return
        setVoiceAdvance(null)
        void handleAdvance()
    }, [voiceAdvance, activePrompt?.requestId, activeQuestion?.id, questionVoiceDisabled, questionVoiceBusy, customAnswerValue, handleAdvance])

    const composerStatusToneClass =
        composerCapabilities.tone === 'warning'
            ? 'text-amber-200'
            : composerCapabilities.tone === 'info'
              ? 'text-sky-200'
              : 'text-sparkle-text-secondary'
    const composerStatusDotClass =
        composerCapabilities.tone === 'warning'
            ? 'bg-amber-300/80'
            : composerCapabilities.tone === 'info'
              ? 'bg-sky-300/80'
              : 'bg-white/35'

    const handleCustomTextareaKeyDown = useCallback(
        (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
            event.stopPropagation()
            if ('nativeEvent' in event && 'stopImmediatePropagation' in event.nativeEvent) {
                event.nativeEvent.stopImmediatePropagation()
            }
            if (!activeQuestion || isReviewStep || responding || event.nativeEvent?.isComposing || event.key === 'Process') return
            if (event.ctrlKey || event.metaKey || event.altKey) return
            if (event.key !== 'Enter' && event.key !== 'NumpadEnter') return
            if (event.shiftKey) return
            if (!canAdvanceStep) return
            event.preventDefault()
            void handleAdvance()
        },
        [activeQuestion, canAdvanceStep, handleAdvance, isReviewStep, responding],
    )

    const attachQuestionFile = async (file: File, source: 'paste' | 'manual') => {
        const owner = questionComposerSessionId
        setAttaching((count) => count + 1)
        try {
            // Shares the composer binary-video persistence/classification path.
            await composerController.attachFile(file, source)
        } catch {
            if (attachmentRequestRef.current === owner) setPasteError('Could not attach this file. Try again.')
        } finally {
            if (attachmentRequestRef.current === owner) setAttaching((count) => Math.max(0, count - 1))
        }
    }

    const pasteAnswerText = (value: string) => {
        if (!activeQuestion) return
        if (isLargeTextPaste(value))
            composerController.upsertAttachment(buildTextAttachmentFromPaste(value))
        else {
            const start = customTextareaRef.current?.selectionStart ?? customAnswerValue.length
            const end = customTextareaRef.current?.selectionEnd ?? start
            handleCustomAnswerChange(
                activeQuestion.id,
                customAnswerValue.slice(0, start) + value + customAnswerValue.slice(end),
            )
            window.requestAnimationFrame(() => {
                customTextareaRef.current?.focus({ preventScroll: true })
                customTextareaRef.current?.setSelectionRange(
                    start + value.length,
                    start + value.length,
                )
            })
        }
    }

    const handleAnswerPaste = (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
        if (composerCapabilities.inputDisabled) {
            event.preventDefault()
            return
        }
        setPasteError(null)
        const files = getAssistantClipboardFiles(event.clipboardData)
        const text = event.clipboardData.getData('text/plain')
        if (composerCapabilities.attachDisabled && (files.length > 0 || isLargeTextPaste(text))) {
            event.preventDefault()
            setPasteError(
                composerCapabilities.detailLabel || 'Attachments are unavailable right now.',
            )
            return
        }
        if (files.length > 0) {
            event.preventDefault()
            for (const file of files) void attachQuestionFile(file, 'paste')
            return
        }
        if (text) {
            event.preventDefault()
            pasteAnswerText(text)
        }
    }

    if (!activePrompt || !progress) return null
    return (
        <div className="mx-auto w-full max-w-3xl" data-assistant-composer-hitbox="true">
            <div
                ref={composerController.composerRootRef}
                className="pointer-events-none relative isolate"
            >
                <div className="pointer-events-none absolute inset-x-0 bottom-full z-30 -mb-[17px]" data-question-shelf>
                    <AssistantPendingUserInputStage
                        titleActions={props.titleActions}
                        questionShellOpen={questionShellOpen}
                        questionShellMinimized={questionShellMinimized}
                        motionKey={animatedStageKey}
                        isReviewStep={isReviewStep}
                        activeQuestion={activeQuestion}
                        activePrompt={activePrompt}
                        pendingUserInputsLength={pendingUserInputs.length}
                        progress={progress}
                        reviewAnswers={reviewAnswers}
                        responding={responding || questionVoiceBusy}
                        returnToReview={returnToReview}
                        setQuestionIndex={setQuestionIndex}
                        setReturnToReview={setReturnToReview}
                        onToggleQuestionShellMinimized={() => setQuestionShellMinimized(current => !current)}
                        handleSelectOption={handleSelectOption}
                        handleToggleOption={handleToggleOption}
                        handleCustomAnswerChange={handleCustomAnswerChange}
                        handleRankingChange={handleRankingChange}
                    />
                </div>
                <div data-question-composer="true" data-assistant-composer-frame="true"
                    className={cn('pointer-events-auto group relative z-40 overflow-visible border transition-[background-color,border-radius,box-shadow,min-height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none', ASSISTANT_COMPOSER_FOCUS_CLASS_NAME, showQuestionRecorder ? 'rounded-[23px]' : 'rounded-[18px]', 'border-white/[0.09] bg-[color-mix(in_srgb,var(--color-card)_97%,transparent)] shadow-[0_18px_54px_rgba(0,0,0,0.30),0_1px_0_rgba(255,255,255,0.045),inset_0_1px_0_rgba(255,255,255,0.045),inset_0_-1px_0_rgba(0,0,0,0.18)] backdrop-blur-md')}>
                    <div className="pointer-events-none absolute inset-0 rounded-[inherit] bg-[linear-gradient(116deg,rgba(255,255,255,0.04),rgba(255,255,255,0.014)_26%,transparent_58%)] opacity-55" aria-hidden="true" />
                    <div className="pointer-events-none absolute inset-x-4 top-0 h-px rounded-full bg-white/[0.08]" aria-hidden="true" />
                    <AssistantQuestionTransition sectionKey={`${animatedStageKey}:${showQuestionRecorder ? 'voice' : 'answer'}`} animateContent={false}>
                    <div className={cn('relative', !showQuestionRecorder && (showAnswerComposer ? 'px-3 pb-1.5 pt-2.5 sm:px-3.5 sm:pt-3' : 'px-3 pt-1.5'))}>
                        {showQuestionRecorder && customAnswerValue.trim() ? (
                            <div ref={dictatedAnswerRef} aria-live="polite" className="max-h-[120px] overflow-y-auto whitespace-pre-wrap break-words px-4 pt-2.5 text-[14.5px] leading-[1.4rem] text-sparkle-text">
                                {customAnswerValue}
                            </div>
                        ) : null}
                        {showAnswerComposer && !showQuestionRecorder ? (
                            <div className="flex min-h-[50px] items-start gap-2">
                                <button
                                    type="button"
                                    disabled={composerCapabilities.attachDisabled}
                                    onClick={() =>
                                        composerController.filePickerRef.current?.click()
                                    }
                                    aria-label="Attach files"
                                    className="mt-0.5 rounded-md p-1 text-sparkle-text-muted transition-colors hover:bg-sparkle-card-hover hover:text-sparkle-text disabled:opacity-50"
                                    title={
                                        composerCapabilities.attachDisabled
                                            ? composerCapabilities.detailLabel ||
                                              'Attachments are disabled right now'
                                            : 'Attach files'
                                    }
                                >
                                    <FileTextSpark size={16} />
                                </button>
                                <div className="relative min-w-0 flex-1">
                                    <textarea
                                        key={activeQuestion?.id}
                                        ref={customTextareaRef}
                                        autoFocus={activeQuestion?.type === 'text'}
                                        rows={3}
                                        value={customAnswerValue}
                                        onChange={(event) => {
                                            if (!activeQuestion) return
                                            questionVoiceInput.stopBrowserOnInput()
                                            handleCustomAnswerChange(
                                                activeQuestion.id,
                                                event.target.value,
                                            )
                                        }}
                                        onKeyDownCapture={(event) => {
                                            event.stopPropagation()
                                            if (
                                                'nativeEvent' in event &&
                                                'stopImmediatePropagation' in event.nativeEvent
                                            ) {
                                                event.nativeEvent.stopImmediatePropagation()
                                            }
                                        }}
                                        onKeyDown={handleCustomTextareaKeyDown}
                                        onPaste={handleAnswerPaste}
                                        aria-label="Your answer"
                                        className="relative min-h-[67.2px] max-h-[120px] w-full resize-none overflow-y-auto bg-transparent pl-[3px] pr-2 text-[14.5px] font-normal leading-[1.4rem] tracking-normal text-sparkle-text caret-sparkle-text outline-none placeholder:font-normal placeholder:tracking-normal placeholder:text-sparkle-text-muted placeholder:opacity-80 selection:bg-sparkle-card-hover"
                                        placeholder={
                                            activeQuestion?.placeholder ||
                                            'Message Zyra...'
                                        }
                                        disabled={composerCapabilities.inputDisabled}
                                    />
                                </div>
                            </div>
                        ) : null}
                        {questionVoiceInput.speechError ? <p role="alert" className="px-2 py-1 text-xs text-amber-300">{questionVoiceInput.speechError}</p> : null}
                        {pasteError ? (
                            <p role="alert" className="text-xs text-amber-300">
                                {pasteError}
                            </p>
                        ) : null}
                        <input
                            ref={composerController.filePickerRef}
                            type="file"
                            multiple
                            className="hidden"
                            aria-label="Choose answer attachments"
                            onChange={(event) => {
                                for (const file of Array.from(event.currentTarget.files || []))
                                    void attachQuestionFile(file, 'manual')
                                event.currentTarget.value = ''
                            }}
                        />
                        <ComposerAttachmentsShelf
                            contextFiles={composerController.contextFiles}
                            presentation="compact-pills"
                            compact
                            removingAttachmentIds={composerController.removingAttachmentIds}
                            onPreview={(file) => composerController.setPreviewAttachment(file)}
                            onUpdate={composerController.updateAttachment}
                            onRemove={composerController.removeAttachment}
                        />
                    </div>

                    <AssistantPendingUserInputFooter
                        composerController={composerController}
                        activeServiceTier={props.activeServiceTier}
                        composerCapabilities={{ ...composerCapabilities, sendDisabled: composerCapabilities.sendDisabled || questionVoiceBusy }}
                        voiceInput={questionVoiceInput}
                        voiceEnabled={questionVoiceEnabled}
                        voiceDisabled={questionVoiceDisabled}
                        showRecorder={showQuestionRecorder}
                        responding={responding}
                        progressQuestionIndex={progress.questionIndex}
                        isReviewStep={isReviewStep}
                        returnToReview={returnToReview}
                        canAdvance={canAdvance}
                        actionLabel={actionLabel}
                        onBack={() => {
                            if (returnToReview) {
                                setQuestionIndex(activePrompt.questions.length)
                                setReturnToReview(false)
                                setFinishingQuestions(false)
                                return
                            }
                            setQuestionIndex((current) => Math.max(0, current - 1))
                        }}
                        onAdvance={() => void handleAdvance()}
                    />
                    </AssistantQuestionTransition>
                </div>
                <AssistantAttachmentPreviewModal
                    file={composerController.previewAttachment}
                    meta={
                        composerController.previewAttachment
                            ? getContextFileMeta(composerController.previewAttachment)
                            : null
                    }
                    contentType={composerController.previewAttachment?.mimeType || ''}
                    sizeLabel={toKbLabel(composerController.previewAttachment?.sizeBytes)}
                    showFormattingWarning={false}
                    onUpdatePastedText={composerController.updateContextFileText}
                    onClose={() => composerController.setPreviewAttachment(null)}
                />
            </div>
        </div>
    )
})
