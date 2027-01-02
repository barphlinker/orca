import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { mobileStructuredAgentSessionWorking } from '../native-chat/agent-session/mobile-structured-agent-session-working'
import { callAgentSession } from '../native-chat/agent-session/mobile-structured-agent-session-rpc'
import { useMobileStructuredAgentState } from '../native-chat/agent-session/use-mobile-structured-agent-state'
import { useMobileStructuredTranscript } from '../native-chat/transcript/ingestion/use-mobile-structured-transcript'
import { structuredChatTranscriptIdentity } from '../native-chat/transcript/persistence/mobile-native-chat-transcript-store'
import type { MobileWebShellSideChatRequestPayload } from '../../../modules/orca-mobile-web-shell/src/index'
import {
  deleteOwnedSideChatSession,
  getOwnedSideChatForMain,
  getOwnedSideChatStoreVersion,
  promoteOwnedSideChatToBranch,
  subscribeOwnedSideChatStore,
  type OwnedSideChatRecord
} from './owned-side-chat-store'
import type { ObservedMainSessionContext } from './side-chat-bridge-filter'
import type { SideChatRenderMessage } from './side-chat-markdown-html'
import {
  buildSideOnlyItemIdSet,
  discoverActiveMainSessionTab,
  projectSideChatMessages
} from './side-chat-transcript-projection'
import {
  dispatchSideChatQuestion,
  normalizeSideChatRuntimeFence,
  stopSideChatTurn
} from './side-chat-turn-actions'
import { useSideChatApprovalGuard } from './use-side-chat-approval-guard'
import {
  appendQuoteToSideChatSlot,
  EMPTY_SIDE_CHAT_SLOT,
  resolveSideChatContextBadge,
  type MobileSideChatController,
  type SideChatContextBadge,
  type SideChatUiSlot
} from './side-chat-types'

export type { MobileSideChatController, SideChatContextBadge } from './side-chat-types'

export function useMobileSideChat(input: {
  hostId: string
  routeWorktreeId: string | null
  mainContext: ObservedMainSessionContext
  onKeepBranchFeedback?: (message: string) => void
}): MobileSideChatController {
  const { hostId, routeWorktreeId, mainContext, onKeepBranchFeedback } = input
  const { client, state: connState } = useHostClient(hostId)
  const connected = connState === 'connected'

  // Subscribe to persisted owned-side-chat store so hydration/delete/promote updates immediately.
  const storeVersion = useSyncExternalStore(
    subscribeOwnedSideChatStore,
    getOwnedSideChatStoreVersion,
    getOwnedSideChatStoreVersion
  )

  const [discoveredMain, setDiscoveredMain] = useState<{
    worktreeId: string | null
    mainSessionId: string | null
    mainAgent: string | null
    mainChatWorking: boolean
  }>({ worktreeId: null, mainSessionId: null, mainAgent: null, mainChatWorking: false })

  const effectiveWorktreeId = mainContext.worktreeId ?? routeWorktreeId ?? discoveredMain.worktreeId
  const effectiveMainSessionId = mainContext.mainSessionId ?? discoveredMain.mainSessionId
  const effectiveMainAgent = mainContext.mainAgent ?? discoveredMain.mainAgent
  const effectiveMainWorking =
    mainContext.mainSessionId !== null ? mainContext.mainChatWorking : discoveredMain.mainChatWorking

  const scopeKey = `${hostId}::${effectiveWorktreeId ?? ''}::${effectiveMainSessionId ?? '__unscoped__'}`

  const [slotsByScope, setSlotsByScope] = useState<Map<string, SideChatUiSlot>>(() => new Map())
  const slot = slotsByScope.get(scopeKey) ?? EMPTY_SIDE_CHAT_SLOT
  const slotRef = useRef(slot)
  slotRef.current = slot

  const [isLaunching, setIsLaunching] = useState(false)
  const [isDeleting, setIsDeleting] = useState(false)
  const sendLockRef = useRef(false)
  const deleteLockRef = useRef(false)
  const createdFenceBySessionRef = useRef(new Map<string, number>())

  const updateSlot = useCallback(
    (targetScope: string, updater: (prev: SideChatUiSlot) => SideChatUiSlot) => {
      setSlotsByScope((prev) => {
        const current = prev.get(targetScope) ?? EMPTY_SIDE_CHAT_SLOT
        const next = updater(current)
        if (next === current) {
          return prev
        }
        const copy = new Map(prev)
        copy.set(targetScope, next)
        return copy
      })
    },
    []
  )

  const activeRecord: OwnedSideChatRecord | null = useMemo(() => {
    void storeVersion
    if (!effectiveWorktreeId || !effectiveMainSessionId) {
      return null
    }
    return getOwnedSideChatForMain(hostId, effectiveWorktreeId, effectiveMainSessionId)
  }, [effectiveMainSessionId, effectiveWorktreeId, hostId, storeVersion])

  const sideSessionId = activeRecord?.sessionId ?? null
  const sideSessionKey = sideSessionId
    ? structuredChatTranscriptIdentity(`${hostId}:side`, sideSessionId)
    : null

  const agentState = useMobileStructuredAgentState({
    client,
    sessionId: sideSessionId,
    sessionKey: sideSessionKey,
    enabled: sideSessionId !== null,
    connected
  })

  const transcript = useMobileStructuredTranscript(
    activeRecord?.agent ?? effectiveMainAgent,
    agentState.state,
    [],
    sideSessionKey ?? `${hostId}:side:idle`
  )

  const isWorking = sideSessionId !== null && mobileStructuredAgentSessionWorking(agentState.state)

  // Compute the item IDs created strictly after the fork watermark so inherited main history stays out of the drawer.
  const sideOnlyItemIds = useMemo(
    () => buildSideOnlyItemIdSet(activeRecord, agentState.state.items),
    [activeRecord, agentState.state.items]
  )

  const renderedMessages = useMemo<SideChatRenderMessage[]>(
    () =>
      projectSideChatMessages({
        messages: transcript.messages,
        sideOnlyItemIds,
        optimisticUserMessages: slot.optimisticUserMessages,
        isWorking
      }),
    [isWorking, sideOnlyItemIds, slot.optimisticUserMessages, transcript.messages]
  )

  // Clear echoed optimistic entries once transcript catches up.
  useEffect(() => {
    if (slot.optimisticUserMessages.length === 0) {
      return
    }
    const echoedTexts = new Set(
      renderedMessages
        .filter((m) => m.role === 'user' && !m.id.startsWith('opt:'))
        .map((m) => m.markdown.trim())
    )
    const remaining = slot.optimisticUserMessages.filter(
      (opt) => !echoedTexts.has(opt.markdown.trim())
    )
    if (remaining.length !== slot.optimisticUserMessages.length) {
      updateSlot(scopeKey, (prev) => ({ ...prev, optimisticUserMessages: remaining }))
    }
  }, [renderedMessages, scopeKey, slot.optimisticUserMessages, updateSlot])

  const { pendingApproval, allowPendingApprovalOnce, declinePendingApproval } =
    useSideChatApprovalGuard({
    client,
    connected,
    sideSessionId,
    agentState: agentState.state,
    agentStateRef: agentState.stateRef,
    createdFenceBySessionRef
  })

  const discoverMainSessionIfNeeded = useCallback(async () => {
    const current = {
      worktreeId: effectiveWorktreeId,
      mainSessionId: effectiveMainSessionId,
      mainAgent: effectiveMainAgent,
      mainChatWorking: effectiveMainWorking
    }
    if (!client || !effectiveWorktreeId || effectiveMainSessionId) {
      return current
    }
    const found = await discoverActiveMainSessionTab(
      client,
      effectiveWorktreeId,
      effectiveMainAgent
    )
    if (found) {
      setDiscoveredMain(found)
      return found
    }
    return current
  }, [client, effectiveMainAgent, effectiveMainSessionId, effectiveMainWorking, effectiveWorktreeId])

  /**
   * Opens the drawer from a text selection ("侧边问"):
   * - NEVER auto-sends.
   * - If a side session already exists for this main conversation (Red Line #1), re-opens it and
   *   attaches the new excerpt as a quote card without creating any new Fork tab.
   */
  const openFromSelection = useCallback(
    (payload: MobileWebShellSideChatRequestPayload) => {
      const snippet = payload.text?.trim() ?? ''
      if (!snippet) {
        return
      }
      void discoverMainSessionIfNeeded()
      updateSlot(scopeKey, (prev) =>
        appendQuoteToSideChatSlot(prev, {
          snippet,
          replyId: payload.replyId?.trim() || null,
          replyText: payload.replyText?.trim() || '',
          fromMainSelection: true
        })
      )
    },
    [discoverMainSessionIfNeeded, scopeKey, updateSlot]
  )

  const quoteFromDrawerSelection = useCallback(
    (text: string) => {
      const snippet = text.trim()
      if (!snippet) {
        return
      }
      updateSlot(scopeKey, (prev) => appendQuoteToSideChatSlot(prev, { snippet }))
    },
    [scopeKey, updateSlot]
  )

  const reopenCollapsed = useCallback(() => {
    updateSlot(scopeKey, (prev) => ({
      ...prev,
      visible: true,
      focusToken: prev.focusToken + 1,
      errorMessage: null
    }))
  }, [scopeKey, updateSlot])

  const collapse = useCallback(() => {
    updateSlot(scopeKey, (prev) => ({ ...prev, visible: false }))
  }, [scopeKey, updateSlot])

  const setDraft = useCallback(
    (text: string) => {
      updateSlot(scopeKey, (prev) => ({ ...prev, draft: text }))
    },
    [scopeKey, updateSlot]
  )

  const removePendingQuote = useCallback(
    (index: number) => {
      updateSlot(scopeKey, (prev) => ({
        ...prev,
        pendingQuotes: prev.pendingQuotes.filter((_, idx) => idx !== index)
      }))
    },
    [scopeKey, updateSlot]
  )

  const dismissError = useCallback(() => {
    updateSlot(scopeKey, (prev) => ({ ...prev, errorMessage: null }))
  }, [scopeKey, updateSlot])

  const sendQuestion = useCallback(async () => {
    if (sendLockRef.current) {
      return
    }
    const currentSlot = slotRef.current
    const questionText = currentSlot.draft.trim()
    const quotes = [...currentSlot.pendingQuotes]
    if (!questionText && quotes.length === 0) {
      return
    }
    if (!client || !connected) {
      updateSlot(scopeKey, (prev) => ({
        ...prev,
        errorMessage: '当前未连接到桌面端，请等待网络恢复后再发送。'
      }))
      return
    }
    sendLockRef.current = true
    updateSlot(scopeKey, (prev) => ({ ...prev, errorMessage: null }))

    try {
      const resolved = await discoverMainSessionIfNeeded()
      const targetWorktreeId = resolved.worktreeId
      const targetMainSessionId = resolved.mainSessionId
      if (!targetWorktreeId) {
        updateSlot(scopeKey, (prev) => ({
          ...prev,
          errorMessage: '未识别到当前工作区，无法创建侧边问答会话。'
        }))
        return
      }

      const optimisticId = `opt:${randomV4Uuid()}`
      let pushedOptimistic = false
      const sendResult = await dispatchSideChatQuestion({
        client,
        hostId,
        worktreeId: targetWorktreeId,
        mainSessionId: targetMainSessionId,
        mainAgent: resolved.mainAgent,
        mainChatWorking: resolved.mainChatWorking,
        activeRecord,
        slot: currentSlot,
        questionText,
        quotes,
        createdFenceBySession: createdFenceBySessionRef.current,
        readLatestFence: () => agentState.stateRef.current.fence,
        onLaunchingChange: setIsLaunching,
        onNotice: (noticeMessage) => updateSlot(scopeKey, (prev) => ({ ...prev, noticeMessage })),
        onOptimisticSend: (userDisplay) => {
          pushedOptimistic = true
          updateSlot(scopeKey, (prev) => ({
            ...prev,
            draft: '',
            pendingQuotes: [],
            replyId: null,
            replyText: '',
            hasMainSelectionContext: false,
            optimisticUserMessages: [
              ...prev.optimisticUserMessages,
              { id: optimisticId, markdown: userDisplay }
            ]
          }))
        }
      })

      if (!sendResult.accepted) {
        updateSlot(scopeKey, (prev) => ({
          ...prev,
          ...(pushedOptimistic
            ? {
                draft: prev.draft || questionText,
                pendingQuotes: prev.pendingQuotes.length > 0 ? prev.pendingQuotes : quotes,
                replyId: prev.replyId ?? currentSlot.replyId,
                replyText: prev.replyText || currentSlot.replyText,
                hasMainSelectionContext:
                  prev.hasMainSelectionContext || currentSlot.hasMainSelectionContext,
                optimisticUserMessages: prev.optimisticUserMessages.filter(
                  (m) => m.id !== optimisticId
                )
              }
            : {}),
          errorMessage: sendResult.errorMessage
        }))
      }
    } finally {
      setIsLaunching(false)
      sendLockRef.current = false
    }
  }, [
    activeRecord,
    agentState.stateRef,
    client,
    connected,
    discoverMainSessionIfNeeded,
    hostId,
    scopeKey,
    updateSlot
  ])

  const stopStreaming = useCallback(async () => {
    if (!client || !sideSessionId) {
      return
    }
    await stopSideChatTurn({
      client,
      sessionId: sideSessionId,
      state: agentState.stateRef.current,
      fallbackFence: normalizeSideChatRuntimeFence(
        createdFenceBySessionRef.current.get(sideSessionId)
      )
    })
  }, [agentState.stateRef, client, sideSessionId])

  /**
   * Lifecycle: "销毁并关闭" — strictly gated behind Red Line #3 double-assertion delete whitelist.
   */
  const destroyAndClose = useCallback(async () => {
    if (deleteLockRef.current) {
      return
    }
    // If drawer was opened lazily without ever sending a message, no desktop session exists yet.
    if (!activeRecord) {
      updateSlot(scopeKey, () => EMPTY_SIDE_CHAT_SLOT)
      return
    }
    if (!client || !connected) {
      updateSlot(scopeKey, (prev) => ({
        ...prev,
        errorMessage: '离线状态无法销毁桌面端临时会话，请重连后再点击销毁。'
      }))
      return
    }
    deleteLockRef.current = true
    setIsDeleting(true)
    updateSlot(scopeKey, (prev) => ({ ...prev, errorMessage: null }))
    try {
      const knownMainIds = new Set(mainContext.knownMainSessionIds)
      if (effectiveMainSessionId) {
        knownMainIds.add(effectiveMainSessionId)
      }
      const result = await deleteOwnedSideChatSession(client, {
        targetSessionId: activeRecord.sessionId,
        currentMainSessionId: effectiveMainSessionId,
        knownMainSessionIds: knownMainIds
      })
      if (result.outcome === 'deleted' || result.outcome === 'closed-fallback') {
        createdFenceBySessionRef.current.delete(activeRecord.sessionId)
        updateSlot(scopeKey, () => EMPTY_SIDE_CHAT_SLOT)
      } else if (result.outcome === 'blocked') {
        updateSlot(scopeKey, (prev) => ({
          ...prev,
          errorMessage: `安全保护已拦截删除操作（${result.reason}）。`
        }))
      } else {
        updateSlot(scopeKey, (prev) => ({
          ...prev,
          errorMessage: `销毁临时会话失败：${result.reason}`
        }))
      }
    } finally {
      setIsDeleting(false)
      deleteLockRef.current = false
    }
  }, [
    activeRecord,
    client,
    connected,
    effectiveMainSessionId,
    mainContext.knownMainSessionIds,
    scopeKey,
    updateSlot
  ])

  /**
   * Lifecycle: "保留为正式分支" — removes sessionId from ownedSideChatSessionIds and closes drawer
   * so the branch stays visible in the workspace as an ordinary conversation branch.
   */
  const keepAsBranch = useCallback(() => {
    if (!activeRecord) {
      updateSlot(scopeKey, () => EMPTY_SIDE_CHAT_SLOT)
      return
    }
    const promotedSessionId = activeRecord.sessionId
    promoteOwnedSideChatToBranch(promotedSessionId)
    createdFenceBySessionRef.current.delete(promotedSessionId)
    updateSlot(scopeKey, () => EMPTY_SIDE_CHAT_SLOT)
    onKeepBranchFeedback?.('已保留为工作区正式分支')
    // Trigger a fresh tab list fetch on host if connected so workspace tabs reflect it smoothly.
    if (client && effectiveWorktreeId) {
      void callAgentSession(
        client,
        'session.tabs.list',
        { worktree: `id:${effectiveWorktreeId}` },
        6_000
      ).catch(() => undefined)
    }
  }, [activeRecord, client, effectiveWorktreeId, onKeepBranchFeedback, scopeKey, updateSlot])

  const contextBadge: SideChatContextBadge = useMemo(
    () =>
      resolveSideChatContextBadge(activeRecord, effectiveMainSessionId, effectiveMainWorking),
    [activeRecord, effectiveMainSessionId, effectiveMainWorking]
  )

  const hasActiveSession = activeRecord !== null
  const showCollapsedEdgeBadge =
    !slot.visible && (hasActiveSession || slot.pendingQuotes.length > 0 || slot.draft.trim().length > 0)

  return {
    visible: slot.visible,
    hasActiveSession,
    showCollapsedEdgeBadge,
    contextBadge,
    pendingQuotes: slot.pendingQuotes,
    draft: slot.draft,
    focusToken: slot.focusToken,
    messages: renderedMessages,
    isWorking,
    isLaunching,
    isDeleting,
    errorMessage: slot.errorMessage,
    noticeMessage: slot.noticeMessage,
    pendingApproval,
    openFromSelection,
    quoteFromDrawerSelection,
    reopenCollapsed,
    collapse,
    setDraft,
    removePendingQuote,
    sendQuestion,
    stopStreaming,
    allowPendingApprovalOnce,
    declinePendingApproval,
    destroyAndClose,
    keepAsBranch,
    dismissError
  }
}
