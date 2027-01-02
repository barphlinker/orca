import AsyncStorage from '@react-native-async-storage/async-storage'
import { callAgentSession } from '../native-chat/agent-session/mobile-structured-agent-session-rpc'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { markChatTitleDeletedBeforeDelete, SIDE_CHAT_TITLE_PREFIX } from './side-chat-naming'

const STORAGE_KEY = 'orca.local.ownedSideChatSessions.v1'
const DELETE_TIMEOUT_MS = 120_000

export type SideChatContextMode = 'forked' | 'standalone'

export type OwnedSideChatRecord = {
  readonly sessionId: string
  readonly hostId: string
  readonly worktreeId: string
  readonly mainSessionId: string
  readonly agent: string
  readonly contextMode: SideChatContextMode
  readonly createdAt: number
  /** Sequence watermark in a forked session: items at or below this belong to inherited main history. */
  readonly baseSequence: number
  /** Highest main-session journal sequence already known to this side session (fork point or last delta sync). */
  readonly lastSyncedMainSequence?: number
  /** Whether the first user question (carrying the read-only guard) has already been accepted. */
  readonly hasSentFirstMessage: boolean
  /** Auto-assigned display title (e.g. `[侧边问] …`) kept so pre-delete rename preserves context. */
  readonly title?: string
}

export type SideChatDeleteAssertionResult =
  | { readonly allowed: true; readonly record: OwnedSideChatRecord }
  | { readonly allowed: false; readonly reason: string }

export type DeleteOwnedSideChatResult =
  | { readonly outcome: 'deleted' }
  | { readonly outcome: 'closed-fallback' }
  | { readonly outcome: 'blocked'; readonly reason: string }
  | { readonly outcome: 'failed'; readonly reason: string }

/** Dedicated allowlist of ephemeral side-chat session IDs created exclusively by "Ask aside". */
const ownedSideChatSessionIds = new Set<string>()
const recordsBySessionId = new Map<string, OwnedSideChatRecord>()
const listeners = new Set<() => void>()
let storeSnapshotVersion = 0
let persistChain: Promise<void> = Promise.resolve()
let hydrationStarted = false

function mainScopeKey(hostId: string, worktreeId: string, mainSessionId: string): string {
  return `${hostId}\0${worktreeId}\0${mainSessionId}`
}

function emitChange(): void {
  storeSnapshotVersion += 1
  for (const listener of listeners) {
    listener()
  }
}

function serializeRecords(): string {
  return JSON.stringify([...recordsBySessionId.values()])
}

function schedulePersist(): void {
  const encoded = serializeRecords()
  persistChain = persistChain
    .then(() => AsyncStorage.setItem(STORAGE_KEY, encoded))
    .catch((error: unknown) => {
      console.warn('[side-chat] failed to persist owned side-chat sessions', error)
    })
}

function isValidRecord(value: unknown): value is OwnedSideChatRecord {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const r = value as Record<string, unknown>
  return (
    typeof r.sessionId === 'string' &&
    r.sessionId.trim().length > 0 &&
    typeof r.hostId === 'string' &&
    typeof r.worktreeId === 'string' &&
    typeof r.mainSessionId === 'string' &&
    typeof r.agent === 'string' &&
    (r.contextMode === 'forked' || r.contextMode === 'standalone') &&
    typeof r.createdAt === 'number'
  )
}

export async function hydrateOwnedSideChatStore(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return
    }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return
    }
    let changed = false
    for (const entry of parsed) {
      if (!isValidRecord(entry)) {
        continue
      }
      if (!recordsBySessionId.has(entry.sessionId)) {
        const normalized: OwnedSideChatRecord = {
          sessionId: entry.sessionId,
          hostId: entry.hostId,
          worktreeId: entry.worktreeId,
          mainSessionId: entry.mainSessionId,
          agent: entry.agent,
          contextMode: entry.contextMode,
          createdAt: entry.createdAt,
          baseSequence: typeof entry.baseSequence === 'number' ? entry.baseSequence : 0,
          ...(typeof entry.lastSyncedMainSequence === 'number' && entry.lastSyncedMainSequence > 0
            ? { lastSyncedMainSequence: entry.lastSyncedMainSequence }
            : {}),
          hasSentFirstMessage: entry.hasSentFirstMessage === true,
          ...(typeof entry.title === 'string' && entry.title.trim() ? { title: entry.title } : {})
        }
        ownedSideChatSessionIds.add(normalized.sessionId)
        recordsBySessionId.set(normalized.sessionId, normalized)
        changed = true
      }
    }
    if (changed) {
      emitChange()
    }
  } catch (error) {
    console.warn('[side-chat] failed to hydrate owned side-chat sessions', error)
  }
}

export function ensureOwnedSideChatStoreHydrated(): void {
  if (hydrationStarted) {
    return
  }
  hydrationStarted = true
  void hydrateOwnedSideChatStore()
}

export function subscribeOwnedSideChatStore(listener: () => void): () => void {
  ensureOwnedSideChatStoreHydrated()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getOwnedSideChatStoreVersion(): number {
  return storeSnapshotVersion
}

export function isOwnedSideChatSessionId(sessionId: string | null | undefined): boolean {
  if (!sessionId) {
    return false
  }
  return ownedSideChatSessionIds.has(sessionId)
}

export function getOwnedSideChatSessionIdsSnapshot(): ReadonlySet<string> {
  return ownedSideChatSessionIds
}

export function getOwnedSideChatRecord(sessionId: string): OwnedSideChatRecord | null {
  return recordsBySessionId.get(sessionId) ?? null
}

/** Red Line #1: returns the single active side-chat record owned by a given main conversation, if any. */
export function getOwnedSideChatForMain(
  hostId: string,
  worktreeId: string,
  mainSessionId: string
): OwnedSideChatRecord | null {
  if (!hostId || !worktreeId || !mainSessionId) {
    return null
  }
  const targetKey = mainScopeKey(hostId, worktreeId, mainSessionId)
  let latest: OwnedSideChatRecord | null = null
  for (const record of recordsBySessionId.values()) {
    if (
      mainScopeKey(record.hostId, record.worktreeId, record.mainSessionId) === targetKey &&
      (!latest || record.createdAt >= latest.createdAt)
    ) {
      latest = record
    }
  }
  return latest
}

/** Registers a newly minted side-chat session BEFORE agentSession.create fires so BridgeHost filters it immediately. */
export function registerOwnedSideChatSession(record: OwnedSideChatRecord): void {
  if (!record.sessionId.trim()) {
    throw new Error('Cannot register an empty side-chat session ID')
  }
  if (record.mainSessionId && record.sessionId === record.mainSessionId) {
    throw new Error('Refused to register the main session ID as an owned side-chat session')
  }
  ownedSideChatSessionIds.add(record.sessionId)
  recordsBySessionId.set(record.sessionId, record)
  emitChange()
  schedulePersist()
}

export function updateOwnedSideChatRecord(
  sessionId: string,
  patch: Partial<
    Pick<
      OwnedSideChatRecord,
      'contextMode' | 'baseSequence' | 'lastSyncedMainSequence' | 'hasSentFirstMessage' | 'title'
    >
  >
): void {
  const existing = recordsBySessionId.get(sessionId)
  if (!existing) {
    return
  }
  recordsBySessionId.set(sessionId, { ...existing, ...patch })
  emitChange()
  schedulePersist()
}

/** Removes an uncreated/refused session or promotes a kept session out of ephemeral ownership. */
export function unregisterOwnedSideChatSession(sessionId: string): boolean {
  const removed = ownedSideChatSessionIds.delete(sessionId)
  recordsBySessionId.delete(sessionId)
  if (removed) {
    emitChange()
    schedulePersist()
  }
  return removed
}

/** Promote temporary side session to an ordinary workspace branch ("保留为正式分支"). */
export function promoteOwnedSideChatToBranch(sessionId: string): boolean {
  return unregisterOwnedSideChatSession(sessionId)
}

/**
 * Red Line #3 — Hard double-assertion delete whitelist guard:
 * 1. targetSessionId MUST exist in ownedSideChatSessionIds (created by "Ask aside").
 * 2. targetSessionId MUST strictly NOT equal currentMainSessionId (nor its parent mainSessionId,
 *    nor any known main session ID).
 */
export function assertCanDeleteOwnedSideChat(input: {
  targetSessionId: string | null | undefined
  currentMainSessionId: string | null | undefined
  knownMainSessionIds?: ReadonlySet<string>
}): SideChatDeleteAssertionResult {
  const target = input.targetSessionId?.trim() ?? ''
  if (!target) {
    return { allowed: false, reason: 'missing-target-session-id' }
  }
  if (!ownedSideChatSessionIds.has(target)) {
    return { allowed: false, reason: 'not-in-owned-side-chat-whitelist' }
  }
  const record = recordsBySessionId.get(target)
  if (!record) {
    return { allowed: false, reason: 'missing-owned-side-chat-record' }
  }
  const mainId = input.currentMainSessionId?.trim() ?? ''
  if (mainId && target === mainId) {
    return { allowed: false, reason: 'target-matches-current-main-session' }
  }
  if (record.mainSessionId && target === record.mainSessionId) {
    return { allowed: false, reason: 'target-matches-recorded-main-session' }
  }
  if (input.knownMainSessionIds?.has(target)) {
    return { allowed: false, reason: 'target-in-known-main-sessions' }
  }
  return { allowed: true, record }
}

/** Deletes an owned side session on the host strictly behind the Red Line #3 double assertion. */
export async function deleteOwnedSideChatSession(
  client: RpcClient,
  input: {
    targetSessionId: string | null | undefined
    currentMainSessionId: string | null | undefined
    knownMainSessionIds?: ReadonlySet<string>
    /** Override for tests; defaults to PRE_DELETE_RENAME_SETTLE_MS in production. */
    renameSettleMs?: number
  }
): Promise<DeleteOwnedSideChatResult> {
  const guard = assertCanDeleteOwnedSideChat(input)
  if (!guard.allowed) {
    return { outcome: 'blocked', reason: guard.reason }
  }
  const { sessionId } = guard.record
  // Mark desktop's left-sidebar title as `[已删除] …` before deleting so residual cached rows are unmistakable.
  await markChatTitleDeletedBeforeDelete(client, {
    sessionId,
    currentTitle: guard.record.title ?? SIDE_CHAT_TITLE_PREFIX,
    ...(input.renameSettleMs !== undefined ? { settleMs: input.renameSettleMs } : {})
  })
  try {
    const result = await callAgentSession(
      client,
      'agentSession.delete',
      { sessionId },
      DELETE_TIMEOUT_MS,
      { failWhenDisconnected: true }
    )
    if (result.outcome === 'deleted' || result.reason === 'not-found') {
      unregisterOwnedSideChatSession(sessionId)
      return { outcome: 'deleted' }
    }
    return { outcome: 'failed', reason: result.reason }
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : ''
    // Older hosts without phone delete capability still support closing the ephemeral session tab.
    if (code === 'method_not_found' || code === 'not_supported' || code === 'forbidden') {
      const recheck = assertCanDeleteOwnedSideChat(input)
      if (!recheck.allowed) {
        return { outcome: 'blocked', reason: recheck.reason }
      }
      try {
        await callAgentSession(client, 'agentSession.close', { sessionId }, 30_000, {
          failWhenDisconnected: true
        })
        unregisterOwnedSideChatSession(sessionId)
        return { outcome: 'closed-fallback' }
      } catch (closeError) {
        return {
          outcome: 'failed',
          reason: closeError instanceof Error ? closeError.message : 'close-failed'
        }
      }
    }
    return {
      outcome: 'failed',
      reason: error instanceof Error ? error.message : 'delete-failed'
    }
  }
}

/** Test-only reset helper. */
export function __resetOwnedSideChatStoreForTests(): void {
  ownedSideChatSessionIds.clear()
  recordsBySessionId.clear()
  hydrationStarted = false
  emitChange()
}

ensureOwnedSideChatStoreHydrated()
