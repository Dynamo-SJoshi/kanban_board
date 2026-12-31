import { Platform } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import FocusGuardModule, { type FocusGuardNativeModule } from '../../modules/focus-guard'
import { isCardDone, parseLocalDate } from '../theme'
import type { Card, Column } from '../types/kanban'
import { enqueueOutboxOp } from './offlineStore'
import {
  DEFAULT_FOCUS_GUARD_CONFIG,
  DEFAULT_FOCUS_TIMERS,
  isTaskCompletedBeforeTarget,
  isValidProgressStep,
  isValidTimeHHMM,
  nextProgressStep,
  normalizeFocusGuardConfig,
  normalizeFocusTimers,
  type ActivePassInfo,
  type BypassLogAction,
  type BypassLogEntry,
  type FocusGuardConfig,
  type InstalledAppInfo,
  type NativeFocusSnapshot,
  type NativeFocusTask,
  type PendingNativeAction,
  type PendingNativeActionType,
  type PermissionStatus,
  type PermissionTarget,
} from './focusGuardRules'

// STRICTLY DEVICE-LOCAL storage keys.
// None of these values are ever uploaded to Supabase or sent over the network.
const FOCUS_GUARD_CONFIG_KEY = '@northstar:focus-guard-config:v1'
const LOCAL_DUE_TIMES_PREFIX = '@northstar:focus-due-times:'
const LOCAL_SNOOZES_PREFIX = '@northstar:focus-snoozes:'
const LOCAL_CANCELLED_PREFIX = '@northstar:focus-cancelled:'

const EMPTY_PERMISSIONS: PermissionStatus = {
  accessibilityEnabled: false,
  usageStatsEnabled: false,
  overlayEnabled: false,
  notificationsEnabled: false,
  exactAlarmEnabled: false,
  ignoringBatteryOptimizations: false,
}

const VALID_ACTION_TYPES: ReadonlySet<string> = new Set<PendingNativeActionType>([
  'progress',
  'done',
  'snooze',
  'postpone',
  'cancel',
])

const VALID_BYPASS_ACTIONS: ReadonlySet<string> = new Set<BypassLogAction>([
  'postpone',
  'cancel',
  'urgent_pass',
])

export type LocalTaskOverrides = {
  snoozes: Record<string, number>
  cancelled: Record<string, boolean>
}

export type SyncSnapshotInput = {
  userId: string
  config: FocusGuardConfig
  columns: readonly Column[]
  localDueTimes: Record<string, string>
  overrides?: LocalTaskOverrides
}

export type DrainActionsResult = {
  appliedCount: number
  processedIds: string[]
  earlyCompletedCardIds: string[]
  localDueTimes: Record<string, string>
  overrides: LocalTaskOverrides
  hadMutations: boolean
}

function getNativeModule(): FocusGuardNativeModule | null {
  if (Platform.OS !== 'android') return null
  return FocusGuardModule ?? null
}

// Serialize local AsyncStorage read-modify-write operations so concurrent
// UI updates and background drains never clobber each other.
let localStorageChain: Promise<unknown> = Promise.resolve()

function withLocalStorageLock<T>(task: () => Promise<T>): Promise<T> {
  const run = localStorageChain.then(task, task)
  localStorageChain = run.catch(() => {})
  return run
}

// Serialize native action draining so startup, AppState resume, and NetInfo
// reconnect never double-apply the same notification action.
let drainChain: Promise<DrainActionsResult> = Promise.resolve({
  appliedCount: 0,
  processedIds: [],
  earlyCompletedCardIds: [],
  localDueTimes: {},
  overrides: { snoozes: {}, cancelled: {} },
  hadMutations: false,
})

// Generic AsyncStorage record helpers (avoids duplicated JSON load/save boilerplate).
async function loadRecordMap<T>(
  key: string,
  parseValue: (value: unknown) => T | undefined,
): Promise<Record<string, T>> {
  try {
    const raw = await AsyncStorage.getItem(key)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, T> = {}
    for (const [entryKey, entryVal] of Object.entries(parsed as Record<string, unknown>)) {
      const normalized = parseValue(entryVal)
      if (normalized !== undefined) {
        out[entryKey] = normalized
      }
    }
    return out
  } catch {
    return {}
  }
}

async function saveRecordMap<T>(key: string, map: Record<string, T>): Promise<void> {
  if (Object.keys(map).length === 0) {
    await AsyncStorage.removeItem(key)
    return
  }
  await AsyncStorage.setItem(key, JSON.stringify(map))
}

function dueTimesKey(userId: string): string {
  return `${LOCAL_DUE_TIMES_PREFIX}${userId}`
}

function snoozesKey(userId: string): string {
  return `${LOCAL_SNOOZES_PREFIX}${userId}`
}

function cancelledKey(userId: string): string {
  return `${LOCAL_CANCELLED_PREFIX}${userId}`
}

function parseDueTimeValue(value: unknown): string | undefined {
  return typeof value === 'string' && isValidTimeHHMM(value) ? value.trim() : undefined
}

function makeSnoozeValueParser(nowMs: number): (value: unknown) => number | undefined {
  return (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value > nowMs ? value : undefined
}

function parseCancelledValue(value: unknown): boolean | undefined {
  return value === true ? true : undefined
}

export function isFocusGuardNativeAvailable(): boolean {
  const native = getNativeModule()
  if (!native) return false
  try {
    return typeof native.isAvailable === 'function' ? native.isAvailable() === true : true
  } catch {
    return false
  }
}

export async function loadFocusGuardConfig(): Promise<FocusGuardConfig> {
  try {
    const raw = await AsyncStorage.getItem(FOCUS_GUARD_CONFIG_KEY)
    if (!raw) {
      return {
        ...DEFAULT_FOCUS_GUARD_CONFIG,
        blockedPackages: [],
        allowedPackages: [],
        timers: { ...DEFAULT_FOCUS_TIMERS },
      }
    }
    const parsed: unknown = JSON.parse(raw)
    return normalizeFocusGuardConfig(parsed)
  } catch {
    return {
      ...DEFAULT_FOCUS_GUARD_CONFIG,
      blockedPackages: [],
      allowedPackages: [],
      timers: { ...DEFAULT_FOCUS_TIMERS },
    }
  }
}

export async function saveFocusGuardConfig(config: FocusGuardConfig): Promise<FocusGuardConfig> {
  const normalized = normalizeFocusGuardConfig(config)
  await withLocalStorageLock(async () => {
    await AsyncStorage.setItem(FOCUS_GUARD_CONFIG_KEY, JSON.stringify(normalized))
  })
  return normalized
}

export function loadLocalDueTimes(userId: string): Promise<Record<string, string>> {
  if (!userId) return Promise.resolve({})
  return loadRecordMap(dueTimesKey(userId), parseDueTimeValue)
}

export function setLocalDueTime(
  userId: string,
  cardId: string,
  dueTime: string | null,
): Promise<Record<string, string>> {
  if (!userId || !cardId) return Promise.resolve({})
  return withLocalStorageLock(async () => {
    const current = await loadLocalDueTimes(userId)
    const trimmed = typeof dueTime === 'string' ? dueTime.trim() : ''
    if (!trimmed || !isValidTimeHHMM(trimmed)) {
      delete current[cardId]
    } else {
      current[cardId] = trimmed
    }
    await saveRecordMap(dueTimesKey(userId), current)
    return current
  })
}

export function pruneLocalDueTimes(
  userId: string,
  validCardIds: ReadonlySet<string> | readonly string[],
): Promise<Record<string, string>> {
  if (!userId) return Promise.resolve({})
  const allowed =
    validCardIds instanceof Set ? validCardIds : new Set<string>(validCardIds)

  return withLocalStorageLock(async () => {
    const current = await loadLocalDueTimes(userId)
    let changed = false
    const next: Record<string, string> = {}
    for (const [cardId, value] of Object.entries(current)) {
      if (allowed.has(cardId)) {
        next[cardId] = value
      } else {
        changed = true
      }
    }
    if (changed) {
      await saveRecordMap(dueTimesKey(userId), next)
    }
    return next
  })
}

async function loadSnoozesMap(userId: string): Promise<Record<string, number>> {
  if (!userId) return {}
  return loadRecordMap(snoozesKey(userId), makeSnoozeValueParser(Date.now()))
}

async function loadCancelledMap(userId: string): Promise<Record<string, boolean>> {
  if (!userId) return {}
  return loadRecordMap(cancelledKey(userId), parseCancelledValue)
}

export async function loadLocalTaskOverrides(userId: string): Promise<LocalTaskOverrides> {
  if (!userId) return { snoozes: {}, cancelled: {} }
  const [snoozes, cancelled] = await Promise.all([
    loadSnoozesMap(userId),
    loadCancelledMap(userId),
  ])
  return { snoozes, cancelled }
}

function migrateKeysInRecord<T>(
  record: Record<string, T>,
  idMap: Record<string, string>,
): { next: Record<string, T>; changed: boolean } {
  let changed = false
  const next: Record<string, T> = { ...record }
  for (const [tempId, realId] of Object.entries(idMap)) {
    if (!realId || tempId === realId) continue
    if (Object.prototype.hasOwnProperty.call(next, tempId)) {
      // Preserve an existing realId entry if both exist (newer server-synced state wins).
      if (!Object.prototype.hasOwnProperty.call(next, realId)) {
        next[realId] = next[tempId]
      }
      delete next[tempId]
      changed = true
    }
  }
  return { next, changed }
}

/**
 * Rewrites local Focus Guard keys (`localDueTimes`, `snoozes`, `cancelled`) when
 * offline-created temp card IDs are mapped to real Supabase UUIDs after sync.
 */
export function migrateLocalFocusIds(
  userId: string,
  idMap: Record<string, string>,
): Promise<{ localDueTimes: Record<string, string>; overrides: LocalTaskOverrides }> {
  if (!userId || Object.keys(idMap).length === 0) {
    return Promise.all([loadLocalDueTimes(userId), loadLocalTaskOverrides(userId)]).then(
      ([localDueTimes, overrides]) => ({ localDueTimes, overrides }),
    )
  }

  return withLocalStorageLock(async () => {
    const [dueTimes, snoozes, cancelled] = await Promise.all([
      loadLocalDueTimes(userId),
      loadSnoozesMap(userId),
      loadCancelledMap(userId),
    ])

    const dueMigrated = migrateKeysInRecord(dueTimes, idMap)
    const snoozeMigrated = migrateKeysInRecord(snoozes, idMap)
    const cancelMigrated = migrateKeysInRecord(cancelled, idMap)

    if (dueMigrated.changed) await saveRecordMap(dueTimesKey(userId), dueMigrated.next)
    if (snoozeMigrated.changed) await saveRecordMap(snoozesKey(userId), snoozeMigrated.next)
    if (cancelMigrated.changed) await saveRecordMap(cancelledKey(userId), cancelMigrated.next)

    return {
      localDueTimes: dueMigrated.next,
      overrides: {
        snoozes: snoozeMigrated.next,
        cancelled: cancelMigrated.next,
      },
    }
  })
}

/**
 * Pushes a disabled empty snapshot to the native Android module on sign-out or
 * user swap so the previous user's alarms, blocks, and task titles stop right
 * away. Leaves the device-level Focus Guard config in AsyncStorage intact.
 */
export async function clearNativeFocusGuardOnSignOut(): Promise<boolean> {
  const native = getNativeModule()
  if (!native) return false
  try {
    const emptySnapshot: NativeFocusSnapshot = {
      version: 1,
      userId: '',
      enabled: false,
      blockedPackages: [],
      allowedPackages: [],
      timers: { ...DEFAULT_FOCUS_TIMERS },
      tasks: [],
      updatedAtMs: Date.now(),
    }
    return (await native.syncStateSnapshot(JSON.stringify(emptySnapshot))) === true
  } catch {
    return false
  }
}

export async function getPermissionStatus(): Promise<PermissionStatus> {
  const native = getNativeModule()
  if (!native) return { ...EMPTY_PERMISSIONS }
  try {
    const raw = await native.getPermissionStatus()
    return {
      accessibilityEnabled: raw?.accessibilityEnabled === true,
      usageStatsEnabled: raw?.usageStatsEnabled === true,
      overlayEnabled: raw?.overlayEnabled === true,
      notificationsEnabled: raw?.notificationsEnabled === true,
      exactAlarmEnabled: raw?.exactAlarmEnabled === true,
      ignoringBatteryOptimizations: raw?.ignoringBatteryOptimizations === true,
    }
  } catch {
    return { ...EMPTY_PERMISSIONS }
  }
}

export async function openPermissionSettings(target: PermissionTarget): Promise<boolean> {
  const native = getNativeModule()
  if (!native) return false
  try {
    return (await native.openPermissionSettings(target)) === true
  } catch {
    return false
  }
}

function parseInstalledApp(item: unknown): InstalledAppInfo | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const rec = item as Record<string, unknown>
  if (typeof rec.packageName !== 'string' || !rec.packageName.trim()) return null
  const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : rec.packageName
  const isEssential = rec.isSystemRecommendedAllowed === true || rec.category === 'essential'
  return {
    packageName: rec.packageName,
    label,
    isSystemRecommendedAllowed: isEssential,
    category: isEssential ? 'essential' : 'app',
  }
}

export async function listInstalledApps(): Promise<InstalledAppInfo[]> {
  const native = getNativeModule()
  if (!native) return []
  try {
    const raw = await native.listInstalledApps()
    if (!Array.isArray(raw)) return []
    const apps: InstalledAppInfo[] = []
    for (const item of raw) {
      const parsed = parseInstalledApp(item)
      if (parsed) apps.push(parsed)
    }
    return apps.sort((a, b) => a.label.localeCompare(b.label))
  } catch {
    return []
  }
}

export async function getAppIcon(packageName: string): Promise<string | null> {
  const native = getNativeModule()
  if (!native || !packageName) return null
  try {
    const result = await native.getAppIcon(packageName)
    return typeof result === 'string' && result.startsWith('data:image/') ? result : null
  } catch {
    return null
  }
}

function parseActivePass(raw: string | null): ActivePassInfo | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const rec = parsed as Record<string, unknown>
    const expiresAtMs = typeof rec.expiresAtMs === 'number' ? rec.expiresAtMs : NaN
    const startedAtMs = typeof rec.startedAtMs === 'number' ? rec.startedAtMs : Date.now()
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) return null
    const packageName = typeof rec.packageName === 'string' ? rec.packageName : ''
    const appLabel =
      typeof rec.appLabel === 'string' && rec.appLabel.trim()
        ? rec.appLabel.trim()
        : packageName || 'App'
    const durationMinutes =
      typeof rec.durationMinutes === 'number' && Number.isFinite(rec.durationMinutes)
        ? rec.durationMinutes
        : Math.max(1, Math.round((expiresAtMs - startedAtMs) / 60_000))

    return {
      packageName,
      appLabel,
      reason: typeof rec.reason === 'string' ? rec.reason : 'Urgent pass',
      startedAtMs,
      expiresAtMs,
      durationMinutes,
    }
  } catch {
    return null
  }
}

export async function getActivePass(): Promise<ActivePassInfo | null> {
  const native = getNativeModule()
  if (!native) return null
  try {
    const raw = await native.getActivePass()
    return parseActivePass(raw)
  } catch {
    return null
  }
}

function parseBypassLogEntry(item: unknown): BypassLogEntry | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const rec = item as Record<string, unknown>
  if (
    typeof rec.id !== 'string' ||
    typeof rec.timestampMs !== 'number' ||
    typeof rec.packageName !== 'string' ||
    typeof rec.action !== 'string' ||
    !VALID_BYPASS_ACTIONS.has(rec.action)
  ) {
    return null
  }
  return {
    id: rec.id,
    timestampMs: rec.timestampMs,
    packageName: rec.packageName,
    appLabel:
      typeof rec.appLabel === 'string' && rec.appLabel.trim()
        ? rec.appLabel
        : rec.packageName,
    action: rec.action as BypassLogAction,
    reason: typeof rec.reason === 'string' ? rec.reason : '',
    taskTitle: typeof rec.taskTitle === 'string' ? rec.taskTitle : undefined,
    durationMinutes:
      typeof rec.durationMinutes === 'number' ? rec.durationMinutes : undefined,
  }
}

export async function getLocalBypassLog(): Promise<BypassLogEntry[]> {
  const native = getNativeModule()
  if (!native) return []
  try {
    const raw = await native.getLocalBypassLog()
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const entries: BypassLogEntry[] = []
    for (const item of parsed) {
      const entry = parseBypassLogEntry(item)
      if (entry) entries.push(entry)
    }
    return entries.sort((a, b) => b.timestampMs - a.timestampMs)
  } catch {
    return []
  }
}

export async function clearLocalBypassLog(): Promise<boolean> {
  const native = getNativeModule()
  if (!native) return false
  try {
    return (await native.clearLocalBypassLog()) === true
  } catch {
    return false
  }
}

export async function openTestBlocker(): Promise<boolean> {
  const native = getNativeModule()
  if (!native) return false
  try {
    return (await native.openTestBlocker()) === true
  } catch {
    return false
  }
}

function buildNativeSnapshot(
  userId: string,
  config: FocusGuardConfig,
  columns: readonly Column[],
  localDueTimes: Record<string, string>,
  overrides: LocalTaskOverrides,
): NativeFocusSnapshot {
  const safeConfig = normalizeFocusGuardConfig(config)
  const nowMs = Date.now()
  const tasks: NativeFocusTask[] = []

  for (const col of columns) {
    for (const card of col.cards) {
      if (isCardDone(card)) continue
      if (!card.due || !parseLocalDate(card.due)) continue
      const dueTime = localDueTimes[card.id]
      if (!dueTime || !isValidTimeHHMM(dueTime)) continue

      const snoozedUntilMs = overrides.snoozes[card.id]
      const activeSnooze =
        typeof snoozedUntilMs === 'number' && snoozedUntilMs > nowMs
          ? snoozedUntilMs
          : undefined
      const cancelledLocally = overrides.cancelled[card.id] === true ? true : undefined

      // Intentionally omit `description` to keep native snapshot well under 64 KB.
      tasks.push({
        id: card.id,
        title: card.title,
        columnTitle: col.title,
        dueDate: card.due,
        dueTime,
        progress: card.progress ?? 'Yet to be started',
        classification: card.classification,
        ...(activeSnooze !== undefined ? { snoozedUntilMs: activeSnooze } : {}),
        ...(cancelledLocally ? { cancelledLocally: true } : {}),
      })
    }
  }

  return {
    version: 1,
    userId,
    enabled: safeConfig.enabled,
    blockedPackages: safeConfig.blockedPackages,
    allowedPackages: safeConfig.allowedPackages,
    timers: normalizeFocusTimers(safeConfig.timers),
    tasks,
    updatedAtMs: nowMs,
  }
}

export async function syncFocusGuardSnapshot(input: SyncSnapshotInput): Promise<boolean> {
  const native = getNativeModule()
  if (!native || !input.userId) return false
  try {
    const overrides = input.overrides ?? (await loadLocalTaskOverrides(input.userId))
    const snapshot = buildNativeSnapshot(
      input.userId,
      input.config,
      input.columns,
      input.localDueTimes,
      overrides,
    )
    return (await native.syncStateSnapshot(JSON.stringify(snapshot))) === true
  } catch {
    return false
  }
}

function parsePendingAction(item: unknown): PendingNativeAction | null {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  const rec = item as Record<string, unknown>
  if (
    typeof rec.id !== 'string' ||
    !rec.id.trim() ||
    typeof rec.userId !== 'string' ||
    !rec.userId.trim() ||
    typeof rec.cardId !== 'string' ||
    !rec.cardId.trim() ||
    typeof rec.type !== 'string' ||
    !VALID_ACTION_TYPES.has(rec.type)
  ) {
    return null
  }
  return {
    id: rec.id,
    userId: rec.userId,
    cardId: rec.cardId,
    type: rec.type as PendingNativeActionType,
    newProgress: typeof rec.newProgress === 'string' ? rec.newProgress : undefined,
    snoozeUntilMs:
      typeof rec.snoozeUntilMs === 'number' && Number.isFinite(rec.snoozeUntilMs)
        ? rec.snoozeUntilMs
        : undefined,
    newDueDate: typeof rec.newDueDate === 'string' ? rec.newDueDate : undefined,
    newDueTime: typeof rec.newDueTime === 'string' ? rec.newDueTime : undefined,
    wasBeforeTarget:
      typeof rec.wasBeforeTarget === 'boolean' ? rec.wasBeforeTarget : undefined,
    reason: typeof rec.reason === 'string' ? rec.reason : undefined,
    createdAtMs:
      typeof rec.createdAtMs === 'number' && Number.isFinite(rec.createdAtMs)
        ? rec.createdAtMs
        : Date.now(),
  }
}

function findCardById(columns: readonly Column[], cardId: string): Card | undefined {
  for (const col of columns) {
    const match = col.cards.find((c) => c.id === cardId)
    if (match) return match
  }
  return undefined
}

async function drainNativeNotificationActionsInternal(
  userId: string,
  columns: readonly Column[],
  onEarlyCompletion?: (cardId: string) => void,
): Promise<DrainActionsResult> {
  const initialDueTimes = await loadLocalDueTimes(userId)
  const initialOverrides = await loadLocalTaskOverrides(userId)

  const native = getNativeModule()
  if (!native || !userId) {
    return {
      appliedCount: 0,
      processedIds: [],
      earlyCompletedCardIds: [],
      localDueTimes: initialDueTimes,
      overrides: initialOverrides,
      hadMutations: false,
    }
  }

  const parsedActions: PendingNativeAction[] = []
  try {
    const raw = await native.getPendingNotificationActions()
    if (!raw) {
      return {
        appliedCount: 0,
        processedIds: [],
        earlyCompletedCardIds: [],
        localDueTimes: initialDueTimes,
        overrides: initialOverrides,
        hadMutations: false,
      }
    }
    const decoded: unknown = JSON.parse(raw)
    if (!Array.isArray(decoded)) {
      return {
        appliedCount: 0,
        processedIds: [],
        earlyCompletedCardIds: [],
        localDueTimes: initialDueTimes,
        overrides: initialOverrides,
        hadMutations: false,
      }
    }
    for (const item of decoded) {
      const action = parsePendingAction(item)
      if (action) parsedActions.push(action)
    }
  } catch {
    return {
      appliedCount: 0,
      processedIds: [],
      earlyCompletedCardIds: [],
      localDueTimes: initialDueTimes,
      overrides: initialOverrides,
      hadMutations: false,
    }
  }

  // Only process actions that belong to the signed-in user; keep other users' entries untouched.
  const userActions = parsedActions
    .filter((a) => a.userId === userId)
    .sort((a, b) => a.createdAtMs - b.createdAtMs)

  if (userActions.length === 0) {
    return {
      appliedCount: 0,
      processedIds: [],
      earlyCompletedCardIds: [],
      localDueTimes: initialDueTimes,
      overrides: initialOverrides,
      hadMutations: false,
    }
  }

  // Track ONLY touched keys so concurrent UI updates to unrelated cards are never overwritten.
  const touchedDueTimes = new Map<string, string>()
  const touchedSnoozes = new Map<string, number | null>()
  const touchedCancelled = new Map<string, boolean | null>()
  const processedIds: string[] = []
  const earlyCompletedCardIds: string[] = []
  let hadMutations = false

  for (const action of userActions) {
    const card = findCardById(columns, action.cardId)

    try {
      switch (action.type) {
        case 'progress':
        case 'done': {
          const newProgress =
            action.type === 'done'
              ? 'Done'
              : action.newProgress && isValidProgressStep(action.newProgress)
              ? action.newProgress
              : nextProgressStep(card?.progress)

          await enqueueOutboxOp(userId, {
            type: 'update_card',
            cardId: action.cardId,
            updates: { progress: newProgress },
          })
          hadMutations = true

          if (newProgress === 'Done') {
            touchedSnoozes.set(action.cardId, null)
            touchedCancelled.set(action.cardId, null)

            const effectiveDueTime =
              touchedDueTimes.get(action.cardId) ?? initialDueTimes[action.cardId]
            const wasBeforeTarget =
              typeof action.wasBeforeTarget === 'boolean'
                ? action.wasBeforeTarget
                : isTaskCompletedBeforeTarget(
                    card?.due,
                    effectiveDueTime,
                    action.createdAtMs,
                  )

            if (wasBeforeTarget) {
              await enqueueOutboxOp(userId, {
                type: 'record_early_completion',
                cardId: action.cardId,
              })
              earlyCompletedCardIds.push(action.cardId)
              onEarlyCompletion?.(action.cardId)
            }
          }

          processedIds.push(action.id)
          break
        }

        case 'postpone': {
          if (action.newDueTime && isValidTimeHHMM(action.newDueTime)) {
            touchedDueTimes.set(action.cardId, action.newDueTime.trim())
          }
          // Only standard v1 `due` (YYYY-MM-DD) is sent to Supabase; `dueTime` stays strictly local.
          if (
            action.newDueDate &&
            parseLocalDate(action.newDueDate) &&
            action.newDueDate !== card?.due
          ) {
            await enqueueOutboxOp(userId, {
              type: 'update_card',
              cardId: action.cardId,
              updates: { due: action.newDueDate },
            })
            hadMutations = true
          }
          touchedSnoozes.set(action.cardId, null)
          touchedCancelled.set(action.cardId, null)
          processedIds.push(action.id)
          break
        }

        case 'cancel': {
          // Intentionally keep Break Glass cancellations strictly local:
          // the card stays honestly open/visible on the board (never falsely
          // marked Done or boosting completed/early-completion stats), while
          // Focus Guard stops blocking apps on account of it.
          touchedCancelled.set(action.cardId, true)
          touchedSnoozes.set(action.cardId, null)
          processedIds.push(action.id)
          break
        }

        case 'snooze': {
          if (typeof action.snoozeUntilMs === 'number' && action.snoozeUntilMs > 0) {
            touchedSnoozes.set(action.cardId, action.snoozeUntilMs)
          }
          processedIds.push(action.id)
          break
        }
      }
    } catch {
      // Leave unprocessed action ID in native queue so it retries safely next drain.
    }
  }

  // Merge ONLY touched keys into live AsyncStorage under lock before clearing native queue.
  const merged = await withLocalStorageLock(async () => {
    const liveDueTimes = await loadLocalDueTimes(userId)
    const liveSnoozes = await loadSnoozesMap(userId)
    const liveCancelled = await loadCancelledMap(userId)

    let dueDirty = false
    for (const [cardId, time] of touchedDueTimes.entries()) {
      if (liveDueTimes[cardId] !== time) {
        liveDueTimes[cardId] = time
        dueDirty = true
      }
    }

    let snoozeDirty = false
    for (const [cardId, value] of touchedSnoozes.entries()) {
      if (value === null) {
        if (liveSnoozes[cardId] !== undefined) {
          delete liveSnoozes[cardId]
          snoozeDirty = true
        }
      } else if (liveSnoozes[cardId] !== value) {
        liveSnoozes[cardId] = value
        snoozeDirty = true
      }
    }

    let cancelDirty = false
    for (const [cardId, value] of touchedCancelled.entries()) {
      if (value === null) {
        if (liveCancelled[cardId] !== undefined) {
          delete liveCancelled[cardId]
          cancelDirty = true
        }
      } else if (liveCancelled[cardId] !== value) {
        liveCancelled[cardId] = value
        cancelDirty = true
      }
    }

    if (dueDirty) await saveRecordMap(dueTimesKey(userId), liveDueTimes)
    if (snoozeDirty) await saveRecordMap(snoozesKey(userId), liveSnoozes)
    if (cancelDirty) await saveRecordMap(cancelledKey(userId), liveCancelled)

    return {
      localDueTimes: liveDueTimes,
      overrides: {
        snoozes: liveSnoozes,
        cancelled: liveCancelled,
      },
    }
  })

  if (processedIds.length > 0) {
    try {
      await native.clearPendingNotificationActions(processedIds)
    } catch {
      // Non-fatal: outbox ops and local overrides are already compacted/idempotent.
    }
  }

  return {
    appliedCount: processedIds.length,
    processedIds,
    earlyCompletedCardIds,
    localDueTimes: merged.localDueTimes,
    overrides: merged.overrides,
    hadMutations,
  }
}

export function drainNativeNotificationActions(
  userId: string,
  columns: readonly Column[],
  onEarlyCompletion?: (cardId: string) => void,
): Promise<DrainActionsResult> {
  const run = drainChain.then(
    () => drainNativeNotificationActionsInternal(userId, columns, onEarlyCompletion),
    () => drainNativeNotificationActionsInternal(userId, columns, onEarlyCompletion),
  )
  drainChain = run.catch(() => ({
    appliedCount: 0,
    processedIds: [],
    earlyCompletedCardIds: [],
    localDueTimes: {},
    overrides: { snoozes: {}, cancelled: {} },
    hadMutations: false,
  }))
  return run
}
