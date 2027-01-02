import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  __resetOwnedSideChatStoreForTests,
  assertCanDeleteOwnedSideChat,
  deleteOwnedSideChatSession,
  getOwnedSideChatForMain,
  isOwnedSideChatSessionId,
  promoteOwnedSideChatToBranch,
  registerOwnedSideChatSession
} from './owned-side-chat-store'

vi.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>()
  return {
    default: {
      getItem: vi.fn(async (key: string) => store.get(key) ?? null),
      setItem: vi.fn(async (key: string, value: string) => {
        store.set(key, value)
      }),
      removeItem: vi.fn(async (key: string) => {
        store.delete(key)
      })
    }
  }
})

function mockClient(sendRequest: RpcClient['sendRequest']): RpcClient {
  return {
    sendRequest,
    subscribe: vi.fn(() => () => undefined),
    getState: () => 'connected',
    onStateChange: () => () => undefined
  } as unknown as RpcClient
}

describe('owned-side-chat-store (Red Lines #1 & #3)', () => {
  beforeEach(() => {
    __resetOwnedSideChatStoreForTests()
  })

  it('tracks a single active side session per main conversation for reuse (Red Line #1)', () => {
    registerOwnedSideChatSession({
      sessionId: 'side-1',
      hostId: 'host-a',
      worktreeId: 'wt-1',
      mainSessionId: 'main-1',
      agent: 'claude',
      contextMode: 'forked',
      createdAt: 100,
      baseSequence: 12,
      hasSentFirstMessage: false
    })

    const found = getOwnedSideChatForMain('host-a', 'wt-1', 'main-1')
    expect(found?.sessionId).toBe('side-1')
    expect(getOwnedSideChatForMain('host-a', 'wt-1', 'main-2')).toBeNull()
    expect(isOwnedSideChatSessionId('side-1')).toBe(true)
    expect(isOwnedSideChatSessionId('main-1')).toBe(false)
  })

  it('refuses registering the main session ID as an owned side session', () => {
    expect(() =>
      registerOwnedSideChatSession({
        sessionId: 'main-1',
        hostId: 'host-a',
        worktreeId: 'wt-1',
        mainSessionId: 'main-1',
        agent: 'claude',
        contextMode: 'forked',
        createdAt: 100,
        baseSequence: 0,
        hasSentFirstMessage: false
      })
    ).toThrow()
  })

  it('blocks deletion unless target is in ownedSideChatSessionIds AND strictly != mainSessionId (Red Line #3)', async () => {
    registerOwnedSideChatSession({
      sessionId: 'side-owned',
      hostId: 'host-a',
      worktreeId: 'wt-1',
      mainSessionId: 'main-1',
      agent: 'claude',
      contextMode: 'forked',
      createdAt: 100,
      baseSequence: 5,
      hasSentFirstMessage: true,
      title: '[侧边问] 测试片段'
    })

    const sendRequest = vi.fn(async (method: string) => {
      if (method === 'agentSession.rename') {
        return { ok: true as const, result: { name: '[已删除] [侧边问] 测试片段', applied: true } }
      }
      return { ok: true as const, result: { outcome: 'deleted' } }
    })
    const client = mockClient(sendRequest as unknown as RpcClient['sendRequest'])

    // 1. Unknown / unowned session -> blocked, zero RPC calls
    const unowned = await deleteOwnedSideChatSession(client, {
      targetSessionId: 'main-1',
      currentMainSessionId: 'main-1'
    })
    expect(unowned).toEqual({ outcome: 'blocked', reason: 'not-in-owned-side-chat-whitelist' })
    expect(sendRequest).not.toHaveBeenCalled()

    // 2. Target matches currentMainSessionId even if listed -> blocked, zero RPC calls
    const matchesCurrent = assertCanDeleteOwnedSideChat({
      targetSessionId: 'side-owned',
      currentMainSessionId: 'side-owned'
    })
    expect(matchesCurrent).toEqual({
      allowed: false,
      reason: 'target-matches-current-main-session'
    })

    // 3. Target in knownMainSessionIds -> blocked, zero RPC calls
    const inKnownMain = await deleteOwnedSideChatSession(client, {
      targetSessionId: 'side-owned',
      currentMainSessionId: 'main-1',
      knownMainSessionIds: new Set(['main-1', 'side-owned'])
    })
    expect(inKnownMain).toEqual({ outcome: 'blocked', reason: 'target-in-known-main-sessions' })
    expect(sendRequest).not.toHaveBeenCalled()

    // 4. Valid owned side session -> allowed, marks title `[已删除]` then calls agentSession.delete
    const deleted = await deleteOwnedSideChatSession(client, {
      targetSessionId: 'side-owned',
      currentMainSessionId: 'main-1',
      knownMainSessionIds: new Set(['main-1']),
      renameSettleMs: 0
    })
    expect(deleted).toEqual({ outcome: 'deleted' })
    expect(sendRequest).toHaveBeenCalledTimes(2)
    expect(sendRequest).toHaveBeenNthCalledWith(
      1,
      'agentSession.rename',
      { sessionId: 'side-owned', name: '[已删除] [侧边问] 测试片段' },
      expect.objectContaining({ failWhenDisconnected: true })
    )
    expect(sendRequest).toHaveBeenNthCalledWith(
      2,
      'agentSession.delete',
      { sessionId: 'side-owned' },
      expect.objectContaining({ failWhenDisconnected: true })
    )
    expect(isOwnedSideChatSessionId('side-owned')).toBe(false)
  })

  it('removes session from owned whitelist when promoted to an official branch', async () => {
    registerOwnedSideChatSession({
      sessionId: 'side-promote',
      hostId: 'host-a',
      worktreeId: 'wt-1',
      mainSessionId: 'main-1',
      agent: 'claude',
      contextMode: 'forked',
      createdAt: 100,
      baseSequence: 5,
      hasSentFirstMessage: true
    })

    expect(promoteOwnedSideChatToBranch('side-promote')).toBe(true)
    expect(isOwnedSideChatSessionId('side-promote')).toBe(false)

    // Once promoted, deletion through side-chat guard MUST be blocked!
    const sendRequest = vi.fn()
    const client = mockClient(sendRequest as unknown as RpcClient['sendRequest'])
    const blocked = await deleteOwnedSideChatSession(client, {
      targetSessionId: 'side-promote',
      currentMainSessionId: 'main-1'
    })
    expect(blocked).toEqual({ outcome: 'blocked', reason: 'not-in-owned-side-chat-whitelist' })
    expect(sendRequest).not.toHaveBeenCalled()
  })
})
