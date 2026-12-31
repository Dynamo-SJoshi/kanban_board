import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react'
import {
  ActivityIndicator,
  Alert,
  AppState,
  Image,
  KeyboardAvoidingView,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useColorScheme,
  useWindowDimensions,
  View,
} from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import NetInfo from '@react-native-community/netinfo'
import { StatusBar } from 'expo-status-bar'
import * as Haptics from 'expo-haptics'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import type { User } from '@supabase/supabase-js'
import Bell from 'lucide-react-native/icons/bell'
import BellRing from 'lucide-react-native/icons/bell-ring'
import CalendarDays from 'lucide-react-native/icons/calendar-days'
import Check from 'lucide-react-native/icons/check'
import CheckCircle2 from 'lucide-react-native/icons/check-circle-2'
import ChevronDown from 'lucide-react-native/icons/chevron-down'
import CloudOff from 'lucide-react-native/icons/cloud-off'
import Flame from 'lucide-react-native/icons/flame'
import History from 'lucide-react-native/icons/history'
import Plus from 'lucide-react-native/icons/plus'
import RefreshCw from 'lucide-react-native/icons/refresh-cw'
import RotateCcw from 'lucide-react-native/icons/rotate-ccw'
import Search from 'lucide-react-native/icons/search'
import { SentryGuardIcon } from './src/components/SentryGuardIcon'
import X from 'lucide-react-native/icons/x'
import { isSupabaseConfigured, supabase } from './src/lib/supabase'
import { getFriendlyAppError } from './src/lib/errors'
import {
  DEFAULT_FOCUS_GUARD_CONFIG,
  isTaskCompletedBeforeTarget,
  type FocusGuardConfig,
} from './src/lib/focusGuardRules'
import {
  clearNativeFocusGuardOnSignOut,
  drainNativeNotificationActions,
  loadFocusGuardConfig,
  loadLocalDueTimes,
  loadLocalTaskOverrides,
  migrateLocalFocusIds,
  pruneLocalDueTimes,
  saveFocusGuardConfig,
  setLocalDueTime,
  syncFocusGuardSnapshot,
  type LocalTaskOverrides,
} from './src/lib/focusGuard'
import {
  cancelAllReminders,
  clearNotificationBadge,
  scheduleDailyReminders,
  sendTestNotification,
} from './src/lib/notifications'
import {
  applyOutboxToColumns,
  applyTempIdMapToColumns,
  enqueueOutboxOp,
  isStorageQuotaError,
  isTempId,
  loadCachedBoard,
  loadOutbox,
  makeTempCardId,
  makeTempColumnId,
  saveCachedBoard,
  type OutboxOp,
  type OutboxPayload,
  type PositionChange,
} from './src/lib/offlineStore'
import { flushOutbox, isDeviceOnline, isNetworkLikeError } from './src/lib/syncEngine'
import { registerBackgroundSync, unregisterBackgroundSync } from './src/lib/backgroundSync'
import {
  mapBoardRowsToColumns,
  parseCardMetadata,
  serializeCardMetadata,
  type ActivityLog,
  type BoardRow,
  type Card,
  type CardRow,
  type CardUpdateInput,
  type Classification,
  type Column,
  type ColumnRow,
} from './src/types/kanban'
import {
  COLUMN_ACCENTS,
  DARK_THEME,
  isCardDone,
  isCardDueTodayOrOverdue,
  isCardOverdue,
  LIGHT_THEME,
  parseLocalDate,
} from './src/theme'
import { AuthScreen } from './src/components/AuthScreen'
import { FocusGuardModal } from './src/components/FocusGuardModal'
import { KanbanColumn } from './src/components/KanbanColumn'
import {
  DueDateModal,
  FilterPickerModal,
  HistoryDrawerModal,
  MoveCardModal,
  ProgressPickerModal,
  UserMenuModal,
  type SearchFilter,
} from './src/components/Modals'

const DARK_MODE_STORAGE_KEY = 'kanban-dark-mode'
const NOTIFICATIONS_STORAGE_KEY = 'kanban-notifications-enabled'
const NORTHSTAR_LOGO = require('./assets/northstar-logo.webp')

const FILTER_LABELS: Record<SearchFilter, string> = {
  all: 'All fields',
  title: 'Title',
  classification: 'Classification',
  lane: 'Lane Name',
}

type PendingDeleteEntry = {
  timerId: ReturnType<typeof setTimeout>
  card: Card
  columnId: string
  position: number
  ownerId: string
}

type PendingColumnDeleteEntry = {
  timerId: ReturnType<typeof setTimeout>
  column: Column
  position: number
  ownerId: string
}

type ToastState =
  | { visible: true; message: string; actionType: 'info' }
  | {
      visible: true
      message: string
      actionType: 'delete'
      data: { card: Card; columnId: string; position: number }
    }
  | {
      visible: true
      message: string
      actionType: 'delete_column'
      data: { column: Column; position: number }
    }
  | {
      visible: true
      message: string
      actionType: 'add_column'
      data: { columnId: string }
    }
  | {
      visible: true
      message: string
      actionType: 'rename_column'
      data: { columnId: string; prevTitle: string }
    }
  | {
      visible: true
      message: string
      actionType: 'update_wip'
      data: { columnId: string; prevWipLimit: number | undefined }
    }
  | {
      visible: true
      message: string
      actionType: 'move'
      data: {
        cardId: string
        fromColumnId: string
        fromIndex: number
        toColumnId: string
      }
    }

function mapOutboxToPendingLogs(
  ops: OutboxOp[],
  boardId: string,
  userId: string,
  currentColumns: Column[],
): ActivityLog[] {
  const colNameById = new Map(currentColumns.map((c) => [c.id, c.title]))
  const logs: ActivityLog[] = []
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i]
    if (op.type === 'add_column') {
      logs.push({
        id: `pending-${op.id}`,
        board_id: boardId,
        user_id: userId,
        card_title: op.title,
        action: 'column_created',
        details: { entity: 'column' },
        created_at: op.createdAt,
      })
    } else if (op.type === 'rename_column') {
      logs.push({
        id: `pending-${op.id}`,
        board_id: boardId,
        user_id: userId,
        card_title: op.title,
        action: 'column_renamed',
        details: { entity: 'column', to_title: op.title },
        created_at: op.createdAt,
      })
    } else if (op.type === 'update_wip') {
      logs.push({
        id: `pending-${op.id}`,
        board_id: boardId,
        user_id: userId,
        card_title: colNameById.get(op.columnId) ?? 'Lane',
        action: 'column_wip_updated',
        details: { entity: 'column', to_wip: op.wipLimit },
        created_at: op.createdAt,
      })
    } else if (op.type === 'delete_column') {
      logs.push({
        id: `pending-${op.id}`,
        board_id: boardId,
        user_id: userId,
        card_title: 'Lane',
        action: 'column_deleted',
        details: { entity: 'column' },
        created_at: op.createdAt,
      })
    } else if (op.type === 'add_card') {
      logs.push({
        id: `pending-${op.id}`,
        board_id: boardId,
        user_id: userId,
        card_title: op.title,
        action: 'created',
        details: null,
        created_at: op.createdAt,
      })
    } else if (op.type === 'delete_card') {
      logs.push({
        id: `pending-${op.id}`,
        board_id: boardId,
        user_id: userId,
        card_title: 'Card',
        action: 'deleted',
        details: null,
        created_at: op.createdAt,
      })
    }
  }
  return logs.slice(0, 15)
}

function normalizeCardPositions(columnsToNormalize: Column[]): Column[] {
  return columnsToNormalize.map((column) => ({
    ...column,
    cards: column.cards.map((card, position) => ({
      ...card,
      position,
    })),
  }))
}

function getPositionChanges(prevColumns: Column[], nextColumns: Column[]): PositionChange[] {
  const prevMap = new Map<string, { columnId: string; position: number }>()
  for (const col of prevColumns) {
    col.cards.forEach((card, position) => {
      prevMap.set(card.id, { columnId: col.id, position })
    })
  }

  const changes: PositionChange[] = []
  for (const col of nextColumns) {
    col.cards.forEach((card, position) => {
      const prev = prevMap.get(card.id)
      if (!prev || prev.columnId !== col.id || prev.position !== position) {
        changes.push({ cardId: card.id, columnId: col.id, position })
      }
    })
  }
  return changes
}

async function triggerHaptic(type: 'light' | 'medium' | 'success') {
  if (Platform.OS === 'web') return
  try {
    if (type === 'success') {
      await Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    } else if (type === 'medium') {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium)
    } else {
      await Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
    }
  } catch {
    // Ignore haptic failures on devices without vibrator support
  }
}

async function updateChangedCardPositions(
  changes: PositionChange[],
  ownerId: string,
): Promise<void> {
  if (changes.length === 0) return

  const results = await Promise.all(
    changes.map((change) =>
      supabase
        .from('cards')
        .update({ column_id: change.columnId, position: change.position })
        .eq('id', change.cardId)
        .eq('owner_id', ownerId),
    ),
  )

  const failed = results.find((res) => res.error)
  if (failed?.error) {
    throw failed.error
  }
}

function NorthstarApp() {
  const systemScheme = useColorScheme()
  const { width: windowWidth } = useWindowDimensions()
  const laneWidth = Math.min(Math.max(windowWidth - 48, 286), 328)

  const [user, setUser] = useState<User | null>(null)
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false)
  const [isAuthLoading, setIsAuthLoading] = useState(isSupabaseConfigured)
  const [boardId, setBoardId] = useState<string | null>(null)
  const [isBoardLoading, setIsBoardLoading] = useState(false)
  const [boardError, setBoardError] = useState('')
  const [columns, setColumns] = useState<Column[]>([])
  const [newCardTitles, setNewCardTitles] = useState<Record<string, string>>({})
  const [newCardClassifications, setNewCardClassifications] = useState<
    Record<string, Classification>
  >({})
  const [newColumnTitle, setNewColumnTitle] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchFilter, setSearchFilter] = useState<SearchFilter>('all')
  const [sortByDueDate, setSortByDueDate] = useState(false)
  const [isShowingStats, setIsShowingStats] = useState(false)

  const [isDarkMode, setIsDarkMode] = useState(false)
  const [isThemeLoaded, setIsThemeLoaded] = useState(false)
  const [isMenuOpen, setIsMenuOpen] = useState(false)
  const [isFilterOpen, setIsFilterOpen] = useState(false)
  const [earlyCompletionsCount, setEarlyCompletionsCount] = useState(0)

  const [isPushEnabled, setIsPushEnabled] = useState(false)
  const [isSubscribing, setIsSubscribing] = useState(false)

  const [isOffline, setIsOffline] = useState(false)
  const [pendingSyncCount, setPendingSyncCount] = useState(0)
  const [isSyncing, setIsSyncing] = useState(false)

  const [focusConfig, setFocusConfig] = useState<FocusGuardConfig>(DEFAULT_FOCUS_GUARD_CONFIG)
  const [isFocusConfigLoaded, setIsFocusConfigLoaded] = useState(false)
  const [localDueTimes, setLocalDueTimes] = useState<Record<string, string>>({})
  const [localTaskOverrides, setLocalTaskOverrides] = useState<LocalTaskOverrides>({
    snoozes: {},
    cancelled: {},
  })
  const [isFocusGuardOpen, setIsFocusGuardOpen] = useState(false)

  const [activityLogs, setActivityLogs] = useState<ActivityLog[]>([])
  const [pendingActivityLogs, setPendingActivityLogs] = useState<ActivityLog[]>([])
  const [isHistoryOpen, setIsHistoryOpen] = useState(false)
  const [isHistoryLoading, setIsHistoryLoading] = useState(false)
  const [toast, setToast] = useState<ToastState | null>(null)

  const [duePickerTarget, setDuePickerTarget] = useState<{
    columnId: string
    card: Card
  } | null>(null)
  const [progressPickerTarget, setProgressPickerTarget] = useState<{
    columnId: string
    card: Card
  } | null>(null)
  const [moveSheetTarget, setMoveSheetTarget] = useState<{
    columnId: string
    card: Card
  } | null>(null)

  const columnsRef = useRef(columns)
  columnsRef.current = columns

  const boardIdRef = useRef(boardId)
  boardIdRef.current = boardId

  const earlyCountRef = useRef(earlyCompletionsCount)
  earlyCountRef.current = earlyCompletionsCount

  const newCardTitlesRef = useRef(newCardTitles)
  newCardTitlesRef.current = newCardTitles

  const newCardClassificationsRef = useRef(newCardClassifications)
  newCardClassificationsRef.current = newCardClassifications

  const newColumnTitleRef = useRef(newColumnTitle)
  newColumnTitleRef.current = newColumnTitle

  const isOfflineRef = useRef(isOffline)
  isOfflineRef.current = isOffline

  const localDueTimesRef = useRef(localDueTimes)
  localDueTimesRef.current = localDueTimes

  const focusConfigRef = useRef(focusConfig)
  focusConfigRef.current = focusConfig

  const boardScrollRef = useRef<ComponentRef<typeof ScrollView>>(null)
  const pendingDeletesRef = useRef<Map<string, PendingDeleteEntry>>(new Map())
  const pendingColumnDeletesRef = useRef<Map<string, PendingColumnDeleteEntry>>(new Map())
  const cardUpdateQueuesRef = useRef<Map<string, Promise<void>>>(new Map())
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const countedEarlyIdsRef = useRef<Set<string>>(new Set())
  const isAddingColumnRef = useRef(false)
  const prevUserIdRef = useRef<string | null>(null)
  const focusConfigSeqRef = useRef(0)
  const boardLoadInFlightRef = useRef<Map<string, Promise<BoardRow>>>(new Map())

  const effectiveDark = user ? isDarkMode : systemScheme === 'dark'
  const theme = effectiveDark ? DARK_THEME : LIGHT_THEME

  const commitColumns = useCallback(
    (next: Column[], activeUserId?: string, activeBoardId?: string | null) => {
      columnsRef.current = next
      setColumns(next)
      const uid = activeUserId ?? prevUserIdRef.current
      const bid = activeBoardId !== undefined ? activeBoardId : boardIdRef.current
      if (uid && bid) {
        void saveCachedBoard(uid, {
          boardId: bid,
          columns: next,
          earlyCompletionsCount: earlyCountRef.current,
        })
      }
    },
    [],
  )

  const clearToastTimer = useCallback(() => {
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current)
      toastTimeoutRef.current = null
    }
  }, [])

  const showToastWithTimeout = useCallback(
    (nextToast: ToastState, durationMs = 6000) => {
      clearToastTimer()
      setToast(nextToast)
      toastTimeoutRef.current = setTimeout(() => {
        setToast((curr) => (curr === nextToast ? null : curr))
        toastTimeoutRef.current = null
      }, durationMs)
    },
    [clearToastTimer],
  )

  const queueMutation = useCallback(
    async (userId: string, payload: OutboxPayload) => {
      try {
        const nextOps = await enqueueOutboxOp(userId, payload)
        if (prevUserIdRef.current === userId) {
          setPendingSyncCount(nextOps.length)
        }
        // Ensure Android WorkManager background task is armed so changes upload even after app close
        void registerBackgroundSync()
      } catch (err) {
        const message = isStorageQuotaError(err)
          ? 'Device storage is full. Please free up space or connect to sync your changes.'
          : "We couldn't save that offline change on this device right now."
        setBoardError(message)
        showToastWithTimeout({ visible: true, message, actionType: 'info' }, 5000)
      }
    },
    [showToastWithTimeout],
  )

  const flushPendingDeletes = useCallback(async () => {
    const colEntries = Array.from(pendingColumnDeletesRef.current.values())
    const deletingColIds = new Set(colEntries.map((e) => e.column.id))
    pendingColumnDeletesRef.current.clear()
    for (const entry of colEntries) {
      clearTimeout(entry.timerId)
    }

    const cardEntries = Array.from(pendingDeletesRef.current.values())
    pendingDeletesRef.current.clear()
    for (const entry of cardEntries) {
      clearTimeout(entry.timerId)
    }

    if (colEntries.length === 0 && cardEntries.length === 0) return

    const online = await isDeviceOnline()

    // Flush column deletes first (cascades child cards in Supabase).
    // On ANY error (including 401/expired session), queue into outbox so deletes are never silently dropped.
    for (const entry of colEntries) {
      if (!online || isTempId(entry.column.id)) {
        await enqueueOutboxOp(entry.ownerId, {
          type: 'delete_column',
          columnId: entry.column.id,
        }).catch(() => {})
        continue
      }
      const { error } = await supabase
        .from('columns')
        .delete()
        .eq('id', entry.column.id)
        .eq('owner_id', entry.ownerId)
      if (error) {
        await enqueueOutboxOp(entry.ownerId, {
          type: 'delete_column',
          columnId: entry.column.id,
        }).catch(() => {})
      }
    }

    // Skip card deletes whose parent column is already being deleted
    for (const entry of cardEntries) {
      if (deletingColIds.has(entry.columnId)) continue
      if (!online || isTempId(entry.card.id)) {
        await enqueueOutboxOp(entry.ownerId, { type: 'delete_card', cardId: entry.card.id }).catch(
          () => {},
        )
        continue
      }
      const { error } = await supabase
        .from('cards')
        .delete()
        .eq('id', entry.card.id)
        .eq('owner_id', entry.ownerId)
      if (error) {
        await enqueueOutboxOp(entry.ownerId, { type: 'delete_card', cardId: entry.card.id }).catch(
          () => {},
        )
      }
    }
  }, [])

  const resetUserScopedState = useCallback(
    (clearRecovery: boolean) => {
      clearToastTimer()
      countedEarlyIdsRef.current.clear()
      cardUpdateQueuesRef.current.clear()
      boardIdRef.current = null
      setBoardId(null)
      columnsRef.current = []
      setColumns([])
      setNewCardTitles({})
      setNewCardClassifications({})
      setNewColumnTitle('')
      setSearchQuery('')
      setSearchFilter('all')
      setSortByDueDate(false)
      setIsShowingStats(false)
      setIsMenuOpen(false)
      setIsFilterOpen(false)
      setIsHistoryOpen(false)
      setIsHistoryLoading(false)
      setIsSubscribing(false)
      setPendingSyncCount(0)
      setIsSyncing(false)
      setLocalDueTimes({})
      localDueTimesRef.current = {}
      setLocalTaskOverrides({ snoozes: {}, cancelled: {} })
      setIsFocusGuardOpen(false)
      setDuePickerTarget(null)
      setProgressPickerTarget(null)
      setMoveSheetTarget(null)
      setActivityLogs([])
      setPendingActivityLogs([])
      earlyCountRef.current = 0
      setEarlyCompletionsCount(0)
      setBoardError('')
      setToast(null)
      setIsBoardLoading(false)
      if (clearRecovery) setIsPasswordRecovery(false)
    },
    [clearToastTimer],
  )

  const handleUpdateFocusConfig = useCallback(
    (updater: FocusGuardConfig | ((prev: FocusGuardConfig) => FocusGuardConfig)) => {
      const seq = ++focusConfigSeqRef.current
      const next =
        typeof updater === 'function' ? updater(focusConfigRef.current) : updater
      focusConfigRef.current = next
      setFocusConfig(next)
      void saveFocusGuardConfig(next).then((saved) => {
        if (focusConfigSeqRef.current !== seq) return
        focusConfigRef.current = saved
        setFocusConfig(saved)
      })
    },
    [],
  )

  const drainAndApplyNativeActions = useCallback(
    async (activeUserId: string, baseColumns?: Column[]) => {
      const sourceCols = baseColumns ?? columnsRef.current
      const drained = await drainNativeNotificationActions(
        activeUserId,
        sourceCols,
        (cardId) => {
          countedEarlyIdsRef.current.add(cardId)
        },
      )
      setLocalDueTimes(drained.localDueTimes)
      localDueTimesRef.current = drained.localDueTimes
      setLocalTaskOverrides(drained.overrides)

      if (drained.hadMutations) {
        const outbox = await loadOutbox(activeUserId)
        setPendingSyncCount(outbox.length)
        const replayed = applyOutboxToColumns(sourceCols, outbox)
        commitColumns(replayed, activeUserId, boardIdRef.current)
      }
      return drained
    },
    [commitColumns],
  )

  const refetchBoardFromServer = useCallback(
    async (activeUserId: string, activeBoardId: string): Promise<boolean> => {
      const [colRes, cardRes, statsRes] = await Promise.all([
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

      if (colRes.error || cardRes.error || !colRes.data || !cardRes.data) {
        return false
      }

      if (prevUserIdRef.current !== activeUserId || boardIdRef.current !== activeBoardId) {
        return false
      }

      const filteredCols = (colRes.data as ColumnRow[]).filter(
        (row) => !pendingColumnDeletesRef.current.has(row.id),
      )
      const filteredCards = (cardRes.data as CardRow[]).filter(
        (row) =>
          !pendingDeletesRef.current.has(row.id) &&
          !pendingColumnDeletesRef.current.has(row.column_id),
      )
      const serverColumns = mapBoardRowsToColumns(filteredCols, filteredCards)

      // Replay any still-pending offline edits on top so local work is never clobbered.
      const remainingOutbox = await loadOutbox(activeUserId)
      if (prevUserIdRef.current !== activeUserId || boardIdRef.current !== activeBoardId) {
        return false
      }
      setPendingSyncCount(remainingOutbox.length)
      const mergedColumns = applyOutboxToColumns(serverColumns, remainingOutbox)

      if (!statsRes.error && typeof statsRes.data?.early_completions_count === 'number') {
        earlyCountRef.current = statsRes.data.early_completions_count
        setEarlyCompletionsCount(statsRes.data.early_completions_count)
      }

      commitColumns(mergedColumns, activeUserId, activeBoardId)
      const validCardIds = mergedColumns.flatMap((col) => col.cards.map((c) => c.id))
      const prunedDueTimes = await pruneLocalDueTimes(activeUserId, validCardIds)
      if (prevUserIdRef.current === activeUserId) {
        setLocalDueTimes(prunedDueTimes)
        localDueTimesRef.current = prunedDueTimes
      }
      return true
    },
    [commitColumns],
  )

  const syncNow = useCallback(
    async (activeUserId?: string, opts: { silent?: boolean } = {}): Promise<boolean> => {
      const uid = activeUserId ?? user?.id
      if (!uid || !isSupabaseConfigured) return false

      let didRefetch = false
      setIsSyncing(true)
      try {
        // Drain native Focus Guard notification actions into outbox BEFORE flushing
        await drainAndApplyNativeActions(uid)
        const result = await flushOutbox(uid)
        if (prevUserIdRef.current !== uid) return false
        setPendingSyncCount(result.remainingCount)

        if (Object.keys(result.idMap).length > 0) {
          const rewritten = applyTempIdMapToColumns(columnsRef.current, result.idMap)
          commitColumns(rewritten, uid, boardIdRef.current)

          // Migrate local dueTimes AND overrides attached to temp card IDs to real server UUIDs
          const migrated = await migrateLocalFocusIds(uid, result.idMap)
          if (prevUserIdRef.current === uid) {
            setLocalDueTimes(migrated.localDueTimes)
            localDueTimesRef.current = migrated.localDueTimes
            setLocalTaskOverrides(migrated.overrides)
          }

          // Migrate pending deferred delete maps so Undo / timeout hit real UUIDs
          for (const [tempId, realId] of Object.entries(result.idMap)) {
            const pendingCard = pendingDeletesRef.current.get(tempId)
            if (pendingCard) {
              pendingDeletesRef.current.delete(tempId)
              pendingDeletesRef.current.set(realId, {
                ...pendingCard,
                card: { ...pendingCard.card, id: realId },
                columnId: result.idMap[pendingCard.columnId] ?? pendingCard.columnId,
              })
            }
            const pendingCol = pendingColumnDeletesRef.current.get(tempId)
            if (pendingCol) {
              pendingColumnDeletesRef.current.delete(tempId)
              pendingColumnDeletesRef.current.set(realId, {
                ...pendingCol,
                column: { ...pendingCol.column, id: realId },
              })
            }
          }

          // Keep open modal targets pointing at the newly assigned real UUIDs
          setDuePickerTarget((curr) =>
            curr
              ? {
                  columnId: result.idMap[curr.columnId] ?? curr.columnId,
                  card: { ...curr.card, id: result.idMap[curr.card.id] ?? curr.card.id },
                }
              : null,
          )
          setProgressPickerTarget((curr) =>
            curr
              ? {
                  columnId: result.idMap[curr.columnId] ?? curr.columnId,
                  card: { ...curr.card, id: result.idMap[curr.card.id] ?? curr.card.id },
                }
              : null,
          )
          setMoveSheetTarget((curr) =>
            curr
              ? {
                  columnId: result.idMap[curr.columnId] ?? curr.columnId,
                  card: { ...curr.card, id: result.idMap[curr.card.id] ?? curr.card.id },
                }
              : null,
          )
          // Rewrite temp IDs inside any open Undo toast so Undo hits the real row
          setToast((curr) => {
            if (!curr) return curr
            if (curr.actionType === 'add_column') {
              const mappedId = result.idMap[curr.data.columnId]
              return mappedId ? { ...curr, data: { columnId: mappedId } } : curr
            }
            if (curr.actionType === 'rename_column') {
              const mappedId = result.idMap[curr.data.columnId]
              return mappedId ? { ...curr, data: { ...curr.data, columnId: mappedId } } : curr
            }
            if (curr.actionType === 'update_wip') {
              const mappedId = result.idMap[curr.data.columnId]
              return mappedId ? { ...curr, data: { ...curr.data, columnId: mappedId } } : curr
            }
            if (curr.actionType === 'delete_column') {
              const mappedColId = result.idMap[curr.data.column.id]
              if (mappedColId) {
                return {
                  ...curr,
                  data: {
                    ...curr.data,
                    column: { ...curr.data.column, id: mappedColId },
                  },
                }
              }
            }
            if (curr.actionType === 'delete') {
              const mappedCardId = result.idMap[curr.data.card.id]
              const mappedColId = result.idMap[curr.data.columnId]
              if (mappedCardId || mappedColId) {
                return {
                  ...curr,
                  data: {
                    ...curr.data,
                    card: mappedCardId ? { ...curr.data.card, id: mappedCardId } : curr.data.card,
                    columnId: mappedColId ?? curr.data.columnId,
                  },
                }
              }
            }
            if (curr.actionType === 'move') {
              const mappedCardId = result.idMap[curr.data.cardId]
              const mappedFromId = result.idMap[curr.data.fromColumnId]
              const mappedToId = result.idMap[curr.data.toColumnId]
              if (mappedCardId || mappedFromId || mappedToId) {
                return {
                  ...curr,
                  data: {
                    ...curr.data,
                    cardId: mappedCardId ?? curr.data.cardId,
                    fromColumnId: mappedFromId ?? curr.data.fromColumnId,
                    toColumnId: mappedToId ?? curr.data.toColumnId,
                  },
                }
              }
            }
            return curr
          })
        }

        if (typeof result.latestEarlyCount === 'number') {
          earlyCountRef.current = result.latestEarlyCount
          setEarlyCompletionsCount(result.latestEarlyCount)
        }

        if (result.syncedCount > 0) {
          if (boardIdRef.current) {
            didRefetch = await refetchBoardFromServer(uid, boardIdRef.current)
          }
          if (!opts.silent) {
            showToastWithTimeout(
              {
                visible: true,
                message: `Synced ${result.syncedCount} offline ${result.syncedCount === 1 ? 'change' : 'changes'}!`,
                actionType: 'info',
              },
              3500,
            )
          }
        }

        if (result.droppedCount > 0) {
          setBoardError(
            `${result.droppedCount} offline ${result.droppedCount === 1 ? 'change' : 'changes'} couldn't be saved automatically.`,
          )
        } else if (!opts.silent && result.remainingCount > 0 && result.skippedOffline) {
          showToastWithTimeout(
            {
              visible: true,
              message: `Still offline. ${result.remainingCount} queued to upload automatically.`,
              actionType: 'info',
            },
            3500,
          )
        }
      } finally {
        setIsSyncing(false)
      }
      return didRefetch
    },
    [user?.id, commitColumns, drainAndApplyNativeActions, refetchBoardFromServer, showToastWithTimeout],
  )

  // Load saved dark-mode, notification, and device-local Focus Guard preferences
  useEffect(() => {
    let mounted = true
    Promise.all([
      AsyncStorage.getItem(DARK_MODE_STORAGE_KEY),
      AsyncStorage.getItem(NOTIFICATIONS_STORAGE_KEY),
      loadFocusGuardConfig(),
    ])
      .then(([savedDark, savedNotif, savedFocusConfig]) => {
        if (!mounted) return
        if (savedDark === 'true' || savedDark === 'false') {
          setIsDarkMode(savedDark === 'true')
        }
        if (savedNotif === 'true') {
          setIsPushEnabled(true)
        }
        setFocusConfig(savedFocusConfig)
        setIsFocusConfigLoaded(true)
        setIsThemeLoaded(true)
      })
      .catch(() => {
        if (mounted) {
          setIsFocusConfigLoaded(true)
          setIsThemeLoaded(true)
        }
      })
    return () => {
      mounted = false
    }
  }, [])

  const handleToggleTheme = useCallback(() => {
    setIsDarkMode((prev) => {
      const next = !prev
      AsyncStorage.setItem(DARK_MODE_STORAGE_KEY, String(next)).catch(() => {})
      return next
    })
  }, [])

  // Subscribe to live connectivity changes & auto-flush queued edits on reconnect
  useEffect(() => {
    const unsubscribe = NetInfo.addEventListener((state) => {
      const online = state.isConnected !== false && state.isInternetReachable !== false
      const wasOffline = isOfflineRef.current
      isOfflineRef.current = !online
      setIsOffline(!online)

      if (online && prevUserIdRef.current && wasOffline) {
        void syncNow(prevUserIdRef.current)
      }
    })
    return () => unsubscribe()
  }, [syncNow])

  // Auth session bootstrap + listener
  useEffect(() => {
    if (!isSupabaseConfigured) return
    let isMounted = true

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!isMounted) return
        const nextUser = data.session?.user ?? null
        prevUserIdRef.current = nextUser?.id ?? null
        setUser(nextUser)
        setIsAuthLoading(false)
      })
      .catch(() => {
        if (!isMounted) return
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
        void clearNativeFocusGuardOnSignOut()
        resetUserScopedState(!nextId)
      }

      setUser((prevUser) => (prevUser?.id === nextId ? prevUser : nextUser))
      setIsAuthLoading(false)
    })

    const pendingDeletes = pendingDeletesRef.current
    const pendingColDeletes = pendingColumnDeletesRef.current
    return () => {
      isMounted = false
      listener.subscription.unsubscribe()
      clearToastTimer()
      pendingDeletes.forEach((entry) => clearTimeout(entry.timerId))
      pendingColDeletes.forEach((entry) => clearTimeout(entry.timerId))
    }
  }, [clearToastTimer, flushPendingDeletes, resetUserScopedState])

  // Deep-link handler for `northstar://` password recovery and magic-link callbacks
  useEffect(() => {
    if (!isSupabaseConfigured || Platform.OS === 'web') return
    let active = true

    const handleAuthUrl = async (url: string | null | undefined) => {
      if (!active || !url || !url.startsWith('northstar://')) return
      try {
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
            const key = decodeURIComponent(pair.slice(0, eqIdx).replace(/\+/g, ' '))
            const val = decodeURIComponent(pair.slice(eqIdx + 1).replace(/\+/g, ' '))
            parsed.set(key, val)
          }
        }
        const code = parsed.get('code') ?? null
        const accessToken = parsed.get('access_token') ?? null
        const refreshToken = parsed.get('refresh_token') ?? null
        const linkType = parsed.get('type') ?? null

        if (code) {
          const { error } = await supabase.auth.exchangeCodeForSession(code)
          if (!error && active && linkType === 'recovery') {
            setIsPasswordRecovery(true)
          }
        } else if (accessToken && refreshToken) {
          const { error } = await supabase.auth.setSession({
            access_token: accessToken,
            refresh_token: refreshToken,
          })
          if (!error && active && linkType === 'recovery') {
            setIsPasswordRecovery(true)
          }
        }
      } catch {
        // Ignore malformed or expired deep links silently
      }
    }

    void Linking.getInitialURL().then(handleAuthUrl).catch(() => {})
    const sub = Linking.addEventListener('url', (event) => {
      void handleAuthUrl(event.url)
    })

    return () => {
      active = false
      sub.remove()
    }
  }, [])

  // Load board data (supports cold-start offline via local cache + outbox replay)
  useEffect(() => {
    if (!user || !isSupabaseConfigured) return
    let isMounted = true

    // Arm closed-app background sync task while signed in
    void registerBackgroundSync()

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
      setBoardError('')

      // Hydrate from local cache immediately so offline cold-starts feel instant
      const [cached, outbox, savedDueTimes, savedOverrides] = await Promise.all([
        loadCachedBoard(currentUser.id),
        loadOutbox(currentUser.id),
        loadLocalDueTimes(currentUser.id),
        loadLocalTaskOverrides(currentUser.id),
      ])

      if (!isMounted) return
      setPendingSyncCount(outbox.length)
      setLocalDueTimes(savedDueTimes)
      localDueTimesRef.current = savedDueTimes
      setLocalTaskOverrides(savedOverrides)

      let hydratedColumns: Column[] = []
      if (cached) {
        boardIdRef.current = cached.boardId
        setBoardId(cached.boardId)
        earlyCountRef.current = cached.earlyCompletionsCount
        setEarlyCompletionsCount(cached.earlyCompletionsCount)
        hydratedColumns = applyOutboxToColumns(cached.columns, outbox)
        columnsRef.current = hydratedColumns
        setColumns(hydratedColumns)
        setIsBoardLoading(false)
      } else {
        setIsBoardLoading(true)
      }

      // Drain native notification actions before checking network/flushing outbox
      await drainAndApplyNativeActions(currentUser.id, hydratedColumns)
      if (!isMounted) return

      const online = await isDeviceOnline()
      if (!online) {
        if (!isMounted) return
        setIsOffline(true)
        isOfflineRef.current = true
        if (!cached) {
          setBoardError('You are offline and no cached board is saved on this device yet.')
        }
        setIsBoardLoading(false)
        return
      }

      try {
        const latestOutbox = await loadOutbox(currentUser.id)
        if (latestOutbox.length > 0) {
          const flushResult = await flushOutbox(currentUser.id)
          if (!isMounted) return
          if (Object.keys(flushResult.idMap).length > 0) {
            const rewritten = applyTempIdMapToColumns(columnsRef.current, flushResult.idMap)
            commitColumns(rewritten, currentUser.id, boardIdRef.current)
            const migrated = await migrateLocalFocusIds(currentUser.id, flushResult.idMap)
            if (isMounted) {
              setLocalDueTimes(migrated.localDueTimes)
              localDueTimesRef.current = migrated.localDueTimes
              setLocalTaskOverrides(migrated.overrides)
            }
          }
        }

        const activeBoard = await ensureBoard(currentUser)
        if (!isMounted) return

        boardIdRef.current = activeBoard.id
        setBoardId(activeBoard.id)
        await refetchBoardFromServer(currentUser.id, activeBoard.id)
        if (isMounted) {
          setIsBoardLoading(false)
        }
      } catch (err) {
        if (!isMounted) return
        if (isNetworkLikeError(err) && cached) {
          setIsOffline(true)
          isOfflineRef.current = true
        } else {
          setBoardError(getFriendlyAppError(err, 'load_board'))
        }
        setIsBoardLoading(false)
      }
    }

    void loadBoardData(user)

    return () => {
      isMounted = false
    }
  }, [user, commitColumns, drainAndApplyNativeActions, refetchBoardFromServer])

  // Flush outbox + drain native notification actions on foreground resume
  useEffect(() => {
    if (!user || !boardId || !isSupabaseConfigured) return

    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') return
      void (async () => {
        const online = await isDeviceOnline()
        setIsOffline(!online)
        isOfflineRef.current = !online
        if (!online) {
          // Always drain native notification actions on resume, even while offline
          await drainAndApplyNativeActions(user.id)
          return
        }
        const didRefetch = await syncNow(user.id, { silent: true })
        if (!didRefetch && prevUserIdRef.current === user.id && boardIdRef.current === boardId) {
          await refetchBoardFromServer(user.id, boardId)
        }
      })()
    })

    return () => {
      subscription.remove()
    }
  }, [user, boardId, drainAndApplyNativeActions, syncNow, refetchBoardFromServer])

  // Sync device-local Focus Guard snapshot whenever tasks, config, or due times change
  useEffect(() => {
    if (!user || !isFocusConfigLoaded || isBoardLoading) return
    const timer = setTimeout(() => {
      void syncFocusGuardSnapshot({
        userId: user.id,
        config: focusConfig,
        columns,
        localDueTimes,
        overrides: localTaskOverrides,
      })
    }, 350)
    return () => clearTimeout(timer)
  }, [
    user,
    isFocusConfigLoaded,
    isBoardLoading,
    focusConfig,
    columns,
    localDueTimes,
    localTaskOverrides,
  ])

  // Supabase Realtime sync
  useEffect(() => {
    if (!user || !boardId || !isSupabaseConfigured) return

    const channel = supabase
      .channel(`kanban-realtime-${boardId}`)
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
        },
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
              const next = [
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
              columnsRef.current = next
              return next
            })
          } else if (eventType === 'UPDATE') {
            const col = newRow as ColumnRow
            if (pendingColumnDeletesRef.current.has(col.id)) return
            setColumns((prev) => {
              const next = prev
                .map((c) =>
                  c.id === col.id
                    ? {
                        ...c,
                        title: col.title,
                        accent: col.accent,
                        position: col.position,
                        wipLimit:
                          col.wip_limit !== undefined
                            ? (col.wip_limit ?? undefined)
                            : c.wipLimit,
                      }
                    : c,
                )
                .sort((a, b) => a.position - b.position)
              columnsRef.current = next
              return next
            })
          } else if (eventType === 'DELETE') {
            const col = oldRow as { id: string }
            setColumns((prev) => {
              const next = prev.filter((c) => c.id !== col.id)
              columnsRef.current = next
              return next
            })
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
            setColumns((prev) => {
              const next = prev.map((col) => {
                if (col.id !== card.column_id) return col
                if (col.cards.some((c) => c.id === card.id)) return col
                return {
                  ...col,
                  cards: [...col.cards, parseCardMetadata(card)].sort(
                    (a, b) => a.position - b.position,
                  ),
                }
              })
              columnsRef.current = next
              return next
            })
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
                if (col.id !== card.column_id && col.cards.some((c) => c.id === card.id)) {
                  return {
                    ...col,
                    cards: col.cards.filter((c) => c.id !== card.id),
                  }
                }
                return col
              })

              const next = cleaned.map((col) => {
                if (col.id !== card.column_id) return col
                const updatedCard = parseCardMetadata(card)
                const exists = col.cards.some((c) => c.id === card.id)
                const nextCards = exists
                  ? col.cards.map((c) => (c.id === card.id ? updatedCard : c))
                  : [...col.cards, updatedCard]
                return {
                  ...col,
                  cards: nextCards.sort((a, b) => a.position - b.position),
                }
              })
              columnsRef.current = next
              return next
            })
          } else if (eventType === 'DELETE') {
            const card = oldRow as { id: string }
            setColumns((prev) => {
              const next = prev.map((col) => ({
                ...col,
                cards: col.cards.filter((c) => c.id !== card.id),
              }))
              columnsRef.current = next
              return next
            })
          }
        },
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [user, boardId])

  // Activity History loader (merges unsynced offline outbox items with zero extra storage)
  const fetchActivityLogs = useCallback(async () => {
    if (!boardId || !user) return
    const activeBoardId = boardId

    const outbox = await loadOutbox(user.id)
    setPendingActivityLogs(
      mapOutboxToPendingLogs(outbox, activeBoardId, user.id, columnsRef.current),
    )

    if (isOfflineRef.current) {
      return
    }
    setIsHistoryLoading(true)
    const { data, error } = await supabase
      .from('activity_logs')
      .select('*')
      .eq('board_id', activeBoardId)
      .order('created_at', { ascending: false })
      .limit(30)

    setIsHistoryLoading(false)
    if (error) {
      setBoardError(getFriendlyAppError(error, 'history'))
    } else if (data) {
      setActivityLogs(data as ActivityLog[])
    }
  }, [boardId, user])

  // Derived stats
  const totalCards = useMemo(
    () => columns.reduce((sum, column) => sum + column.cards.length, 0),
    [columns],
  )
  const doneCards = useMemo(
    () => columns.reduce((sum, column) => sum + column.cards.filter(isCardDone).length, 0),
    [columns],
  )
  const overdueCards = useMemo(
    () => columns.reduce((sum, column) => sum + column.cards.filter(isCardOverdue).length, 0),
    [columns],
  )
  const dueTodayOrOverdueCount = useMemo(
    () =>
      columns.reduce(
        (sum, column) => sum + column.cards.filter(isCardDueTodayOrOverdue).length,
        0,
      ),
    [columns],
  )

  // Keep scheduled native notification text synced WITHOUT prompting on launch
  useEffect(() => {
    if (!isPushEnabled || !user || !boardId || isBoardLoading || Platform.OS === 'web') return
    let active = true
    scheduleDailyReminders(dueTodayOrOverdueCount, undefined, { promptIfMissing: false })
      .then((ok) => {
        if (!active) return
        if (!ok) {
          setIsPushEnabled(false)
          AsyncStorage.setItem(NOTIFICATIONS_STORAGE_KEY, 'false').catch(() => {})
        }
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [dueTodayOrOverdueCount, isPushEnabled, user, boardId, isBoardLoading])

  // Filtered and sorted columns
  const visibleColumns = useMemo(() => {
    let filtered = columns
    const query = searchQuery.trim().toLowerCase()

    if (query) {
      filtered = columns
        .map((column) => {
          const laneMatches =
            (searchFilter === 'all' || searchFilter === 'lane') &&
            column.title.toLowerCase().includes(query)

          if (searchFilter === 'lane') {
            return laneMatches ? column : null
          }

          const filteredCards = column.cards.filter((card) => {
            if (searchFilter === 'all') {
              return (
                card.title.toLowerCase().includes(query) ||
                (card.description ?? '').toLowerCase().includes(query) ||
                (card.due ?? '').toLowerCase().includes(query) ||
                card.classification.toLowerCase().startsWith(query)
              )
            }
            if (searchFilter === 'title') {
              return card.title.toLowerCase().includes(query)
            }
            if (searchFilter === 'classification') {
              return card.classification.toLowerCase().startsWith(query)
            }
            return false
          })

          if (laneMatches) return column
          if (filteredCards.length === 0) return null
          return { ...column, cards: filteredCards }
        })
        .filter((column): column is Column => column !== null)
    }

    if (sortByDueDate) {
      filtered = filtered.map((column) => {
        const sortedCards = [...column.cards].sort((a, b) => {
          const dateA = parseLocalDate(a.due)
          const dateB = parseLocalDate(b.due)
          if (!dateA && !dateB) return 0
          if (!dateA) return 1
          if (!dateB) return -1
          const dayDiff = dateA.getTime() - dateB.getTime()
          if (dayDiff !== 0) return dayDiff
          const timeA = localDueTimes[a.id] ?? ''
          const timeB = localDueTimes[b.id] ?? ''
          if (!timeA && !timeB) return 0
          if (!timeA) return 1
          if (!timeB) return -1
          return timeA.localeCompare(timeB)
        })
        return { ...column, cards: sortedCards }
      })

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
  }, [columns, searchQuery, searchFilter, sortByDueDate, localDueTimes])

  // Native notification handlers
  const handleSendTestReminder = useCallback(async () => {
    const ok = await sendTestNotification(dueTodayOrOverdueCount)
    if (!ok) {
      setBoardError('Please allow notifications in your phone settings to send a reminder.')
      return
    }
    showToastWithTimeout(
      { visible: true, message: 'Test reminder scheduled (2s)!', actionType: 'info' },
      3500,
    )
  }, [dueTodayOrOverdueCount, showToastWithTimeout])

  const handleNotificationBell = useCallback(async () => {
    if (Platform.OS === 'web') {
      setBoardError('Native Android reminders work in Expo Go / Android APK, not in the web preview.')
      return
    }

    if (isPushEnabled) {
      Alert.alert(
        'Daily Reminders Active',
        'Scheduled at 9:00 AM, 1:00 PM, 6:00 PM, and 12:00 AM in your phone timezone.',
        [
          {
            text: 'Send test (2s)',
            onPress: () => {
              void handleSendTestReminder()
            },
          },
          {
            text: 'Turn off',
            style: 'destructive',
            onPress: async () => {
              await cancelAllReminders()
              setIsPushEnabled(false)
              await AsyncStorage.setItem(NOTIFICATIONS_STORAGE_KEY, 'false')
              showToastWithTimeout(
                { visible: true, message: 'Reminders turned off.', actionType: 'info' },
                3500,
              )
            },
          },
          { text: 'OK', style: 'cancel' },
        ],
      )
      return
    }

    setIsSubscribing(true)
    try {
      const ok = await scheduleDailyReminders(dueTodayOrOverdueCount, undefined, {
        promptIfMissing: true,
      })
      if (!ok) {
        setBoardError('Permission denied. Allow notifications in Android settings to enable reminders.')
        return
      }
      setIsPushEnabled(true)
      await AsyncStorage.setItem(NOTIFICATIONS_STORAGE_KEY, 'true')
      void triggerHaptic('success')
      showToastWithTimeout(
        {
          visible: true,
          message: 'Daily reminders enabled (9am, 1pm, 6pm, 12am)!',
          actionType: 'info',
        },
        4500,
      )
    } catch (err) {
      setBoardError(getFriendlyAppError(err, 'notifications'))
    } finally {
      setIsSubscribing(false)
    }
  }, [isPushEnabled, dueTodayOrOverdueCount, handleSendTestReminder, showToastWithTimeout])

  // Offline-first CRUD handlers
  const addCard = useCallback(
    async (columnId: string): Promise<boolean> => {
      if (!user) return false

      const cardTitle = (newCardTitlesRef.current[columnId] ?? '').trim()
      if (!cardTitle) return false

      const classification =
        (newCardClassificationsRef.current[columnId] ?? 'Planning').trim() || 'Planning'
      const targetColumn = columnsRef.current.find((column) => column.id === columnId)
      const position = targetColumn?.cards.length ?? 0

      const saveOffline = async () => {
        const tempId = makeTempCardId()
        const localCard: Card = {
          id: tempId,
          title: cardTitle,
          classification,
          position,
          progress: 'Yet to be started',
        }
        const next = columnsRef.current.map((column) =>
          column.id === columnId
            ? { ...column, cards: [...column.cards, localCard] }
            : column,
        )
        commitColumns(next, user.id, boardIdRef.current)
        await queueMutation(user.id, {
          type: 'add_card',
          tempId,
          columnId,
          title: cardTitle,
          classification,
          position,
        })
        setNewCardTitles((prev) => ({ ...prev, [columnId]: '' }))
        void triggerHaptic('light')
      }

      if (isOfflineRef.current || isTempId(columnId)) {
        await saveOffline()
        return true
      }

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
        if (isNetworkLikeError(error)) {
          setIsOffline(true)
          isOfflineRef.current = true
          await saveOffline()
          return true
        }
        setBoardError(getFriendlyAppError(error, 'add_card'))
        return false
      }

      void triggerHaptic('light')
      const next = columnsRef.current.map((column) =>
        column.id === columnId
          ? column.cards.some((c) => c.id === createdCard.id)
            ? column
            : { ...column, cards: [...column.cards, parseCardMetadata(createdCard)] }
          : column,
      )
      commitColumns(next, user.id, boardIdRef.current)

      setNewCardTitles((prev) => ({ ...prev, [columnId]: '' }))
      return true
    },
    [user, commitColumns, queueMutation],
  )

  const deleteCard = useCallback(
    (columnId: string, cardId: string) => {
      if (!user) return
      if (pendingDeletesRef.current.has(cardId)) return

      const ownerId = user.id
      const targetColumn = columnsRef.current.find((col) => col.id === columnId)
      const cardIndex = targetColumn?.cards.findIndex((c) => c.id === cardId) ?? -1
      const card = targetColumn?.cards[cardIndex]
      if (!card) return

      void triggerHaptic('light')

      const next = columnsRef.current.map((column) =>
        column.id === columnId
          ? { ...column, cards: column.cards.filter((c) => c.id !== cardId) }
          : column,
      )
      commitColumns(next, ownerId, boardIdRef.current)

      const timerId = setTimeout(async () => {
        pendingDeletesRef.current.delete(cardId)

        if (isOfflineRef.current || isTempId(cardId)) {
          await queueMutation(ownerId, { type: 'delete_card', cardId })
          return
        }

        const { error } = await supabase
          .from('cards')
          .delete()
          .eq('id', cardId)
          .eq('owner_id', ownerId)

        if (error) {
          if (isNetworkLikeError(error)) {
            setIsOffline(true)
            isOfflineRef.current = true
            await queueMutation(ownerId, { type: 'delete_card', cardId })
            return
          }
          setBoardError(getFriendlyAppError(error, 'delete_card'))
          const restored = columnsRef.current.map((col) => {
            if (col.id !== columnId || col.cards.some((c) => c.id === card.id)) return col
            const nextCards = [...col.cards]
            nextCards.splice(Math.min(cardIndex, nextCards.length), 0, card)
            return { ...col, cards: nextCards }
          })
          commitColumns(restored, ownerId, boardIdRef.current)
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
    },
    [user, commitColumns, queueMutation, showToastWithTimeout],
  )

  const updateCard = useCallback(
    (columnId: string, cardId: string, updates: CardUpdateInput): Promise<void> => {
      if (!user) return Promise.resolve()
      const ownerId = user.id

      const runUpdate = async () => {
        if (prevUserIdRef.current !== ownerId) return

        // Always read the latest card state from columnsRef (falling back across lanes if moved)
        let activeColumnId = columnId
        let currentCard = columnsRef.current
          .find((col) => col.id === columnId)
          ?.cards.find((c) => c.id === cardId)
        if (!currentCard) {
          for (const col of columnsRef.current) {
            const found = col.cards.find((c) => c.id === cardId)
            if (found) {
              activeColumnId = col.id
              currentCard = found
              break
            }
          }
        }
        if (!currentCard) return

        const prevCard = { ...currentCard }
        const newTitle = updates.title !== undefined ? updates.title : currentCard.title
        const newClassification =
          updates.classification !== undefined
            ? updates.classification
            : currentCard.classification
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

        const updatedCard: Card = {
          ...currentCard,
          title: newTitle,
          classification: newClassification,
          description: newDescription,
          due: newDue,
          progress: newProgress,
        }

        // Apply optimistic update synchronously & persist to local cache immediately
        const next = columnsRef.current.map((col) =>
          col.id === activeColumnId
            ? { ...col, cards: col.cards.map((c) => (c.id === cardId ? updatedCard : c)) }
            : col,
        )
        commitColumns(next, ownerId, boardIdRef.current)

        const wasDone = isCardDone(prevCard)
        const isNowDone = newProgress === 'Done' || newClassification === 'Done'
        const localDueTime = newDue === undefined ? undefined : localDueTimesRef.current[cardId]
        const shouldRecordEarly =
          !wasDone &&
          isNowDone &&
          Boolean(newDue) &&
          !countedEarlyIdsRef.current.has(cardId) &&
          isTaskCompletedBeforeTarget(newDue, localDueTime)

        if (!wasDone && isNowDone) {
          void triggerHaptic('success')
        }

        if (isOfflineRef.current || isTempId(cardId)) {
          await queueMutation(ownerId, { type: 'update_card', cardId, updates })
          if (shouldRecordEarly) {
            countedEarlyIdsRef.current.add(cardId)
            await queueMutation(ownerId, { type: 'record_early_completion', cardId })
          }
          return
        }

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
          if (isNetworkLikeError(error)) {
            setIsOffline(true)
            isOfflineRef.current = true
            await queueMutation(ownerId, { type: 'update_card', cardId, updates })
            if (shouldRecordEarly) {
              countedEarlyIdsRef.current.add(cardId)
              await queueMutation(ownerId, { type: 'record_early_completion', cardId })
            }
            return
          }

          // Non-network error: revert only the failed fields
          const reverted = columnsRef.current.map((col) => ({
            ...col,
            cards: col.cards.map((c) =>
              c.id === cardId
                ? {
                    ...c,
                    title: updates.title !== undefined ? prevCard.title : c.title,
                    classification:
                      updates.classification !== undefined
                        ? prevCard.classification
                        : c.classification,
                    description:
                      updates.description !== undefined
                        ? prevCard.description
                        : c.description,
                    due: updates.due !== undefined ? prevCard.due : c.due,
                    progress:
                      updates.progress !== undefined ? prevCard.progress : c.progress,
                  }
                : c,
            ),
          }))
          commitColumns(reverted, ownerId, boardIdRef.current)
          setBoardError(getFriendlyAppError(error, 'update_card'))
          return
        }

        if (shouldRecordEarly) {
          countedEarlyIdsRef.current.add(cardId)
          const { data: nextCount, error: rpcError } = await supabase.rpc(
            'record_early_completion',
            { p_card_id: cardId },
          )
          if (prevUserIdRef.current !== ownerId) return
          if (rpcError) {
            if (isNetworkLikeError(rpcError)) {
              await queueMutation(ownerId, { type: 'record_early_completion', cardId })
            } else {
              countedEarlyIdsRef.current.delete(cardId)
              setBoardError('Could not update early completion counter right now.')
            }
          } else if (typeof nextCount === 'number') {
            earlyCountRef.current = nextCount
            setEarlyCompletionsCount(nextCount)
            if (boardIdRef.current) {
              void saveCachedBoard(ownerId, {
                boardId: boardIdRef.current,
                columns: columnsRef.current,
                earlyCompletionsCount: nextCount,
              })
            }
          }
        }
      }

      // Serialize rapid edits per cardId so concurrent updates never clobber each other
      const prevTask = cardUpdateQueuesRef.current.get(cardId) ?? Promise.resolve()
      const chained = prevTask.then(runUpdate, runUpdate)
      cardUpdateQueuesRef.current.set(cardId, chained)
      void chained.finally(() => {
        if (cardUpdateQueuesRef.current.get(cardId) === chained) {
          cardUpdateQueuesRef.current.delete(cardId)
        }
      })
      return chained
    },
    [user, commitColumns, queueMutation],
  )

  const updateWipLimit = useCallback(
    async (
      columnId: string,
      wipLimit: number | undefined,
      opts: { silentToast?: boolean } = {},
    ) => {
      if (!user) return
      const targetCol = columnsRef.current.find((c) => c.id === columnId)
      if (!targetCol) return
      const prevLimit = targetCol.wipLimit
      if (prevLimit === wipLimit) return

      const next = columnsRef.current.map((column) =>
        column.id === columnId ? { ...column, wipLimit } : column,
      )
      commitColumns(next, user.id, boardIdRef.current)

      const showWipUndo = () => {
        if (opts.silentToast) return
        const nextLabel = wipLimit !== undefined && wipLimit > 0 ? String(wipLimit) : 'None'
        showToastWithTimeout({
          visible: true,
          message: `WIP limit set to ${nextLabel}`,
          actionType: 'update_wip',
          data: { columnId, prevWipLimit: prevLimit },
        })
      }

      const normalizedWip = wipLimit !== undefined ? wipLimit : null
      if (isOfflineRef.current || isTempId(columnId)) {
        await queueMutation(user.id, { type: 'update_wip', columnId, wipLimit: normalizedWip })
        showWipUndo()
        return
      }

      const { error } = await supabase
        .from('columns')
        .update({ wip_limit: normalizedWip })
        .eq('id', columnId)
        .eq('owner_id', user.id)

      if (error) {
        if (isNetworkLikeError(error)) {
          setIsOffline(true)
          isOfflineRef.current = true
          await queueMutation(user.id, { type: 'update_wip', columnId, wipLimit: normalizedWip })
          showWipUndo()
          return
        }
        const reverted = columnsRef.current.map((column) =>
          column.id === columnId ? { ...column, wipLimit: prevLimit } : column,
        )
        commitColumns(reverted, user.id, boardIdRef.current)
        setBoardError(getFriendlyAppError(error, 'update_wip'))
        return
      }

      showWipUndo()
    },
    [user, commitColumns, queueMutation, showToastWithTimeout],
  )

  const addColumn = useCallback(
    async (titleInput?: string) => {
      if (!user) {
        setBoardError('Please sign in to create a lane.')
        return
      }
      if (!boardIdRef.current) {
        setBoardError('Your board is still loading. Please try again in a moment.')
        return
      }
      if (isAddingColumnRef.current) return
      isAddingColumnRef.current = true

      try {
        const activeBoardId = boardIdRef.current
        const title = titleInput?.trim() || newColumnTitleRef.current.trim()
        const position = columnsRef.current.length
        const nextTitle = title || `Untitled lane ${position + 1}`
        const accent = COLUMN_ACCENTS[position % COLUMN_ACCENTS.length]

        const saveOffline = async () => {
          const tempId = makeTempColumnId()
          const next: Column[] = [
            ...columnsRef.current,
            { id: tempId, title: nextTitle, accent, position, cards: [] },
          ]
          commitColumns(next, user.id, activeBoardId)
          await queueMutation(user.id, {
            type: 'add_column',
            tempId,
            boardId: activeBoardId,
            title: nextTitle,
            accent,
            position,
          })
          setNewColumnTitle('')
          void triggerHaptic('light')
          showToastWithTimeout({
            visible: true,
            message: `Created lane "${nextTitle}"`,
            actionType: 'add_column',
            data: { columnId: tempId },
          })
          setTimeout(() => {
            boardScrollRef.current?.scrollToEnd({ animated: true })
          }, 120)
        }

        if (isOfflineRef.current) {
          await saveOffline()
          return
        }

        const { data: createdColumn, error } = await supabase
          .from('columns')
          .insert({
            board_id: activeBoardId,
            owner_id: user.id,
            title: nextTitle,
            accent,
            position,
          })
          .select('id, title, accent, position, wip_limit')
          .single<ColumnRow>()

        if (error) {
          if (isNetworkLikeError(error)) {
            setIsOffline(true)
            isOfflineRef.current = true
            await saveOffline()
            return
          }
          setBoardError(getFriendlyAppError(error, 'add_column'))
          return
        }

        void triggerHaptic('light')
        if (!columnsRef.current.some((c) => c.id === createdColumn.id)) {
          const next = [
            ...columnsRef.current,
            {
              id: createdColumn.id,
              title: createdColumn.title,
              accent: createdColumn.accent,
              position: createdColumn.position,
              wipLimit: createdColumn.wip_limit ?? undefined,
              cards: [],
            },
          ]
          commitColumns(next, user.id, activeBoardId)
        }

        setNewColumnTitle('')
        showToastWithTimeout({
          visible: true,
          message: `Created lane "${createdColumn.title}"`,
          actionType: 'add_column',
          data: { columnId: createdColumn.id },
        })
        setTimeout(() => {
          boardScrollRef.current?.scrollToEnd({ animated: true })
        }, 120)
      } finally {
        isAddingColumnRef.current = false
      }
    },
    [user, commitColumns, queueMutation, showToastWithTimeout],
  )

  const renameColumn = useCallback(
    async (
      columnId: string,
      title: string,
      opts: { silentToast?: boolean } = {},
    ) => {
      if (!user) return
      const targetCol = columnsRef.current.find((c) => c.id === columnId)
      if (!targetCol) return
      const prevTitle = targetCol.title
      if (prevTitle === title) return

      const next = columnsRef.current.map((column) =>
        column.id === columnId ? { ...column, title } : column,
      )
      commitColumns(next, user.id, boardIdRef.current)

      const showRenameUndo = () => {
        if (opts.silentToast) return
        showToastWithTimeout({
          visible: true,
          message: `Renamed lane to "${title}"`,
          actionType: 'rename_column',
          data: { columnId, prevTitle },
        })
      }

      if (isOfflineRef.current || isTempId(columnId)) {
        await queueMutation(user.id, { type: 'rename_column', columnId, title })
        showRenameUndo()
        return
      }

      const { error } = await supabase
        .from('columns')
        .update({ title })
        .eq('id', columnId)
        .eq('owner_id', user.id)

      if (error) {
        if (isNetworkLikeError(error)) {
          setIsOffline(true)
          isOfflineRef.current = true
          await queueMutation(user.id, { type: 'rename_column', columnId, title })
          showRenameUndo()
          return
        }
        const reverted = columnsRef.current.map((column) =>
          column.id === columnId ? { ...column, title: prevTitle } : column,
        )
        commitColumns(reverted, user.id, boardIdRef.current)
        setBoardError(getFriendlyAppError(error, 'rename_column'))
        return
      }

      showRenameUndo()
    },
    [user, commitColumns, queueMutation, showToastWithTimeout],
  )

  const deleteColumn = useCallback(
    (columnId: string) => {
      if (!user) return
      if (pendingColumnDeletesRef.current.has(columnId)) return

      const colIndex = columnsRef.current.findIndex((c) => c.id === columnId)
      const col = colIndex >= 0 ? columnsRef.current[colIndex] : undefined
      if (!col) return

      const executeDeferredDelete = () => {
        if (pendingColumnDeletesRef.current.has(columnId)) return

        const ownerId = user.id
        const snapshotCol: Column = {
          ...col,
          cards: col.cards.map((c) => ({ ...c })),
        }

        void triggerHaptic('medium')
        const next = columnsRef.current.filter((column) => column.id !== columnId)
        commitColumns(next, ownerId, boardIdRef.current)

        const timerId = setTimeout(async () => {
          pendingColumnDeletesRef.current.delete(columnId)
          // Cancel stray child card timers only once the column delete actually commits
          // (so undoing the column delete won't resurrect previously-deleted child cards).
          for (const [pendingCardId, pendingCard] of pendingDeletesRef.current.entries()) {
            if (pendingCard.columnId === columnId) {
              clearTimeout(pendingCard.timerId)
              pendingDeletesRef.current.delete(pendingCardId)
            }
          }

          if (isOfflineRef.current || isTempId(columnId)) {
            await queueMutation(ownerId, { type: 'delete_column', columnId })
            return
          }

          const { error } = await supabase
            .from('columns')
            .delete()
            .eq('id', columnId)
            .eq('owner_id', ownerId)

          if (error) {
            if (isNetworkLikeError(error)) {
              setIsOffline(true)
              isOfflineRef.current = true
              await queueMutation(ownerId, { type: 'delete_column', columnId })
              return
            }
            setBoardError(getFriendlyAppError(error, 'delete_column'))
            const restored = [...columnsRef.current]
            if (!restored.some((c) => c.id === snapshotCol.id)) {
              restored.splice(Math.min(colIndex, restored.length), 0, snapshotCol)
              commitColumns(restored, ownerId, boardIdRef.current)
            }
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
      }

      if (col.cards.length === 0) {
        executeDeferredDelete()
        return
      }

      Alert.alert(
        `Delete "${col.title}"?`,
        `This removes ${col.cards.length} ${col.cards.length === 1 ? 'card' : 'cards'} inside it. You will have 6 seconds to undo.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Delete', style: 'destructive', onPress: executeDeferredDelete },
        ],
      )
    },
    [user, commitColumns, queueMutation, showToastWithTimeout],
  )

  const persistPositionsOrQueue = useCallback(
    async (prevColumns: Column[], nextColumns: Column[]) => {
      if (!user || !boardIdRef.current) return
      const changes = getPositionChanges(prevColumns, nextColumns)
      if (changes.length === 0) return

      const hasTemp = changes.some((c) => isTempId(c.cardId) || isTempId(c.columnId))
      if (isOfflineRef.current || hasTemp) {
        await queueMutation(user.id, { type: 'move_positions', changes })
        return
      }

      try {
        await updateChangedCardPositions(changes, user.id)
      } catch (err) {
        if (isNetworkLikeError(err)) {
          setIsOffline(true)
          isOfflineRef.current = true
          await queueMutation(user.id, { type: 'move_positions', changes })
          return
        }
        setBoardError(getFriendlyAppError(err, 'move_card'))
        await refetchBoardFromServer(user.id, boardIdRef.current)
      }
    },
    [user, queueMutation, refetchBoardFromServer],
  )

  const moveCardToColumn = useCallback(
    async (cardId: string, fromColumnId: string, toColumnId: string) => {
      if (!user || !boardIdRef.current || fromColumnId === toColumnId) return

      const prevColumns = columnsRef.current
      const sourceCol = prevColumns.find((c) => c.id === fromColumnId)
      const targetCol = prevColumns.find((c) => c.id === toColumnId)
      const fromIndex = sourceCol?.cards.findIndex((c) => c.id === cardId) ?? -1
      const movingCard = fromIndex >= 0 ? sourceCol?.cards[fromIndex] : undefined
      if (!sourceCol || !targetCol || !movingCard) return

      const nextColumns = normalizeCardPositions(
        prevColumns.map((col) => {
          if (col.id === fromColumnId) {
            return { ...col, cards: col.cards.filter((c) => c.id !== cardId) }
          }
          if (col.id === toColumnId) {
            return { ...col, cards: [...col.cards, movingCard] }
          }
          return col
        }),
      )

      void triggerHaptic('medium')
      commitColumns(nextColumns, user.id, boardIdRef.current)
      await persistPositionsOrQueue(prevColumns, nextColumns)

      showToastWithTimeout({
        visible: true,
        message: `Moved to "${targetCol.title}"`,
        actionType: 'move',
        data: { cardId, fromColumnId, fromIndex, toColumnId },
      })
    },
    [user, commitColumns, persistPositionsOrQueue, showToastWithTimeout],
  )

  const reorderCard = useCallback(
    async (cardId: string, columnId: string, direction: 'up' | 'down') => {
      if (!user || !boardIdRef.current || sortByDueDate) return
      const prevColumns = columnsRef.current
      const col = prevColumns.find((c) => c.id === columnId)
      if (!col) return

      const index = col.cards.findIndex((c) => c.id === cardId)
      const targetIndex = direction === 'up' ? index - 1 : index + 1
      if (index < 0 || targetIndex < 0 || targetIndex >= col.cards.length) return

      const nextColumns = normalizeCardPositions(
        prevColumns.map((c) => {
          if (c.id !== columnId) return c
          const nextCards = [...c.cards]
          const [moved] = nextCards.splice(index, 1)
          nextCards.splice(targetIndex, 0, moved)
          return { ...c, cards: nextCards }
        }),
      )

      void triggerHaptic('light')
      commitColumns(nextColumns, user.id, boardIdRef.current)
      await persistPositionsOrQueue(prevColumns, nextColumns)

      showToastWithTimeout({
        visible: true,
        message: 'Card moved.',
        actionType: 'move',
        data: { cardId, fromColumnId: columnId, fromIndex: index, toColumnId: columnId },
      })
    },
    [user, sortByDueDate, commitColumns, persistPositionsOrQueue, showToastWithTimeout],
  )

  const handleUndo = useCallback(async () => {
    if (!toast || toast.actionType === 'info') return

    clearToastTimer()

    if (toast.actionType === 'delete') {
      const { card, columnId, position } = toast.data
      const entry = pendingDeletesRef.current.get(card.id)
      if (!entry) {
        setToast(null)
        return
      }
      clearTimeout(entry.timerId)
      pendingDeletesRef.current.delete(card.id)

      const restored = columnsRef.current.map((col) => {
        if (col.id !== columnId || col.cards.some((c) => c.id === card.id)) return col
        const nextCards = [...col.cards]
        nextCards.splice(Math.min(position, nextCards.length), 0, card)
        return { ...col, cards: nextCards }
      })
      commitColumns(restored, entry.ownerId, boardIdRef.current)
    } else if (toast.actionType === 'delete_column') {
      const { column, position } = toast.data
      const entry = pendingColumnDeletesRef.current.get(column.id)
      if (!entry) {
        setToast(null)
        return
      }
      clearTimeout(entry.timerId)
      pendingColumnDeletesRef.current.delete(column.id)

      const restored = [...columnsRef.current]
      if (!restored.some((c) => c.id === column.id)) {
        restored.splice(Math.min(position, restored.length), 0, column)
        commitColumns(restored, entry.ownerId, boardIdRef.current)
      }
    } else if (toast.actionType === 'add_column' && user) {
      const { columnId } = toast.data
      const next = columnsRef.current.filter((c) => c.id !== columnId)
      commitColumns(next, user.id, boardIdRef.current)
      if (isOfflineRef.current || isTempId(columnId)) {
        await queueMutation(user.id, { type: 'delete_column', columnId })
      } else {
        const { error } = await supabase
          .from('columns')
          .delete()
          .eq('id', columnId)
          .eq('owner_id', user.id)
        if (error && isNetworkLikeError(error)) {
          await queueMutation(user.id, { type: 'delete_column', columnId })
        }
      }
    } else if (toast.actionType === 'rename_column') {
      await renameColumn(toast.data.columnId, toast.data.prevTitle, { silentToast: true })
    } else if (toast.actionType === 'update_wip') {
      await updateWipLimit(toast.data.columnId, toast.data.prevWipLimit, { silentToast: true })
    } else if (toast.actionType === 'move' && user && boardIdRef.current) {
      const { cardId, fromColumnId, fromIndex, toColumnId } = toast.data
      const currentColumns = columnsRef.current
      const movedCard = currentColumns
        .find((c) => c.id === toColumnId)
        ?.cards.find((c) => c.id === cardId)
      if (!movedCard) {
        setToast(null)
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

      commitColumns(revertedColumns, user.id, boardIdRef.current)
      await persistPositionsOrQueue(currentColumns, revertedColumns)
    }

    setToast(null)
  }, [
    toast,
    user,
    clearToastTimer,
    commitColumns,
    persistPositionsOrQueue,
    queueMutation,
    renameColumn,
    updateWipLimit,
  ])

  const handleSignOut = useCallback(async () => {
    clearToastTimer()
    setIsPasswordRecovery(false)
    await flushPendingDeletes()
    if (user) {
      const online = await isDeviceOnline()
      if (online) {
        await flushOutbox(user.id)
      }
    }
    await unregisterBackgroundSync()
    await clearNativeFocusGuardOnSignOut()
    await clearNotificationBadge()
    if (isPushEnabled) {
      await cancelAllReminders().catch(() => {})
      setIsPushEnabled(false)
      await AsyncStorage.setItem(NOTIFICATIONS_STORAGE_KEY, 'false').catch(() => {})
    }
    await supabase.auth.signOut()
  }, [clearToastTimer, flushPendingDeletes, isPushEnabled, user])

  const updateNewCardTitle = useCallback((columnId: string, title: string) => {
    setNewCardTitles((prev) => ({ ...prev, [columnId]: title }))
  }, [])

  const updateNewCardClassification = useCallback(
    (columnId: string, classification: Classification) => {
      setNewCardClassifications((prev) => ({ ...prev, [columnId]: classification }))
    },
    [],
  )

  const openDuePicker = useCallback((columnId: string, card: Card) => {
    setDuePickerTarget({ columnId, card })
  }, [])

  const openProgressPicker = useCallback((columnId: string, card: Card) => {
    setProgressPickerTarget({ columnId, card })
  }, [])

  const openMoveSheet = useCallback((columnId: string, card: Card) => {
    void triggerHaptic('light')
    setMoveSheetTarget({ columnId, card })
  }, [])

  if (!isSupabaseConfigured) {
    return (
      <SafeAreaView style={[styles.loadingScreen, { backgroundColor: theme.bgTop, padding: 24 }]}>
        <StatusBar style={effectiveDark ? 'light' : 'dark'} />
        <View
          style={[
            styles.configErrorCard,
            { backgroundColor: theme.headerBg, borderColor: theme.dangerBorder },
          ]}
        >
          <Text style={[styles.configErrorTitle, { color: theme.dangerText }]}>
            Setup Incomplete
          </Text>
          <Text style={[styles.configErrorBody, { color: theme.textMuted }]}>
            The app isn't fully set up yet. Please try again later or contact support.
          </Text>
        </View>
      </SafeAreaView>
    )
  }

  if (isAuthLoading || !isThemeLoaded || isBoardLoading) {
    return (
      <SafeAreaView style={[styles.loadingScreen, { backgroundColor: theme.bgTop }]}>
        <StatusBar style={effectiveDark ? 'light' : 'dark'} />
        <View
          style={[
            styles.loadingCard,
            { backgroundColor: theme.headerBg, borderColor: theme.headerBorder },
          ]}
        >
          <ActivityIndicator size="small" color={theme.accent} />
          <Text style={[styles.loadingText, { color: theme.textMain }]}>
            Loading workspace
          </Text>
        </View>
      </SafeAreaView>
    )
  }

  if (!user || isPasswordRecovery) {
    return (
      <>
        <StatusBar style={effectiveDark ? 'light' : 'dark'} />
        <AuthScreen
          theme={theme}
          isRecoveryMode={isPasswordRecovery}
          onRecoveryComplete={() => {
            setIsPasswordRecovery(false)
            showToastWithTimeout(
              { visible: true, message: 'Password updated successfully!', actionType: 'info' },
              4000,
            )
          }}
        />
      </>
    )
  }

  const userInitial = user.email?.trim().charAt(0).toUpperCase() || 'U'
  const showSyncPill = isOffline || pendingSyncCount > 0 || isSyncing

  return (
    <SafeAreaView
      edges={['top', 'left', 'right']}
      style={[styles.safe, { backgroundColor: theme.bgTop }]}
    >
      <StatusBar style={effectiveDark ? 'light' : 'dark'} />

      <View
        pointerEvents="none"
        style={[styles.bgGlow, { backgroundColor: theme.cyanGlow }]}
      />

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <View style={styles.container}>
          {/* Header Card */}
          <View
            style={[
              styles.header,
              { backgroundColor: theme.headerBg, borderColor: theme.headerBorder },
            ]}
          >
            {/* Brand / Stats Toggle */}
            <Pressable
              onPress={() => setIsShowingStats((prev) => !prev)}
              style={styles.brandBtn}
              accessibilityLabel="Toggle board statistics"
            >
              <Image source={NORTHSTAR_LOGO} style={styles.logo} />
              <View style={styles.brandTextWrap}>
                <View style={styles.eyebrowRow}>
                  <Text style={[styles.eyebrow, { color: theme.textMuted }]}>
                    KANBAN WORKSPACE
                  </Text>
                  <RotateCcw size={11} color={theme.textSubtle} />
                </View>

                {isShowingStats ? (
                  <View style={styles.statsWrap}>
                    <View style={styles.statChip}>
                      <CheckCircle2 size={14} color={theme.success} />
                      <Text style={[styles.statText, { color: theme.successText }]}>
                        {doneCards} Completed
                      </Text>
                    </View>
                    <View style={styles.statChip}>
                      <CalendarDays size={14} color={theme.danger} />
                      <Text style={[styles.statText, { color: theme.dangerText }]}>
                        {overdueCards} Overdue
                      </Text>
                    </View>
                    <View style={styles.statChip}>
                      <Flame
                        size={14}
                        color={earlyCompletionsCount > 0 ? theme.amber : theme.textSubtle}
                      />
                      <Text
                        style={[
                          styles.statText,
                          {
                            color:
                              earlyCompletionsCount > 0
                                ? theme.warningText
                                : theme.textMuted,
                          },
                        ]}
                      >
                        {earlyCompletionsCount} Early
                      </Text>
                    </View>
                  </View>
                ) : (
                  <View style={styles.titleRow}>
                    <Text style={[styles.boardTitle, { color: theme.textTitle }]}>
                      Northstar Board
                    </Text>
                    <View
                      style={[
                        styles.totalBadge,
                        { backgroundColor: theme.surfaceMuted },
                      ]}
                    >
                      <Text style={[styles.totalBadgeText, { color: theme.textMuted }]}>
                        {totalCards}
                      </Text>
                    </View>
                  </View>
                )}
              </View>
            </Pressable>

            {/* Compact Offline / Sync Status Pill (hidden when online & fully synced) */}
            {showSyncPill ? (
              <Pressable
                onPress={() => void syncNow(user.id)}
                disabled={isSyncing}
                style={[
                  styles.syncPill,
                  {
                    backgroundColor: isOffline ? theme.warningSoft : theme.accentSoft,
                    borderColor: isOffline ? theme.warningBorder : theme.accent,
                  },
                ]}
              >
                {isSyncing ? (
                  <ActivityIndicator size="small" color={theme.accent} />
                ) : isOffline ? (
                  <CloudOff size={13} color={theme.warningText} />
                ) : (
                  <RefreshCw size={13} color={theme.accentText} />
                )}
                <Text
                  style={[
                    styles.syncPillText,
                    { color: isOffline ? theme.warningText : theme.accentText },
                  ]}
                >
                  {isSyncing
                    ? `Syncing ${pendingSyncCount || ''}...`
                    : isOffline
                    ? pendingSyncCount > 0
                      ? `Offline • ${pendingSyncCount} saved locally (auto-uploads when online)`
                      : 'Offline • Changes save locally'
                    : `${pendingSyncCount} pending • Tap to sync`}
                </Text>
              </Pressable>
            ) : null}

            {/* Search + Filter Row */}
            <View
              style={[
                styles.searchBox,
                {
                  backgroundColor: theme.surface,
                  borderColor: theme.surfaceBorder,
                },
              ]}
            >
              <Search size={16} color={theme.textSubtle} />
              <TextInput
                value={searchQuery}
                onChangeText={setSearchQuery}
                placeholder="Search board..."
                placeholderTextColor={theme.textSubtle}
                style={[styles.searchInput, { color: theme.textTitle }]}
              />
              {searchQuery ? (
                <Pressable onPress={() => setSearchQuery('')} hitSlop={8}>
                  <X size={16} color={theme.textSubtle} />
                </Pressable>
              ) : null}
              <View style={[styles.searchDivider, { backgroundColor: theme.divider }]} />
              <Pressable
                onPress={() => setIsFilterOpen(true)}
                style={styles.filterBtn}
              >
                <Text
                  numberOfLines={1}
                  style={[styles.filterText, { color: theme.textMain }]}
                >
                  {FILTER_LABELS[searchFilter]}
                </Text>
                <ChevronDown size={14} color={theme.textMuted} />
              </Pressable>
            </View>

            {/* Sort Checkbox */}
            <Pressable
              onPress={() => setSortByDueDate((prev) => !prev)}
              style={styles.sortRow}
            >
              <View
                style={[
                  styles.checkbox,
                  {
                    borderColor: sortByDueDate ? theme.accent : theme.surfaceBorder,
                    backgroundColor: sortByDueDate ? theme.accent : 'transparent',
                  },
                ]}
              >
                {sortByDueDate ? (
                  <Check
                    size={11}
                    color={theme.isDark ? '#020617' : '#ffffff'}
                    strokeWidth={3}
                  />
                ) : null}
              </View>
              <Text style={[styles.sortLabel, { color: theme.textMuted }]}>
                SORT BY EARLIEST COMPLETION TIME
              </Text>
            </Pressable>

            {/* Single-row Mobile Action Bar */}
            <View style={styles.actionRow}>
              <Pressable
                onPress={() => void addColumn()}
                style={({ pressed }) => [
                  styles.addLaneBtn,
                  {
                    backgroundColor: theme.primaryBtnBg,
                    opacity: pressed ? 0.86 : 1,
                  },
                ]}
              >
                <Plus size={16} color={theme.primaryBtnText} />
                <Text style={[styles.addLaneText, { color: theme.primaryBtnText }]}>
                  Add lane
                </Text>
              </Pressable>

              <View style={styles.iconActions}>
                {focusConfig.enabled && focusConfig.blockedPackages.length > 0 ? (
                  <Pressable
                    onPress={() => setIsFocusGuardOpen(true)}
                    accessibilityLabel={`Sentry active with ${focusConfig.blockedPackages.length} blocked apps`}
                    style={({ pressed }) => [
                      styles.focusPillBtn,
                      {
                        backgroundColor: theme.accentSoft,
                        borderColor: theme.accent,
                        opacity: pressed ? 0.8 : 1,
                      },
                    ]}
                  >
                    <SentryGuardIcon size={14} color={theme.accentText} />
                    <Text style={[styles.focusPillText, { color: theme.accentText }]}>
                      {focusConfig.blockedPackages.length}
                    </Text>
                  </Pressable>
                ) : null}

                <Pressable
                  onPress={() => void handleNotificationBell()}
                  disabled={isSubscribing}
                  accessibilityLabel={
                    isPushEnabled ? 'Reminders enabled' : 'Enable daily reminders'
                  }
                  style={({ pressed }) => [
                    styles.iconBtn,
                    {
                      backgroundColor: isPushEnabled ? theme.successSoft : theme.cardBg,
                      borderColor: isPushEnabled ? theme.successBorder : theme.surfaceBorder,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  {isSubscribing ? (
                    <ActivityIndicator size="small" color={theme.accent} />
                  ) : isPushEnabled ? (
                    <BellRing size={17} color={theme.successText} />
                  ) : (
                    <Bell size={17} color={theme.textMuted} />
                  )}
                </Pressable>

                <Pressable
                  onPress={() => {
                    setIsHistoryOpen(true)
                    void fetchActivityLogs()
                  }}
                  accessibilityLabel="Activity History"
                  style={({ pressed }) => [
                    styles.iconBtn,
                    {
                      backgroundColor: theme.cardBg,
                      borderColor: theme.surfaceBorder,
                      opacity: pressed ? 0.8 : 1,
                    },
                  ]}
                >
                  <History size={17} color={theme.textMuted} />
                </Pressable>

                <Pressable
                  onPress={() => setIsMenuOpen(true)}
                  accessibilityLabel="User menu"
                  style={({ pressed }) => [
                    styles.avatarBtn,
                    {
                      backgroundColor: theme.isDark ? '#0891b2' : '#0f172a',
                      borderColor: theme.isDark ? '#334155' : '#ffffff',
                      opacity: pressed ? 0.85 : 1,
                    },
                  ]}
                >
                  <Text style={styles.avatarText}>{userInitial}</Text>
                </Pressable>
              </View>
            </View>
          </View>

          {/* Notice Banner */}
          {boardError ? (
            <View
              style={[
                styles.errorBanner,
                {
                  backgroundColor: theme.dangerSoft,
                  borderColor: theme.dangerBorder,
                },
              ]}
            >
              <Text style={[styles.errorText, { color: theme.dangerText }]}>
                {boardError}
              </Text>
              <Pressable onPress={() => setBoardError('')} hitSlop={8}>
                <X size={16} color={theme.dangerText} />
              </Pressable>
            </View>
          ) : null}

          {/* Kanban Board */}
          <View style={styles.boardArea}>
            {visibleColumns.length > 0 ? (
              <ScrollView
                ref={boardScrollRef}
                horizontal
                keyboardShouldPersistTaps="handled"
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.horizontalScroll}
              >
                {visibleColumns.map((column) => (
                  <ScrollView
                    key={column.id}
                    keyboardShouldPersistTaps="handled"
                    showsVerticalScrollIndicator={false}
                    contentContainerStyle={styles.verticalLaneScroll}
                    nestedScrollEnabled
                  >
                    <KanbanColumn
                      column={column}
                      width={laneWidth}
                      theme={theme}
                      newCardTitle={newCardTitles[column.id] ?? ''}
                      newCardClassification={newCardClassifications[column.id] ?? 'Planning'}
                      localDueTimes={localDueTimes}
                      onAddCard={addCard}
                      onDeleteCard={deleteCard}
                      onUpdateCard={updateCard}
                      onUpdateWipLimit={updateWipLimit}
                      onDeleteColumn={deleteColumn}
                      onRenameColumn={renameColumn}
                      onUpdateNewCardTitle={updateNewCardTitle}
                      onUpdateNewCardClassification={updateNewCardClassification}
                      onOpenDuePicker={openDuePicker}
                      onOpenProgressPicker={openProgressPicker}
                      onOpenMoveSheet={openMoveSheet}
                    />
                  </ScrollView>
                ))}

                {/* End-of-board "New Lane" Card */}
                <View
                  style={[
                    styles.newLaneCard,
                    {
                      width: laneWidth,
                      backgroundColor: theme.headerBg,
                      borderColor: theme.isDark
                        ? 'rgba(34, 211, 238, 0.35)'
                        : '#a5f3fc',
                    },
                  ]}
                >
                  <Text style={[styles.eyebrow, { color: theme.accentText }]}>
                    NEW LANE
                  </Text>
                  <Text style={[styles.newLaneTitle, { color: theme.textTitle }]}>
                    Create another stage
                  </Text>
                  <Text style={[styles.newLaneBody, { color: theme.textMuted }]}>
                    Add a lane for review, waiting, blocked work, or any custom workflow step.
                  </Text>
                  <TextInput
                    value={newColumnTitle}
                    onChangeText={setNewColumnTitle}
                    onSubmitEditing={() => void addColumn()}
                    placeholder="Lane title"
                    placeholderTextColor={theme.textSubtle}
                    returnKeyType="done"
                    style={[
                      styles.newLaneInput,
                      {
                        backgroundColor: theme.surface,
                        borderColor: theme.surfaceBorder,
                        color: theme.textTitle,
                      },
                    ]}
                  />
                  <Pressable
                    onPress={() => void addColumn()}
                    style={({ pressed }) => [
                      styles.newLaneBtn,
                      {
                        backgroundColor: theme.primaryBtnBg,
                        opacity: pressed ? 0.86 : 1,
                      },
                    ]}
                  >
                    <Plus size={16} color={theme.primaryBtnText} />
                    <Text style={[styles.addLaneText, { color: theme.primaryBtnText }]}>
                      Create lane
                    </Text>
                  </Pressable>
                </View>
              </ScrollView>
            ) : (
              <View
                style={[
                  styles.emptyBoard,
                  {
                    backgroundColor: theme.headerBg,
                    borderColor: theme.surfaceBorder,
                  },
                ]}
              >
                <Text style={[styles.emptyTitle, { color: theme.textTitle }]}>
                  {searchQuery ? `No matches for "${searchQuery}"` : 'No lanes yet'}
                </Text>
                <Text style={[styles.emptyBody, { color: theme.textMuted }]}>
                  {searchQuery
                    ? 'Try a different lane title, card title, classification, or due text.'
                    : 'Create your first lane using the Add lane button in the header.'}
                </Text>
              </View>
            )}
          </View>
        </View>
      </KeyboardAvoidingView>

      {/* Glassmorphic Toast */}
      {toast && toast.visible ? (
        <View style={styles.toastAnchor} pointerEvents="box-none">
          <View
            style={[
              styles.toastCard,
              { backgroundColor: theme.toastBg, borderColor: theme.toastBorder },
            ]}
          >
            <RotateCcw size={15} color="#22d3ee" />
            <Text numberOfLines={2} style={styles.toastText}>
              {toast.message}
            </Text>
            {toast.actionType !== 'info' ? (
              <Pressable onPress={() => void handleUndo()} style={styles.undoBtn}>
                <Text style={styles.undoBtnText}>Undo</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => {
                clearToastTimer()
                setToast(null)
              }}
              hitSlop={8}
            >
              <X size={15} color="#94a3b8" />
            </Pressable>
          </View>
        </View>
      ) : null}

      {/* Modals */}
      <FilterPickerModal
        visible={isFilterOpen}
        theme={theme}
        selected={searchFilter}
        onSelect={setSearchFilter}
        onClose={() => setIsFilterOpen(false)}
      />

      <DueDateModal
        visible={duePickerTarget !== null}
        theme={theme}
        currentDue={duePickerTarget?.card.due}
        dueTime={duePickerTarget ? localDueTimes[duePickerTarget.card.id] : undefined}
        onSave={(due, dueTime) => {
          if (!duePickerTarget) return
          const activeUid = user.id
          const { columnId, card } = duePickerTarget
          void updateCard(columnId, card.id, { due })
          const nextLocalTime = due === null ? null : dueTime
          if (nextLocalTime !== undefined) {
            void setLocalDueTime(activeUid, card.id, nextLocalTime).then((updated) => {
              if (prevUserIdRef.current !== activeUid) return
              setLocalDueTimes(updated)
              localDueTimesRef.current = updated
            })
          }
        }}
        onClose={() => setDuePickerTarget(null)}
      />

      <ProgressPickerModal
        visible={progressPickerTarget !== null}
        theme={theme}
        currentProgress={progressPickerTarget?.card.progress ?? 'Yet to be started'}
        onSelect={(progress) => {
          if (progressPickerTarget) {
            void updateCard(progressPickerTarget.columnId, progressPickerTarget.card.id, {
              progress,
            })
          }
        }}
        onClose={() => setProgressPickerTarget(null)}
      />

      <MoveCardModal
        visible={moveSheetTarget !== null}
        theme={theme}
        card={moveSheetTarget?.card ?? null}
        sourceColumnId={moveSheetTarget?.columnId ?? null}
        columns={columns}
        reorderDisabled={sortByDueDate}
        onMoveToColumn={(cardId, fromId, toId) => void moveCardToColumn(cardId, fromId, toId)}
        onReorder={(cardId, colId, dir) => void reorderCard(cardId, colId, dir)}
        onUpdateDetails={(colId, cardId, updates) => void updateCard(colId, cardId, updates)}
        onClose={() => setMoveSheetTarget(null)}
      />

      <HistoryDrawerModal
        visible={isHistoryOpen}
        theme={theme}
        logs={activityLogs}
        pendingLogs={pendingActivityLogs}
        isLoading={isHistoryLoading}
        onClose={() => setIsHistoryOpen(false)}
      />

      <UserMenuModal
        visible={isMenuOpen}
        theme={theme}
        email={user.email}
        isDarkMode={isDarkMode}
        isPushEnabled={isPushEnabled}
        focusGuardActive={focusConfig.enabled}
        focusGuardBadge={
          focusConfig.enabled
            ? `${focusConfig.blockedPackages.length} blocked`
            : 'Off'
        }
        onOpenFocusGuard={() => setIsFocusGuardOpen(true)}
        onToggleTheme={handleToggleTheme}
        onSendTestNotification={() => void handleSendTestReminder()}
        onSignOut={() => void handleSignOut()}
        onClose={() => setIsMenuOpen(false)}
      />

      <FocusGuardModal
        visible={isFocusGuardOpen}
        theme={theme}
        config={focusConfig}
        columns={columns}
        localDueTimes={localDueTimes}
        overrides={localTaskOverrides}
        onUpdateConfig={handleUpdateFocusConfig}
        onClose={() => setIsFocusGuardOpen(false)}
      />
    </SafeAreaView>
  )
}

export default function App() {
  return (
    <SafeAreaProvider>
      <NorthstarApp />
    </SafeAreaProvider>
  )
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  bgGlow: {
    position: 'absolute',
    top: -120,
    left: -60,
    right: -60,
    height: 300,
    borderRadius: 200,
  },
  container: {
    flex: 1,
    paddingHorizontal: 12,
    paddingTop: 10,
  },
  loadingScreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  loadingCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 20,
    paddingVertical: 15,
  },
  loadingText: {
    fontSize: 14,
    fontWeight: '600',
  },
  configErrorCard: {
    maxWidth: 360,
    borderRadius: 24,
    borderWidth: 1,
    padding: 22,
    gap: 8,
  },
  configErrorTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  configErrorBody: {
    fontSize: 14,
    lineHeight: 20,
  },
  header: {
    borderRadius: 26,
    borderWidth: 1,
    padding: 14,
    gap: 10,
    shadowColor: '#0f172a',
    shadowOpacity: 0.1,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 10 },
    elevation: 5,
  },
  brandBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderRadius: 16,
    padding: 2,
  },
  logo: {
    width: 44,
    height: 44,
    borderRadius: 12,
  },
  brandTextWrap: {
    flex: 1,
    minWidth: 0,
  },
  eyebrowRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  eyebrow: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 2,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 2,
  },
  boardTitle: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.4,
  },
  totalBadge: {
    borderRadius: 999,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  totalBadgeText: {
    fontSize: 10,
    fontWeight: '800',
  },
  statsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 10,
    marginTop: 4,
  },
  statChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  statText: {
    fontSize: 13,
    fontWeight: '700',
  },
  syncPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  syncPillText: {
    fontSize: 12,
    fontWeight: '700',
    flexShrink: 1,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 11,
    minHeight: 42,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 6,
  },
  searchDivider: {
    width: 1,
    height: 22,
  },
  filterBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 6,
    paddingLeft: 2,
    maxWidth: 112,
  },
  filterText: {
    fontSize: 12,
    fontWeight: '600',
  },
  sortRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 2,
  },
  checkbox: {
    width: 16,
    height: 16,
    borderRadius: 5,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sortLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.9,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingTop: 2,
  },
  addLaneBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    height: 40,
    paddingHorizontal: 15,
    borderRadius: 12,
  },
  addLaneText: {
    fontSize: 14,
    fontWeight: '700',
  },
  iconActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  focusPillBtn: {
    height: 40,
    paddingHorizontal: 10,
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
  },
  focusPillText: {
    fontSize: 12,
    fontWeight: '800',
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 2,
  },
  avatarText: {
    color: '#ffffff',
    fontSize: 17,
    fontWeight: '700',
    fontStyle: 'italic',
    fontFamily: Platform.select({ ios: 'Georgia', android: 'serif' }),
  },
  errorBanner: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  errorText: {
    flex: 1,
    fontSize: 13,
    fontWeight: '500',
    lineHeight: 18,
  },
  boardArea: {
    flex: 1,
    marginTop: 14,
  },
  horizontalScroll: {
    gap: 14,
    paddingRight: 16,
    alignItems: 'flex-start',
  },
  verticalLaneScroll: {
    paddingBottom: 92,
  },
  newLaneCard: {
    borderRadius: 28,
    borderWidth: 1.5,
    borderStyle: 'dashed',
    padding: 18,
    marginBottom: 92,
  },
  newLaneTitle: {
    marginTop: 6,
    fontSize: 18,
    fontWeight: '700',
  },
  newLaneBody: {
    marginTop: 6,
    fontSize: 13,
    lineHeight: 19,
  },
  newLaneInput: {
    marginTop: 16,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 14,
  },
  newLaneBtn: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 16,
    paddingVertical: 12,
  },
  emptyBoard: {
    marginTop: 6,
    borderRadius: 28,
    borderWidth: 1,
    borderStyle: 'dashed',
    padding: 32,
    alignItems: 'center',
  },
  emptyTitle: {
    fontSize: 17,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptyBody: {
    marginTop: 8,
    fontSize: 13,
    lineHeight: 20,
    textAlign: 'center',
  },
  toastAnchor: {
    position: 'absolute',
    left: 16,
    right: 16,
    bottom: 24,
    alignItems: 'center',
  },
  toastCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 11,
    maxWidth: 420,
    shadowColor: '#000',
    shadowOpacity: 0.28,
    shadowRadius: 16,
    elevation: 8,
  },
  toastText: {
    flexShrink: 1,
    color: '#ffffff',
    fontSize: 13,
    fontWeight: '600',
  },
  undoBtn: {
    backgroundColor: '#0891b2',
    borderRadius: 9,
    paddingHorizontal: 11,
    paddingVertical: 5,
  },
  undoBtnText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '700',
  },
})
