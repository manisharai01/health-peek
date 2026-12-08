import React, { useState, useCallback, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  RefreshControl,
  TouchableOpacity,
  ActivityIndicator,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import LinearGradient from 'react-native-linear-gradient';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { dashboardService, isUnauthorizedError } from '../../services';
import { TimeRangeSelector, ErrorBanner } from '../../components/CommonComponents';
import { SupportResourcesCard, DEFAULT_SUPPORT_RESOURCES } from '../../components/AnalysisComponents';
import { CONFIG } from '../../config';
import { parseLocalDate, formatNumber, capitalize } from '../../utils/format';
import { FONTS, SPACING, RADIUS, SHADOWS } from '../../theme';
import { useTheme } from '../../context/ThemeContext';

/** 0.03 messages a day over a long period reads as "<0.1", not a broken-looking "0.0". */
const formatPerDay = (value) => {
  const n = Number(value) || 0;
  if (n > 0 && n < 0.1) return '<0.1';
  return n.toFixed(1);
};

const TREND_INFO = {
  improving: { icon: 'trending-up', label: 'Improving', colorKey: 'positive' },
  declining: { icon: 'trending-down', label: 'Declining', colorKey: 'negative' },
  stable: { icon: 'trending-flat', label: 'Stable', colorKey: 'info' },
  insufficient_data: { icon: 'more-horiz', label: 'Not enough data yet', colorKey: 'textSecondary' },
};

const CHART_HEIGHT = 90;
const MAX_CHART_POINTS = 60;

export default function DashboardScreen({ navigation }) {
  const { colors: COLORS, gradients: GRADIENTS } = useTheme();
  const styles = React.useMemo(() => makeStyles(COLORS), [COLORS]);
  const [stats, setStats] = useState(null);
  const [moodTrends, setMoodTrends] = useState(null);
  const [timeRange, setTimeRange] = useState('30d');
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(null);
  const requestRef = useRef(0);
  const chartRef = useRef(null);

  const loadData = useCallback(async () => {
    const request = ++requestRef.current;
    setLoading(true);
    setError(null);
    try {
      const [statsData, moodData] = await Promise.all([
        dashboardService.getDashboardStats(timeRange),
        dashboardService.getMoodTrends(timeRange),
      ]);
      if (request !== requestRef.current) return; // a newer range was selected meanwhile
      setStats(statsData);
      setMoodTrends(moodData);
    } catch (err) {
      if (request !== requestRef.current) return;
      if (!isUnauthorizedError(err)) setError(err?.message || 'Failed to load your dashboard.');
    } finally {
      if (request === requestRef.current) {
        setLoading(false);
        setLoaded(true);
      }
    }
  }, [timeRange]);

  // Refresh when the tab is shown (new analyses may have been added) and when the range changes.
  useFocusEffect(useCallback(() => { loadData(); }, [loadData]));

  const getRiskColor = (level) => {
    const colors = {
      low: COLORS.riskLow,
      medium: COLORS.riskMedium,
      high: COLORS.riskHigh,
      critical: COLORS.riskCritical,
    };
    return colors[level?.toLowerCase()] || COLORS.textSecondary;
  };

  const isEmpty = !!stats && (typeof stats.isEmpty === 'boolean' ? stats.isEmpty : !stats.totalAnalyses);
  const trend = TREND_INFO[stats?.trend] || null;
  const topEmotions = Array.isArray(stats?.topEmotions) ? stats.topEmotions.filter((e) => e && e.emotion) : [];
  const distribution = stats?.sentimentDistribution || null;
  const distributionTotal = distribution
    ? Object.values(distribution).reduce((a, b) => a + (Number(b) || 0), 0)
    : 0;
  const sources = stats?.sourceBreakdown || null;
  const points = Array.isArray(moodTrends?.trends) ? moodTrends.trends.slice(-MAX_CHART_POINTS) : [];
  const maxCount = points.reduce((m, p) => Math.max(m, Number(p.count) || 0), 0) || 1;

  // totalDataPoints counts days; the caption counts the messages behind the bars shown
  const chartMessages = points.reduce((s, p) => s + (Number(p.count) || 0), 0);

  const renderChart = () => (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>Mood over time</Text>
      <Text style={styles.cardSubtitle}>
        {formatNumber(chartMessages)} {chartMessages === 1 ? 'message' : 'messages'} · one bar per day
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.trendScroll}
        ref={chartRef}
        onContentSizeChange={() => chartRef.current?.scrollToEnd({ animated: false })}
      >
        <View style={styles.trendBars}>
          {points.map((point) => {
            const count = Number(point.count) || 0;
            const pos = Number(point.positive) || 0;
            const neg = Number(point.negative) || 0;
            const neu = Number(point.neutral) || 0;
            const hasSplit = pos + neg + neu > 0;
            const height = Math.max(8, Math.round((count / maxCount) * CHART_HEIGHT));
            const date = parseLocalDate(point.date);
            const fallbackColor = point.sentiment === 'positive'
              ? COLORS.positive
              : point.sentiment === 'negative' ? COLORS.negative : COLORS.neutral;
            return (
              <View key={point.date} style={styles.trendBarContainer}>
                <View style={[styles.trendBar, { height }]}>
                  {hasSplit ? (
                    <>
                      {neg > 0 && <View style={[styles.trendSegment, { flex: neg, backgroundColor: COLORS.negative }]} />}
                      {neu > 0 && <View style={[styles.trendSegment, { flex: neu, backgroundColor: COLORS.neutral }]} />}
                      {pos > 0 && <View style={[styles.trendSegment, { flex: pos, backgroundColor: COLORS.positive }]} />}
                    </>
                  ) : (
                    <View style={[styles.trendSegment, styles.flex1, { backgroundColor: fallbackColor }]} />
                  )}
                </View>
                <Text style={styles.trendDate}>
                  {date ? date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : point.date}
                </Text>
              </View>
            );
          })}
        </View>
      </ScrollView>
      <View style={styles.trendLegend}>
        {[['Positive', COLORS.positive], ['Neutral', COLORS.neutral], ['Negative', COLORS.negative]].map(([label, color]) => (
          <View key={label} style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: color }]} />
            <Text style={styles.legendText}>{label}</Text>
          </View>
        ))}
      </View>
    </View>
  );

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl refreshing={loading && loaded} onRefresh={loadData} colors={[COLORS.primary]} />
      }
    >
      <TimeRangeSelector value={timeRange} onChange={setTimeRange} options={CONFIG.REPORT_TIME_RANGES} />
      {/* A failed refresh over data already shown. With nothing loaded, the card below says it (and
          dismissing a banner there would also remove its "Try again", leaving an empty screen). */}
      {stats && <ErrorBanner message={error} onDismiss={() => setError(null)} />}

      <TouchableOpacity
        style={styles.suggestionsBtn}
        onPress={() => navigation.navigate('Suggestions')}
        activeOpacity={0.8}
      >
        <MaterialIcons name="tips-and-updates" size={20} color={COLORS.primary} />
        <View style={styles.flex1}>
          <Text style={styles.suggestionsTitle}>Personal suggestions</Text>
          <Text style={styles.suggestionsSub}>Ideas and articles based on your recent analyses</Text>
        </View>
        <MaterialIcons name="chevron-right" size={22} color={COLORS.textLight} />
      </TouchableOpacity>

      {!loaded && loading && (
        <ActivityIndicator size="large" color={COLORS.primary} style={styles.loader} />
      )}

      {loaded && !stats && error && (
        <View style={styles.emptyCard}>
          <MaterialIcons name="cloud-off" size={40} color={COLORS.textLight} />
          <Text style={styles.emptyTitle}>Couldn't load your dashboard</Text>
          <Text style={styles.emptyText}>{error}</Text>
          <TouchableOpacity style={styles.primaryBtn} onPress={loadData}>
            <Text style={styles.primaryBtnText}>Try again</Text>
          </TouchableOpacity>
        </View>
      )}

      {stats && isEmpty && (
        <View style={styles.emptyCard}>
          <MaterialIcons name="insights" size={40} color={COLORS.primary + '80'} />
          <Text style={styles.emptyTitle}>No data for this period</Text>
          <Text style={styles.emptyText}>
            Analyse a message, record a voice note or import a chat — your mood trends will appear here.
          </Text>
          <View style={styles.emptyActions}>
            <TouchableOpacity
              style={styles.primaryBtn}
              onPress={() => navigation.navigate('Analyze', { screen: 'AnalyzeMain' })}
            >
              <Text style={styles.primaryBtnText}>Analyse a message</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.ghostBtn}
              onPress={() => navigation.navigate('Analyze', { screen: 'ChatImport', initial: false })}
            >
              <Text style={styles.ghostBtnText}>Import a chat</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {stats && !isEmpty && (
        <>
          <LinearGradient
            colors={GRADIENTS.primary}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.wellbeingCard}
          >
            <View style={styles.wellbeingCircle}>
              <Text style={styles.wellbeingScore}>{(Number(stats.wellbeingScore) || 0).toFixed(1)}</Text>
              <Text style={styles.wellbeingMax}>/10</Text>
            </View>
            <Text style={styles.wellbeingLabel}>Wellbeing score</Text>
            {!!stats.description && <Text style={styles.wellbeingDesc}>{stats.description}</Text>}
            {trend && (
              <View style={styles.trendPill}>
                <MaterialIcons name={trend.icon} size={16} color="#FFFFFF" />
                <Text style={styles.trendPillText}>{trend.label}</Text>
              </View>
            )}
          </LinearGradient>

          <View style={styles.statsRow}>
            <View style={[styles.statCard, { borderLeftColor: getRiskColor(stats.riskLevel) }]}>
              <Text style={[styles.statCardValue, { color: getRiskColor(stats.riskLevel) }]}>
                {stats.riskLevel || 'Unknown'}
              </Text>
              <Text style={styles.statCardLabel}>Risk level</Text>
            </View>
            <View style={[styles.statCard, { borderLeftColor: COLORS.info }]}>
              <Text style={[styles.statCardValue, { color: COLORS.info }]}>
                {formatNumber(stats.communicationFrequency || 0)}
              </Text>
              <Text style={styles.statCardLabel}>Messages analysed</Text>
            </View>
          </View>

          <View style={styles.statsRow}>
            <View style={[styles.statCard, { borderLeftColor: COLORS.primary }]}>
              <Text style={[styles.statCardValue, { color: COLORS.primary }]}>
                {formatPerDay(stats.messagesPerDay)}
              </Text>
              <Text style={styles.statCardLabel}>Messages per day</Text>
            </View>
            <View style={[styles.statCard, { borderLeftColor: COLORS.accent }]}>
              <Text style={[styles.statCardValue, { color: COLORS.accent }]}>
                {formatNumber(stats.activeDays || 0)}
              </Text>
              <Text style={styles.statCardLabel}>Active days</Text>
            </View>
          </View>

          {distribution && distributionTotal > 0 && (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Sentiment</Text>
              {['positive', 'neutral', 'negative'].map((sentiment) => {
                const count = Number(distribution[sentiment]) || 0;
                const pct = (count / distributionTotal) * 100;
                const color = COLORS[sentiment] || COLORS.textSecondary;
                return (
                  <View key={sentiment} style={styles.distRow}>
                    <Text style={[styles.distLabel, { color }]}>{capitalize(sentiment)}</Text>
                    <View style={styles.distBarTrack}>
                      <View style={[styles.distBarFill, { width: `${pct}%`, backgroundColor: color }]} />
                    </View>
                    <Text style={styles.distPct}>{Math.round(pct)}%</Text>
                  </View>
                );
              })}
              <Text style={styles.cardFootnote}>
                Average confidence {Math.round((Number(stats.averageConfidence) || 0) * 100)}%
              </Text>
            </View>
          )}

          {topEmotions.length > 0 && (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Most common emotions</Text>
              <View style={styles.chipRow}>
                {topEmotions.slice(0, 6).map((e) => (
                  <View key={e.emotion} style={styles.chip}>
                    <Text style={styles.chipText}>
                      {capitalize(e.emotion)}{typeof e.share === 'number' ? ` ${Math.round(e.share * 100)}%` : ''}
                    </Text>
                  </View>
                ))}
              </View>
            </View>
          )}

          {points.length > 0 && renderChart()}

          {String(stats.riskLevel || '').toLowerCase() === 'high' && (
            <SupportResourcesCard
              resources={DEFAULT_SUPPORT_RESOURCES}
              message="Your recent messages suggest you've been going through a lot. You don't have to handle it alone — these free, confidential services can help, and the Companion is here any time."
            />
          )}

          {sources && (sources.direct || sources.chat_import || sources.voice) ? (
            <View style={styles.card}>
              <Text style={styles.cardTitle}>Where your data comes from</Text>
              <View style={styles.sourceRow}>
                {[
                  ['edit-note', 'Typed', sources.direct],
                  ['chat', 'Chat imports', sources.chat_import],
                  ['mic', 'Voice', sources.voice],
                ].map(([icon, label, value]) => (
                  <View key={label} style={styles.sourceItem}>
                    <MaterialIcons name={icon} size={18} color={COLORS.primary} />
                    <Text style={styles.sourceValue}>{formatNumber(value || 0)}</Text>
                    <Text style={styles.sourceLabel}>{label}</Text>
                  </View>
                ))}
              </View>
            </View>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}

const makeStyles = (COLORS) => StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  content: { padding: SPACING.lg, paddingBottom: SPACING.xxxl },
  flex1: { flex: 1 },
  loader: { marginTop: SPACING.xxxl },
  suggestionsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    marginBottom: SPACING.lg,
    borderWidth: 1,
    borderColor: COLORS.primary + '30',
    ...SHADOWS.small,
  },
  suggestionsTitle: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.text },
  suggestionsSub: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textSecondary, marginTop: 2 },
  emptyCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.xxl,
    alignItems: 'center',
    gap: SPACING.sm,
    ...SHADOWS.small,
  },
  emptyTitle: { ...FONTS.bold, fontSize: FONTS.sizes.lg, color: COLORS.text, textAlign: 'center' },
  emptyText: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, textAlign: 'center', lineHeight: 20 },
  emptyActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: SPACING.sm, marginTop: SPACING.sm },
  primaryBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.md,
  },
  primaryBtnText: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, color: COLORS.textOnPrimary },
  ghostBtn: {
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.primary,
  },
  ghostBtnText: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, color: COLORS.primary },
  wellbeingCard: {
    borderRadius: RADIUS.xl,
    padding: SPACING.xxl,
    alignItems: 'center',
    marginBottom: SPACING.lg,
    ...SHADOWS.glow,
    overflow: 'hidden',
  },
  wellbeingCircle: {
    width: 120,
    height: 120,
    borderRadius: 60,
    backgroundColor: 'rgba(255,255,255,0.2)',
    justifyContent: 'center',
    alignItems: 'center',
    flexDirection: 'row',
    marginBottom: SPACING.md,
    borderWidth: 4,
    borderColor: 'rgba(255,255,255,0.35)',
  },
  wellbeingScore: { ...FONTS.bold, fontSize: 40, color: '#FFFFFF' },
  wellbeingMax: { ...FONTS.regular, fontSize: FONTS.sizes.lg, color: 'rgba(255,255,255,0.7)', marginTop: 10 },
  wellbeingLabel: { ...FONTS.bold, fontSize: FONTS.sizes.xl, color: '#FFFFFF', letterSpacing: 0.5 },
  wellbeingDesc: {
    ...FONTS.regular,
    fontSize: FONTS.sizes.md,
    color: 'rgba(255,255,255,0.9)',
    textAlign: 'center',
    marginTop: SPACING.xs,
  },
  trendPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: SPACING.md,
    paddingHorizontal: SPACING.md,
    paddingVertical: 4,
    borderRadius: RADIUS.full,
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  trendPillText: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, color: '#FFFFFF' },
  statsRow: { flexDirection: 'row', gap: SPACING.md, marginBottom: SPACING.md },
  statCard: {
    flex: 1,
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.xl,
    padding: SPACING.lg,
    borderLeftWidth: 4,
    ...SHADOWS.medium,
  },
  statCardValue: { ...FONTS.bold, fontSize: 24, textTransform: 'capitalize' },
  statCardLabel: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, marginTop: 4 },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.xl,
    marginBottom: SPACING.md,
    ...SHADOWS.medium,
  },
  cardTitle: { ...FONTS.bold, fontSize: FONTS.sizes.lg, color: COLORS.text, marginBottom: SPACING.md },
  cardSubtitle: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, marginTop: -SPACING.sm, marginBottom: SPACING.md },
  cardFootnote: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textLight, marginTop: SPACING.xs },
  distRow: { flexDirection: 'row', alignItems: 'center', marginBottom: SPACING.sm },
  // minWidth, not width: with large system text "Positive" and "82%" need more room (else split mid-word)
  distLabel: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, minWidth: 70 },
  distBarTrack: { flex: 1, height: 10, backgroundColor: COLORS.background, borderRadius: 5, marginHorizontal: SPACING.sm, overflow: 'hidden' },
  distBarFill: { height: 10, borderRadius: 5 },
  distPct: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.text, minWidth: 40, textAlign: 'right' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm },
  chip: {
    backgroundColor: COLORS.primaryLight + '20',
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.full,
  },
  chipText: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.primary },
  trendScroll: { marginBottom: SPACING.md },
  trendBars: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: SPACING.sm,
    paddingVertical: SPACING.sm,
    minHeight: CHART_HEIGHT + 30,
  },
  trendBarContainer: { alignItems: 'center', width: 36 },
  trendBar: { width: 20, borderRadius: 6, overflow: 'hidden', flexDirection: 'column' },
  trendSegment: { width: '100%' },
  trendDate: { ...FONTS.regular, fontSize: 9, color: COLORS.textLight, marginTop: 4 },
  trendLegend: { flexDirection: 'row', justifyContent: 'center', gap: SPACING.lg },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: SPACING.xs },
  legendDot: { width: 10, height: 10, borderRadius: 5 },
  legendText: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary },
  sourceRow: { flexDirection: 'row', justifyContent: 'space-around' },
  sourceItem: { alignItems: 'center', gap: 2 },
  sourceValue: { ...FONTS.bold, fontSize: FONTS.sizes.lg, color: COLORS.text },
  sourceLabel: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textSecondary },
});
