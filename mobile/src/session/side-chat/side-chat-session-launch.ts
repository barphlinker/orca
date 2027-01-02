import type {
  AgentSessionAttachResult,
  AgentSessionMutationResult
} from '../../../../src/shared/agent-session/agent-session-wire'
import { isTuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../src/shared/agent-launch/catalog/tui-agent'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../src/shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { AGENT_SESSION_FOUNDING_FENCE } from '../../../../src/shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { createOrcaSessionId } from '../../../../src/shared/agent-session/identity/orca-session-address'
import { isRootAgentJournalItem } from '../../../../src/shared/agent-session/journal/agent-session-journal-producer'
import {
  isAgentSessionCreateAdmissionRefusal,
  isAgentSessionForkSourceAdmissionRefusal,
  isDefinitiveAgentSessionCreateRefusal
} from '../../../../src/shared/agent-session/failures/agent-session-definitive-refusal'
import {
  structuredAgentSessionCreateParams,
  type StructuredAgentSessionForkSource
} from '../../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { randomV4Uuid } from '../../platform/random-v4-uuid'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { rememberMobileCreatedStructuredSession } from '../native-chat/agent-session/mobile-created-structured-sessions'
import {
  callAgentSession,
  requestStructuredAgentSessionMutation
} from '../native-chat/agent-session/mobile-structured-agent-session-rpc'
import { structuredAgentSessionCreate } from '../native-chat/agent-session/mobile-structured-create-operations'
import {
  registerOwnedSideChatSession,
  unregisterOwnedSideChatSession,
  updateOwnedSideChatRecord,
  type OwnedSideChatRecord,
  type SideChatContextMode
} from './owned-side-chat-store'
import { renameAgentSessionBestEffort, SIDE_CHAT_TITLE_PREFIX } from './side-chat-naming'

const CREATE_TIMEOUT_MS = 15_000

export type SideChatLaunchResult =
  | {
      readonly kind: 'created'
      readonly record: OwnedSideChatRecord
      readonly fence: number
      readonly forkCoveredQuotedReply?: boolean
      readonly fallbackReason?: string
    }
  | {
      readonly kind: 'failed'
      readonly message: string
    }

type RawCreateOutcome =
  | { readonly ok: true; readonly value: AgentSessionAttachResult }
  | { readonly ok: false; readonly preCommitRefusal: boolean; readonly message: string }

function normalizeWorktreeSelector(worktreeId: string): string {
  return worktreeId.startsWith('id:') ? worktreeId : `id:${worktreeId}`
}

function resolveAgent(agent: string | null | undefined): TuiAgent {
  if (agent && isTuiAgent(agent)) {
    return agent
  }
  return 'claude'
}

function highestSequenceOf(attach: AgentSessionAttachResult): number {
  const items = attach.page?.items
  if (!Array.isArray(items) || items.length === 0) {
    return 0
  }
  let maxSeq = 0
  for (const item of items) {
    if (typeof item.sequence === 'number' && item.sequence > maxSeq) {
      maxSeq = item.sequence
    }
  }
  return maxSeq
}

type ResolvedForkTarget = {
  readonly throughItemId: string
  readonly mainSequence: number
  readonly matchedRequestedReply: boolean
}

/**
 * Resolves a valid forkable assistant item ID in the main session.
 * Prefers the DOM replyId when it matches a journal item; otherwise falls back to the latest
 * finished root assistant message in the main session history.
 */
async function resolveForkThroughItemId(
  client: RpcClient,
  mainSessionId: string,
  candidateReplyId: string | null | undefined
): Promise<ResolvedForkTarget | null> {
  const trimmedCandidate = candidateReplyId?.trim() ?? ''
  try {
    const history = await callAgentSession(
      client,
      'agentSession.history',
      { sessionId: mainSessionId, direction: 'tail', limit: 60 },
      8_000,
      { failWhenDisconnected: true }
    )
    const items =
      history && 'page' in history && Array.isArray(history.page?.items) ? history.page.items : []
    if (trimmedCandidate) {
      const exact = items.find(
        (item) =>
          item.itemId === trimmedCandidate &&
          item.body.kind === 'message' &&
          item.body.role === 'assistant'
      )
      if (exact) {
        return {
          throughItemId: exact.itemId,
          mainSequence: typeof exact.sequence === 'number' ? exact.sequence : 0,
          matchedRequestedReply: true
        }
      }
    }
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const item = items[i]
      if (
        item &&
        item.body.kind === 'message' &&
        item.body.role === 'assistant' &&
        isRootAgentJournalItem(item)
      ) {
        return {
          throughItemId: item.itemId,
          mainSequence: typeof item.sequence === 'number' ? item.sequence : 0,
          matchedRequestedReply: !trimmedCandidate
        }
      }
    }
    return trimmedCandidate
      ? { throughItemId: trimmedCandidate, mainSequence: 0, matchedRequestedReply: true }
      : null
  } catch {
    return trimmedCandidate
      ? { throughItemId: trimmedCandidate, mainSequence: 0, matchedRequestedReply: true }
      : null
  }
}

async function sendCreateOnce(
  client: RpcClient,
  args: {
    sessionId: string
    worktree: string
    agent: TuiAgent
    forkFrom?: StructuredAgentSessionForkSource
  }
): Promise<RawCreateOutcome> {
  const params = structuredAgentSessionCreateParams({
    sessionId: args.sessionId,
    worktree: args.worktree,
    agent: args.agent,
    ...(args.forkFrom ? { forkFrom: args.forkFrom } : {}),
    randomUuid: randomV4Uuid
  })
  rememberMobileCreatedStructuredSession(params.envelope.sessionId, args.worktree)
  let response
  let priorUnknown = false
  try {
    response = await structuredAgentSessionCreate.request(client, params, {
      timeoutMs: CREATE_TIMEOUT_MS,
      budgetSpansConnect: true
    })
  } catch {
    priorUnknown = true
    try {
      response = await structuredAgentSessionCreate.request(client, params, {
        timeoutMs: CREATE_TIMEOUT_MS,
        budgetSpansConnect: true
      })
    } catch (error) {
      return {
        ok: false,
        preCommitRefusal: false,
        message: error instanceof Error ? error.message : 'Failed to create side chat session'
      }
    }
  }

  if (!response || typeof response !== 'object' || typeof response.ok !== 'boolean') {
    return { ok: false, preCommitRefusal: false, message: 'Unexpected host response' }
  }
  if (!response.ok) {
    const err = response.error as { code?: unknown; message?: unknown } | undefined
    const code = typeof err?.code === 'string' ? err.code : ''
    const message = typeof err?.message === 'string' ? err.message : 'Host refused side chat'
    return {
      ok: false,
      preCommitRefusal: !priorUnknown && isDefinitiveAgentSessionCreateRefusal(code),
      message
    }
  }
  const result = response.result as AgentSessionMutationResult<AgentSessionAttachResult>
  if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') {
    return { ok: false, preCommitRefusal: false, message: 'Malformed side chat create result' }
  }
  if (!result.ok) {
    const refusal = result.refusal
    const code = typeof refusal?.code === 'string' ? refusal.code : ''
    const message =
      typeof refusal?.message === 'string' ? refusal.message : 'Host refused side chat creation'
    const preCommit =
      !priorUnknown &&
      (refusal?.createAttemptRefusedBeforeCommit === true ||
        isAgentSessionForkSourceAdmissionRefusal(refusal) ||
        isAgentSessionCreateAdmissionRefusal(refusal) ||
        isDefinitiveAgentSessionCreateRefusal(code))
    return { ok: false, preCommitRefusal: preCommit, message }
  }
  if (!result.value || typeof result.value.sessionId !== 'string' || !result.value.sessionId) {
    return { ok: false, preCommitRefusal: false, message: 'Missing side chat session id' }
  }
  return { ok: true, value: result.value }
}

/**
 * Secondary read-only defense (Red Line #2): best-effort clamp permissionMode to `ask` so a side
 * chat forked from an `accept-edits`/`full-access` main session cannot silently write files.
 * Swallows errors on hosts/agents that do not support permissionMode setOption.
 */
function clampSideChatPermissionToAskBestEffort(
  client: RpcClient,
  sessionId: string,
  fence: number
): void {
  void requestStructuredAgentSessionMutation({
    client,
    method: 'agentSession.setOption',
    fingerprintMethod: 'agentSession.setOption',
    sessionId,
    expectedRuntimeFence: fence,
    fields: {
      key: AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
      value: 'ask'
    },
    timeoutMs: 6_000
  }).catch(() => undefined)
}

/**
 * Creates a single ephemeral side-chat session for a main conversation:
 * - Pre-registers sessionId in ownedSideChatSessionIds BEFORE sending agentSession.create
 *   so BridgeHost filters out desktop's tab-activation push immediately (Red Line #4).
 * - Tries Fork first when the main session is idle & forkable; gracefully falls back to a
 *   standalone session when the main thread is streaming or Fork is refused/unsupported.
 */
export async function launchOwnedSideChatSession(input: {
  client: RpcClient
  hostId: string
  worktreeId: string
  mainSessionId: string
  agent: string | null | undefined
  mainChatWorking: boolean
  replyId: string | null | undefined
  initialTitle?: string
}): Promise<SideChatLaunchResult> {
  const worktree = normalizeWorktreeSelector(input.worktreeId)
  const agent = resolveAgent(input.agent)
  const title = input.initialTitle?.trim() || SIDE_CHAT_TITLE_PREFIX

  let fallbackReason: string | undefined
  const canTryFork = Boolean(input.mainSessionId) && !input.mainChatWorking

  if (canTryFork) {
    const forkTarget = await resolveForkThroughItemId(
      input.client,
      input.mainSessionId,
      input.replyId
    )
    if (forkTarget) {
      const forkSessionId = createOrcaSessionId(randomV4Uuid)
      const draftRecord: OwnedSideChatRecord = {
        sessionId: forkSessionId,
        hostId: input.hostId,
        worktreeId: input.worktreeId,
        mainSessionId: input.mainSessionId,
        agent,
        contextMode: 'forked',
        createdAt: Date.now(),
        baseSequence: 0,
        ...(forkTarget.mainSequence > 0 ? { lastSyncedMainSequence: forkTarget.mainSequence } : {}),
        hasSentFirstMessage: false,
        title
      }
      // Pre-register BEFORE RPC so incoming tab broadcasts never hijack the main WebView.
      registerOwnedSideChatSession(draftRecord)
      const forkResult = await sendCreateOnce(input.client, {
        sessionId: forkSessionId,
        worktree,
        agent,
        forkFrom: { sessionId: input.mainSessionId, throughItemId: forkTarget.throughItemId }
      })
      if (forkResult.ok) {
        const baseSequence = highestSequenceOf(forkResult.value)
        updateOwnedSideChatRecord(forkSessionId, {
          baseSequence,
          ...(forkTarget.mainSequence > 0
            ? { lastSyncedMainSequence: forkTarget.mainSequence }
            : {}),
          title
        })
        const fence =
          typeof forkResult.value.fence === 'number' && forkResult.value.fence > 0
            ? forkResult.value.fence
            : AGENT_SESSION_FOUNDING_FENCE
        clampSideChatPermissionToAskBestEffort(input.client, forkSessionId, fence)
        await renameAgentSessionBestEffort(input.client, forkSessionId, title, 3_000)
        return {
          kind: 'created',
          record: { ...draftRecord, baseSequence, title },
          fence,
          forkCoveredQuotedReply: forkTarget.matchedRequestedReply
        }
      }
      if (forkResult.preCommitRefusal) {
        unregisterOwnedSideChatSession(forkSessionId)
      }
      fallbackReason = forkResult.message
    } else {
      fallbackReason = 'no-forkable-reply'
    }
  } else if (input.mainChatWorking) {
    fallbackReason = 'main-chat-working'
  }

  // Graceful fallback: create an isolated standalone session (Red Line #4).
  const standaloneSessionId = createOrcaSessionId(randomV4Uuid)
  const standaloneMode: SideChatContextMode = 'standalone'
  const standaloneRecord: OwnedSideChatRecord = {
    sessionId: standaloneSessionId,
    hostId: input.hostId,
    worktreeId: input.worktreeId,
    mainSessionId: input.mainSessionId,
    agent,
    contextMode: standaloneMode,
    createdAt: Date.now(),
    baseSequence: 0,
    hasSentFirstMessage: false,
    title
  }
  registerOwnedSideChatSession(standaloneRecord)
  const standaloneResult = await sendCreateOnce(input.client, {
    sessionId: standaloneSessionId,
    worktree,
    agent
  })
  if (standaloneResult.ok) {
    const baseSequence = highestSequenceOf(standaloneResult.value)
    updateOwnedSideChatRecord(standaloneSessionId, { baseSequence, title })
    const fence =
      typeof standaloneResult.value.fence === 'number' && standaloneResult.value.fence > 0
        ? standaloneResult.value.fence
        : AGENT_SESSION_FOUNDING_FENCE
    clampSideChatPermissionToAskBestEffort(input.client, standaloneSessionId, fence)
    await renameAgentSessionBestEffort(input.client, standaloneSessionId, title, 3_000)
    return {
      kind: 'created',
      record: { ...standaloneRecord, baseSequence, title },
      fence,
      fallbackReason
    }
  }
  if (standaloneResult.preCommitRefusal) {
    unregisterOwnedSideChatSession(standaloneSessionId)
  }
  return { kind: 'failed', message: standaloneResult.message }
}
