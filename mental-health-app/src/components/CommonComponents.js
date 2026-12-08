import React, { useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  Modal,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { FONTS, SPACING, RADIUS, SHADOWS } from '../theme';
import { useTheme } from '../context/ThemeContext';

function useStyles() {
  const { colors } = useTheme();
  return { COLORS: colors, styles: React.useMemo(() => makeStyles(colors), [colors]) };
}

export function LoadingOverlay({ visible, message = 'Loading...' }) {
  const { COLORS, styles } = useStyles();
  if (!visible) return null;
  return (
    <View style={styles.overlay}>
      <View style={styles.loadingCard}>
        <ActivityIndicator size="large" color={COLORS.primary} />
        <Text style={styles.loadingText}>{message}</Text>
      </View>
    </View>
  );
}

export function ErrorBanner({ message, onDismiss }) {
  const { COLORS, styles } = useStyles();
  if (!message) return null;
  return (
    <View style={styles.errorBanner}>
      <MaterialIcons name="error-outline" size={18} color={COLORS.error} style={styles.errorIcon} />
      <Text style={styles.errorText}>{message}</Text>
      {onDismiss && (
        <TouchableOpacity onPress={onDismiss} style={styles.errorDismissBtn} accessibilityLabel="Dismiss">
          <MaterialIcons name="close" size={18} color={COLORS.error} />
        </TouchableOpacity>
      )}
    </View>
  );
}

export function EmptyState({ iconName = 'inbox', title, message, actionLabel, onAction }) {
  const { COLORS, styles } = useStyles();
  return (
    <View style={styles.emptyContainer}>
      <View style={styles.emptyIconWrap}>
        <MaterialIcons name={iconName} size={52} color={COLORS.primary + '60'} />
      </View>
      <Text style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.emptyMessage}>{message}</Text>
      {actionLabel && onAction && (
        <TouchableOpacity style={styles.emptyAction} onPress={onAction}>
          <Text style={styles.emptyActionText}>{actionLabel}</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

export function ConfirmDialog({ visible, title, message, onConfirm, onCancel, confirmText = 'Confirm', cancelText = 'Cancel', destructive = false }) {
  const { styles } = useStyles();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.modalOverlay}>
        <View style={styles.dialogCard}>
          <Text style={styles.dialogTitle}>{title}</Text>
          <Text style={styles.dialogMessage}>{message}</Text>
          <View style={styles.dialogActions}>
            <TouchableOpacity style={styles.dialogCancelBtn} onPress={onCancel}>
              <Text style={styles.dialogCancelText}>{cancelText}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.dialogConfirmBtn, destructive && styles.dialogDestructiveBtn]}
              onPress={onConfirm}
            >
              <Text style={styles.dialogConfirmText}>{confirmText}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

// Android 15+ draws apps edge-to-edge (targetSdk 35+), so the window no longer shrinks for the
// keyboard; pad the content there, as on iOS. Older Android versions resize the window themselves.
export const KEYBOARD_BEHAVIOR =
  Platform.OS === 'ios' || (Platform.OS === 'android' && Platform.Version >= 35) ? 'padding' : undefined;

/**
 * Keeps its content (e.g. a bottom input bar) above the on-screen keyboard. Measures its own
 * position in the window, so it works under navigation headers without knowing their height.
 */
export function KeyboardAvoider({ style, children }) {
  const ref = useRef(null);
  const [offset, setOffset] = useState(0);
  const handleLayout = () => {
    ref.current?.measureInWindow?.((_x, y) => {
      if (Number.isFinite(y)) setOffset(y);
    });
  };
  return (
    <View ref={ref} style={style} onLayout={handleLayout} collapsable={false}>
      <KeyboardAvoidingView style={keyboardStyles.fill} behavior={KEYBOARD_BEHAVIOR} keyboardVerticalOffset={offset}>
        {children}
      </KeyboardAvoidingView>
    </View>
  );
}

const keyboardStyles = StyleSheet.create({ fill: { flex: 1 } });

export function SectionHeader({ title, subtitle, rightAction }) {
  const { styles } = useStyles();
  return (
    <View style={styles.sectionHeader}>
      <View>
        <Text style={styles.sectionTitle}>{title}</Text>
        {subtitle && <Text style={styles.sectionSubtitle}>{subtitle}</Text>}
      </View>
      {rightAction}
    </View>
  );
}

export function TimeRangeSelector({ value, onChange, options }) {
  const { styles } = useStyles();
  const defaultOptions = options || ['7d', '30d', '90d'];
  const labels = { '7d': '7 Days', '30d': '30 Days', '90d': '90 Days', all: 'All Time' };
  return (
    <View style={styles.rangeContainer}>
      {defaultOptions.map((opt) => (
        <TouchableOpacity
          key={opt}
          style={[styles.rangeButton, value === opt && styles.rangeButtonActive]}
          onPress={() => onChange(opt)}
        >
          <Text style={[styles.rangeText, value === opt && styles.rangeTextActive]}>
            {labels[opt] || opt}
          </Text>
        </TouchableOpacity>
      ))}
    </View>
  );
}

const makeStyles = (COLORS) => StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: COLORS.overlay,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 100,
  },
  loadingCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.xxl,
    alignItems: 'center',
    ...SHADOWS.large,
  },
  loadingText: {
    ...FONTS.medium,
    fontSize: FONTS.sizes.md,
    color: COLORS.textSecondary,
    marginTop: SPACING.md,
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.error + '15',
    borderLeftWidth: 4,
    borderLeftColor: COLORS.error,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    marginBottom: SPACING.md,
    borderRadius: RADIUS.sm,
  },
  errorIcon: { marginRight: SPACING.sm },
  errorText: { ...FONTS.medium, fontSize: FONTS.sizes.md, color: COLORS.error, flex: 1 },
  errorDismissBtn: { padding: 2, marginLeft: SPACING.md },
  emptyContainer: {
    alignItems: 'center',
    paddingVertical: SPACING.xxxl * 2,
    paddingHorizontal: SPACING.xxl,
  },
  emptyIconWrap: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: COLORS.primary + '10',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: SPACING.lg,
 
    paddingHorizontal: SPACING.xxl,
  },
  emptyIcon: { fontSize: 56, marginBottom: SPACING.lg },
  emptyTitle: { ...FONTS.bold, fontSize: FONTS.sizes.xl, color: COLORS.text, marginBottom: SPACING.sm, textAlign: 'center' },
  emptyMessage: { ...FONTS.regular, fontSize: FONTS.sizes.md, color: COLORS.textSecondary, textAlign: 'center', lineHeight: 22, maxWidth: 260 },
  emptyAction: {
    marginTop: SPACING.xl,
    backgroundColor: COLORS.primary,
    paddingHorizontal: SPACING.xxl,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.full,
  },
  emptyActionText: { ...FONTS.semiBold, color: COLORS.textOnPrimary, fontSize: FONTS.sizes.md },
  modalOverlay: {
    flex: 1,
    backgroundColor: COLORS.overlay,
    justifyContent: 'center',
    alignItems: 'center',
    padding: SPACING.xxl,
  },
  dialogCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.xxl,
    width: '100%',
    maxWidth: 340,
    ...SHADOWS.large,
  },
  dialogTitle: { ...FONTS.bold, fontSize: FONTS.sizes.xl, color: COLORS.text, marginBottom: SPACING.sm },
  dialogMessage: { ...FONTS.regular, fontSize: FONTS.sizes.md, color: COLORS.textSecondary, marginBottom: SPACING.xl, lineHeight: 22 },
  dialogActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: SPACING.md },
  dialogCancelBtn: { paddingHorizontal: SPACING.lg, paddingVertical: SPACING.md, borderRadius: RADIUS.md },
  dialogCancelText: { ...FONTS.medium, color: COLORS.textSecondary, fontSize: FONTS.sizes.md },
  dialogConfirmBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.md,
  },
  dialogDestructiveBtn: { backgroundColor: COLORS.error },
  dialogConfirmText: { ...FONTS.semiBold, color: COLORS.textOnPrimary, fontSize: FONTS.sizes.md },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
  },
  sectionTitle: { ...FONTS.bold, fontSize: FONTS.sizes.xxl, color: COLORS.text },
  sectionSubtitle: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, marginTop: 2 },
  rangeContainer: {
    flexDirection: 'row',
    backgroundColor: COLORS.background,
    borderRadius: RADIUS.md,
    padding: SPACING.xs,
    marginHorizontal: SPACING.lg,
    marginBottom: SPACING.md,
  },
  rangeButton: {
    flex: 1,
    paddingVertical: SPACING.sm,
    alignItems: 'center',
    borderRadius: RADIUS.sm,
  },
  rangeButtonActive: { backgroundColor: COLORS.primary },
  rangeText: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary },
  rangeTextActive: { color: COLORS.textOnPrimary },
});
