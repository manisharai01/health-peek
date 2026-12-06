import React, { useEffect, useState, useCallback } from 'react';
import {
  View,
  Text,
  FlatList,
  TouchableOpacity,
  StyleSheet,
  Image,
  RefreshControl,
  Share,
  Alert,
  ActivityIndicator,
} from 'react-native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { blogService, isUnauthorizedError } from '../../services';
import { EmptyState, ErrorBanner } from '../../components/CommonComponents';
import { isRenderableImage } from '../../utils/format';
import { FONTS, SPACING, RADIUS, SHADOWS } from '../../theme';
import { useTheme } from '../../context/ThemeContext';

const blogKey = (item, index) => String(item.id || item._id || item.url || item.link || `${item.title}-${index}`);

export default function BlogListScreen({ navigation }) {
  const { colors: COLORS } = useTheme();
  const styles = React.useMemo(() => makeStyles(COLORS), [COLORS]);
  const [blogs, setBlogs] = useState([]);
  const [rssArticles, setRssArticles] = useState([]);
  const [brokenImages, setBrokenImages] = useState(() => new Set());
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(null);
  const [activeTab, setActiveTab] = useState('blogs');
  const [likedIds, setLikedIds] = useState(() => new Set());
  const [likingId, setLikingId] = useState(null);

  const loadBlogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [adminBlogs, builtIn, rss] = await Promise.allSettled([
        blogService.getAdminBlogs(),
        blogService.getAllBlogs(),
        blogService.getRssArticles(),
      ]);

      const admin = adminBlogs.status === 'fulfilled'
        ? (adminBlogs.value?.blogs || adminBlogs.value?.posts || []).map((b) => ({ ...b, _isAdminPost: true }))
        : [];
      const built = builtIn.status === 'fulfilled'
        ? (builtIn.value?.blogs || builtIn.value?.posts || [])
        : [];
      const rssData = rss.status === 'fulfilled'
        ? (rss.value?.articles || rss.value?.posts || [])
        : [];

      setBlogs([...admin, ...built]);
      setRssArticles(rssData);
      setLikedIds(new Set(admin.filter((b) => b.liked).map((b) => b.id || b._id)));

      const failures = [adminBlogs, builtIn, rss].filter((r) => r.status === 'rejected');
      if (failures.length === 3 && !failures.some((f) => isUnauthorizedError(f.reason))) {
        setError(failures[0].reason?.message || 'Failed to load articles.');
      }
    } finally {
      setLoading(false);
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    loadBlogs();
  }, [loadBlogs]);

  // Back from writing, reading or deleting an article: pick up new posts and likes
  // (admin posts only; the built-in and web lists rarely change and refresh on pull).
  const refreshAdminPosts = useCallback(async () => {
    try {
      const res = await blogService.getAdminBlogs();
      const admin = (res?.blogs || res?.posts || []).map((b) => ({ ...b, _isAdminPost: true }));
      setBlogs((prev) => [...admin, ...prev.filter((b) => !b._isAdminPost)]);
      setLikedIds(new Set(admin.filter((b) => b.liked).map((b) => b.id || b._id)));
    } catch {
      // keep the current list; pull-to-refresh reports errors
    }
  }, []);

  useEffect(() => {
    const unsubscribe = navigation.addListener('focus', () => {
      if (loaded) refreshAdminPosts();
    });
    return unsubscribe;
  }, [navigation, loaded, refreshAdminPosts]);

  const handleBlogPress = (blog) => {
    if (blog.link || blog.url) {
      // Web articles have no detail endpoint: hand over what the feed gave us
      navigation.navigate('BlogDetail', {
        blogUrl: blog.link || blog.url,
        title: blog.title,
        article: {
          summary: blog.summary || blog.description || '',
          image: blog.image || null,
          source: blog.source || '',
          category: blog.category || '',
          published: blog.published || blog.created_at || null,
        },
      });
    } else {
      navigation.navigate('BlogDetail', {
        blogId: blog.id || blog._id,
        isAdminPost: !!blog._isAdminPost,
      });
    }
  };

  const handleLike = async (blogId) => {
    if (!blogId || likedIds.has(blogId) || likingId) return;
    setLikingId(blogId);
    try {
      const res = await blogService.likeBlog(blogId);
      setLikedIds((prev) => new Set([...prev, blogId]));
      if (typeof res?.likes === 'number') {
        setBlogs((prev) => prev.map((b) => ((b.id || b._id) === blogId ? { ...b, likes: res.likes } : b)));
      }
    } catch (err) {
      if (!isUnauthorizedError(err)) Alert.alert("Couldn't like this article", err?.message || 'Please try again.');
    } finally {
      setLikingId(null);
    }
  };

  const handleShare = async (item) => {
    try {
      const link = item.link || item.url;
      await Share.share({
        title: item.title,
        message: `${item.title}\n\n${item.description || item.summary || ''}${link ? `\n\n${link}` : ''}\n\nShared from Health Peek`,
      });
    } catch {
      // user cancelled
    }
  };

  const renderBlogItem = ({ item }) => {
    const isRss = !!(item.link || item.url);
    const itemId = item.id || item._id;
    const isLiked = likedIds.has(itemId);
    const cover = [item.cover_image, item.image].find(isRenderableImage);
    const byline = item.author_name || item.author || item.source;

    return (
      <TouchableOpacity style={styles.blogCard} onPress={() => handleBlogPress(item)} activeOpacity={0.7}>
        {cover && !brokenImages.has(cover) && (
          <Image
            source={{ uri: cover }}
            style={styles.coverImage}
            resizeMode="cover"
            onError={() => setBrokenImages((prev) => new Set(prev).add(cover))}
          />
        )}

        <View style={styles.blogContent}>
          <View style={styles.blogHeader}>
            {!!item.category && (
              <View style={styles.categoryBadge}>
                <Text style={styles.categoryText}>{item.category}</Text>
              </View>
            )}
            {isRss && (
              <View style={[styles.categoryBadge, styles.rssBadge]}>
                <Text style={[styles.categoryText, styles.rssText]}>RSS</Text>
              </View>
            )}
            {!!item.read_time && <Text style={styles.readTime}>{item.read_time}</Text>}
          </View>

          <Text style={styles.blogTitle} numberOfLines={2}>{item.title}</Text>
          <Text style={styles.blogDesc} numberOfLines={3}>
            {item.description || item.summary || ''}
          </Text>

          <View style={styles.blogFooter}>
            <Text style={styles.authorText} numberOfLines={1}>{byline ? `By ${byline}` : ''}</Text>
            <View style={styles.actionRow}>
              {item._isAdminPost && itemId && (
                <TouchableOpacity
                  style={[styles.likeBtn, isLiked && styles.likeBtnActive]}
                  onPress={() => handleLike(itemId)}
                  disabled={isLiked || likingId === itemId}
                  accessibilityLabel={isLiked ? 'You liked this article' : 'Like this article'}
                >
                  <MaterialIcons
                    name={isLiked ? 'favorite' : 'favorite-border'}
                    size={14}
                    color={isLiked ? '#FFFFFF' : COLORS.error}
                  />
                  <Text style={[styles.likeBtnText, isLiked && styles.likeBtnTextActive]}>{item.likes || 0}</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity style={styles.shareBtn} onPress={() => handleShare(item)} accessibilityLabel="Share">
                <MaterialIcons name="share" size={14} color={COLORS.primary} />
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </TouchableOpacity>
    );
  };

  const currentData = activeTab === 'blogs' ? blogs : rssArticles;

  return (
    <View style={styles.container}>
      <View style={styles.tabContainer}>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'blogs' && styles.activeTab]}
          onPress={() => setActiveTab('blogs')}
        >
          <Text style={[styles.tabText, activeTab === 'blogs' && styles.activeTabText]}>Articles</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'rss' && styles.activeTab]}
          onPress={() => setActiveTab('rss')}
        >
          <Text style={[styles.tabText, activeTab === 'rss' && styles.activeTabText]}>From the web</Text>
        </TouchableOpacity>
      </View>

      {!loaded && loading ? (
        <ActivityIndicator size="large" color={COLORS.primary} style={styles.loader} />
      ) : loaded && !loading && currentData.length === 0 ? (
        error ? (
          <EmptyState
            iconName="cloud-off"
            title="Couldn't load articles"
            message={error}
            actionLabel="Try again"
            onAction={loadBlogs}
          />
        ) : (
          <EmptyState
            iconName="menu-book"
            title={activeTab === 'blogs' ? 'No articles yet' : 'Nothing from the web right now'}
            message={activeTab === 'blogs' ? 'Check back soon for mental wellness articles.' : 'The news feeds are unavailable at the moment. Pull to refresh later.'}
            actionLabel="Refresh"
            onAction={loadBlogs}
          />
        )
      ) : (
        <FlatList
          data={currentData}
          keyExtractor={blogKey}
          renderItem={renderBlogItem}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl refreshing={loading} onRefresh={loadBlogs} colors={[COLORS.primary]} />
          }
          ListHeaderComponent={error ? <ErrorBanner message={error} onDismiss={() => setError(null)} /> : null}
          ItemSeparatorComponent={Separator}
        />
      )}
    </View>
  );
}

function Separator() {
  return <View style={separatorStyle.separator} />;
}

const separatorStyle = StyleSheet.create({ separator: { height: SPACING.md } });

const makeStyles = (COLORS) => StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  loader: { marginTop: SPACING.xxxl },
  tabContainer: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    padding: SPACING.sm,
    paddingHorizontal: SPACING.md,
    gap: SPACING.sm,
  },
  tab: {
    flex: 1,
    paddingVertical: SPACING.md,
    alignItems: 'center',
    borderRadius: RADIUS.md,
  },
  activeTab: { backgroundColor: COLORS.primary, ...SHADOWS.glow },
  tabText: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.textSecondary },
  activeTabText: { color: '#FFFFFF' },
  list: { padding: SPACING.lg },
  blogCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.xl,
    overflow: 'hidden',
    ...SHADOWS.medium,
  },
  coverImage: { width: '100%', height: 170, backgroundColor: COLORS.border },
  blogContent: { padding: SPACING.lg },
  blogHeader: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, marginBottom: SPACING.sm },
  categoryBadge: {
    backgroundColor: COLORS.primary + '15',
    paddingHorizontal: SPACING.sm,
    paddingVertical: 2,
    borderRadius: RADIUS.sm,
  },
  categoryText: { ...FONTS.semiBold, fontSize: FONTS.sizes.xs, color: COLORS.primary, textTransform: 'capitalize' },
  rssBadge: { backgroundColor: COLORS.info + '20' },
  rssText: { color: COLORS.info },
  readTime: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textLight },
  blogTitle: { ...FONTS.bold, fontSize: FONTS.sizes.lg, color: COLORS.text, marginBottom: SPACING.xs },
  blogDesc: { ...FONTS.regular, fontSize: FONTS.sizes.md, color: COLORS.textSecondary, lineHeight: 20 },
  blogFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: SPACING.md,
    gap: SPACING.sm,
  },
  authorText: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textLight, flex: 1 },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  likeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.full,
    backgroundColor: COLORS.error + '12',
    borderWidth: 1,
    borderColor: COLORS.error + '30',
  },
  likeBtnActive: { backgroundColor: COLORS.error, borderColor: COLORS.error },
  likeBtnText: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.error },
  likeBtnTextActive: { color: '#FFFFFF' },
  shareBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: COLORS.primary + '12',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.primary + '25',
  },
});
