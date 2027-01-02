import { Pressable, View } from 'react-native'
import { ChevronLeft } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'

/**
 * Slim right-edge pull handle (~24px wide, sits inside the screen's right gutter so it does not
 * obscure message text) to reopen a collapsed side-chat drawer.
 */
export function MobileSideChatEdgeBadge({
  visible,
  isWorking,
  onPress
}: {
  readonly visible: boolean
  readonly isWorking: boolean
  readonly onPress: () => void
}): React.JSX.Element | null {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const insets = useSafeAreaInsets()
  if (!visible) {
    return null
  }
  return (
    <View
      pointerEvents="box-none"
      style={[styles.container, { right: Math.max(0, insets.right) }]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="重新打开侧边提问"
        hitSlop={{ top: 10, bottom: 10, left: 10, right: 0 }}
        onPress={onPress}
        style={({ pressed }) => [styles.handle, pressed && styles.pressed]}
      >
        <View
          style={[
            styles.dot,
            { backgroundColor: isWorking ? colors.agentWorking : colors.agentDone }
          ]}
        />
        <ChevronLeft size={14} color={colors.textSecondary} strokeWidth={2.4} />
      </Pressable>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  container: {
    position: 'absolute',
    top: '46%',
    zIndex: 850,
    elevation: 6
  },
  handle: {
    width: 22,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: colors.bgPanel,
    opacity: 0.9,
    borderTopLeftRadius: 11,
    borderBottomLeftRadius: 11,
    borderWidth: 1,
    borderRightWidth: 0,
    borderColor: colors.floatingCardBorder,
    shadowColor: '#000',
    shadowOffset: { width: -1, height: 1 },
    shadowOpacity: 0.18,
    shadowRadius: 4
  },
  pressed: {
    opacity: 0.65
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 999
  }
}))
