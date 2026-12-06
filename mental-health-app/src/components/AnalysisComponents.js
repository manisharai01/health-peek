import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Linking, Alert } from 'react-native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { FONTS, SPACING, RADIUS, SHADOWS } from '../theme';
import { useTheme } from '../context/ThemeContext';

function useStyles() {
  const { colors } = useTheme();
  return { COLORS: colors, styles: React.useMemo(() => makeStyles(colors), [colors]) };
}

const SENTIMENT_ICONS = {
  positive: 'sentiment-satisfied-alt',
  negative: 'sentiment-dissatisfied',
  neutral: 'sentiment-neutral',
  mixed: 'psychology',
};

const LANGUAGE_NAMES = {
  en: 'English', hinglish: 'Hinglish', hi: 'Hindi', bn: 'Bengali', ta: 'Tamil', te: 'Telugu',
  mr: 'Marathi', gu: 'Gujarati', es: 'Spanish', fr: 'French', de: 'German', pt: 'Portuguese',
  ar: 'Arabic', ru: 'Russian', ja: 'Japanese', zh: 'Chinese', ko: 'Korean', it: 'Italian',
  nl: 'Dutch', tr: 'Turkish', pl: 'Polish',
};

export const languageName = (code) => LANGUAGE_NAMES[code] || code;

/** Styling for a chat's overall_health (healthy | moderate | concerning | unhealthy). */
export const getHealthConfig = (COLORS) => ({
  healthy: { color: COLORS.success, icon: 'check-circle', label: 'Healthy' },
  moderate: { color: COLORS.warning, icon: 'error-outline', label: 'Moderate' },
  concerning: { color: '#F97316', icon: 'warning', label: 'Concerning' },
  unhealthy: { color: COLORS.error, icon: 'report', label: 'Unhealthy' },
});

/**
 * Free helplines shown when a response carries no resources of its own (e.g. a chat import with
 * crisis messages). Same services the backend returns.
 */
export const DEFAULT_SUPPORT_RESOURCES = [
  { name: 'Tele-MANAS', contact: '14416', description: 'Free 24x7 mental health support, also 1-800-891-4416', region: 'India', url: 'https://telemanas.mohfw.gov.in' },
  { name: 'iCall', contact: '9152987821', description: 'Counselling by trained professionals', region: 'India', url: 'https://icallhelpline.org' },
  { name: '988 Suicide & Crisis Lifeline', contact: 'Call or text 988', description: '24/7, free and confidential', region: 'US', url: 'https://988lifeline.org' },
  { name: 'Samaritans', contact: '116 123', description: '24/7, free to call', region: 'UK & Ireland', url: 'https://www.samaritans.org' },
  { name: 'Find a Helpline', contact: 'findahelpline.com', description: 'Free helplines in your country', region: 'Worldwide', url: 'https://findahelpline.com' },
];

export function SentimentBadge({ sentiment, size = 'md' }) {
  const { COLORS, styles } = useStyles();
  const colorMap = {
    positive: COLORS.positive,
    negative: COLORS.negative,
    neutral: COLORS.neutral,
    mixed: COLORS.mixed,
  };
  const color = colorMap[sentiment?.toLowerCase()] || COLORS.textSecondary;
  const iconName = SENTIMENT_ICONS[sentiment?.toLowerCase()] || 'help-outline';
  const iconSize = size === 'sm' ? 14 : 18;

  return (
    <View style={[styles.badge, { backgroundColor: color + '20', borderColor: color }, size === 'sm' && styles.badgeSm]}>
      <MaterialIcons name={iconName} size={iconSize} color={color} style={styles.badgeIcon} />
      <Text style={[styles.badgeText, { color }, size === 'sm' && styles.badgeTextSm]}>
        {sentiment || 'Unknown'}
      </Text>
    </View>
  );
}

export function ConfidenceBar({ confidence }) {
  const { COLORS, styles } = useStyles();
  const pct = Math.max(0, Math.min(100, Math.round((confidence || 0) * 100)));
  const color = pct >= 70 ? COLORS.positive : pct >= 40 ? COLORS.warning : COLORS.error;

  return (
    <View style={styles.confContainer}>
      <View style={styles.confHeader}>
        <Text style={styles.confLabel}>Confidence</Text>
        <Text style={[styles.confPct, { color }]}>{pct}%</Text>
      </View>
      <View style={styles.confTrack}>
        <View style={[styles.confFill, { width: `${pct}%`, backgroundColor: color }]} />
      </View>
    </View>
  );
}

export function EmotionChips({ emotions, title = 'Emotions' }) {
  const { styles } = useStyles();
  if (!emotions || typeof emotions !== 'object') return null;

  const entries = Object.entries(emotions)
    .filter(([, score]) => typeof score === 'number' && score >= 0.05)
    .sort(([, a], [, b]) => b - a);
  // Only "neutral" → nothing emotionally salient to show.
  const meaningful = entries.filter(([emotion]) => emotion !== 'neutral');
  const shown = (meaningful.length ? meaningful : entries).slice(0, 5);
  if (shown.length === 0) return null;

  return (
    <View style={styles.chipContainer}>
      <Text style={styles.chipTitle}>{title}</Text>
      <View style={styles.chipRow}>
        {shown.map(([emotion, score]) => (
          <View key={emotion} style={styles.chip}>
            <Text style={styles.chipText}>
              {emotion} {Math.round(score * 100)}%
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

const RISK_LABELS = { none: 'None', low: 'Low', moderate: 'Moderate', high: 'High' };

/** Risk badge driven by the backend's risk.level (none | low | moderate | high). */
export function RiskIndicator({ risk }) {
  const { COLORS, styles } = useStyles();
  const level = risk?.level;
  if (!level || !RISK_LABELS[level]) return null;
  const color = level === 'high'
    ? COLORS.riskHigh
    : level === 'moderate'
      ? COLORS.riskMedium
      : COLORS.riskLow;

  return (
    <View style={[styles.riskBadge, { backgroundColor: color + '15', borderColor: color }]}>
      <MaterialIcons name="shield" size={13} color={color} style={styles.badgeIcon} />
      <Text style={[styles.riskText, { color }]}>Risk: {RISK_LABELS[level]}</Text>
    </View>
  );
}

const phoneFrom = (contact) => {
  const match = String(contact || '').match(/\+?\d[\d\s-]{1,}\d/);
  return match ? match[0].replace(/[\s-]/g, '') : null;
};

const openLink = async (url) => {
  try {
    await Linking.openURL(url);
  } catch {
    Alert.alert('Unable to open', url.startsWith('tel:') ? `Please dial ${url.slice(4)} manually.` : url);
  }
};

/**
 * Calm support card listing helplines. Shown when the backend flags moderate/high risk
 * (single analysis, voice analysis) or crisis language (companion).
 */
export function SupportResourcesCard({ resources, message, compact = false }) {
  const { COLORS, styles } = useStyles();
  const list = Array.isArray(resources) ? resources.filter(r => r && (r.name || r.contact)) : [];
  if (list.length === 0) return null;

  return (
    <View style={[styles.supportCard, compact && styles.supportCardCompact]}>
      <View style={styles.supportHeader}>
        <MaterialIcons name="favorite" size={18} color={COLORS.primary} />
        <Text style={styles.supportTitle}>You don't have to go through this alone</Text>
      </View>
      <Text style={styles.supportMessage}>
        {message || 'Talking to someone can help. These free, confidential services are available:'}
      </Text>
      {list.map((r, i) => {
        const phone = phoneFrom(r.contact);
        return (
          <View key={`${r.name}-${i}`} style={styles.resourceRow}>
            <View style={styles.resourceInfo}>
              <Text style={styles.resourceName}>
                {r.name}{r.region ? <Text style={styles.resourceRegion}>{`  ·  ${r.region}`}</Text> : null}
              </Text>
              {!!r.contact && <Text style={styles.resourceContact}>{r.contact}</Text>}
              {!!r.description && <Text style={styles.resourceDesc}>{r.description}</Text>}
            </View>
            <View style={styles.resourceActions}>
              {phone && (
                <TouchableOpacity
                  style={styles.resourceBtn}
                  onPress={() => openLink(`tel:${phone}`)}
                  accessibilityLabel={`Call ${r.name}`}
                >
                  <MaterialIcons name="call" size={16} color={COLORS.textOnPrimary} />
                </TouchableOpacity>
              )}
              {!!r.url && (
                <TouchableOpacity
                  style={[styles.resourceBtn, styles.resourceBtnAlt]}
                  onPress={() => openLink(r.url)}
                  accessibilityLabel={`Open ${r.name} website`}
                >
                  <MaterialIcons name="open-in-new" size={16} color={COLORS.primary} />
                </TouchableOpacity>
              )}
            </View>
          </View>
        );
      })}
      {!list.some(r => /emergency/i.test(r.name || '')) && (
        <Text style={styles.supportFooter}>
          If you are in immediate danger, call your local emergency number (112 in India and Europe, 911 in the US).
        </Text>
      )}
    </View>
  );
}

export function AnalysisResultCard({ result }) {
  const { styles } = useStyles();
  if (!result) return null;

  const risk = result.risk;
  const showSupport = risk && (risk.level === 'moderate' || risk.level === 'high');
  const emoji = result.emoji_analysis;

  return (
    <>
      <View style={styles.resultCard}>
        <Text style={styles.resultTitle}>Analysis Result</Text>
        <View style={styles.resultRow}>
          <SentimentBadge sentiment={result.sentiment} />
          <RiskIndicator risk={risk} />
        </View>
        <ConfidenceBar confidence={result.confidence} />
        <EmotionChips emotions={result.emotions} />
        {emoji && emoji.sentiment && emoji.sentiment !== 'neutral' && (
          <View style={styles.emojiSection}>
            <Text style={styles.chipTitle}>Emoji tone</Text>
            <Text style={styles.emojiText}>
              {emoji.sentiment.charAt(0).toUpperCase() + emoji.sentiment.slice(1)}
              {typeof emoji.confidence === 'number' ? ` (${Math.round(emoji.confidence * 100)}%)` : ''}
            </Text>
          </View>
        )}
        {!!result.language && result.language !== 'en' && (
          <Text style={styles.languageText}>Language: {languageName(result.language)}</Text>
        )}
      </View>
      {showSupport && (
        <SupportResourcesCard resources={result.support_resources} message={risk.message} />
      )}
    </>
  );
}

const makeStyles = (COLORS) => StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.full,
    borderWidth: 1,
  },
  badgeSm: {
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
  },
  badgeIcon: { marginRight: 4 },
  badgeText: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, textTransform: 'capitalize' },
  badgeTextSm: { fontSize: FONTS.sizes.sm },
  confContainer: { marginVertical: SPACING.md },
  confHeader: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: SPACING.xs },
  confLabel: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary },
  confPct: { ...FONTS.bold, fontSize: FONTS.sizes.sm },
  confTrack: { height: 8, backgroundColor: COLORS.border, borderRadius: RADIUS.full },
  confFill: { height: 8, borderRadius: RADIUS.full },
  chipContainer: { marginTop: SPACING.md },
  chipTitle: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, marginBottom: SPACING.sm },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm },
  chip: {
    backgroundColor: COLORS.primaryLight + '20',
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.full,
  },
  chipText: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.primary, textTransform: 'capitalize' },
  riskBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.full,
    borderWidth: 1,
  },
  riskText: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm },
  resultCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.xl,
    padding: SPACING.xl,
    marginTop: SPACING.lg,
    ...SHADOWS.medium,
    borderTopWidth: 3,
    borderTopColor: COLORS.primary,
  },
  resultTitle: { ...FONTS.bold, fontSize: FONTS.sizes.xl, color: COLORS.text, marginBottom: SPACING.md },
  resultRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: SPACING.sm },
  emojiSection: { marginTop: SPACING.md },
  emojiText: { ...FONTS.regular, fontSize: FONTS.sizes.md, color: COLORS.textSecondary },
  languageText: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textLight, marginTop: SPACING.md },

  supportCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.xl,
    padding: SPACING.xl,
    marginTop: SPACING.lg,
    borderWidth: 1,
    borderColor: COLORS.primary + '40',
    ...SHADOWS.small,
  },
  supportCardCompact: { padding: SPACING.lg, marginTop: SPACING.sm, borderRadius: RADIUS.lg },
  supportHeader: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, marginBottom: SPACING.sm },
  supportTitle: { ...FONTS.bold, fontSize: FONTS.sizes.md, color: COLORS.text, flex: 1 },
  supportMessage: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, lineHeight: 20, marginBottom: SPACING.sm },
  resourceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: SPACING.sm,
    borderTopWidth: 1,
    borderTopColor: COLORS.divider,
  },
  resourceInfo: { flex: 1, marginRight: SPACING.sm },
  resourceName: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.text },
  resourceRegion: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textLight },
  resourceContact: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, color: COLORS.primary, marginTop: 2 },
  resourceDesc: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textSecondary, marginTop: 2, lineHeight: 16 },
  resourceActions: { flexDirection: 'row', gap: SPACING.sm },
  resourceBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  resourceBtnAlt: { backgroundColor: COLORS.primary + '18' },
  supportFooter: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textLight, marginTop: SPACING.sm, lineHeight: 16 },
});
