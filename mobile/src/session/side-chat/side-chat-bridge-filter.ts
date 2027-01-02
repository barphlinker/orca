import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'

export type ObservedWorkspaceTab = {
  readonly tabId: string
  readonly type: string
  readonly sessionId: string | null
  readonly title: string
  readonly isActive: boolean
  readonly forked: boolean
  readonly agent: string | null
  readonly worktreeId: string | null
}

export type ObservedMainSessionContext = {
  readonly worktreeId: string | null
  readonly mainSessionId: string | null
  readonly mainTabId: string | null
  readonly mainAgent: string | null
  readonly mainChatWorking: boolean
  readonly knownMainSessionIds: readonly string[]
  readonly tabs: readonly ObservedWorkspaceTab[]
}

type RawTab = Record<string, unknown>
type RawTabGroup = Record<string, unknown>
type RawTabsSnapshot = Record<string, unknown>

const TAB_LIST_METHODS = new Set([
  'session.tabs.list',
  'session.tabs.listAll',
  'session.tabs.activate',
  'session.tabs.close',
  'session.tabs.move'
])

const TAB_SUBSCRIPTION_METHODS = new Set(['session.tabs.subscribe', 'session.tabs.subscribeAll'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stripWorktreePrefix(worktree: unknown): string | null {
  if (typeof worktree !== 'string' || !worktree.trim()) {
    return null
  }
  const trimmed = worktree.trim()
  if (trimmed.startsWith('id:')) {
    return trimmed.slice(3) || null
  }
  return trimmed
}

function isOwnedAgentSessionTab(tab: unknown, ownedSessionIds: ReadonlySet<string>): boolean {
  if (!isRecord(tab)) {
    return false
  }
  return (
    tab.type === 'agent-session' &&
    typeof tab.sessionId === 'string' &&
    ownedSessionIds.has(tab.sessionId)
  )
}

function isChatTabWorking(tab: RawTab): boolean {
  const status = tab.chatStatus
  if (!isRecord(status)) {
    return false
  }
  if (status.working === true || status.isWorking === true || status.turnActive === true) {
    return true
  }
  const phase = typeof status.phase === 'string' ? status.phase.toLowerCase() : ''
  const state = typeof status.state === 'string' ? status.state.toLowerCase() : ''
  const kind = typeof status.kind === 'string' ? status.kind.toLowerCase() : ''
  return (
    phase === 'working' ||
    phase === 'running' ||
    phase === 'streaming' ||
    state === 'working' ||
    state === 'running' ||
    kind === 'working'
  )
}

function isTabsSnapshotObject(
  value: unknown
): value is Record<string, unknown> & { tabs: unknown[] } {
  return isRecord(value) && Array.isArray(value.tabs)
}

/**
 * Red Line #4: strips all owned ephemeral side-chat tabs from a RuntimeMobileSessionTabsResult
 * snapshot and restores activeTabId / activeTabType / tabGroups / isActive so the main mobile
 * WebView NEVER switches into an owned temporary side session (during create, streaming, or 5G reconnect).
 */
export function sanitizeSingleTabsSnapshot(
  snapshot: RawTabsSnapshot,
  ownedSessionIds: ReadonlySet<string>,
  preferredMainTabId: string | null
): RawTabsSnapshot {
  if (ownedSessionIds.size === 0 || !Array.isArray(snapshot.tabs)) {
    return snapshot
  }
  const rawTabs = snapshot.tabs as unknown[]
  const hiddenTabIds = new Set<string>()
  for (const tab of rawTabs) {
    if (isOwnedAgentSessionTab(tab, ownedSessionIds) && isRecord(tab) && typeof tab.id === 'string') {
      hiddenTabIds.add(tab.id)
    }
  }
  if (hiddenTabIds.size === 0) {
    return snapshot
  }

  const filteredTabs = rawTabs.filter(
    (tab) => !(isRecord(tab) && typeof tab.id === 'string' && hiddenTabIds.has(tab.id))
  )

  const currentActiveTabId = typeof snapshot.activeTabId === 'string' ? snapshot.activeTabId : null
  const activeWasHidden = currentActiveTabId !== null && hiddenTabIds.has(currentActiveTabId)

  let nextActiveTabId: string | null = currentActiveTabId
  let nextActiveTabType: unknown = snapshot.activeTabType ?? null
  let nextTabs = filteredTabs

  if (activeWasHidden) {
    const preferred =
      preferredMainTabId !== null
        ? filteredTabs.find((tab) => isRecord(tab) && tab.id === preferredMainTabId)
        : undefined
    const fallback =
      preferred ??
      filteredTabs.find((tab) => isRecord(tab) && tab.type === 'agent-session') ??
      filteredTabs[0]
    if (isRecord(fallback) && typeof fallback.id === 'string') {
      nextActiveTabId = fallback.id
      nextActiveTabType = typeof fallback.type === 'string' ? fallback.type : null
      nextTabs = filteredTabs.map((tab) =>
        isRecord(tab) ? { ...tab, isActive: tab.id === nextActiveTabId } : tab
      )
    } else {
      nextActiveTabId = null
      nextActiveTabType = null
    }
  }

  let nextTabGroups = snapshot.tabGroups
  if (Array.isArray(snapshot.tabGroups)) {
    nextTabGroups = snapshot.tabGroups.map((group) => {
      if (!isRecord(group)) {
        return group
      }
      const g = group as RawTabGroup
      const nextOrder = Array.isArray(g.tabOrder)
        ? g.tabOrder.filter((id) => typeof id !== 'string' || !hiddenTabIds.has(id))
        : g.tabOrder
      const nextRecent = Array.isArray(g.recentTabIds)
        ? g.recentTabIds.filter((id) => typeof id !== 'string' || !hiddenTabIds.has(id))
        : g.recentTabIds
      let groupActive = g.activeTabId
      if (typeof groupActive === 'string' && hiddenTabIds.has(groupActive)) {
        const orderStrings = Array.isArray(nextOrder)
          ? nextOrder.filter((id): id is string => typeof id === 'string')
          : []
        groupActive =
          nextActiveTabId && orderStrings.includes(nextActiveTabId)
            ? nextActiveTabId
            : (orderStrings[0] ?? null)
      }
      return {
        ...g,
        ...(nextOrder !== undefined ? { tabOrder: nextOrder } : {}),
        ...(nextRecent !== undefined ? { recentTabIds: nextRecent } : {}),
        activeTabId: groupActive
      }
    })
  }

  const next: RawTabsSnapshot = {
    ...snapshot,
    tabs: nextTabs,
    activeTabId: nextActiveTabId,
    activeTabType: nextActiveTabType,
    ...(nextTabGroups !== undefined ? { tabGroups: nextTabGroups } : {})
  }
  // Never let a hidden side-chat creation force the main WebView to follow-navigate.
  if (activeWasHidden && 'navigationIntent' in next) {
    delete next.navigationIntent
  }
  return next
}

/** Recursively sanitizes any tab snapshot envelope returned by list/listAll/activate/subscribe/subscribeAll. */
export function sanitizeSessionTabsPayload(
  payload: unknown,
  ownedSessionIds: ReadonlySet<string>,
  preferredMainTabId: string | null
): unknown {
  if (ownedSessionIds.size === 0 || !isRecord(payload)) {
    return payload
  }
  const obj: Record<string, unknown> = payload
  if (isTabsSnapshotObject(obj)) {
    return sanitizeSingleTabsSnapshot(obj, ownedSessionIds, preferredMainTabId)
  }
  let changed = false
  const clone: Record<string, unknown> = { ...obj }
  for (const key of ['result', 'snapshot', 'payload', 'data'] as const) {
    const child = obj[key]
    if (isRecord(child)) {
      const sanitized = sanitizeSessionTabsPayload(child, ownedSessionIds, preferredMainTabId)
      if (sanitized !== child) {
        clone[key] = sanitized
        changed = true
      }
    }
  }
  for (const listKey of ['worktrees', 'snapshots'] as const) {
    const list = obj[listKey]
    if (Array.isArray(list)) {
      let listChanged = false
      const nextList = list.map((entry: unknown) => {
        const sanitized = sanitizeSessionTabsPayload(entry, ownedSessionIds, preferredMainTabId)
        if (sanitized !== entry) {
          listChanged = true
        }
        return sanitized
      })
      if (listChanged) {
        clone[listKey] = nextList
        changed = true
      }
    }
  }
  return changed ? clone : payload
}

/**
 * Per-BridgeHost interceptor that:
 * 1. Observes the active main session (worktreeId, mainSessionId, mainTabId, agent, working state)
 *    directly from the traffic passing through BridgeHost (works with any unmodified official desktop).
 * 2. Filters every owned temporary side-chat session out of tab replies & tab stream events.
 */
export function createSideChatBridgeInterceptor(args: {
  getOwnedSessionIds: () => ReadonlySet<string>
  onContextChange?: (context: ObservedMainSessionContext) => void
  initialWorktreeId?: string | null
}) {
  let worktreeId: string | null = args.initialWorktreeId ?? null
  let mainSessionId: string | null = null
  let mainTabId: string | null = null
  let mainAgent: string | null = null
  let mainChatWorking = false
  const knownMainSessionIds = new Set<string>()
  let observedTabs: ObservedWorkspaceTab[] = []
  let lastEmittedJson = ''

  function emitContext(): void {
    if (!args.onContextChange) {
      return
    }
    const snapshot: ObservedMainSessionContext = {
      worktreeId,
      mainSessionId,
      mainTabId,
      mainAgent,
      mainChatWorking,
      knownMainSessionIds: [...knownMainSessionIds],
      tabs: observedTabs
    }
    const encoded = JSON.stringify(snapshot)
    if (encoded !== lastEmittedJson) {
      lastEmittedJson = encoded
      args.onContextChange(snapshot)
    }
  }

  function observeTabsSnapshot(snapshot: RawTabsSnapshot, owned: ReadonlySet<string>): void {
    const parsedWorktree = stripWorktreePrefix(snapshot.worktree)
    if (parsedWorktree && (!worktreeId || parsedWorktree === worktreeId)) {
      worktreeId = parsedWorktree
    }
    if (!Array.isArray(snapshot.tabs)) {
      return
    }
    const belongsToCurrentWorktree =
      !parsedWorktree || !worktreeId || parsedWorktree === worktreeId
    const tabs = snapshot.tabs.filter(isRecord)
    const activeTabId = typeof snapshot.activeTabId === 'string' ? snapshot.activeTabId : null
    const nextObservedTabs: ObservedWorkspaceTab[] = []
    for (const tab of tabs) {
      if (isOwnedAgentSessionTab(tab, owned)) {
        continue
      }
      const tabId = typeof tab.id === 'string' ? tab.id : ''
      const type = typeof tab.type === 'string' ? tab.type : ''
      const sessionId =
        type === 'agent-session' && typeof tab.sessionId === 'string' ? tab.sessionId : null
      if (sessionId) {
        knownMainSessionIds.add(sessionId)
      }
      if (belongsToCurrentWorktree && tabId) {
        nextObservedTabs.push({
          tabId,
          type,
          sessionId,
          title: typeof tab.title === 'string' ? tab.title : '',
          isActive: activeTabId !== null ? tabId === activeTabId : tab.isActive === true,
          forked: tab.forked === true,
          agent: typeof tab.agent === 'string' ? tab.agent : null,
          worktreeId: parsedWorktree ?? worktreeId
        })
      }
    }
    if (belongsToCurrentWorktree) {
      observedTabs = nextObservedTabs
    }
    const activeTab =
      (activeTabId ? tabs.find((tab) => tab.id === activeTabId) : undefined) ??
      tabs.find((tab) => tab.isActive === true)
    if (
      activeTab &&
      activeTab.type === 'agent-session' &&
      typeof activeTab.sessionId === 'string' &&
      !owned.has(activeTab.sessionId)
    ) {
      mainSessionId = activeTab.sessionId
      mainTabId = typeof activeTab.id === 'string' ? activeTab.id : mainTabId
      mainAgent = typeof activeTab.agent === 'string' ? activeTab.agent : mainAgent
      mainChatWorking = isChatTabWorking(activeTab)
    }
    emitContext()
  }

  function walkAndObserveTabs(payload: unknown, owned: ReadonlySet<string>): void {
    if (!isRecord(payload)) {
      return
    }
    if (isTabsSnapshotObject(payload)) {
      observeTabsSnapshot(payload, owned)
      return
    }
    for (const key of ['result', 'snapshot', 'payload', 'data'] as const) {
      if (isRecord(payload[key])) {
        walkAndObserveTabs(payload[key], owned)
      }
    }
  }

  function observeAgentSessionSubscribeEvent(
    params: unknown,
    payload: unknown,
    owned: ReadonlySet<string>
  ): void {
    const subscribedSessionId =
      isRecord(params) && typeof params.sessionId === 'string' ? params.sessionId : null
    if (!subscribedSessionId || owned.has(subscribedSessionId)) {
      return
    }
    knownMainSessionIds.add(subscribedSessionId)
    if (mainSessionId === null) {
      mainSessionId = subscribedSessionId
    }
    if (subscribedSessionId !== mainSessionId || !isRecord(payload)) {
      emitContext()
      return
    }
    // Track live turn working state from snapshot/batch events for accurate fork vs fallback selection.
    if (payload.type === 'snapshot' && isRecord(payload.snapshot)) {
      const snap = payload.snapshot
      if (typeof snap.working === 'boolean') {
        mainChatWorking = snap.working
      } else if (isRecord(snap.latestTurn) && typeof snap.latestTurn.status === 'string') {
        mainChatWorking =
          snap.latestTurn.status === 'running' || snap.latestTurn.status === 'in_progress'
      }
    } else if (payload.type === 'batch' && Array.isArray(payload.events)) {
      for (const ev of payload.events) {
        if (!isRecord(ev)) {
          continue
        }
        if (ev.type === 'turn-started' || ev.type === 'turn_started') {
          mainChatWorking = true
        } else if (
          ev.type === 'turn-finished' ||
          ev.type === 'turn_finished' ||
          ev.type === 'turn-cancelled' ||
          ev.type === 'turn-failed'
        ) {
          mainChatWorking = false
        }
      }
    }
    emitContext()
  }

  return {
    setRouteWorktreeId(next: string | null): void {
      if (next && next !== worktreeId) {
        worktreeId = next
        emitContext()
      }
    },

    transformReply(method: string, params: unknown, response: RpcResponse): RpcResponse {
      if (!response.ok) {
        return response
      }
      const owned = args.getOwnedSessionIds()
      if ((method === 'session.tabs.list' || method === 'session.tabs.activate') && isRecord(params)) {
        const wt = stripWorktreePrefix(params.worktree ?? params.worktreeId)
        if (wt) {
          worktreeId = wt
        }
      }
      if (TAB_LIST_METHODS.has(method)) {
        const sanitized = sanitizeSessionTabsPayload(response.result, owned, mainTabId)
        walkAndObserveTabs(sanitized, owned)
        if (sanitized !== response.result) {
          return { ...response, result: sanitized }
        }
      }
      return response
    },

    transformEvent(method: string, params: unknown, payload: unknown): unknown {
      const owned = args.getOwnedSessionIds()
      if (method === 'session.tabs.subscribe' && isRecord(params)) {
        const wt = stripWorktreePrefix(params.worktree ?? params.worktreeId)
        if (wt) {
          worktreeId = wt
        }
      }
      if (TAB_SUBSCRIPTION_METHODS.has(method)) {
        const sanitized = sanitizeSessionTabsPayload(payload, owned, mainTabId)
        walkAndObserveTabs(sanitized, owned)
        return sanitized
      }
      if (method === 'agentSession.subscribe') {
        observeAgentSessionSubscribeEvent(params, payload, owned)
      }
      return payload
    },

    getContext(): ObservedMainSessionContext {
      return {
        worktreeId,
        mainSessionId,
        mainTabId,
        mainAgent,
        mainChatWorking,
        knownMainSessionIds: [...knownMainSessionIds],
        tabs: observedTabs
      }
    }
  }
}
