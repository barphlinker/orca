import type { OrcaChatDeleteResult } from '../../../../src/shared/agent-session/chat-deletion/orca-chat-delete'
import { callAgentSession } from '../native-chat/agent-session/mobile-structured-agent-session-rpc'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  isOwnedSideChatSessionId,
  unregisterOwnedSideChatSession
} from './owned-side-chat-store'
import type { ObservedWorkspaceTab } from './side-chat-bridge-filter'
import {
  resolveLongPressedChatTab,
  type TabLongPressMatchInput
} from './mobile-workspace-tab-match'
import { markChatTitleDeletedBeforeDelete } from './side-chat-naming'

const DELETE_TIMEOUT_MS = 120_000

export type WorkspaceChatPermanentDeleteResult =
  | { readonly outcome: 'deleted' }
  | { readonly outcome: 'failed'; readonly message: string }

type OrcaChatDeleteRefusal = Extract<OrcaChatDeleteResult, { outcome: 'refused' }>['reason']

function refusalMessageZh(reason: OrcaChatDeleteRefusal): string {
  switch (reason) {
    case 'home':
      return '该会话是智能体主对话（Home），无法直接删除。'
    case 'group':
      return '该会话属于群组房间成员对话，无法单独删除。'
    case 'workers':
      return '该会话仍有运行中的工作任务，请先停止后再删除。'
    case 'unavailable':
      return '桌面端当前无法删除此对话，请稍后重试。'
    case 'not-found':
      return '该对话已被删除。'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseObservedTabsFromHostReply(
  reply: unknown,
  worktreeId: string
): ObservedWorkspaceTab[] {
  if (!isRecord(reply) || !Array.isArray(reply.tabs)) {
    return []
  }
  const activeTabId = typeof reply.activeTabId === 'string' ? reply.activeTabId : null
  const out: ObservedWorkspaceTab[] = []
  for (const item of reply.tabs) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.type !== 'string') {
      continue
    }
    const sessionId =
      item.type === 'agent-session' && typeof item.sessionId === 'string' ? item.sessionId : null
    if (sessionId && isOwnedSideChatSessionId(sessionId)) {
      continue
    }
    out.push({
      tabId: item.id,
      type: item.type,
      sessionId,
      title: typeof item.title === 'string' ? item.title : '',
      isActive: activeTabId !== null ? item.id === activeTabId : item.isActive === true,
      forked: item.forked === true,
      agent: typeof item.agent === 'string' ? item.agent : null,
      worktreeId
    })
  }
  return out
}

/**
 * Resolves a long-pressed tab from observed bridge snapshots first; if missing (e.g. cold cache),
 * fetches a fresh `session.tabs.list` from the host and resolves against it.
 */
export async function resolveLongPressedChatTabWithFallback(input: {
  observedTabs: readonly ObservedWorkspaceTab[]
  event: TabLongPressMatchInput
  client: RpcClient | null
  worktreeId: string | null
}): Promise<ObservedWorkspaceTab | null> {
  const immediate = resolveLongPressedChatTab(input.observedTabs, input.event)
  if (immediate) {
    return immediate
  }
  if (!input.client || !input.worktreeId) {
    return null
  }
  try {
    const worktree = input.worktreeId.startsWith('id:')
      ? input.worktreeId
      : `id:${input.worktreeId}`
    const reply = await input.client.sendRequest(
      'session.tabs.list',
      { worktree },
      { timeoutMs: 4_000, failWhenDisconnected: true }
    )
    if (!reply.ok) {
      return null
    }
    const freshTabs = parseObservedTabsFromHostReply(reply.result, input.worktreeId)
    return resolveLongPressedChatTab(freshTabs, input.event)
  } catch {
    return null
  }
}

/**
 * Permanently deletes a user-confirmed workspace chat tab:
 * 1. Renames the session to `[已删除] <原标题>` and waits briefly so Desktop's `SidebarThreads`
 *    IndexedDB cache captures the deleted marker.
 * 2. Calls `agentSession.delete` to remove the chat, its journal, and its tabs on the host.
 * 3. Refreshes the worktree tab list best-effort so mobile stays in sync.
 */
export async function permanentlyDeleteWorkspaceChatTab(
  client: RpcClient,
  input: {
    sessionId: string
    title: string
    worktreeId?: string | null
    /** Override for tests; defaults to PRE_DELETE_RENAME_SETTLE_MS in production. */
    renameSettleMs?: number
  }
): Promise<WorkspaceChatPermanentDeleteResult> {
  const sessionId = input.sessionId.trim()
  if (!sessionId) {
    return { outcome: 'failed', message: '未识别到有效对话 ID。' }
  }

  await markChatTitleDeletedBeforeDelete(client, {
    sessionId,
    currentTitle: input.title,
    ...(input.renameSettleMs !== undefined ? { settleMs: input.renameSettleMs } : {})
  })

  try {
    const result = await callAgentSession(
      client,
      'agentSession.delete',
      { sessionId },
      DELETE_TIMEOUT_MS,
      { failWhenDisconnected: true }
    )
    if (result.outcome === 'deleted' || result.reason === 'not-found') {
      unregisterOwnedSideChatSession(sessionId)
      if (input.worktreeId) {
        const worktree = input.worktreeId.startsWith('id:')
          ? input.worktreeId
          : `id:${input.worktreeId}`
        void callAgentSession(client, 'session.tabs.list', { worktree }, 5_000).catch(
          () => undefined
        )
      }
      return { outcome: 'deleted' }
    }
    return { outcome: 'failed', message: refusalMessageZh(result.reason) }
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
    if (code === 'method_not_found' || code === 'not_supported' || code === 'forbidden') {
      return {
        outcome: 'failed',
        message: '当前桌面端版本不支持从手机端永久删除对话，请升级桌面端 Orca。'
      }
    }
    return {
      outcome: 'failed',
      message: error instanceof Error && error.message ? error.message : '永久删除对话失败，请稍后重试。'
    }
  }
}
