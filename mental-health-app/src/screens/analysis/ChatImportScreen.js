import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Alert,
  ActivityIndicator,
  LayoutAnimation,
} from 'react-native';
import { pick, keepLocalCopy, types, errorCodes, isErrorWithCode } from '@react-native-documents/picker';
import RNBlobUtil from 'react-native-blob-util';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { analysisService, isUnauthorizedError } from '../../services';
import { TELEGRAM_TOO_LARGE } from '../../services/analysisService';
import { useAuth } from '../../context/AuthContext';
import { ErrorBanner } from '../../components/CommonComponents';
import { CONFIG } from '../../config';
import {
  normalizeChatText,
  isJsonChat,
  looksLikeZip,
  firstLines,
  fileNameFromUri,
  guessParticipant,
  previewTelegramJson,
  chatFormatLabel,
} from '../../utils/chatImport';
import { formatBytes, formatNumber, parseLocalDate } from '../../utils/format';
import { FONTS, SPACING, RADIUS, SHADOWS } from '../../theme';
import { useTheme } from '../../context/ThemeContext';

const SKIP = '__skip__';
const MAX_PASTE_CHARS = 100000;
const PARTICIPANTS_COLLAPSED = 8;

const ZIP_MESSAGE =
  'This is a .zip file (a chat exported with media). In WhatsApp choose "Export chat" → "Without media" to get a .txt file, then share or pick that file.';
const TOO_BIG_MESSAGE = `This file is larger than ${formatBytes(CONFIG.CHAT_MAX_FILE_BYTES)}. Export a shorter chat (or one without media) and try again.`;
const SHARED_PATH_MESSAGE = "This file can't be opened from the app that shared it. Save it to your phone, then tap Choose chat file.";
const READ_FAILED_MESSAGE =
  "Couldn't read that file. Pick the .txt file from WhatsApp's \"Export chat\" (Without media), or a Telegram / Discord export.";
const NOT_A_CHAT_MESSAGE =
  "We couldn't find any chat messages here. Use a WhatsApp, Telegram or Discord export, or paste lines like \"Name: message\".";
const NOT_TELEGRAM_JSON =
  "This JSON file isn't a Telegram chat export. In Telegram Desktop use \"Export chat history\" with format JSON, or export the chat as text.";

const LANGUAGE_OPTIONS = [
  { code: '', label: 'Auto-detect (recommended)' },
  { code: 'hinglish', label: 'Hinglish (Hindi + English)' },
  { code: 'hi', label: 'Hindi' },
  { code: 'bn', label: 'Bengali' },
  { code: 'ta', label: 'Tamil' },
  { code: 'te', label: 'Telugu' },
  { code: 'mr', label: 'Marathi' },
  { code: 'gu', label: 'Gujarati' },
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'de', label: 'German' },
  { code: 'pt', label: 'Portuguese' },
  { code: 'ar', label: 'Arabic' },
  { code: 'ru', label: 'Russian' },
  { code: 'ja', label: 'Japanese' },
  { code: 'zh', label: 'Chinese' },
  { code: 'ko', label: 'Korean' },
  { code: 'it', label: 'Italian' },
  { code: 'nl', label: 'Dutch' },
  { code: 'tr', label: 'Turkish' },
  { code: 'pl', label: 'Polish' },
];

const WHATSAPP_STEPS = [
  { icon: 'chat', text: 'Open the chat in WhatsApp' },
  { icon: 'more-vert', text: 'Tap ⋮ (top right) → More → Export chat' },
  { icon: 'image-not-supported', text: 'Choose "Without media"' },
  { icon: 'share', text: 'Pick Health Peek in the share sheet — the chat opens here automatically' },
  { icon: 'folder-open', text: 'Or save the .txt file and tap "Choose chat file" above' },
];

function formatDay(value) {
  const date = parseLocalDate(value);
  if (!date) return null;
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

const toLocalPath = (uri) => {
  const path = String(uri).replace(/^file:\/\//i, '');
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
};

/**
 * Read a picked or shared chat file as text. content:// uris are first copied into the app cache
 * by the picker module (it streams through the ContentResolver, so large files and every provider
 * — Downloads, Drive, WhatsApp's share provider — work), then read from that local copy.
 */
async function readChatUri(uri, displayName) {
  let path = uri;
  let tempDir = null;
  if (/^content:\/\//i.test(uri)) {
    const fileName = String(displayName || 'chat.txt').replace(/[\\/:*?"<>|]/g, '_');
    const [copy] = await keepLocalCopy({ files: [{ uri, fileName }], destination: 'cachesDirectory' });
    if (!copy || copy.status !== 'success') throw new Error(copy?.copyError || 'copy failed');
    path = toLocalPath(copy.localUri);
    tempDir = path.slice(0, path.lastIndexOf('/'));
  } else if (/^file:\/\//i.test(uri)) {
    path = toLocalPath(uri);
  }
  try {
    const stat = await RNBlobUtil.fs.stat(path).catch(() => null);
    const size = stat && Number(stat.size) ? Number(stat.size) : null;
    if (size && size > CONFIG.CHAT_MAX_FILE_BYTES) {
      const error = new Error(TOO_BIG_MESSAGE);
      error.code = 'TOO_LARGE';
      throw error;
    }
    const text = await RNBlobUtil.fs.readFile(path, 'utf8');
    return { text, size };
  } finally {
    if (tempDir) RNBlobUtil.fs.unlink(tempDir).catch(() => {});
  }
}

export default function ChatImportScreen({ navigation, route }) {
  const { colors: COLORS } = useTheme();
  const styles = React.useMemo(() => makeStyles(COLORS), [COLORS]);
  const { user } = useAuth();
  const fullName = user?.full_name || user?.name || '';

  // The chat text can be tens of MB: keep it out of state and never put it in a TextInput.
  const chatTextRef = useRef(null);
  const [chat, setChat] = useState(null); // { name, size, chars, source, lines }
  const [phase, setPhase] = useState('idle'); // idle | reading | previewing | ready | importing
  const [preview, setPreview] = useState(null);
  const [previewError, setPreviewError] = useState(null);
  const [previewUnavailable, setPreviewUnavailable] = useState(false);
  const [selectedName, setSelectedName] = useState('');
  const [manualName, setManualName] = useState('');
  const [showAllParticipants, setShowAllParticipants] = useState(false);
  const [language, setLanguage] = useState('');
  const [langPickerOpen, setLangPickerOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState(null);
  const [guideExpanded, setGuideExpanded] = useState(true);

  const mountedRef = useRef(true);
  const loadSeqRef = useRef(0);
  const importingRef = useRef(false);
  const signalRef = useRef(null);
  const stageRef = useRef(null);
  const handledSharedRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (signalRef.current) signalRef.current.cancelled = true;
    };
  }, []);

  // Leaving mid-import: confirm first (the upload stops; a running analysis still finishes on the server).
  useEffect(() => navigation.addListener('beforeRemove', (e) => {
    if (!importingRef.current) return;
    e.preventDefault();
    Alert.alert(
      'Leave this screen?',
      stageRef.current === 'analyze'
        ? "Your chat is still being analysed. The result will appear in Chat History when it's ready."
        : 'Leaving now cancels the upload.',
      [
        { text: 'Stay', style: 'cancel' },
        {
          text: 'Leave',
          style: 'destructive',
          onPress: () => {
            if (signalRef.current) signalRef.current.cancelled = true;
            importingRef.current = false;
            navigation.dispatch(e.data.action);
          },
        },
      ],
    );
  }), [navigation]);

  /** Begin loading a new chat: invalidates any read/preview still in flight. */
  const beginLoad = useCallback(() => {
    loadSeqRef.current += 1;
    chatTextRef.current = null;
    setChat(null);
    setPreview(null);
    setPreviewError(null);
    setPreviewUnavailable(false);
    setSelectedName('');
    setManualName('');
    setError(null);
    return loadSeqRef.current;
  }, []);

  const applyPreview = useCallback((result) => {
    const participants = (Array.isArray(result?.participants) ? result.participants : [])
      .filter((p) => p && typeof p.name === 'string' && p.name.trim());
    setPreview({ ...result, participants });
    setShowAllParticipants(false);
    const suggested = participants.some((p) => p.name === result?.suggested_user) ? result.suggested_user : null;
    setSelectedName(suggested || guessParticipant(participants, fullName) || '');
  }, [fullName]);

  const runPreview = useCallback(async (text, name, seq) => {
    if (isJsonChat(text, name)) {
      if (text.length > CONFIG.CHAT_DEFAULT_PART_CHARS) {
        setPreviewError(TELEGRAM_TOO_LARGE);
      } else {
        const local = previewTelegramJson(text);
        if (local) applyPreview(local);
        else setPreviewError(NOT_TELEGRAM_JSON);
      }
      setPhase('ready');
      return;
    }
    setPhase('previewing');
    try {
      const result = await analysisService.previewChat(text);
      if (seq !== loadSeqRef.current || !mountedRef.current) return;
      applyPreview(result);
    } catch (err) {
      if (seq !== loadSeqRef.current || !mountedRef.current) return;
      if (err?.status === 400 || err?.status === 422) {
        setPreviewError(err.message || NOT_A_CHAT_MESSAGE);
      } else if (!isUnauthorizedError(err)) {
        // Preview unavailable (network hiccup, older server): the import still works with a typed name.
        setPreviewUnavailable(true);
      }
    } finally {
      if (seq === loadSeqRef.current && mountedRef.current) setPhase('ready');
    }
  }, [applyPreview]);

  const acceptText = useCallback((rawText, meta, seq) => {
    if (seq !== loadSeqRef.current || !mountedRef.current) return;
    const fail = (message) => {
      chatTextRef.current = null;
      setChat(null);
      setPhase('idle');
      setError(message);
    };
    if (looksLikeZip(meta.name, rawText)) {
      fail(ZIP_MESSAGE);
      return;
    }
    const text = normalizeChatText(rawText);
    if (text.trim().length < 10) {
      fail('This chat looks empty. Export it again and pick the .txt file.');
      return;
    }
    chatTextRef.current = text;
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setChat({
      name: meta.name,
      size: meta.size || null,
      chars: text.length,
      source: meta.source,
      lines: firstLines(text, 5),
    });
    setGuideExpanded(false);
    runPreview(text, meta.name, seq);
  }, [runPreview]);

  const loadFromUri = useCallback(async (uri, name, sizeHint, source) => {
    const seq = beginLoad();
    if (looksLikeZip(name, '')) {
      setPhase('idle');
      setError(ZIP_MESSAGE);
      return;
    }
    if (sizeHint && sizeHint > CONFIG.CHAT_MAX_FILE_BYTES) {
      setPhase('idle');
      setError(TOO_BIG_MESSAGE);
      return;
    }
    setPhase('reading');
    try {
      const { text, size } = await readChatUri(uri, name);
      acceptText(text, { name, size: sizeHint || size, source }, seq);
    } catch (err) {
      if (seq !== loadSeqRef.current || !mountedRef.current) return;
      setPhase('idle');
      setError(err?.code === 'TOO_LARGE' ? TOO_BIG_MESSAGE : READ_FAILED_MESSAGE);
    }
  }, [acceptText, beginLoad]);

  // A chat shared from WhatsApp (or a .txt opened with the app) arrives as route params.
  const sharedAt = route?.params?.sharedAt;
  const shared = route?.params?.shared;
  useEffect(() => {
    if (!sharedAt || !shared || handledSharedRef.current === sharedAt) return;
    handledSharedRef.current = sharedAt;
    if (importingRef.current) {
      Alert.alert(
        'Import in progress',
        'Another chat is being imported right now. Share the new chat again when this one is finished.',
      );
      return;
    }
    if (shared.uri) {
      // Only content:// shares (WhatsApp, Files, Drive). A file:// path sent by another app could
      // point at Health Peek's own private files.
      if (!/^content:\/\//i.test(shared.uri)) {
        setError(SHARED_PATH_MESSAGE);
        return;
      }
      loadFromUri(shared.uri, fileNameFromUri(shared.uri) || 'Shared chat', null, 'shared');
    } else if (shared.text) {
      const seq = beginLoad();
      acceptText(shared.text, { name: 'Shared text', size: null, source: 'shared' }, seq);
    }
  }, [sharedAt, shared, loadFromUri, acceptText, beginLoad]);

  const handlePickFile = async () => {
    if (importingRef.current) return;
    let file;
    try {
      [file] = await pick({ type: [types.allFiles] });
    } catch (err) {
      if (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) return;
      setError('Could not open the file picker. Please try again.');
      return;
    }
    if (!file?.uri) return;
    await loadFromUri(file.uri, file.name || fileNameFromUri(file.uri) || 'Chat export', file.size, 'file');
  };

  const handleUsePaste = () => {
    if (pasteText.trim().length < 10) {
      Alert.alert('Too short', 'Paste a few lines of the chat (at least 10 characters).');
      return;
    }
    const seq = beginLoad();
    acceptText(pasteText, { name: 'Pasted text', size: null, source: 'paste' }, seq);
    setPasteText('');
  };

  const handleClear = () => {
    if (importingRef.current) return;
    beginLoad();
    setPhase('idle');
    setProgress(null);
    setLanguage('');
    setGuideExpanded(true);
  };

  const participants = preview?.participants || [];
  const usePicker = participants.length > 0;

  const handleImport = async () => {
    const text = chatTextRef.current;
    if (!text || importingRef.current) return;
    if (usePicker && !selectedName) {
      Alert.alert('Which one is you?', 'Pick your name from the list, or choose "I\'m not in this chat".');
      return;
    }
    const currentUserName = usePicker
      ? (selectedName !== SKIP ? selectedName : null)
      : (manualName.trim() || null);

    const signal = { cancelled: false };
    signalRef.current = signal;
    importingRef.current = true;
    stageRef.current = null;
    setPhase('importing');
    setError(null);
    setProgress(null);

    try {
      const result = await analysisService.importChatInParts(
        text,
        { fileName: chat?.name, currentUserName, language: language || null },
        (p) => {
          if (!signal.cancelled && mountedRef.current) {
            stageRef.current = p.stage;
            setProgress(p);
          }
        },
        signal,
      );
      if (signal.cancelled || signalRef.current !== signal) return;
      importingRef.current = false;
      if (!mountedRef.current) return;
      if (result?.analysis_id) {
        navigation.replace('ChatDetail', { chatId: result.analysis_id });
      } else {
        Alert.alert('Chat analysed', 'Your chat was analysed. You can find it in Chat History.');
        navigation.replace('ChatHistory');
      }
    } catch (err) {
      if (signal.cancelled || signalRef.current !== signal) return;
      importingRef.current = false;
      if (!mountedRef.current) return;
      setPhase('ready');
      setProgress(null);
      if (!isUnauthorizedError(err)) setError(err?.message || 'Chat import failed. Please try again.');
    }
  };

  const handleCancel = () => {
    const analysing = stageRef.current === 'analyze';
    Alert.alert(
      'Stop importing?',
      analysing
        ? 'The server will finish analysing this chat and the result will appear in Chat History.'
        : 'The upload will be cancelled.',
      [
        { text: 'Keep going', style: 'cancel' },
        {
          text: 'Stop',
          style: 'destructive',
          onPress: () => {
            if (signalRef.current) signalRef.current.cancelled = true;
            importingRef.current = false;
            setPhase('ready');
            setProgress(null);
          },
        },
      ],
    );
  };

  const toggleGuide = () => {
    LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    setGuideExpanded((v) => !v);
  };

  const importing = phase === 'importing';
  const canImport = !!chat && phase === 'ready' && !previewError;

  const renderProgress = () => {
    let label = 'Starting…';
    let pct = null;
    if (progress?.stage === 'upload') {
      const total = progress.total || 1;
      label = total > 1
        ? `Uploading part ${Math.min(progress.done + 1, total)} of ${total}…`
        : 'Uploading chat…';
      pct = progress.done / total;
    } else if (progress?.stage === 'analyze') {
      if (progress.total > 0) {
        label = `Analysing messages… ${formatNumber(progress.done)} of ${formatNumber(progress.total)}`;
        pct = progress.done / progress.total;
      } else {
        label = 'Analysing your chat…';
      }
    }
    return (
      <View style={styles.card}>
        <View style={styles.progressHeader}>
          <ActivityIndicator color={COLORS.primary} />
          <Text style={styles.progressTitle}>{label}</Text>
        </View>
        <View style={styles.progressTrack}>
          {pct !== null ? (
            <View style={[styles.progressFill, { width: `${Math.max(3, Math.round(pct * 100))}%` }]} />
          ) : (
            <View style={[styles.progressFill, styles.progressIndeterminate]} />
          )}
        </View>
        <Text style={styles.hintText}>
          Long chats can take a few minutes. The free server may also need up to a minute to wake up — keep this screen open.
        </Text>
        <TouchableOpacity style={styles.secondaryBtn} onPress={handleCancel}>
          <Text style={styles.secondaryBtnText}>Stop</Text>
        </TouchableOpacity>
      </View>
    );
  };

  const renderParticipants = () => {
    const visible = showAllParticipants ? participants : participants.slice(0, PARTICIPANTS_COLLAPSED);
    const options = [...visible.map((p) => ({ key: p.name, label: p.name, count: p.message_count }))];
    options.push({ key: SKIP, label: "I'm not in this chat / skip", count: null });
    return (
      <View style={styles.participantList}>
        {options.map((opt) => {
          const selected = selectedName === opt.key;
          return (
            <TouchableOpacity
              key={opt.key}
              style={[styles.participantRow, selected && styles.participantRowActive]}
              onPress={() => setSelectedName(opt.key)}
              disabled={importing}
              accessibilityRole="radio"
              accessibilityState={{ selected }}
            >
              <MaterialIcons
                name={selected ? 'radio-button-checked' : 'radio-button-unchecked'}
                size={20}
                color={selected ? COLORS.primary : COLORS.textLight}
              />
              <Text
                style={[styles.participantName, opt.key === SKIP && styles.participantSkip]}
                numberOfLines={1}
              >
                {opt.label}
              </Text>
              {opt.count != null && (
                <Text style={styles.participantCount}>{formatNumber(opt.count)} {opt.count === 1 ? 'msg' : 'msgs'}</Text>
              )}
            </TouchableOpacity>
          );
        })}
        {participants.length > PARTICIPANTS_COLLAPSED && (
          <TouchableOpacity onPress={() => setShowAllParticipants((v) => !v)} style={styles.linkBtn}>
            <Text style={styles.linkBtnText}>
              {showAllParticipants ? 'Show fewer' : `Show all ${participants.length} participants`}
            </Text>
          </TouchableOpacity>
        )}
      </View>
    );
  };

  const renderPreview = () => {
    if (phase === 'previewing') {
      return (
        <View style={styles.card}>
          <View style={styles.progressHeader}>
            <ActivityIndicator color={COLORS.primary} />
            <Text style={styles.progressTitle}>Finding the people in this chat…</Text>
          </View>
          <Text style={styles.hintText}>The free server may need up to a minute to wake up.</Text>
        </View>
      );
    }
    if (previewError) {
      return (
        <View style={[styles.card, styles.invalidCard]}>
          <View style={styles.progressHeader}>
            <MaterialIcons name="report-gmailerrorred" size={20} color={COLORS.error} />
            <Text style={styles.invalidTitle}>Can't import this</Text>
          </View>
          <Text style={styles.invalidText}>{previewError}</Text>
        </View>
      );
    }
    if (previewUnavailable) {
      return (
        <View style={styles.card}>
          <Text style={styles.cardTitle}>Your name in this chat (optional)</Text>
          <Text style={styles.cardSubtitle}>
            We couldn't list the participants right now. Type your name exactly as it appears in the chat so we can tell your messages apart.
          </Text>
          <TextInput
            style={styles.nameInput}
            value={manualName}
            onChangeText={setManualName}
            placeholder="e.g. Priya"
            placeholderTextColor={COLORS.textLight}
            maxLength={100}
            editable={!importing}
          />
        </View>
      );
    }
    if (!preview) return null;
    const range = preview.date_range;
    const start = range ? formatDay(range.start) : null;
    const end = range ? formatDay(range.end) : null;
    const partial = (chat?.chars || 0) > CONFIG.CHAT_PREVIEW_CHARS;
    return (
      <View style={styles.card}>
        <View style={styles.summaryRow}>
          <View style={styles.formatPill}>
            <Text style={styles.formatPillText}>{chatFormatLabel(preview.format_detected)}</Text>
          </View>
          <Text style={styles.summaryText}>
            {formatNumber(preview.total_messages || 0)} {preview.total_messages === 1 ? 'message' : 'messages'}{partial ? ' in the first part' : ''}
          </Text>
        </View>
        {start && end && (
          <Text style={styles.summaryMeta}>{start === end ? start : `${start} – ${end}`}</Text>
        )}
        {preview.has_timestamps === false && (
          <Text style={styles.summaryMeta}>No timestamps found — reply-time insights will be limited.</Text>
        )}
        {usePicker && (
          <>
            <Text style={[styles.cardTitle, styles.pickerTitle]}>Which one is you?</Text>
            <Text style={styles.cardSubtitle}>
              This lets the analysis separate your messages from the others'.
            </Text>
            {renderParticipants()}
          </>
        )}
      </View>
    );
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled"
    >
      <ErrorBanner message={error} onDismiss={() => setError(null)} />

      {!chat ? (
        <>
          <View style={styles.card}>
            <Text style={styles.cardTitle}>Import a chat</Text>
            <Text style={styles.cardSubtitle}>
              See the emotional tone and communication patterns of a conversation. Works with WhatsApp, Telegram (JSON or text) and Discord exports.
            </Text>
            <TouchableOpacity
              style={[styles.primaryBtn, phase === 'reading' && styles.btnDisabled]}
              onPress={handlePickFile}
              disabled={phase === 'reading'}
              activeOpacity={0.85}
            >
              {phase === 'reading' ? (
                <>
                  <ActivityIndicator color={COLORS.textOnPrimary} />
                  <Text style={styles.primaryBtnText}>Reading file…</Text>
                </>
              ) : (
                <>
                  <MaterialIcons name="attach-file" size={20} color={COLORS.textOnPrimary} />
                  <Text style={styles.primaryBtnText}>Choose chat file</Text>
                </>
              )}
            </TouchableOpacity>
          </View>

          <View style={styles.guideCard}>
            <TouchableOpacity style={styles.guideHeader} onPress={toggleGuide} activeOpacity={0.7}>
              <MaterialIcons name="info-outline" size={18} color={COLORS.success} />
              <Text style={styles.guideTitle}>How to export a WhatsApp chat</Text>
              <MaterialIcons
                name={guideExpanded ? 'expand-less' : 'expand-more'}
                size={20}
                color={COLORS.success}
              />
            </TouchableOpacity>
            {guideExpanded && (
              <View style={styles.guideSteps}>
                {WHATSAPP_STEPS.map((step, i) => (
                  <View key={step.text} style={styles.guideStep}>
                    <View style={styles.guideStepNum}>
                      <Text style={styles.guideStepNumText}>{i + 1}</Text>
                    </View>
                    <Text style={styles.guideStepText}>{step.text}</Text>
                  </View>
                ))}
              </View>
            )}
          </View>

          <View style={styles.card}>
            <Text style={styles.cardTitle}>Or paste a few messages</Text>
            <TextInput
              style={styles.pasteBox}
              value={pasteText}
              onChangeText={setPasteText}
              placeholder={'12/03/24, 9:15 PM - Asha: Hey, how are you?\n12/03/24, 9:16 PM - Ravi: Doing okay!'}
              placeholderTextColor={COLORS.textLight}
              multiline
              textAlignVertical="top"
              maxLength={MAX_PASTE_CHARS}
            />
            <View style={styles.pasteFooter}>
              <Text style={styles.hintText}>
                {pasteText.length ? `${formatNumber(pasteText.length)} characters` : 'For long chats, choose the exported file instead.'}
              </Text>
              <TouchableOpacity
                style={[styles.smallBtn, pasteText.trim().length < 10 && styles.btnDisabled]}
                onPress={handleUsePaste}
                disabled={pasteText.trim().length < 10}
              >
                <Text style={styles.smallBtnText}>Use text</Text>
              </TouchableOpacity>
            </View>
          </View>
        </>
      ) : (
        <>
          <View style={styles.card}>
            <View style={styles.fileHeader}>
              <View style={styles.fileIcon}>
                <MaterialIcons
                  name={chat.source === 'paste' ? 'content-paste' : 'description'}
                  size={22}
                  color={COLORS.primary}
                />
              </View>
              <View style={styles.fileInfo}>
                <Text style={styles.fileName} numberOfLines={1}>{chat.name}</Text>
                <Text style={styles.fileMeta}>
                  {[chat.size ? formatBytes(chat.size) : null, `${formatNumber(chat.chars)} characters`]
                    .filter(Boolean)
                    .join(' · ')}
                </Text>
              </View>
              {!importing && (
                <TouchableOpacity onPress={handleClear} style={styles.linkBtn} accessibilityLabel="Choose a different chat">
                  <Text style={styles.linkBtnText}>Change</Text>
                </TouchableOpacity>
              )}
            </View>
            {chat.lines.length > 0 && (
              <View style={styles.linesBox}>
                {chat.lines.map((line, i) => (
                  <Text key={`${i}:${line}`} style={styles.lineText} numberOfLines={1}>{line}</Text>
                ))}
              </View>
            )}
          </View>

          {renderPreview()}

          {!previewError && (
            <View style={styles.card}>
              <TouchableOpacity
                style={styles.langHeader}
                onPress={() => setLangPickerOpen((v) => !v)}
                disabled={importing}
              >
                <View style={styles.fileInfo}>
                  <Text style={styles.langLabel}>Language</Text>
                  <Text style={styles.langValue}>
                    {LANGUAGE_OPTIONS.find((o) => o.code === language)?.label || LANGUAGE_OPTIONS[0].label}
                  </Text>
                </View>
                <MaterialIcons
                  name={langPickerOpen ? 'expand-less' : 'expand-more'}
                  size={22}
                  color={COLORS.textSecondary}
                />
              </TouchableOpacity>
              {langPickerOpen && (
                <ScrollView style={styles.langList} nestedScrollEnabled>
                  {LANGUAGE_OPTIONS.map((opt) => (
                    <TouchableOpacity
                      key={opt.code || 'auto'}
                      style={[styles.langItem, language === opt.code && styles.langItemActive]}
                      onPress={() => { setLanguage(opt.code); setLangPickerOpen(false); }}
                    >
                      <Text style={[styles.langItemText, language === opt.code && styles.langItemTextActive]}>
                        {opt.label}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              )}
            </View>
          )}

          {importing ? renderProgress() : (
            <TouchableOpacity
              style={[styles.primaryBtn, !canImport && styles.btnDisabled]}
              onPress={handleImport}
              disabled={!canImport}
              activeOpacity={0.85}
            >
              <MaterialIcons name="analytics" size={20} color={COLORS.textOnPrimary} />
              <Text style={styles.primaryBtnText}>Analyse chat</Text>
            </TouchableOpacity>
          )}

          <View style={styles.privacyRow}>
            <MaterialIcons name="lock-outline" size={14} color={COLORS.textLight} />
            <Text style={styles.privacyText}>
              Sent over an encrypted connection and analysed on our server. Only you can see the results, and you can delete them any time.
            </Text>
          </View>
        </>
      )}
    </ScrollView>
  );
}

const makeStyles = (COLORS) => StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scrollContent: { padding: SPACING.lg, paddingBottom: SPACING.xxxl },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.xl,
    marginBottom: SPACING.md,
    ...SHADOWS.small,
  },
  cardTitle: { ...FONTS.semiBold, fontSize: FONTS.sizes.lg, color: COLORS.text, marginBottom: SPACING.xs },
  cardSubtitle: {
    ...FONTS.regular,
    fontSize: FONTS.sizes.sm,
    color: COLORS.textSecondary,
    lineHeight: 18,
    marginBottom: SPACING.md,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.md,
    paddingVertical: SPACING.lg,
    marginBottom: SPACING.md,
    ...SHADOWS.medium,
  },
  primaryBtnText: { ...FONTS.semiBold, fontSize: FONTS.sizes.lg, color: COLORS.textOnPrimary },
  btnDisabled: { opacity: 0.5 },
  secondaryBtn: {
    alignSelf: 'center',
    marginTop: SPACING.md,
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.full,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  secondaryBtnText: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.textSecondary },
  smallBtn: {
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.primary + '18',
  },
  smallBtnText: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, color: COLORS.primary },
  linkBtn: { paddingVertical: SPACING.xs, paddingHorizontal: SPACING.sm },
  linkBtnText: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, color: COLORS.primary },
  hintText: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textLight, lineHeight: 16, flex: 1 },
  guideCard: {
    backgroundColor: COLORS.success + '12',
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    marginBottom: SPACING.md,
    borderWidth: 1,
    borderColor: COLORS.success + '30',
  },
  guideHeader: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  guideTitle: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.text, flex: 1 },
  guideSteps: { marginTop: SPACING.md },
  guideStep: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: SPACING.sm },
  guideStepNum: {
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: COLORS.success,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: SPACING.sm,
    marginTop: 1,
  },
  guideStepNumText: { ...FONTS.bold, fontSize: 10, color: '#FFFFFF' },
  guideStepText: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, flex: 1, lineHeight: 18 },
  pasteBox: {
    backgroundColor: COLORS.background,
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    fontSize: FONTS.sizes.sm,
    color: COLORS.text,
    height: 120,
    borderWidth: 1,
    borderColor: COLORS.border,
    marginTop: SPACING.sm,
  },
  pasteFooter: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md, marginTop: SPACING.sm },
  fileHeader: { flexDirection: 'row', alignItems: 'center', gap: SPACING.md },
  fileIcon: {
    width: 40,
    height: 40,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.primary + '15',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileInfo: { flex: 1 },
  fileName: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.text },
  fileMeta: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textSecondary, marginTop: 2 },
  linesBox: {
    marginTop: SPACING.md,
    backgroundColor: COLORS.background,
    borderRadius: RADIUS.sm,
    padding: SPACING.sm,
  },
  lineText: { fontFamily: 'monospace', fontSize: FONTS.sizes.xs, color: COLORS.textSecondary, lineHeight: 16 },
  progressHeader: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, marginBottom: SPACING.sm },
  progressTitle: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.text, flex: 1 },
  progressTrack: {
    height: 8,
    borderRadius: RADIUS.full,
    backgroundColor: COLORS.border,
    overflow: 'hidden',
    marginBottom: SPACING.sm,
  },
  progressFill: { height: 8, borderRadius: RADIUS.full, backgroundColor: COLORS.primary },
  progressIndeterminate: { width: '35%', opacity: 0.6 },
  invalidCard: { borderWidth: 1, borderColor: COLORS.error + '50' },
  invalidTitle: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.error, flex: 1 },
  invalidText: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, lineHeight: 20 },
  nameInput: {
    backgroundColor: COLORS.background,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    fontSize: FONTS.sizes.md,
    color: COLORS.text,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  summaryRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm, flexWrap: 'wrap' },
  formatPill: {
    paddingHorizontal: SPACING.md,
    paddingVertical: 2,
    borderRadius: RADIUS.full,
    backgroundColor: COLORS.primary + '18',
  },
  formatPillText: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, color: COLORS.primary },
  summaryText: { ...FONTS.medium, fontSize: FONTS.sizes.md, color: COLORS.text },
  summaryMeta: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, marginTop: SPACING.xs },
  pickerTitle: { marginTop: SPACING.lg },
  participantList: { borderTopWidth: 1, borderTopColor: COLORS.divider },
  participantRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    paddingVertical: SPACING.md,
    paddingHorizontal: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.divider,
  },
  participantRowActive: { backgroundColor: COLORS.primary + '10' },
  participantName: { ...FONTS.medium, fontSize: FONTS.sizes.md, color: COLORS.text, flex: 1 },
  participantSkip: { ...FONTS.regular, color: COLORS.textSecondary, fontStyle: 'italic' },
  participantCount: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textLight },
  langHeader: { flexDirection: 'row', alignItems: 'center' },
  langLabel: { ...FONTS.medium, fontSize: FONTS.sizes.xs, color: COLORS.textSecondary },
  langValue: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.text, marginTop: 2 },
  langList: {
    marginTop: SPACING.sm,
    maxHeight: 240,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
  },
  langItem: { paddingHorizontal: SPACING.md, paddingVertical: SPACING.md },
  langItemActive: { backgroundColor: COLORS.primary + '20' },
  langItemText: { ...FONTS.regular, fontSize: FONTS.sizes.md, color: COLORS.text },
  langItemTextActive: { ...FONTS.semiBold, color: COLORS.primary },
  privacyRow: { flexDirection: 'row', alignItems: 'flex-start', gap: SPACING.xs, paddingHorizontal: SPACING.xs },
  privacyText: { ...FONTS.regular, fontSize: FONTS.sizes.xs, color: COLORS.textLight, lineHeight: 16, flex: 1 },
});
