import type { Card } from './types/kanban'

export type ThemeColors = {
  isDark: boolean
  bgTop: string
  bgBottom: string
  headerBg: string
  headerBorder: string
  columnBg: string
  columnBorder: string
  columnHeaderBg: string
  columnHeaderBorder: string
  cardBg: string
  cardBorder: string
  surface: string
  surfaceMuted: string
  surfaceBorder: string
  textTitle: string
  textMain: string
  textMuted: string
  textSubtle: string
  primaryBtnBg: string
  primaryBtnText: string
  accent: string
  accentSoft: string
  accentText: string
  cyanGlow: string
  violetGlow: string
  danger: string
  dangerSoft: string
  dangerBorder: string
  dangerText: string
  success: string
  successSoft: string
  successBorder: string
  successText: string
  warning: string
  warningSoft: string
  warningBorder: string
  warningText: string
  amber: string
  divider: string
  backdrop: string
  toastBg: string
  toastBorder: string
}

export const LIGHT_THEME: ThemeColors = {
  isDark: false,
  bgTop: '#f8fafc',
  bgBottom: '#eef2ff',
  headerBg: 'rgba(255, 255, 255, 0.92)',
  headerBorder: 'rgba(255, 255, 255, 0.85)',
  columnBg: 'rgba(248, 250, 252, 0.88)',
  columnBorder: 'rgba(226, 232, 240, 0.9)',
  columnHeaderBg: '#ffffff',
  columnHeaderBorder: '#e2e8f0',
  cardBg: '#ffffff',
  cardBorder: '#e2e8f0',
  surface: '#f8fafc',
  surfaceMuted: '#f1f5f9',
  surfaceBorder: '#e2e8f0',
  textTitle: '#020617',
  textMain: '#0f172a',
  textMuted: '#475569',
  textSubtle: '#5c6b7f',
  primaryBtnBg: '#020617',
  primaryBtnText: '#ffffff',
  accent: '#0891b2',
  accentSoft: '#ecfeff',
  accentText: '#0e7490',
  cyanGlow: 'rgba(14, 165, 233, 0.16)',
  violetGlow: 'rgba(139, 92, 246, 0.14)',
  danger: '#ef4444',
  dangerSoft: '#fff1f2',
  dangerBorder: '#fecdd3',
  dangerText: '#be123c',
  success: '#10b981',
  successSoft: '#ecfdf5',
  successBorder: '#a7f3d0',
  successText: '#047857',
  warning: '#f59e0b',
  warningSoft: '#fffbeb',
  warningBorder: '#fde68a',
  warningText: '#b45309',
  amber: '#f59e0b',
  divider: '#e2e8f0',
  backdrop: 'rgba(15, 23, 42, 0.32)',
  toastBg: 'rgba(15, 23, 42, 0.94)',
  toastBorder: 'rgba(255, 255, 255, 0.25)',
}

export const DARK_THEME: ThemeColors = {
  isDark: true,
  bgTop: '#020617',
  bgBottom: '#0f172a',
  headerBg: 'rgba(15, 23, 42, 0.88)',
  headerBorder: 'rgba(71, 85, 105, 0.5)',
  columnBg: 'rgba(30, 41, 59, 0.55)',
  columnBorder: 'rgba(71, 85, 105, 0.45)',
  columnHeaderBg: '#1e293b',
  columnHeaderBorder: 'rgba(71, 85, 105, 0.6)',
  cardBg: '#0f172a',
  cardBorder: '#1e293b',
  surface: 'rgba(15, 23, 42, 0.72)',
  surfaceMuted: '#1e293b',
  surfaceBorder: 'rgba(71, 85, 105, 0.55)',
  textTitle: '#ffffff',
  textMain: '#f8fafc',
  textMuted: '#94a3b8',
  textSubtle: '#64748b',
  primaryBtnBg: '#0891b2',
  primaryBtnText: '#ffffff',
  accent: '#22d3ee',
  accentSoft: 'rgba(8, 145, 178, 0.2)',
  accentText: '#22d3ee',
  cyanGlow: 'rgba(14, 165, 233, 0.14)',
  violetGlow: 'rgba(139, 92, 246, 0.14)',
  danger: '#ef4444',
  dangerSoft: 'rgba(136, 19, 55, 0.35)',
  dangerBorder: 'rgba(225, 29, 72, 0.55)',
  dangerText: '#fb7185',
  success: '#10b981',
  successSoft: 'rgba(6, 78, 59, 0.38)',
  successBorder: 'rgba(16, 185, 129, 0.5)',
  successText: '#34d399',
  warning: '#f59e0b',
  warningSoft: 'rgba(120, 53, 15, 0.38)',
  warningBorder: 'rgba(245, 158, 11, 0.5)',
  warningText: '#fbbf24',
  amber: '#fbbf24',
  divider: 'rgba(71, 85, 105, 0.5)',
  backdrop: 'rgba(2, 6, 23, 0.62)',
  toastBg: 'rgba(2, 6, 23, 0.96)',
  toastBorder: 'rgba(51, 65, 85, 0.85)',
}

// Tailwind classes saved in Supabase `columns.accent` for v1 compatibility
export const COLUMN_ACCENTS = [
  'bg-slate-400',
  'bg-cyan-500',
  'bg-violet-500',
  'bg-emerald-500',
  'bg-amber-500',
  'bg-rose-500',
] as const

const ACCENT_HEX_MAP: Record<string, string> = {
  'bg-slate-400': '#94a3b8',
  'bg-cyan-500': '#06b6d4',
  'bg-violet-500': '#8b5cf6',
  'bg-emerald-500': '#10b981',
  'bg-amber-500': '#f59e0b',
  'bg-rose-500': '#f43f5e',
}

export function getAccentHex(accentClass: string): string {
  return ACCENT_HEX_MAP[accentClass] ?? '#06b6d4'
}

export function getClassificationColors(
  classification: string,
  isDark: boolean,
): { bg: string; text: string } {
  const key = classification.trim()
  if (isDark) {
    switch (key) {
      case 'Design':
        return { bg: 'rgba(22, 78, 99, 0.55)', text: '#67e8f9' }
      case 'Build':
        return { bg: 'rgba(76, 29, 149, 0.5)', text: '#c4b5fd' }
      case 'QA':
        return { bg: 'rgba(120, 53, 15, 0.5)', text: '#fcd34d' }
      case 'Blocked':
        return { bg: 'rgba(136, 19, 55, 0.5)', text: '#fda4af' }
      case 'Done':
        return { bg: 'rgba(6, 78, 59, 0.55)', text: '#6ee7b7' }
      default:
        return { bg: '#1e293b', text: '#cbd5e1' }
    }
  }

  switch (key) {
    case 'Design':
      return { bg: '#ecfeff', text: '#0e7490' }
    case 'Build':
      return { bg: '#f5f3ff', text: '#6d28d9' }
    case 'QA':
      return { bg: '#fffbeb', text: '#b45309' }
    case 'Blocked':
      return { bg: '#fff1f2', text: '#be123c' }
    case 'Done':
      return { bg: '#ecfdf5', text: '#047857' }
    default:
      return { bg: '#f1f5f9', text: '#475569' }
  }
}

export function isCardDone(card: Card): boolean {
  return card.progress === 'Done' || card.classification === 'Done'
}

/**
 * Strictly parses YYYY-MM-DD in local time and rejects invalid calendar dates
 * (e.g. 2026-02-31), avoiding UTC offset bugs and NaN sorting.
 */
export function parseLocalDate(dateStr?: string | null): Date | null {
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

export function formatLocalISODate(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function getTodayMidnight(): Date {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  return today
}

export type DueDateAlert = {
  label: string
  bg: string
  text: string
  border: string
  isAlert: boolean
  isSuccess: boolean
}

export function getDueDateAlert(card: Card, theme: ThemeColors): DueDateAlert | null {
  if (!card.due) return null

  if (isCardDone(card)) {
    return {
      label: 'Completed',
      bg: theme.successSoft,
      text: theme.successText,
      border: theme.successBorder,
      isAlert: false,
      isSuccess: true,
    }
  }

  const dueDate = parseLocalDate(card.due)
  if (!dueDate) return null

  const today = getTodayMidnight()
  const diffDays = Math.round((dueDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24))

  if (diffDays < 0) {
    return {
      label: 'Overdue',
      bg: theme.dangerSoft,
      text: theme.dangerText,
      border: theme.dangerBorder,
      isAlert: true,
      isSuccess: false,
    }
  }

  if (diffDays === 0) {
    return {
      label: 'Due Today',
      bg: theme.warningSoft,
      text: theme.warningText,
      border: theme.warningBorder,
      isAlert: true,
      isSuccess: false,
    }
  }

  return null
}

export function isCardDueTodayOrOverdue(card: Card): boolean {
  if (!card.due || isCardDone(card)) return false
  const dueDate = parseLocalDate(card.due)
  if (!dueDate) return false
  return dueDate.getTime() <= getTodayMidnight().getTime()
}

export function isCardOverdue(card: Card): boolean {
  if (!card.due || isCardDone(card)) return false
  const dueDate = parseLocalDate(card.due)
  if (!dueDate) return false
  return dueDate.getTime() < getTodayMidnight().getTime()
}

export function formatShortDate(dateStr?: string): string {
  if (!dateStr) return 'Set date'
  const parsed = parseLocalDate(dateStr)
  if (!parsed) return dateStr
  return parsed.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: parsed.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined,
  })
}
