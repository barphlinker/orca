import { useCallback, useRef, useState } from 'react'
import { Alert, Pressable, Text, View } from 'react-native'
import { Trash2 } from 'lucide-react-native'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { radii, spacing, type } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import type { MobileWebShellTabLongPressPayload } from '../../../modules/orca-mobile-web-shell/src/index'
import {
  permanentlyDeleteWorkspaceChatTab,
  resolveLongPressedChatTabWithFallback
} from './mobile-workspace-tab-delete'
import type { ObservedWorkspaceTab } from './side-chat-bridge-filter'
import { formatDeletedChatTitle } from './side-chat-naming'

type PendingPhase = 'idle' | 'menu' | 'confirm'

export type MobileWorkspaceTabDeleteController = {
  readonly visible: boolean
  readonly phase: PendingPhase
  readonly target: ObservedWorkspaceTab | null
  readonly isDeleting: boolean
  readonly errorMessage: string | null
  readonly handleTabLongPress: (
    event: MobileWebShellTabLongPressPayload,
    onMatched?: () => void
  ) => void
  readonly openConfirm: () => void
  readonly cancel: () => void
  readonly confirmDelete: () => Promise<void>
}

export function useMobileWorkspaceTabDelete(input: {
  hostId: string
  worktreeId: string | null
  observedTabs: readonly ObservedWorkspaceTab[]
}): MobileWorkspaceTabDeleteController {
  const { hostId, worktreeId, observedTabs } = input
  const { client, state: connState } = useHostClient(hostId)
  const connected = connState === 'connected'

  const [phase, setPhase] = useState<PendingPhase>('idle')
  const [target, setTarget] = useState<ObservedWorkspaceTab | null>(null)
  const [isDeleting, setIsDeleting] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const deleteLockRef = useRef(false)
  const latestRef = useRef({ observedTabs, client, worktreeId })
  latestRef.current = { observedTabs, client, worktreeId }

  const handleTabLongPress = useCallback(
    (event: MobileWebShellTabLongPressPayload, onMatched?: () => void) => {
      if (deleteLockRef.current) {
        return
      }
      const { observedTabs: tabs, client: liveClient, worktreeId: liveWorktreeId } =
        latestRef.current
      void resolveLongPressedChatTabWithFallback({
        observedTabs: tabs,
        event,
        client: liveClient,
        worktreeId: liveWorktreeId
      }).then((matched) => {
        if (!matched || !matched.sessionId) {
          return
        }
        onMatched?.()
        setTarget(matched)
        setErrorMessage(null)
        setPhase('menu')
      })
    },
    []
  )

  const openConfirm = useCallback(() => {
    setErrorMessage(null)
    setPhase('confirm')
  }, [])

  const cancel = useCallback(() => {
    if (deleteLockRef.current) {
      return
    }
    setPhase('idle')
    setErrorMessage(null)
  }, [])

  const confirmDelete = useCallback(async () => {
    if (deleteLockRef.current || !target?.sessionId) {
      return
    }
    if (!client || !connected) {
      setErrorMessage('当前未连接到桌面端，请重连后再永久删除。')
      return
    }
    deleteLockRef.current = true
    setIsDeleting(true)
    setErrorMessage(null)
    try {
      const result = await permanentlyDeleteWorkspaceChatTab(client, {
        sessionId: target.sessionId,
        title: target.title || '对话',
        worktreeId: target.worktreeId ?? worktreeId
      })
      if (result.outcome === 'deleted') {
        setPhase('idle')
        setTarget(null)
        setErrorMessage(null)
      } else {
        setErrorMessage(result.message)
        Alert.alert('无法永久删除对话', result.message)
      }
    } finally {
      setIsDeleting(false)
      deleteLockRef.current = false
    }
  }, [client, connected, target, worktreeId])

  return {
    visible: phase !== 'idle',
    phase,
    target,
    isDeleting,
    errorMessage,
    handleTabLongPress,
    openConfirm,
    cancel,
    confirmDelete
  }
}

export function MobileWorkspaceTabDeleteSheet({
  controller
}: {
  controller: MobileWorkspaceTabDeleteController
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const target = controller.target
  const rawTitle = target?.title.trim() || '未命名对话'
  const displayTitle = target?.forked ? `分支 · ${rawTitle}` : rawTitle
  const deletedTitlePreview = formatDeletedChatTitle(rawTitle)

  return (
    <>
      <BottomDrawer
        visible={controller.phase === 'menu' && target !== null}
        onClose={controller.cancel}
      >
        <View style={styles.menuRoot}>
          <View style={styles.menuHeader}>
            <Text style={styles.menuTitle} numberOfLines={2}>
              {displayTitle}
            </Text>
            <Text style={styles.menuHint}>
              长按操作 · 仅影响此 AI 对话，不会修改工作区文件
            </Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="永久删除对话"
            style={({ pressed }) => [styles.deleteRow, pressed && styles.rowPressed]}
            onPress={controller.openConfirm}
          >
            <View style={styles.deleteIconWrap}>
              <Trash2 size={18} color={colors.statusRed} strokeWidth={2.2} />
            </View>
            <View style={styles.deleteTextWrap}>
              <Text style={styles.deleteLabel}>永久删除对话</Text>
              <Text style={styles.deleteSub} numberOfLines={2}>
                彻底删除聊天记录；桌面端左侧栏标题将标为「{deletedTitlePreview}」
              </Text>
            </View>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="取消"
            style={({ pressed }) => [styles.cancelRow, pressed && styles.rowPressed]}
            onPress={controller.cancel}
          >
            <Text style={styles.cancelLabel}>取消</Text>
          </Pressable>
        </View>
      </BottomDrawer>

      <ConfirmModal
        visible={controller.phase === 'confirm' && target !== null}
        dismissible={!controller.isDeleting}
        title="永久删除此对话？"
        message={
          controller.errorMessage
            ? [
                `将永久删除「${displayTitle}」，无法恢复。`,
                `失败：${controller.errorMessage}`
              ]
            : [
                `将永久删除「${displayTitle}」，无法恢复。`,
                `删除前会自动把桌面端标题改为「${deletedTitlePreview}」以便区分。`
              ]
        }
        confirmLabel={controller.isDeleting ? '正在删除…' : '永久删除'}
        cancelLabel="取消"
        destructive
        confirmInSheet={{ ready: true, busy: controller.isDeleting }}
        onConfirm={() => void controller.confirmDelete()}
        onCancel={controller.cancel}
      />
    </>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  menuRoot: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.md,
    gap: spacing.sm
  },
  menuHeader: {
    paddingHorizontal: spacing.xs,
    paddingBottom: spacing.xs,
    gap: 4
  },
  menuTitle: {
    ...type.detailTitle,
    fontSize: 16,
    lineHeight: 22,
    color: colors.textPrimary
  },
  menuHint: {
    fontSize: 12,
    lineHeight: 16,
    color: colors.textMuted
  },
  deleteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderRadius: radii.control,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.separator
  },
  deleteIconWrap: {
    width: 34,
    height: 34,
    borderRadius: radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgPanel
  },
  deleteTextWrap: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  deleteLabel: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
    color: colors.statusRed
  },
  deleteSub: {
    fontSize: 12,
    lineHeight: 16,
    color: colors.textSecondary
  },
  cancelRow: {
    height: 46,
    borderRadius: radii.control,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bgRaised
  },
  cancelLabel: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.textPrimary
  },
  rowPressed: {
    opacity: 0.72
  }
}))
