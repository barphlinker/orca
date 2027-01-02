import { useCallback, useMemo, useState } from 'react'
import type {
  MobileWebShellSideChatRequestPayload,
  MobileWebShellTabLongPressPayload
} from '../../../modules/orca-mobile-web-shell/src/index'
import type { ObservedMainSessionContext } from './side-chat-bridge-filter'
import { useMobileSideChat, type MobileSideChatController } from './use-mobile-side-chat'
import { MobileSideChatDrawer } from './MobileSideChatDrawer'
import { MobileSideChatEdgeBadge } from './MobileSideChatEdgeBadge'
import {
  MobileWorkspaceTabDeleteSheet,
  useMobileWorkspaceTabDelete
} from './MobileWorkspaceTabDeleteSheet'

const EMPTY_MAIN_CONTEXT: ObservedMainSessionContext = {
  worktreeId: null,
  mainSessionId: null,
  mainTabId: null,
  mainAgent: null,
  mainChatWorking: false,
  knownMainSessionIds: [],
  tabs: []
}

function worktreeIdFromPathname(pathname: string): string | null {
  const match = /\/h\/[^/]+\/session\/([^/?#]+)/.exec(pathname)
  return match?.[1] ? decodeURIComponent(match[1]) : null
}

export type MobileShellSideChatOverlaysController = {
  readonly sideChat: MobileSideChatController
  readonly tabDelete: ReturnType<typeof useMobileWorkspaceTabDelete>
  readonly claimsBack: boolean
  readonly onMainSessionContextChange: (next: ObservedMainSessionContext) => void
  readonly onSideChatRequest: (payload: MobileWebShellSideChatRequestPayload) => void
  readonly onTabLongPress: (
    payload: MobileWebShellTabLongPressPayload,
    onFeedback: () => void
  ) => void
}

export function useMobileShellSideChatOverlays(input: {
  readonly hostId: string
  readonly pagePathname: string
  readonly routePathname: string
}): MobileShellSideChatOverlaysController {
  const [observedMainContext, setObservedMainContext] =
    useState<ObservedMainSessionContext>(EMPTY_MAIN_CONTEXT)
  const routeWorktreeId = useMemo(
    () =>
      worktreeIdFromPathname(input.pagePathname) ?? worktreeIdFromPathname(input.routePathname),
    [input.pagePathname, input.routePathname]
  )
  const sideChat = useMobileSideChat({
    hostId: input.hostId,
    routeWorktreeId,
    mainContext: observedMainContext
  })
  const tabDelete = useMobileWorkspaceTabDelete({
    hostId: input.hostId,
    worktreeId: observedMainContext.worktreeId ?? routeWorktreeId,
    observedTabs: observedMainContext.tabs
  })
  const onMainSessionContextChange = useCallback((next: ObservedMainSessionContext) => {
    setObservedMainContext(next)
  }, [])

  return {
    sideChat,
    tabDelete,
    claimsBack: sideChat.visible || tabDelete.visible,
    onMainSessionContextChange,
    onSideChatRequest: sideChat.openFromSelection,
    onTabLongPress: tabDelete.handleTabLongPress
  }
}

export function MobileSideChatOverlays(props: {
  readonly controller: MobileShellSideChatOverlaysController
  readonly keyboardInset: number
}) {
  const { sideChat, tabDelete } = props.controller
  return (
    <>
      <MobileSideChatEdgeBadge
        visible={sideChat.showCollapsedEdgeBadge}
        isWorking={sideChat.isWorking || sideChat.isLaunching}
        onPress={sideChat.reopenCollapsed}
      />
      <MobileSideChatDrawer controller={sideChat} keyboardInset={props.keyboardInset} />
      <MobileWorkspaceTabDeleteSheet controller={tabDelete} />
    </>
  )
}
