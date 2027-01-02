import type { ObservedWorkspaceTab } from './side-chat-bridge-filter'

export type TabLongPressMatchInput = {
  readonly closeTitle: string
  readonly rowAriaLabel?: string
  readonly isSelected: boolean
  readonly isForked: boolean
  readonly domRowIndex: number
  readonly sameTitleOrdinal: number
}

const UNTITLED_CHAT_LABELS = new Set([
  'chat',
  '对话',
  '聊天',
  '對話',
  '新对话',
  '新對話',
  'new chat'
])

function normalizeTabMatchTitle(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function tabMatchesCloseTitle(tab: ObservedWorkspaceTab, closeTitle: string): boolean {
  const target = normalizeTabMatchTitle(closeTitle)
  if (!target) {
    return false
  }
  const actual = normalizeTabMatchTitle(tab.title)
  if (actual) {
    return actual === target
  }
  return tab.type === 'agent-session' && UNTITLED_CHAT_LABELS.has(target.toLowerCase())
}

function pickFromCandidates(
  candidates: readonly ObservedWorkspaceTab[],
  event: TabLongPressMatchInput
): ObservedWorkspaceTab | null {
  if (candidates.length === 0) {
    return null
  }
  if (candidates.length === 1) {
    return candidates[0] ?? null
  }
  if (event.isSelected) {
    const active = candidates.find((tab) => tab.isActive)
    if (active) {
      return active
    }
  } else {
    const inactive = candidates.filter((tab) => !tab.isActive)
    if (inactive.length === 1) {
      return inactive[0] ?? null
    }
  }
  if (event.sameTitleOrdinal >= 0 && event.sameTitleOrdinal < candidates.length) {
    return candidates[event.sameTitleOrdinal] ?? null
  }
  return candidates[0] ?? null
}

/**
 * Resolves a DOM long-press event from the desktop-served workspace tab sidebar to the exact
 * observed `agent-session` tab. Returns null for non-chat tabs (terminal/file/browser/markdown).
 */
export function resolveLongPressedChatTab(
  tabs: readonly ObservedWorkspaceTab[],
  event: TabLongPressMatchInput
): ObservedWorkspaceTab | null {
  if (tabs.length === 0) {
    return null
  }
  const cleanTitle = normalizeTabMatchTitle(event.closeTitle)

  // Tier 1: Exact active tab match when the pressed row is marked aria-selected="true".
  if (event.isSelected) {
    const active = tabs.find((tab) => tab.isActive)
    if (
      active &&
      active.forked === event.isForked &&
      (!cleanTitle || tabMatchesCloseTitle(active, cleanTitle))
    ) {
      return active.type === 'agent-session' && active.sessionId ? active : null
    }
  }

  // Tier 2: Exact title + forked flag match across all workspace tabs (avoids confusing terminal tabs).
  if (cleanTitle) {
    const exactForked = tabs.filter(
      (tab) => tab.forked === event.isForked && tabMatchesCloseTitle(tab, cleanTitle)
    )
    const pickedExact = pickFromCandidates(exactForked, event)
    if (pickedExact) {
      return pickedExact.type === 'agent-session' && pickedExact.sessionId ? pickedExact : null
    }

    // Tier 3: Title-only match (handles locale variations in fork badge parsing).
    const byTitle = tabs.filter((tab) => tabMatchesCloseTitle(tab, cleanTitle))
    const pickedByTitle = pickFromCandidates(byTitle, event)
    if (pickedByTitle) {
      return pickedByTitle.type === 'agent-session' && pickedByTitle.sessionId
        ? pickedByTitle
        : null
    }
  }

  // Tier 4: Fallback by visible DOM row index when title wasn't matched.
  if (event.domRowIndex >= 0 && event.domRowIndex < tabs.length) {
    const candidate = tabs[event.domRowIndex]
    if (candidate && candidate.type === 'agent-session' && candidate.sessionId) {
      return candidate
    }
  }

  return null
}
