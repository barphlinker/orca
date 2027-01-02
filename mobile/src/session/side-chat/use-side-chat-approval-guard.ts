import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { StructuredAgentSessionState } from '../../../../src/shared/agent-session/view/live-read/structured-agent-session-reducer'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { actionableStructuredApproval } from '../native-chat/input/prompts/mobile-structured-actionable-prompt'
import {
  canManualAllowSideChatApprovalOnce,
  isSafeReadOnlySideChatApproval
} from './side-chat-read-only-guard'
import {
  approveReadOnlySideChatApprovalOnce,
  declineSideChatApproval,
  manuallyAllowSideChatApprovalOnce,
  normalizeSideChatRuntimeFence
} from './side-chat-turn-actions'
import {
  extractSideChatApprovalDetail,
  extractSideChatApprovalTitle,
  type SideChatPendingApproval
} from './side-chat-types'

/**
 * Red Line #2 approval guard for side-chat sessions:
 * - Automatically sends a single-use `allow_once` for strictly whitelisted built-in pure read-only
 *   tools (`Read`/`Grep`/`Glob`/`LS`/`WebSearch`/`WebFetch`), avoiding false interruptions.
 * - Surfaces the explicit decline banner for any mutating/shell/MCP/unknown approval prompt.
 */
export function useSideChatApprovalGuard(input: {
  readonly client: RpcClient | null
  readonly connected: boolean
  readonly sideSessionId: string | null
  readonly agentState: StructuredAgentSessionState
  readonly agentStateRef: RefObject<StructuredAgentSessionState>
  readonly createdFenceBySessionRef: RefObject<Map<string, number>>
}): {
  readonly pendingApproval: SideChatPendingApproval | null
  readonly allowPendingApprovalOnce: () => Promise<void>
  readonly declinePendingApproval: () => Promise<void>
} {
  const { client, connected, sideSessionId, agentState, agentStateRef, createdFenceBySessionRef } =
    input
  const autoApprovedPromptKeysRef = useRef(new Set<string>())
  const [failedAutoApprovalKey, setFailedAutoApprovalKey] = useState<string | null>(null)

  const pendingApproval = useMemo(
    () => (sideSessionId ? actionableStructuredApproval(agentState) : null),
    [agentState, sideSessionId]
  )
  const pendingApprovalIsSafeReadOnly = useMemo(
    () => (pendingApproval ? isSafeReadOnlySideChatApproval(pendingApproval.body) : false),
    [pendingApproval]
  )
  const pendingApprovalKey =
    sideSessionId && pendingApproval
      ? `${sideSessionId}:${pendingApproval.itemId}:${pendingApproval.revision}`
      : null

  useEffect(() => {
    if (
      !client ||
      !connected ||
      !sideSessionId ||
      !pendingApproval ||
      !pendingApprovalKey ||
      !pendingApprovalIsSafeReadOnly ||
      autoApprovedPromptKeysRef.current.has(pendingApprovalKey)
    ) {
      return
    }
    autoApprovedPromptKeysRef.current.add(pendingApprovalKey)
    const fence = normalizeSideChatRuntimeFence(
      agentStateRef.current.fence ?? createdFenceBySessionRef.current.get(sideSessionId)
    )
    void approveReadOnlySideChatApprovalOnce({
      client,
      sessionId: sideSessionId,
      approval: pendingApproval,
      fence
    }).then((accepted) => {
      if (!accepted) {
        setFailedAutoApprovalKey(pendingApprovalKey)
      }
    })
  }, [
    agentStateRef,
    client,
    connected,
    createdFenceBySessionRef,
    pendingApproval,
    pendingApprovalIsSafeReadOnly,
    pendingApprovalKey,
    sideSessionId
  ])

  const visibleApproval = useMemo<SideChatPendingApproval | null>(() => {
    if (!pendingApproval) {
      return null
    }
    if (pendingApprovalIsSafeReadOnly && failedAutoApprovalKey !== pendingApprovalKey) {
      return null
    }
    const title = extractSideChatApprovalTitle(pendingApproval)
    if (!title) {
      return null
    }
    return {
      title,
      detail: extractSideChatApprovalDetail(pendingApproval),
      canManualAllowOnce: canManualAllowSideChatApprovalOnce(pendingApproval.body)
    }
  }, [failedAutoApprovalKey, pendingApproval, pendingApprovalIsSafeReadOnly, pendingApprovalKey])

  const allowPendingApprovalOnce = useCallback(async () => {
    if (!client || !sideSessionId || !pendingApproval) {
      return
    }
    const fence = normalizeSideChatRuntimeFence(
      agentStateRef.current.fence ?? createdFenceBySessionRef.current.get(sideSessionId)
    )
    await manuallyAllowSideChatApprovalOnce({
      client,
      sessionId: sideSessionId,
      approval: pendingApproval,
      fence
    })
  }, [agentStateRef, client, createdFenceBySessionRef, pendingApproval, sideSessionId])

  const declinePendingApproval = useCallback(async () => {
    if (!client || !sideSessionId || !pendingApproval) {
      return
    }
    const fence = normalizeSideChatRuntimeFence(
      agentStateRef.current.fence ?? createdFenceBySessionRef.current.get(sideSessionId)
    )
    await declineSideChatApproval({
      client,
      sessionId: sideSessionId,
      approval: pendingApproval,
      fence
    })
  }, [agentStateRef, client, createdFenceBySessionRef, pendingApproval, sideSessionId])

  return { pendingApproval: visibleApproval, allowPendingApprovalOnce, declinePendingApproval }
}
