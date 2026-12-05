import React, { useEffect, useState, useCallback } from 'react';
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
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { useAnalysis } from '../../context/AnalysisContext';
import { SentimentBadge, RiskIndicator } from '../../components/AnalysisComponents';
import { EmptyState, ConfirmDialog, ErrorBanner } from '../../components/CommonComponents';
import { isUnauthorizedError } from '../../services';
import { FONTS, SPACING, RADIUS, SHADOWS } from '../../theme';
import { useTheme } from '../../context/ThemeContext';

const itemId = (item) => item.analysis_id || item.id || item._id;
const keyExtractor = (item, index) => String(itemId(item) ?? `${item.timestamp || 'item'}-${index}`);

export default function AnalysisHistoryScreen({ navigation }) {
  const { colors: COLORS } = useTheme();
  const styles = React.useMemo(() => makeStyles(COLORS), [COLORS]);
  const { analysisHistory, isLoading, error, loadAnalysisHistory, removeAnalysis } = useAnalysis();
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [dismissedError, setDismissedError] = useState(null);

  useEffect(() => {
    loadAnalysisHistory().finally(() => setLoaded(true));
  }, [loadAnalysisHistory]);

  const handleDelete = useCallback(async () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) return;
    try {
      await removeAnalysis(target);
    } catch (err) {
      if (!isUnauthorizedError(err)) Alert.alert("Couldn't delete", err?.message || 'Please try again.');
    }
  }, [deleteTarget, removeAnalysis]);

  const renderItem = ({ item }) => {
    const date = new Date(item.timestamp || item.created_at);
    const validDate = !Number.isNaN(date.getTime());
    const showRisk = item.risk?.level === 'moderate' || item.risk?.level === 'high';

    return (
      <View style={styles.historyItem}>
        <View style={styles.itemHeader}>
          <View style={styles.badges}>
            <SentimentBadge sentiment={item.sentiment} size="sm" />
            {item.source === 'voice' && (
              <View style={styles.sourceBadge}>
                <MaterialIcons name="mic" size={12} color={COLORS.textSecondary} />
                <Text style={styles.sourceText}>Voice</Text>
              </View>
            )}
            {showRisk && <RiskIndicator risk={item.risk} />}
          </View>
          {validDate && (
            <Text style={styles.itemTime}>
              {date.toLocaleDateString()} {date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </Text>
          )}
        </View>
        <Text style={styles.itemMessage} numberOfLines={3}>{item.message}</Text>
        <View style={styles.itemFooter}>
          <Text style={styles.confText}>
            Confidence: {Math.round((item.confidence || 0) * 100)}%
          </Text>
          {!!itemId(item) && (
            <TouchableOpacity
              onPress={() => setDeleteTarget(itemId(item))}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              accessibilityLabel="Delete this analysis"
            >
              <MaterialIcons name="delete-outline" size={22} color={COLORS.error} />
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  };

  const visibleError = error && error !== dismissedError ? error : null;

  if (!loaded && isLoading && analysisHistory.length === 0) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  if (loaded && !isLoading && analysisHistory.length === 0) {
    return error ? (
      <EmptyState
        iconName="cloud-off"
        title="Couldn't load your history"
        message={error}
        actionLabel="Try again"
        onAction={loadAnalysisHistory}
      />
    ) : (
      <EmptyState
        iconName="bar-chart"
        title="No analyses yet"
        message="Analyse a message or a voice note to see your history here."
        actionLabel="Analyse a message"
        onAction={() => navigation.navigate('Analyze', { screen: 'AnalyzeMain' })}
      />
    );
  }

  return (
    <View style={styles.container}>
      <FlatList
        data={analysisHistory}
        keyExtractor={keyExtractor}
        renderItem={renderItem}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl refreshing={isLoading} onRefresh={loadAnalysisHistory} colors={[COLORS.primary]} />
        }
        ListHeaderComponent={visibleError ? (
          <ErrorBanner message={visibleError} onDismiss={() => setDismissedError(visibleError)} />
        ) : null}
        ItemSeparatorComponent={Separator}
      />

      <ConfirmDialog
        visible={!!deleteTarget}
        title="Delete analysis"
        message="This permanently deletes this analysis."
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
  historyItem: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    ...SHADOWS.small,
  },
  itemHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: SPACING.sm,
    gap: SPACING.sm,
  },
  badges: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: SPACING.xs, flex: 1 },
  sourceBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 2,
    borderRadius: RADIUS.full,
    backgroundColor: COLORS.background,
  },
  sourceText: { ...FONTS.medium, fontSize: FONTS.sizes.xs, color: COLORS.textSecondary },
  itemTime: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textLight },
  itemMessage: { ...FONTS.regular, fontSize: FONTS.sizes.md, color: COLORS.text, lineHeight: 20, marginBottom: SPACING.sm },
  itemFooter: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  confText: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary },
});
