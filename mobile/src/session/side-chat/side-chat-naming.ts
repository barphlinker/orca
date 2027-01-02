import { callAgentSession } from '../native-chat/agent-session/mobile-structured-agent-session-rpc'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

export const SIDE_CHAT_TITLE_PREFIX = '[侧边问]'
export const DELETED_CHAT_TITLE_PREFIX = '[已删除]'

/**
 * Brief settle window between `agentSession.rename` and `agentSession.delete` so the desktop
 * renderer receives the immediate naming broadcast (`publishConversationName`) and persists the
 * `[已删除]` title into `IndexedDB('orca-thread-history')` before `delete` closes the tab.
 */
export const PRE_DELETE_RENAME_SETTLE_MS = 450

const RENAME_TIMEOUT_MS = 4_000
const MAX_SUMMARY_CHARS = 22

function cleanSnippetForTitle(raw: string): string {
  const collapsed = raw
    .replace(/\r\n|[\r\n\u2028\u2029]/g, ' ')
    .replace(/^[\s>#*\-`]+/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!collapsed) {
    return ''
  }
  const chars = Array.from(collapsed)
  if (chars.length <= MAX_SUMMARY_CHARS) {
    return collapsed
  }
  return `${chars.slice(0, MAX_SUMMARY_CHARS).join('').trimEnd()}…`
}

/** Formats the automatic title for a newly created side-chat session: `[侧边问] <摘要>`. */
export function formatSideChatTitle(input: {
  quotes?: readonly string[]
  question?: string | null
}): string {
  const firstQuote = input.quotes?.find((entry) => entry.trim().length > 0) ?? ''
  const rawSource = firstQuote || input.question || ''
  const summary = cleanSnippetForTitle(rawSource)
  return summary ? `${SIDE_CHAT_TITLE_PREFIX} ${summary}` : SIDE_CHAT_TITLE_PREFIX
}

/** Formats the desktop-visible title applied right before `agentSession.delete`: `[已删除] <原标题>`. */
export function formatDeletedChatTitle(currentTitle: string | null | undefined): string {
  const trimmed = (currentTitle ?? '').replace(/\s+/g, ' ').trim()
  if (!trimmed) {
    return `${DELETED_CHAT_TITLE_PREFIX} 对话`
  }
  if (/^\[?已删除\]?/u.test(trimmed)) {
    return trimmed
  }
  return `${DELETED_CHAT_TITLE_PREFIX} ${trimmed}`
}

/**
 * Best-effort `agentSession.rename` helper. Never throws so older hosts or transient errors cannot
 * block side-chat launch or permanent deletion.
 */
export async function renameAgentSessionBestEffort(
  client: RpcClient,
  sessionId: string,
  name: string,
  timeoutMs = RENAME_TIMEOUT_MS
): Promise<boolean> {
  const cleanSessionId = sessionId.trim()
  const cleanName = name.trim()
  if (!cleanSessionId || !cleanName) {
    return false
  }
  try {
    const result = await callAgentSession(
      client,
      'agentSession.rename',
      { sessionId: cleanSessionId, name: cleanName },
      timeoutMs,
      { failWhenDisconnected: true }
    )
    return result?.applied !== false
  } catch (error) {
    console.warn('[side-chat] best-effort agentSession.rename failed', {
      sessionId: cleanSessionId,
      error
    })
    return false
  }
}

function waitMs(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/**
 * Renames a conversation to `[已删除] <原标题>` immediately before `agentSession.delete`, then waits
 * briefly so desktop's `SidebarThreads` IndexedDB cache captures the deleted marker.
 */
export async function markChatTitleDeletedBeforeDelete(
  client: RpcClient,
  input: {
    sessionId: string
    currentTitle?: string | null
    settleMs?: number
  }
): Promise<boolean> {
  const deletedTitle = formatDeletedChatTitle(input.currentTitle)
  const renamed = await renameAgentSessionBestEffort(client, input.sessionId, deletedTitle)
  if (renamed) {
    await waitMs(input.settleMs ?? PRE_DELETE_RENAME_SETTLE_MS)
  }
  return renamed
}
