import { describe, expect, it } from 'vitest'
import {
  createSideChatBridgeInterceptor,
  sanitizeSessionTabsPayload,
  type ObservedMainSessionContext,
  type ObservedWorkspaceTab
} from './side-chat-bridge-filter'
import { resolveLongPressedChatTab } from './mobile-workspace-tab-match'

describe('side-chat-bridge-filter (Red Line #4)', () => {
  it('strips owned side-chat tabs and restores main activeTabId without following activation', () => {
    const owned = new Set(['side-123'])
    const rawSnapshot = {
      worktree: 'id:wt-1',
      activeTabId: 'agent-session:side-123',
      activeTabType: 'agent-session',
      navigationIntent: 'follow',
      tabs: [
        {
          type: 'agent-session',
          id: 'agent-session:main-1',
          sessionId: 'main-1',
          agent: 'claude',
          isActive: false
        },
        {
          type: 'agent-session',
          id: 'agent-session:side-123',
          sessionId: 'side-123',
          agent: 'claude',
          isActive: true
        }
      ],
      tabGroups: [
        {
          id: 'g-1',
          activeTabId: 'agent-session:side-123',
          tabOrder: ['agent-session:main-1', 'agent-session:side-123'],
          recentTabIds: ['agent-session:side-123', 'agent-session:main-1']
        }
      ]
    }

    const sanitized = sanitizeSessionTabsPayload(
      rawSnapshot,
      owned,
      'agent-session:main-1'
    ) as Record<string, unknown>

    expect(sanitized.activeTabId).toBe('agent-session:main-1')
    expect(sanitized.activeTabType).toBe('agent-session')
    expect(sanitized.navigationIntent).toBeUndefined()
    expect(sanitized.tabs).toEqual([
      {
        type: 'agent-session',
        id: 'agent-session:main-1',
        sessionId: 'main-1',
        agent: 'claude',
        isActive: true
      }
    ])
    expect(sanitized.tabGroups).toEqual([
      {
        id: 'g-1',
        activeTabId: 'agent-session:main-1',
        tabOrder: ['agent-session:main-1'],
        recentTabIds: ['agent-session:main-1']
      }
    ])
  })

  it('observes main session context and filters reconnect snapshots in BridgeHost interceptor', () => {
    const owned = new Set<string>()
    let observed: ObservedMainSessionContext | null = null
    const interceptor = createSideChatBridgeInterceptor({
      getOwnedSessionIds: () => owned,
      onContextChange: (ctx) => {
        observed = ctx
      },
      initialWorktreeId: 'wt-1'
    })

    // Initial main tab list establishes mainSessionId + mainTabId.
    interceptor.transformReply(
      'session.tabs.list',
      { worktree: 'id:wt-1' },
      {
        id: 'req-1',
        ok: true,
        result: {
          worktree: 'id:wt-1',
          activeTabId: 'agent-session:main-1',
          activeTabType: 'agent-session',
          tabs: [
            {
              type: 'agent-session',
              id: 'agent-session:main-1',
              sessionId: 'main-1',
              agent: 'codex',
              isActive: true,
              chatStatus: { working: false }
            }
          ]
        }
      }
    )

    expect(observed).toMatchObject({
      worktreeId: 'wt-1',
      mainSessionId: 'main-1',
      mainTabId: 'agent-session:main-1',
      mainAgent: 'codex',
      mainChatWorking: false
    })

    // Side chat is created and desktop pushes an activation event on reconnect.
    owned.add('side-999')
    const eventOut = interceptor.transformEvent(
      'session.tabs.subscribe',
      { worktree: 'id:wt-1' },
      {
        type: 'snapshot',
        result: {
          worktree: 'id:wt-1',
          activeTabId: 'agent-session:side-999',
          activeTabType: 'agent-session',
          navigationIntent: 'follow',
          tabs: [
            {
              type: 'agent-session',
              id: 'agent-session:main-1',
              sessionId: 'main-1',
              agent: 'codex',
              isActive: false
            },
            {
              type: 'agent-session',
              id: 'agent-session:side-999',
              sessionId: 'side-999',
              agent: 'codex',
              isActive: true
            }
          ]
        }
      }
    ) as { result: { activeTabId: string; tabs: unknown[]; navigationIntent?: string } }

    expect(eventOut.result.activeTabId).toBe('agent-session:main-1')
    expect(eventOut.result.navigationIntent).toBeUndefined()
    expect(eventOut.result.tabs).toHaveLength(1)
    expect(interceptor.getContext().mainSessionId).toBe('main-1')
    expect(interceptor.getContext().tabs).toHaveLength(1)
  })

  it('resolves long-pressed forked vs main chat tabs accurately and ignores terminal tabs', () => {
    const tabs: ObservedWorkspaceTab[] = [
      {
        tabId: 'agent-session:main-1',
        type: 'agent-session',
        sessionId: 'main-1',
        title: '你好，你现在是什么模型',
        isActive: true,
        forked: false,
        agent: 'claude',
        worktreeId: 'wt-1'
      },
      {
        tabId: 'agent-session:fork-1',
        type: 'agent-session',
        sessionId: 'fork-1',
        title: '你好，你现在是什么模型',
        isActive: false,
        forked: true,
        agent: 'claude',
        worktreeId: 'wt-1'
      },
      {
        tabId: 'terminal:t-1',
        type: 'terminal',
        sessionId: null,
        title: 'zsh',
        isActive: false,
        forked: false,
        agent: null,
        worktreeId: 'wt-1'
      }
    ]

    // Long-pressing the forked row must resolve to fork-1 even when titles match main-1.
    expect(
      resolveLongPressedChatTab(tabs, {
        closeTitle: '你好，你现在是什么模型',
        rowAriaLabel: '分支 · 你好，你现在是什么模型',
        isSelected: false,
        isForked: true,
        domRowIndex: 1,
        sameTitleOrdinal: 0
      })?.sessionId
    ).toBe('fork-1')

    // Long-pressing the active main row resolves to main-1.
    expect(
      resolveLongPressedChatTab(tabs, {
        closeTitle: '你好，你现在是什么模型',
        rowAriaLabel: '你好，你现在是什么模型',
        isSelected: true,
        isForked: false,
        domRowIndex: 0,
        sameTitleOrdinal: 0
      })?.sessionId
    ).toBe('main-1')

    // Long-pressing a terminal tab returns null (never triggers permanent chat deletion).
    expect(
      resolveLongPressedChatTab(tabs, {
        closeTitle: 'zsh',
        rowAriaLabel: 'zsh',
        isSelected: false,
        isForked: false,
        domRowIndex: 2,
        sameTitleOrdinal: 0
      })
    ).toBeNull()
  })
})
