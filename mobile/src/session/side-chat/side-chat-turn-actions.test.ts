import { describe, expect, it, vi } from 'vitest'
import { parseAgentSessionOperationTimestamp } from '../../../../src/shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { SendParams } from '../../../../src/shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  normalizeSideChatRuntimeFence,
  sendSideChatMessageWithFenceRetry
} from './side-chat-turn-actions'

describe('side-chat-turn-actions', () => {
  it('normalizes zero/missing runtime fences to positive founding fence', () => {
    expect(normalizeSideChatRuntimeFence(0)).toBe(1)
    expect(normalizeSideChatRuntimeFence(-1)).toBe(1)
    expect(normalizeSideChatRuntimeFence(null)).toBe(1)
    expect(normalizeSideChatRuntimeFence(undefined)).toBe(1)
    expect(normalizeSideChatRuntimeFence(3)).toBe(3)
  })

  it('sends a durable timestamped clientOperationId and valid SendParams envelope', async () => {
    const capturedParams: unknown[] = []
    const sendRequest = vi.fn(async (method: string, params: unknown) => {
      if (method === 'agentSession.send') {
        capturedParams.push(params)
        const parsed = SendParams.parse(params)
        expect(parseAgentSessionOperationTimestamp(parsed.envelope.clientOperationId)).not.toBeNull()
        expect(parsed.envelope.expectedRuntimeFence).toBe(1)
        return {
          id: 'req-send',
          ok: true as const,
          result: {
            ok: true as const,
            value: {
              clientMessageId: parsed.envelope.clientOperationId,
              submission: {
                clientMessageId: parsed.envelope.clientOperationId,
                dispatchState: 'pending'
              }
            }
          }
        }
      }
      return { id: 'req-other', ok: false as const, error: { code: 'unexpected', message: method } }
    })

    const client = {
      sendRequest,
      subscribe: vi.fn(() => () => undefined),
      getState: () => 'connected',
      onStateChange: () => () => undefined
    } as unknown as RpcClient

    const result = await sendSideChatMessageWithFenceRetry({
      client,
      sessionId: 'orca-session-123',
      initialFence: 0,
      readLatestFence: () => null,
      text: '现在可以侧边提问了'
    })

    expect(result).toEqual({ accepted: true, errorMessage: null })
    expect(capturedParams).toHaveLength(1)
  })
})
