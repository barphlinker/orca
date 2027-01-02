import {
  isTextBlock,
  nativeChatSemanticRowId,
  type NativeChatMessage
} from '../../../../src/shared/native-chat/native-chat-types'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session/journal/agent-session-journal-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isOwnedSideChatSessionId, type OwnedSideChatRecord } from './owned-side-chat-store'
import type { SideChatRenderMessage } from './side-chat-markdown-html'
import { stripSideChatInternalGuardForDisplay } from './side-chat-read-only-guard'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function extractMessageText(message: NativeChatMessage): string {
  const parts: string[] = []
  for (const block of message.blocks) {
    if (isTextBlock(block) && block.text) {
      parts.push(block.text)
    }
  }
  return parts.join('\n\n')
}

export function buildSideOnlyItemIdSet(
  activeRecord: OwnedSideChatRecord | null,
  items: readonly AgentJournalRenderItem[]
): ReadonlySet<string> | null {
  if (!activeRecord || activeRecord.contextMode === 'standalone' || activeRecord.baseSequence <= 0) {
    return null
  }
  const ids = new Set<string>()
  for (const item of items) {
    if (item.sequence > activeRecord.baseSequence) {
      ids.add(item.itemId)
    }
  }
  return ids
}

export function projectSideChatMessages(args: {
  messages: readonly NativeChatMessage[]
  sideOnlyItemIds: ReadonlySet<string> | null
  optimisticUserMessages: readonly { readonly id: string; readonly markdown: string }[]
  isWorking: boolean
}): SideChatRenderMessage[] {
  const out: SideChatRenderMessage[] = []
  let pendingReasoning: string[] = []
  const lastMsg = args.messages[args.messages.length - 1]
  for (const msg of args.messages) {
    if (msg.role !== 'user' && msg.role !== 'assistant' && msg.role !== 'reasoning') {
      continue
    }
    const semanticId = nativeChatSemanticRowId(msg)
    if (
      args.sideOnlyItemIds !== null &&
      !args.sideOnlyItemIds.has(msg.id) &&
      !args.sideOnlyItemIds.has(semanticId)
    ) {
      continue
    }
    const rawText = extractMessageText(msg)
    if (msg.role === 'reasoning') {
      if (rawText.trim()) {
        pendingReasoning.push(rawText.trim())
      }
      continue
    }
    if (msg.role === 'user') {
      pendingReasoning = []
      const display = stripSideChatInternalGuardForDisplay(rawText)
      if (display) {
        out.push({ id: msg.id, role: 'user', markdown: display })
      }
      continue
    }
    const reasoning = pendingReasoning.length > 0 ? pendingReasoning.join('\n\n') : undefined
    pendingReasoning = []
    if (!rawText.trim() && !reasoning) {
      continue
    }
    out.push({
      id: msg.id,
      role: 'assistant',
      markdown: rawText,
      reasoning,
      streaming: args.isWorking && msg === lastMsg
    })
  }
  if (pendingReasoning.length > 0) {
    out.push({
      id: 'reasoning:live',
      role: 'assistant',
      markdown: '',
      reasoning: pendingReasoning.join('\n\n'),
      streaming: args.isWorking
    })
  }
  for (const opt of args.optimisticUserMessages) {
    const normalizedOpt = opt.markdown.trim()
    const alreadyEchoed = out.some(
      (m) => m.role === 'user' && m.markdown.trim() === normalizedOpt
    )
    if (!alreadyEchoed) {
      out.push({ id: opt.id, role: 'user', markdown: opt.markdown })
    }
  }
  return out
}

export async function discoverActiveMainSessionTab(
  client: RpcClient,
  worktreeId: string,
  fallbackAgent: string | null
): Promise<{
  worktreeId: string
  mainSessionId: string
  mainAgent: string | null
  mainChatWorking: boolean
} | null> {
  try {
    const response = await client.sendRequest(
      'session.tabs.list',
      { worktree: `id:${worktreeId}` },
      { timeoutMs: 6_000 }
    )
    if (!response.ok || !isRecord(response.result) || !Array.isArray(response.result.tabs)) {
      return null
    }
    const tabs = (response.result.tabs as unknown[]).filter(isRecord)
    const activeId =
      typeof response.result.activeTabId === 'string' ? response.result.activeTabId : null
    const candidate =
      tabs.find(
        (t) =>
          t.id === activeId &&
          t.type === 'agent-session' &&
          typeof t.sessionId === 'string' &&
          !isOwnedSideChatSessionId(t.sessionId)
      ) ??
      tabs.find(
        (t) =>
          t.type === 'agent-session' &&
          typeof t.sessionId === 'string' &&
          !isOwnedSideChatSessionId(t.sessionId)
      )
    if (!candidate || typeof candidate.sessionId !== 'string') {
      return null
    }
    return {
      worktreeId,
      mainSessionId: candidate.sessionId,
      mainAgent: typeof candidate.agent === 'string' ? candidate.agent : fallbackAgent,
      mainChatWorking: false
    }
  } catch {
    return null
  }
}
