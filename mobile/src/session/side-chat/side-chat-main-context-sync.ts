import { isRootAgentJournalItem } from '../../../../src/shared/agent-session/journal/agent-session-journal-producer'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { isTextBlock } from '../../../../src/shared/native-chat/native-chat-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { callAgentSession } from '../native-chat/agent-session/mobile-structured-agent-session-rpc'
import type { OwnedSideChatRecord } from './owned-side-chat-store'

const MAX_MAIN_DELTA_CHARS = 12_000
const MAX_FALLBACK_REPLY_CHARS = 8_000
const MAIN_HISTORY_FETCH_LIMIT = 60

export type MainChatContextSyncResult = {
  readonly supplementalContext: string | null
  readonly nextSyncedMainSequence: number
}

function normalizeForContainment(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function truncateTail(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text
  }
  return `...(earlier turns truncated)\n${text.slice(text.length - maxChars)}`
}

function truncateHead(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text
  }
  return `${text.slice(0, maxChars)}\n...(truncated)`
}

/** Extracts plain text from a root user/assistant journal message item. */
export function extractJournalMessageText(item: AgentJournalRenderItem): string {
  if (item.body.kind !== 'message') {
    return ''
  }
  const parts: string[] = []
  for (const block of item.body.blocks) {
    if (isTextBlock(block) && block.text.trim()) {
      parts.push(block.text.trim())
    }
  }
  return parts.join('\n\n')
}

function isRootDialogueMessage(item: AgentJournalRenderItem): boolean {
  return (
    item.body.kind === 'message' &&
    (item.body.role === 'user' || item.body.role === 'assistant') &&
    isRootAgentJournalItem(item)
  )
}

function formatDialogueEntries(items: readonly AgentJournalRenderItem[]): string {
  const sections: string[] = []
  for (const item of items) {
    if (!isRootDialogueMessage(item)) {
      continue
    }
    const text = extractJournalMessageText(item)
    if (!text) {
      continue
    }
    const roleLabel = item.body.kind === 'message' && item.body.role === 'user' ? 'User' : 'Assistant'
    sections.push(`${roleLabel}:\n${text}`)
  }
  return sections.join('\n\n')
}

function itemsCoverQuotedSelection(
  items: readonly AgentJournalRenderItem[],
  quotedReplyId: string | null | undefined,
  quotedSnippets: readonly string[]
): boolean {
  const cleanReplyId = quotedReplyId?.trim() ?? ''
  if (cleanReplyId && items.some((item) => item.itemId === cleanReplyId)) {
    return true
  }
  const probes = quotedSnippets
    .map((q) => normalizeForContainment(q))
    .filter((q) => q.length >= 6)
    .map((q) => q.slice(0, 64))
  if (probes.length === 0) {
    return false
  }
  const combined = normalizeForContainment(
    items.map((item) => extractJournalMessageText(item)).join('\n')
  )
  return probes.every((probe) => combined.includes(probe))
}

/**
 * Pure planner computing the supplemental main-chat context needed for a reused side-chat turn:
 * - For forked sessions with a known main-chat sequence watermark (`afterMainSequence > 0`),
 *   emits only the chronological delta turns created in the main chat AFTER the fork / last sync.
 * - Whenever a new main-chat selection's source reply isn't already covered by either the forked
 *   history (`<= afterMainSequence`) or the delta turns, also attaches the full source reply text.
 * - Avoids resending already-synced history or bloating plain in-drawer follow-ups.
 */
export function buildMainChatDeltaContext(input: {
  readonly items: readonly AgentJournalRenderItem[]
  readonly afterMainSequence: number | undefined
  readonly hasMainSelectionContext: boolean
  readonly quotedReplyId?: string | null
  readonly quotedSnippets?: readonly string[]
  readonly quotedReplyText?: string
  readonly maxChars?: number
}): MainChatContextSyncResult {
  const maxChars = input.maxChars ?? MAX_MAIN_DELTA_CHARS
  const afterSeq =
    typeof input.afterMainSequence === 'number' && input.afterMainSequence > 0
      ? input.afterMainSequence
      : 0
  let latestMainSequence = afterSeq
  for (const item of input.items) {
    if (typeof item.sequence === 'number' && item.sequence > latestMainSequence) {
      latestMainSequence = item.sequence
    }
  }

  const snippets = input.quotedSnippets ?? []
  const replyText = input.quotedReplyText?.trim() ?? ''
  const parts: string[] = []

  if (afterSeq > 0) {
    const inheritedItems = input.items.filter(
      (item) => isRootDialogueMessage(item) && item.sequence <= afterSeq
    )
    const deltaItems = input.items.filter(
      (item) => isRootDialogueMessage(item) && item.sequence > afterSeq
    )
    const formattedDelta = formatDialogueEntries(deltaItems)
    if (formattedDelta) {
      parts.push(
        `Main conversation updates after this side chat was forked/synced:\n${truncateTail(formattedDelta, maxChars)}`
      )
    }

    if (input.hasMainSelectionContext && replyText) {
      const coveredInInherited = itemsCoverQuotedSelection(
        inheritedItems,
        input.quotedReplyId,
        snippets
      )
      const coveredInDelta =
        formattedDelta.length > 0 &&
        itemsCoverQuotedSelection(deltaItems, input.quotedReplyId, snippets)
      if (!coveredInInherited && !coveredInDelta) {
        parts.push(
          `Full AI reply from the main conversation containing the user's selected quote:\n${truncateHead(replyText, MAX_FALLBACK_REPLY_CHARS)}`
        )
      }
    }
  } else if (input.hasMainSelectionContext && replyText) {
    // Legacy persisted side-chat record without main watermark, or main history unavailable:
    // always provide the quoted reply text so the AI has complete local context.
    parts.push(
      `Full AI reply from the main conversation containing the user's selected quote:\n${truncateHead(replyText, MAX_FALLBACK_REPLY_CHARS)}`
    )
  }

  if (parts.length === 0) {
    return { supplementalContext: null, nextSyncedMainSequence: latestMainSequence }
  }
  return {
    supplementalContext: truncateTail(parts.join('\n\n'), maxChars + MAX_FALLBACK_REPLY_CHARS),
    nextSyncedMainSequence: latestMainSequence
  }
}

/**
 * Fetches incremental main-chat context for a side-chat turn when needed:
 * - Reused forked side-chat: pulls main chat turns created after `record.lastSyncedMainSequence`
 *   and falls back to the full quoted reply prose if the host history is unreachable or incomplete.
 * - Reused standalone side-chat with a new main-chat selection: attaches the newly quoted reply.
 * - Freshly forked session whose fork point didn't cover the quoted reply: attaches `replyText`.
 */
export async function resolveSideChatSupplementalContext(input: {
  readonly client: RpcClient
  readonly record: OwnedSideChatRecord
  readonly mainSessionId: string | null
  readonly reusedExistingRecord: boolean
  readonly freshForkCoveredQuotedReply: boolean
  readonly hasMainSelectionContext: boolean
  readonly quotedReplyId?: string | null
  readonly quotedSnippets: readonly string[]
  readonly quotedReplyText: string
}): Promise<MainChatContextSyncResult> {
  const existingWatermark = input.record.lastSyncedMainSequence ?? 0
  const replyText = input.quotedReplyText.trim()

  if (!input.reusedExistingRecord) {
    if (
      input.record.contextMode === 'forked' &&
      !input.freshForkCoveredQuotedReply &&
      input.hasMainSelectionContext &&
      replyText
    ) {
      return {
        supplementalContext: `Full AI reply from the main conversation containing the user's selected quote:\n${truncateHead(replyText, MAX_FALLBACK_REPLY_CHARS)}`,
        nextSyncedMainSequence: existingWatermark
      }
    }
    return { supplementalContext: null, nextSyncedMainSequence: existingWatermark }
  }

  if (input.record.contextMode === 'standalone') {
    if (input.hasMainSelectionContext && replyText) {
      return {
        supplementalContext: `Full AI reply from the main conversation containing the user's selected quote:\n${truncateHead(replyText, MAX_FALLBACK_REPLY_CHARS)}`,
        nextSyncedMainSequence: existingWatermark
      }
    }
    return { supplementalContext: null, nextSyncedMainSequence: existingWatermark }
  }

  // Reused forked side-chat: fetch main history tail to sync any turns added after fork/last sync.
  const mainId = input.mainSessionId?.trim() ?? ''
  if (!mainId || mainId === '__standalone__') {
    return buildMainChatDeltaContext({
      items: [],
      afterMainSequence: existingWatermark,
      hasMainSelectionContext: input.hasMainSelectionContext,
      quotedReplyId: input.quotedReplyId,
      quotedSnippets: input.quotedSnippets,
      quotedReplyText: replyText
    })
  }

  let items: AgentJournalRenderItem[] = []
  try {
    const history = await callAgentSession(
      input.client,
      'agentSession.history',
      { sessionId: mainId, direction: 'tail', limit: MAIN_HISTORY_FETCH_LIMIT },
      5_000,
      { failWhenDisconnected: true }
    )
    if (history && 'page' in history && Array.isArray(history.page?.items)) {
      items = history.page.items
    }
  } catch {
    // Best effort: fall back to quotedReplyText if the main history read fails.
  }

  return buildMainChatDeltaContext({
    items,
    afterMainSequence: existingWatermark,
    hasMainSelectionContext: input.hasMainSelectionContext,
    quotedReplyId: input.quotedReplyId,
    quotedSnippets: input.quotedSnippets,
    quotedReplyText: replyText
  })
}
