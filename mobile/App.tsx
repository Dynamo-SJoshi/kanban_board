import { useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react'
import {
  ActivityIndicator,
  Alert,
  AppState,
  Image,
  KeyboardAvoidingView,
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
import { StatusBar } from 'expo-status-bar'
import * as Haptics from 'expo-haptics'
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context'
import type { User } from '@supabase/supabase-js'
import {
  Bell,
  BellRing,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronDown,
  Flame,
  History,
  Plus,
  RotateCcw,
  Search,
  X,
} from 'lucide-react-native'
import { isSupabaseConfigured, supabase } from './src/lib/supabase'
import {
  cancelAllReminders,
  scheduleDailyReminders,
  sendTestNotification,
} from './src/lib/notifications'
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
  getTodayMidnight,
  isCardDone,
  isCardDueTodayOrOverdue,
  isCardOverdue,
  LIGHT_THEME,
  parseLocalDate,
} from './src/theme'
import { AuthScreen } from './src/components/AuthScreen'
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
const NORTHSTAR_LOGO = require('./assets/northstar-logo.png')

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
      actionType: 'move'
      data: {
        cardId: string
        fromColumnId: string
        fromIndex: number
        toColumnId: string
      }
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

/**
 * Persists only cards whose column_id or position actually changed.
 */
async function updateChangedCardPositions(
  prevColumns: Column[],
  nextColumns: Column[],
  ownerId: string,
): Promise<void> {
  const prevMap = new Map<string, { columnId: string; position: number }>()
  for (const col of prevColumns) {
    col.cards.forEach((card, position) => {
      prevMap.set(card.id, { columnId: col.id, position })
    })
  }

  const updates: Promise<void>[] = []
  for (const col of nextColumns) {
    col.cards.forEach((card, position) => {
      const prev = prevMap.get(card.id)
      if (!prev || prev.columnId !== col.id || prev.position !== position) {
        updates.push(
          (async () => {
            const { error } = await supabase
              .from('cards')
              .update({ column_id: col.id, position })
              .eq('id', card.id)
              .eq('owner_id', ownerId)
            if (error) {
              throw new Error(error.message)
            }
          })(),
        )
      }
    })
  }

  if (updates.length === 0) return
  await Promise.all(updates)
}

function NorthstarApp() {
  const systemScheme = useColorScheme()
  const { width: windowWidth } = useWindowDimensions()
  const laneWidth = Math.min(Math.max(windowWidth - 48, 286), 328)

  const [user, setUser] = useState<User | null>(null)
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false)
  const [isAuthLoading, setIsAuthLoading] = useState(true)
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

  const [activityLogs, setActivityLogs] = useState<ActivityLog[]>([])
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

  const newCardTitlesRef = useRef(newCardTitles)
  newCardTitlesRef.current = newCardTitles

  const newCardClassificationsRef = useRef(newCardClassifications)
  newCardClassificationsRef.current = newCardClassifications

  const newColumnTitleRef = useRef(newColumnTitle)
  newColumnTitleRef.current = newColumnTitle

  const boardScrollRef = useRef<ComponentRef<typeof ScrollView>>(null)
  const pendingDeletesRef = useRef<Map<string, PendingDeleteEntry>>(new Map())
  const toastTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const countedEarlyIdsRef = useRef<Set<string>>(new Set())
  const isAddingColumnRef = useRef(false)
  const prevUserIdRef = useRef<string | null>(null)
  const boardLoadInFlightRef = useRef<Map<string, Promise<BoardRow>>>(new Map())

  const effectiveDark = user ? isDarkMode : systemScheme === 'dark'
  const theme = effectiveDark ? DARK_THEME : LIGHT_THEME

  const commitColumns = useCallback((next: Column[]) => {
    columnsRef.current = next
    setColumns(next)
  }, [])

  const flushPendingDeletes = useCallback(async () => {
    const entries = Array.from(pendingDeletesRef.current.values())
    pendingDeletesRef.current.clear()
    for (const entry of entries) {
      clearTimeout(entry.timerId)
    }
    if (entries.length === 0) return

    await Promise.allSettled(
      entries.map((entry) =>
        supabase
          .from('cards')
          .delete()
          .eq('id', entry.card.id)
          .eq('owner_id', entry.ownerId),
      ),
    )
  }, [])

  const clearToastTimer = useCallback(() => {
    if (toastTimeoutRef.current) {
      clearTimeout(toastTimeoutRef.current)
      toastTimeoutRef.current = null
    }
  }, [])

  const resetUserScopedState = useCallback(() => {
    clearToastTimer()
    countedEarlyIdsRef.current.clear()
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
    setDuePickerTarget(null)
    setProgressPickerTarget(null)
    setMoveSheetTarget(null)
    setActivityLogs([])
    setEarlyCompletionsCount(0)
    setBoardError('')
    setToast(null)
    setIsBoardLoading(false)
  }, [clearToastTimer])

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

  const refetchBoardFromServer = useCallback(
    async (activeUserId: string, activeBoardId: string) => {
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

      if (!colRes.error && !cardRes.error && colRes.data && cardRes.data) {
        // Never resurrect cards that are currently in their 6s pending-delete undo window
        const filteredCards = (cardRes.data as CardRow[]).filter(
          (row) => !pendingDeletesRef.current.has(row.id),
        )
        commitColumns(mapBoardRowsToColumns(colRes.data as ColumnRow[], filteredCards))
      }

      if (!statsRes.error && typeof statsRes.data?.early_completions_count === 'number') {
        setEarlyCompletionsCount(statsRes.data.early_completions_count)
      }
    },
    [commitColumns],
  )

  // Load saved dark-mode and notification preferences
  useEffect(() => {
    let mounted = true
    Promise.all([
      AsyncStorage.getItem(DARK_MODE_STORAGE_KEY),
      AsyncStorage.getItem(NOTIFICATIONS_STORAGE_KEY),
    ])
      .then(([savedDark, savedNotif]) => {
        if (!mounted) return
        if (savedDark === 'true' || savedDark === 'false') {
          setIsDarkMode(savedDark === 'true')
        }
        if (savedNotif === 'true') {
          setIsPushEnabled(true)
        }
        setIsThemeLoaded(true)
      })
      .catch(() => {
        if (mounted) setIsThemeLoaded(true)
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

  // Auth session bootstrap + listener
  useEffect(() => {
    if (!isSupabaseConfigured) {
      setIsAuthLoading(false)
      return
    }

    let isMounted = true

    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!isMounted) return
        setUser(data.session?.user ?? null)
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
      setUser((prevUser) => {
        if (prevUser?.id === session?.user?.id) {
          return prevUser
        }
        return session?.user ?? null
      })
      setIsAuthLoading(false)
    })

    return () => {
      isMounted = false
      listener.subscription.unsubscribe()
      clearToastTimer()
      // Flush or clear timers safely on unmount
      for (const entry of pendingDeletesRef.current.values()) {
        clearTimeout(entry.timerId)
      }
    }
  }, [clearToastTimer])

  // Reset ALL user-scoped state on sign-out AND on direct User A -> User B account switch
  useEffect(() => {
    const currentId = user?.id ?? null
    const prevId = prevUserIdRef.current
    prevUserIdRef.current = currentId

    if (prevId && prevId !== currentId) {
      void flushPendingDeletes()
      resetUserScopedState()
      if (!currentId) {
        setIsPasswordRecovery(false)
      }
    } else if (!currentId && prevId !== null) {
      resetUserScopedState()
    }
  }, [user, flushPendingDeletes, resetUserScopedState])

  // Load board data for authenticated user (deduplicated so StrictMode won't create duplicate boards)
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
      if (!isMounted) return

      setBoardId(activeBoard.id)
      await refetchBoardFromServer(currentUser.id, activeBoard.id)
      if (!isMounted) return
      setIsBoardLoading(false)
    }

    loadBoardData(user).catch((error: unknown) => {
      if (!isMounted) return
      setBoardError(error instanceof Error ? error.message : 'Unable to load board.')
      setIsBoardLoading(false)
    })

    return () => {
      isMounted = false
    }
  }, [user, refetchBoardFromServer])

  // Silent background refresh when app returns to foreground (includes user_stats)
  useEffect(() => {
    if (!user || !boardId || !isSupabaseConfigured) return

    const subscription = AppState.addEventListener('change', (nextState) => {
      if (nextState !== 'active') return
      void refetchBoardFromServer(user.id, boardId)
    })

    return () => {
      subscription.remove()
    }
  }, [user, boardId, refetchBoardFromServer])

  // Supabase Realtime sync (respects pendingDeletesRef so deleting cards aren't resurrected)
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
            if (pendingDeletesRef.current.has(card.id)) return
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
            if (pendingDeletesRef.current.has(card.id)) return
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

  // Activity History loader
  const fetchActivityLogs = useCallback(async () => {
    if (!boardId) return
    const activeBoardId = boardId
    setIsHistoryLoading(true)
    const { data, error } = await supabase
      .from('activity_logs')
      .select('*')
      .eq('board_id', activeBoardId)
      .order('created_at', { ascending: false })
      .limit(20)

    setIsHistoryLoading(false)
    if (error) {
      setBoardError(`History Sync Error: ${error.message}`)
    } else if (data) {
      setActivityLogs(data as ActivityLog[])
    }
  }, [boardId])

  useEffect(() => {
    if (isHistoryOpen) {
      void fetchActivityLogs()
    }
  }, [isHistoryOpen, fetchActivityLogs])

  // Derived stats
  const totalCards = useMemo(
    () => columns.reduce((sum, column) => sum + column.cards.length, 0),
    [columns],
  )
  const doneCards = useMemo(
    () =>
      columns.reduce(
        (sum, column) => sum + column.cards.filter(isCardDone).length,
        0,
      ),
    [columns],
  )
  const overdueCards = useMemo(
    () =>
      columns.reduce(
        (sum, column) => sum + column.cards.filter(isCardOverdue).length,
        0,
      ),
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

  // Keep scheduled native notification text synced WITHOUT prompting on launch.
  // If user revoked OS permission in Android Settings, sync UI state to OFF cleanly.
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
          return dateA.getTime() - dateB.getTime()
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
  }, [columns, searchQuery, searchFilter, sortByDueDate])

  // Native notification handlers
  const handleSendTestReminder = useCallback(async () => {
    const ok = await sendTestNotification(dueTodayOrOverdueCount)
    if (!ok) {
      setBoardError('Notifications require a physical Android device or emulator with permission granted.')
      return
    }
    showToastWithTimeout(
      {
        visible: true,
        message: 'Test reminder scheduled (2s)!',
        actionType: 'info',
      },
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
                {
                  visible: true,
                  message: 'Reminders turned off.',
                  actionType: 'info',
                },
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
      setBoardError(err instanceof Error ? err.message : 'Unable to enable notifications.')
    } finally {
      setIsSubscribing(false)
    }
  }, [isPushEnabled, dueTodayOrOverdueCount, handleSendTestReminder, showToastWithTimeout])

  // CRUD handlers
  const addCard = useCallback(
    async (columnId: string): Promise<boolean> => {
      if (!user) return false

      const cardTitle = (newCardTitlesRef.current[columnId] ?? '').trim()
      if (!cardTitle) return false

      const classification =
        (newCardClassificationsRef.current[columnId] ?? 'Planning').trim() || 'Planning'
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
        setBoardError(error.message)
        return false
      }

      void triggerHaptic('light')
      setColumns((previousColumns) => {
        const next = previousColumns.map((column) =>
          column.id === columnId
            ? column.cards.some((c) => c.id === createdCard.id)
              ? column
              : {
                  ...column,
                  cards: [...column.cards, parseCardMetadata(createdCard)],
                }
            : column,
        )
        columnsRef.current = next
        return next
      })

      setNewCardTitles((previousTitles) => ({
        ...previousTitles,
        [columnId]: '',
      }))
      return true
    },
    [user],
  )

  const deleteCard = useCallback(
    (columnId: string, cardId: string) => {
      if (!user) return
      // Guard against double-tapping delete leaking duplicate timers
      if (pendingDeletesRef.current.has(cardId)) return

      const ownerId = user.id
      const targetColumn = columnsRef.current.find((col) => col.id === columnId)
      const cardIndex = targetColumn?.cards.findIndex((c) => c.id === cardId) ?? -1
      const card = targetColumn?.cards[cardIndex]
      if (!card) return

      void triggerHaptic('light')

      setColumns((previousColumns) => {
        const next = previousColumns.map((column) =>
          column.id === columnId
            ? {
                ...column,
                cards: column.cards.filter((c) => c.id !== cardId),
              }
            : column,
        )
        columnsRef.current = next
        return next
      })

      const timerId = setTimeout(async () => {
        pendingDeletesRef.current.delete(cardId)
        const { error } = await supabase
          .from('cards')
          .delete()
          .eq('id', cardId)
          .eq('owner_id', ownerId)

        if (error) {
          setBoardError(error.message)
          setColumns((prev) => {
            const next = prev.map((col) => {
              if (col.id !== columnId || col.cards.some((c) => c.id === card.id)) return col
              const nextCards = [...col.cards]
              nextCards.splice(Math.min(cardIndex, nextCards.length), 0, card)
              return { ...col, cards: nextCards }
            })
            columnsRef.current = next
            return next
          })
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
    [user, showToastWithTimeout],
  )

  const updateCard = useCallback(
    async (columnId: string, cardId: string, updates: CardUpdateInput) => {
      if (!user) return
      const targetColumn = columnsRef.current.find((col) => col.id === columnId)
      const currentCard = targetColumn?.cards.find((c) => c.id === cardId)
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

      // Apply optimistic update synchronously to columnsRef so rapid sequential edits
      // compose cleanly instead of clobbering each other with stale state.
      setColumns((previousColumns) => {
        const next = previousColumns.map((col) =>
          col.id === columnId
            ? {
                ...col,
                cards: col.cards.map((c) => (c.id === cardId ? updatedCard : c)),
              }
            : col,
        )
        columnsRef.current = next
        return next
      })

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
        .eq('owner_id', user.id)

      if (error) {
        // Revert only the failed fields to preserve unrelated edits
        setColumns((previousColumns) => {
          const next = previousColumns.map((col) =>
            col.id === columnId
              ? {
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
                }
              : col,
          )
          columnsRef.current = next
          return next
        })
        setBoardError(error.message)
        return
      }

      // Idempotent server-side early completion tracking (per card_id in Supabase)
      const wasDone = isCardDone(prevCard)
      const isNowDone = newProgress === 'Done' || newClassification === 'Done'

      if (!wasDone && isNowDone) {
        void triggerHaptic('success')
      }

      if (!wasDone && isNowDone && newDue && !countedEarlyIdsRef.current.has(cardId)) {
        const dueDate = parseLocalDate(newDue)
        if (dueDate && getTodayMidnight().getTime() <= dueDate.getTime()) {
          countedEarlyIdsRef.current.add(cardId)
          const { data: nextCount, error: rpcError } = await supabase.rpc(
            'record_early_completion',
            { p_card_id: cardId },
          )
          if (rpcError) {
            countedEarlyIdsRef.current.delete(cardId)
            setBoardError('Could not update early completion counter right now.')
          } else if (typeof nextCount === 'number') {
            setEarlyCompletionsCount(nextCount)
          }
        }
      }
    },
    [user],
  )

  const updateWipLimit = useCallback(
    async (columnId: string, wipLimit: number | undefined) => {
      if (!user) return
      const prevLimit = columnsRef.current.find((c) => c.id === columnId)?.wipLimit

      setColumns((previousColumns) => {
        const next = previousColumns.map((column) =>
          column.id === columnId ? { ...column, wipLimit } : column,
        )
        columnsRef.current = next
        return next
      })

      const { error } = await supabase
        .from('columns')
        .update({ wip_limit: wipLimit !== undefined ? wipLimit : null })
        .eq('id', columnId)
        .eq('owner_id', user.id)

      if (error) {
        setColumns((previousColumns) => {
          const next = previousColumns.map((column) =>
            column.id === columnId ? { ...column, wipLimit: prevLimit } : column,
          )
          columnsRef.current = next
          return next
        })
        setBoardError(error.message)
      }
    },
    [user],
  )

  const addColumn = useCallback(
    async (titleInput?: string) => {
      if (!user) {
        setBoardError('User session not found. Please sign in.')
        return
      }
      if (!boardId) {
        setBoardError('Kanban board is still loading. Please wait a moment.')
        return
      }
      if (isAddingColumnRef.current) return
      isAddingColumnRef.current = true

      try {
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
          setBoardError(`Database Error: ${error.message}`)
          return
        }

        void triggerHaptic('light')
        setColumns((previousColumns) => {
          if (previousColumns.some((c) => c.id === createdColumn.id)) return previousColumns
          const next = [
            ...previousColumns,
            {
              id: createdColumn.id,
              title: createdColumn.title,
              accent: createdColumn.accent,
              position: createdColumn.position,
              wipLimit: createdColumn.wip_limit ?? undefined,
              cards: [],
            },
          ]
          columnsRef.current = next
          return next
        })

        setNewColumnTitle('')
        setTimeout(() => {
          boardScrollRef.current?.scrollToEnd({ animated: true })
        }, 120)
      } finally {
        isAddingColumnRef.current = false
      }
    },
    [user, boardId],
  )

  const renameColumn = useCallback(
    async (columnId: string, title: string) => {
      if (!user) return
      const prevTitle = columnsRef.current.find((c) => c.id === columnId)?.title

      setColumns((previousColumns) => {
        const next = previousColumns.map((column) =>
          column.id === columnId ? { ...column, title } : column,
        )
        columnsRef.current = next
        return next
      })

      const { error } = await supabase
        .from('columns')
        .update({ title })
        .eq('id', columnId)
        .eq('owner_id', user.id)

      if (error) {
        if (prevTitle !== undefined) {
          setColumns((previousColumns) => {
            const next = previousColumns.map((column) =>
              column.id === columnId ? { ...column, title: prevTitle } : column,
            )
            columnsRef.current = next
            return next
          })
        }
        setBoardError(error.message)
      }
    },
    [user],
  )

  const deleteColumn = useCallback(
    (columnId: string) => {
      if (!user) return
      const col = columnsRef.current.find((c) => c.id === columnId)
      if (!col) return

      const cardWarning =
        col.cards.length > 0
          ? `This will also permanently remove ${col.cards.length} ${col.cards.length === 1 ? 'card' : 'cards'} inside it.`
          : 'This lane is empty.'

      Alert.alert(`Delete "${col.title}"?`, cardWarning, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            const { error } = await supabase
              .from('columns')
              .delete()
              .eq('id', columnId)
              .eq('owner_id', user.id)

            if (error) {
              setBoardError(error.message)
              return
            }

            void triggerHaptic('medium')
            setColumns((previousColumns) => {
              const next = previousColumns.filter((column) => column.id !== columnId)
              columnsRef.current = next
              return next
            })
          },
        },
      ])
    },
    [user],
  )

  const moveCardToColumn = useCallback(
    async (cardId: string, fromColumnId: string, toColumnId: string) => {
      if (!user || !boardId || fromColumnId === toColumnId) return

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
      commitColumns(nextColumns)

      try {
        await updateChangedCardPositions(prevColumns, nextColumns, user.id)
        showToastWithTimeout({
          visible: true,
          message: `Moved to "${targetCol.title}"`,
          actionType: 'move',
          data: { cardId, fromColumnId, fromIndex, toColumnId },
        })
      } catch (err) {
        setBoardError(err instanceof Error ? err.message : 'Unable to save card order.')
        await refetchBoardFromServer(user.id, boardId)
      }
    },
    [user, boardId, commitColumns, refetchBoardFromServer, showToastWithTimeout],
  )

  const reorderCard = useCallback(
    async (cardId: string, columnId: string, direction: 'up' | 'down') => {
      if (!user || !boardId || sortByDueDate) return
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
      commitColumns(nextColumns)

      try {
        await updateChangedCardPositions(prevColumns, nextColumns, user.id)
        showToastWithTimeout({
          visible: true,
          message: 'Card moved.',
          actionType: 'move',
          data: {
            cardId,
            fromColumnId: columnId,
            fromIndex: index,
            toColumnId: columnId,
          },
        })
      } catch (err) {
        setBoardError(err instanceof Error ? err.message : 'Unable to save card order.')
        await refetchBoardFromServer(user.id, boardId)
      }
    },
    [user, boardId, sortByDueDate, commitColumns, refetchBoardFromServer, showToastWithTimeout],
  )

  const handleUndo = useCallback(async () => {
    if (!toast || toast.actionType === 'info') return

    clearToastTimer()

    if (toast.actionType === 'delete') {
      const { card, columnId, position } = toast.data
      const entry = pendingDeletesRef.current.get(card.id)
      if (!entry) {
        // Delete already flushed to DB — don't resurrect a phantom card
        setToast(null)
        return
      }
      clearTimeout(entry.timerId)
      pendingDeletesRef.current.delete(card.id)

      setColumns((prev) => {
        const next = prev.map((col) => {
          if (col.id !== columnId || col.cards.some((c) => c.id === card.id)) return col
          const nextCards = [...col.cards]
          nextCards.splice(Math.min(position, nextCards.length), 0, card)
          return { ...col, cards: nextCards }
        })
        columnsRef.current = next
        return next
      })
    } else if (toast.actionType === 'move' && user && boardId) {
      // Revert ONLY the single moved card so concurrent edits to other cards are preserved
      const { cardId, fromColumnId, fromIndex, toColumnId } = toast.data
      const currentColumns = columnsRef.current
      const currentTargetCol = currentColumns.find((c) => c.id === toColumnId)
      const movedCard = currentTargetCol?.cards.find((c) => c.id === cardId)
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

      commitColumns(revertedColumns)
      try {
        await updateChangedCardPositions(currentColumns, revertedColumns, user.id)
      } catch (err) {
        setBoardError(err instanceof Error ? err.message : 'Unable to revert card order.')
        await refetchBoardFromServer(user.id, boardId)
      }
    }

    setToast(null)
  }, [toast, user, boardId, clearToastTimer, commitColumns, refetchBoardFromServer])

  const handleSignOut = useCallback(async () => {
    clearToastTimer()
    setIsPasswordRecovery(false)
    await flushPendingDeletes()
    // Clear device reminders on sign-out so the next account won't receive stale task counts
    if (isPushEnabled) {
      await cancelAllReminders().catch(() => {})
      setIsPushEnabled(false)
      await AsyncStorage.setItem(NOTIFICATIONS_STORAGE_KEY, 'false').catch(() => {})
    }
    await supabase.auth.signOut()
  }, [clearToastTimer, flushPendingDeletes, isPushEnabled])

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
            Configuration Required
          </Text>
          <Text style={[styles.configErrorBody, { color: theme.textMuted }]}>
            Missing EXPO_PUBLIC_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_ANON_KEY in mobile/.env.local.
            Add those values and restart Expo.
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

            {/* Sort Checkbox (high-contrast check color in dark mode) */}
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
                  onPress={() => setIsHistoryOpen(true)}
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

          {/* Error Banner */}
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
                <Text style={{ fontWeight: '800' }}>Error: </Text>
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
        onSave={(due) => {
          if (duePickerTarget) {
            void updateCard(duePickerTarget.columnId, duePickerTarget.card.id, { due })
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
        columns={visibleColumns}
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
        isLoading={isHistoryLoading}
        onClose={() => setIsHistoryOpen(false)}
      />

      <UserMenuModal
        visible={isMenuOpen}
        theme={theme}
        email={user.email}
        isDarkMode={isDarkMode}
        isPushEnabled={isPushEnabled}
        onToggleTheme={handleToggleTheme}
        onSendTestNotification={() => void handleSendTestReminder()}
        onSignOut={() => void handleSignOut()}
        onClose={() => setIsMenuOpen(false)}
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
