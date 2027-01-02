import { describe, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../../../src/shared/agent-session/identity/orca-session-address'
import { RenameParams } from '../../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-rename-params'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  formatDeletedChatTitle,
  formatSideChatTitle,
  markChatTitleDeletedBeforeDelete,
  renameAgentSessionBestEffort
} from './side-chat-naming'

function mockClient(sendRequest: RpcClient['sendRequest']): RpcClient {
  return {
    sendRequest,
    subscribe: vi.fn(() => () => undefined),
    getState: () => 'connected',
    onStateChange: () => () => undefined
  } as unknown as RpcClient
}

describe('side-chat-naming', () => {
  it('formats side-chat titles with [侧边问] prefix and truncates long excerpts safely', () => {
    expect(
      formatSideChatTitle({
        quotes: ['> ## 正态分布的概率密度函数公式推导过程详细说明以及应用场景'],
        question: '解释一下'
      })
    ).toBe('[侧边问] 正态分布的概率密度函数公式推导过程详细说明以…')

    expect(formatSideChatTitle({ quotes: [], question: '  为什么会报这个错？ \n' })).toBe(
      '[侧边问] 为什么会报这个错？'
    )

    expect(formatSideChatTitle({ quotes: [], question: '' })).toBe('[侧边问]')
  })

  it('formats deleted chat titles with [已删除] prefix without duplicating it', () => {
    expect(formatDeletedChatTitle('你好，你现在是什么模型')).toBe('[已删除] 你好，你现在是什么模型')
    expect(formatDeletedChatTitle('[侧边问] 正态分布公式')).toBe('[已删除] [侧边问] 正态分布公式')
    expect(formatDeletedChatTitle('[已删除] 旧标题')).toBe('[已删除] 旧标题')
    expect(formatDeletedChatTitle('   ')).toBe('[已删除] 对话')
    expect(formatDeletedChatTitle(null)).toBe('[已删除] 对话')
  })

  it('sends host-valid RenameParams payloads and never throws when rename fails', async () => {
    const sent: Array<{ method: string; params: unknown }> = []
    const sendRequest = vi.fn(async (method: string, params: unknown) => {
      sent.push({ method, params })
      return { ok: true as const, result: { name: '[侧边问] 测试', applied: true } }
    })
    const client = mockClient(sendRequest as unknown as RpcClient['sendRequest'])

    const validSessionId = createOrcaSessionId(() => '11111111-2222-4333-8444-555555555555')
    const ok = await renameAgentSessionBestEffort(client, validSessionId, '[侧边问] 测试')
    expect(ok).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.method).toBe('agentSession.rename')
    expect(() => RenameParams.parse(sent[0]?.params)).not.toThrow()

    const failingClient = mockClient(
      vi.fn(async () => ({
        ok: false as const,
        error: { code: 'method_not_found', message: 'unsupported' }
      })) as unknown as RpcClient['sendRequest']
    )
    const fallbackOk = await markChatTitleDeletedBeforeDelete(failingClient, {
      sessionId: 'orca:session-2',
      currentTitle: '测试对话',
      settleMs: 0
    })
    expect(fallbackOk).toBe(false)
  })
})
