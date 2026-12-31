import { useEffect, useMemo, useState, useRef, useCallback, memo, type FormEvent } from 'react'
import {
  closestCorners,
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  type DragEndEvent,
  type DragStartEvent,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  CalendarDays,
  CheckCircle2,
  GripVertical,
  KeyRound,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Plus,
  Search,
  X,
  Sun,
  Moon,
  History,
  RotateCcw,
  Trash2,
  Activity,
  ArrowRight,
  Eye,
  EyeOff,
  LockKeyhole,
  Flame,
  Bell,
  BellRing,
  Columns3,
  Gauge,
  Pencil,
} from 'lucide-react'
import type { Provider, User } from '@supabase/supabase-js'
import { isSupabaseConfigured, supabase } from './lib/supabase'

// Helper to convert VAPID public key
function urlBase64ToUint8Array(base64String: string) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4)
  const base64 = (base64String + padding)
    .replace(/-/g, '+')
    .replace(/_/g, '/')

  const rawData = window.atob(base64)
  const outputArray = new Uint8Array(rawData.length)

  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i)
  }
  return outputArray
}

type Classification = string

type Card = {
  id: string
  title: string
  description?: string
  due?: string
  classification: Classification
  position: number
  progress?: string // "1/4", "1/2", "3/4", "Ready", etc.
}

type Column = {
  id: string
  title: string
  accent: string
  position: number
  wipLimit?: number
  cards: Card[]
}

type BoardRow = {
  id: string
  title: string
}

type ColumnRow = {
  id: string
  title: string
  accent: string
  position: number
  wip_limit?: number | null
}

type CardRow = {
  id: string
  column_id: string
  title: string
  description: string | null
  due: string | null
  classification: string
  position: number
}

type ActivityLog = {
  id: string
  board_id: string
  user_id: string
  card_title: string
  action:
    | 'created'
    | 'moved'
    | 'deleted'
    | 'column_created'
    | 'column_renamed'
    | 'column_wip_updated'
    | 'column_deleted'
    | (string & {})
  details: {
    from_column?: string
    to_column?: string
    from_title?: string
    to_title?: string
    from_wip?: number | null
    to_wip?: number | null
    card_count?: number
    entity?: string
    [key: string]: unknown
  } | null
  created_at: string
}

function parseLocalDate(dateStr?: string | null): Date | null {
  if (!dateStr || typeof dateStr !== 'string') return null
  const trimmed = dateStr.trim()
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed)
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(year, month - 1, day)
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null
  }
  date.setHours(0, 0, 0, 0)
  return date
}

// Parses JSON-stored custom metadata (due date, description, progress) safely
function parseCardMetadata(row: CardRow): Card {
  const rawDescription = typeof row.description === 'string' ? row.description.trim() : ''
  const columnDue = typeof row.due === 'string' && row.due.trim() ? row.due.trim() : undefined
  let description = rawDescription
  let due: string | undefined = columnDue
  let progress = 'Yet to be started'

  if (rawDescription.startsWith('{') && rawDescription.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(rawDescription)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>
        description = typeof record.description === 'string' ? record.description.trim() : ''
        const jsonDue = typeof record.due === 'string' && record.due.trim() ? record.due.trim() : undefined
        due = jsonDue ?? columnDue
        progress =
          typeof record.progress === 'string' && record.progress.trim()
            ? record.progress.trim()
            : 'Yet to be started'
      }
    } catch {
      // Fallback if not valid JSON
    }
  }

  return {
    id: row.id,
    title: row.title,
    description: description || undefined,
    due: due || undefined,
    classification: typeof row.classification === 'string' ? row.classification.trim() : 'Planning',
    position: row.position,
    progress,
  }
}

// Packages custom metadata into a JSON string to store in description
function serializeCardMetadata(description?: string, due?: string, progress?: string): string {
  return JSON.stringify({
    description: description ?? '',
    due: due ?? '',
    progress: progress ?? 'Yet to be started',
  })
}

const COLUMN_ACCENTS = [
  'bg-slate-400',
  'bg-cyan-500',
  'bg-violet-500',
  'bg-emerald-500',
  'bg-amber-500',
  'bg-rose-500',
]

const CLASSIFICATION_STYLES: Record<string, string> = {
  Planning: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  Design: 'bg-cyan-50 text-cyan-700 dark:bg-cyan-950/60 dark:text-cyan-300',
  Build: 'bg-violet-50 text-violet-700 dark:bg-violet-950/60 dark:text-violet-300',
  QA: 'bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300',
  Blocked: 'bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300',
  Done: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300',
}

const initialColumns: Column[] = []

type AuthMode = 'signin' | 'signup' | 'forgot'

type AuthErrorContext =
  | 'signin'
  | 'signup'
  | 'magiclink'
  | 'forgot'
  | 'reset'
  | 'oauth'

function getFriendlyAuthError(error: unknown, context: AuthErrorContext): string {
  const rawMessage =
    error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string'
      ? (error as { message: string }).message.toLowerCase()
      : ''

  const status =
    error && typeof error === 'object' && 'status' in error && typeof (error as { status: unknown }).status === 'number'
      ? (error as { status: number }).status
      : undefined

  if (import.meta.env.DEV && error) {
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
    (status === 401 && rawMessage.includes('key'))
  ) {
    return 'The app is not configured correctly right now. Please contact support or check app settings.'
  }

  if (status !== undefined && status >= 500) {
    return 'Our authentication service is temporarily unavailable. Please try again in a moment.'
  }

  if (status === 429 || rawMessage.includes('rate limit') || rawMessage.includes('too many')) {
    return 'Too many attempts. Please wait a moment and try again.'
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

type AppErrorContext =
  | 'load_board'
  | 'add_column'
  | 'rename_column'
  | 'update_wip'
  | 'delete_column'
  | 'add_card'
  | 'update_card'
  | 'delete_card'
  | 'move_card'
  | 'history'
  | 'notifications'

function getFriendlyAppError(error: unknown, context: AppErrorContext): string {
  if (import.meta.env.DEV && error) {
    console.warn(`[app:${context}]`, error)
  }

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

  if (
    rawMessage.includes('network') ||
    rawMessage.includes('fetch') ||
    rawMessage.includes('timeout') ||
    rawMessage.includes('offline') ||
    rawMessage.includes('connection')
  ) {
    return 'You seem to be offline. Please check your internet connection and try again.'
  }

  if (status === 429 || rawMessage.includes('rate limit') || rawMessage.includes('too many')) {
    return 'You are moving a little too fast. Please wait a moment and try again.'
  }

  if (status === 401 || rawMessage.includes('jwt expired') || rawMessage.includes('not authenticated')) {
    return 'Your session has expired. Please sign in again to continue.'
  }

  switch (context) {
    case 'load_board':
      return "We couldn't load your board right now. Please try again in a moment."
    case 'add_column':
      return "We couldn't create that lane right now. Please try again."
    case 'rename_column':
      return "We couldn't rename that lane right now. Your previous name was restored."
    case 'update_wip':
      return "We couldn't update that lane limit right now. Your previous limit was restored."
    case 'delete_column':
      return "We couldn't delete that lane right now. It has been restored."
    case 'add_card':
      return "We couldn't add that card right now. Please try again."
    case 'update_card':
      return "We couldn't save your changes to that card right now. Please try again."
    case 'delete_card':
      return "We couldn't delete that card right now. It has been restored."
    case 'move_card':
      return "We couldn't save the new card order right now. Please try again."
    case 'history':
      return "We couldn't load your activity history right now. Please try again."
    case 'notifications':
      return "We couldn't turn on notifications right now. Please check your browser settings and try again."
  }
}

function mapBoardRowsToColumns(columnRows: ColumnRow[], cardRows: CardRow[]) {
  const cardsByColumn = new Map<string, Card[]>()

  cardRows.forEach((card) => {
    const cards = cardsByColumn.get(card.column_id) ?? []
    cards.push(parseCardMetadata(card))
    cardsByColumn.set(card.column_id, cards)
  })

  return columnRows.map((column) => ({
    id: column.id,
    title: column.title,
    accent: column.accent,
    position: column.position,
    wipLimit: column.wip_limit ?? undefined,
    cards: (cardsByColumn.get(column.id) ?? []).sort(
      (first, second) => first.position - second.position,
    ),
  }))
}

function normalizeCardPositions(columnsToNormalize: Column[]) {
  return columnsToNormalize.map((column) => ({
    ...column,
    cards: column.cards.map((card, position) => ({
      ...card,
      position,
    })),
  }))
}

async function updateChangedCardPositions(
  prevColumns: Column[],
  nextColumns: Column[],
  ownerId: string,
) {
  const prevMap = new Map<string, { columnId: string; position: number }>()
  for (const col of prevColumns) {
    col.cards.forEach((card, position) => {
      prevMap.set(card.id, { columnId: col.id, position })
    })
  }

  const updates: Promise<void>[] = []
  for (const column of nextColumns) {
    column.cards.forEach((card, position) => {
      const prev = prevMap.get(card.id)
      if (!prev || prev.columnId !== column.id || prev.position !== position) {
        updates.push(
          (async () => {
            const { error } = await supabase
              .from('cards')
              .update({
                column_id: column.id,
                position,
              })
              .eq('id', card.id)
              .eq('owner_id', ownerId)

            if (error) {
              throw error
            }
          })(),
        )
      }
    })
  }

  if (updates.length === 0) return
  await Promise.all(updates)
}

function AuthScreen({
  isRecoveryMode = false,
  onRecoveryComplete,
}: {
  isRecoveryMode?: boolean
  onRecoveryComplete?: () => void
}) {
  const [authMode, setAuthMode] = useState<AuthMode>('signin')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  async function handlePasswordAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setMessage('')
    setError('')

    const normalizedEmail = email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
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
              options: {
                emailRedirectTo: window.location.origin,
              },
            })

      if (result.error) {
        setError(getFriendlyAuthError(result.error, authMode === 'signin' ? 'signin' : 'signup'))
        return
      }

      setMessage(
        authMode === 'signin'
          ? 'Signed in successfully.'
          : 'Account created. Check your email if confirmation is enabled.',
      )
    } catch (err) {
      setError(getFriendlyAuthError(err, authMode === 'signin' ? 'signin' : 'signup'))
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleForgotPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setMessage('')
    setError('')

    const normalizedEmail = email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setError('Enter a valid email address to reset your password.')
      return
    }

    setIsSubmitting(true)
    try {
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(normalizedEmail, {
        redirectTo: window.location.origin,
      })

      if (resetError) {
        setError(getFriendlyAuthError(resetError, 'forgot'))
        return
      }

      setMessage('If an account exists for that email, a password reset link has been sent.')
    } catch (err) {
      setError(getFriendlyAuthError(err, 'forgot'))
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleUpdatePassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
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
    setMessage('')
    setError('')

    const normalizedEmail = email.trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setError('Enter a valid email before requesting a magic link.')
      return
    }

    setIsSubmitting(true)
    try {
      const { error: magicLinkError } = await supabase.auth.signInWithOtp({
        email: normalizedEmail,
        options: {
          emailRedirectTo: window.location.origin,
        },
      })

      if (magicLinkError) {
        setError(getFriendlyAuthError(magicLinkError, 'magiclink'))
        return
      }

      setMessage('If an account exists for that email, a sign-in link has been sent.')
    } catch (err) {
      setError(getFriendlyAuthError(err, 'magiclink'))
    } finally {
      setIsSubmitting(false)
    }
  }

  async function handleSocialLogin(provider: Provider) {
    setMessage('')
    setError('')
    setIsSubmitting(true)

    try {
      const { error: socialError } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo: window.location.origin,
        },
      })

      if (socialError) {
        setError(getFriendlyAuthError(socialError, 'oauth'))
      }
    } catch (err) {
      setError(getFriendlyAuthError(err, 'oauth'))
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_top,_rgba(14,165,233,0.14),_transparent_30%),linear-gradient(180deg,_#f8fafc_0%,_#eef2ff_100%)] px-4 py-6 text-slate-900 dark:bg-[radial-gradient(circle_at_top,_rgba(14,165,233,0.12),_transparent_45%),linear-gradient(180deg,_#020617_0%,_#0f172a_100%)] dark:text-slate-100 sm:px-6">
      <main className="mx-auto grid min-h-[calc(100vh-3rem)] max-w-6xl items-center gap-8 lg:grid-cols-[minmax(0,1fr)_26rem]">
        <section className="max-w-2xl relative">
          {/* Decorative background blur */}
          <div className="absolute -left-10 top-10 h-72 w-72 rounded-full bg-cyan-400/20 blur-3xl dark:bg-cyan-900/40" />
          <div className="absolute -right-10 top-40 h-72 w-72 rounded-full bg-violet-400/20 blur-3xl dark:bg-violet-900/40" />
          
          <div className="relative z-10">
            <p className="text-xs font-semibold uppercase tracking-[0.24em] text-cyan-700 dark:!text-cyan-500">
              Kanban workspace
            </p>
            <h1 className="mt-3 text-4xl font-semibold text-slate-950 sm:text-5xl dark:!text-white">
              Northstar Board
            </h1>
            <p className="mt-4 max-w-xl text-base leading-7 text-slate-600 dark:!text-slate-400">
              Sign in to keep your lanes, cards, classifications, and future Supabase data tied to your account.
            </p>

            {/* Interactive Visual Representation */}
            <div className="mt-10 relative h-64 w-full max-w-md perspective-1000">
              {/* Floating Card 1 */}
              <div className="absolute left-0 top-0 w-64 rounded-2xl border border-white/60 bg-white/40 p-4 shadow-xl backdrop-blur-md transition-transform duration-500 hover:-translate-y-2 hover:rotate-2 dark:border-slate-700/50 dark:bg-slate-800/40 cursor-pointer">
                <div className="mb-3 flex items-center gap-2">
                  <span className="rounded-full bg-cyan-100 px-2 py-0.5 text-[10px] font-bold text-cyan-700 dark:bg-cyan-900/50 dark:text-cyan-400">DESIGN</span>
                </div>
                <div className="h-4 w-3/4 rounded bg-slate-200/80 dark:bg-slate-700/80" />
                <div className="mt-2 h-3 w-1/2 rounded bg-slate-100/80 dark:bg-slate-800/80" />
              </div>

              {/* Floating Card 2 */}
              <div className="absolute left-12 top-20 w-64 rounded-2xl border border-white/60 bg-white/60 p-4 shadow-2xl backdrop-blur-xl transition-transform duration-500 hover:-translate-y-2 hover:-rotate-2 dark:border-slate-700/70 dark:bg-slate-800/60 cursor-pointer z-10">
                <div className="mb-3 flex items-center gap-2">
                  <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[10px] font-bold text-violet-700 dark:bg-violet-900/50 dark:text-violet-400">BUILD</span>
                </div>
                <div className="h-4 w-full rounded bg-slate-300 dark:bg-slate-600" />
                <div className="mt-2 h-3 w-2/3 rounded bg-slate-200 dark:bg-slate-700" />
                <div className="mt-4 flex items-center justify-between">
                  <div className="flex -space-x-2">
                    <div className="h-6 w-6 rounded-full border-2 border-white bg-emerald-400 dark:border-slate-800" />
                    <div className="h-6 w-6 rounded-full border-2 border-white bg-amber-400 dark:border-slate-800" />
                  </div>
                  <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="rounded-[28px] border border-white/70 bg-white/85 p-5 shadow-[0_18px_48px_rgba(15,23,42,0.12)] backdrop-blur-xl dark:!border-slate-700/60 dark:!bg-slate-800/80">
          <div className="mb-5 flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-[0.24em] text-cyan-700 dark:!text-cyan-500">
                {isRecoveryMode
                  ? 'Security'
                  : authMode === 'forgot'
                  ? 'Password reset'
                  : 'Account'}
              </p>
              <h2 className="mt-1 text-2xl font-semibold tracking-tight text-slate-950 dark:!text-white">
                {isRecoveryMode
                  ? 'Set new password'
                  : authMode === 'forgot'
                  ? 'Forgot password'
                  : authMode === 'signin'
                  ? 'Welcome back'
                  : 'Create account'}
              </h2>
            </div>
            <span className="rounded-2xl bg-cyan-50 p-3 text-cyan-700 dark:!bg-cyan-900/40 dark:!text-cyan-400">
              <LockKeyhole className="h-5 w-5" />
            </span>
          </div>

          {isRecoveryMode ? (
            <form className="space-y-3" onSubmit={handleUpdatePassword}>
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.18em] text-slate-500 dark:!text-slate-400">
                  New password
                </span>
                <span className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-slate-400 dark:!border-slate-700 dark:!bg-slate-900/60 focus-within:border-cyan-400 focus-within:ring-1 focus-within:ring-cyan-400 transition-all">
                  <Lock className="h-4 w-4 shrink-0" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    className="w-full bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:!text-white dark:placeholder:!text-slate-500"
                    placeholder="At least 6 characters"
                    minLength={6}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="rounded-full p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 shrink-0 cursor-pointer dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </span>
              </label>

              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.18em] text-slate-500 dark:!text-slate-400">
                  Confirm password
                </span>
                <span className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-slate-400 dark:!border-slate-700 dark:!bg-slate-900/60 focus-within:border-cyan-400 focus-within:ring-1 focus-within:ring-cyan-400 transition-all">
                  <Lock className="h-4 w-4 shrink-0" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={confirmPassword}
                    onChange={(event) => setConfirmPassword(event.target.value)}
                    className="w-full bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:!text-white dark:placeholder:!text-slate-500"
                    placeholder="Re-enter new password"
                    minLength={6}
                    required
                  />
                </span>
              </label>

              <button
                type="submit"
                disabled={isSubmitting}
                className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-slate-950 px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-70 dark:!bg-cyan-600 dark:hover:!bg-cyan-500"
              >
                {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
                Update password
              </button>
            </form>
          ) : authMode === 'forgot' ? (
            <form className="space-y-3" onSubmit={handleForgotPassword}>
              <p className="text-sm leading-6 text-slate-600 dark:!text-slate-400">
                Enter your account email and we will send you a link to reset your password.
              </p>

              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.18em] text-slate-500 dark:!text-slate-400">
                  Email
                </span>
                <span className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-slate-400 dark:!border-slate-700 dark:!bg-slate-900/60">
                  <Mail className="h-4 w-4" />
                  <input
                    type="email"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    className="w-full bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:!text-white dark:placeholder:!text-slate-500"
                    placeholder="you@example.com"
                    required
                  />
                </span>
              </label>

              <button
                type="submit"
                disabled={isSubmitting}
                className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-slate-950 px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-70 dark:!bg-cyan-600 dark:hover:!bg-cyan-500"
              >
                {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mail className="h-4 w-4" />}
                Send reset link
              </button>

              <button
                type="button"
                onClick={() => {
                  setAuthMode('signin')
                  setMessage('')
                  setError('')
                }}
                className="w-full py-1.5 text-center text-sm font-semibold text-cyan-700 transition hover:text-cyan-600 dark:!text-cyan-400"
              >
                Back to sign in
              </button>
            </form>
          ) : (
          <>
          <div className="mb-4 grid grid-cols-2 rounded-2xl bg-slate-100 p-1 dark:!bg-slate-900/60">
            {(['signin', 'signup'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => {
                  setAuthMode(mode)
                  setMessage('')
                  setError('')
                }}
                className={`rounded-xl px-3 py-2 text-sm font-semibold transition ${
                  authMode === mode
                    ? 'bg-white text-slate-950 shadow-sm dark:!bg-slate-700 dark:!text-white'
                    : 'text-slate-500 hover:text-slate-800 dark:!text-slate-400 dark:hover:!text-slate-200'
                }`}
              >
                {mode === 'signin' ? 'Sign in' : 'Sign up'}
              </button>
            ))}
          </div>

          <form className="space-y-3" onSubmit={handlePasswordAuth}>
            <label className="block">
              <span className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.18em] text-slate-500 dark:!text-slate-400">
                Email
              </span>
              <span className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-slate-400 dark:!border-slate-700 dark:!bg-slate-900/60">
                <Mail className="h-4 w-4" />
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  className="w-full bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:!text-white dark:placeholder:!text-slate-500"
                  placeholder="you@example.com"
                  required
                />
              </span>
            </label>

            <label className="block">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="block text-xs font-semibold uppercase tracking-[0.18em] text-slate-500 dark:!text-slate-400">
                  Password
                </span>
                {authMode === 'signin' && (
                  <button
                    type="button"
                    onClick={() => {
                      setAuthMode('forgot')
                      setMessage('')
                      setError('')
                    }}
                    className="text-xs font-semibold text-cyan-700 transition hover:text-cyan-600 dark:!text-cyan-400"
                  >
                    Forgot password?
                  </button>
                )}
              </div>
              <span className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-slate-400 dark:!border-slate-700 dark:!bg-slate-900/60 focus-within:border-cyan-400 focus-within:ring-1 focus-within:ring-cyan-400 transition-all">
                <Lock className="h-4 w-4 shrink-0" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="w-full bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:!text-white dark:placeholder:!text-slate-500"
                  placeholder="At least 6 characters"
                  minLength={6}
                  required
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="rounded-full p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 shrink-0 cursor-pointer dark:hover:bg-slate-800 dark:hover:text-slate-200"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </span>
            </label>

            <button
              type="submit"
              disabled={isSubmitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-slate-950 px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-70 dark:!bg-cyan-600 dark:hover:!bg-cyan-500"
            >
              {isSubmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
              {authMode === 'signin' ? 'Sign in' : 'Create account'}
            </button>
          </form>

          <div className="my-5 h-px bg-slate-200 dark:!bg-slate-700" />

          <div className="space-y-2">
            <button
              type="button"
              onClick={handleMagicLink}
              disabled={isSubmitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:border-cyan-200 hover:text-cyan-700 disabled:cursor-not-allowed disabled:opacity-70 dark:!border-slate-700 dark:!bg-slate-800/60 dark:!text-slate-300 dark:hover:!border-slate-500 dark:hover:!bg-slate-700 dark:hover:!text-white"
            >
              <Mail className="h-4 w-4" />
              Send magic link
            </button>
            
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleSocialLogin('github')}
                disabled={isSubmitting}
                className="inline-flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:border-slate-300 disabled:cursor-not-allowed disabled:opacity-70 dark:!border-slate-700 dark:!bg-slate-800/60 dark:!text-slate-300 dark:hover:!border-slate-500 dark:hover:!bg-slate-700 dark:hover:!text-white"
              >
                <svg className="h-4 w-4" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                  <path fillRule="evenodd" d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.531 1.032 1.531 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0112 6.844c.85.004 1.705.115 2.504.337 1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.019 10.019 0 0022 12.017C22 6.484 17.522 2 12 2z" clipRule="evenodd" />
                </svg>
                GitHub
              </button>
              <button
                type="button"
                onClick={() => handleSocialLogin('google')}
                disabled={isSubmitting}
                className="inline-flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold text-slate-700 transition hover:border-slate-300 disabled:cursor-not-allowed disabled:opacity-70 dark:!border-slate-700 dark:!bg-slate-800/60 dark:!text-slate-300 dark:hover:!border-slate-500 dark:hover:!bg-slate-700 dark:hover:!text-white"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4" />
                  <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
                  <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
                  <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
                </svg>
                Google
              </button>
            </div>
          </div>
          </>
          )}

          {message ? (
            <p className="mt-4 rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700 dark:!bg-emerald-900/40 dark:!text-emerald-400">
              {message}
            </p>
          ) : null}
          {error ? (
            <p className="mt-4 rounded-2xl bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700 dark:!bg-rose-900/40 dark:!text-rose-400">
              {error}
            </p>
          ) : null}
        </section>
      </main>
    </div>
  )
}

type CardUpdateInput = Omit<Partial<Card>, 'due' | 'description'> & {
  due?: string | null
  description?: string | null
}

type CardProps = {
  card: Card
  columnId: string
  dragDisabled?: boolean
  onDeleteCard: (columnId: string, cardId: string) => void
  onUpdateCard: (columnId: string, cardId: string, updates: CardUpdateInput) => void
}

function getDueDateAlert(card: Card): { label: string; className: string; isAlert: boolean; isDueToday?: boolean; isSuccess?: boolean } | null {
  if (!card.due) return null

  const isDone = card.progress === 'Done' || card.classification === 'Done'
  
  if (isDone) {
    return {
      label: 'Completed',
      className: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-900/50',
      isAlert: false,
      isDueToday: false,
      isSuccess: true
    }
  }

  const dueDate = parseLocalDate(card.due)
  if (!dueDate) return null

  const today = new Date()
  today.setHours(0, 0, 0, 0)
  
  // Use Math.round instead of Math.ceil so DST spring-forward (-0.9583 -> -0 === 0)
  // never misclassifies yesterday's card as "Due Today".
  const diffDays = Math.round((dueDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24))

  if (diffDays < 0) {
    return {
      label: 'Overdue',
      className: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/30 dark:text-rose-400 dark:border-rose-900/50',
      isAlert: true,
      isDueToday: false,
      isSuccess: false
    }
  } else if (diffDays === 0) {
    return {
      label: 'Due Today',
      className: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/30 dark:text-amber-400 dark:border-amber-900/50',
      isAlert: false,
      isDueToday: true,
      isSuccess: false
    }
  }
  
  return null
}

const KanbanCard = memo(function KanbanCard({ card, columnId, dragDisabled = false, onDeleteCard, onUpdateCard }: CardProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({
      id: card.id,
      data: { columnId },
      disabled: dragDisabled,
    })

  const [isEditingTitle, setIsEditingTitle] = useState(false)
  const [editingTitle, setEditingTitle] = useState(card.title)
  const isCommittingTitleRef = useRef(false)

  function commitTitle() {
    if (isCommittingTitleRef.current) return
    isCommittingTitleRef.current = true
    setIsEditingTitle(false)
    const trimmed = editingTitle.trim()
    if (trimmed && trimmed !== card.title) {
      onUpdateCard(columnId, card.id, { title: trimmed })
    } else {
      setEditingTitle(card.title)
    }
    setTimeout(() => {
      isCommittingTitleRef.current = false
    }, 0)
  }

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  }

  const progressOptions = ['Yet to be started', '1/4', '1/2', '3/4', 'Done']
  const dueAlert = getDueDateAlert(card)
  const isOverdue = dueAlert?.isAlert ?? false
  const isDueToday = dueAlert?.isDueToday ?? false
  const isSuccess = dueAlert?.isSuccess ?? false

  return (
    <article
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      className={`group cursor-grab rounded-2xl border-2 p-4 shadow-[0_12px_28px_rgba(15,23,42,0.06)] transition hover:-translate-y-0.5 hover:shadow-[0_18px_36px_rgba(15,23,42,0.10)] ${
        isDragging ? 'opacity-40 ring-2 ring-cyan-400' : ''
      } ${
        isOverdue
          ? 'border-red-500 dark:border-red-600 shadow-[0_0_14px_rgba(239,68,68,0.35)] dark:shadow-[0_0_14px_rgba(239,68,68,0.2)] bg-rose-50/10 dark:bg-rose-950/20'
          : isDueToday
          ? 'border-amber-400 dark:border-amber-500 shadow-[0_0_14px_rgba(245,158,11,0.25)] dark:shadow-[0_0_14px_rgba(245,158,11,0.18)] bg-amber-50/20 dark:bg-amber-950/20'
          : isSuccess
          ? 'border-emerald-400 dark:border-emerald-500 shadow-[0_0_14px_rgba(16,185,129,0.25)] dark:shadow-[0_0_14px_rgba(16,185,129,0.15)] bg-emerald-50/30 dark:bg-emerald-950/20'
          : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900'
      }`}
    >
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] ${CLASSIFICATION_STYLES[card.classification] ?? 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`}
          >
            <GripVertical className="h-3.5 w-3.5" />
            {card.classification}
          </span>
          {dueAlert && (
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider border ${dueAlert.className}`}>
              {dueAlert.label}
            </span>
          )}
        </div>

        <button
          type="button"
          aria-label={`Delete ${card.title}`}
          onPointerDown={(event) => {
            event.stopPropagation()
          }}
          onClick={(event) => {
            event.stopPropagation()
            onDeleteCard(columnId, card.id)
          }}
          className="rounded-full p-1.5 transition md:opacity-0 md:group-hover:opacity-100 opacity-100 text-slate-400 hover:bg-slate-100 hover:text-rose-500 dark:hover:bg-slate-800 dark:hover:text-rose-400"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {isEditingTitle ? (
        <input
          autoFocus
          value={editingTitle}
          onPointerDown={(e) => e.stopPropagation()}
          onChange={(e) => setEditingTitle(e.target.value)}
          onBlur={commitTitle}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              commitTitle()
            }
          }}
          className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-sm font-semibold text-slate-900 outline-none focus:border-cyan-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
        />
      ) : (
        <h3 
          onClick={(e) => {
            e.stopPropagation()
            setEditingTitle(card.title)
            setIsEditingTitle(true)
          }}
          className="text-[15px] font-semibold leading-6 text-slate-900 cursor-text hover:bg-slate-50 rounded px-1 -mx-1 dark:text-slate-100 dark:hover:bg-slate-800/70"
        >
          {card.title}
        </h3>
      )}

      {card.description ? (
        <p className="mt-2 text-sm leading-6 text-slate-500 dark:text-slate-400">{card.description}</p>
      ) : null}

      <div className="mt-4 flex flex-wrap items-center gap-3 text-xs font-medium text-slate-400">
        <label 
          onPointerDown={(e) => e.stopPropagation()} 
          className="inline-flex items-center gap-1.5 cursor-pointer rounded-lg bg-slate-50 px-3 py-2 hover:bg-slate-100 transition border border-slate-200/40 dark:bg-slate-800/80 dark:border-slate-700/60 dark:hover:bg-slate-800"
        >
          <CalendarDays className="h-3.5 w-3.5 text-slate-500 dark:text-slate-400" />
          <input
            type="date"
            value={card.due ?? ''}
            onChange={(e) => {
              onUpdateCard(columnId, card.id, { due: e.target.value || null })
            }}
            className="bg-transparent border-none p-0 outline-none text-xs font-medium text-slate-600 focus:ring-0 w-24 cursor-pointer dark:text-slate-200 dark:[color-scheme:dark]"
          />
        </label>
        
        <label 
          onPointerDown={(e) => e.stopPropagation()} 
          className="inline-flex items-center gap-1.5 cursor-pointer rounded-lg bg-slate-50 px-3 py-2 hover:bg-slate-100 transition border border-slate-200/40 dark:bg-slate-800/80 dark:border-slate-700/60 dark:hover:bg-slate-800"
        >
          <CheckCircle2 className="h-3.5 w-3.5 text-cyan-600 dark:text-cyan-400" />
          <select
            value={card.progress ?? 'Yet to be started'}
            onChange={(e) => {
              onUpdateCard(columnId, card.id, { progress: e.target.value })
            }}
            className="bg-transparent border-none p-0 outline-none text-xs font-medium text-slate-600 focus:ring-0 cursor-pointer dark:text-slate-200 dark:bg-transparent"
          >
            {progressOptions.map((opt) => (
              <option key={opt} value={opt} className="bg-white text-slate-900 dark:bg-slate-800 dark:text-slate-100">
                {opt}
              </option>
            ))}
          </select>
        </label>
      </div>
    </article>
  )
})

type ColumnProps = {
  column: Column
  dragDisabled?: boolean
  newCardTitle: string
  newCardClassification: Classification
  onAddCard: (columnId: string) => void
  onDeleteCard: (columnId: string, cardId: string) => void
  onUpdateCard: (columnId: string, cardId: string, updates: CardUpdateInput) => void
  onUpdateWipLimit: (columnId: string, wipLimit: number | undefined) => void
  onDeleteColumn: (columnId: string) => void
  onRenameColumn: (columnId: string, title: string) => void
  onUpdateNewCardTitle: (columnId: string, title: string) => void
  onUpdateNewCardClassification: (
    columnId: string,
    classification: Classification,
  ) => void
}

const KanbanColumn = memo(function KanbanColumn({
  column,
  dragDisabled = false,
  newCardTitle,
  newCardClassification,
  onAddCard,
  onDeleteCard,
  onUpdateCard,
  onUpdateWipLimit,
  onDeleteColumn,
  onRenameColumn,
  onUpdateNewCardTitle,
  onUpdateNewCardClassification,
}: ColumnProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: column.id,
    data: { columnId: column.id },
  })

  const [isEditing, setIsEditing] = useState(false)
  const [isAddingCard, setIsAddingCard] = useState(false)
  const [editingTitle, setEditingTitle] = useState(column.title)

  const [isEditingWipLimit, setIsEditingWipLimit] = useState(false)
  const [wipInput, setWipInput] = useState(column.wipLimit !== undefined ? String(column.wipLimit) : '')
  const wipCancelledRef = useRef(false)

  function saveWipLimit() {
    if (wipCancelledRef.current) {
      wipCancelledRef.current = false
      return
    }
    setIsEditingWipLimit(false)
    const val = wipInput.trim()
    if (val === '') {
      onUpdateWipLimit(column.id, undefined)
    } else {
      const parsed = parseInt(val, 10)
      if (isNaN(parsed) || parsed <= 0) {
        onUpdateWipLimit(column.id, undefined)
      } else {
        onUpdateWipLimit(column.id, parsed)
      }
    }
  }

  const isWipExceeded = column.wipLimit !== undefined && column.wipLimit > 0 && column.cards.length > column.wipLimit

  return (
    <section
      ref={setNodeRef}
      className={`w-[20rem] shrink-0 rounded-[28px] border-2 p-3 shadow-[0_16px_36px_rgba(15,23,42,0.07)] backdrop-blur-md transition-all duration-300 ${
        isWipExceeded
          ? 'bg-rose-50/70 border-red-500 dark:bg-rose-950/10 dark:border-red-600 shadow-[0_0_14px_rgba(239,68,68,0.3)]'
          : 'border-slate-200/80 bg-slate-50/70 dark:bg-slate-900/40 dark:border-slate-800/60'
      } ${
        isOver ? 'ring-2 ring-cyan-400/70' : ''
      }`}
    >
      <div className={`mb-4 rounded-[22px] bg-white px-4 py-3 border-2 shadow-sm transition-all duration-300 dark:bg-slate-900/90 ${
        isWipExceeded
          ? 'border-red-500 dark:border-red-600 shadow-[0_0_10px_rgba(239,68,68,0.45)]'
          : 'border-slate-200 dark:border-slate-700/70'
      }`}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className={`h-2.5 w-2.5 rounded-full ${column.accent}`} />
              {isEditing ? (
                <input
                  autoFocus
                  value={editingTitle}
                  onChange={(event) => setEditingTitle(event.target.value)}
                  onBlur={() => {
                    setIsEditing(false)
                    if (editingTitle.trim() && editingTitle.trim() !== column.title) {
                      onRenameColumn(column.id, editingTitle.trim())
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      setIsEditing(false)
                      if (editingTitle.trim() && editingTitle.trim() !== column.title) {
                        onRenameColumn(column.id, editingTitle.trim())
                      }
                    }
                  }}
                  className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-sm font-semibold text-slate-900 outline-none focus:border-cyan-400 focus:ring-2 focus:ring-cyan-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:ring-cyan-900/50"
                />
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setEditingTitle(column.title)
                    setIsEditing(true)
                  }}
                  className="truncate text-left text-sm font-semibold tracking-tight text-slate-950 dark:text-white hover:text-cyan-700 dark:hover:text-cyan-400"
                >
                  {column.title}
                </button>
              )}
            </div>

            <div className="mt-1 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 flex-wrap">
              <span>{column.cards.length} cards</span>
              <span>•</span>
              <span className="flex items-center gap-1">
                <span>WIP Limit:</span>
                {isEditingWipLimit ? (
                  <input
                    type="number"
                    min="0"
                    placeholder="None"
                    value={wipInput}
                    onChange={(e) => setWipInput(e.target.value)}
                    onBlur={saveWipLimit}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        wipCancelledRef.current = false
                        saveWipLimit()
                      }
                      if (e.key === 'Escape') {
                        wipCancelledRef.current = true
                        setIsEditingWipLimit(false)
                        setWipInput(column.wipLimit !== undefined ? String(column.wipLimit) : '')
                      }
                    }}
                    className="w-12 rounded border border-slate-200 bg-slate-50 px-1 py-0.5 text-center text-xs outline-none focus:border-cyan-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                    autoFocus
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      wipCancelledRef.current = false
                      setWipInput(column.wipLimit !== undefined ? String(column.wipLimit) : '')
                      setIsEditingWipLimit(true)
                    }}
                    className="font-semibold text-slate-600 dark:text-slate-400 underline decoration-dashed decoration-slate-300 underline-offset-4 hover:decoration-cyan-400 transition-colors"
                    title="Tap to set WIP limit"
                  >
                    {column.wipLimit !== undefined && column.wipLimit > 0 ? column.wipLimit : 'None'}
                  </button>
                )}
              </span>
            </div>
          </div>

          <button
            type="button"
            aria-label={`Delete ${column.title}`}
            onClick={() => onDeleteColumn(column.id)}
            className="rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-rose-500 dark:hover:bg-slate-800 dark:hover:text-rose-400"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      <SortableContext
        items={column.cards.map((card) => card.id)}
        strategy={verticalListSortingStrategy}
      >
        <div className="space-y-3">
          {column.cards.map((card) => (
            <KanbanCard
              key={card.id}
              card={card}
              columnId={column.id}
              dragDisabled={dragDisabled}
              onDeleteCard={onDeleteCard}
              onUpdateCard={onUpdateCard}
            />
          ))}
        </div>
      </SortableContext>

      {column.cards.length === 0 || isAddingCard ? (
        <div className="mt-3 rounded-[22px] border border-dashed border-slate-300 bg-white p-3 shadow-sm transition-all dark:border-slate-700 dark:bg-slate-900/70">
          <input
            autoFocus={isAddingCard}
            value={newCardTitle}
            onChange={(event) => onUpdateNewCardTitle(column.id, event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                onAddCard(column.id)
                setIsAddingCard(false)
              }
            }}
            className="w-full rounded-2xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-cyan-400 focus:ring-2 focus:ring-cyan-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:ring-cyan-900/50"
            placeholder="Add a new card title..."
          />

          <input
            value={newCardClassification}
            onChange={(event) =>
              onUpdateNewCardClassification(column.id, event.target.value)
            }
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                onAddCard(column.id)
                setIsAddingCard(false)
              }
            }}
            className="mt-2 w-full rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-700 outline-none placeholder:text-slate-400 focus:border-cyan-400 focus:ring-2 focus:ring-cyan-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:ring-cyan-900/50"
            placeholder="Classification, e.g. Planning"
          />

          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                onAddCard(column.id)
                setIsAddingCard(false)
              }}
              className="inline-flex flex-1 items-center justify-center gap-2 rounded-2xl bg-slate-950 px-3 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 dark:bg-cyan-600 dark:hover:bg-cyan-500"
            >
              <Plus className="h-4 w-4" />
              Save card
            </button>
            {column.cards.length > 0 && (
              <button
                type="button"
                onClick={() => setIsAddingCard(false)}
                className="inline-flex items-center justify-center rounded-2xl bg-slate-100 p-2.5 text-slate-500 transition hover:bg-rose-100 hover:text-rose-600 dark:bg-slate-800 dark:text-slate-400 dark:hover:bg-rose-950/60 dark:hover:text-rose-400"
                aria-label="Cancel"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setIsAddingCard(true)}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-[22px] border border-dashed border-slate-300 bg-slate-50/50 py-3 text-sm font-semibold text-slate-500 transition hover:bg-slate-100 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
        >
          <Plus className="h-4 w-4" />
          Add card
        </button>
      )}
    </section>
  )
})

function App() {
  const [user, setUser] = useState<User | null>(null)
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false)
  const [isAuthLoading, setIsAuthLoading] = useState(isSupabaseConfigured)
  const [isShowingStats, setIsShowingStats] = useState(false)
  const [boardId, setBoardId] = useState<string | null>(null)
  const [isBoardLoading, setIsBoardLoading] = useState(false)
  const [boardError, setBoardError] = useState('')
  const [columns, setColumns] = useState(initialColumns)
  const [newCardTitles, setNewCardTitles] = useState<Record<string, string>>({})
  const [newCardClassifications, setNewCardClassifications] = useState<
    Record<string, Classification>
  >({})
  const [newColumnTitle, setNewColumnTitle] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchFilter, setSearchFilter] = useState<'all' | 'title' | 'classification' | 'lane'>('all')
  const [sortByDueDate, setSortByDueDate] = useState(false)
  const [activeCard, setActiveCard] = useState<Card | null>(null)
  const [isDarkMode, setIsDarkMode] = useState(() => {
    const saved = localStorage.getItem('kanban-dark-mode')
    return saved === 'true'
  })
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [earlyCompletionsCount, setEarlyCompletionsCount] = useState<number>(0)
  const [isPushEnabled, setIsPushEnabled] = useState(false)
  const [isSubscribing, setIsSubscribing] = useState(false)

  const [activityLogs, setActivityLogs] = useState<ActivityLog[]>([])
  const [isHistoryOpen, setIsHistoryOpen] = useState(false)
  const [undoToast, setUndoToast] = useState<
    | { visible: boolean; message: string; actionType: 'info' }
    | {
        visible: boolean
        message: string
        actionType: 'delete'
        data: { card: Card; columnId: string; position: number }
      }
    | {
        visible: boolean
        message: string
        actionType: 'delete_column'
        data: { column: Column; position: number }
      }
    | {
        visible: boolean
        message: string
        actionType: 'add_column'
        data: { columnId: string }
      }
    | {
        visible: boolean
        message: string
        actionType: 'rename_column'
        data: { columnId: string; prevTitle: string }
      }
    | {
        visible: boolean
        message: string
        actionType: 'update_wip'
        data: { columnId: string; prevWipLimit: number | undefined }
      }
    | {
        visible: boolean
        message: string
        actionType: 'move'
        data: {
          cardId: string
          fromColumnId: string
          fromIndex: number
          toColumnId: string
        }
      }
    | null
  >(null)

  const pendingDeletesRef = useRef<
    Map<
      string,
      {
        timerId: ReturnType<typeof setTimeout>
        card: Card
        columnId: string
        position: number
        ownerId: string
      }
    >
  >(new Map())
  const pendingColumnDeletesRef = useRef<
    Map<
      string,
      {
        timerId: ReturnType<typeof setTimeout>
        column: Column
        position: number
        ownerId: string
      }
    >
  >(new Map())
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const prevUserIdRef = useRef<string | null>(null)
  const activeBoardIdRef = useRef<string | null>(null)
  const cardUpdateQueuesRef = useRef<Map<string, Promise<void>>>(new Map())
  const boardLoadInFlightRef = useRef<Map<string, Promise<BoardRow>>>(new Map())
  const countedEarlyIdsRef = useRef<Set<string>>(new Set())

  const showToastWithTimeout = useCallback(
    (
      nextToast:
        | { visible: boolean; message: string; actionType: 'info' }
        | {
            visible: boolean
            message: string
            actionType: 'delete'
            data: { card: Card; columnId: string; position: number }
          }
        | {
            visible: boolean
            message: string
            actionType: 'delete_column'
            data: { column: Column; position: number }
          }
        | {
            visible: boolean
            message: string
            actionType: 'add_column'
            data: { columnId: string }
          }
        | {
            visible: boolean
            message: string
            actionType: 'rename_column'
            data: { columnId: string; prevTitle: string }
          }
        | {
            visible: boolean
            message: string
            actionType: 'update_wip'
            data: { columnId: string; prevWipLimit: number | undefined }
          }
        | {
            visible: boolean
            message: string
            actionType: 'move'
            data: {
              cardId: string
              fromColumnId: string
              fromIndex: number
              toColumnId: string
            }
          },
      durationMs = 6000,
    ) => {
      if (toastTimeoutRef.current) {
        clearTimeout(toastTimeoutRef.current)
      }
      setUndoToast(nextToast)
      toastTimeoutRef.current = setTimeout(() => {
        setUndoToast((curr) => (curr === nextToast ? null : curr))
        toastTimeoutRef.current = null
      }, durationMs)
    },
    [],
  )

  const flushPendingDeletes = useCallback(async () => {
    const colEntries = Array.from(pendingColumnDeletesRef.current.values())
    const deletingColIds = new Set(colEntries.map((e) => e.column.id))
    pendingColumnDeletesRef.current.clear()
    colEntries.forEach((e) => clearTimeout(e.timerId))

    const cardEntries = Array.from(pendingDeletesRef.current.values())
    pendingDeletesRef.current.clear()
    cardEntries.forEach((e) => clearTimeout(e.timerId))

    if (colEntries.length > 0) {
      await Promise.allSettled(
        colEntries.map((e) =>
          supabase.from('columns').delete().eq('id', e.column.id).eq('owner_id', e.ownerId),
        ),
      )
    }

    const remainingCardEntries = cardEntries.filter((e) => !deletingColIds.has(e.columnId))
    if (remainingCardEntries.length > 0) {
      await Promise.allSettled(
        remainingCardEntries.map((e) =>
          supabase.from('cards').delete().eq('id', e.card.id).eq('owner_id', e.ownerId),
        ),
      )
    }
  }, [])

  // Check if push is already enabled
  useEffect(() => {
    if ('serviceWorker' in navigator && 'PushManager' in window) {
      navigator.serviceWorker.ready.then((registration) => {
        registration.pushManager.getSubscription().then((subscription) => {
          setIsPushEnabled(!!subscription)
        })
      })
    }
  }, [])

  const handleSubscribeToPush = async () => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
      setBoardError('Push notifications are not supported by your browser.')
      return
    }

    try {
      setIsSubscribing(true)
      const permission = await Notification.requestPermission()
      
      if (permission !== 'granted') {
        setBoardError('You must grant permission to receive notifications.')
        setIsSubscribing(false)
        return
      }

      const registration = await navigator.serviceWorker.ready
      const vapidPublicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY
      
      if (!vapidPublicKey) {
        setBoardError("Notifications aren't available right now. Please try again later.")
        setIsSubscribing(false)
        return
      }

      const convertedVapidKey = urlBase64ToUint8Array(vapidPublicKey)

      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: convertedVapidKey
      })

      // Send to Supabase
      const { error } = await supabase.from('push_subscriptions').upsert({
        user_id: user?.id,
        subscription: subscription.toJSON()
      }, { onConflict: 'user_id' })

      if (error) throw error

      setIsPushEnabled(true)
      showToastWithTimeout({
        visible: true,
        message: 'Push notifications enabled!',
        actionType: 'info',
      }, 4500)
    } catch (err: unknown) {
      setBoardError(getFriendlyAppError(err, 'notifications'))
    } finally {
      setIsSubscribing(false)
    }
  }

  const columnsRef = useRef(columns)
  useEffect(() => {
    columnsRef.current = columns
  }, [columns])

  useEffect(() => {
    activeBoardIdRef.current = boardId
  }, [boardId])

  const newCardTitlesRef = useRef(newCardTitles)
  useEffect(() => {
    newCardTitlesRef.current = newCardTitles
  }, [newCardTitles])

  const newCardClassificationsRef = useRef(newCardClassifications)
  useEffect(() => {
    newCardClassificationsRef.current = newCardClassifications
  }, [newCardClassifications])

  const newColumnTitleRef = useRef(newColumnTitle)
  useEffect(() => {
    newColumnTitleRef.current = newColumnTitle
  }, [newColumnTitle])

  const [isScrollbarVisible, setIsScrollbarVisible] = useState(false)
  const scrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scrollContainerRef = useRef<HTMLDivElement>(null) 

  useEffect(() => {
    if (user) {
      // When logged in, strictly apply their explicit saved preference
      document.documentElement.classList.toggle('dark', isDarkMode)
      localStorage.setItem('kanban-dark-mode', String(isDarkMode))
    } else {
      // When logged out, ignore the saved setting and ask the browser for its native theme
      const systemPrefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
      document.documentElement.classList.toggle('dark', systemPrefersDark)
    }
  }, [isDarkMode, user])

  const resetUserScopedState = useCallback((clearRecovery: boolean) => {
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current)
      toastTimeoutRef.current = null
    }
    countedEarlyIdsRef.current.clear()
    cardUpdateQueuesRef.current.clear()
    activeBoardIdRef.current = null
    setBoardId(null)
    setColumns(initialColumns)
    setNewCardTitles({})
    setNewCardClassifications({})
    setNewColumnTitle('')
    setSearchQuery('')
    setSearchFilter('all')
    setSortByDueDate(false)
    setIsShowingStats(false)
    setIsMenuOpen(false)
    setIsHistoryOpen(false)
    setActivityLogs([])
    setEarlyCompletionsCount(0)
    setBoardError('')
    setUndoToast(null)
    setIsBoardLoading(false)
    if (clearRecovery) setIsPasswordRecovery(false)
  }, [])

  useEffect(() => {
    if (!isSupabaseConfigured) {
      return
    }

    let isMounted = true

    supabase.auth.getSession().then(({ data }) => {
      if (!isMounted) return
      const nextUser = data.session?.user ?? null
      prevUserIdRef.current = nextUser?.id ?? null
      setUser(nextUser)
      setIsAuthLoading(false)
    })

    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      if (!isMounted) return
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecovery(true)
      }
      const nextUser = session?.user ?? null
      const nextId = nextUser?.id ?? null
      const prevId = prevUserIdRef.current
      prevUserIdRef.current = nextId

      if (prevId && prevId !== nextId) {
        void flushPendingDeletes()
        resetUserScopedState(!nextId)
      }

      setUser((prevUser) => {
        // Only trigger a state change if the actual user ID changed (ignores background token refreshes)
        if (prevUser?.id === nextId) {
          return prevUser
        }
        return nextUser
      })
      setIsAuthLoading(false)
    })

    return () => {
      isMounted = false
      listener.subscription.unsubscribe()
    }
  }, [flushPendingDeletes, resetUserScopedState])

  useEffect(() => {
    if (!user || !isSupabaseConfigured) return
    let isMounted = true

    async function ensureBoard(currentUser: User): Promise<BoardRow> {
      const existingPromise = boardLoadInFlightRef.current.get(currentUser.id)
      if (existingPromise) return existingPromise

      const promise = (async () => {
        const { data: existingBoard, error: boardFetchError } = await supabase
          .from('boards')
          .select('id, title')
          .eq('owner_id', currentUser.id)
          .order('created_at', { ascending: true })
          .limit(1)
          .maybeSingle<BoardRow>()

        if (boardFetchError) throw boardFetchError
        if (existingBoard) return existingBoard

        const { data: createdBoard, error: boardCreateError } = await supabase
          .from('boards')
          .insert({
            owner_id: currentUser.id,
            title: 'Northstar Board',
          })
          .select('id, title')
          .single<BoardRow>()

        if (boardCreateError) throw boardCreateError
        return createdBoard
      })()

      boardLoadInFlightRef.current.set(currentUser.id, promise)
      try {
        return await promise
      } finally {
        boardLoadInFlightRef.current.delete(currentUser.id)
      }
    }

    async function loadBoardData(currentUser: User) {
      if (columnsRef.current.length === 0) {
        setIsBoardLoading(true)
      }
      setBoardError('')

      const activeBoard = await ensureBoard(currentUser)

      const [{ data: columnRows, error: columnsError }, { data: cardRows, error: cardsError }, { data: statsData }] =
        await Promise.all([
          supabase
            .from('columns')
            .select('id, title, accent, position, wip_limit')
            .eq('board_id', activeBoard.id)
            .eq('owner_id', currentUser.id)
            .order('position', { ascending: true }),
          supabase
            .from('cards')
            .select('id, column_id, title, description, due, classification, position')
            .eq('owner_id', currentUser.id)
            .order('position', { ascending: true }),
          supabase
            .from('user_stats')
            .select('early_completions_count')
            .eq('user_id', currentUser.id)
            .maybeSingle(),
        ])

      if (columnsError) throw columnsError
      if (cardsError) throw cardsError
      if (!isMounted) return

      setEarlyCompletionsCount(
        typeof statsData?.early_completions_count === 'number'
          ? statsData.early_completions_count
          : 0,
      )

      const visibleColumnRows = ((columnRows ?? []) as ColumnRow[]).filter(
        (row) => !pendingColumnDeletesRef.current.has(row.id),
      )
      const visibleCardRows = ((cardRows ?? []) as CardRow[]).filter(
        (row) =>
          !pendingDeletesRef.current.has(row.id) &&
          !pendingColumnDeletesRef.current.has(row.column_id),
      )

      activeBoardIdRef.current = activeBoard.id
      setBoardId(activeBoard.id)
      setColumns(
        mapBoardRowsToColumns(visibleColumnRows, visibleCardRows),
      )
      setIsBoardLoading(false)
    }

    loadBoardData(user).catch((error: unknown) => {
      if (!isMounted) return
      setBoardError(getFriendlyAppError(error, 'load_board'))
      setIsBoardLoading(false)
    })

    return () => {
      isMounted = false
    }
  }, [user])

  // Silently refresh data when the user switches back to this tab
  useEffect(() => {
    let cancelled = false
    const activeUserId = user?.id ?? null
    const activeBoardId = boardId

    function handleVisibilityChange() {
      if (
        document.visibilityState === 'visible' &&
        activeUserId &&
        activeBoardId &&
        isSupabaseConfigured
      ) {
        Promise.all([
          supabase
            .from('columns')
            .select('id, title, accent, position, wip_limit')
            .eq('board_id', activeBoardId)
            .eq('owner_id', activeUserId)
            .order('position', { ascending: true }),
          supabase
            .from('cards')
            .select('id, column_id, title, description, due, classification, position')
            .eq('owner_id', activeUserId)
            .order('position', { ascending: true }),
          supabase
            .from('user_stats')
            .select('early_completions_count')
            .eq('user_id', activeUserId)
            .maybeSingle(),
        ])
          .then(([colRes, cardRes, statsRes]) => {
            if (
              cancelled ||
              prevUserIdRef.current !== activeUserId ||
              activeBoardIdRef.current !== activeBoardId
            ) {
              return
            }
            if (!colRes.error && !cardRes.error && colRes.data && cardRes.data) {
              const visibleColumnRows = (colRes.data as ColumnRow[]).filter(
                (row) => !pendingColumnDeletesRef.current.has(row.id),
              )
              const visibleCardRows = (cardRes.data as CardRow[]).filter(
                (row) =>
                  !pendingDeletesRef.current.has(row.id) &&
                  !pendingColumnDeletesRef.current.has(row.column_id),
              )
              setColumns(
                mapBoardRowsToColumns(visibleColumnRows, visibleCardRows),
              )
            }
            if (!statsRes.error && typeof statsRes.data?.early_completions_count === 'number') {
              setEarlyCompletionsCount(statsRes.data.early_completions_count)
            }
          })
          .catch(() => {
            // Silently ignore transient refresh errors on tab focus
          })
      }
    }

    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  }, [user, boardId])

  const fetchActivityLogs = useCallback(async () => {
    if (!boardId) return
    const { data, error } = await supabase
      .from('activity_logs')
      .select('*')
      .eq('board_id', boardId)
      .order('created_at', { ascending: false })
      .limit(20)

    if (error) {
      setBoardError(getFriendlyAppError(error, 'history'))
    } else if (data) {
      setActivityLogs(data as ActivityLog[])
    }
  }, [boardId])

  useEffect(() => {
    const pendingDeletes = pendingDeletesRef.current
    const pendingColumnDeletes = pendingColumnDeletesRef.current
    return () => {
      pendingDeletes.forEach((entry) => clearTimeout(entry.timerId))
      pendingColumnDeletes.forEach((entry) => clearTimeout(entry.timerId))
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current)
    }
  }, [])

  useEffect(() => {
    if (!user || !boardId) return

    const channel = supabase
      .channel('kanban-realtime')
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'activity_logs',
          filter: `board_id=eq.${boardId}`,
        },
        (payload) => {
          const newLog = payload.new as ActivityLog
          setActivityLogs((prev) => {
            if (prev.some((log) => log.id === newLog.id)) return prev
            return [newLog, ...prev].slice(0, 20)
          })
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'columns',
          filter: `board_id=eq.${boardId}`,
        },
        (payload) => {
          const { eventType, new: newRow, old: oldRow } = payload

          if (eventType === 'INSERT') {
            const col = newRow as ColumnRow
            if (pendingColumnDeletesRef.current.has(col.id)) return
            setColumns((prev) => {
              if (prev.some((c) => c.id === col.id)) return prev
              return [
                ...prev,
                {
                  id: col.id,
                  title: col.title,
                  accent: col.accent,
                  position: col.position,
                  wipLimit: col.wip_limit ?? undefined,
                  cards: [],
                },
              ].sort((a, b) => a.position - b.position)
            })
          } else if (eventType === 'UPDATE') {
            const col = newRow as ColumnRow
            if (pendingColumnDeletesRef.current.has(col.id)) return
            setColumns((prev) => {
              const updated = prev.map((c) => {
                if (c.id === col.id) {
                  return {
                    ...c,
                    title: col.title,
                    accent: col.accent,
                    position: col.position,
                    wipLimit: col.wip_limit !== undefined ? (col.wip_limit ?? undefined) : c.wipLimit,
                  }
                }
                return c
              })
              return [...updated].sort((a, b) => a.position - b.position)
            })
          } else if (eventType === 'DELETE') {
            const col = oldRow as { id: string }
            setColumns((prev) => prev.filter((c) => c.id !== col.id))
          }
        },
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'cards',
          filter: `owner_id=eq.${user.id}`,
        },
        (payload) => {
          const { eventType, new: newRow, old: oldRow } = payload

          if (eventType === 'INSERT') {
            const card = newRow as CardRow
            if (
              pendingDeletesRef.current.has(card.id) ||
              pendingColumnDeletesRef.current.has(card.column_id)
            ) {
              return
            }
            setColumns((prev) =>
              prev.map((col) => {
                if (col.id !== card.column_id) return col
                if (col.cards.some((c) => c.id === card.id)) return col
                return {
                  ...col,
                  cards: [
                    ...col.cards,
                    parseCardMetadata(card),
                  ].sort((a, b) => a.position - b.position),
                }
              }),
            )
          } else if (eventType === 'UPDATE') {
            const card = newRow as CardRow
            if (
              pendingDeletesRef.current.has(card.id) ||
              pendingColumnDeletesRef.current.has(card.column_id)
            ) {
              return
            }
            setColumns((prev) => {
              const cleaned = prev.map((col) => {
                const hasCard = col.cards.some((c) => c.id === card.id)
                if (hasCard && col.id !== card.column_id) {
                  return {
                    ...col,
                    cards: col.cards.filter((c) => c.id !== card.id),
                  }
                }
                return col
              })

              return cleaned.map((col) => {
                if (col.id !== card.column_id) return col

                const exists = col.cards.some((c) => c.id === card.id)
                const updatedCard: Card = parseCardMetadata(card)

                const nextCards = exists
                  ? col.cards.map((c) => (c.id === card.id ? updatedCard : c))
                  : [...col.cards, updatedCard]

                return {
                  ...col,
                  cards: nextCards.sort((a, b) => a.position - b.position),
                }
              })
            })
          } else if (eventType === 'DELETE') {
            const card = oldRow as { id: string }
            setColumns((prev) =>
              prev.map((col) => ({
                ...col,
                cards: col.cards.filter((c) => c.id !== card.id),
              })),
            )
          }
        },
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [user, boardId])

  // Proximity scrollbar logic
  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      // If cursor is within the bottom 150px of the window
      const isNearBottom = window.innerHeight - e.clientY < 150

      if (isNearBottom) {
        if (!isScrollbarVisible) setIsScrollbarVisible(true)
        if (scrollTimeoutRef.current) {
          clearTimeout(scrollTimeoutRef.current)
          scrollTimeoutRef.current = null
        }
      } else {
        // If not near bottom, start 5-second countdown to hide
        if (isScrollbarVisible && !scrollTimeoutRef.current) {
          scrollTimeoutRef.current = setTimeout(() => {
            setIsScrollbarVisible(false)
            scrollTimeoutRef.current = null // <-- Missing reset added here
          }, 5000)
        }
      }
    }

    window.addEventListener('mousemove', handleMouseMove)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      if (scrollTimeoutRef.current) {
        clearTimeout(scrollTimeoutRef.current)
        scrollTimeoutRef.current = null // <-- Missing reset added here
      }
    }
  }, [isScrollbarVisible])

  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: {
        distance: 5,
      },
    }),
    useSensor(TouchSensor, {
      activationConstraint: {
        delay: 250,
        tolerance: 5,
      },
    }),
  )
  const totalCards = columns.reduce((sum, column) => sum + column.cards.length, 0)
  const doneCards = columns.reduce(
    (sum, column) =>
      sum + column.cards.filter((card) => card.classification === 'Done' || card.progress === 'Done').length,
    0,
  )
  
  const overdueCards = columns.reduce((sum, column) => {
    const today = new Date()
    today.setHours(0, 0, 0, 0)
    return sum + column.cards.filter(card => {
      if (!card.due) return false
      const isDone = card.progress === 'Done' || card.classification === 'Done'
      if (isDone) return false
      const dueDate = parseLocalDate(card.due)
      return dueDate !== null && dueDate.getTime() < today.getTime()
    }).length
  }, 0)

  const visibleColumns = useMemo(() => {
    let filtered = columns

    const query = searchQuery.trim().toLowerCase()

    // 1. Handle Filtering
    if (query) {
      filtered = columns
        .map((column) => {
          const laneMatches = (searchFilter === 'all' || searchFilter === 'lane') && column.title.toLowerCase().includes(query)

          // If searching exclusively for lanes, return the whole lane if it matches, else hide it
          if (searchFilter === 'lane') {
             if (laneMatches) return column
             return null
          }

          // Otherwise, filter the cards based on the selected criteria
          const filteredCards = column.cards.filter((card) => {
            if (searchFilter === 'all') {
              const titleMatch = card.title.toLowerCase().includes(query)
              const descMatch = (card.description ?? '').toLowerCase().includes(query)
              const dueMatch = (card.due ?? '').toLowerCase().includes(query)
              const classMatch = card.classification.toLowerCase().startsWith(query)
              return titleMatch || descMatch || dueMatch || classMatch
            }
            if (searchFilter === 'title') {
              return card.title.toLowerCase().includes(query)
            }
            if (searchFilter === 'classification') {
              return card.classification.toLowerCase().startsWith(query)
            }
            return false
          })

          // If the lane name matched a global search, keep all its cards
          if (laneMatches) return column
          
          if (filteredCards.length === 0) return null

          return {
            ...column,
            cards: filteredCards,
          }
        })
        .filter((column): column is Column => column !== null)
    }

    // 2. Handle Sorting
    if (sortByDueDate) {
      // First, sort the cards within each individual lane
      filtered = filtered.map((column) => {
        const sortedCards = [...column.cards].sort((a, b) => {
          const dateA = parseLocalDate(a.due)
          const dateB = parseLocalDate(b.due)
          if (!dateA && !dateB) return 0
          if (!dateA) return 1
          if (!dateB) return -1
          return dateA.getTime() - dateB.getTime()
        })
        return { ...column, cards: sortedCards }
      })

      // Second, sort the lanes from left-to-right based on their earliest card
      filtered = [...filtered].sort((colA, colB) => {
        const dateA = parseLocalDate(colA.cards[0]?.due)
        const dateB = parseLocalDate(colB.cards[0]?.due)
        if (!dateA && !dateB) return 0
        if (!dateA) return 1
        if (!dateB) return -1
        return dateA.getTime() - dateB.getTime()
      })
    }

    return filtered
  }, [columns, searchQuery, searchFilter, sortByDueDate])



  const addCard = useCallback(async (columnId: string) => {
    if (!user) return

    const cardTitle = (newCardTitlesRef.current[columnId] ?? '').trim()
    if (!cardTitle) return

    const classification = (newCardClassificationsRef.current[columnId] ?? 'Planning').trim() || 'Planning'
    const targetColumn = columnsRef.current.find((column) => column.id === columnId)
    const position = targetColumn?.cards.length ?? 0

    const { data: createdCard, error } = await supabase
      .from('cards')
      .insert({
        column_id: columnId,
        owner_id: user.id,
        title: cardTitle,
        classification,
        position,
      })
      .select('id, column_id, title, description, due, classification, position')
      .single<CardRow>()

    if (error) {
      setBoardError(getFriendlyAppError(error, 'add_card'))
      return
    }

    setColumns((previousColumns) =>
      previousColumns.map((column) =>
        column.id === columnId
          ? column.cards.some((c) => c.id === createdCard.id)
            ? column
            : {
                ...column,
                cards: [
                  ...column.cards,
                  parseCardMetadata(createdCard),
                ],
              }
          : column,
      ),
    )

    setNewCardTitles((previousTitles) => ({
      ...previousTitles,
      [columnId]: '',
    }))
  }, [user])

  const deleteCard = useCallback((columnId: string, cardId: string) => {
    if (!user) return
    if (pendingDeletesRef.current.has(cardId)) return

    const ownerId = user.id
    const targetColumn = columnsRef.current.find((col) => col.id === columnId)
    const cardIndex = targetColumn?.cards.findIndex((c) => c.id === cardId) ?? -1
    const card = targetColumn?.cards[cardIndex]

    if (!card) return

    setColumns((previousColumns) =>
      previousColumns.map((column) =>
        column.id === columnId
          ? {
              ...column,
              cards: column.cards.filter((c) => c.id !== cardId),
            }
          : column,
      ),
    )

    const timerId = setTimeout(async () => {
      pendingDeletesRef.current.delete(cardId)
      const { error } = await supabase
        .from('cards')
        .delete()
        .eq('id', cardId)
        .eq('owner_id', ownerId)
      if (error) {
        if (prevUserIdRef.current !== ownerId) return
        setBoardError(getFriendlyAppError(error, 'delete_card'))
        setColumns((prev) =>
          prev.map((col) => {
            if (col.id !== columnId || col.cards.some((c) => c.id === card.id)) return col
            const nextCards = [...col.cards]
            nextCards.splice(Math.min(cardIndex, nextCards.length), 0, card)
            return { ...col, cards: nextCards }
          }),
        )
      }
    }, 6000)

    pendingDeletesRef.current.set(cardId, {
      timerId,
      card,
      columnId,
      position: cardIndex,
      ownerId,
    })

    showToastWithTimeout({
      visible: true,
      message: `Deleted "${card.title}"`,
      actionType: 'delete',
      data: { card, columnId, position: cardIndex },
    })
  }, [user, showToastWithTimeout])

  const updateCard = useCallback(
    (columnId: string, cardId: string, updates: CardUpdateInput) => {
      if (!user) return Promise.resolve()
      const ownerId = user.id
      const prevPromise = cardUpdateQueuesRef.current.get(cardId) ?? Promise.resolve()

      const run = async () => {
        if (prevUserIdRef.current !== ownerId) return

        // Read the latest card state from columnsRef (falling back across columns if moved)
        let targetColumn = columnsRef.current.find((col) => col.id === columnId)
        let currentCard = targetColumn?.cards.find((c) => c.id === cardId)
        if (!currentCard) {
          targetColumn = columnsRef.current.find((col) => col.cards.some((c) => c.id === cardId))
          currentCard = targetColumn?.cards.find((c) => c.id === cardId)
        }
        if (!currentCard) return

        const newTitle = updates.title !== undefined ? updates.title : currentCard.title
        const newClassification =
          updates.classification !== undefined ? updates.classification : currentCard.classification
        const newDescription =
          updates.description === null
            ? undefined
            : updates.description !== undefined
            ? updates.description
            : currentCard.description
        const newDue =
          updates.due === null
            ? undefined
            : updates.due !== undefined
            ? updates.due
            : currentCard.due
        const newProgress =
          updates.progress !== undefined
            ? updates.progress
            : (currentCard.progress ?? 'Yet to be started')

        const descriptionJson = serializeCardMetadata(newDescription, newDue, newProgress)

        const { error } = await supabase
          .from('cards')
          .update({
            title: newTitle,
            classification: newClassification,
            description: descriptionJson,
            due: newDue || null,
          })
          .eq('id', cardId)
          .eq('owner_id', ownerId)

        if (prevUserIdRef.current !== ownerId) return

        if (error) {
          setBoardError(getFriendlyAppError(error, 'update_card'))
          return
        }

        // Check if this was marked as done early
        const wasDone = currentCard.progress === 'Done' || currentCard.classification === 'Done'
        const isNowDone = newProgress === 'Done' || newClassification === 'Done'

        if (!wasDone && isNowDone && newDue && !countedEarlyIdsRef.current.has(cardId)) {
          const dueDate = parseLocalDate(newDue)
          const today = new Date()
          today.setHours(0, 0, 0, 0)

          if (dueDate && today.getTime() <= dueDate.getTime()) {
            countedEarlyIdsRef.current.add(cardId)
            // Idempotent server-side RPC (deduplicates per card_id across sessions/devices)
            supabase.rpc('record_early_completion', { p_card_id: cardId }).then(({ data: nextCount, error: rpcError }) => {
              if (prevUserIdRef.current !== ownerId) return
              if (rpcError) {
                countedEarlyIdsRef.current.delete(cardId)
                console.error('Failed to record early completion:', rpcError)
                return
              }
              if (typeof nextCount === 'number') {
                setEarlyCompletionsCount(nextCount)
              }
            })
          }
        }

        const applyCardPatch = (cols: Column[]): Column[] =>
          cols.map((col) => {
            if (!col.cards.some((c) => c.id === cardId)) return col
            return {
              ...col,
              cards: col.cards.map((c) =>
                c.id !== cardId
                  ? c
                  : {
                      ...c,
                      title: newTitle,
                      classification: newClassification,
                      description: newDescription,
                      due: newDue,
                      progress: newProgress,
                    },
              ),
            }
          })

        // Update ref synchronously so the next queued edit for this card sees these values
        columnsRef.current = applyCardPatch(columnsRef.current)
        setColumns(applyCardPatch)
      }

      const nextPromise = prevPromise.then(run, run)
      cardUpdateQueuesRef.current.set(cardId, nextPromise)
      void nextPromise.finally(() => {
        if (cardUpdateQueuesRef.current.get(cardId) === nextPromise) {
          cardUpdateQueuesRef.current.delete(cardId)
        }
      })
      return nextPromise
    },
    [user],
  )

  const updateWipLimit = useCallback(
    async (columnId: string, wipLimit: number | undefined, silentToast = false) => {
      if (!user) return
      const ownerId = user.id
      const targetCol = columnsRef.current.find((c) => c.id === columnId)
      if (!targetCol) return
      const normalizedPrev =
        targetCol.wipLimit !== undefined && targetCol.wipLimit > 0 ? targetCol.wipLimit : undefined
      const normalizedNext = wipLimit !== undefined && wipLimit > 0 ? wipLimit : undefined
      if (normalizedPrev === normalizedNext) return

      setColumns((previousColumns) =>
        previousColumns.map((column) =>
          column.id === columnId ? { ...column, wipLimit: normalizedNext } : column,
        ),
      )

      const { error } = await supabase
        .from('columns')
        .update({ wip_limit: normalizedNext ?? null })
        .eq('id', columnId)
        .eq('owner_id', ownerId)

      if (prevUserIdRef.current !== ownerId) return

      if (error) {
        setColumns((previousColumns) =>
          previousColumns.map((column) =>
            column.id === columnId ? { ...column, wipLimit: normalizedPrev } : column,
          ),
        )
        setBoardError(getFriendlyAppError(error, 'update_wip'))
        return
      }

      if (!silentToast) {
        const nextLabel = normalizedNext !== undefined ? String(normalizedNext) : 'None'
        showToastWithTimeout({
          visible: true,
          message: `WIP limit set to ${nextLabel}`,
          actionType: 'update_wip',
          data: { columnId, prevWipLimit: normalizedPrev },
        })
      }
    },
    [user, showToastWithTimeout],
  )

  const addColumn = useCallback(async (titleInput?: string) => {
    if (!user) {
      setBoardError('User session not found. Please sign in.')
      return
    }
    if (!boardId) {
      if (!boardError) {
        setBoardError('Kanban board is still loading. Please wait a moment.')
      }
      return
    }

    const title = titleInput?.trim() || newColumnTitleRef.current.trim()
    const position = columnsRef.current.length
    const nextTitle = title || `Untitled lane ${position + 1}`
    const accent = COLUMN_ACCENTS[position % COLUMN_ACCENTS.length]

    const { data: createdColumn, error } = await supabase
      .from('columns')
      .insert({
        board_id: boardId,
        owner_id: user.id,
        title: nextTitle,
        accent,
        position,
      })
      .select('id, title, accent, position, wip_limit')
      .single<ColumnRow>()

    if (error) {
      setBoardError(getFriendlyAppError(error, 'add_column'))
      return
    }

    setColumns((previousColumns) =>
      previousColumns.some((c) => c.id === createdColumn.id)
        ? previousColumns
        : [
            ...previousColumns,
            {
              id: createdColumn.id,
              title: createdColumn.title,
              accent: createdColumn.accent,
              position: createdColumn.position,
              wipLimit: createdColumn.wip_limit ?? undefined,
              cards: [],
            },
          ],
    )

    setNewColumnTitle('')
    showToastWithTimeout({
      visible: true,
      message: `Created lane "${createdColumn.title}"`,
      actionType: 'add_column',
      data: { columnId: createdColumn.id },
    })

    setTimeout(() => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTo({
          left: scrollContainerRef.current.scrollWidth,
          behavior: 'smooth',
        })
      }
    }, 100)
  }, [user, boardId, boardError, showToastWithTimeout])

  const renameColumn = useCallback(
    async (columnId: string, title: string, silentToast = false) => {
      if (!user) return
      const targetCol = columnsRef.current.find((c) => c.id === columnId)
      if (!targetCol) return
      const prevTitle = targetCol.title
      if (prevTitle === title) return

      setColumns((previousColumns) =>
        previousColumns.map((column) =>
          column.id === columnId ? { ...column, title } : column,
        ),
      )

      const { error } = await supabase
        .from('columns')
        .update({ title })
        .eq('id', columnId)
        .eq('owner_id', user.id)

      if (error) {
        setColumns((previousColumns) =>
          previousColumns.map((column) =>
            column.id === columnId ? { ...column, title: prevTitle } : column,
          ),
        )
        setBoardError(getFriendlyAppError(error, 'rename_column'))
        return
      }

      if (!silentToast) {
        showToastWithTimeout({
          visible: true,
          message: `Renamed lane to "${title}"`,
          actionType: 'rename_column',
          data: { columnId, prevTitle },
        })
      }
    },
    [user, showToastWithTimeout],
  )

  const deleteColumn = useCallback((columnId: string) => {
    if (!user) return
    if (pendingColumnDeletesRef.current.has(columnId)) return

    const colIndex = columnsRef.current.findIndex((c) => c.id === columnId)
    const targetCol = colIndex >= 0 ? columnsRef.current[colIndex] : undefined
    if (!targetCol) return

    if (targetCol.cards.length > 0) {
      const cardNote = `This removes ${targetCol.cards.length} card${targetCol.cards.length === 1 ? '' : 's'} inside it. You will have 6 seconds to undo.`
      if (!window.confirm(`Delete "${targetCol.title}"?\n\n${cardNote}`)) {
        return
      }
    }

    const ownerId = user.id
    const snapshotCol: Column = {
      ...targetCol,
      cards: targetCol.cards.map((c) => ({ ...c })),
    }

    setColumns((previousColumns) =>
      previousColumns.filter((column) => column.id !== columnId),
    )

    const timerId = setTimeout(async () => {
      pendingColumnDeletesRef.current.delete(columnId)
      // Cancel stray child card timers only once the column delete commits
      for (const [pendingCardId, pendingCard] of pendingDeletesRef.current.entries()) {
        if (pendingCard.columnId === columnId) {
          clearTimeout(pendingCard.timerId)
          pendingDeletesRef.current.delete(pendingCardId)
        }
      }

      const { error } = await supabase
        .from('columns')
        .delete()
        .eq('id', columnId)
        .eq('owner_id', ownerId)

      if (error) {
        if (prevUserIdRef.current !== ownerId) return
        setBoardError(getFriendlyAppError(error, 'delete_column'))
        setColumns((previousColumns) => {
          if (previousColumns.some((c) => c.id === snapshotCol.id)) return previousColumns
          const next = [...previousColumns]
          next.splice(Math.min(colIndex, next.length), 0, snapshotCol)
          return next
        })
      }
    }, 6000)

    pendingColumnDeletesRef.current.set(columnId, {
      timerId,
      column: snapshotCol,
      position: colIndex,
      ownerId,
    })

    const countSuffix =
      snapshotCol.cards.length > 0
        ? ` (${snapshotCol.cards.length} ${snapshotCol.cards.length === 1 ? 'card' : 'cards'})`
        : ''
    showToastWithTimeout({
      visible: true,
      message: `Deleted lane "${snapshotCol.title}"${countSuffix}`,
      actionType: 'delete_column',
      data: { column: snapshotCol, position: colIndex },
    })
  }, [user, showToastWithTimeout])

  const updateNewCardTitle = useCallback((columnId: string, title: string) => {
    setNewCardTitles((previousTitles) => ({
      ...previousTitles,
      [columnId]: title,
    }))
  }, [])

  const updateNewCardClassification = useCallback((
    columnId: string,
    classification: Classification,
  ) => {
    setNewCardClassifications((previousClassifications) => ({
      ...previousClassifications,
      [columnId]: classification,
    }))
  }, [])

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const activeId = String(event.active.id)
    const sourceColumnId = event.active.data.current?.columnId as string | undefined

    if (!sourceColumnId) return

    const sourceColumn = columnsRef.current.find((column) => column.id === sourceColumnId)
    const card = sourceColumn?.cards.find((item) => item.id === activeId)

    if (card) {
      setActiveCard(card)
    }
  }, [])

  const handleDragEnd = useCallback(async (event: DragEndEvent) => {
    setActiveCard(null)
    if (!user || sortByDueDate) return

    const { active, over } = event
    if (!over) return

    const activeId = String(active.id)
    const overId = String(over.id)
    const sourceColumnId = active.data.current?.columnId as string | undefined
    const targetColumnId =
      (over.data.current?.columnId as string | undefined) ?? overId

    if (!sourceColumnId || !targetColumnId) return

    if (sourceColumnId === targetColumnId && activeId === overId) return

    const prevColumns = columnsRef.current
    const sourceCol = prevColumns.find((column) => column.id === sourceColumnId)
    const fromIndex = sourceCol?.cards.findIndex((card) => card.id === activeId) ?? -1
    if (fromIndex === -1) return

    let nextColumns: Column[]

    if (sourceColumnId === targetColumnId) {
      nextColumns = normalizeCardPositions(
        prevColumns.map((column) => {
          if (column.id !== sourceColumnId) return column

          const oldIndex = column.cards.findIndex((card) => card.id === activeId)
          const newIndex = column.cards.findIndex((card) => card.id === overId)

          if (oldIndex === -1) return column

          return {
            ...column,
            cards: arrayMove(
              column.cards,
              oldIndex,
              newIndex === -1 ? column.cards.length - 1 : newIndex,
            ),
          }
        }),
      )
    } else {
      const targetColumn = prevColumns.find((column) => column.id === targetColumnId)
      if (!sourceCol || !targetColumn) return

      const movingCard = sourceCol.cards[fromIndex]
      const isOverCard = over.data.current?.columnId !== undefined
      const targetIndex = isOverCard
        ? targetColumn.cards.findIndex((card) => card.id === overId)
        : targetColumn.cards.length

      nextColumns = normalizeCardPositions(
        prevColumns.map((column) => {
          if (column.id === sourceColumnId) {
            return {
              ...column,
              cards: column.cards.filter((card) => card.id !== activeId),
            }
          }

          if (column.id === targetColumnId) {
            const nextCards = [...column.cards]
            const insertionIndex = targetIndex === -1 ? nextCards.length : targetIndex
            nextCards.splice(insertionIndex, 0, movingCard)
            return {
              ...column,
              cards: nextCards,
            }
          }

          return column
        }),
      )
    }

    setColumns(nextColumns)

    try {
      await updateChangedCardPositions(prevColumns, nextColumns, user.id)

      showToastWithTimeout({
        visible: true,
        message: 'Card moved.',
        actionType: 'move',
        data: {
          cardId: activeId,
          fromColumnId: sourceColumnId,
          fromIndex,
          toColumnId: targetColumnId,
        },
      })
    } catch (error) {
      setColumns(prevColumns)
      setBoardError(getFriendlyAppError(error, 'move_card'))
    }
  }, [user, sortByDueDate, showToastWithTimeout])

  const handleUndo = useCallback(async () => {
    if (!undoToast || undoToast.actionType === 'info') return

    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current)
      toastTimeoutRef.current = null
    }

    if (undoToast.actionType === 'delete') {
      const { card, columnId, position } = undoToast.data
      const entry = pendingDeletesRef.current.get(card.id)
      if (!entry) {
        // Delete already committed — avoid resurrecting a phantom card
        setUndoToast(null)
        return
      }
      clearTimeout(entry.timerId)
      pendingDeletesRef.current.delete(card.id)

      setColumns((previousColumns) =>
        previousColumns.map((col) => {
          if (col.id !== columnId || col.cards.some((c) => c.id === card.id)) return col
          const nextCards = [...col.cards]
          nextCards.splice(Math.min(position, nextCards.length), 0, card)
          return {
            ...col,
            cards: nextCards,
          }
        }),
      )
    } else if (undoToast.actionType === 'delete_column') {
      const { column, position } = undoToast.data
      const entry = pendingColumnDeletesRef.current.get(column.id)
      if (!entry) {
        setUndoToast(null)
        return
      }
      clearTimeout(entry.timerId)
      pendingColumnDeletesRef.current.delete(column.id)

      setColumns((previousColumns) => {
        if (previousColumns.some((c) => c.id === column.id)) return previousColumns
        const next = [...previousColumns]
        next.splice(Math.min(position, next.length), 0, column)
        return next
      })
    } else if (undoToast.actionType === 'add_column' && user) {
      const { columnId } = undoToast.data
      const ownerId = user.id
      const colIndex = columnsRef.current.findIndex((c) => c.id === columnId)
      const targetCol = colIndex >= 0 ? columnsRef.current[colIndex] : undefined
      if (!targetCol) {
        setUndoToast(null)
        return
      }
      if (targetCol.cards.length > 0) {
        showToastWithTimeout({
          visible: true,
          message: `Kept lane "${targetCol.title}" because it already has ${targetCol.cards.length} ${targetCol.cards.length === 1 ? 'card' : 'cards'}.`,
          actionType: 'info',
        }, 4500)
        return
      }

      const snapshotCol: Column = {
        ...targetCol,
        cards: targetCol.cards.map((c) => ({ ...c })),
      }

      setColumns((previousColumns) => previousColumns.filter((c) => c.id !== columnId))
      const { error } = await supabase
        .from('columns')
        .delete()
        .eq('id', columnId)
        .eq('owner_id', ownerId)
      if (error) {
        if (prevUserIdRef.current !== ownerId) return
        setBoardError(getFriendlyAppError(error, 'delete_column'))
        setColumns((previousColumns) => {
          if (previousColumns.some((c) => c.id === snapshotCol.id)) return previousColumns
          const next = [...previousColumns]
          next.splice(Math.min(colIndex, next.length), 0, snapshotCol)
          return next
        })
      }
    } else if (undoToast.actionType === 'rename_column') {
      await renameColumn(undoToast.data.columnId, undoToast.data.prevTitle, true)
    } else if (undoToast.actionType === 'update_wip') {
      await updateWipLimit(undoToast.data.columnId, undoToast.data.prevWipLimit, true)
    } else if (undoToast.actionType === 'move' && user) {
      const { cardId, fromColumnId, fromIndex, toColumnId } = undoToast.data
      const currentColumns = columnsRef.current
      const movedCard = currentColumns
        .find((c) => c.id === toColumnId)
        ?.cards.find((c) => c.id === cardId)
      if (!movedCard) {
        setUndoToast(null)
        return
      }

      const revertedColumns = normalizeCardPositions(
        currentColumns.map((col) => {
          if (fromColumnId === toColumnId) {
            if (col.id !== fromColumnId) return col
            const without = col.cards.filter((c) => c.id !== cardId)
            without.splice(Math.min(fromIndex, without.length), 0, movedCard)
            return { ...col, cards: without }
          }
          if (col.id === toColumnId) {
            return { ...col, cards: col.cards.filter((c) => c.id !== cardId) }
          }
          if (col.id === fromColumnId) {
            const nextCards = [...col.cards]
            nextCards.splice(Math.min(fromIndex, nextCards.length), 0, movedCard)
            return { ...col, cards: nextCards }
          }
          return col
        }),
      )

      setColumns(revertedColumns)

      try {
        await updateChangedCardPositions(currentColumns, revertedColumns, user.id)
      } catch (error) {
        setColumns(currentColumns)
        setBoardError(getFriendlyAppError(error, 'move_card'))
      }
    }

    setUndoToast(null)
  }, [undoToast, user, renameColumn, updateWipLimit])

  async function handleSignOut() {
    setIsPasswordRecovery(false)
    await flushPendingDeletes()
    await supabase.auth.signOut()
  }

  if (!isSupabaseConfigured) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[radial-gradient(circle_at_top,_rgba(14,165,233,0.14),_transparent_30%),linear-gradient(180deg,_#f8fafc_0%,_#eef2ff_100%)] p-6 text-slate-900 dark:bg-[radial-gradient(circle_at_top,_rgba(14,165,233,0.12),_transparent_45%),linear-gradient(180deg,_#020617_0%,_#0f172a_100%)] dark:text-slate-100">
        <div className="max-w-md rounded-2xl border border-rose-200 bg-white/90 p-6 shadow-xl dark:border-rose-900/60 dark:bg-slate-900/90">
          <h1 className="text-lg font-bold text-rose-700 dark:text-rose-400">Setup Incomplete</h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
            This app isn&apos;t fully set up yet. Please try again later or contact support.
          </p>
        </div>
      </div>
    )
  }

  if (isAuthLoading || isBoardLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[radial-gradient(circle_at_top,_rgba(14,165,233,0.14),_transparent_30%),linear-gradient(180deg,_#f8fafc_0%,_#eef2ff_100%)] text-slate-900 dark:bg-[radial-gradient(circle_at_top,_rgba(14,165,233,0.12),_transparent_45%),linear-gradient(180deg,_#020617_0%,_#0f172a_100%)] dark:text-slate-100">
        <div className="inline-flex items-center gap-3 rounded-2xl border border-white/70 bg-white/85 px-5 py-4 text-sm font-semibold text-slate-700 shadow-[0_18px_48px_rgba(15,23,42,0.12)] dark:border-slate-700/60 dark:bg-slate-900/90 dark:text-slate-200">
          <Loader2 className="h-4 w-4 animate-spin text-cyan-700 dark:text-cyan-400" />
          Loading workspace
        </div>
      </div>
    )
  }

  if (!user || isPasswordRecovery) {
    return (
      <AuthScreen
        isRecoveryMode={isPasswordRecovery}
        onRecoveryComplete={() => setIsPasswordRecovery(false)}
      />
    )
  }

  return (
    <div className="h-screen overflow-hidden bg-[radial-gradient(circle_at_top,_rgba(14,165,233,0.14),_transparent_30%),linear-gradient(180deg,_#f8fafc_0%,_#eef2ff_100%)] text-slate-900 dark:bg-[radial-gradient(circle_at_top,_rgba(14,165,233,0.12),_transparent_45%),linear-gradient(180deg,_#020617_0%,_#0f172a_100%)] dark:text-slate-100">
      <div className="mx-auto flex h-full max-w-[1680px] flex-col px-4 py-4 sm:px-6 lg:px-8">
        <header className="relative z-40 rounded-[28px] border border-white/70 bg-white/80 px-5 py-4 shadow-[0_16px_48px_rgba(15,23,42,0.10)] backdrop-blur-xl dark:border-slate-700/60 dark:bg-slate-800/80">
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            {/* Left Side: Interactive Brand & Workspace */}
            <button
              type="button"
              onClick={() => setIsShowingStats((prev) => !prev)}
              className="group flex cursor-pointer items-center gap-4 rounded-2xl p-2 text-left transition hover:bg-slate-50 dark:hover:bg-slate-700/30 focus:outline-none"
              title="Click to toggle board statistics"
            >
              {/* Custom Image Logo Block */}
              <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl shadow-inner transition-transform group-hover:scale-105 group-active:scale-95">
                <img 
                  src="/favicon.png" 
                  alt="Northstar Logo" 
                  className="h-full w-full object-cover" 
                />
              </div>
              
              <div className="min-w-[14rem]">
                <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.24em] text-slate-500 transition-colors group-hover:text-cyan-600 dark:text-slate-400 dark:group-hover:text-cyan-400">
                  Kanban Workspace
                  <span className="opacity-0 transition-opacity duration-200 group-hover:opacity-100">
                    <RotateCcw className="h-3 w-3" />
                  </span>
                </p>
                
                <div className="mt-0.5 flex h-7 items-center">
                  {isShowingStats ? (
                    // The "Stats" View
                    <div className="flex flex-wrap items-center gap-2 sm:gap-3 animate-in fade-in slide-in-from-bottom-1 duration-200">
                      <span className="flex items-center gap-1.5 text-[15px] font-bold text-emerald-600 dark:text-emerald-400">
                        <CheckCircle2 className="h-4 w-4" />
                        {doneCards} Completed
                      </span>
                      <span className="hidden sm:inline text-slate-300 dark:text-slate-600">•</span>
                      <span className="flex items-center gap-1.5 text-[15px] font-bold text-rose-600 dark:text-rose-400">
                        <CalendarDays className="h-4 w-4" />
                        {overdueCards} Overdue
                      </span>
                      {earlyCompletionsCount > 0 && (
                        <>
                          <span className="text-slate-300 dark:text-slate-600">•</span>
                          <span className="flex items-center gap-1 text-[15px] font-bold text-amber-500 dark:text-amber-400" title="Completed on or before due date">
                            <Flame className="h-4 w-4" />
                            {earlyCompletionsCount} Early
                          </span>
                        </>
                      )}
                    </div>
                  ) : (
                    // The "Title" View
                    <div className="flex items-center gap-2 animate-in fade-in slide-in-from-top-1 duration-200">
                      <h1 className="text-xl font-bold tracking-tight text-slate-950 transition group-hover:text-cyan-600 dark:text-white dark:group-hover:text-cyan-400">
                        Northstar Board
                      </h1>
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                        {totalCards}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            </button>

            {/* Right Side: Tools & Profile */}
            <div className="flex flex-col gap-3 sm:flex-row items-center">
              <div className="flex flex-col gap-2 w-full sm:w-auto mt-2 sm:mt-0">
                {/* Search and Filter Row */}
                <div className="flex flex-1 items-center rounded-2xl border border-slate-200 bg-white shadow-sm focus-within:border-cyan-400 focus-within:ring-1 focus-within:ring-cyan-400 transition-all dark:border-slate-700 dark:bg-slate-900/50">
                  <label className="flex flex-1 items-center gap-2 px-3 py-2.5 sm:w-[18rem]">
                    <Search className="h-4 w-4 shrink-0 text-slate-400" />
                    <input
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                      placeholder="Search board..."
                      className="w-full bg-transparent text-sm text-slate-900 outline-none placeholder:text-slate-400 dark:text-white"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="rounded-full p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 shrink-0 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </label>

                  <div className="h-6 w-px bg-slate-200 dark:bg-slate-700" />
                  
                  <select
                    value={searchFilter}
                    onChange={(e) => setSearchFilter(e.target.value as 'all' | 'title' | 'classification' | 'lane')}
                    className="appearance-none !bg-transparent dark:!bg-transparent border-none pl-3 pr-8 py-2.5 text-sm font-medium text-slate-600 outline-none focus:outline-none focus:ring-0 cursor-pointer dark:!text-slate-300 bg-[url('data:image/svg+xml;charset=US-ASCII,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2224%22%20height%3D%2224%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%2364748b%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpolyline%20points%3D%226%209%2012%2015%2018%209%22%3E%3C%2Fpolyline%3E%3C%2Fsvg%3E')] dark:bg-[url('data:image/svg+xml;charset=US-ASCII,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2224%22%20height%3D%2224%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%23cbd5e1%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpolyline%20points%3D%226%209%2012%2015%2018%209%22%3E%3C%2Fpolyline%3E%3C%2Fsvg%3E')] bg-no-repeat bg-[position:right_8px_center] bg-[length:16px_16px]"
                  >
                    <option value="all" className="bg-white dark:bg-slate-800">All fields</option>
                    <option value="title" className="bg-white dark:bg-slate-800">Title</option>
                    <option value="classification" className="bg-white dark:bg-slate-800">Classification</option>
                    <option value="lane" className="bg-white dark:bg-slate-800">Lane Name</option>
                  </select>
                </div>
                
                {/* Sort Checkbox */}
                <label className="flex items-center gap-2 px-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sortByDueDate}
                    onChange={(e) => setSortByDueDate(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border border-slate-300 text-cyan-600 focus:ring-cyan-500 dark:border-slate-600 dark:bg-slate-800 dark:checked:bg-cyan-500 cursor-pointer"
                  />
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Sort by earliest completion time
                  </span>
                </label>
              </div>

              <div className="h-8 w-px bg-slate-200 hidden sm:block dark:bg-slate-700 mx-2" />

              <div className="flex flex-row items-center justify-between w-full sm:w-auto gap-2 sm:gap-3">
                <button
                  type="button"
                  onClick={() => addColumn()}
                  className="inline-flex h-10 items-center justify-center gap-1.5 rounded-xl bg-slate-950 px-4 text-sm font-semibold text-white transition hover:bg-slate-800 dark:bg-cyan-600 dark:hover:bg-cyan-500 shadow-md hover:shadow-lg hover:-translate-y-0.5"
                >
                  <Plus className="h-4 w-4" />
                  Add lane
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSubscribeToPush}
                    disabled={isSubscribing || isPushEnabled}
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border shadow-sm transition ${
                      isPushEnabled
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-600 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-500 cursor-default'
                        : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50 hover:text-cyan-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400 dark:hover:text-cyan-400'
                    }`}
                    title={isPushEnabled ? "Notifications Enabled" : "Enable Push Notifications"}
                  >
                    {isSubscribing ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : isPushEnabled ? (
                      <BellRing className="h-4 w-4" />
                    ) : (
                      <Bell className="h-4 w-4" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setIsHistoryOpen(true)
                      void fetchActivityLogs()
                    }}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-500 shadow-sm transition hover:bg-slate-50 hover:text-cyan-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400 dark:hover:text-cyan-400"
                    title="Activity History"
                  >
                    <History className="h-4 w-4" />
                  </button>

                  <div className="relative shrink-0 ml-1">
                    <button
                      type="button"
                      onClick={() => setIsMenuOpen(!isMenuOpen)}
                      className="flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-slate-800 to-slate-900 text-white shadow-md transition hover:scale-105 ring-2 ring-white dark:ring-slate-700 dark:from-cyan-600 dark:to-blue-700 focus:outline-none"
                      aria-label="User menu"
                    >
                      <span className="text-[1.1rem] font-bold font-serif italic drop-shadow-sm">
                        {user?.email?.charAt(0).toUpperCase() || 'U'}
                      </span>
                    </button>

                {isMenuOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-10"
                      onClick={() => setIsMenuOpen(false)}
                    />
                    <div className="absolute right-0 mt-3 w-64 origin-top-right rounded-2xl border border-slate-200 bg-white p-2 shadow-2xl z-20 dark:border-slate-700 dark:bg-slate-800">
                      <div className="flex items-center gap-3 border-b border-slate-100 px-3 py-3 dark:border-slate-700/60">
                        {/* Upgraded Inner Dropdown Avatar */}
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-slate-800 to-slate-900 dark:from-cyan-600 dark:to-blue-700 shadow-inner">
                           <span className="text-[1.1rem] font-bold font-serif italic text-white drop-shadow-sm">
                            {user?.email?.charAt(0).toUpperCase() || 'U'}
                          </span>
                        </div>
                        <div className="flex flex-col overflow-hidden">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">Signed in as</p>
                          <p className="truncate text-sm font-semibold text-slate-700 dark:text-slate-200">
                            {user?.email}
                          </p>
                        </div>
                      </div>
                      
                      <div className="mt-2 space-y-1">
                        <button
                          type="button"
                          onClick={() => {
                            setIsDarkMode(!isDarkMode)
                            setIsMenuOpen(false)
                          }}
                          className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium transition ${
                            isDarkMode 
                              ? 'text-amber-600 hover:bg-amber-50/50 hover:text-amber-700 dark:text-amber-400 dark:hover:bg-amber-950/30' 
                              : 'text-indigo-600 hover:bg-indigo-50/50 hover:text-indigo-700'
                          }`}
                        >
                          {isDarkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
                          {isDarkMode ? 'Switch to Light mode' : 'Switch to Dark mode'}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            handleSignOut()
                            setIsMenuOpen(false)
                          }}
                          className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium text-rose-600 transition hover:bg-rose-50/50 hover:text-rose-700 dark:text-rose-400 dark:hover:bg-rose-950/30"
                        >
                          <LogOut className="h-4 w-4" />
                          Sign out
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    </header>

        {boardError ? (
          <div className="mt-4 flex items-center justify-between gap-3 rounded-2xl bg-rose-50 border border-rose-100 px-4 py-3 text-sm font-medium text-rose-700 shadow-sm">
            <span>{boardError}</span>
            <button
              type="button"
              onClick={() => setBoardError('')}
              className="rounded-full p-1 text-rose-400 hover:bg-rose-100 hover:text-rose-700 transition"
              aria-label="Dismiss error"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        ) : null}

        <main className="mt-6 flex flex-1 flex-col min-h-0">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCorners}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
          >
            {visibleColumns.length > 0 ? (
              <div 
                ref={scrollContainerRef}
                className={`flex-1 overflow-x-auto overflow-y-auto pb-4 floating-scrollbar ${
                  isScrollbarVisible ? '' : 'scrollbar-hidden'
                }`}
              >
                <div className="flex h-full items-start gap-4 pr-2">
                  {visibleColumns.map((column) => (
                    <KanbanColumn
                      key={column.id}
                      column={column}
                      dragDisabled={sortByDueDate}
                      newCardTitle={newCardTitles[column.id] ?? ''}
                      newCardClassification={newCardClassifications[column.id] ?? 'Planning'}
                      onAddCard={addCard}
                      onDeleteCard={deleteCard}
                      onUpdateCard={updateCard}
                      onUpdateWipLimit={updateWipLimit}
                      onDeleteColumn={deleteColumn}
                      onRenameColumn={renameColumn}
                      onUpdateNewCardTitle={updateNewCardTitle}
                      onUpdateNewCardClassification={updateNewCardClassification}
                    />
                  ))}

                  <section className="w-[20rem] shrink-0 rounded-[28px] border border-dashed border-cyan-200 bg-white/80 p-4 shadow-[0_16px_36px_rgba(15,23,42,0.06)] backdrop-blur-md dark:border-cyan-900/60 dark:bg-slate-900/70">
                    <p className="text-xs font-semibold uppercase tracking-[0.24em] text-cyan-700 dark:text-cyan-400">
                      New lane
                    </p>
                    <h2 className="mt-2 text-lg font-semibold tracking-tight text-slate-950 dark:text-white">
                      Create another stage
                    </h2>
                    <p className="mt-2 text-sm leading-6 text-slate-500 dark:text-slate-400">
                      Add a lane for review, waiting, blocked work, or any custom workflow step.
                    </p>

                    <input
                      value={newColumnTitle}
                      onChange={(event) => setNewColumnTitle(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        addColumn()
                      }
                    }}
                      className="mt-5 w-full rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-900 outline-none placeholder:text-slate-400 focus:border-cyan-400 focus:ring-2 focus:ring-cyan-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:ring-cyan-900/50"
                      placeholder="Lane title"
                    />

                    <button
                      type="button"
                      onClick={() => addColumn()}
                      className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-2xl bg-slate-950 px-4 py-3 text-sm font-semibold text-white transition hover:bg-slate-800 dark:bg-cyan-600 dark:hover:bg-cyan-500"
                    >
                      <Plus className="h-4 w-4" />
                      Create lane
                    </button>
                  </section>
                </div>
              </div>
            ) : (
              <div className="rounded-[28px] border border-dashed border-slate-300 bg-white/70 p-10 text-center shadow-[0_16px_36px_rgba(15,23,42,0.06)] dark:border-slate-700 dark:bg-slate-900/70">
                <h2 className="text-lg font-semibold tracking-tight text-slate-950 dark:text-white">
                  {searchQuery ? `No matches for "${searchQuery}"` : 'No lanes yet'}
                </h2>
                <p className="mt-2 text-sm leading-6 text-slate-500 dark:text-slate-400">
                  {searchQuery
                    ? 'Try a different lane title, card title, classification, or due text.'
                    : 'Create your first lane using the button in the header or the lane panel.'}
                </p>
              </div>
            )}

            <DragOverlay>
              {activeCard ? (
                <div className="w-[20rem] rounded-2xl border border-cyan-200 bg-white p-4 shadow-[0_20px_50px_rgba(15,23,42,0.18)] dark:border-cyan-700/60 dark:bg-slate-800">
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.2em] ${CLASSIFICATION_STYLES[activeCard.classification] ?? 'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300'}`}
                    >
                      <GripVertical className="h-3.5 w-3.5" />
                      {activeCard.classification}
                    </span>
                    <span className="text-xs font-medium text-slate-400">Dragging</span>
                  </div>
                  <h3 className="text-[15px] font-semibold leading-6 text-slate-900 dark:text-slate-100">{activeCard.title}</h3>
                  {activeCard.description ? (
                    <p className="mt-2 text-sm leading-6 text-slate-500 dark:text-slate-400">{activeCard.description}</p>
                  ) : null}
                </div>
              ) : null}
            </DragOverlay>
          </DndContext>
        </main>
      </div>

      {/* Sliding History Sidebar Backdrop */}
      {isHistoryOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/10 backdrop-blur-[1px] dark:bg-black/30"
          onClick={() => setIsHistoryOpen(false)}
        />
      )}

      {/* Sliding History Sidebar */}
      <div
        className={`fixed inset-y-0 right-0 z-50 w-96 transform border-l border-slate-200/80 bg-white/95 p-6 shadow-2xl backdrop-blur-xl transition-transform duration-300 ease-in-out dark:border-slate-800/60 dark:bg-slate-950/95 ${
          isHistoryOpen ? 'translate-x-0' : 'translate-x-full'
        } flex flex-col`}
      >
        <div className="flex items-center justify-between border-b border-slate-100 pb-4 dark:border-slate-800/60">
          <div className="flex items-center gap-2.5">
            <History className="h-5 w-5 text-cyan-600 dark:text-cyan-500" />
            <h2 className="text-lg font-semibold text-slate-900 dark:text-white">Activity History</h2>
          </div>
          <button
            type="button"
            onClick={() => setIsHistoryOpen(false)}
            className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800 dark:hover:text-slate-200 transition"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 flex-1 overflow-y-auto space-y-4 pr-1 scrollbar-thin">
          {activityLogs.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Activity className="h-8 w-8 text-slate-300 dark:text-slate-700 animate-pulse mb-3" />
              <p className="text-sm text-slate-500 dark:text-slate-400">No activity logged yet.</p>
            </div>
          ) : (
            activityLogs.map((log) => {
              const date = new Date(log.created_at)
              const timeString = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
              const dateString = date.toLocaleDateString([], { month: 'short', day: 'numeric' })
              
              let actionIcon = <Activity className="h-4 w-4 text-slate-500" />
              let actionColor = 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
              let actionText = log.action
              let extraDetails = ''

              if (log.action === 'created') {
                actionIcon = <Plus className="h-3.5 w-3.5" />
                actionColor = 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400'
                actionText = 'created card'
              } else if (log.action === 'moved') {
                actionIcon = <ArrowRight className="h-3.5 w-3.5" />
                actionColor = 'bg-cyan-50 text-cyan-700 dark:bg-cyan-950/30 dark:text-cyan-400'
                actionText = 'moved card'
              } else if (log.action === 'deleted') {
                actionIcon = <Trash2 className="h-3.5 w-3.5" />
                actionColor = 'bg-rose-50 text-rose-700 dark:bg-rose-950/30 dark:text-rose-400'
                actionText = 'deleted card'
              } else if (log.action === 'column_created') {
                actionIcon = <Columns3 className="h-3.5 w-3.5" />
                actionColor = 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400'
                actionText = 'created lane'
              } else if (log.action === 'column_renamed') {
                actionIcon = <Pencil className="h-3.5 w-3.5" />
                actionColor = 'bg-cyan-50 text-cyan-700 dark:bg-cyan-950/30 dark:text-cyan-400'
                actionText = 'renamed lane'
                const fromTitle = typeof log.details?.from_title === 'string' ? log.details.from_title : undefined
                const toTitle = typeof log.details?.to_title === 'string' ? log.details.to_title : undefined
                if (fromTitle && toTitle) {
                  extraDetails = ` from "${fromTitle}" to "${toTitle}"`
                }
              } else if (log.action === 'column_wip_updated') {
                actionIcon = <Gauge className="h-3.5 w-3.5" />
                actionColor = 'bg-amber-50 text-amber-700 dark:bg-amber-950/30 dark:text-amber-400'
                actionText = 'updated WIP limit'
                const fromWip = typeof log.details?.from_wip === 'number' && log.details.from_wip > 0 ? String(log.details.from_wip) : 'None'
                const toWip = typeof log.details?.to_wip === 'number' && log.details.to_wip > 0 ? String(log.details.to_wip) : 'None'
                extraDetails = ` (${fromWip} → ${toWip})`
              } else if (log.action === 'column_deleted') {
                actionIcon = <Trash2 className="h-3.5 w-3.5" />
                actionColor = 'bg-rose-50 text-rose-700 dark:bg-rose-950/30 dark:text-rose-400'
                actionText = 'deleted lane'
                const cardCount = typeof log.details?.card_count === 'number' ? log.details.card_count : undefined
                if (cardCount !== undefined && cardCount > 0) {
                  extraDetails = ` (${cardCount} ${cardCount === 1 ? 'card' : 'cards'})`
                }
              }

              return (
                <div key={log.id} className="group flex gap-3 rounded-xl border border-transparent p-2.5 transition hover:bg-slate-50 dark:hover:bg-slate-900/60">
                  <div className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${actionColor}`}>
                    {actionIcon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                      {log.card_title}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      <span className="font-semibold text-slate-700 dark:text-slate-300">{actionText}</span>
                      {log.action === 'moved' && log.details && (
                        <span>
                          {' '}from <span className="italic font-medium">{log.details.from_column}</span> to <span className="italic font-medium">{log.details.to_column}</span>
                        </span>
                      )}
                      {extraDetails}
                    </p>
                    <p className="text-[10px] text-slate-400 mt-1">
                      {dateString} at {timeString}
                    </p>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* Glassmorphic Undo Toast */}
      {undoToast && undoToast.visible && (
        <div className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 animate-bounce-short">
          <div className="flex items-center gap-3 rounded-2xl border border-white/40 bg-slate-900/90 px-4 py-3 text-sm font-semibold text-white shadow-2xl backdrop-blur-md dark:border-slate-800/80 dark:bg-slate-950/90">
            <RotateCcw className="h-4 w-4 text-cyan-400" />
            <span>{undoToast.message}</span>
            {undoToast.actionType !== 'info' && (
              <button
                type="button"
                onClick={handleUndo}
                className="ml-2 rounded-lg bg-cyan-600 px-3 py-1 text-xs font-bold text-white transition hover:bg-cyan-500 active:scale-95"
              >
                Undo
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (toastTimeoutRef.current) {
                  clearTimeout(toastTimeoutRef.current)
                  toastTimeoutRef.current = null
                }
                setUndoToast(null)
              }}
              className="rounded-full p-1 text-slate-400 hover:text-white transition"
              aria-label="Dismiss toast"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export default App
