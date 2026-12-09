import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  ActivityIndicator,
  TouchableOpacity,
} from 'react-native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { analysisService, isUnauthorizedError } from '../../services';
import {
  SentimentBadge,
  SupportResourcesCard,
  DEFAULT_SUPPORT_RESOURCES,
  getHealthConfig,
  languageName,
} from '../../components/AnalysisComponents';
import { formatDuration, formatNumber, capitalize } from '../../utils/format';
import { chatFormatLabel } from '../../utils/chatImport';
import { FONTS, SPACING, RADIUS, SHADOWS } from '../../theme';
import { useTheme } from '../../context/ThemeContext';

const pct = (value) => `${Math.max(0, Math.min(100, Math.round((Number(value) || 0) * 100)))}%`;
const isNonEmptyObject = (value) => !!value && typeof value === 'object' && Object.keys(value).length > 0;
const toFlag = (item) => (typeof item === 'string' ? { description: item } : item || {});

function SectionCard({ styles, COLORS, icon, title, titleColor, accent, children }) {
  return (
    <View style={[styles.card, accent && styles.cardAccent, accent && { borderLeftColor: accent }]}>
      <View style={styles.cardTitleRow}>
        <MaterialIcons name={icon} size={18} color={titleColor || COLORS.text} />
        <Text style={[styles.cardTitleText, titleColor && { color: titleColor }]}>{title}</Text>
      </View>
      {children}
    </View>
  );
}

function StatBox({ styles, label, value, small }) {
  return (
    <View style={styles.statBox}>
      <Text style={[styles.statValue, small && styles.statValueSm]} numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
      <Text style={styles.statLabel} numberOfLines={1} adjustsFontSizeToFit>{label}</Text>
    </View>
  );
}

function MetricRow({ styles, label, value }) {
  return (
    <View style={styles.metricRow}>
      <Text style={styles.metricLabel}>{label}</Text>
      <Text style={styles.metricValue}>{value}</Text>
    </View>
  );
}

function BarRow({ styles, label, ratio, value, color, labelWidth }) {
  return (
    <View style={styles.barRow}>
      <Text style={[styles.barLabel, labelWidth && { width: labelWidth }]} numberOfLines={1}>{label}</Text>
      <View style={styles.barTrack}>
        <View style={[styles.barFill, { width: pct(ratio), backgroundColor: color }]} />
      </View>
      <Text style={styles.barPct}>{value}</Text>
    </View>
  );
}

function FlagRow({ styles, COLORS, flag, warning }) {
  const color = warning ? COLORS.warning : COLORS.error;
  const title = [flag.type ? capitalize(String(flag.type).replace(/_/g, ' ')) : null, flag.severity]
    .filter(Boolean)
    .join(' · ');
  return (
    <View style={styles.warningRow}>
      <MaterialIcons name={warning ? 'error-outline' : 'warning'} size={16} color={color} style={styles.warningIcon} />
      <View style={styles.flex1}>
        {!!title && <Text style={[styles.warningType, { color }]}>{title}</Text>}
        {!!flag.description && <Text style={styles.warningText}>{flag.description}</Text>}
        {!!flag.suggestion && <Text style={styles.warningSuggestion}>Tip: {flag.suggestion}</Text>}
      </View>
    </View>
  );
}

export default function ChatDetailScreen({ route, navigation }) {
  const { colors: COLORS } = useTheme();
  const styles = React.useMemo(() => makeStyles(COLORS), [COLORS]);
  const HEALTH = React.useMemo(() => getHealthConfig(COLORS), [COLORS]);
  const chatId = route?.params?.chatId;

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    if (!chatId) {
      setError('This chat analysis could not be found.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      setData(await analysisService.getChatAnalysisById(chatId));
    } catch (err) {
      if (isUnauthorizedError(err)) return;
      setError(err?.status === 404
        ? 'This chat analysis was deleted or no longer exists.'
        : err?.message || 'Failed to load the chat analysis.');
    } finally {
      setLoading(false);
    }
  }, [chatId]);

  useEffect(() => { load(); }, [load]);

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  if (error || !data) {
    return (
      <View style={styles.center}>
        <MaterialIcons name="error-outline" size={48} color={COLORS.error} />
        <Text style={styles.errorText}>{error || 'Failed to load the chat analysis.'}</Text>
        <View style={styles.errorActions}>
          <TouchableOpacity style={styles.retryBtn} onPress={load}>
            <Text style={styles.retryBtnText}>Try again</Text>
          </TouchableOpacity>
          {navigation?.canGoBack?.() && (
            <TouchableOpacity style={styles.retryBtnGhost} onPress={() => navigation.goBack()}>
              <Text style={styles.retryBtnGhostText}>Go back</Text>
            </TouchableOpacity>
          )}
        </View>
      </View>
    );
  }

  const a = data.analysis || data;
  const summary = a.summary || {};
  const redFlags = a.red_flags || {};
  const health = summary.overall_health || redFlags.overall_health;
  const healthConf = HEALTH[health] || null;
  const score = typeof summary.health_score === 'number' ? Math.round(summary.health_score) : null;
  const totalMsgs = data.total_messages || a.total_messages_analyzed || a.basic_stats?.total_messages || 0;
  const importDate = data.created_at ? new Date(data.created_at).toLocaleString() : null;
  const participants = isNonEmptyObject(a.participants) ? a.participants : null;
  const insights = Array.isArray(summary.insights) ? summary.insights.filter(Boolean) : [];
  const flags = (Array.isArray(redFlags.red_flags) ? redFlags.red_flags : []).map(toFlag);
  const warnings = (Array.isArray(redFlags.warnings) ? redFlags.warnings : []).map(toFlag);
  const crisisCount = Number(summary.crisis_messages) || 0;
  const hours = Array.isArray(a.messaging_patterns?.most_active_hours) ? a.messaging_patterns.most_active_hours : [];
  const days = isNonEmptyObject(a.messaging_patterns?.day_of_week_distribution)
    ? a.messaging_patterns.day_of_week_distribution
    : null;
  const responseTimes = isNonEmptyObject(a.engagement_metrics?.response_time_analysis)
    ? a.engagement_metrics.response_time_analysis
    : null;
  const initiations = isNonEmptyObject(a.engagement_metrics?.conversation_initiations)
    ? a.engagement_metrics.conversation_initiations
    : null;
  const initiationTotal = initiations ? Object.values(initiations).reduce((s, c) => s + (Number(c) || 0), 0) : 0;
  const lang = a.language_info;
  const period = a.conversation_period;
  const periodStart = period?.start || period?.start_date;
  const periodEnd = period?.end || period?.end_date;
  const shared = { styles, COLORS };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* ── Health summary ── */}
      {(healthConf || score !== null) && (
        <View style={[styles.healthBanner, healthConf && { borderColor: healthConf.color + '55', backgroundColor: healthConf.color + '14' }]}>
          {score !== null ? (
            <View style={[styles.scoreCircle, healthConf && { borderColor: healthConf.color }]}>
              {/* The ring is 64 dp: with large system text the numbers shrink instead of wrapping ("10" / "0") */}
              <Text
                style={[styles.scoreValue, healthConf && { color: healthConf.color }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                maxFontSizeMultiplier={1.4}
              >
                {score}
              </Text>
              <Text style={styles.scoreMax} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.4}>/100</Text>
            </View>
          ) : (
            <MaterialIcons name={healthConf.icon} size={32} color={healthConf.color} />
          )}
          <View style={styles.healthBannerBody}>
            <Text style={[styles.healthBannerTitle, healthConf && { color: healthConf.color }]}>
              {healthConf ? `${healthConf.label} conversation` : 'Conversation health'}
            </Text>
            <Text style={styles.healthBannerSub}>
              {flags.length || warnings.length
                ? [
                  flags.length ? `${flags.length} red flag${flags.length > 1 ? 's' : ''}` : null,
                  warnings.length ? `${warnings.length} warning${warnings.length > 1 ? 's' : ''}` : null,
                ].filter(Boolean).join(', ') + ' found'
                : 'No concerning patterns found'}
            </Text>
            {!!summary.your_name && (
              <Text style={styles.healthBannerSub}>Analysed from {summary.your_name}'s side</Text>
            )}
          </View>
        </View>
      )}

      {crisisCount > 0 && (
        <SupportResourcesCard
          compact
          resources={DEFAULT_SUPPORT_RESOURCES}
          message={`${crisisCount} message${crisisCount > 1 ? 's' : ''} in this chat mention${crisisCount > 1 ? '' : 's'} feeling hopeless or unsafe. If you or someone in this chat is struggling, these free services can help:`}
        />
      )}

      {/* ── Key insights ── */}
      {(insights.length > 0 || summary.saved_to_dashboard > 0 || summary.has_timestamps === false) && (
        <SectionCard {...shared} icon="lightbulb-outline" title="Key insights">
          {insights.map((text) => (
            <View key={text} style={styles.insightRow}>
              <View style={styles.insightDot} />
              <Text style={styles.insightText}>{text}</Text>
            </View>
          ))}
          {summary.saved_to_dashboard > 0 && (
            <Text style={styles.noteText}>
              {formatNumber(summary.saved_to_dashboard)} of your messages were added to your dashboard mood trends.
            </Text>
          )}
          {summary.has_timestamps === false && (
            <Text style={styles.noteText}>This export has no timestamps, so time-based insights are not available.</Text>
          )}
        </SectionCard>
      )}

      {/* ── Overview ── */}
      <SectionCard {...shared} icon="bar-chart" title="Overview">
        <View style={styles.overviewGrid}>
          <StatBox styles={styles} label="Messages" value={formatNumber(totalMsgs)} />
          <StatBox styles={styles} label="Participants" value={participants ? Object.keys(participants).length : 0} />
          <StatBox styles={styles} label="Format" value={chatFormatLabel(data.format_detected || a.format_detected)} small />
        </View>
        {a.basic_stats?.average_message_length != null && (
          <MetricRow styles={styles} label="Average message length" value={`${Math.round(a.basic_stats.average_message_length)} characters`} />
        )}
        {a.basic_stats?.longest_message?.length != null && (
          <MetricRow
            styles={styles}
            label="Longest message"
            value={`${formatNumber(a.basic_stats.longest_message.length)} characters${a.basic_stats.longest_message.sender ? ` (${a.basic_stats.longest_message.sender})` : ''}`}
          />
        )}
        {a.basic_stats?.media_messages > 0 && (
          <MetricRow styles={styles} label="Media messages" value={formatNumber(a.basic_stats.media_messages)} />
        )}
        {lang?.language_name && (
          <MetricRow
            styles={styles}
            label="Language"
            value={lang.native_name && lang.native_name !== lang.language_name
              ? `${lang.language_name} (${lang.native_name})`
              : lang.language_name || languageName(lang.detected_language)}
          />
        )}
        {importDate && <MetricRow styles={styles} label="Imported" value={importDate} />}
      </SectionCard>

      {/* ── Conversation period ── */}
      {(periodStart || periodEnd) && (
        <SectionCard {...shared} icon="date-range" title="Conversation period">
          <View style={styles.periodRow}>
            <View style={styles.periodDate}>
              <Text style={styles.periodLabel}>Start</Text>
              <Text style={styles.periodValue}>{periodStart ? new Date(periodStart).toLocaleDateString() : '—'}</Text>
            </View>
            <MaterialIcons name="arrow-forward" size={18} color={COLORS.textLight} />
            <View style={styles.periodDate}>
              <Text style={styles.periodLabel}>End</Text>
              <Text style={styles.periodValue}>{periodEnd ? new Date(periodEnd).toLocaleDateString() : '—'}</Text>
            </View>
          </View>
          {period?.duration_days != null && (
            <View style={styles.periodDurationBadge}>
              <Text style={styles.periodDurationText}>
                {formatNumber(period.duration_days)} day{period.duration_days === 1 ? '' : 's'}
              </Text>
            </View>
          )}
        </SectionCard>
      )}

      {/* ── Participants ── */}
      {participants && (
        <SectionCard {...shared} icon="people" title="Participants">
          {Object.entries(participants).map(([name, info]) => {
            const count = info?.message_count ?? (typeof info === 'number' ? info : 0);
            const share = totalMsgs > 0 ? count / totalMsgs : 0;
            const isYou = info?.role === 'you';
            return (
              <View key={name} style={styles.participantRow}>
                <View style={styles.participantInfo}>
                  <View style={styles.participantNameRow}>
                    <Text style={styles.participantName} numberOfLines={1}>{name}</Text>
                    {isYou && (
                      <View style={styles.youBadge}>
                        <Text style={styles.youBadgeText}>You</Text>
                      </View>
                    )}
                  </View>
                  <View style={styles.pctBarTrack}>
                    <View style={[styles.pctBarFill, { width: pct(share), backgroundColor: isYou ? COLORS.primary : COLORS.secondary }]} />
                  </View>
                </View>
                <View style={styles.participantCountCol}>
                  <Text style={styles.participantCount}>{formatNumber(count)}</Text>
                  <Text style={styles.participantPct}>{pct(share)}</Text>
                </View>
              </View>
            );
          })}
        </SectionCard>
      )}

      {/* ── Sentiment per person ── */}
      {isNonEmptyObject(a.sentiment_analysis) && (
        <SectionCard {...shared} icon="mood" title="Emotional tone">
          {Object.entries(a.sentiment_analysis).map(([name, s]) => {
            if (!s || typeof s !== 'object') return null;
            const emotions = Array.isArray(s.top_emotions) ? s.top_emotions.filter((e) => e && e.emotion) : [];
            return (
              <View key={name} style={styles.sentimentParticipant}>
                <View style={styles.sentimentHeader}>
                  <Text style={styles.sentimentName} numberOfLines={1}>{name}</Text>
                  {!!s.overall && <SentimentBadge sentiment={s.overall} size="sm" />}
                </View>
                <BarRow styles={styles} label="Positive" ratio={s.positive_ratio} value={pct(s.positive_ratio)} color={COLORS.success} />
                <BarRow styles={styles} label="Neutral" ratio={s.neutral_ratio} value={pct(s.neutral_ratio)} color={COLORS.textSecondary} />
                <BarRow styles={styles} label="Negative" ratio={s.negative_ratio} value={pct(s.negative_ratio)} color={COLORS.error} />
                {emotions.length > 0 && (
                  <View style={styles.chipRow}>
                    {emotions.slice(0, 5).map((e) => (
                      <View key={e.emotion} style={styles.chip}>
                        <Text style={styles.chipText}>
                          {capitalize(e.emotion)}{typeof e.share === 'number' ? ` ${pct(e.share)}` : ''}
                        </Text>
                      </View>
                    ))}
                  </View>
                )}
              </View>
            );
          })}
        </SectionCard>
      )}

      {/* ── Messaging patterns ── */}
      {(hours.length > 0 || days) && (
        <SectionCard {...shared} icon="schedule" title="Messaging patterns">
          {hours.length > 0 && (
            <>
              <Text style={styles.subSectionLabel}>Most active hours</Text>
              <View style={styles.peakHoursRow}>
                {hours.slice(0, 5).map((h) => (
                  <View key={String(h.hour)} style={styles.peakHourChip}>
                    <Text style={styles.peakHourText}>{h.hour}</Text>
                    <Text style={styles.peakHourCount}>{formatNumber(h.count)}</Text>
                  </View>
                ))}
              </View>
            </>
          )}
          {days && (
            <>
              <Text style={[styles.subSectionLabel, styles.subSectionSpaced]}>Day of week</Text>
              {Object.entries(days)
                .sort((x, y) => y[1] - x[1])
                .map(([day, count]) => (
                  <BarRow
                    key={day}
                    styles={styles}
                    label={day.slice(0, 3)}
                    labelWidth={40}
                    ratio={totalMsgs > 0 ? count / totalMsgs : 0}
                    value={formatNumber(count)}
                    color={COLORS.primary}
                  />
                ))}
            </>
          )}
        </SectionCard>
      )}

      {/* ── Engagement ── */}
      {(responseTimes || initiations) && (
        <SectionCard {...shared} icon="trending-up" title="Engagement">
          {responseTimes && (
            <>
              <Text style={styles.subSectionLabel}>Typical reply time</Text>
              {Object.entries(responseTimes).map(([name, times]) => (
                <View key={name} style={styles.engagementPersonRow}>
                  <Text style={styles.engagementName}>{name}</Text>
                  <MetricRow styles={styles} label="Median" value={formatDuration(times?.median_minutes ?? times?.average_minutes)} />
                  <MetricRow styles={styles} label="Average" value={formatDuration(times?.average_minutes)} />
                </View>
              ))}
            </>
          )}
          {initiations && (
            <>
              <Text style={[styles.subSectionLabel, styles.subSectionSpaced]}>Who starts conversations</Text>
              {Object.entries(initiations).map(([name, count]) => (
                <BarRow
                  key={name}
                  styles={styles}
                  label={name}
                  labelWidth={90}
                  ratio={initiationTotal > 0 ? count / initiationTotal : 0}
                  value={`${formatNumber(count)}×`}
                  color={COLORS.secondary}
                />
              ))}
            </>
          )}
        </SectionCard>
      )}

      {/* ── Red flags ── */}
      {flags.length > 0 || warnings.length > 0 ? (
        <SectionCard {...shared} icon="warning" title="Red flags & warnings" titleColor={COLORS.error} accent={COLORS.error}>
          {flags.map((f, i) => (
            <FlagRow key={`rf-${i}-${f.type || ''}`} {...shared} flag={f} />
          ))}
          {warnings.map((w, i) => (
            <FlagRow key={`w-${i}-${w.type || ''}`} {...shared} flag={w} warning />
          ))}
        </SectionCard>
      ) : healthConf ? (
        <SectionCard {...shared} icon="check-circle" title="Communication health" titleColor={COLORS.success}>
          <Text style={styles.noFlagsText}>No significant issues detected in these conversation patterns.</Text>
        </SectionCard>
      ) : null}

      {/* ── Emoji usage ── */}
      {isNonEmptyObject(a.emoji_stats) && (
        <SectionCard {...shared} icon="emoji-emotions" title="Emoji usage">
          {Object.entries(a.emoji_stats).map(([name, stats]) => (
            <View key={name} style={styles.sentimentParticipant}>
              <Text style={styles.subSectionLabel}>{name}</Text>
              <View style={styles.overviewGrid}>
                <StatBox styles={styles} label="Total" value={formatNumber(stats?.total_emojis ?? 0)} />
                <StatBox styles={styles} label="Per message" value={stats?.emojis_per_message ?? 0} />
                <StatBox styles={styles} label="Unique" value={stats?.unique_emojis ?? 0} />
              </View>
              {Array.isArray(stats?.most_used_emojis) && stats.most_used_emojis.length > 0 && (
                <View style={[styles.chipRow, styles.emojiRow]}>
                  {stats.most_used_emojis.slice(0, 10).map((e) => (
                    <View key={e.emoji} style={styles.emojiChip}>
                      <Text style={styles.emojiChar}>{e.emoji}</Text>
                      <Text style={styles.emojiCount}>{formatNumber(e.count)}</Text>
                    </View>
                  ))}
                </View>
              )}
            </View>
          ))}
        </SectionCard>
      )}
    </ScrollView>
  );
}

const makeStyles = (COLORS) => StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  content: { padding: SPACING.lg, paddingBottom: SPACING.xxxl },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', gap: SPACING.md, padding: SPACING.xl },
  flex1: { flex: 1 },
  errorText: { ...FONTS.medium, color: COLORS.text, marginTop: SPACING.sm, textAlign: 'center' },
  errorActions: { flexDirection: 'row', gap: SPACING.md, marginTop: SPACING.md },
  retryBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.md,
  },
  retryBtnText: { ...FONTS.semiBold, color: COLORS.textOnPrimary },
  retryBtnGhost: {
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  retryBtnGhostText: { ...FONTS.semiBold, color: COLORS.textSecondary },

  healthBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
    padding: SPACING.lg,
    marginBottom: SPACING.md,
  },
  healthBannerBody: { flex: 1, marginLeft: SPACING.md },
  healthBannerTitle: { ...FONTS.bold, fontSize: FONTS.sizes.lg, color: COLORS.text },
  healthBannerSub: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, marginTop: 2 },
  scoreCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    borderWidth: 4,
    borderColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.surface,
  },
  scoreValue: { ...FONTS.bold, fontSize: FONTS.sizes.xxl, color: COLORS.primary, lineHeight: 26 },
  scoreMax: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textLight },

  card: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.xl,
    marginBottom: SPACING.md,
    ...SHADOWS.small,
  },
  cardAccent: { borderLeftWidth: 3 },
  cardTitleRow: { flexDirection: 'row', alignItems: 'center', marginBottom: SPACING.md },
  cardTitleText: { ...FONTS.bold, fontSize: FONTS.sizes.lg, color: COLORS.text, marginLeft: SPACING.sm },

  insightRow: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: SPACING.sm },
  insightDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.primary,
    marginTop: 7,
    marginRight: SPACING.sm,
  },
  insightText: { ...FONTS.regular, fontSize: FONTS.sizes.md, color: COLORS.text, lineHeight: 20, flex: 1 },
  noteText: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, lineHeight: 18, marginTop: SPACING.xs },

  overviewGrid: { flexDirection: 'row', gap: SPACING.md, marginBottom: SPACING.sm },
  statBox: {
    flex: 1,
    backgroundColor: COLORS.primary + '10',
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    alignItems: 'center',
  },
  statValue: { ...FONTS.bold, fontSize: FONTS.sizes.xxl, color: COLORS.primary },
  statValueSm: { fontSize: FONTS.sizes.md, lineHeight: 30 },
  statLabel: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textSecondary, marginTop: 2 },

  periodRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  periodDate: { alignItems: 'center', flex: 1 },
  periodLabel: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textLight, marginBottom: 2 },
  periodValue: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.text },
  periodDurationBadge: {
    marginTop: SPACING.md,
    alignSelf: 'center',
    backgroundColor: COLORS.primary + '15',
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.full,
  },
  periodDurationText: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, color: COLORS.primary },

  participantRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  participantInfo: { flex: 1, marginRight: SPACING.md },
  participantNameRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, marginBottom: SPACING.xs },
  participantName: { ...FONTS.medium, fontSize: FONTS.sizes.md, color: COLORS.text, flexShrink: 1 },
  youBadge: {
    backgroundColor: COLORS.primary + '20',
    paddingHorizontal: SPACING.sm,
    paddingVertical: 2,
    borderRadius: RADIUS.full,
  },
  youBadgeText: { ...FONTS.semiBold, fontSize: FONTS.sizes.xs, color: COLORS.primary },
  pctBarTrack: { height: 6, backgroundColor: COLORS.border, borderRadius: 3, overflow: 'hidden' },
  pctBarFill: { height: 6, borderRadius: 3 },
  participantCountCol: { alignItems: 'flex-end', minWidth: 50 },
  participantCount: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.text },
  participantPct: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textSecondary },

  sentimentParticipant: {
    marginBottom: SPACING.md,
    paddingBottom: SPACING.md,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  sentimentHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
    marginBottom: SPACING.sm,
  },
  sentimentName: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.text, flex: 1 },
  barRow: { flexDirection: 'row', alignItems: 'center', marginBottom: SPACING.sm },
  barLabel: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, width: 70 },
  barTrack: {
    flex: 1,
    height: 8,
    backgroundColor: COLORS.border,
    borderRadius: 4,
    overflow: 'hidden',
    marginHorizontal: SPACING.sm,
  },
  barFill: { height: 8, borderRadius: 4 },
  barPct: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.text, minWidth: 40, textAlign: 'right' },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm, marginTop: SPACING.xs },
  chip: {
    backgroundColor: COLORS.primaryLight + '20',
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.full,
  },
  chipText: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.primary },

  // Label and value share a line; when they don't fit (large system text) the value moves to its own
  // line on the right instead of being squeezed into a column one letter wide
  metricRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    columnGap: SPACING.md,
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  metricLabel: { ...FONTS.regular, fontSize: FONTS.sizes.md, color: COLORS.textSecondary, flexShrink: 1 },
  metricValue: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.text, flexShrink: 1, marginLeft: 'auto', textAlign: 'right' },

  peakHoursRow: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm },
  peakHourChip: {
    backgroundColor: COLORS.primary + '15',
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.full,
    alignItems: 'center',
  },
  peakHourText: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, color: COLORS.primary },
  peakHourCount: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textSecondary, marginTop: 1 },

  subSectionLabel: {
    ...FONTS.semiBold,
    fontSize: FONTS.sizes.sm,
    color: COLORS.textSecondary,
    marginBottom: SPACING.sm,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  subSectionSpaced: { marginTop: SPACING.md },
  engagementPersonRow: {
    marginBottom: SPACING.sm,
    paddingBottom: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  engagementName: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.text, marginBottom: SPACING.xs },

  warningRow: { flexDirection: 'row', gap: SPACING.sm, marginBottom: SPACING.md, alignItems: 'flex-start' },
  warningIcon: { marginTop: 2 },
  warningType: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, marginBottom: 2 },
  warningText: { ...FONTS.regular, fontSize: FONTS.sizes.md, color: COLORS.text, lineHeight: 20 },
  warningSuggestion: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, marginTop: 2, lineHeight: 18 },
  noFlagsText: { ...FONTS.regular, fontSize: FONTS.sizes.md, color: COLORS.success, textAlign: 'center', paddingVertical: SPACING.sm },

  emojiRow: { marginTop: SPACING.sm },
  emojiChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.background,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.full,
  },
  emojiChar: { fontSize: 18, marginRight: SPACING.xs },
  emojiCount: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary },
});
