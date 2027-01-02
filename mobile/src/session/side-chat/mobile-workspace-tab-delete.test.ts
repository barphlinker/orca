import { describe, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { permanentlyDeleteWorkspaceChatTab } from './mobile-workspace-tab-delete'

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

describe('mobile-workspace-tab-delete', () => {
  it('renames the chat with [已删除] prefix before calling agentSession.delete', async () => {
    const calls: Array<{ method: string; params: unknown }> = []
    const sendRequest = vi.fn(async (method: string, params: unknown) => {
      calls.push({ method, params })
      if (method === 'agentSession.rename') {
        return { ok: true as const, result: { name: '[已删除] 你好，你现在是什么模型', applied: true } }
      }
      if (method === 'agentSession.delete') {
        return { ok: true as const, result: { outcome: 'deleted' } }
      }
      return { ok: true as const, result: { tabs: [] } }
    })
    const client = mockClient(sendRequest as unknown as RpcClient['sendRequest'])

    const outcome = await permanentlyDeleteWorkspaceChatTab(client, {
      sessionId: 'orca:chat-42',
      title: '你好，你现在是什么模型',
      worktreeId: 'wt-1',
      renameSettleMs: 0
    })

    expect(outcome).toEqual({ outcome: 'deleted' })
    expect(calls[0]).toEqual({
      method: 'agentSession.rename',
      params: { sessionId: 'orca:chat-42', name: '[已删除] 你好，你现在是什么模型' }
    })
    expect(calls[1]).toEqual({
      method: 'agentSession.delete',
      params: { sessionId: 'orca:chat-42' }
    })
  })

  it('still executes agentSession.delete even if pre-delete rename fails on an older host', async () => {
    const calls: string[] = []
    const sendRequest = vi.fn(async (method: string) => {
      calls.push(method)
      if (method === 'agentSession.rename') {
        return { ok: false as const, error: { code: 'method_not_found', message: 'no rename' } }
      }
      return { ok: true as const, result: { outcome: 'deleted' } }
    })
    const client = mockClient(sendRequest as unknown as RpcClient['sendRequest'])

    const outcome = await permanentlyDeleteWorkspaceChatTab(client, {
      sessionId: 'orca:chat-43',
      title: '旧对话',
      renameSettleMs: 0
    })

    expect(outcome).toEqual({ outcome: 'deleted' })
    expect(calls).toEqual(['agentSession.rename', 'agentSession.delete'])
  })

  it('reports clear Chinese error when host refuses deletion (e.g. bot Home chat)', async () => {
    const sendRequest = vi.fn(async (method: string) => {
      if (method === 'agentSession.rename') {
        return { ok: true as const, result: { name: '[已删除] Home', applied: true } }
      }
      return { ok: true as const, result: { outcome: 'refused', reason: 'home' } }
    })
    const client = mockClient(sendRequest as unknown as RpcClient['sendRequest'])

    const outcome = await permanentlyDeleteWorkspaceChatTab(client, {
      sessionId: 'orca:bot-home',
      title: 'Home',
      renameSettleMs: 0
    })

    expect(outcome.outcome).toBe('failed')
    if (outcome.outcome === 'failed') {
      expect(outcome.message).toContain('主对话')
    }
  })
})
