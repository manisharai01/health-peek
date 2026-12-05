import React, { useState, useRef, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  FlatList,
  StyleSheet,
  Platform,
  ActivityIndicator,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { FONTS, SHADOWS, SPACING, RADIUS } from '../../theme';
import { useTheme } from '../../context/ThemeContext';
import { isUnauthorizedError } from '../../services';
import companionService from '../../services/companionService';
import { SupportResourcesCard, DEFAULT_SUPPORT_RESOURCES } from '../../components/AnalysisComponents';
import { KeyboardAvoider } from '../../components/CommonComponents';
import { CONFIG } from '../../config';

const MAX_LENGTH = CONFIG.MAX_COMPANION_MESSAGE_LENGTH;

const INITIAL_MESSAGE = {
  id: 'init',
  role: 'assistant',
  content: "hey 👋 I'm here if you want to talk. how are you doing today?",
};

const keyExtractor = (item) => item.id;

let messageCounter = 0;
const nextId = (suffix) => `${Date.now()}-${++messageCounter}-${suffix}`;

export default function CompanionScreen() {
  const { colors: COLORS, gradients: GRADIENTS } = useTheme();
  const styles = React.useMemo(() => makeStyles(COLORS), [COLORS]);
  const [messages, setMessages] = useState([INITIAL_MESSAGE]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const listRef = useRef(null);

  const scrollToBottom = useCallback(() => {
    setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 100);
  }, []);

  const requestReply = useCallback(async (text, history) => {
    setLoading(true);
    try {
      const res = await companionService.chat(text, history);
      setMessages((prev) => [
        ...prev,
        {
          id: nextId('a'),
          role: 'assistant',
          content: res.reply || "I'm here with you. Tell me more?",
          crisis: !!res.crisis,
          resources: res.resources,
        },
      ]);
    } catch (err) {
      if (isUnauthorizedError(err)) return;
      const message = err?.code === 'RATE_LIMITED'
        ? "You're sending messages quickly — please wait a moment, then try again."
        : err?.message || 'Something went wrong. Please try again.';
      setMessages((prev) => [
        ...prev,
        { id: nextId('err'), role: 'error', content: message, retry: { text, history } },
      ]);
    } finally {
      setLoading(false);
      scrollToBottom();
    }
  }, [scrollToBottom]);

  const sendMessage = () => {
    const text = input.trim();
    if (!text || loading) return;
    const history = messages
      .filter((m) => m.id !== 'init' && (m.role === 'user' || m.role === 'assistant'))
      .map((m) => ({ role: m.role, content: m.content }));
    setMessages((prev) => [...prev, { id: nextId('u'), role: 'user', content: text }]);
    setInput('');
    scrollToBottom();
    requestReply(text, history);
  };

  const retry = useCallback((item) => {
    if (loading || !item.retry) return;
    setMessages((prev) => prev.filter((m) => m.id !== item.id));
    requestReply(item.retry.text, item.retry.history);
  }, [loading, requestReply]);

  const renderMessage = useCallback(({ item }) => {
    if (item.role === 'error') {
      return (
        <View style={styles.errorRow}>
          <MaterialIcons name="error-outline" size={16} color={COLORS.error} />
          <Text style={styles.errorText}>{item.content}</Text>
          {item.retry && (
            <TouchableOpacity onPress={() => retry(item)} disabled={loading} style={styles.retryBtn}>
              <Text style={styles.retryText}>Retry</Text>
            </TouchableOpacity>
          )}
        </View>
      );
    }
    const isUser = item.role === 'user';
    return (
      <View>
        <View style={[styles.messageRow, isUser && styles.messageRowUser]}>
          {!isUser && (
            <View style={styles.avatarCircle}>
              <Text style={styles.avatarEmoji}>🌿</Text>
            </View>
          )}
          <View style={[styles.bubble, isUser ? styles.bubbleUser : styles.bubbleAssistant]}>
            <Text style={[styles.bubbleText, isUser && styles.bubbleTextUser]} selectable>
              {item.content}
            </Text>
          </View>
        </View>
        {item.crisis && (
          <View style={styles.resourcesWrap}>
            <SupportResourcesCard
              compact
              resources={item.resources?.length ? item.resources : DEFAULT_SUPPORT_RESOURCES}
            />
          </View>
        )}
      </View>
    );
  }, [styles, COLORS, loading, retry]);

  const canSend = !!input.trim() && !loading;

  return (
    <View style={styles.container}>
      <LinearGradient
        colors={GRADIENTS.primary}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 0 }}
        style={styles.header}
      >
        <View style={styles.headerAvatar}>
          <Text style={styles.headerAvatarEmoji}>🌿</Text>
        </View>
        <View style={styles.flex}>
          <Text style={styles.headerTitle}>Emotional Companion</Text>
          <Text style={styles.headerSub}>here to listen · not a substitute for professional care</Text>
        </View>
      </LinearGradient>

      <KeyboardAvoider style={styles.flex}>
        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={keyExtractor}
          renderItem={renderMessage}
          contentContainerStyle={styles.messageList}
          onContentSizeChange={scrollToBottom}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          ListFooterComponent={
            loading ? (
              <View style={styles.messageRow}>
                <View style={styles.avatarCircle}>
                  <Text style={styles.avatarEmoji}>🌿</Text>
                </View>
                <View style={[styles.bubble, styles.bubbleAssistant, styles.typingBubble]}>
                  <ActivityIndicator size="small" color={COLORS.textLight} />
                </View>
              </View>
            ) : null
          }
        />

        <View style={styles.inputBar}>
          <View style={styles.flex}>
            <TextInput
              style={styles.input}
              value={input}
              onChangeText={setInput}
              placeholder="say something..."
              placeholderTextColor={COLORS.textLight}
              multiline
              maxLength={MAX_LENGTH}
              onFocus={scrollToBottom}
              accessibilityLabel="Message"
            />
            {input.length > MAX_LENGTH - 200 && (
              <Text style={styles.counter}>{input.length}/{MAX_LENGTH}</Text>
            )}
          </View>
          <TouchableOpacity
            style={[styles.sendBtn, !canSend && styles.sendBtnDisabled]}
            onPress={sendMessage}
            disabled={!canSend}
            activeOpacity={0.75}
            accessibilityLabel="Send message"
          >
            <LinearGradient
              colors={canSend ? GRADIENTS.primary : [COLORS.border, COLORS.border]}
              start={{ x: 0, y: 0 }}
              end={{ x: 1, y: 0 }}
              style={styles.sendBtnGradient}
            >
              <MaterialIcons name="send" size={20} color={canSend ? '#FFFFFF' : COLORS.textLight} />
            </LinearGradient>
          </TouchableOpacity>
        </View>
      </KeyboardAvoider>
    </View>
  );
}

const makeStyles = (COLORS) => StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  flex: { flex: 1 },

  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 14,
    gap: 12,
  },
  headerAvatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: 'rgba(255,255,255,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerAvatarEmoji: { fontSize: 20 },
  headerTitle: { ...FONTS.bold, fontSize: 16, color: '#FFFFFF' },
  headerSub: { fontSize: 12, color: 'rgba(255,255,255,0.85)', marginTop: 1 },

  messageList: { padding: 16, paddingBottom: 8 },
  messageRow: { flexDirection: 'row', alignItems: 'flex-end', marginBottom: 10, gap: 8 },
  messageRowUser: { flexDirection: 'row-reverse' },
  avatarCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: COLORS.primary + '20',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  avatarEmoji: { fontSize: 15 },
  bubble: { maxWidth: '78%', paddingHorizontal: 14, paddingVertical: 10, borderRadius: 18 },
  bubbleAssistant: { backgroundColor: COLORS.surface, borderBottomLeftRadius: 4, ...SHADOWS.small },
  bubbleUser: { backgroundColor: COLORS.primary, borderBottomRightRadius: 4 },
  typingBubble: { paddingHorizontal: 18, paddingVertical: 13 },
  bubbleText: { ...FONTS.regular, fontSize: 14.5, lineHeight: 21, color: COLORS.text },
  bubbleTextUser: { color: COLORS.textOnPrimary },
  resourcesWrap: { marginLeft: 38, marginBottom: SPACING.md },

  errorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.error + '12',
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    marginBottom: 10,
  },
  errorText: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.text, flex: 1, lineHeight: 18 },
  retryBtn: { paddingHorizontal: SPACING.md, paddingVertical: SPACING.xs, borderRadius: RADIUS.full, borderWidth: 1, borderColor: COLORS.error },
  retryText: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, color: COLORS.error },

  inputBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 14,
    paddingVertical: 10,
    backgroundColor: COLORS.surface,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    gap: 10,
  },
  input: {
    ...FONTS.regular,
    fontSize: 14,
    color: COLORS.text,
    backgroundColor: COLORS.background,
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: Platform.OS === 'ios' ? 10 : 8,
    maxHeight: 110,
    borderWidth: 1.5,
    borderColor: COLORS.border,
  },
  counter: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textLight, textAlign: 'right', marginTop: 2, marginRight: 8 },
  sendBtn: { width: 42, height: 42, borderRadius: 21, overflow: 'hidden' },
  sendBtnDisabled: { opacity: 0.7 },
  sendBtnGradient: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' },
});
