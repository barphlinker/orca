import { formatNativeChatQuote } from '../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'
import type { SideChatContextMode } from './owned-side-chat-store'

export const SIDE_CHAT_READ_ONLY_GUARD_START = '[ORCA_SIDE_CHAT_READONLY_GUARD]'
export const SIDE_CHAT_READ_ONLY_GUARD_END = '[/ORCA_SIDE_CHAT_READONLY_GUARD]'
export const SIDE_CHAT_CONTEXT_START = '[ORCA_SIDE_CHAT_CONTEXT]'
export const SIDE_CHAT_CONTEXT_END = '[/ORCA_SIDE_CHAT_CONTEXT]'

const MAX_REPLY_CONTEXT_CHARS = 8_000

/**
 * Red Line #2 — Read-only protection constraint.
 *
 * Verified against src/main/runtime/rpc/methods/structured-sessions/creation/structured-agent-session-create.ts:
 * `agentSession.create` rejects `options`/`optionsMode` whenever `forkFrom` is set, and Orca's chat
 * permission modes (`ask`, `accept-edits`, `auto`, `full-access`) have no native read-only/Plan mode.
 * Therefore we inject this explicit read-only constraint on the first message of every side session
 * (combined with best-effort `permissionMode: 'ask'` clamping and UI approval blocking).
 */
export const SIDE_CHAT_READ_ONLY_PREAMBLE = [
  SIDE_CHAT_READ_ONLY_GUARD_START,
  'You are answering a sidebar side-question alongside the user’s main conversation in the SAME worktree.',
  'STRICT READ-ONLY CONSTRAINTS (MUST OBEY WITHOUT EXCEPTION):',
  '1. Perform ONLY read-only analysis, explanation, reasoning, and reading/searching code or docs.',
  '2. NEVER edit, create, write, rename, or delete any file in the repository or filesystem.',
  '3. NEVER execute write/mutating shell commands, package installs, builds that alter files, or git write commands (add/commit/checkout/reset/stash/apply/rebase/etc.).',
  '4. When reading, inspecting, or searching files/scripts/data, ALWAYS prefer built-in read-only tools (Read, Grep, Glob, LS) instead of Bash/shell commands.',
  '5. If the user asks how to change code, explain or show code snippets in your reply instead of editing files.',
  '6. Answer concisely and directly in the same language as the user’s question.',
  SIDE_CHAT_READ_ONLY_GUARD_END
].join('\n')

function trimReplyContext(text: string): string {
  const normalized = text.trim()
  if (normalized.length <= MAX_REPLY_CONTEXT_CHARS) {
    return normalized
  }
  return `${normalized.slice(0, MAX_REPLY_CONTEXT_CHARS)}\n...(truncated)`
}

/**
 * Formats an outgoing message for the side-chat session:
 * - First turn: prepends the mandatory read-only guard; in standalone fallback mode, also packs
 *   the full text of the source AI reply so the agent has local context without touching main thread.
 * - All turns: formats attached selected snippet(s) as standard Markdown quotes before the user's question.
 */
export function buildSideChatOutgoingMessage(input: {
  question: string
  quotes: readonly string[]
  isFirstMessage: boolean
  contextMode: SideChatContextMode
  replyContextText?: string
  /** Optional main-chat delta turns / full reply context for reused or out-of-sync side sessions. */
  supplementalContext?: string | null
}): string {
  const sections: string[] = []
  let attachedContext = false
  if (input.isFirstMessage) {
    sections.push(SIDE_CHAT_READ_ONLY_PREAMBLE)
    const replyContext = input.replyContextText ? trimReplyContext(input.replyContextText) : ''
    if (input.contextMode === 'standalone' && replyContext) {
      sections.push(
        [
          SIDE_CHAT_CONTEXT_START,
          'Full AI reply excerpt from the main conversation (provided because this side chat uses standalone context):',
          replyContext,
          SIDE_CHAT_CONTEXT_END
        ].join('\n')
      )
      attachedContext = true
    }
  }
  const supplemental = input.supplementalContext?.trim() ?? ''
  if (supplemental && !attachedContext) {
    sections.push([SIDE_CHAT_CONTEXT_START, supplemental, SIDE_CHAT_CONTEXT_END].join('\n'))
  }
  const cleanQuotes = input.quotes.map((q) => q.trim()).filter(Boolean)
  const quoteBody = cleanQuotes.map((q) => formatNativeChatQuote(q).trimEnd()).join('\n\n')
  const question = input.question.trim()
  const userVisible = [quoteBody, question].filter(Boolean).join('\n\n')
  if (userVisible) {
    sections.push(userVisible)
  }
  return sections.join('\n\n')
}

const GUARD_BLOCK_RE =
  /\[ORCA_SIDE_CHAT_READONLY_GUARD\][\s\S]*?\[\/ORCA_SIDE_CHAT_READONLY_GUARD\]\s*/g
const CONTEXT_BLOCK_RE = /\[ORCA_SIDE_CHAT_CONTEXT\][\s\S]*?\[\/ORCA_SIDE_CHAT_CONTEXT\]\s*/g

/** Strips internal read-only/context wrappers when displaying the user's own bubble in the side drawer. */
export function stripSideChatInternalGuardForDisplay(rawText: string): string {
  return rawText.replace(GUARD_BLOCK_RE, '').replace(CONTEXT_BLOCK_RE, '').trim()
}

/**
 * Strict built-in read-only tool allowlist for side-chat auto-approval (Red Line #2).
 * NEVER include shell/command tools (Bash/Shell), file writers (Edit/Write/NotebookEdit), or MCP tools.
 */
const SAFE_READ_ONLY_APPROVAL_TOOLS = new Set([
  'read',
  'read_file',
  'grep',
  'grep_search',
  'glob',
  'find_by_name',
  'ls',
  'list_dir',
  'websearch',
  'web_search',
  'search_web',
  'webfetch',
  'web_fetch',
  'toolsearch',
  'tool_search',
  'notebookread'
])

const ALLOW_SINGLE_TOOL_TITLE_RE = /^Allow\s+([A-Za-z0-9_]+)\??$/i

/** Built-in file-mutating tools (underscore-stripped lowercase) that side-chat must NEVER offer a manual Allow button for. */
const EXPLICIT_MUTATING_APPROVAL_TOOLS = new Set([
  'edit',
  'multiedit',
  'write',
  'writefile',
  'writetofile',
  'notebookedit',
  'createfile',
  'deletefile',
  'removefile',
  'renamefile',
  'movefile',
  'patch',
  'applypatch',
  'replacefilecontent',
  'multireplacefilecontent'
])

export type SideChatApprovalPromptLike = {
  readonly title?: string
  readonly toolName?: string
  readonly detail?: string | null
  readonly description?: string
  readonly blockedPath?: string
  readonly personOnly?: true
  readonly subject?: unknown
  readonly matchedAskRule?: unknown
  readonly withoutCommand?: true
  readonly options?: readonly {
    readonly id: string
    readonly label: string
    readonly intent?: string
  }[]
}

function extractNormalizedApprovalToolName(body: SideChatApprovalPromptLike): string {
  const explicitTool = typeof body.toolName === 'string' ? body.toolName.trim() : ''
  if (explicitTool) {
    return explicitTool.toLowerCase()
  }
  const title = typeof body.title === 'string' ? body.title.trim() : ''
  const match = ALLOW_SINGLE_TOOL_TITLE_RE.exec(title)
  return match?.[1] ? match[1].toLowerCase() : ''
}

/**
 * Returns true ONLY when an approval prompt unambiguously requests a built-in pure read-only tool
 * with no person-only flag, no special subject (plan/url), no explicit user ask-rule, and a
 * single-use `allow_once` option.
 */
export function isSafeReadOnlySideChatApproval(body: SideChatApprovalPromptLike): boolean {
  if (
    body.personOnly === true ||
    body.subject !== undefined ||
    body.matchedAskRule !== undefined ||
    body.withoutCommand === true
  ) {
    return false
  }
  const normalizedTool = extractNormalizedApprovalToolName(body)
  if (!normalizedTool || !SAFE_READ_ONLY_APPROVAL_TOOLS.has(normalizedTool)) {
    return false
  }
  return findSingleUseAllowOptionId(body.options ?? []) !== null
}

/**
 * Returns true when the user may inspect the exact detail (e.g. a read-only `Bash` inspection command)
 * and manually grant a single-use `allow_once`. Explicit file-mutating tools (`Edit`/`Write`/etc.)
 * always return false so only Decline is offered.
 */
export function canManualAllowSideChatApprovalOnce(body: SideChatApprovalPromptLike): boolean {
  if (findSingleUseAllowOptionId(body.options ?? []) === null) {
    return false
  }
  const normalizedTool = extractNormalizedApprovalToolName(body).replace(/[_-]+/g, '')
  if (normalizedTool && EXPLICIT_MUTATING_APPROVAL_TOOLS.has(normalizedTool)) {
    return false
  }
  return true
}

/** Picks ONLY a single-use `allow_once` option (never `allow_always` / session-wide grants). */
export function findSingleUseAllowOptionId(
  options: readonly { readonly id: string; readonly label: string; readonly intent?: string }[]
): string | null {
  const byIntent = options.find((opt) => opt.intent === 'allow_once')
  if (byIntent) {
    return byIntent.id
  }
  const byExactId = options.find(
    (opt) => opt.intent === undefined && opt.id.trim().toLowerCase() === 'allow'
  )
  return byExactId?.id ?? null
}
