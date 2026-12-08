import React, { useState, useCallback, useRef, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Image,
  ActivityIndicator,
  PermissionsAndroid,
  Linking,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import AudioRecorderPlayer from 'react-native-audio-recorder-player';
import { analysisService, voiceService, isUnauthorizedError } from '../../services';
import { useAnalysis } from '../../context/AnalysisContext';
import { AnalysisResultCard } from '../../components/AnalysisComponents';
import { LoadingOverlay, ErrorBanner } from '../../components/CommonComponents';
import { FONTS, SPACING, RADIUS, SHADOWS } from '../../theme';
import { useTheme } from '../../context/ThemeContext';

export default function AnalyzeScreen({ navigation }) {
  const { colors: COLORS, gradients: GRADIENTS } = useTheme();
  const styles = React.useMemo(() => makeStyles(COLORS, GRADIENTS), [COLORS, GRADIENTS]);
  const { addAnalysis } = useAnalysis();
  const [message, setMessage] = useState('');
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [mode, setMode] = useState('text'); // 'text' or 'voice'
  const [isRecording, setIsRecording] = useState(false);
  const [voiceProcessing, setVoiceProcessing] = useState(false);
  const [recordDuration, setRecordDuration] = useState('00:00');
  // null = not checked yet, true/false = server reported availability
  const [voiceAvailable, setVoiceAvailable] = useState(null);
  // A new result scrolls into view: on smaller phones it would otherwise land below the fold
  const scrollRef = useRef(null);
  const scrollToResult = useRef(false);
  const audioRecorderPlayer = useRef(new AudioRecorderPlayer()).current;
  const recordingRef = useRef(false);

  // Release the microphone if the screen unmounts mid-recording.
  useEffect(() => () => {
    if (recordingRef.current) {
      audioRecorderPlayer.stopRecorder().catch(() => {});
    }
    audioRecorderPlayer.removeRecordBackListener();
  }, [audioRecorderPlayer]);

  // Ask the server whether voice analysis is configured before offering the record button.
  useEffect(() => {
    if (mode !== 'voice' || voiceAvailable !== null) return;
    let cancelled = false;
    voiceService.getStatus()
      .then((status) => { if (!cancelled) setVoiceAvailable(status?.initialized !== false); })
      .catch(() => { if (!cancelled) setVoiceAvailable(true); }); // unknown: let the upload report errors
    return () => { cancelled = true; };
  }, [mode, voiceAvailable]);

  const requestMicPermission = async () => {
    if (Platform.OS !== 'android') return 'granted';
    const already = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
    if (already) return 'granted';
    const status = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
      {
        title: 'Microphone permission',
        message: "Health Peek needs the microphone to record a short voice note. A speech-to-text service turns it into text for the analysis; the audio itself isn't saved.",
        buttonPositive: 'Allow',
        buttonNegative: 'Not now',
      },
    );
    if (status === PermissionsAndroid.RESULTS.GRANTED) return 'granted';
    if (status === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) return 'blocked';
    return 'denied';
  };

  const startVoiceRecording = useCallback(async () => {
    const permission = await requestMicPermission();
    if (permission === 'blocked') {
      Alert.alert(
        'Microphone access is off',
        'To use voice analysis, allow microphone access for Health Peek in your phone settings.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Open settings', onPress: () => Linking.openSettings().catch(() => {}) },
        ],
      );
      return;
    }
    if (permission !== 'granted') {
      Alert.alert('Microphone needed', 'Voice analysis needs microphone access. You can still type your message in the Text tab.');
      return;
    }
    setError(null);
    setResult(null);
    try {
      await audioRecorderPlayer.startRecorder();
      recordingRef.current = true;
      audioRecorderPlayer.addRecordBackListener((e) => {
        const secs = Math.floor(e.currentPosition / 1000);
        const mins = Math.floor(secs / 60);
        const remSecs = secs % 60;
        setRecordDuration(
          `${String(mins).padStart(2, '0')}:${String(remSecs).padStart(2, '0')}`,
        );
      });
      setIsRecording(true);
    } catch (err) {
      recordingRef.current = false;
      setError('Could not start recording. Make sure no other app is using the microphone and try again.');
    }
  }, [audioRecorderPlayer]);

  const stopAndAnalyzeVoice = useCallback(async () => {
    let filePath;
    try {
      filePath = await audioRecorderPlayer.stopRecorder();
    } catch {
      // MediaRecorder throws when stopped right after starting (no audio captured)
      filePath = null;
    } finally {
      recordingRef.current = false;
      audioRecorderPlayer.removeRecordBackListener();
      setIsRecording(false);
      setRecordDuration('00:00');
    }
    if (!filePath) {
      setError('That recording was too short. Hold on a little longer and speak clearly.');
      return;
    }

    setVoiceProcessing(true);
    setError(null);
    try {
      const data = await voiceService.analyzeAudio(filePath);
      if (data?.text) {
        scrollToResult.current = true;
        setResult(data);
        addAnalysis(data.text, data);
      } else {
        // `message` explains why (e.g. no speech detected); there is nothing to analyse.
        setResult(null);
        setError(data?.message || "We couldn't hear any speech in that recording. Please try again.");
      }
    } catch (err) {
      if (err?.status === 503) setVoiceAvailable(false);
      if (!isUnauthorizedError(err)) setError(err.message || 'Voice analysis failed. Please try again.');
    } finally {
      setVoiceProcessing(false);
    }
  }, [audioRecorderPlayer, addAnalysis]);

  const handleAnalyze = useCallback(async () => {
    const trimmed = message.trim();
    if (!trimmed) {
      Alert.alert('Empty Message', 'Please enter a message to analyze.');
      return;
    }
    if (trimmed.length > 5000) {
      Alert.alert('Too Long', 'Message must be under 5000 characters.');
      return;
    }

    setLoading(true);
    setError(null);
    setResult(null);

    try {
      const data = await analysisService.analyzeMessage(trimmed);
      scrollToResult.current = true;
      setResult(data);
      addAnalysis(trimmed, data);
    } catch (err) {
      if (!isUnauthorizedError(err)) setError(err.message || 'Analysis failed. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [message, addAnalysis]);

  const handleClear = () => {
    setMessage('');
    setResult(null);
    setError(null);
  };

  const handleResultLayout = useCallback((e) => {
    if (!scrollToResult.current) return;
    scrollToResult.current = false;
    scrollRef.current?.scrollTo({ y: Math.max(0, e.nativeEvent.layout.y - SPACING.md), animated: true });
  }, []);

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {/* Header Banner */}
        <LinearGradient
          colors={GRADIENTS.primary}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={styles.headerBanner}
        >
          <View style={styles.headerLogoRow}>
            <View style={styles.headerLogoCircle}>
              <Image
                source={require('../../assets/logo.png')}
                style={styles.headerLogo}
                resizeMode="contain"
              />
            </View>
            <Text style={styles.headerTitle}>Health Peek</Text>
          </View>
          <Text style={styles.headerSubtitle}>Analyze sentiment & emotions from text or voice</Text>
        </LinearGradient>

        <ErrorBanner message={error} onDismiss={() => setError(null)} />

        {/* Mode Tabs */}
        <View style={styles.modeTabs}>
          <TouchableOpacity
            style={[styles.modeTab, mode === 'text' && styles.modeTabActive]}
            onPress={() => { setMode('text'); setResult(null); setError(null); }}
          >
            <MaterialIcons name="text-fields" size={18} color={mode === 'text' ? '#FFF' : COLORS.primary} />
            <Text style={[styles.modeTabText, mode === 'text' && styles.modeTabTextActive]}>Text</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.modeTab, mode === 'voice' && styles.modeTabActive]}
            onPress={() => { setMode('voice'); setResult(null); setError(null); }}
          >
            <MaterialIcons name="mic" size={18} color={mode === 'voice' ? '#FFF' : COLORS.primary} />
            <Text style={[styles.modeTabText, mode === 'voice' && styles.modeTabTextActive]}>Voice</Text>
          </TouchableOpacity>
        </View>

        {mode === 'text' ? (
          <>
            {/* Text Input Section */}
            <View style={styles.inputCard}>
              <Text style={styles.cardTitle}>Analyze a Message</Text>
              <Text style={styles.cardSubtitle}>
                Enter text to analyze its emotional tone and sentiment
              </Text>

              <TextInput
                style={styles.textArea}
                value={message}
                onChangeText={setMessage}
                placeholder="Type or paste a message here..."
                placeholderTextColor={COLORS.textLight}
                multiline
                numberOfLines={5}
                textAlignVertical="top"
                maxLength={5000}
              />

              <View style={styles.inputFooter}>
                <Text style={styles.charCount}>
                  {message.length}/5000
                </Text>
                <View style={styles.buttonRow}>
                  {(message || result) && (
                    <TouchableOpacity style={styles.clearBtn} onPress={handleClear}>
                      <Text style={styles.clearBtnText}>Clear</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity
                    onPress={handleAnalyze}
                    disabled={!message.trim() || loading}
                    activeOpacity={0.8}
                  >
                    <LinearGradient
                      colors={GRADIENTS.primaryButton}
                      start={{ x: 0, y: 0 }}
                      end={{ x: 1, y: 0 }}
                      style={[styles.analyzeBtn, (!message.trim() || loading) && styles.analyzeBtnDisabled]}
                    >
                      <MaterialIcons name="analytics" size={16} color="#FFF" style={styles.analyzeIcon} />
                      <Text style={styles.analyzeBtnText}>
                        {loading ? 'Analyzing...' : 'Analyze'}
                      </Text>
                    </LinearGradient>
                  </TouchableOpacity>
                </View>
              </View>
            </View>
          </>
        ) : (
          <>
            {/* Voice Analysis Section */}
            <View style={styles.inputCard}>
              <Text style={styles.cardTitle}>Voice Emotion Analysis</Text>
              <Text style={styles.cardSubtitle}>
                Record your voice to analyze emotions and sentiment
              </Text>

              {voiceAvailable === false ? (
                <View style={styles.voiceUnavailable}>
                  <MaterialIcons name="mic-off" size={36} color={COLORS.textLight} />
                  <Text style={styles.voiceUnavailableTitle}>Voice analysis is unavailable right now</Text>
                  <Text style={styles.voiceUnavailableText}>
                    You can still type or paste what you want to say in the Text tab.
                  </Text>
                  <TouchableOpacity style={styles.retryBtn} onPress={() => setVoiceAvailable(null)}>
                    <Text style={styles.retryBtnText}>Check again</Text>
                  </TouchableOpacity>
                </View>
              ) : (
              <View style={styles.voiceCenter}>
                {isRecording && (
                  <View style={styles.recordingIndicator}>
                    <View style={styles.recordingDot} />
                    <Text style={styles.recordingText}>Recording... {recordDuration}</Text>
                  </View>
                )}

                <TouchableOpacity
                  onPress={isRecording ? stopAndAnalyzeVoice : startVoiceRecording}
                  disabled={voiceProcessing || voiceAvailable === null}
                  activeOpacity={0.8}
                  style={styles.voiceRecordBtnOuter}
                  accessibilityRole="button"
                  accessibilityLabel={isRecording ? 'Stop recording and analyze' : 'Start recording'}
                >
                  <LinearGradient
                    colors={isRecording ? ['#ef4444', '#dc2626'] : GRADIENTS.primaryButton}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={styles.voiceRecordBtn}
                  >
                    <MaterialIcons
                      name={isRecording ? 'stop' : 'mic'}
                      size={40}
                      color="#FFF"
                    />
                  </LinearGradient>
                </TouchableOpacity>

                <Text style={styles.voiceHint}>
                  {voiceProcessing
                    ? 'Analyzing your voice...'
                    : isRecording
                    ? 'Tap to stop & analyze'
                    : 'Tap to start recording'}
                </Text>

                {voiceProcessing && (
                  <ActivityIndicator size="large" color={COLORS.primary} style={styles.voiceSpinner} />
                )}
              </View>
              )}
            </View>

          </>
        )}

        {/* Result (with the transcription for voice) */}
        {result && (
          <View onLayout={handleResultLayout}>
            {mode === 'voice' && result.text ? (
              <View style={styles.transcriptionCard}>
                <Text style={styles.transcriptionLabel}>Transcription</Text>
                <Text style={styles.transcriptionText}>"{result.text}"</Text>
              </View>
            ) : null}
            <AnalysisResultCard result={result} />
          </View>
        )}

        {/* Quick Actions */}
        <View style={styles.quickActions}>
          <TouchableOpacity
            style={styles.quickBtn}
            onPress={() => navigation.navigate('ChatImport')}
          >
            <MaterialIcons name="folder-open" size={24} color={COLORS.primary} style={styles.quickIconStyle} />
            <Text style={styles.quickLabel}>Import Chat</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.quickBtn}
            onPress={() => navigation.navigate('AnalysisHistory')}
          >
            <MaterialIcons name="history" size={24} color={COLORS.primary} style={styles.quickIconStyle} />
            <Text style={styles.quickLabel}>History</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.quickBtn}
            onPress={() => navigation.navigate('ChatHistory')}
          >
            <MaterialIcons name="chat-bubble-outline" size={24} color={COLORS.primary} style={styles.quickIconStyle} />
            <Text style={styles.quickLabel}>Chat History</Text>
          </TouchableOpacity>
        </View>

      </ScrollView>

      <LoadingOverlay visible={loading} message="Analyzing message..." />
      <LoadingOverlay visible={voiceProcessing} message="Analyzing voice emotions..." />
    </KeyboardAvoidingView>
  );
}

const makeStyles = (COLORS, GRADIENTS) => StyleSheet.create({
  container: { flex: 1, backgroundColor: COLORS.background },
  scroll: { flex: 1 },
  scrollContent: { padding: SPACING.lg, paddingBottom: SPACING.xxxl },
  headerBanner: {
    borderRadius: RADIUS.xl,
    padding: SPACING.xl,
    marginBottom: SPACING.lg,
    alignItems: 'center',
  },
  headerLogoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 4,
  },
  headerLogoCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.2)',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 10,
  },
  headerLogo: {
    width: 28,
    height: 28,
  },
  headerTitle: {
    ...FONTS.bold,
    fontSize: 22,
    color: '#FFFFFF',
    letterSpacing: 0.5,
  },
  headerSubtitle: {
    ...FONTS.regular,
    fontSize: FONTS.sizes.sm,
    color: 'rgba(255,255,255,0.8)',
  },
  inputCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.xl,
    padding: SPACING.xl,
    ...SHADOWS.medium,
  },
  cardTitle: {
    ...FONTS.bold,
    fontSize: FONTS.sizes.xl,
    color: COLORS.text,
    marginBottom: SPACING.xs,
  },
  cardSubtitle: {
    ...FONTS.regular,
    fontSize: FONTS.sizes.md,
    color: COLORS.textSecondary,
    marginBottom: SPACING.lg,
  },
  textArea: {
    backgroundColor: COLORS.background,
    borderRadius: RADIUS.md,
    padding: SPACING.lg,
    fontSize: FONTS.sizes.lg,
    color: COLORS.text,
    minHeight: 130,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    lineHeight: 24,
  },
  inputFooter: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: SPACING.md,
  },
  charCount: {
    ...FONTS.regular,
    fontSize: FONTS.sizes.sm,
    color: COLORS.textLight,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  clearBtn: {
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.md,
    borderWidth: 1.5,
    borderColor: COLORS.border,
  },
  clearBtnText: {
    ...FONTS.medium,
    fontSize: FONTS.sizes.md,
    color: COLORS.textSecondary,
  },
  analyzeBtn: {
    paddingHorizontal: SPACING.xxl,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.md,
    flexDirection: 'row',
    alignItems: 'center',
    ...SHADOWS.glow,
  },
  analyzeBtnDisabled: { opacity: 0.5 },
  analyzeBtnText: {
    ...FONTS.bold,
    fontSize: FONTS.sizes.md,
    color: '#FFFFFF',
  },
  quickActions: {
    flexDirection: 'row',
    gap: SPACING.md,
    marginTop: SPACING.lg,
  },
  quickBtn: {
    flex: 1,
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    alignItems: 'center',
    ...SHADOWS.medium,
    borderTopWidth: 3,
    borderTopColor: COLORS.primary + '30',
  },
  quickIconStyle: { marginBottom: SPACING.sm },
  quickLabel: {
    ...FONTS.semiBold,
    fontSize: FONTS.sizes.sm,
    color: COLORS.text,
  },
  modeTabs: {
    flexDirection: 'row',
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: 4,
    marginBottom: SPACING.lg,
    ...SHADOWS.small,
  },
  modeTab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.md,
    gap: 6,
  },
  modeTabActive: {
    backgroundColor: COLORS.primary,
  },
  modeTabText: {
    ...FONTS.semiBold,
    fontSize: FONTS.sizes.md,
    color: COLORS.primary,
  },
  modeTabTextActive: {
    color: '#FFFFFF',
  },
  voiceCenter: {
    alignItems: 'center',
    paddingVertical: SPACING.xl,
  },
  voiceRecordBtnOuter: {
    marginVertical: SPACING.lg,
  },
  voiceRecordBtn: {
    width: 100,
    height: 100,
    borderRadius: 50,
    alignItems: 'center',
    justifyContent: 'center',
    ...SHADOWS.glow,
  },
  voiceHint: {
    ...FONTS.medium,
    fontSize: FONTS.sizes.md,
    color: COLORS.textSecondary,
    marginTop: SPACING.sm,
  },
  recordingIndicator: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fef2f2',
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.full,
    gap: 8,
  },
  recordingDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: '#ef4444',
  },
  recordingText: {
    ...FONTS.semiBold,
    fontSize: FONTS.sizes.md,
    color: '#dc2626',
  },
  transcriptionCard: {
    backgroundColor: COLORS.surface,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    marginTop: SPACING.md,
    ...SHADOWS.small,
    borderLeftWidth: 3,
    borderLeftColor: COLORS.primary,
  },
  transcriptionLabel: {
    ...FONTS.semiBold,
    fontSize: FONTS.sizes.sm,
    color: COLORS.textSecondary,
    marginBottom: SPACING.xs,
  },
  voiceSpinner: { marginTop: SPACING.md },
  analyzeIcon: { marginRight: 6 },
  voiceUnavailable: { alignItems: 'center', paddingVertical: SPACING.xl, gap: SPACING.sm },
  voiceUnavailableTitle: { ...FONTS.semiBold, fontSize: FONTS.sizes.md, color: COLORS.text, textAlign: 'center' },
  voiceUnavailableText: { ...FONTS.regular, fontSize: FONTS.sizes.sm, color: COLORS.textSecondary, textAlign: 'center', lineHeight: 20 },
  retryBtn: {
    marginTop: SPACING.sm,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.full,
    borderWidth: 1,
    borderColor: COLORS.primary,
  },
  retryBtnText: { ...FONTS.semiBold, fontSize: FONTS.sizes.sm, color: COLORS.primary },
  transcriptionText: {
    ...FONTS.regular,
    fontSize: FONTS.sizes.lg,
    color: COLORS.text,
    fontStyle: 'italic',
    lineHeight: 24,
  },
});
