import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Platform,
  ScrollView,
  ActivityIndicator,
  Alert,
  Image,
  StatusBar,
  Animated,
  useWindowDimensions,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import MaterialIcons from 'react-native-vector-icons/MaterialIcons';
import { useAuth } from '../../context/AuthContext';
import { KeyboardAvoider } from '../../components/CommonComponents';
import { FONTS, SPACING, RADIUS, SHADOWS } from '../../theme';
import { useTheme } from '../../context/ThemeContext';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Below this window height (small phones, any phone in landscape) the branding shrinks so the form starts on screen
const COMPACT_HEIGHT = 700;

export default function AuthScreen() {
  const { colors: COLORS, gradients: GRADIENTS } = useTheme();
  const styles = React.useMemo(() => makeStyles(COLORS, GRADIENTS), [COLORS, GRADIENTS]);
  const { login, register } = useAuth();
  const { height: windowHeight } = useWindowDimensions();
  const compact = windowHeight < COMPACT_HEIGHT;
  const [isLogin, setIsLogin] = useState(true);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [loading, setLoading] = useState(false);
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(30)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim, { toValue: 1, duration: 700, useNativeDriver: true }),
      Animated.timing(slideAnim, { toValue: 0, duration: 700, useNativeDriver: true }),
    ]).start();
  }, [fadeAnim, slideAnim]);

  const handleSubmit = async () => {
    if (loading) return;
    if (!email.trim() || !password) {
      Alert.alert('Missing details', 'Please enter your email and password.');
      return;
    }
    if (!EMAIL_PATTERN.test(email.trim())) {
      Alert.alert('Check your email', 'Please enter a valid email address, like name@example.com.');
      return;
    }
    if (!isLogin && !name.trim()) {
      Alert.alert('Missing name', 'Please enter your name.');
      return;
    }
    if (!isLogin && password.length < 6) {
      Alert.alert('Password too short', 'Your password must be at least 6 characters.');
      return;
    }

    setLoading(true);
    try {
      if (isLogin) {
        await login(email.trim(), password);
      } else {
        await register(email.trim(), password, name.trim());
      }
    } catch (error) {
      Alert.alert(
        isLogin ? "Couldn't sign in" : "Couldn't create your account",
        error.message || 'Please try again.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor={COLORS.darkBg} />
      <KeyboardAvoider style={styles.flex1}>
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          bounces={false}
        >
          {/* Dark Branding Panel */}
          <LinearGradient
            colors={[COLORS.darkBg, '#1a1f3a', COLORS.darkCard]}
            style={[styles.brandingPanel, compact && styles.brandingPanelCompact]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
          >
            {/* Decorative orbs */}
            <View style={[styles.orb, styles.orbPurple]} />
            <View style={[styles.orb, styles.orbCyan]} />
            <View style={[styles.orb, styles.orbGreen]} />

            <View style={[styles.logoContainer, compact && styles.logoContainerCompact]}>
              <View style={[styles.logoGlow, compact && styles.logoGlowCompact]} />
              <Image
                source={require('../../assets/logo.png')}
                style={[styles.logo, compact && styles.logoCompact]}
                resizeMode="contain"
              />
            </View>
            <Text style={[styles.appName, compact && styles.appNameCompact]}>Health Peek</Text>
            <Text style={[styles.tagline, compact && styles.taglineCompact]}>
              {compact ? 'AI-Powered Mental Health Chat Analyzer' : 'AI-Powered Mental Health\nChat Analyzer'}
            </Text>

            {/* Feature highlights (left out on short screens) */}
            {!compact && (
              <Animated.View style={[styles.features, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
                <View style={styles.featureRow}>
                  <LinearGradient
                    colors={['#8B5CF6', '#A78BFA']}
                    style={styles.featureDot}
                  />
                  <Text style={styles.featureText}>Sentiment & Emotion Analysis</Text>
                </View>
                <View style={styles.featureRow}>
                  <LinearGradient
                    colors={['#06B6D4', '#22D3EE']}
                    style={styles.featureDot}
                  />
                  <Text style={styles.featureText}>Mental Wellbeing Tracking</Text>
                </View>
                <View style={styles.featureRow}>
                  <LinearGradient
                    colors={['#10B981', '#34D399']}
                    style={styles.featureDot}
                  />
                  <Text style={styles.featureText}>Personalized Recommendations</Text>
                </View>
              </Animated.View>
            )}
          </LinearGradient>

          {/* White Form Panel */}
          <View style={styles.formPanel}>
            <Text style={styles.welcomeTitle}>
              {isLogin ? 'Welcome Back' : 'Create Account'}
            </Text>
            <Text style={styles.welcomeSubtitle}>
              {isLogin
                ? 'Sign in to continue your wellness journey'
                : 'Start your mental wellness journey today'}
            </Text>

            {/* Tab Switcher */}
            <View style={styles.tabContainer}>
              <TouchableOpacity
                style={[styles.tab, isLogin && styles.activeTab]}
                onPress={() => setIsLogin(true)}
              >
                <Text style={[styles.tabText, isLogin && styles.activeTabText]}>
                  Sign In
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.tab, !isLogin && styles.activeTab]}
                onPress={() => setIsLogin(false)}
              >
                <Text style={[styles.tabText, !isLogin && styles.activeTabText]}>
                  Sign Up
                </Text>
              </TouchableOpacity>
            </View>

            {/* Name Field (Register Only) */}
            {!isLogin && (
              <View style={styles.inputGroup}>
                <Text style={styles.label}>Full Name</Text>
                <View style={styles.inputWrapper}>
                  <MaterialIcons name="person-outline" size={18} color={COLORS.textLight} style={styles.inputIcon} />
                  <TextInput
                    style={styles.input}
                    value={name}
                    onChangeText={setName}
                    placeholder="Enter your name"
                    placeholderTextColor={COLORS.textLight}
                    autoCapitalize="words"
                    autoComplete="name"
                    textContentType="name"
                    maxLength={100}
                    returnKeyType="next"
                  />
                </View>
              </View>
            )}

            {/* Email */}
            <View style={styles.inputGroup}>
              <Text style={styles.label}>Email</Text>
              <View style={styles.inputWrapper}>
                <MaterialIcons name="email" size={18} color={COLORS.textLight} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  value={email}
                  onChangeText={setEmail}
                  placeholder="you@example.com"
                  placeholderTextColor={COLORS.textLight}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="email"
                  textContentType="emailAddress"
                  maxLength={254}
                  returnKeyType="next"
                />
              </View>
            </View>

            {/* Password */}
            <View style={styles.inputGroup}>
              <Text style={styles.label}>Password</Text>
              <View style={styles.inputWrapper}>
                <MaterialIcons name="lock-outline" size={18} color={COLORS.textLight} style={styles.inputIcon} />
                <TextInput
                  style={styles.input}
                  value={password}
                  onChangeText={setPassword}
                  placeholder={isLogin ? 'Your password' : 'At least 6 characters'}
                  placeholderTextColor={COLORS.textLight}
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete={isLogin ? 'password' : 'new-password'}
                  textContentType={isLogin ? 'password' : 'newPassword'}
                  maxLength={128}
                  returnKeyType="go"
                  onSubmitEditing={handleSubmit}
                />
              </View>
            </View>

            {/* Submit Button */}
            <TouchableOpacity
              onPress={handleSubmit}
              disabled={loading}
              activeOpacity={0.8}
              style={{ marginTop: SPACING.sm }}
            >
              <LinearGradient
                colors={GRADIENTS.primaryButton}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 0 }}
                style={styles.submitButton}
              >
                {loading ? (
                  <ActivityIndicator color="#FFF" />
                ) : (
                  <Text style={styles.submitButtonText}>
                    {isLogin ? 'Sign In' : 'Create Account'}
                  </Text>
                )}
              </LinearGradient>
            </TouchableOpacity>

            {/* Switch Prompt */}
            <TouchableOpacity
              style={styles.switchPrompt}
              onPress={() => setIsLogin(!isLogin)}
            >
              <Text style={styles.switchText}>
                {isLogin ? "Don't have an account? " : 'Already have an account? '}
                <Text style={styles.switchLink}>
                  {isLogin ? 'Sign Up' : 'Sign In'}
                </Text>
              </Text>
            </TouchableOpacity>

            <View style={styles.privacyRow}>
              <MaterialIcons name="security" size={14} color={COLORS.textLight} style={styles.privacyIcon} />
              <Text style={styles.privacyNote}>
                Encrypted in transit and stored securely on our server. Only you can see your analyses.
              </Text>
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoider>
    </View>
  );
}

const makeStyles = (COLORS, GRADIENTS) => StyleSheet.create({
  flex1: { flex: 1 },
  privacyIcon: { marginRight: 6 },
  container: {
    flex: 1,
    backgroundColor: COLORS.darkBg,
  },
  scrollContent: {
    flexGrow: 1,
    paddingBottom: Platform.OS === 'android' ? 24 : 0,
  },
  brandingPanel: {
    paddingTop: Platform.OS === 'ios' ? 60 : 50,
    paddingBottom: 40,
    paddingHorizontal: SPACING.xxl,
    alignItems: 'center',
    overflow: 'hidden',
    position: 'relative',
  },
  orb: {
    position: 'absolute',
    borderRadius: 999,
    opacity: 0.15,
  },
  orbPurple: {
    width: 200,
    height: 200,
    backgroundColor: COLORS.primary,
    top: -40,
    right: -60,
  },
  orbCyan: {
    width: 150,
    height: 150,
    backgroundColor: COLORS.secondary,
    bottom: 20,
    left: -40,
  },
  orbGreen: {
    width: 100,
    height: 100,
    backgroundColor: COLORS.accent,
    top: 60,
    left: 30,
  },
  brandingPanelCompact: {
    paddingTop: Platform.OS === 'ios' ? 44 : 24,
    paddingBottom: SPACING.xxl,
  },
  logoContainerCompact: {
    width: 64,
    height: 64,
    borderRadius: 32,
    marginBottom: SPACING.sm,
  },
  logoGlowCompact: {
    width: 80,
    height: 80,
    borderRadius: 40,
  },
  logoCompact: {
    width: 38,
    height: 38,
  },
  appNameCompact: {
    fontSize: 26,
  },
  taglineCompact: {
    marginBottom: 0,
  },
  logoContainer: {
    width: 96,
    height: 96,
    borderRadius: 48,
    backgroundColor: 'rgba(139, 92, 246, 0.15)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: SPACING.lg,
    borderWidth: 2,
    borderColor: 'rgba(139, 92, 246, 0.25)',
  },
  logoGlow: {
    position: 'absolute',
    width: 120,
    height: 120,
    borderRadius: 60,
    backgroundColor: 'rgba(139, 92, 246, 0.08)',
  },
  logo: {
    width: 56,
    height: 56,
  },
  appName: {
    fontSize: 32,
    ...FONTS.bold,
    color: '#FFFFFF',
    marginBottom: SPACING.xs,
    letterSpacing: 1,
  },
  tagline: {
    fontSize: FONTS.sizes.md,
    color: 'rgba(255,255,255,0.6)',
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: SPACING.xxl,
    letterSpacing: 0.3,
  },
  features: {
    alignSelf: 'stretch',
    gap: SPACING.sm,
  },
  featureRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  featureDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  featureText: {
    color: 'rgba(255,255,255,0.75)',
    fontSize: FONTS.sizes.sm,
    ...FONTS.medium,
    letterSpacing: 0.2,
  },
  formPanel: {
    flex: 1,
    backgroundColor: COLORS.surface,
    borderTopLeftRadius: RADIUS.xxl,
    borderTopRightRadius: RADIUS.xxl,
    paddingHorizontal: SPACING.xxl,
    paddingTop: SPACING.xxl,
    paddingBottom: SPACING.xxxl,
    marginTop: -SPACING.md,
  },
  welcomeTitle: {
    fontSize: FONTS.sizes.xxl,
    ...FONTS.bold,
    color: COLORS.text,
    marginBottom: SPACING.xs,
  },
  welcomeSubtitle: {
    fontSize: FONTS.sizes.md,
    color: COLORS.textSecondary,
    marginBottom: SPACING.xl,
    lineHeight: 20,
  },
  tabContainer: {
    flexDirection: 'row',
    backgroundColor: COLORS.background,
    borderRadius: RADIUS.md,
    padding: SPACING.xs,
    marginBottom: SPACING.xl,
  },
  tab: {
    flex: 1,
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.sm,
    alignItems: 'center',
  },
  activeTab: {
    backgroundColor: COLORS.primary,
    ...SHADOWS.glow,
  },
  tabText: {
    ...FONTS.semiBold,
    fontSize: FONTS.sizes.md,
    color: COLORS.textSecondary,
  },
  activeTabText: {
    color: COLORS.textOnPrimary,
  },
  inputGroup: {
    marginBottom: SPACING.lg,
  },
  label: {
    ...FONTS.medium,
    fontSize: FONTS.sizes.sm,
    color: COLORS.textSecondary,
    marginBottom: SPACING.xs,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: COLORS.background,
    borderRadius: RADIUS.md,
    borderWidth: 1.5,
    borderColor: COLORS.border,
  },
  inputIcon: {
    marginLeft: SPACING.lg,
  },
  input: {
    flex: 1,
    paddingHorizontal: SPACING.md,
    paddingVertical: Platform.OS === 'ios' ? SPACING.lg : SPACING.md,
    fontSize: FONTS.sizes.lg,
    color: COLORS.text,
  },
  submitButton: {
    borderRadius: RADIUS.md,
    paddingVertical: SPACING.lg,
    alignItems: 'center',
    ...SHADOWS.glow,
  },
  submitButtonText: {
    ...FONTS.bold,
    fontSize: FONTS.sizes.lg,
    color: '#FFFFFF',
    letterSpacing: 0.5,
  },
  switchPrompt: {
    marginTop: SPACING.xl,
    alignItems: 'center',
  },
  switchText: {
    fontSize: FONTS.sizes.md,
    color: COLORS.textSecondary,
  },
  switchLink: {
    color: COLORS.primary,
    ...FONTS.bold,
  },
  privacyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: SPACING.xl,
  },
  privacyNote: {
    color: COLORS.textLight,
    fontSize: FONTS.sizes.sm,
  },
});
