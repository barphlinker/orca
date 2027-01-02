import { describe, expect, it } from 'vitest'
import {
  buildSideChatOutgoingMessage,
  canManualAllowSideChatApprovalOnce,
  findSingleUseAllowOptionId,
  isSafeReadOnlySideChatApproval,
  SIDE_CHAT_CONTEXT_START,
  SIDE_CHAT_READ_ONLY_GUARD_START,
  stripSideChatInternalGuardForDisplay
} from './side-chat-read-only-guard'

describe('side-chat-read-only-guard (Red Line #2)', () => {
  it('injects strict read-only preamble on first forked message and strips it for display', () => {
    const outgoing = buildSideChatOutgoingMessage({
      question: '这里为什么要用平方根？',
      quotes: ['line 1\nline 2'],
      isFirstMessage: true,
      contextMode: 'forked',
      replyContextText: 'Full reply should not be duplicated in forked mode'
    })

    expect(outgoing).toContain(SIDE_CHAT_READ_ONLY_GUARD_START)
    expect(outgoing).toContain('NEVER edit, create, write, rename, or delete any file')
    expect(outgoing).not.toContain(SIDE_CHAT_CONTEXT_START)
    expect(outgoing).toContain('> line 1\n> line 2')
    expect(outgoing).toContain('这里为什么要用平方根？')

    const display = stripSideChatInternalGuardForDisplay(outgoing)
    expect(display).not.toContain(SIDE_CHAT_READ_ONLY_GUARD_START)
    expect(display).toBe('> line 1\n> line 2\n\n这里为什么要用平方根？')
  })

  it('includes full reply context on first message in standalone fallback mode', () => {
    const outgoing = buildSideChatOutgoingMessage({
      question: '解释下这个复杂度',
      quotes: ['O(n log n)'],
      isFirstMessage: true,
      contextMode: 'standalone',
      replyContextText: 'Merge sort takes O(n log n) in worst case.'
    })

    expect(outgoing).toContain(SIDE_CHAT_READ_ONLY_GUARD_START)
    expect(outgoing).toContain(SIDE_CHAT_CONTEXT_START)
    expect(outgoing).toContain('Merge sort takes O(n log n) in worst case.')

    const display = stripSideChatInternalGuardForDisplay(outgoing)
    expect(display).toBe('> O(n log n)\n\n解释下这个复杂度')
  })

  it('does not repeat read-only guard on subsequent follow-up turns', () => {
    const followUp = buildSideChatOutgoingMessage({
      question: '那空间复杂度呢？',
      quotes: ['extra quote'],
      isFirstMessage: false,
      contextMode: 'forked'
    })

    expect(followUp).not.toContain(SIDE_CHAT_READ_ONLY_GUARD_START)
    expect(followUp).toBe('> extra quote\n\n那空间复杂度呢？')
  })

  it('wraps supplemental main-chat delta context on reused follow-ups and strips it from display', () => {
    const followUp = buildSideChatOutgoingMessage({
      question: '这个没看懂，再具体点',
      quotes: ['相位噪声 → 10.2°'],
      isFirstMessage: false,
      contextMode: 'forked',
      supplementalContext: 'Main conversation updates:\nAssistant:\n信噪比 15 dB -> 0.178 rad -> 10.2°'
    })

    expect(followUp).not.toContain(SIDE_CHAT_READ_ONLY_GUARD_START)
    expect(followUp).toContain(SIDE_CHAT_CONTEXT_START)
    expect(followUp).toContain('信噪比 15 dB')
    expect(stripSideChatInternalGuardForDisplay(followUp)).toBe(
      '> 相位噪声 → 10.2°\n\n这个没看懂，再具体点'
    )
  })

  it('auto-approves strictly whitelisted pure read-only tools with allow_once only', () => {
    const standardOptions = [
      { id: 'allow', label: 'Allow', intent: 'allow_once' },
      { id: 'allowForSession', label: 'Allow for this session', intent: 'allow_always' },
      { id: 'deny', label: 'Deny', intent: 'reject_once' }
    ]

    expect(
      isSafeReadOnlySideChatApproval({
        title: 'Allow Grep?',
        toolName: 'Grep',
        options: standardOptions
      })
    ).toBe(true)
    expect(
      isSafeReadOnlySideChatApproval({
        title: 'Allow Read?',
        options: standardOptions
      })
    ).toBe(true)
    expect(
      isSafeReadOnlySideChatApproval({
        title: 'Allow Glob?',
        toolName: 'Glob',
        options: standardOptions
      })
    ).toBe(true)
    expect(findSingleUseAllowOptionId(standardOptions)).toBe('allow')

    // Never picks allow_always when allow_once is absent.
    expect(
      isSafeReadOnlySideChatApproval({
        title: 'Allow Grep?',
        toolName: 'Grep',
        options: [{ id: 'allowForSession', label: 'Allow always', intent: 'allow_always' }]
      })
    ).toBe(false)
  })

  it('never auto-approves mutating, shell, MCP, personOnly, ask-rule or unknown approvals', () => {
    const opts = [
      { id: 'allow', label: 'Allow', intent: 'allow_once' },
      { id: 'deny', label: 'Deny', intent: 'reject_once' }
    ]
    const dangerousCases = [
      { title: 'Allow Bash?', toolName: 'Bash', options: opts },
      { title: 'Allow Edit?', toolName: 'Edit', options: opts },
      { title: 'Allow Write?', toolName: 'Write', options: opts },
      { title: 'Allow NotebookEdit?', toolName: 'NotebookEdit', options: opts },
      { title: 'Allow Grep?', toolName: 'Bash', options: opts },
      { title: 'Allow mcp__fs__read?', toolName: 'mcp__fs__read', options: opts },
      { title: 'Allow Grep?', toolName: 'Grep', personOnly: true as const, options: opts },
      { title: 'Allow Grep?', toolName: 'Grep', subject: { kind: 'plan', text: 'x' }, options: opts },
      {
        title: 'Allow Grep?',
        toolName: 'Grep',
        matchedAskRule: { source: 'user', toolName: 'Grep' },
        options: opts
      },
      { title: 'Allow Grep?', toolName: 'Grep', withoutCommand: true as const, options: opts },
      { title: 'Allow Grep and Bash?', options: opts }
    ]

    for (const candidate of dangerousCases) {
      expect(isSafeReadOnlySideChatApproval(candidate)).toBe(false)
    }
  })

  it('allows manual allow_once for Bash inspection while denying manual allow for explicit file writers', () => {
    const opts = [
      { id: 'allow', label: 'Allow', intent: 'allow_once' },
      { id: 'deny', label: 'Deny', intent: 'reject_once' }
    ]

    expect(
      canManualAllowSideChatApprovalOnce({
        title: 'Allow Bash?',
        toolName: 'Bash',
        detail: 'head -n 40 sim.py',
        options: opts
      })
    ).toBe(true)

    for (const writer of ['Edit', 'MultiEdit', 'Write', 'write_file', 'NotebookEdit', 'ApplyPatch', 'apply_patch']) {
      expect(
        canManualAllowSideChatApprovalOnce({
          title: `Allow ${writer}?`,
          toolName: writer,
          options: opts
        })
      ).toBe(false)
    }

    // Never allows manual allow if only allow_always is offered.
    expect(
      canManualAllowSideChatApprovalOnce({
        title: 'Allow Bash?',
        toolName: 'Bash',
        options: [{ id: 'allowForSession', label: 'Allow always', intent: 'allow_always' }]
      })
    ).toBe(false)
  })
})
