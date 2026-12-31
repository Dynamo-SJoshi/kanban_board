export type AuthErrorContext =
  | 'signin'
  | 'signup'
  | 'magiclink'
  | 'forgot'
  | 'reset'
  | 'oauth'

/**
 * Maps Supabase / network errors to safe, user-friendly messages without
 * exposing raw backend errors or leaking whether an email is registered.
 */
export function getFriendlyAuthError(
  error: unknown,
  context: AuthErrorContext,
): string {
  const rawMessage =
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof (error as { message: unknown }).message === 'string'
      ? (error as { message: string }).message.toLowerCase()
      : ''

  const status =
    error &&
    typeof error === 'object' &&
    'status' in error &&
    typeof (error as { status: unknown }).status === 'number'
      ? (error as { status: number }).status
      : undefined

  if (__DEV__ && error) {
    console.warn(`[auth:${context}]`, error)
  }

  if (
    rawMessage.includes('network') ||
    rawMessage.includes('fetch') ||
    rawMessage.includes('timeout') ||
    rawMessage.includes('offline')
  ) {
    return 'Unable to reach the server. Please check your internet connection and try again.'
  }

  if (
    rawMessage.includes('invalid api key') ||
    rawMessage.includes('api key') ||
    rawMessage.includes('project not found') ||
    status === 401 && rawMessage.includes('key')
  ) {
    return 'The app is not configured correctly right now. Please contact support or check app settings.'
  }

  if (status !== undefined && status >= 500) {
    return 'Our authentication service is temporarily unavailable. Please try again in a moment.'
  }

  if (status === 429 || rawMessage.includes('rate limit') || rawMessage.includes('too many')) {
    return 'Too many attempts. Please wait a moment and try again.'
  }

  if (
    context === 'oauth' &&
    (rawMessage.includes('provider is not enabled') ||
      rawMessage.includes('unsupported provider') ||
      rawMessage.includes('provider disabled'))
  ) {
    return "This sign-in option isn't turned on yet. Please use email and password or another option."
  }

  switch (context) {
    case 'signin':
      return 'Incorrect email or password. If you just signed up, please verify your email first.'
    case 'signup':
      return "We couldn't create your account right now. Please check your details and try again."
    case 'magiclink':
      return "We couldn't send a sign-in link right now. Please try again in a moment."
    case 'forgot':
      return "We couldn't send a password reset email right now. Please try again in a moment."
    case 'reset':
      return 'Your reset link may have expired, or the password did not meet requirements. Please request a new link.'
    case 'oauth':
      return "We couldn't complete sign-in with that provider. Please try again."
  }
}
