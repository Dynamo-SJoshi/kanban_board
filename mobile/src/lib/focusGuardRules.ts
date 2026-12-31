import { parseLocalDate } from '../theme'
import { PROGRESS_OPTIONS } from '../types/kanban'

export const PROGRESS_STEPS = PROGRESS_OPTIONS

export type ProgressStep = (typeof PROGRESS_STEPS)[number]

export type FocusTimers = {
  lockOffsetMinutes: number
  earlyCheckInMinutes: number
  midCheckInMinutes: number
  warningCount: number
  warningIntervalMinutes: number
  snoozeMinutes: number
  breakGlassCooldownSeconds: number
  urgentPassMinutes: number
  maxUrgentPassesPerDay: number
}

export const DEFAULT_FOCUS_TIMERS: FocusTimers = {
  lockOffsetMinutes: 0,
  earlyCheckInMinutes: 60,
  midCheckInMinutes: 30,
  warningCount: 2,
  warningIntervalMinutes: 5,
  snoozeMinutes: 15,
  breakGlassCooldownSeconds: 45,
  urgentPassMinutes: 10,
  maxUrgentPassesPerDay: 2,
}

export type FocusGuardConfig = {
  version: 1
  enabled: boolean
  blockedPackages: string[]
  allowedPackages: string[]
  timers: FocusTimers
}

// ZERO hard-coded blocked apps: nothing is ever blocked unless the user explicitly adds it.
export const DEFAULT_FOCUS_GUARD_CONFIG: FocusGuardConfig = {
  version: 1,
  enabled: false,
  blockedPackages: [],
  allowedPackages: [],
  timers: { ...DEFAULT_FOCUS_TIMERS },
}

// Intentionally omits card `description` so the local native snapshot stays tiny (< 64 KB).
export type NativeFocusTask = {
  id: string
  title: string
  columnTitle: string
  dueDate: string
  dueTime: string
  progress: string
  classification: string
  snoozedUntilMs?: number
  cancelledLocally?: boolean
}

export type NativeFocusSnapshot = {
  version: 1
  userId: string
  enabled: boolean
  blockedPackages: string[]
  allowedPackages: string[]
  timers: FocusTimers
  tasks: NativeFocusTask[]
  updatedAtMs: number
}

export type PendingNativeActionType =
  | 'progress'
  | 'done'
  | 'snooze'
  | 'postpone'
  | 'cancel'

export type PendingNativeAction = {
  id: string
  userId: string
  cardId: string
  type: PendingNativeActionType
  newProgress?: string
  snoozeUntilMs?: number
  newDueDate?: string
  newDueTime?: string
  wasBeforeTarget?: boolean
  reason?: string
  createdAtMs: number
}

export type BypassLogAction = 'postpone' | 'cancel' | 'urgent_pass'

export type BypassLogEntry = {
  id: string
  timestampMs: number
  packageName: string
  appLabel: string
  action: BypassLogAction
  reason: string
  taskTitle?: string
  durationMinutes?: number
}

export type InstalledAppInfo = {
  packageName: string
  label: string
  isSystemRecommendedAllowed: boolean
  category: 'essential' | 'app'
}

export type PermissionStatus = {
  accessibilityEnabled: boolean
  usageStatsEnabled: boolean
  overlayEnabled: boolean
  notificationsEnabled: boolean
  exactAlarmEnabled: boolean
  ignoringBatteryOptimizations: boolean
}

export type PermissionTarget =
  | 'accessibility'
  | 'usage_stats'
  | 'overlay'
  | 'notifications'
  | 'exact_alarm'
  | 'battery'
  | 'app_details'

export type ActivePassInfo = {
  packageName: string
  appLabel: string
  reason: string
  startedAtMs: number
  expiresAtMs: number
  durationMinutes: number
}

export type TaskLockTimes = {
  dueAtMs: number
  lockAtMs: number
  earlyCheckInAtMs: number
  midCheckInAtMs: number
  warningAtMs: number[]
}

export type LockableTaskInput = {
  id: string
  title: string
  dueDate?: string
  dueTime?: string
  progress?: string
  classification?: string
  snoozedUntilMs?: number
  cancelledLocally?: boolean
}

const MINUTE_MS = 60_000
const TIME_HHMM_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const rounded = Math.round(value)
  if (rounded < min) return min
  if (rounded > max) return max
  return rounded
}

export function normalizeFocusTimers(raw: unknown): FocusTimers {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_FOCUS_TIMERS }
  }
  const rec = raw as Record<string, unknown>
  return {
    lockOffsetMinutes: clampInt(rec.lockOffsetMinutes, DEFAULT_FOCUS_TIMERS.lockOffsetMinutes, 0, 60),
    earlyCheckInMinutes: clampInt(rec.earlyCheckInMinutes, DEFAULT_FOCUS_TIMERS.earlyCheckInMinutes, 15, 180),
    midCheckInMinutes: clampInt(rec.midCheckInMinutes, DEFAULT_FOCUS_TIMERS.midCheckInMinutes, 10, 90),
    warningCount: clampInt(rec.warningCount, DEFAULT_FOCUS_TIMERS.warningCount, 1, 4),
    warningIntervalMinutes: clampInt(rec.warningIntervalMinutes, DEFAULT_FOCUS_TIMERS.warningIntervalMinutes, 2, 15),
    snoozeMinutes: clampInt(rec.snoozeMinutes, DEFAULT_FOCUS_TIMERS.snoozeMinutes, 5, 60),
    breakGlassCooldownSeconds: clampInt(
      rec.breakGlassCooldownSeconds,
      DEFAULT_FOCUS_TIMERS.breakGlassCooldownSeconds,
      15,
      180,
    ),
    urgentPassMinutes: clampInt(rec.urgentPassMinutes, DEFAULT_FOCUS_TIMERS.urgentPassMinutes, 5, 30),
    maxUrgentPassesPerDay: clampInt(rec.maxUrgentPassesPerDay, DEFAULT_FOCUS_TIMERS.maxUrgentPassesPerDay, 1, 5),
  }
}

function normalizePackageList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const trimmed = item.trim()
    if (!trimmed) continue
    seen.add(trimmed)
  }
  return Array.from(seen)
}

export function normalizeFocusGuardConfig(raw: unknown): FocusGuardConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ...DEFAULT_FOCUS_GUARD_CONFIG,
      blockedPackages: [],
      allowedPackages: [],
      timers: { ...DEFAULT_FOCUS_TIMERS },
    }
  }
  const rec = raw as Record<string, unknown>
  const allowedPackages = normalizePackageList(rec.allowedPackages)
  const allowedSet = new Set(allowedPackages)
  // An explicitly allowed package cannot simultaneously be blocked.
  const blockedPackages = normalizePackageList(rec.blockedPackages).filter(
    (pkg) => !allowedSet.has(pkg),
  )

  return {
    version: 1,
    enabled: typeof rec.enabled === 'boolean' ? rec.enabled : false,
    blockedPackages,
    allowedPackages,
    timers: normalizeFocusTimers(rec.timers),
  }
}

export function nextProgressStep(current?: string): string {
  const normalized = typeof current === 'string' ? current.trim() : ''
  const idx = PROGRESS_STEPS.indexOf(normalized as ProgressStep)
  if (idx === -1) return '1/4'
  if (idx >= PROGRESS_STEPS.length - 1) return 'Done'
  return PROGRESS_STEPS[idx + 1]
}

export function isValidProgressStep(value: string): value is ProgressStep {
  return (PROGRESS_STEPS as readonly string[]).includes(value)
}

export function isValidTimeHHMM(value: string): boolean {
  if (typeof value !== 'string') return false
  return TIME_HHMM_REGEX.test(value.trim())
}

export function formatTime12h(hhmm: string): string {
  const trimmed = typeof hhmm === 'string' ? hhmm.trim() : ''
  const match = TIME_HHMM_REGEX.exec(trimmed)
  if (!match) return trimmed
  const hour24 = Number(match[1])
  const minute = match[2]
  const period = hour24 >= 12 ? 'PM' : 'AM'
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12
  return `${hour12}:${minute} ${period}`
}

function parseDueDateTimeMs(dueDate?: string, dueTime?: string): number | null {
  if (!dueDate || !dueTime || !isValidTimeHHMM(dueTime)) return null
  const date = parseLocalDate(dueDate)
  if (!date) return null
  const match = TIME_HHMM_REGEX.exec(dueTime.trim())
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  const dt = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    hours,
    minutes,
    0,
    0,
  )
  // Guard against DST spring-forward gaps shifting the resolved hour/minute.
  if (dt.getHours() !== hours || dt.getMinutes() !== minutes) return null
  return dt.getTime()
}

export function getTaskLockTimes(
  dueDate: string,
  dueTime: string,
  timers: FocusTimers,
): TaskLockTimes | null {
  const dueAtMs = parseDueDateTimeMs(dueDate, dueTime)
  if (dueAtMs === null) return null

  const safeTimers = normalizeFocusTimers(timers)
  const lockAtMs = dueAtMs - safeTimers.lockOffsetMinutes * MINUTE_MS
  const earlyCheckInAtMs = lockAtMs - safeTimers.earlyCheckInMinutes * MINUTE_MS
  const midCheckInAtMs = lockAtMs - safeTimers.midCheckInMinutes * MINUTE_MS

  const warningAtMs: number[] = []
  for (let i = safeTimers.warningCount; i >= 1; i--) {
    warningAtMs.push(lockAtMs - i * safeTimers.warningIntervalMinutes * MINUTE_MS)
  }

  return {
    dueAtMs,
    lockAtMs,
    earlyCheckInAtMs,
    midCheckInAtMs,
    warningAtMs,
  }
}

export function getLockingTasks<T extends LockableTaskInput>(
  tasks: readonly T[],
  nowMs: number,
  timers: FocusTimers,
): T[] {
  const safeTimers = normalizeFocusTimers(timers)
  const locking: T[] = []

  for (const task of tasks) {
    if (task.cancelledLocally) continue
    if (task.progress === 'Done' || task.classification === 'Done') continue
    if (!task.dueDate || !task.dueTime) continue
    if (typeof task.snoozedUntilMs === 'number' && nowMs < task.snoozedUntilMs) continue

    const times = getTaskLockTimes(task.dueDate, task.dueTime, safeTimers)
    if (!times) continue
    if (nowMs >= times.lockAtMs) {
      locking.push(task)
    }
  }

  return locking
}

export function isTaskCompletedBeforeTarget(
  dueDate?: string,
  dueTime?: string,
  completedAtMs: number = Date.now(),
): boolean {
  if (!dueDate) return false
  const date = parseLocalDate(dueDate)
  if (!date) return false

  if (dueTime && isValidTimeHHMM(dueTime)) {
    const dueAtMs = parseDueDateTimeMs(dueDate, dueTime)
    if (dueAtMs === null) return false
    return completedAtMs <= dueAtMs
  }

  // Date-only task: treat end of that local calendar day as the target boundary.
  const endOfDueDayMs = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    23,
    59,
    59,
    999,
  ).getTime()
  return completedAtMs <= endOfDueDayMs
}
