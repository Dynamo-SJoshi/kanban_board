import { useState } from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import CheckCircle2 from 'lucide-react-native/icons/check-circle-2'
import Eye from 'lucide-react-native/icons/eye'
import EyeOff from 'lucide-react-native/icons/eye-off'
import KeyRound from 'lucide-react-native/icons/key-round'
import Lock from 'lucide-react-native/icons/lock'
import LockKeyhole from 'lucide-react-native/icons/lock-keyhole'
import Mail from 'lucide-react-native/icons/mail'
import Svg, { Path } from 'react-native-svg'
import * as WebBrowser from 'expo-web-browser'
import type { Provider } from '@supabase/supabase-js'
import { supabase } from '../lib/supabase'
import { getFriendlyAuthError } from '../lib/authErrors'
import {
  completeAuthSessionFromUrl,
  OAUTH_REDIRECT_URL,
} from '../lib/oauthCallback'
import type { ThemeColors } from '../theme'

WebBrowser.maybeCompleteAuthSession()

type AuthMode = 'signin' | 'signup' | 'forgot'

type AuthScreenProps = {
  theme: ThemeColors
  isRecoveryMode?: boolean
  onRecoveryComplete?: () => void
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function GitHubIcon({ color }: { color: string }) {
  return (
    <Svg width={16} height={16} viewBox="0 0 24 24" fill={color}>
      <Path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z"
      />
    </Svg>
  )
}

function GoogleIcon() {
  return (
    <Svg width={16} height={16} viewBox="0 0 24 24">
      <Path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
        fill="#4285F4"
      />
      <Path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        fill="#34A853"
      />
      <Path
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        fill="#FBBC05"
      />
      <Path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        fill="#EA4335"
      />
    </Svg>
  )
}

export function AuthScreen({
  theme,
  isRecoveryMode = false,
  onRecoveryComplete,
}: AuthScreenProps) {
  const [authMode, setAuthMode] = useState<AuthMode>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  async function handlePasswordAuth() {
    if (isSubmitting) return
    setMessage('')
    setError('')

    const normalizedEmail = email.trim().toLowerCase()
    if (!EMAIL_PATTERN.test(normalizedEmail)) {
      setError('Enter a valid email address.')
      return
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters.')
      return
    }

    setIsSubmitting(true)
    setShowPassword(false)

    try {
      const result =
        authMode === 'signin'
          ? await supabase.auth.signInWithPassword({ email: normalizedEmail, password })
          : await supabase.auth.signUp({
              email: normalizedEmail,
              password,
              options: { emailRedirectTo: OAUTH_REDIRECT_URL },
            })

      if (result.error) {
        setError(getFriendlyAuthError(result.error, authMode === 'signin' ? 'signin' : 'signup'))
        return
      }

      setMessage(
        authMode === 'signin'
          ? 'Signed in successfully.'
          : 'Account created. If confirmation is enabled, open the link on this phone.',
      )
    } catch (err) {
      setError(getFriendlyAuthError(err, authMode === 'signin' ? 'signin' : 'signup'))
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleForgotPassword() {
    if (isSubmitting) return
    setMessage('')
    setError('')

    const normalizedEmail = email.trim().toLowerCase()
    if (!EMAIL_PATTERN.test(normalizedEmail)) {
      setError('Enter a valid email address to reset your password.')
      return
    }

    setIsSubmitting(true)
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(
        normalizedEmail,
        { redirectTo: OAUTH_REDIRECT_URL },
      )
      if (resetError) {
        setError(getFriendlyAuthError(resetError, 'forgot'))
        return
      }
      // Always show a generic message so account existence cannot be enumerated.
      setMessage('If an account exists for that email, a reset link has been sent. Open it on this phone.')
    } catch (err) {
      setError(getFriendlyAuthError(err, 'forgot'))
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleUpdatePassword() {
    if (isSubmitting) return
    setMessage('')
    setError('')

    if (password.length < 6) {
      setError('New password must be at least 6 characters.')
      return
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.')
      return
    }

    setIsSubmitting(true)
    setShowPassword(false)
    try {
      const { error: updateError } = await supabase.auth.updateUser({ password })
      if (updateError) {
        setError(getFriendlyAuthError(updateError, 'reset'))
        return
      }
      setPassword('')
      setConfirmPassword('')
      setMessage('Password updated successfully!')
      onRecoveryComplete?.()
    } catch (err) {
      setError(getFriendlyAuthError(err, 'reset'))
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleMagicLink() {
    if (isSubmitting) return
    setMessage('')
    setError('')

    const normalizedEmail = email.trim().toLowerCase()
    if (!EMAIL_PATTERN.test(normalizedEmail)) {
      setError('Enter a valid email before requesting a magic link.')
      return
    }

    setIsSubmitting(true)
    try {
      const { error: magicLinkError } = await supabase.auth.signInWithOtp({
        email: normalizedEmail,
        options: { emailRedirectTo: OAUTH_REDIRECT_URL },
      })

      if (magicLinkError) {
        setError(getFriendlyAuthError(magicLinkError, 'magiclink'))
        return
      }

      setMessage('If an account exists for that email, a sign-in link has been sent. Open it on this phone.')
    } catch (err) {
      setError(getFriendlyAuthError(err, 'magiclink'))
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleSocialLogin(provider: Provider) {
    if (isSubmitting) return
    setMessage('')
    setError('')
    setIsSubmitting(true)

    try {
      const { data, error: oauthError } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: OAUTH_REDIRECT_URL,
          skipBrowserRedirect: true,
        },
      })

      if (oauthError) {
        setError(getFriendlyAuthError(oauthError, 'oauth'))
        return
      }

      if (!data?.url) {
        setError(getFriendlyAuthError(new Error('Missing authorization URL'), 'oauth'))
        return
      }

      const result = await WebBrowser.openAuthSessionAsync(data.url, OAUTH_REDIRECT_URL)
      if (result.type === 'success' && result.url) {
        const outcome = await completeAuthSessionFromUrl(result.url)
        if (outcome.error) {
          setError(getFriendlyAuthError(outcome.error, 'oauth'))
          return
        }
        if (!outcome.handled) {
          setError(getFriendlyAuthError(new Error('Incomplete OAuth callback'), 'oauth'))
        }
      }
      // If user dismissed/cancelled the browser sheet, leave screen calm without an error.
    } catch (err) {
      setError(getFriendlyAuthError(err, 'oauth'))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.bgTop }]}>
      {/* Decorative soft glows matching v1 AuthScreen */}
      <View
        pointerEvents="none"
        style={[styles.glow, styles.glowCyan, { backgroundColor: theme.cyanGlow }]}
      />
      <View
        pointerEvents="none"
        style={[styles.glow, styles.glowViolet, { backgroundColor: theme.violetGlow }]}
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Brand Header */}
          <View style={styles.brandSection}>
            <Text style={[styles.eyebrow, { color: theme.accentText }]}>
              KANBAN WORKSPACE
            </Text>
            <Text style={[styles.title, { color: theme.textTitle }]}>
              Northstar Board
            </Text>
            <Text style={[styles.subtitle, { color: theme.textMuted }]}>
              Sign in to keep your lanes, cards, classifications, and Supabase data tied to your account.
            </Text>

            {/* Tilted floating preview cards from v1 */}
            <View style={styles.previewWrap}>
              <View
                style={[
                  styles.previewCardBack,
                  {
                    backgroundColor: theme.isDark
                      ? 'rgba(30, 41, 59, 0.55)'
                      : 'rgba(255, 255, 255, 0.6)',
                    borderColor: theme.columnBorder,
                  },
                ]}
              >
                <View
                  style={[
                    styles.previewPill,
                    { backgroundColor: theme.isDark ? 'rgba(22, 78, 99, 0.6)' : '#cffafe' },
                  ]}
                >
                  <Text
                    style={[
                      styles.previewPillText,
                      { color: theme.isDark ? '#22d3ee' : '#0e7490' },
                    ]}
                  >
                    DESIGN
                  </Text>
                </View>
                <View
                  style={[
                    styles.previewBar,
                    { width: '75%', backgroundColor: theme.isDark ? '#334155' : '#e2e8f0' },
                  ]}
                />
                <View
                  style={[
                    styles.previewBarThin,
                    { width: '52%', backgroundColor: theme.isDark ? '#1e293b' : '#f1f5f9' },
                  ]}
                />
              </View>

              <View
                style={[
                  styles.previewCardFront,
                  {
                    backgroundColor: theme.isDark
                      ? 'rgba(30, 41, 59, 0.85)'
                      : 'rgba(255, 255, 255, 0.86)',
                    borderColor: theme.isDark
                      ? 'rgba(71, 85, 105, 0.7)'
                      : 'rgba(255, 255, 255, 0.9)',
                  },
                ]}
              >
                <View
                  style={[
                    styles.previewPill,
                    { backgroundColor: theme.isDark ? 'rgba(76, 29, 149, 0.55)' : '#ede9fe' },
                  ]}
                >
                  <Text
                    style={[
                      styles.previewPillText,
                      { color: theme.isDark ? '#c4b5fd' : '#6d28d9' },
                    ]}
                  >
                    BUILD
                  </Text>
                </View>
                <View
                  style={[
                    styles.previewBar,
                    { width: '96%', backgroundColor: theme.isDark ? '#475569' : '#cbd5e1' },
                  ]}
                />
                <View
                  style={[
                    styles.previewBarThin,
                    { width: '66%', backgroundColor: theme.isDark ? '#334155' : '#e2e8f0' },
                  ]}
                />
                <View style={styles.previewFooter}>
                  <View style={styles.avatarStack}>
                    <View
                      style={[
                        styles.miniAvatar,
                        { backgroundColor: '#34d399', borderColor: theme.cardBg },
                      ]}
                    />
                    <View
                      style={[
                        styles.miniAvatar,
                        styles.miniAvatarOverlap,
                        { backgroundColor: '#fbbf24', borderColor: theme.cardBg },
                      ]}
                    />
                  </View>
                  <CheckCircle2 size={16} color="#10b981" />
                </View>
              </View>
            </View>
          </View>

          {/* Auth Card */}
          <View
            style={[
              styles.card,
              {
                backgroundColor: theme.headerBg,
                borderColor: theme.headerBorder,
              },
            ]}
          >
            <View style={styles.cardHeader}>
              <View>
                <Text style={[styles.eyebrow, { color: theme.accentText }]}>
                  {isRecoveryMode
                    ? 'SECURITY'
                    : authMode === 'forgot'
                    ? 'PASSWORD RESET'
                    : 'ACCOUNT'}
                </Text>
                <Text style={[styles.cardTitle, { color: theme.textTitle }]}>
                  {isRecoveryMode
                    ? 'Set new password'
                    : authMode === 'forgot'
                    ? 'Forgot password'
                    : authMode === 'signin'
                    ? 'Welcome back'
                    : 'Create account'}
                </Text>
              </View>
              <View style={[styles.lockBadge, { backgroundColor: theme.accentSoft }]}>
                <LockKeyhole size={20} color={theme.accentText} />
              </View>
            </View>

            {isRecoveryMode ? (
              <>
                <View style={styles.field}>
                  <Text style={[styles.label, { color: theme.textMuted }]}>NEW PASSWORD</Text>
                  <View
                    style={[
                      styles.inputWrap,
                      {
                        backgroundColor: theme.surface,
                        borderColor: theme.surfaceBorder,
                      },
                    ]}
                  >
                    <Lock size={16} color={theme.textSubtle} />
                    <TextInput
                      value={password}
                      onChangeText={setPassword}
                      placeholder="At least 6 characters"
                      placeholderTextColor={theme.textSubtle}
                      secureTextEntry={!showPassword}
                      autoCapitalize="none"
                      autoCorrect={false}
                      style={[styles.input, { color: theme.textTitle }]}
                    />
                    <Pressable
                      onPress={() => setShowPassword((prev) => !prev)}
                      hitSlop={10}
                      style={styles.eyeBtn}
                    >
                      {showPassword ? (
                        <EyeOff size={16} color={theme.textSubtle} />
                      ) : (
                        <Eye size={16} color={theme.textSubtle} />
                      )}
                    </Pressable>
                  </View>
                </View>

                <View style={styles.field}>
                  <Text style={[styles.label, { color: theme.textMuted }]}>
                    CONFIRM PASSWORD
                  </Text>
                  <View
                    style={[
                      styles.inputWrap,
                      {
                        backgroundColor: theme.surface,
                        borderColor: theme.surfaceBorder,
                      },
                    ]}
                  >
                    <Lock size={16} color={theme.textSubtle} />
                    <TextInput
                      value={confirmPassword}
                      onChangeText={setConfirmPassword}
                      placeholder="Re-enter new password"
                      placeholderTextColor={theme.textSubtle}
                      secureTextEntry={!showPassword}
                      autoCapitalize="none"
                      autoCorrect={false}
                      onSubmitEditing={handleUpdatePassword}
                      style={[styles.input, { color: theme.textTitle }]}
                    />
                  </View>
                </View>

                <Pressable
                  onPress={handleUpdatePassword}
                  disabled={isSubmitting}
                  style={({ pressed }) => [
                    styles.primaryBtn,
                    {
                      backgroundColor: theme.primaryBtnBg,
                      opacity: isSubmitting ? 0.7 : pressed ? 0.88 : 1,
                    },
                  ]}
                >
                  {isSubmitting ? (
                    <ActivityIndicator size="small" color={theme.primaryBtnText} />
                  ) : (
                    <KeyRound size={16} color={theme.primaryBtnText} />
                  )}
                  <Text style={[styles.primaryBtnText, { color: theme.primaryBtnText }]}>
                    Update password
                  </Text>
                </Pressable>
              </>
            ) : authMode === 'forgot' ? (
              <>
                <Text style={[styles.helperText, { color: theme.textMuted }]}>
                  Enter your account email and we will send you a link to set a new password.
                </Text>

                <View style={styles.field}>
                  <Text style={[styles.label, { color: theme.textMuted }]}>EMAIL</Text>
                  <View
                    style={[
                      styles.inputWrap,
                      {
                        backgroundColor: theme.surface,
                        borderColor: theme.surfaceBorder,
                      },
                    ]}
                  >
                    <Mail size={16} color={theme.textSubtle} />
                    <TextInput
                      value={email}
                      onChangeText={setEmail}
                      placeholder="you@example.com"
                      placeholderTextColor={theme.textSubtle}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      textContentType="emailAddress"
                      onSubmitEditing={handleForgotPassword}
                      style={[styles.input, { color: theme.textTitle }]}
                    />
                  </View>
                </View>

                <Pressable
                  onPress={handleForgotPassword}
                  disabled={isSubmitting}
                  style={({ pressed }) => [
                    styles.primaryBtn,
                    {
                      backgroundColor: theme.primaryBtnBg,
                      opacity: isSubmitting ? 0.7 : pressed ? 0.88 : 1,
                    },
                  ]}
                >
                  {isSubmitting ? (
                    <ActivityIndicator size="small" color={theme.primaryBtnText} />
                  ) : (
                    <Mail size={16} color={theme.primaryBtnText} />
                  )}
                  <Text style={[styles.primaryBtnText, { color: theme.primaryBtnText }]}>
                    Send reset link
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => {
                    setAuthMode('signin')
                    setShowPassword(false)
                    setMessage('')
                    setError('')
                  }}
                  style={styles.backLinkBtn}
                >
                  <Text style={[styles.forgotLinkText, { color: theme.accentText }]}>
                    Back to sign in
                  </Text>
                </Pressable>
              </>
            ) : (
              <>
                {/* Sign in / Sign up tabs */}
                <View style={[styles.tabs, { backgroundColor: theme.surfaceMuted }]}>
                  {(['signin', 'signup'] as const).map((mode) => {
                    const active = authMode === mode
                    return (
                      <Pressable
                        key={mode}
                        onPress={() => {
                          setAuthMode(mode)
                          setShowPassword(false)
                          setMessage('')
                          setError('')
                        }}
                        style={[
                          styles.tab,
                          active && {
                            backgroundColor: theme.isDark ? '#334155' : '#ffffff',
                            shadowColor: '#0f172a',
                            shadowOpacity: 0.08,
                            shadowRadius: 6,
                            shadowOffset: { width: 0, height: 2 },
                            elevation: 2,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.tabText,
                            { color: active ? theme.textTitle : theme.textMuted },
                          ]}
                        >
                          {mode === 'signin' ? 'Sign in' : 'Sign up'}
                        </Text>
                      </Pressable>
                    )
                  })}
                </View>

                {/* Email Input */}
                <View style={styles.field}>
                  <Text style={[styles.label, { color: theme.textMuted }]}>EMAIL</Text>
                  <View
                    style={[
                      styles.inputWrap,
                      {
                        backgroundColor: theme.surface,
                        borderColor: theme.surfaceBorder,
                      },
                    ]}
                  >
                    <Mail size={16} color={theme.textSubtle} />
                    <TextInput
                      value={email}
                      onChangeText={setEmail}
                      placeholder="you@example.com"
                      placeholderTextColor={theme.textSubtle}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      textContentType="emailAddress"
                      style={[styles.input, { color: theme.textTitle }]}
                    />
                  </View>
                </View>

                {/* Password Input */}
                <View style={styles.field}>
                  <View style={styles.labelRow}>
                    <Text style={[styles.label, styles.labelNoMargin, { color: theme.textMuted }]}>
                      PASSWORD
                    </Text>
                    {authMode === 'signin' ? (
                      <Pressable
                        onPress={() => {
                          setAuthMode('forgot')
                          setShowPassword(false)
                          setMessage('')
                          setError('')
                        }}
                        hitSlop={8}
                      >
                        <Text style={[styles.forgotLinkText, { color: theme.accentText }]}>
                          Forgot password?
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                  <View
                    style={[
                      styles.inputWrap,
                      {
                        backgroundColor: theme.surface,
                        borderColor: theme.surfaceBorder,
                      },
                    ]}
                  >
                    <Lock size={16} color={theme.textSubtle} />
                    <TextInput
                      value={password}
                      onChangeText={setPassword}
                      placeholder="At least 6 characters"
                      placeholderTextColor={theme.textSubtle}
                      secureTextEntry={!showPassword}
                      autoCapitalize="none"
                      autoCorrect={false}
                      textContentType="password"
                      onSubmitEditing={handlePasswordAuth}
                      style={[styles.input, { color: theme.textTitle }]}
                    />
                    <Pressable
                      onPress={() => setShowPassword((prev) => !prev)}
                      hitSlop={10}
                      accessibilityLabel={showPassword ? 'Hide password' : 'Show password'}
                      style={styles.eyeBtn}
                    >
                      {showPassword ? (
                        <EyeOff size={16} color={theme.textSubtle} />
                      ) : (
                        <Eye size={16} color={theme.textSubtle} />
                      )}
                    </Pressable>
                  </View>
                </View>

                {/* Primary Submit Button */}
                <Pressable
                  onPress={handlePasswordAuth}
                  disabled={isSubmitting}
                  style={({ pressed }) => [
                    styles.primaryBtn,
                    {
                      backgroundColor: theme.primaryBtnBg,
                      opacity: isSubmitting ? 0.7 : pressed ? 0.88 : 1,
                    },
                  ]}
                >
                  {isSubmitting ? (
                    <ActivityIndicator size="small" color={theme.primaryBtnText} />
                  ) : (
                    <KeyRound size={16} color={theme.primaryBtnText} />
                  )}
                  <Text style={[styles.primaryBtnText, { color: theme.primaryBtnText }]}>
                    {authMode === 'signin' ? 'Sign in' : 'Create account'}
                  </Text>
                </Pressable>

                <View style={[styles.divider, { backgroundColor: theme.divider }]} />

                {/* Secondary Auth Actions */}
                <Pressable
                  onPress={handleMagicLink}
                  disabled={isSubmitting}
                  style={({ pressed }) => [
                    styles.secondaryBtn,
                    {
                      backgroundColor: theme.surface,
                      borderColor: theme.surfaceBorder,
                      opacity: isSubmitting ? 0.65 : pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Mail size={16} color={theme.textMain} />
                  <Text style={[styles.secondaryBtnText, { color: theme.textMain }]}>
                    Send magic link
                  </Text>
                </Pressable>

                <View style={styles.socialRow}>
                  <Pressable
                    onPress={() => void handleSocialLogin('github')}
                    disabled={isSubmitting}
                    style={({ pressed }) => [
                      styles.socialBtn,
                      {
                        backgroundColor: theme.surface,
                        borderColor: theme.surfaceBorder,
                        opacity: isSubmitting ? 0.65 : pressed ? 0.82 : 1,
                      },
                    ]}
                  >
                    <GitHubIcon color={theme.textMain} />
                    <Text style={[styles.secondaryBtnText, { color: theme.textMain }]}>
                      GitHub
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void handleSocialLogin('google')}
                    disabled={isSubmitting}
                    style={({ pressed }) => [
                      styles.socialBtn,
                      {
                        backgroundColor: theme.surface,
                        borderColor: theme.surfaceBorder,
                        opacity: isSubmitting ? 0.65 : pressed ? 0.82 : 1,
                      },
                    ]}
                  >
                    <GoogleIcon />
                    <Text style={[styles.secondaryBtnText, { color: theme.textMain }]}>
                      Google
                    </Text>
                  </Pressable>
                </View>
              </>
            )}

            {message ? (
              <View
                style={[
                  styles.alertBox,
                  { backgroundColor: theme.successSoft, borderColor: theme.successBorder },
                ]}
              >
                <Text style={[styles.alertText, { color: theme.successText }]}>
                  {message}
                </Text>
              </View>
            ) : null}

            {error ? (
              <View
                style={[
                  styles.alertBox,
                  { backgroundColor: theme.dangerSoft, borderColor: theme.dangerBorder },
                ]}
              >
                <Text style={[styles.alertText, { color: theme.dangerText }]}>
                  {error}
                </Text>
              </View>
            ) : null}
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  glow: {
    position: 'absolute',
    width: 260,
    height: 260,
    borderRadius: 130,
  },
  glowCyan: { top: 20, left: -70 },
  glowViolet: { top: 180, right: -80 },
  scrollContent: {
    paddingHorizontal: 18,
    paddingTop: 20,
    paddingBottom: 36,
    gap: 20,
  },
  brandSection: {
    gap: 6,
  },
  eyebrow: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 2.2,
  },
  title: {
    fontSize: 34,
    fontWeight: '700',
    letterSpacing: -0.6,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    marginTop: 2,
  },
  previewWrap: {
    height: 152,
    marginTop: 14,
    position: 'relative',
  },
  previewCardBack: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: 220,
    padding: 14,
    borderRadius: 18,
    borderWidth: 1,
    transform: [{ rotate: '-2deg' }],
  },
  previewCardFront: {
    position: 'absolute',
    left: 38,
    top: 44,
    width: 236,
    padding: 14,
    borderRadius: 18,
    borderWidth: 1,
    shadowColor: '#0f172a',
    shadowOpacity: 0.14,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 10 },
    elevation: 6,
    transform: [{ rotate: '1.5deg' }],
  },
  previewPill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    marginBottom: 10,
  },
  previewPillText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1,
  },
  previewBar: {
    height: 11,
    borderRadius: 6,
  },
  previewBarThin: {
    height: 8,
    borderRadius: 4,
    marginTop: 7,
  },
  previewFooter: {
    marginTop: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  avatarStack: {
    flexDirection: 'row',
  },
  miniAvatar: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
  },
  miniAvatarOverlap: {
    marginLeft: -8,
  },
  card: {
    borderRadius: 28,
    borderWidth: 1,
    padding: 20,
    shadowColor: '#0f172a',
    shadowOpacity: 0.12,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 12 },
    elevation: 8,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 16,
  },
  cardTitle: {
    fontSize: 24,
    fontWeight: '700',
    letterSpacing: -0.4,
    marginTop: 2,
  },
  lockBadge: {
    padding: 12,
    borderRadius: 16,
  },
  tabs: {
    flexDirection: 'row',
    borderRadius: 16,
    padding: 4,
    marginBottom: 16,
  },
  tab: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 9,
    alignItems: 'center',
  },
  tabText: {
    fontSize: 14,
    fontWeight: '700',
  },
  field: {
    marginBottom: 12,
  },
  label: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.8,
    marginBottom: 6,
  },
  labelNoMargin: {
    marginBottom: 0,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  helperText: {
    fontSize: 13,
    lineHeight: 20,
    marginBottom: 14,
  },
  forgotLinkText: {
    fontSize: 12,
    fontWeight: '700',
  },
  backLinkBtn: {
    marginTop: 14,
    alignItems: 'center',
    paddingVertical: 4,
  },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 13,
    paddingVertical: Platform.OS === 'ios' ? 12 : 4,
    minHeight: 46,
  },
  input: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 6,
  },
  eyeBtn: {
    padding: 4,
    borderRadius: 999,
  },
  primaryBtn: {
    marginTop: 4,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 16,
    paddingVertical: 13,
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  divider: {
    height: 1,
    marginVertical: 18,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 12,
  },
  secondaryBtnText: {
    fontSize: 14,
    fontWeight: '600',
  },
  socialRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 10,
  },
  socialBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 12,
  },
  alertBox: {
    marginTop: 14,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  alertText: {
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 19,
  },
})
