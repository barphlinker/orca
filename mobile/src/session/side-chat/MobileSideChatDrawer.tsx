import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type TextInputInstance
} from 'react-native'
import { useSafeAreaFrame } from 'react-native-safe-area-context'
import { WebView, type WebViewMessageEvent } from 'react-native-webview'
import {
  ArrowUp,
  Copy,
  GitBranch,
  PanelRightClose,
  Quote,
  ShieldAlert,
  Square,
  Trash2,
  X
} from 'lucide-react-native'
import { RightDrawer } from '../../components/right-drawer/RightDrawer'
import { useClipboardWriter } from '../../platform/clipboard/clipboard'
import { useThemedStyles } from '../../theme/themed-styles'
import { useMobileColorScheme, useMobileColors } from '../../theme/use-mobile-color-scheme'
import { sideChatDrawerStylesSheet } from './mobile-side-chat-drawer-styles'
import {
  buildSideChatTranscriptShellHtml,
  renderSideChatMessagesHtml,
  type SideChatShellTheme
} from './side-chat-markdown-html'
import type { MobileSideChatController } from './use-mobile-side-chat'

const STREAM_RENDER_DEBOUNCE_MS = 50
const SIDE_CHAT_WEBVIEW_MENU_ITEMS = [
  { label: '引用', key: 'quote' },
  { label: '复制', key: 'copy' },
  { label: '全选', key: 'selectAll' }
]

export function MobileSideChatDrawer({
  controller,
  keyboardInset
}: {
  readonly controller: MobileSideChatController
  readonly keyboardInset: number
}): React.JSX.Element {
  const styles = useThemedStyles(sideChatDrawerStylesSheet)
  const colors = useMobileColors()
  const colorScheme = useMobileColorScheme()
  const clipboard = useClipboardWriter()
  const { width: screenWidth } = useSafeAreaFrame()

  const panelWidth = Math.round(Math.min(screenWidth * 0.88, 520))
  const inputRef = useRef<TextInputInstance | null>(null)
  const webViewRef = useRef<WebView | null>(null)
  const webViewReadyRef = useRef(false)
  const [webViewReadyTick, setWebViewReadyTick] = useState(0)
  const [selectedWebText, setSelectedWebText] = useState('')
  const selectedWebTextRef = useRef('')
  selectedWebTextRef.current = selectedWebText

  const shellTheme: SideChatShellTheme = useMemo(
    () => ({
      bgBase: colors.bgBase,
      bgElevated: colors.bgPanel,
      bgSurface: colors.bgRaised,
      borderSubtle: colors.borderSubtle,
      textPrimary: colors.textPrimary,
      textSecondary: colors.textSecondary,
      textMuted: colors.textMuted,
      accent: colors.accentBlue,
      accentText: colors.onAccent,
      isDark: colorScheme === 'dark'
    }),
    [colorScheme, colors]
  )

  const shellHtml = useMemo(() => buildSideChatTranscriptShellHtml(shellTheme), [shellTheme])

  const renderedBodyHtml = useMemo(() => {
    const emptyTitle =
      controller.contextBadge.kind === 'forked' || controller.contextBadge.kind === 'pending-fork'
        ? '侧边提问（只读 · 继承主线上下文）'
        : '侧边提问（只读 · 独立上下文）'
    const emptySubtitle =
      controller.pendingQuotes.length > 0
        ? '已附上划选片段，输入你的追问后点击发送；问答不会干扰主对话，也不会修改工作区文件。'
        : '输入问题后手动发送，问答独立于主线进行。'
    return renderSideChatMessagesHtml(controller.messages, {
      emptyTitle,
      emptySubtitle,
      workingLabel: controller.isLaunching ? '正在启动侧边会话…' : '正在思考并生成回复…',
      isWorking: controller.isWorking || controller.isLaunching
    })
  }, [
    controller.contextBadge.kind,
    controller.isLaunching,
    controller.isWorking,
    controller.messages,
    controller.pendingQuotes.length
  ])

  // Auto-focus drawer composer when opened from text selection (NEVER auto-sends).
  useEffect(() => {
    if (!controller.visible || controller.focusToken === 0) {
      return
    }
    const timer = setTimeout(() => {
      inputRef.current?.focus()
    }, 220)
    return () => clearTimeout(timer)
  }, [controller.focusToken, controller.visible])

  // Push incremental HTML updates into the mounted WebView with light debouncing for smooth streaming.
  const prevMsgCountRef = useRef(0)
  useEffect(() => {
    if (!controller.visible || !webViewReadyRef.current) {
      return
    }
    const forceScroll = controller.messages.length !== prevMsgCountRef.current
    prevMsgCountRef.current = controller.messages.length
    const push = () => {
      const payload = JSON.stringify(renderedBodyHtml)
      const js = `window.__orcaSideChatRender && window.__orcaSideChatRender(${payload}, ${forceScroll ? 'true' : 'false'}); true;`
      webViewRef.current?.injectJavaScript(js)
    }
    const timer = setTimeout(push, controller.isWorking ? STREAM_RENDER_DEBOUNCE_MS : 0)
    return () => clearTimeout(timer)
  }, [
    controller.isWorking,
    controller.messages.length,
    controller.visible,
    renderedBodyHtml,
    webViewReadyTick
  ])

  // Reset ready flag & active selection whenever drawer unmounts its WebView (closed).
  useEffect(() => {
    if (!controller.visible) {
      webViewReadyRef.current = false
      setSelectedWebText('')
    }
  }, [controller.visible])

  const clearWebViewSelection = useCallback(() => {
    setSelectedWebText('')
    webViewRef.current?.injectJavaScript(
      'window.__orcaSideChatClearSelection && window.__orcaSideChatClearSelection(); true;'
    )
  }, [])

  const applyDrawerQuote = useCallback(
    (rawText?: string) => {
      const clean = (selectedWebTextRef.current || rawText || '').trim()
      if (!clean) {
        return
      }
      controller.quoteFromDrawerSelection(clean)
      clearWebViewSelection()
    },
    [clearWebViewSelection, controller]
  )

  const copyDrawerSelection = useCallback(
    (rawText?: string) => {
      const clean = (selectedWebTextRef.current || rawText || '').trim()
      if (!clean) {
        return
      }
      void clipboard.writeText(clean).catch(() => undefined)
      clearWebViewSelection()
    },
    [clearWebViewSelection, clipboard]
  )

  const handleCustomMenuSelection = useCallback(
    (event: { nativeEvent: { label: string; key: string; selectedText: string } }) => {
      const { key, selectedText } = event.nativeEvent
      if (key === 'quote') {
        applyDrawerQuote(selectedText)
      } else if (key === 'copy') {
        copyDrawerSelection(selectedText)
      } else if (key === 'selectAll') {
        webViewRef.current?.injectJavaScript(
          'window.__orcaSideChatSelectAll && window.__orcaSideChatSelectAll(); true;'
        )
      }
    },
    [applyDrawerQuote, copyDrawerSelection]
  )

  const handleWebMessage = useCallback(
    (event: WebViewMessageEvent) => {
      try {
        const parsed = JSON.parse(event.nativeEvent.data) as { type?: string; text?: string }
        if (parsed.type === 'ready') {
          webViewReadyRef.current = true
          setWebViewReadyTick((n) => n + 1)
        } else if (parsed.type === 'copyCode' && typeof parsed.text === 'string') {
          void clipboard.writeText(parsed.text).catch(() => undefined)
        } else if (parsed.type === 'selectionChange' && typeof parsed.text === 'string') {
          setSelectedWebText(parsed.text.trim())
        }
      } catch {
        // Ignore malformed messages from WebView.
      }
    },
    [clipboard]
  )

  const badgeIsInherited =
    controller.contextBadge.kind === 'forked' || controller.contextBadge.kind === 'pending-fork'
  const canSend =
    !controller.isLaunching &&
    !controller.isDeleting &&
    (controller.draft.trim().length > 0 || controller.pendingQuotes.length > 0)

  // RightDrawer already applies bottom safe-area inset; add remaining keyboard lift when keyboard shows.
  const keyboardLift = Platform.OS === 'android' && keyboardInset > 0 ? keyboardInset : 0

  return (
    <RightDrawer
      visible={controller.visible}
      onClose={controller.collapse}
      widthPx={panelWidth}
      scrollEnabled={false}
      zIndex={1100}
    >
      <View style={[styles.container, keyboardLift > 0 && { paddingBottom: keyboardLift }]}>
        {/* Header: Title + Context Mode Badge + Lifecycle Actions */}
        <View style={styles.header}>
          <View style={styles.headerTopRow}>
            <Text style={styles.title}>侧边提问</Text>
            <View style={styles.badgeRow}>
              <View
                style={[
                  styles.contextBadge,
                  badgeIsInherited ? styles.badgeInherited : styles.badgeStandalone
                ]}
              >
                <View
                  style={[
                    styles.badgeDot,
                    {
                      backgroundColor: badgeIsInherited ? colors.agentDone : colors.statusAmberText
                    }
                  ]}
                />
                <Text
                  style={[
                    styles.contextBadgeText,
                    { color: badgeIsInherited ? colors.agentDone : colors.statusAmberText }
                  ]}
                  numberOfLines={1}
                >
                  {controller.contextBadge.label}
                </Text>
              </View>
              <View style={styles.readonlyPill}>
                <Text style={styles.readonlyPillText}>只读</Text>
              </View>
            </View>
          </View>

          <View style={styles.lifecycleRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="收起侧边栏"
              onPress={controller.collapse}
              style={({ pressed }) => [styles.actionPill, pressed && styles.pressed]}
            >
              <PanelRightClose size={14} color={colors.textSecondary} />
              <Text style={styles.actionPillText}>收起</Text>
            </Pressable>

            {controller.hasActiveSession ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="保留为正式分支"
                onPress={controller.keepAsBranch}
                disabled={controller.isDeleting}
                style={({ pressed }) => [styles.actionPill, pressed && styles.pressed]}
              >
                <GitBranch size={14} color={colors.accentBlue} />
                <Text style={[styles.actionPillText, { color: colors.accentBlue }]}>
                  保留为正式分支
                </Text>
              </Pressable>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="销毁并关闭"
              onPress={() => void controller.destroyAndClose()}
              disabled={controller.isDeleting}
              style={({ pressed }) => [
                styles.actionPill,
                styles.destroyPill,
                pressed && styles.pressed
              ]}
            >
              {controller.isDeleting ? (
                <ActivityIndicator size="small" color={colors.statusRed} />
              ) : (
                <Trash2 size={14} color={colors.statusRed} />
              )}
              <Text style={[styles.actionPillText, { color: colors.statusRed }]}>
                {controller.isDeleting ? '销毁中…' : '销毁并关闭'}
              </Text>
            </Pressable>
          </View>
        </View>

        {/* Secondary read-only defense banner if agent attempts a non-auto-approved tool */}
        {controller.pendingApproval ? (
          <View style={styles.approvalBanner}>
            <View style={styles.approvalTextRow}>
              <ShieldAlert size={16} color={colors.statusAmberText} />
              <Text style={styles.approvalText} numberOfLines={2}>
                {controller.pendingApproval.canManualAllowOnce
                  ? `只读保护：Agent 请求「${controller.pendingApproval.title}」，确认不改文件可允许本次。`
                  : `只读保护：Agent 请求修改操作「${controller.pendingApproval.title}」，已限制仅可拒绝。`}
              </Text>
            </View>
            {controller.pendingApproval.detail ? (
              <View style={styles.approvalDetailBox}>
                <Text style={styles.approvalDetailText} numberOfLines={4}>
                  {controller.pendingApproval.detail}
                </Text>
              </View>
            ) : null}
            <View style={styles.approvalActionsRow}>
              {controller.pendingApproval.canManualAllowOnce ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void controller.allowPendingApprovalOnce()}
                  style={({ pressed }) => [styles.allowOnceBtn, pressed && styles.pressed]}
                >
                  <Text style={styles.allowOnceBtnText}>允许本次</Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                onPress={() => void controller.declinePendingApproval()}
                style={({ pressed }) => [styles.declineBtn, pressed && styles.pressed]}
              >
                <Text style={styles.declineBtnText}>拒绝执行</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {controller.noticeMessage ? (
          <View style={styles.noticeBanner}>
            <Text style={styles.noticeText}>{controller.noticeMessage}</Text>
          </View>
        ) : null}

        {controller.errorMessage ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorText}>{controller.errorMessage}</Text>
            <Pressable onPress={controller.dismissError} hitSlop={8}>
              <X size={15} color={colors.statusRed} />
            </Pressable>
          </View>
        ) : null}

        {/* Streaming Markdown + Code + KaTeX Transcript */}
        <View style={styles.transcriptWrap}>
          <WebView
            ref={webViewRef}
            originWhitelist={['*']}
            source={{ html: shellHtml }}
            style={styles.webView}
            javaScriptEnabled
            domStorageEnabled={false}
            mixedContentMode="never"
            allowsLinkPreview={false}
            nestedScrollEnabled
            showsVerticalScrollIndicator
            menuItems={SIDE_CHAT_WEBVIEW_MENU_ITEMS}
            onCustomMenuSelection={handleCustomMenuSelection}
            onMessage={handleWebMessage}
            onShouldStartLoadWithRequest={(req) =>
              req.url === 'about:blank' || req.url.startsWith('data:')
            }
          />
        </View>

        {/* Active in-drawer text selection quick action bar (mirrors native floating menu) */}
        {selectedWebText.length > 0 ? (
          <View style={styles.selectionActionBar}>
            <Text style={styles.selectionPreview} numberOfLines={1}>
              {selectedWebText.replace(/\s+/g, ' ')}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="引用选中内容"
              onPress={() => applyDrawerQuote()}
              style={({ pressed }) => [
                styles.selectionPill,
                styles.selectionPillPrimary,
                pressed && styles.pressed
              ]}
            >
              <Quote size={13} color={colors.accentBlue} />
              <Text style={[styles.selectionPillText, { color: colors.accentBlue }]}>引用</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="复制选中内容"
              onPress={() => copyDrawerSelection()}
              style={({ pressed }) => [styles.selectionPill, pressed && styles.pressed]}
            >
              <Copy size={13} color={colors.textSecondary} />
              <Text style={styles.selectionPillText}>复制</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Selected Quote Card(s) */}
        {controller.pendingQuotes.length > 0 ? (
          <ScrollView
            style={styles.quotesScroll}
            contentContainerStyle={styles.quotesContent}
            keyboardShouldPersistTaps="handled"
          >
            {controller.pendingQuotes.map((quote, idx) => (
              <View key={`${idx}:${quote.slice(0, 24)}`} style={styles.quoteCard}>
                <View style={styles.quoteBar} />
                <Text style={styles.quoteText} numberOfLines={3}>
                  {quote}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="移除此引用片段"
                  onPress={() => controller.removePendingQuote(idx)}
                  hitSlop={8}
                  style={styles.quoteRemoveBtn}
                >
                  <X size={14} color={colors.textMuted} />
                </Pressable>
              </View>
            ))}
          </ScrollView>
        ) : null}

        {/* Bottom Composer — NEVER auto-sends */}
        <View style={styles.composerRow}>
          <TextInput
            ref={inputRef}
            value={controller.draft}
            onChangeText={controller.setDraft}
            placeholder="输入你的追问（不会干扰主线）…"
            placeholderTextColor={colors.textMuted}
            multiline
            maxLength={12000}
            editable={!controller.isDeleting}
            style={styles.input}
            textAlignVertical="top"
          />
          {controller.isWorking ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="停止生成"
              onPress={() => void controller.stopStreaming()}
              style={({ pressed }) => [styles.sendBtn, styles.stopBtn, pressed && styles.pressed]}
            >
              <Square size={15} color={colors.onAccent} fill={colors.onAccent} />
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="发送侧边问题"
              onPress={() => void controller.sendQuestion()}
              disabled={!canSend}
              style={({ pressed }) => [
                styles.sendBtn,
                !canSend && styles.sendBtnDisabled,
                pressed && canSend && styles.pressed
              ]}
            >
              {controller.isLaunching ? (
                <ActivityIndicator size="small" color={colors.onAccent} />
              ) : (
                <ArrowUp size={18} color={colors.onAccent} />
              )}
            </Pressable>
          )}
        </View>
      </View>
    </RightDrawer>
  )
}
