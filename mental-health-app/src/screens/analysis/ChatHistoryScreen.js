import React, { useState, useCallback, useRef } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  Alert,
  RefreshControl,
  ActivityIndicator,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { analysisService, isUnauthorizedError } from '../../services';
import { EmptyState, ConfirmDialog, ErrorBanner } from '../../components/CommonComponents';
import { getHealthConfig } from '../../components/AnalysisComponents';
import { chatFormatLabel } from '../../utils/chatImport';
import { formatNumber } from '../../utils/format';
import { FONTS, SPACING, RADIUS, SHADOWS } from '../../theme';
import { useTheme } from '../../context/ThemeContext';

const PAGE_SIZE = 20;

const keyExtractor = (item, index) => String(item.id ?? item.analysis_id ?? `chat-${index}`);

export default function ChatHistoryScreen({ navigation }) {
  const { colors: COLORS } = useTheme();
  const styles = React.useMemo(() => makeStyles(COLORS), [COLORS]);
  const HEALTH_CONFIG = React.useMemo(() => getHealthConfig(COLORS), [COLORS]);
  const [history, setHistory] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const loadingMoreRef = useRef(false);

  const loadHistory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await analysisService.getChatHistory(PAGE_SIZE, 0);
      const items = Array.isArray(data) ? data : data?.analyses || [];
      setHistory(items);
      setTotal(typeof data?.total === 'number' ? data.total : items.length);
    } catch (err) {
      if (!isUnauthorizedError(err)) setError(err?.message || 'Failed to load your chat imports.');
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, []);

  // Reload whenever the screen is shown (e.g. after an import or a deletion elsewhere).
  useFocusEffect(useCallback(() => { loadHistory(); }, [loadHistory]));

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current || loading || history.length >= total) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const data = await analysisService.getChatHistory(PAGE_SIZE, history.length);
      const items = Array.isArray(data) ? data : data?.analyses || [];
      setHistory((prev) => {
        const seen = new Set(prev.map((h) => h.id));
        return [...prev, ...items.filter((h) => !seen.has(h.id))];
      });
      if (typeof data?.total === 'number') setTotal(data.total);
      if (items.length === 0) setTotal(history.length);
    } catch (err) {
      if (!isUnauthorizedError(err)) setError(err?.message || 'Failed to load more chat imports.');
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [history.length, loading, total]);

  const handleDelete = useCallback(async () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) return;
    try {
      await analysisService.deleteChatImport(target);
      setHistory((prev) => prev.filter((h) => h.id !== target));
      setTotal((t) => Math.max(0, t - 1));
    } catch (err) {
      if (!isUnauthorizedError(err)) Alert.alert("Couldn't delete", err?.message || 'Please try again.');
    }
  }, [deleteTarget]);

  const openImport = () => navigation.navigate('Analyze', { screen: 'ChatImport', initial: false });

  const renderItem = ({ item }) => {
    const date = item.created_at ? new Date(item.created_at) : null;
    const validDate = date && !Number.isNaN(date.getTime());
    const analysis = item.analysis || {};
    const totalMsgs = item.total_messages || analysis.total_messages_analyzed || analysis.basic_stats?.total_messages || 0;
    const participants = analysis.participants ? Object.entries(analysis.participants) : [];
    const durationDays = analysis.conversation_period?.duration_days;
    const health = analysis.summary?.overall_health || analysis.red_flags?.overall_health;
    const healthConf = HEALTH_CONFIG[health] || null;
    const score = analysis.summary?.health_score;

    return (
      <TouchableOpacity
        style={styles.card}
        onPress={() => navigation.navigate('ChatDetail', { chatId: item.id })}
        activeOpacity={0.7}
      >
        <View style={styles.cardHeader}>
          <View style={styles.headerLeft}>
            <View style={styles.formatBadge}>
              <Text style={styles.formatText}>{chatFormatLabel(item.format_detected || analysis.format_detected)}</Text>
            </View>
            {healthConf && (
              <View style={[styles.healthBadge, { backgroundColor: healthConf.color + '18' }]}>
                <MaterialIcons name={healthConf.icon} size={12} color={healthConf.color} />
                <Text style={[styles.healthText, { color: healthConf.color }]}>
                  {healthConf.label}{typeof score === 'number' ? ` · ${Math.round(score)}/100` : ''}
                </Text>
              </View>
            )}
          </View>
          {validDate && (
            <View style={styles.dateBlock}>
              <Text style={styles.dateText}>{date.toLocaleDateString()}</Text>
              <Text style={styles.timeText}>{date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
            </View>
          )}
        </View>

        <View style={styles.statsRow}>
          <View style={styles.stat}>
            <Text style={styles.statValue}>{formatNumber(totalMsgs)}</Text>
            <Text style={styles.statLabel}>Messages</Text>
          </View>
          <View style={styles.stat}>
            <Text style={styles.statValue}>{participants.length}</Text>
            <Text style={styles.statLabel}>People</Text>
          </View>
          {durationDays != null && (
            <View style={styles.stat}>
              <Text style={styles.statValue}>{formatNumber(durationDays)}</Text>
              <Text style={styles.statLabel}>{durationDays === 1 ? 'Day' : 'Days'}</Text>
            </View>
          )}
        </View>

        {participants.length > 0 && (
          <View style={styles.participantsRow}>
            {participants.slice(0, 4).map(([name, info]) => (
              <View key={name} style={[styles.participantChip, info?.role === 'you' && styles.participantChipYou]}>
                <MaterialIcons name="person" size={11} color={COLORS.primary} />
                <Text style={styles.participantName} numberOfLines={1}>
                  {name}{info?.role === 'you' ? ' (you)' : ''}
                </Text>
              </View>
            ))}
            {participants.length > 4 && (
              <Text style={styles.moreParticipants}>+{participants.length - 4} more</Text>
            )}
          </View>
        )}

        <TouchableOpacity
          style={styles.deleteBtn}
          onPress={() => setDeleteTarget(item.id)}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
          accessibilityLabel="Delete this chat analysis"
        >
          <MaterialIcons name="delete-outline" size={20} color={COLORS.error} />
        </TouchableOpacity>
      </TouchableOpacity>
    );
  };

  if (!loaded && loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  if (loaded && !loading && history.length === 0) {
    return error ? (
      <EmptyState
        iconName="cloud-off"
        title="Couldn't load chat imports"
        message={error}
        actionLabel="Try again"
        onAction={loadHistory}
      />
    ) : (
      <EmptyState
        iconName="chat-bubble-outline"
        title="No chat imports yet"
        message="Import a WhatsApp, Telegram or Discord chat to see its analysis here."
        actionLabel="Import a chat"
        onAction={openImport}
      />
    );
  }

  return (
    <View style={styles.container}>
      <FlatList
        data={history}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl refreshing={loading} onRefresh={loadHistory} colors={[COLORS.primary]} />
        }
        ListHeaderComponent={error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}
        ListFooterComponent={loadingMore ? <ActivityIndicator style={styles.footer} color={COLORS.primary} /> : null}
        ItemSeparatorComponent={Separator}
        onEndReached={loadMore}
        onEndReachedThreshold={0.4}
      />

      <ConfirmDialog
        visible={!!deleteTarget}
        title="Delete chat analysis"
        message="This permanently deletes this chat analysis and removes its messages from your dashboard."
        confirmText="Delete"
        destructive
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </View>
  );
}

function Separator() {
  return <View style={separatorStyle.separator} />;
}

const separatorStyle = StyleSheet.create({ separator: { height: SPACING.md } });

const makeStyles = (COLORS) => StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: COLORS.background },
  list: { padding: SPACING.lg },
  footer: { marginVertical: SPACING.lg },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    ...SHADOWS.small,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    marginBottom: SPACING.md,
  },
  headerLeft: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.xs, flex: 1 },
  formatBadge: {
    backgroundColor: COLORS.primary + '15',
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.full,
  },
  formatText: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, color: COLORS.primary },
  healthBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.full,
  },
  healthText: { ...FONTS.semiBold, fontSize: FONTS.sizes.xs },
  dateBlock: { alignItems: 'flex-end', marginLeft: SPACING.sm },
  dateText: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textLight },
  timeText: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textLight, marginTop: 1 },
  statsRow: { flexDirection: 'row', gap: SPACING.xl, marginBottom: SPACING.sm },
  stat: { alignItems: 'center' },
  statValue: { ...FONTS.bold, fontSize: FONTS.sizes.xl, color: COLORS.text },
  statLabel: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textSecondary },
  participantsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.xs,
    marginTop: SPACING.xs,
    marginBottom: SPACING.sm,
    paddingRight: SPACING.xxl,
  },
  participantChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: COLORS.background,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 3,
    borderRadius: RADIUS.full,
  },
  participantChipYou: { backgroundColor: COLORS.primary + '15' },
  participantName: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textSecondary, maxWidth: 120 },
  moreParticipants: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textLight, alignSelf: 'center' },
  deleteBtn: { position: 'absolute', right: SPACING.md, bottom: SPACING.md, padding: SPACING.xs },
});
