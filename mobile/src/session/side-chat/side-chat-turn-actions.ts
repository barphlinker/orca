import { AGENT_SESSION_FOUNDING_FENCE } from '../../../../src/shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { runningStructuredAgentSessionTurnId } from '../../../../src/shared/agent-session/view/structured-agent-session-live-turn'
import type { StructuredAgentSessionState } from '../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  callAgentSession,
  requestStructuredAgentSessionMutation
} from '../native-chat/agent-session/mobile-structured-agent-session-rpc'
import { sendMobileStructuredAgentSessionMessage } from '../native-chat/agent-session/mobile-structured-agent-session-send'
import { structuredSessionOperationId } from '../native-chat/agent-session/structured-session-operation-id'
import type { actionableStructuredApproval } from '../native-chat/input/prompts/mobile-structured-actionable-prompt'
import { structuredApprovalResponseTarget } from '../native-chat/input/prompts/mobile-structured-agent-prompts'
import {
  getOwnedSideChatForMain,
  updateOwnedSideChatRecord,
  type OwnedSideChatRecord
} from './owned-side-chat-store'
import { resolveSideChatSupplementalContext } from './side-chat-main-context-sync'
import { formatSideChatTitle } from './side-chat-naming'
import {
  buildSideChatOutgoingMessage,
  canManualAllowSideChatApprovalOnce,
  findSingleUseAllowOptionId,
  isSafeReadOnlySideChatApproval,
  stripSideChatInternalGuardForDisplay
} from './side-chat-read-only-guard'
import { launchOwnedSideChatSession } from './side-chat-session-launch'
import { standaloneFallbackNotice, type SideChatUiSlot } from './side-chat-types'

type SideChatApprovalItem = NonNullable<ReturnType<typeof actionableStructuredApproval>>

/** MutationEnvelope requires expectedRuntimeFence to be a positive integer (> 0) or null; never 0. */
export function normalizeSideChatRuntimeFence(fence: number | null | undefined): number {
  return typeof fence === 'number' && Number.isInteger(fence) && fence > 0
    ? fence
    : AGENT_SESSION_FOUNDING_FENCE
}

async function fetchLiveSessionFence(
  client: RpcClient,
  sessionId: string
): Promise<number | null> {
  try {
    const history = await callAgentSession(
      client,
      'agentSession.history',
      { sessionId, direction: 'tail', limit: 1 },
      6_000,
      { failWhenDisconnected: true }
    )
    const fence =
      history && typeof history === 'object' && 'fence' in history
        ? (history as { fence?: unknown }).fence
        : undefined
    if (typeof fence === 'number' && Number.isInteger(fence) && fence > 0) {
      return fence
    }
  } catch {
    // Best-effort refresh only.
  }
  return null
}

export async function sendSideChatMessageWithFenceRetry(input: {
  client: RpcClient
  sessionId: string
  initialFence: number | null
  readLatestFence: () => number | null
  text: string
}): Promise<{ accepted: boolean; errorMessage: string | null }> {
  let sendError: string | null = null
  const attempt = async (fenceToUse: number) => {
    sendError = null
    return sendMobileStructuredAgentSessionMessage({
      client: input.client,
      sessionId: input.sessionId,
      expectedRuntimeFence: fenceToUse,
      text: input.text,
      attachments: [],
      // Durable timestamped operation ID required by agent-session-operation-ledger.
      clientMessageId: structuredSessionOperationId(),
      onError: (msg) => {
        sendError = msg
      }
    })
  }
  const firstFence = normalizeSideChatRuntimeFence(input.initialFence)
  let outcome = await attempt(firstFence)
  if (outcome !== 'accepted') {
    const liveFence =
      input.readLatestFence() ?? (await fetchLiveSessionFence(input.client, input.sessionId))
    const retryFence = liveFence !== null ? normalizeSideChatRuntimeFence(liveFence) : null
    if (retryFence !== null && retryFence !== firstFence) {
      outcome = await attempt(retryFence)
    }
  }
  return {
    accepted: outcome === 'accepted',
    errorMessage: outcome === 'accepted' ? null : (sendError ?? '消息发送未确认，请检查连接后重试。')
  }
}

export async function stopSideChatTurn(input: {
  client: RpcClient
  sessionId: string
  state: StructuredAgentSessionState
  fallbackFence: number
}): Promise<void> {
  const fence = normalizeSideChatRuntimeFence(input.state.fence ?? input.fallbackFence)
  const turnId = runningStructuredAgentSessionTurnId(input.state)
  await requestStructuredAgentSessionMutation({
    client: input.client,
    method: 'agentSession.cancel',
    fingerprintMethod: 'agentSession.cancel',
    sessionId: input.sessionId,
    expectedRuntimeFence: fence,
    fields: turnId ? { turnId } : {},
    timeoutMs: 10_000
  }).catch(() => undefined)
}

export async function declineSideChatApproval(input: {
  client: RpcClient
  sessionId: string
  approval: SideChatApprovalItem
  fence: number
}): Promise<void> {
  const options = input.approval.body.options ?? []
  const denyOption =
    options.find((opt) => /deny|reject|decline|cancel|no/i.test(`${opt.id} ${opt.label}`)) ??
    options[options.length - 1]
  if (!denyOption) {
    return
  }
  const target = structuredApprovalResponseTarget(denyOption.id, input.approval)
  if (!target) {
    return
  }
  await requestStructuredAgentSessionMutation({
    client: input.client,
    method: 'agentSession.respondToApproval',
    fingerprintMethod: 'agentSession.respondTo:approval',
    sessionId: input.sessionId,
    expectedRuntimeFence: normalizeSideChatRuntimeFence(input.fence),
    fields: {
      ...target,
      ...(input.approval.body.declineFeedback
        ? {
            feedback:
              'Read-only side chat: file modifications and write commands are not allowed. Use Read, Grep, or Glob to inspect files instead of Bash.'
          }
        : {})
    },
    timeoutMs: 10_000
  }).catch(() => undefined)
}

/**
 * Single-use auto-approval strictly gated behind `isSafeReadOnlySideChatApproval` + `allow_once`.
 * Returns true if the read-only approval RPC was accepted, false if skipped or failed.
 */
export async function approveReadOnlySideChatApprovalOnce(input: {
  client: RpcClient
  sessionId: string
  approval: SideChatApprovalItem
  fence: number
}): Promise<boolean> {
  if (!isSafeReadOnlySideChatApproval(input.approval.body)) {
    return false
  }
  return sendSingleUseApprovalOnce(input)
}

/**
 * Manual single-use approval (`allow_once`) after the user inspects a non-file-mutating command
 * (e.g. a read-only `Bash` lookup). Still blocks explicit file-write tools (`Edit`/`Write`/etc.).
 */
export async function manuallyAllowSideChatApprovalOnce(input: {
  client: RpcClient
  sessionId: string
  approval: SideChatApprovalItem
  fence: number
}): Promise<boolean> {
  if (!canManualAllowSideChatApprovalOnce(input.approval.body)) {
    return false
  }
  return sendSingleUseApprovalOnce(input)
}

async function sendSingleUseApprovalOnce(input: {
  client: RpcClient
  sessionId: string
  approval: SideChatApprovalItem
  fence: number
}): Promise<boolean> {
  const allowOptionId = findSingleUseAllowOptionId(input.approval.body.options ?? [])
  if (!allowOptionId) {
    return false
  }
  const target = structuredApprovalResponseTarget(allowOptionId, input.approval)
  if (!target) {
    return false
  }
  const result = await requestStructuredAgentSessionMutation({
    client: input.client,
    method: 'agentSession.respondToApproval',
    fingerprintMethod: 'agentSession.respondTo:approval',
    sessionId: input.sessionId,
    expectedRuntimeFence: normalizeSideChatRuntimeFence(input.fence),
    fields: target,
    timeoutMs: 10_000
  }).catch(() => ({ status: 'failed' as const }))
  return result.status === 'accepted'
}

export async function dispatchSideChatQuestion(input: {
  readonly client: RpcClient
  readonly hostId: string
  readonly worktreeId: string
  readonly mainSessionId: string | null
  readonly mainAgent: string | null
  readonly mainChatWorking: boolean
  readonly activeRecord: OwnedSideChatRecord | null
  readonly slot: SideChatUiSlot
  readonly questionText: string
  readonly quotes: readonly string[]
  readonly createdFenceBySession: Map<string, number>
  readonly readLatestFence: () => number | null
  readonly onLaunchingChange: (launching: boolean) => void
  readonly onNotice: (notice: string) => void
  readonly onOptimisticSend: (userDisplay: string) => void
}): Promise<{ readonly accepted: boolean; readonly errorMessage: string | null }> {
  let record: OwnedSideChatRecord | null = input.mainSessionId
    ? getOwnedSideChatForMain(input.hostId, input.worktreeId, input.mainSessionId)
    : input.activeRecord
  const reusedExistingRecord = record !== null
  let freshForkCoveredQuotedReply = true
  let runtimeFence: number | null =
    record !== null
      ? normalizeSideChatRuntimeFence(
          input.readLatestFence() ?? input.createdFenceBySession.get(record.sessionId)
        )
      : null

  if (!record) {
    input.onLaunchingChange(true)
    const launched = await launchOwnedSideChatSession({
      client: input.client,
      hostId: input.hostId,
      worktreeId: input.worktreeId,
      mainSessionId: input.mainSessionId ?? '__standalone__',
      agent: input.mainAgent,
      mainChatWorking: input.mainChatWorking,
      replyId: input.slot.replyId,
      initialTitle: formatSideChatTitle({ quotes: input.quotes, question: input.questionText })
    })
    input.onLaunchingChange(false)
    if (launched.kind === 'failed') {
      return { accepted: false, errorMessage: `创建侧边会话失败：${launched.message}` }
    }
    record = launched.record
    runtimeFence = launched.fence
    freshForkCoveredQuotedReply = launched.forkCoveredQuotedReply !== false
    input.createdFenceBySession.set(record.sessionId, launched.fence)
    if (record.contextMode === 'standalone' && launched.fallbackReason) {
      input.onNotice(standaloneFallbackNotice(launched.fallbackReason))
    }
  }

  const contextSync = await resolveSideChatSupplementalContext({
    client: input.client,
    record,
    mainSessionId: input.mainSessionId,
    reusedExistingRecord,
    freshForkCoveredQuotedReply,
    hasMainSelectionContext: input.slot.hasMainSelectionContext,
    quotedReplyId: input.slot.replyId,
    quotedSnippets: input.quotes,
    quotedReplyText: input.slot.replyText
  })

  const isFirstMessage = !record.hasSentFirstMessage
  const outgoingText = buildSideChatOutgoingMessage({
    question: input.questionText,
    quotes: input.quotes,
    isFirstMessage,
    contextMode: record.contextMode,
    replyContextText: input.slot.replyText,
    supplementalContext: contextSync.supplementalContext
  })
  input.onOptimisticSend(stripSideChatInternalGuardForDisplay(outgoingText))

  const sendResult = await sendSideChatMessageWithFenceRetry({
    client: input.client,
    sessionId: record.sessionId,
    initialFence: runtimeFence,
    readLatestFence: input.readLatestFence,
    text: outgoingText
  })

  if (sendResult.accepted) {
    const nextMainSeq = contextSync.nextSyncedMainSequence
    const shouldAdvanceSeq = nextMainSeq > (record.lastSyncedMainSequence ?? 0)
    if (isFirstMessage || shouldAdvanceSeq) {
      updateOwnedSideChatRecord(record.sessionId, {
        ...(isFirstMessage ? { hasSentFirstMessage: true } : {}),
        ...(shouldAdvanceSeq ? { lastSyncedMainSequence: nextMainSeq } : {})
      })
    }
  }
  return sendResult
}
