import type { MobileWebShellSideChatRequestPayload } from '../../../modules/orca-mobile-web-shell/src/index'
import type { actionableStructuredApproval } from '../native-chat/input/prompts/mobile-structured-actionable-prompt'
import type { OwnedSideChatRecord, SideChatContextMode } from './owned-side-chat-store'
import type { SideChatRenderMessage } from './side-chat-markdown-html'

export type SideChatUiSlot = {
  visible: boolean
  pendingQuotes: string[]
  draft: string
  replyId: string | null
  replyText: string
  hasMainSelectionContext: boolean
  focusToken: number
  errorMessage: string | null
  noticeMessage: string | null
  optimisticUserMessages: { id: string; markdown: string }[]
}

export const EMPTY_SIDE_CHAT_SLOT: SideChatUiSlot = {
  visible: false,
  pendingQuotes: [],
  draft: '',
  replyId: null,
  replyText: '',
  hasMainSelectionContext: false,
  focusToken: 0,
  errorMessage: null,
  noticeMessage: null,
  optimisticUserMessages: []
}

export function appendQuoteToSideChatSlot(
  prev: SideChatUiSlot,
  input: {
    readonly snippet: string
    readonly replyId?: string | null
    readonly replyText?: string
    readonly fromMainSelection?: boolean
  }
): SideChatUiSlot {
  const lastQuote = prev.pendingQuotes[prev.pendingQuotes.length - 1]
  const nextQuotes =
    lastQuote === input.snippet ? prev.pendingQuotes : [...prev.pendingQuotes, input.snippet]
  return {
    ...prev,
    visible: true,
    pendingQuotes: nextQuotes,
    replyId: input.replyId ?? prev.replyId,
    replyText: input.replyText || prev.replyText,
    hasMainSelectionContext: input.fromMainSelection === true || prev.hasMainSelectionContext,
    focusToken: prev.focusToken + 1,
    errorMessage: null
  }
}

export function standaloneFallbackNotice(reason: string): string {
  return reason === 'main-chat-working'
    ? '主线正在生成回复，已自动切换为独立上下文（附带该条回复正文）。'
    : '当前会话暂不支持分叉，已自动切换为独立上下文（附带该条回复正文）。'
}

export type SideChatContextBadge = {
  readonly kind: 'forked' | 'standalone' | 'pending-fork' | 'pending-standalone'
  readonly label: string
}

export type SideChatPendingApproval = {
  readonly title: string
  readonly detail: string | null
  readonly canManualAllowOnce: boolean
}

export type MobileSideChatController = {
  readonly visible: boolean
  readonly hasActiveSession: boolean
  readonly showCollapsedEdgeBadge: boolean
  readonly contextBadge: SideChatContextBadge
  readonly pendingQuotes: readonly string[]
  readonly draft: string
  readonly focusToken: number
  readonly messages: readonly SideChatRenderMessage[]
  readonly isWorking: boolean
  readonly isLaunching: boolean
  readonly isDeleting: boolean
  readonly errorMessage: string | null
  readonly noticeMessage: string | null
  readonly pendingApproval: SideChatPendingApproval | null
  readonly openFromSelection: (payload: MobileWebShellSideChatRequestPayload) => void
  readonly quoteFromDrawerSelection: (text: string) => void
  readonly reopenCollapsed: () => void
  readonly collapse: () => void
  readonly setDraft: (text: string) => void
  readonly removePendingQuote: (index: number) => void
  readonly sendQuestion: () => Promise<void>
  readonly stopStreaming: () => Promise<void>
  readonly allowPendingApprovalOnce: () => Promise<void>
  readonly declinePendingApproval: () => Promise<void>
  readonly destroyAndClose: () => Promise<void>
  readonly keepAsBranch: () => void
  readonly dismissError: () => void
}

export function resolveSideChatContextBadge(
  activeRecord: OwnedSideChatRecord | null,
  effectiveMainSessionId: string | null,
  effectiveMainWorking: boolean
): SideChatContextBadge {
  if (activeRecord) {
    const mode: SideChatContextMode = activeRecord.contextMode
    return mode === 'forked'
      ? { kind: 'forked', label: '已继承主线上下文' }
      : { kind: 'standalone', label: '独立上下文' }
  }
  if (effectiveMainWorking || !effectiveMainSessionId) {
    return { kind: 'pending-standalone', label: '独立上下文' }
  }
  return { kind: 'pending-fork', label: '将继承主线上下文' }
}

export function extractSideChatApprovalTitle(
  pendingApproval: ReturnType<typeof actionableStructuredApproval>
): string | null {
  if (!pendingApproval) {
    return null
  }
  const body = pendingApproval.body as Record<string, unknown>
  const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : null
  const command =
    typeof body.command === 'string' && body.command.trim() ? body.command.trim() : null
  return title ?? command ?? '工具执行审批请求'
}

export function extractSideChatApprovalDetail(
  pendingApproval: ReturnType<typeof actionableStructuredApproval>
): string | null {
  if (!pendingApproval) {
    return null
  }
  const body = pendingApproval.body
  const candidates = [body.detail, body.blockedPath, body.description]
  for (const raw of candidates) {
    if (typeof raw === 'string' && raw.trim()) {
      const clean = raw.trim()
      return clean.length > 360 ? `${clean.slice(0, 360)}…` : clean
    }
  }
  return null
}
