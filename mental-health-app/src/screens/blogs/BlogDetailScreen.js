import React, { useCallback, useEffect, useState } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  Linking,
  TouchableOpacity,
  ActivityIndicator,
  Image,
  Share,
  Alert,
} from 'react-native';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { blogService, isUnauthorizedError } from '../../services';
import { isRenderableImage } from '../../utils/format';
import { FONTS, SPACING, RADIUS, SHADOWS } from '../../theme';
import { useTheme } from '../../context/ThemeContext';
import { useAuth } from '../../context/AuthContext';

// ─── Inline parser (pure) ────────────────────────────────────────────────────
function parseInline(text) {
  const tokens = [];
  const regex = /(\*\*[^*]+?\*\*|\*[^*]+?\*)/g;
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: text.slice(lastIndex, match.index), bold: false, italic: false });
    }
    if (match[0].startsWith('**')) {
      tokens.push({ text: match[0].slice(2, -2), bold: true, italic: false });
    } else {
      tokens.push({ text: match[0].slice(1, -1), bold: false, italic: true });
    }
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < text.length) {
    tokens.push({ text: text.slice(lastIndex), bold: false, italic: false });
  }
  return tokens;
}

function InlineLine({ styles, text, baseStyle }) {
  return (
    <Text style={baseStyle}>
      {parseInline(text).map((tok, i) => (
        <Text key={`${i}-${tok.text.length}`} style={[tok.bold && styles.boldText, tok.italic && styles.italicText]}>
          {tok.text}
        </Text>
      ))}
    </Text>
  );
}

function RichText({ styles, text }) {
  if (!text) return null;
  const lines = String(text).split('\n');
  return (
    <View>
      {lines.map((rawLine, i) => {
        const line = rawLine.trimEnd();
        const key = `${i}-${line.length}`;
        const trimmed = line.trim();
        if (trimmed.startsWith('### ')) return <Text key={key} style={styles.h3}>{trimmed.slice(4)}</Text>;
        if (trimmed.startsWith('## ')) return <Text key={key} style={styles.h2}>{trimmed.slice(3)}</Text>;
        if (trimmed.startsWith('# ')) return <Text key={key} style={styles.h1}>{trimmed.slice(2)}</Text>;
        if (/^[-•*] /.test(trimmed)) {
          return (
            <View key={key} style={styles.bulletRow}>
              <Text style={styles.bulletDot}>•</Text>
              <InlineLine styles={styles} text={trimmed.slice(2)} baseStyle={[styles.body, styles.bulletLineText]} />
            </View>
          );
        }
        const numbered = /^(\d+)[.)] (.*)$/.exec(trimmed);
        if (numbered) {
          return (
            <View key={key} style={styles.bulletRow}>
              <Text style={styles.bulletNum}>{numbered[1]}.</Text>
              <InlineLine styles={styles} text={numbered[2]} baseStyle={[styles.body, styles.bulletLineText]} />
            </View>
          );
        }
        if (trimmed === '') return <View key={key} style={styles.spacer} />;
        return <InlineLine key={key} styles={styles} text={trimmed} baseStyle={styles.body} />;
      })}
    </View>
  );
}

export default function BlogDetailScreen({ route, navigation }) {
  const { colors: COLORS } = useTheme();
  const styles = React.useMemo(() => makeStyles(COLORS), [COLORS]);
  const { user } = useAuth();
  const { blogId, blogUrl, title, isAdminPost, article } = route?.params || {};
  const canDelete = !!(isAdminPost && blogId && user?.is_admin);
  const [deleting, setDeleting] = useState(false);
  const [blog, setBlog] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [liked, setLiked] = useState(false);
  const [liking, setLiking] = useState(false);
  const [likeCount, setLikeCount] = useState(0);
  const [imageFailed, setImageFailed] = useState(false);

  const fetchBlog = useCallback(async () => {
    if (blogUrl) {
      setBlog({ ...(article || {}), title: title || 'Article', link: blogUrl });
      setLoading(false);
      return;
    }
    if (!blogId) {
      setError('This article could not be found.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = isAdminPost ? await blogService.getAdminBlog(blogId) : await blogService.getBlog(blogId);
      const data = res?.blog || res;
      setBlog(data);
      setLikeCount(data?.likes || 0);
      setLiked(!!data?.liked);
    } catch (err) {
      setBlog(null);
      if (!isUnauthorizedError(err)) {
        setError(err?.status === 404 ? 'This article is no longer available.' : err?.message || 'Failed to load the article.');
      }
    } finally {
      setLoading(false);
    }
  }, [blogId, blogUrl, title, isAdminPost, article]);

  useEffect(() => { fetchBlog(); }, [fetchBlog]);

  const handleLike = async () => {
    if (liked || liking || !isAdminPost || !blogId) return;
    setLiking(true);
    try {
      const res = await blogService.likeBlog(blogId);
      setLiked(res?.liked !== false);
      if (typeof res?.likes === 'number') setLikeCount(res.likes);
    } catch (err) {
      if (!isUnauthorizedError(err)) Alert.alert("Couldn't like this article", err?.message || 'Please try again.');
    } finally {
      setLiking(false);
    }
  };

  const handleDelete = () => {
    Alert.alert('Delete this article?', 'It will be removed for everyone. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          setDeleting(true);
          try {
            await blogService.deleteAdminBlog(blogId);
            navigation.goBack();
          } catch (err) {
            setDeleting(false);
            if (!isUnauthorizedError(err)) Alert.alert("Couldn't delete this article", err?.message || 'Please try again.');
          }
        },
      },
    ]);
  };

  const openLink = async (url) => {
    try {
      await Linking.openURL(url);
    } catch {
      Alert.alert('Unable to open link', url);
    }
  };

  const handleShare = async () => {
    if (!blog) return;
    try {
      const link = blog.link || blog.url;
      await Share.share({
        title: blog.title,
        message: `${blog.title}\n\n${blog.description || blog.summary || ''}${link ? `\n\n${link}` : ''}\n\nShared from Health Peek`,
      });
    } catch { /* user cancelled */ }
  };

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={COLORS.primary} />
      </View>
    );
  }

  if (!blog) {
    return (
      <View style={styles.center}>
        <MaterialIcons name="menu-book" size={44} color={COLORS.textLight} />
        <Text style={styles.errorText}>{error || 'Article not found.'}</Text>
        {!!blogId && (
          <TouchableOpacity style={styles.retryBtn} onPress={fetchBlog}>
            <Text style={styles.retryBtnText}>Try again</Text>
          </TouchableOpacity>
        )}
      </View>
    );
  }

  // RSS / external article: the feed's summary here, the full text on the publisher's site
  if (blog.link && !blog.content && !blog.sections) {
    const rssImage = isRenderableImage(blog.image) && !imageFailed ? blog.image : null;
    const published = blog.published ? new Date(blog.published) : null;
    const byline = [
      blog.source,
      published && !Number.isNaN(published.getTime())
        ? published.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
        : null,
    ].filter(Boolean).join(' · ');
    return (
      <View style={styles.container}>
        <ScrollView contentContainerStyle={styles.scroll}>
          {rssImage ? (
            <Image
              source={{ uri: rssImage }}
              style={styles.coverImage}
              resizeMode="cover"
              onError={() => setImageFailed(true)}
            />
          ) : (
            <View style={styles.coverSpacer} />
          )}
          {!!blog.category && (
            <View style={styles.metaRow}>
              <View style={styles.categoryBadge}>
                <Text style={styles.categoryText}>{blog.category}</Text>
              </View>
            </View>
          )}
          <Text style={[styles.title, !rssImage && styles.titleTop]}>{blog.title}</Text>
          {!!byline && <Text style={[styles.dateText, styles.rssByline]}>{byline}</Text>}
          {!!blog.summary && <Text style={styles.description}>{blog.summary}</Text>}
          <View style={[styles.actionBar, styles.actionBarPadded]}>
            <TouchableOpacity style={styles.actionBtn} onPress={handleShare}>
              <MaterialIcons name="share" size={18} color={COLORS.primary} />
              <Text style={styles.actionBtnText}>Share</Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity style={styles.openBtn} onPress={() => openLink(blog.link)}>
            <MaterialIcons name="language" size={18} color="#FFFFFF" />
            <Text style={styles.openBtnText}>
              {blog.source ? `Read on ${blog.source}` : 'Open in browser'}
            </Text>
          </TouchableOpacity>
        </ScrollView>
      </View>
    );
  }

  const cover = [blog.cover_image, blog.image].find(isRenderableImage);
  const author = blog.author_name || blog.author;
  const created = blog.created_at || blog.date;
  const createdDate = created ? new Date(created) : null;

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.scroll}>
        {cover ? (
          <Image source={{ uri: cover }} style={styles.coverImage} resizeMode="cover" />
        ) : (
          <View style={styles.coverSpacer} />
        )}

        <View style={styles.metaRow}>
          {!!blog.category && (
            <View style={styles.categoryBadge}>
              <Text style={styles.categoryText}>{blog.category}</Text>
            </View>
          )}
          {!!blog.read_time && (
            <View style={styles.tagBadge}>
              <Text style={styles.tagText}>{blog.read_time}</Text>
            </View>
          )}
          {(Array.isArray(blog.tags) ? blog.tags : []).slice(0, 5).map((tag) => (
            <View key={tag} style={styles.tagBadge}>
              <Text style={styles.tagText}>#{tag}</Text>
            </View>
          ))}
        </View>

        <Text style={styles.title}>{blog.title}</Text>

        <View style={styles.authorRow}>
          <View style={styles.flex1}>
            {!!author && <Text style={styles.authorText}>By {author}</Text>}
            {createdDate && !Number.isNaN(createdDate.getTime()) && (
              <Text style={styles.dateText}>
                {createdDate.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}
              </Text>
            )}
          </View>
          <View style={styles.actionBar}>
            {isAdminPost && (
              <TouchableOpacity
                style={[styles.likeBtn, liked && styles.likeBtnActive]}
                onPress={handleLike}
                disabled={liked || liking}
                accessibilityLabel={liked ? 'You liked this article' : 'Like this article'}
              >
                <MaterialIcons name={liked ? 'favorite' : 'favorite-border'} size={16} color={liked ? '#FFFFFF' : COLORS.error} />
                <Text style={[styles.likeBtnCount, liked && styles.likeBtnCountActive]}>{likeCount}</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity style={styles.shareBtn} onPress={handleShare} accessibilityLabel="Share this article">
              <MaterialIcons name="share" size={16} color={COLORS.primary} />
            </TouchableOpacity>
            {canDelete && (
              <TouchableOpacity
                style={[styles.shareBtn, styles.deleteBtn]}
                onPress={handleDelete}
                disabled={deleting}
                accessibilityLabel="Delete this article"
              >
                {deleting ? (
                  <ActivityIndicator size="small" color={COLORS.error} />
                ) : (
                  <MaterialIcons name="delete-outline" size={16} color={COLORS.error} />
                )}
              </TouchableOpacity>
            )}
          </View>
        </View>

        {!!(blog.description || blog.summary) && (
          <Text style={styles.description}>{blog.description || blog.summary}</Text>
        )}

        {!!blog.content && (
          <View style={styles.contentBlock}>
            <RichText styles={styles} text={blog.content} />
          </View>
        )}

        {(Array.isArray(blog.sections) ? blog.sections : []).map((section, idx) => {
          const sectionImage = [section.image, section.sectionImage].find(isRenderableImage);
          const body = section.body || section.sectionDescription;
          const tips = Array.isArray(section.tips) ? section.tips : [];
          return (
            <View key={`${idx}-${section.heading || ''}`} style={styles.sectionCard}>
              {!!section.heading && <Text style={styles.sectionHeading}>{section.heading}</Text>}
              {sectionImage && (
                <Image source={{ uri: sectionImage }} style={styles.sectionImage} resizeMode="cover" />
              )}
              {!!body && <RichText styles={styles} text={body} />}
              {tips.length > 0 && (
                <View style={styles.tipsContainer}>
                  {tips.map((tip) => (
                    <View key={tip} style={styles.tipRow}>
                      <MaterialIcons name="lightbulb" size={16} color={COLORS.primary} style={styles.tipIcon} />
                      <Text style={styles.tipText}>{tip}</Text>
                    </View>
                  ))}
                </View>
              )}
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const makeStyles = (COLORS) => StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scroll: { paddingBottom: 60 },
  flex1: { flex: 1 },
  center: { flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: COLORS.background, padding: SPACING.xl, gap: SPACING.md },
  errorText: { ...FONTS.medium, fontSize: FONTS.sizes.lg, color: COLORS.textSecondary, textAlign: 'center' },
  retryBtn: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.md,
  },
  retryBtnText: { ...FONTS.semiBold, color: COLORS.textOnPrimary },

  coverImage: { width: '100%', height: 220, marginBottom: SPACING.lg, backgroundColor: COLORS.border },
  rssByline: { paddingHorizontal: SPACING.lg, marginTop: 0, marginBottom: SPACING.md },
  coverSpacer: { height: SPACING.lg },
  sectionImage: {
    width: '100%',
    height: 180,
    borderRadius: RADIUS.lg,
    marginBottom: SPACING.md,
    marginTop: SPACING.xs,
  },

  metaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm, marginBottom: SPACING.sm, paddingHorizontal: SPACING.lg },
  categoryBadge: {
    backgroundColor: COLORS.primary + '15',
    paddingHorizontal: SPACING.sm,
    paddingVertical: 3,
    borderRadius: RADIUS.sm,
  },
  categoryText: { ...FONTS.semiBold, fontSize: FONTS.sizes.xs, color: COLORS.primary, textTransform: 'capitalize' },
  tagBadge: {
    backgroundColor: COLORS.divider,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 3,
    borderRadius: RADIUS.sm,
  },
  tagText: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textSecondary },

  title: { ...FONTS.bold, fontSize: 24, color: COLORS.text, marginBottom: SPACING.md, paddingHorizontal: SPACING.lg, lineHeight: 32 },
  titleTop: { marginTop: SPACING.xl },

  authorRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: SPACING.lg,
    marginBottom: SPACING.lg,
  },
  authorText: { ...FONTS.medium, fontSize: FONTS.sizes.md, color: COLORS.textSecondary },
  dateText: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textLight, marginTop: 2 },

  actionBar: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, marginLeft: SPACING.sm },
  actionBarPadded: { paddingHorizontal: SPACING.lg, marginLeft: 0 },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.primary + '10',
  },
  actionBtnText: { ...FONTS.medium, fontSize: FONTS.sizes.sm, color: COLORS.primary },
  likeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.full,
    backgroundColor: COLORS.error + '12',
    borderWidth: 1,
    borderColor: COLORS.error + '30',
  },
  likeBtnActive: { backgroundColor: COLORS.error, borderColor: COLORS.error },
  likeBtnCount: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, color: COLORS.error },
  likeBtnCountActive: { color: '#FFFFFF' },
  shareBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: COLORS.primary + '12',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: COLORS.primary + '25',
  },
  deleteBtn: { backgroundColor: COLORS.error + '12', borderColor: COLORS.error + '30' },

  description: {
    ...FONTS.medium,
    fontSize: FONTS.sizes.lg,
    color: COLORS.textSecondary,
    lineHeight: 26,
    marginBottom: SPACING.lg,
    fontStyle: 'italic',
    paddingHorizontal: SPACING.lg,
  },

  contentBlock: { paddingHorizontal: SPACING.lg, marginBottom: SPACING.lg },

  h1: { ...FONTS.bold, fontSize: 22, color: COLORS.text, marginTop: SPACING.lg, marginBottom: SPACING.sm, lineHeight: 30 },
  h2: { ...FONTS.bold, fontSize: 19, color: COLORS.text, marginTop: SPACING.md, marginBottom: SPACING.xs, lineHeight: 26 },
  h3: { ...FONTS.semiBold, fontSize: 16, color: COLORS.primary, marginTop: SPACING.md, marginBottom: SPACING.xs, lineHeight: 22 },
  body: { ...FONTS.regular, fontSize: FONTS.sizes.md, color: COLORS.text, lineHeight: 24, marginBottom: SPACING.xs },
  boldText: { fontWeight: 'bold' },
  italicText: { fontStyle: 'italic' },
  spacer: { height: SPACING.sm },
  bulletRow: { flexDirection: 'row', marginBottom: SPACING.xs },
  bulletDot: { ...FONTS.bold, fontSize: FONTS.sizes.md, color: COLORS.primary, marginRight: SPACING.sm, lineHeight: 24 },
  bulletNum: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.primary, marginRight: SPACING.sm, lineHeight: 24, minWidth: 18 },
  bulletLineText: { flex: 1 },

  sectionCard: {
    marginHorizontal: SPACING.lg,
    marginBottom: SPACING.xl,
    borderLeftWidth: 3,
    borderLeftColor: COLORS.primary + '40',
    paddingLeft: SPACING.md,
  },
  sectionHeading: {
    ...FONTS.bold,
    fontSize: FONTS.sizes.xl,
    color: COLORS.text,
    marginBottom: SPACING.md,
    lineHeight: 28,
  },

  tipsContainer: {
    backgroundColor: COLORS.primary + '08',
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    marginTop: SPACING.sm,
  },
  tipRow: { flexDirection: 'row', marginBottom: SPACING.sm },
  tipIcon: { marginRight: SPACING.sm },
  tipText: { ...FONTS.regular, fontSize: FONTS.sizes.md, color: COLORS.text, flex: 1, lineHeight: 22 },

  openBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.primary,
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.xl,
    borderRadius: RADIUS.md,
    alignSelf: 'center',
    marginTop: SPACING.xl,
    ...SHADOWS.glow,
  },
  openBtnText: { ...FONTS.bold, fontSize: FONTS.sizes.lg, color: '#FFFFFF' },
});
