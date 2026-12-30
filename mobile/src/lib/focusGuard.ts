import { Platform } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { requireOptionalNativeModule } from 'expo'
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

type FocusGuardNativeModule = {
  isAvailable(): boolean
  getPermissionStatus(): Promise<Partial<PermissionStatus>> | Partial<PermissionStatus>
  openPermissionSettings(target: PermissionTarget): Promise<boolean> | boolean
  listInstalledApps(): Promise<unknown[]> | unknown[]
  getAppIcon(packageName: string): Promise<string | null> | string | null
  syncStateSnapshot(snapshotJson: string): Promise<boolean> | boolean
  getPendingNotificationActions(): Promise<string> | string
  clearPendingNotificationActions(actionIds: string[]): Promise<boolean> | boolean
  getLocalBypassLog(): Promise<string> | string
  clearLocalBypassLog(): Promise<boolean> | boolean
  getActivePass(): Promise<string | null> | string | null
  openTestBlocker(): Promise<boolean> | boolean
}

let cachedNativeModule: FocusGuardNativeModule | null | undefined

function getNativeModule(): FocusGuardNativeModule | null {
  if (Platform.OS !== 'android') return null
  if (cachedNativeModule !== undefined) return cachedNativeModule
  try {
    const mod = requireOptionalNativeModule<FocusGuardNativeModule>('FocusGuard')
    cachedNativeModule = mod ?? null
  } catch {
    cachedNativeModule = null
  }
  return cachedNativeModule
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

export async function loadLocalDueTimes(userId: string): Promise<Record<string, string>> {
  if (!userId) return {}
  try {
    const raw = await AsyncStorage.getItem(`${LOCAL_DUE_TIMES_PREFIX}${userId}`)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [cardId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && isValidTimeHHMM(value)) {
        out[cardId] = value.trim()
      }
    }
    return out
  } catch {
    return {}
  }
}

async function saveLocalDueTimesRaw(
  userId: string,
  map: Record<string, string>,
): Promise<void> {
  const key = `${LOCAL_DUE_TIMES_PREFIX}${userId}`
  if (Object.keys(map).length === 0) {
    await AsyncStorage.removeItem(key)
    return
  }
  await AsyncStorage.setItem(key, JSON.stringify(map))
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
    await saveLocalDueTimesRaw(userId, current)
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
      await saveLocalDueTimesRaw(userId, next)
    }
    return next
  })
}

async function loadSnoozesMap(userId: string): Promise<Record<string, number>> {
  if (!userId) return {}
  try {
    const raw = await AsyncStorage.getItem(`${LOCAL_SNOOZES_PREFIX}${userId}`)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const nowMs = Date.now()
    const out: Record<string, number> = {}
    for (const [cardId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'number' && Number.isFinite(value) && value > nowMs) {
        out[cardId] = value
      }
    }
    return out
  } catch {
    return {}
  }
}

async function saveSnoozesMap(userId: string, map: Record<string, number>): Promise<void> {
  const key = `${LOCAL_SNOOZES_PREFIX}${userId}`
  if (Object.keys(map).length === 0) {
    await AsyncStorage.removeItem(key)
    return
  }
  await AsyncStorage.setItem(key, JSON.stringify(map))
}

async function loadCancelledMap(userId: string): Promise<Record<string, boolean>> {
  if (!userId) return {}
  try {
    const raw = await AsyncStorage.getItem(`${LOCAL_CANCELLED_PREFIX}${userId}`)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, boolean> = {}
    for (const [cardId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value === true) {
        out[cardId] = true
      }
    }
    return out
  } catch {
    return {}
  }
}

async function saveCancelledMap(userId: string, map: Record<string, boolean>): Promise<void> {
  const key = `${LOCAL_CANCELLED_PREFIX}${userId}`
  if (Object.keys(map).length === 0) {
    await AsyncStorage.removeItem(key)
    return
  }
  await AsyncStorage.setItem(key, JSON.stringify(map))
}

export async function loadLocalTaskOverrides(userId: string): Promise<LocalTaskOverrides> {
  if (!userId) return { snoozes: {}, cancelled: {} }
  const [snoozes, cancelled] = await Promise.all([
    loadSnoozesMap(userId),
    loadCancelledMap(userId),
  ])
  return { snoozes, cancelled }
}

export async function getPermissionStatus(): Promise<PermissionStatus> {
  const native = getNativeModule()
  if (!native) return { ...EMPTY_PERMISSIONS }
  try {
    const raw = await Promise.resolve(native.getPermissionStatus())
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
    return (await Promise.resolve(native.openPermissionSettings(target))) === true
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
    const raw = await Promise.resolve(native.listInstalledApps())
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
    const result = await Promise.resolve(native.getAppIcon(packageName))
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
    return {
      packageName: typeof rec.packageName === 'string' ? rec.packageName : undefined,
      appLabel: typeof rec.appLabel === 'string' ? rec.appLabel : undefined,
      reason: typeof rec.reason === 'string' ? rec.reason : 'Urgent pass',
      startedAtMs,
      expiresAtMs,
      durationMinutes:
        typeof rec.durationMinutes === 'number' ? rec.durationMinutes : undefined,
    }
  } catch {
    return null
  }
}

export async function getActivePass(): Promise<ActivePassInfo | null> {
  const native = getNativeModule()
  if (!native) return null
  try {
    const raw = await Promise.resolve(native.getActivePass())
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
    const raw = await Promise.resolve(native.getLocalBypassLog())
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
    return (await Promise.resolve(native.clearLocalBypassLog())) === true
  } catch {
    return false
  }
}

export async function openTestBlocker(): Promise<boolean> {
  const native = getNativeModule()
  if (!native) return false
  try {
    return (await Promise.resolve(native.openTestBlocker())) === true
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

      tasks.push({
        id: card.id,
        title: card.title,
        columnTitle: col.title,
        dueDate: card.due,
        dueTime,
        progress: card.progress ?? 'Yet to be started',
        description: card.description,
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
    return (await Promise.resolve(native.syncStateSnapshot(JSON.stringify(snapshot)))) === true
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
  const localDueTimes = await loadLocalDueTimes(userId)
  const overrides = await loadLocalTaskOverrides(userId)

  const native = getNativeModule()
  if (!native || !userId) {
    return {
      appliedCount: 0,
      processedIds: [],
      earlyCompletedCardIds: [],
      localDueTimes,
      overrides,
      hadMutations: false,
    }
  }

  let parsedActions: PendingNativeAction[] = []
  try {
    const raw = await Promise.resolve(native.getPendingNotificationActions())
    if (!raw) {
      return {
        appliedCount: 0,
        processedIds: [],
        earlyCompletedCardIds: [],
        localDueTimes,
        overrides,
        hadMutations: false,
      }
    }
    const decoded: unknown = JSON.parse(raw)
    if (!Array.isArray(decoded)) {
      return {
        appliedCount: 0,
        processedIds: [],
        earlyCompletedCardIds: [],
        localDueTimes,
        overrides,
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
      localDueTimes,
      overrides,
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
      localDueTimes,
      overrides,
      hadMutations: false,
    }
  }

  const nextDueTimes: Record<string, string> = { ...localDueTimes }
  const nextSnoozes: Record<string, number> = { ...overrides.snoozes }
  const nextCancelled: Record<string, boolean> = { ...overrides.cancelled }
  const processedIds: string[] = []
  const earlyCompletedCardIds: string[] = []

  let dueTimesDirty = false
  let snoozesDirty = false
  let cancelledDirty = false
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
            if (nextSnoozes[action.cardId] !== undefined) {
              delete nextSnoozes[action.cardId]
              snoozesDirty = true
            }
            if (nextCancelled[action.cardId] !== undefined) {
              delete nextCancelled[action.cardId]
              cancelledDirty = true
            }

            const wasBeforeTarget =
              typeof action.wasBeforeTarget === 'boolean'
                ? action.wasBeforeTarget
                : isTaskCompletedBeforeTarget(
                    card?.due,
                    nextDueTimes[action.cardId],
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
            nextDueTimes[action.cardId] = action.newDueTime.trim()
            dueTimesDirty = true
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
          if (nextSnoozes[action.cardId] !== undefined) {
            delete nextSnoozes[action.cardId]
            snoozesDirty = true
          }
          if (nextCancelled[action.cardId] !== undefined) {
            delete nextCancelled[action.cardId]
            cancelledDirty = true
          }
          processedIds.push(action.id)
          break
        }

        case 'cancel': {
          // Intentionally keep Break Glass cancellations strictly local:
          // the card stays honestly open/visible on the board (never falsely
          // marked Done or boosting completed/early-completion stats), while
          // Focus Guard stops blocking apps on account of it.
          nextCancelled[action.cardId] = true
          cancelledDirty = true
          if (nextSnoozes[action.cardId] !== undefined) {
            delete nextSnoozes[action.cardId]
            snoozesDirty = true
          }
          processedIds.push(action.id)
          break
        }

        case 'snooze': {
          if (typeof action.snoozeUntilMs === 'number' && action.snoozeUntilMs > 0) {
            nextSnoozes[action.cardId] = action.snoozeUntilMs
            snoozesDirty = true
          }
          processedIds.push(action.id)
          break
        }
      }
    } catch {
      // Leave unprocessed action ID in native queue so it retries safely next drain.
    }
  }

  // Persist local metadata updates before clearing processed native actions.
  if (dueTimesDirty || snoozesDirty || cancelledDirty) {
    await withLocalStorageLock(async () => {
      if (dueTimesDirty) await saveLocalDueTimesRaw(userId, nextDueTimes)
      if (snoozesDirty) await saveSnoozesMap(userId, nextSnoozes)
      if (cancelledDirty) await saveCancelledMap(userId, nextCancelled)
    })
  }

  if (processedIds.length > 0) {
    try {
      await Promise.resolve(native.clearPendingNotificationActions(processedIds))
    } catch {
      // Non-fatal: outbox ops and local overrides are already compacted/idempotent.
    }
  }

  return {
    appliedCount: processedIds.length,
    processedIds,
    earlyCompletedCardIds,
    localDueTimes: nextDueTimes,
    overrides: {
      snoozes: nextSnoozes,
      cancelled: nextCancelled,
    },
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
