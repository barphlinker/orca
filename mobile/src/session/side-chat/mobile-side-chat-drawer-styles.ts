import { Platform } from 'react-native'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet } from '../../theme/themed-styles'

export const sideChatDrawerStylesSheet = themedStyleSheet((colors) => ({
  container: {
    flex: 1,
    minHeight: 0
  },
  header: {
    paddingBottom: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSubtle,
    gap: spacing.xs + 2
  },
  headerTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.xs
  },
  title: {
    color: colors.textPrimary,
    fontSize: 16,
    fontWeight: '700'
  },
  badgeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1
  },
  contextBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: radii.pill,
    borderWidth: 1
  },
  badgeInherited: {
    backgroundColor: 'rgba(16, 185, 129, 0.12)',
    borderColor: 'rgba(16, 185, 129, 0.3)'
  },
  badgeStandalone: {
    backgroundColor: colors.statusAmberTint,
    borderColor: 'rgba(234, 179, 8, 0.35)'
  },
  badgeDot: {
    width: 6,
    height: 6,
    borderRadius: 999
  },
  contextBadgeText: {
    fontSize: 11.5,
    fontWeight: '600'
  },
  readonlyPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: radii.pill,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  readonlyPillText: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '600'
  },
  lifecycleRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6
  },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: radii.pill,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  destroyPill: {
    backgroundColor: colors.statusRedTint,
    borderColor: 'rgba(255, 101, 104, 0.3)'
  },
  actionPillText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600'
  },
  approvalBanner: {
    marginTop: spacing.xs,
    padding: spacing.xs + 2,
    borderRadius: radii.surface,
    backgroundColor: colors.statusAmberTint,
    borderWidth: 1,
    borderColor: 'rgba(234, 179, 8, 0.4)',
    gap: spacing.xs
  },
  approvalTextRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6
  },
  approvalText: {
    flex: 1,
    color: colors.textPrimary,
    fontSize: 12,
    lineHeight: 17
  },
  approvalDetailBox: {
    paddingHorizontal: 8,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: colors.bgPanel,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  approvalDetailText: {
    color: colors.textSecondary,
    fontSize: 11.5,
    lineHeight: 16,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' })
  },
  approvalActionsRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 8
  },
  allowOnceBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.pill,
    backgroundColor: 'rgba(59, 130, 246, 0.14)',
    borderWidth: 1,
    borderColor: colors.accentBlue
  },
  allowOnceBtnText: {
    color: colors.accentBlue,
    fontSize: 12,
    fontWeight: '600'
  },
  declineBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: radii.pill,
    backgroundColor: colors.statusRedTint,
    borderWidth: 1,
    borderColor: colors.statusRed
  },
  declineBtnText: {
    color: colors.statusRed,
    fontSize: 12,
    fontWeight: '600'
  },
  noticeBanner: {
    marginTop: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: colors.statusAmberTint
  },
  noticeText: {
    color: colors.statusAmberText,
    fontSize: 12,
    lineHeight: 16
  },
  errorBanner: {
    marginTop: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: 7,
    borderRadius: 8,
    backgroundColor: colors.statusRedTint,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8
  },
  errorText: {
    flex: 1,
    color: colors.statusRed,
    fontSize: 12,
    lineHeight: 16
  },
  transcriptWrap: {
    flex: 1,
    minHeight: 120,
    marginVertical: spacing.xs,
    overflow: 'hidden'
  },
  webView: {
    flex: 1,
    backgroundColor: 'transparent'
  },
  selectionActionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    marginBottom: spacing.xs,
    borderRadius: 10,
    backgroundColor: colors.bgPanel,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  selectionPreview: {
    flex: 1,
    minWidth: 0,
    color: colors.textMuted,
    fontSize: 12
  },
  selectionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: radii.pill,
    backgroundColor: colors.bgRaised,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  selectionPillPrimary: {
    backgroundColor: 'rgba(59, 130, 246, 0.14)',
    borderColor: 'rgba(59, 130, 246, 0.42)'
  },
  selectionPillText: {
    color: colors.textSecondary,
    fontSize: 12,
    fontWeight: '600'
  },
  quotesScroll: {
    maxHeight: 112,
    marginBottom: spacing.xs
  },
  quotesContent: {
    gap: 6
  },
  quoteCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    paddingHorizontal: 9,
    paddingVertical: 7,
    borderRadius: 10,
    backgroundColor: colors.bgPanel,
    borderWidth: 1,
    borderColor: colors.borderSubtle
  },
  quoteBar: {
    width: 3,
    alignSelf: 'stretch',
    borderRadius: 2,
    backgroundColor: colors.accentBlue
  },
  quoteText: {
    flex: 1,
    color: colors.textSecondary,
    fontSize: 12.5,
    lineHeight: 17
  },
  quoteRemoveBtn: {
    padding: 2
  },
  composerRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.borderSubtle
  },
  input: {
    flex: 1,
    minHeight: 40,
    maxHeight: 120,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 14,
    backgroundColor: colors.composerSurface,
    borderWidth: 1,
    borderColor: colors.composerBorder,
    color: colors.textPrimary,
    fontSize: 14,
    lineHeight: 19
  },
  sendBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentBlue
  },
  stopBtn: {
    backgroundColor: colors.statusRed
  },
  sendBtnDisabled: {
    opacity: 0.4
  },
  pressed: {
    opacity: 0.75
  }
}))
