import React, { useEffect, useState, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  RefreshControl,
  Linking,
  Alert,
  ActivityIndicator,
} from 'react-native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { dashboardService, isUnauthorizedError } from '../../services';
import { EmptyState, ErrorBanner } from '../../components/CommonComponents';
import { capitalize } from '../../utils/format';
import { FONTS, SPACING, RADIUS, SHADOWS } from '../../theme';
import { useTheme } from '../../context/ThemeContext';

const CATEGORY_ICONS = {
  mindfulness: 'self-improvement',
  exercise: 'directions-run',
  sleep: 'bedtime',
  social: 'people',
  professional: 'local-hospital',
  nutrition: 'restaurant',
  creativity: 'palette',
  relaxation: 'spa',
  crisis: 'support',
};

const getCategoryIcon = (category) => CATEGORY_ICONS[category?.toLowerCase()] || 'lightbulb';
const keyExtractor = (item, index) => `${item.title}-${item.blog_id || item.external_url || index}`;

export default function SuggestionsScreen({ navigation }) {
  const { colors: COLORS } = useTheme();
  const styles = React.useMemo(() => makeStyles(COLORS), [COLORS]);
  const [suggestions, setSuggestions] = useState([]);
  const [basedOnAnalysis, setBasedOnAnalysis] = useState(true);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(null);

  const loadSuggestions = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await dashboardService.getSuggestions();
      setSuggestions(Array.isArray(data?.suggestions) ? data.suggestions : []);
      setBasedOnAnalysis(data?.basedOnAnalysis !== false);
    } catch (err) {
      if (!isUnauthorizedError(err)) setError(err?.message || 'Failed to load suggestions.');
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    loadSuggestions();
  }, [loadSuggestions]);

  const handleLearnMore = async (suggestion) => {
    if (suggestion.blog_id) {
      // Articles live in the Blogs tab; keep its list underneath so "back" works there.
      navigation.navigate('Blogs', {
        screen: 'BlogDetail',
        initial: false,
        params: { blogId: suggestion.blog_id },
      });
    } else if (suggestion.external_url) {
      try {
        await Linking.openURL(suggestion.external_url);
      } catch {
        Alert.alert('Unable to open link', suggestion.external_url);
      }
    }
  };

  const getPriorityColor = (priority) => {
    const colors = {
      low: COLORS.priorityLow,
      medium: COLORS.priorityMedium,
      high: COLORS.priorityHigh,
      critical: COLORS.priorityCritical,
    };
    return colors[priority?.toLowerCase()] || COLORS.textSecondary;
  };

  const renderItem = ({ item }) => {
    const hasLink = !!(item.blog_id || item.external_url);
    const prioColor = getPriorityColor(item.priority);

    return (
      <View style={[styles.card, { borderLeftColor: prioColor }]}>
        <View style={styles.cardHeader}>
          <MaterialIcons name={getCategoryIcon(item.category)} size={28} color={COLORS.primary} style={styles.categoryIcon} />
          <View style={styles.cardTitleContainer}>
            <Text style={styles.cardTitle}>{item.title}</Text>
            {!!item.priority && (
              <View style={[styles.priorityBadge, { backgroundColor: prioColor + '20' }]}>
                {item.priority === 'critical' && <MaterialIcons name="warning" size={12} color={prioColor} />}
                <Text style={[styles.priorityText, { color: prioColor }]}>{capitalize(item.priority)} priority</Text>
              </View>
            )}
          </View>
        </View>
        {!!item.description && <Text style={styles.cardDesc}>{item.description}</Text>}
        {hasLink && (
          <TouchableOpacity style={styles.learnMoreBtn} onPress={() => handleLearnMore(item)}>
            <Text style={styles.learnMoreText}>{item.blog_id ? 'Read article' : 'Learn more'}</Text>
            <MaterialIcons name={item.blog_id ? 'arrow-forward' : 'open-in-new'} size={16} color={COLORS.primary} />
          </TouchableOpacity>
        )}
      </View>
    );
  };

  if (!loaded && loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  if (loaded && !loading && suggestions.length === 0) {
    return error ? (
      <EmptyState
        iconName="cloud-off"
        title="Couldn't load suggestions"
        message={error}
        actionLabel="Try again"
        onAction={loadSuggestions}
      />
    ) : (
      <EmptyState
        iconName="lightbulb"
        title="Start your journey"
        message="Analyse a few messages or import a chat to get suggestions based on your emotional patterns."
        actionLabel="Analyse a message"
        onAction={() => navigation.navigate('Analyze', { screen: 'AnalyzeMain' })}
      />
    );
  }

  return (
    <FlatList
      style={styles.container}
      data={suggestions}
      keyExtractor={keyExtractor}
      renderItem={renderItem}
      contentContainerStyle={styles.list}
      refreshControl={
        <RefreshControl refreshing={loading} onRefresh={loadSuggestions} colors={[COLORS.primary]} />
      }
      ListHeaderComponent={
        <>
          <ErrorBanner message={error} onDismiss={() => setError(null)} />
          {!basedOnAnalysis && (
            <Text style={styles.headerNote}>
              General wellbeing ideas — analyse some messages to get suggestions tailored to you.
            </Text>
          )}
        </>
      }
      ItemSeparatorComponent={Separator}
    />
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
  headerNote: {
    ...FONTS.regular,
    fontSize: FONTS.sizes.sm,
    color: COLORS.textSecondary,
    marginBottom: SPACING.md,
    lineHeight: 18,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.xl,
    borderLeftWidth: 4,
    ...SHADOWS.medium,
  },
  cardHeader: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: SPACING.sm },
  categoryIcon: { marginRight: SPACING.md },
  cardTitleContainer: { flex: 1 },
  cardTitle: { ...FONTS.semiBold, fontSize: FONTS.sizes.lg, color: COLORS.text, marginBottom: SPACING.xs },
  priorityBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    alignSelf: 'flex-start',
    paddingHorizontal: SPACING.sm,
    paddingVertical: 2,
    borderRadius: RADIUS.sm,
  },
  priorityText: { ...FONTS.semiBold, fontSize: FONTS.sizes.xs },
  cardDesc: { ...FONTS.regular, fontSize: FONTS.sizes.md, color: COLORS.textSecondary, lineHeight: 22, marginBottom: SPACING.md },
  learnMoreBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.xs,
    alignSelf: 'flex-start',
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    backgroundColor: COLORS.primary + '15',
    borderRadius: RADIUS.md,
  },
  learnMoreText: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.primary },
});
