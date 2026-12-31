import { supabase } from './supabase'

export const OAUTH_REDIRECT_URL = 'northstar://auth/callback'

export type AuthCallbackOutcome = {
  handled: boolean
  isRecovery: boolean
  error?: Error
}

// Prevent duplicate exchange attempts when both WebBrowser.openAuthSessionAsync
// and the passive Linking listener receive the exact same callback URL.
const consumedCodes = new Set<string>()
const MAX_TRACKED_CODES = 20

function trackCode(code: string): boolean {
  if (consumedCodes.has(code)) return false
  if (consumedCodes.size >= MAX_TRACKED_CODES) {
    const oldest = consumedCodes.values().next().value
    if (typeof oldest === 'string') consumedCodes.delete(oldest)
  }
  consumedCodes.add(code)
  return true
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' '))
  } catch {
    return value.replace(/\+/g, ' ')
  }
}

function parseCallbackParams(url: string): Map<string, string> {
  const hashIdx = url.indexOf('#')
  const queryIdx = url.indexOf('?')
  const rawFragment = hashIdx >= 0 ? url.slice(hashIdx + 1) : ''
  const rawQuery =
    queryIdx >= 0
      ? url.slice(queryIdx + 1, hashIdx >= 0 ? hashIdx : undefined)
      : ''

  const parsed = new Map<string, string>()
  for (const segment of [rawQuery, rawFragment]) {
    if (!segment) continue
    for (const pair of segment.split('&')) {
      const eqIdx = pair.indexOf('=')
      if (eqIdx <= 0) continue
      const key = safeDecodeURIComponent(pair.slice(0, eqIdx))
      const val = safeDecodeURIComponent(pair.slice(eqIdx + 1))
      parsed.set(key, val)
    }
  }
  return parsed
}

/**
 * Completes a Supabase PKCE (`?code=`) or implicit (`#access_token=`) auth
 * redirect returned to `northstar://`. Safe to call from both the OAuth
 * browser result and the app-level Linking listener.
 */
export async function completeAuthSessionFromUrl(
  url: string | null | undefined,
): Promise<AuthCallbackOutcome> {
  if (!url || !url.startsWith('northstar://')) {
    return { handled: false, isRecovery: false }
  }

  const params = parseCallbackParams(url)
  const providerError = params.get('error_description') ?? params.get('error')
  if (providerError) {
    return {
      handled: true,
      isRecovery: false,
      error: new Error(providerError),
    }
  }

  const code = params.get('code') ?? null
  const accessToken = params.get('access_token') ?? null
  const refreshToken = params.get('refresh_token') ?? null
  const linkType = params.get('type') ?? null

  if (code) {
    if (!trackCode(code)) {
      return { handled: true, isRecovery: linkType === 'recovery' }
    }
    const { error } = await supabase.auth.exchangeCodeForSession(code)
    if (error) {
      consumedCodes.delete(code)
      return { handled: true, isRecovery: false, error }
    }
    return { handled: true, isRecovery: linkType === 'recovery' }
  }

  if (accessToken && refreshToken) {
    const { error } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    })
    if (error) {
      return { handled: true, isRecovery: false, error }
    }
    return { handled: true, isRecovery: linkType === 'recovery' }
  }

  return { handled: false, isRecovery: false }
}
