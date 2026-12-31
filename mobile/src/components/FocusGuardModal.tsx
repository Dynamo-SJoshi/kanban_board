import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Alert,
  AppState,
  FlatList,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import AlertTriangle from 'lucide-react-native/icons/alert-triangle'
import CheckCircle2 from 'lucide-react-native/icons/check-circle-2'
import Clock from 'lucide-react-native/icons/clock'
import ExternalLink from 'lucide-react-native/icons/external-link'
import Eye from 'lucide-react-native/icons/eye'
import Minus from 'lucide-react-native/icons/minus'
import Plus from 'lucide-react-native/icons/plus'
import RefreshCw from 'lucide-react-native/icons/refresh-cw'
import RotateCcw from 'lucide-react-native/icons/rotate-ccw'
import ScrollText from 'lucide-react-native/icons/scroll-text'
import Search from 'lucide-react-native/icons/search'
import { SentryGuardIcon } from './SentryGuardIcon'
import ShieldCheck from 'lucide-react-native/icons/shield-check'
import ShieldOff from 'lucide-react-native/icons/shield-off'
import Smartphone from 'lucide-react-native/icons/smartphone'
import Timer from 'lucide-react-native/icons/timer'
import Trash2 from 'lucide-react-native/icons/trash-2'
import X from 'lucide-react-native/icons/x'
import type { Column } from '../types/kanban'
import type { ThemeColors } from '../theme'
import {
  DEFAULT_FOCUS_TIMERS,
  formatTime12h,
  getLockingTasks,
  type ActivePassInfo,
  type BypassLogEntry,
  type FocusGuardConfig,
  type FocusTimers,
  type InstalledAppInfo,
  type PermissionStatus,
  type PermissionTarget,
} from '../lib/focusGuardRules'
import {
  clearLocalBypassLog,
  getActivePass,
  getAppIcon,
  getLocalBypassLog,
  getPermissionStatus,
  isFocusGuardNativeAvailable,
  listInstalledApps,
  openPermissionSettings,
  openTestBlocker,
  type LocalTaskOverrides,
} from '../lib/focusGuard'

type FocusTab = 'status' | 'apps' | 'timers' | 'log'
type AppFilter = 'all' | 'blocked' | 'allowed'

type FocusGuardConfigUpdater =
  | FocusGuardConfig
  | ((prev: FocusGuardConfig) => FocusGuardConfig)

type FocusGuardModalProps = {
  visible: boolean
  theme: ThemeColors
  config: FocusGuardConfig
  columns: Column[]
  localDueTimes: Record<string, string>
  overrides?: LocalTaskOverrides
  onUpdateConfig: (next: FocusGuardConfigUpdater) => void
  onClose: () => void
}

type PermissionChecklistItem = {
  key: keyof PermissionStatus
  target: PermissionTarget
  title: string
  description: string
}

const PERMISSION_ITEMS: PermissionChecklistItem[] = [
  {
    key: 'accessibilityEnabled',
    target: 'accessibility',
    title: 'Accessibility Service',
    description: 'Detects when a blocked app opens (event-driven, no battery polling).',
  },
  {
    key: 'notificationsEnabled',
    target: 'notifications',
    title: 'Notifications',
    description: 'Shows progressive check-ins with +25%, Done, and snooze buttons.',
  },
  {
    key: 'exactAlarmEnabled',
    target: 'exact_alarm',
    title: 'Exact Alarms',
    description: 'Fires lock reminders right on your chosen completion minute.',
  },
  {
    key: 'ignoringBatteryOptimizations',
    target: 'battery',
    title: 'Battery Optimization',
    description: 'Keeps reminders reliable while the phone is idle.',
  },
]

const EMPTY_PERMISSIONS: PermissionStatus = {
  accessibilityEnabled: false,
  usageStatsEnabled: false,
  overlayEnabled: false,
  notificationsEnabled: false,
  exactAlarmEnabled: false,
  ignoringBatteryOptimizations: false,
}

const VIEWABILITY_CONFIG = {
  itemVisiblePercentThreshold: 10,
  minimumViewTime: 60,
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function formatMinutesFromBase(baseHour: number, baseMin: number, deltaMinutes: number): string {
  const total = ((baseHour * 60 + baseMin + deltaMinutes) % 1440 + 1440) % 1440
  const hh = String(Math.floor(total / 60)).padStart(2, '0')
  const mm = String(total % 60).padStart(2, '0')
  return formatTime12h(`${hh}:${mm}`)
}

function formatTimestamp(ms: number): string {
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const datePart = d.toLocaleDateString([], { month: 'short', day: 'numeric' })
  const timePart = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return `${datePart} · ${timePart}`
}

type StepperRowProps = {
  theme: ThemeColors
  label: string
  hint?: string
  value: number
  unit: string
  min: number
  max: number
  step: number
  onChange: (nextValue: number) => void
}

function StepperRow({
  theme,
  label,
  hint,
  value,
  unit,
  min,
  max,
  step,
  onChange,
}: StepperRowProps) {
  const canDec = value > min
  const canInc = value < max

  return (
    <View style={[styles.stepperRow, { borderBottomColor: theme.divider }]}>
      <View style={styles.flexOne}>
        <Text style={[styles.stepperLabel, { color: theme.textTitle }]}>{label}</Text>
        {hint ? (
          <Text style={[styles.stepperHint, { color: theme.textMuted }]}>{hint}</Text>
        ) : null}
      </View>

      <View style={styles.stepperControls}>
        <Pressable
          disabled={!canDec}
          onPress={() => onChange(clamp(value - step, min, max))}
          hitSlop={6}
          accessibilityLabel={`Decrease ${label}`}
          style={[
            styles.stepperBtn,
            {
              backgroundColor: theme.surface,
              borderColor: theme.surfaceBorder,
              opacity: canDec ? 1 : 0.4,
            },
          ]}
        >
          <Minus size={14} color={theme.textTitle} />
        </Pressable>

        <Text style={[styles.stepperValue, { color: theme.textTitle }]}>
          {value}
          {unit}
        </Text>

        <Pressable
          disabled={!canInc}
          onPress={() => onChange(clamp(value + step, min, max))}
          hitSlop={6}
          accessibilityLabel={`Increase ${label}`}
          style={[
            styles.stepperBtn,
            {
              backgroundColor: theme.surface,
              borderColor: theme.surfaceBorder,
              opacity: canInc ? 1 : 0.4,
            },
          ]}
        >
          <Plus size={14} color={theme.textTitle} />
        </Pressable>
      </View>
    </View>
  )
}

type AppRowProps = {
  item: InstalledAppInfo
  isBlocked: boolean
  isAllowed: boolean
  iconUri: string | null | undefined
  cardBg: string
  cardBorder: string
  surfaceBg: string
  theme: ThemeColors
  onSetMode: (app: InstalledAppInfo, mode: 'off' | 'allowed' | 'blocked') => void
}

const AppRow = memo(function AppRow({
  item,
  isBlocked,
  isAllowed,
  iconUri,
  cardBg,
  cardBorder,
  surfaceBg,
  theme,
  onSetMode,
}: AppRowProps) {
  const initial = item.label.trim().charAt(0).toUpperCase() || '?'

  return (
    <View style={[styles.appRow, { backgroundColor: cardBg, borderColor: cardBorder }]}>
      <View style={styles.appRowTop}>
        {iconUri ? (
          <Image source={{ uri: iconUri }} style={styles.appIcon} />
        ) : (
          <View
            style={[
              styles.appIconFallback,
              { backgroundColor: surfaceBg, borderColor: cardBorder },
            ]}
          >
            <Text style={[styles.appIconFallbackText, { color: theme.textMuted }]}>
              {initial}
            </Text>
          </View>
        )}

        <View style={styles.flexOne}>
          <Text numberOfLines={1} style={[styles.appLabel, { color: theme.textTitle }]}>
            {item.label}
          </Text>
          <Text numberOfLines={1} style={[styles.appPkg, { color: theme.textMuted }]}>
            {item.packageName}
          </Text>
          {item.isSystemRecommendedAllowed ? (
            <View
              style={[
                styles.essentialPill,
                {
                  backgroundColor: theme.successSoft,
                  borderColor: theme.successBorder,
                },
              ]}
            >
              <ShieldCheck size={11} color={theme.successText} />
              <Text style={[styles.essentialPillText, { color: theme.successText }]}>
                Recommended to keep allowed
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      <View style={styles.modeRow}>
        {(
          [
            { id: 'off', label: 'Off' },
            { id: 'allowed', label: 'Allowed' },
            { id: 'blocked', label: 'Blocked' },
          ] as const
        ).map((opt) => {
          const active =
            (opt.id === 'blocked' && isBlocked) ||
            (opt.id === 'allowed' && isAllowed) ||
            (opt.id === 'off' && !isBlocked && !isAllowed)
          const activeBg =
            opt.id === 'blocked'
              ? theme.dangerSoft
              : opt.id === 'allowed'
              ? theme.successSoft
              : theme.surfaceMuted
          const activeBorder =
            opt.id === 'blocked'
              ? theme.dangerBorder
              : opt.id === 'allowed'
              ? theme.successBorder
              : cardBorder
          const activeColor =
            opt.id === 'blocked'
              ? theme.dangerText
              : opt.id === 'allowed'
              ? theme.successText
              : theme.textTitle

          return (
            <Pressable
              key={opt.id}
              onPress={() => onSetMode(item, opt.id)}
              style={[
                styles.modeBtn,
                {
                  backgroundColor: active ? activeBg : surfaceBg,
                  borderColor: active ? activeBorder : cardBorder,
                },
              ]}
            >
              <Text
                style={[
                  styles.modeBtnText,
                  { color: active ? activeColor : theme.textMuted },
                ]}
              >
                {opt.label}
              </Text>
            </Pressable>
          )
        })}
      </View>
    </View>
  )
})

export function FocusGuardModal({
  visible,
  theme,
  config,
  columns,
  localDueTimes,
  overrides,
  onUpdateConfig,
  onClose,
}: FocusGuardModalProps) {
  const [activeTab, setActiveTab] = useState<FocusTab>('status')
  const [permissions, setPermissions] = useState<PermissionStatus>(EMPTY_PERMISSIONS)
  const [activePass, setActivePass] = useState<ActivePassInfo | null>(null)
  const [installedApps, setInstalledApps] = useState<InstalledAppInfo[]>([])
  const [isLoadingApps, setIsLoadingApps] = useState(false)
  const [appSearch, setAppSearch] = useState('')
  const [appFilter, setAppFilter] = useState<AppFilter>('all')
  const [bypassLog, setBypassLog] = useState<BypassLogEntry[]>([])
  const [isLoadingLog, setIsLoadingLog] = useState(false)
  const [isRefreshingStatus, setIsRefreshingStatus] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())

  // In-memory lazy 48x48 icons ONLY for visible rows; never persisted to disk.
  const [iconCache, setIconCache] = useState<Record<string, string | null>>({})
  const iconInFlightRef = useRef<Set<string>>(new Set())
  const iconCacheRef = useRef<Record<string, string | null>>({})
  iconCacheRef.current = iconCache

  const isVisibleRef = useRef(visible)
  isVisibleRef.current = visible
  const isMountedRef = useRef(true)
  const isActionBusyRef = useRef(false)

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  // Live 15s tick while modal is open so activeLockCount and pass countdown stay fresh
  useEffect(() => {
    if (!visible) return
    setNowMs(Date.now())
    const interval = setInterval(() => {
      setNowMs(Date.now())
    }, 15_000)
    return () => clearInterval(interval)
  }, [visible])

  const nativeAvailable = isFocusGuardNativeAvailable()

  const refreshStatus = useCallback(async () => {
    if (!nativeAvailable) {
      if (isMountedRef.current && isVisibleRef.current) {
        setPermissions(EMPTY_PERMISSIONS)
        setActivePass(null)
      }
      return
    }
    setIsRefreshingStatus(true)
    try {
      const [perms, pass] = await Promise.all([getPermissionStatus(), getActivePass()])
      if (!isMountedRef.current || !isVisibleRef.current) return
      setPermissions(perms)
      setActivePass(pass)
    } catch {
      // Keep previous status values on transient failure
    } finally {
      if (isMountedRef.current) {
        setIsRefreshingStatus(false)
      }
    }
  }, [nativeAvailable])

  const loadApps = useCallback(async () => {
    if (!nativeAvailable) {
      if (isMountedRef.current) {
        setInstalledApps([])
      }
      return
    }
    setIsLoadingApps(true)
    try {
      const apps = await listInstalledApps()
      if (!isMountedRef.current || !isVisibleRef.current) return
      const sorted = [...apps].sort((a, b) => a.label.localeCompare(b.label))
      setInstalledApps(sorted)
    } catch {
      if (isMountedRef.current && isVisibleRef.current) {
        setInstalledApps([])
      }
    } finally {
      if (isMountedRef.current) {
        setIsLoadingApps(false)
      }
    }
  }, [nativeAvailable])

  const loadLog = useCallback(async () => {
    if (!nativeAvailable) {
      if (isMountedRef.current) {
        setBypassLog([])
      }
      return
    }
    setIsLoadingLog(true)
    try {
      const entries = await getLocalBypassLog()
      if (!isMountedRef.current || !isVisibleRef.current) return
      setBypassLog(entries)
    } catch {
      if (isMountedRef.current && isVisibleRef.current) {
        setBypassLog([])
      }
    } finally {
      if (isMountedRef.current) {
        setIsLoadingLog(false)
      }
    }
  }, [nativeAvailable])

  useEffect(() => {
    if (!visible) return
    void refreshStatus()
    void loadLog()
    if (installedApps.length === 0 && nativeAvailable) {
      void loadApps()
    }
  }, [visible, nativeAvailable, refreshStatus, loadLog, loadApps, installedApps.length])

  // Refresh permissions whenever user returns from Android Settings
  useEffect(() => {
    if (!visible || !nativeAvailable) return
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void refreshStatus()
        void loadLog()
      }
    })
    return () => sub.remove()
  }, [visible, nativeAvailable, refreshStatus, loadLog])

  // Release in-memory icons when modal closes to keep RAM footprint tiny
  useEffect(() => {
    if (!visible && Object.keys(iconCacheRef.current).length > 0) {
      setIconCache({})
      iconInFlightRef.current.clear()
    }
  }, [visible])

  const loadVisibleIcon = useCallback(
    (packageName: string) => {
      if (!nativeAvailable || !isVisibleRef.current || !isMountedRef.current) return
      if (packageName in iconCacheRef.current) return
      if (iconInFlightRef.current.has(packageName)) return
      iconInFlightRef.current.add(packageName)

      void getAppIcon(packageName)
        .then((uri) => {
          if (!isMountedRef.current || !isVisibleRef.current) return
          setIconCache((prev) => ({ ...prev, [packageName]: uri ?? null }))
        })
        .catch(() => {
          if (!isMountedRef.current || !isVisibleRef.current) return
          setIconCache((prev) => ({ ...prev, [packageName]: null }))
        })
        .finally(() => {
          iconInFlightRef.current.delete(packageName)
        })
    },
    [nativeAvailable],
  )

  const loadVisibleIconRef = useRef(loadVisibleIcon)
  loadVisibleIconRef.current = loadVisibleIcon

  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: ReadonlyArray<{ item?: InstalledAppInfo | null }> }) => {
      for (const token of viewableItems) {
        if (token.item?.packageName) {
          loadVisibleIconRef.current(token.item.packageName)
        }
      }
    },
  ).current

  const blockedSet = useMemo(() => new Set(config.blockedPackages), [config.blockedPackages])
  const allowedSet = useMemo(() => new Set(config.allowedPackages), [config.allowedPackages])

  const activeLockCount = useMemo(() => {
    const tasks = columns.flatMap((col) =>
      col.cards
        .filter((card) => Boolean(card.due && localDueTimes[card.id]))
        .map((card) => ({
          id: card.id,
          title: card.title,
          columnTitle: col.title,
          dueDate: card.due as string,
          dueTime: localDueTimes[card.id],
          progress: card.progress ?? 'Yet to be started',
          description: card.description,
          classification: card.classification,
          snoozedUntilMs: overrides?.snoozes[card.id],
          cancelledLocally: overrides?.cancelled[card.id] === true,
        })),
    )
    return getLockingTasks(tasks, nowMs, config.timers).length
  }, [columns, localDueTimes, overrides, config.timers, nowMs])

  const filteredApps = useMemo(() => {
    const query = appSearch.trim().toLowerCase()
    const baseList: InstalledAppInfo[] =
      installedApps.length > 0
        ? installedApps
        : Array.from(new Set([...config.blockedPackages, ...config.allowedPackages])).map(
            (pkg) => ({
              packageName: pkg,
              label: pkg,
              isSystemRecommendedAllowed: false,
              category: 'app' as const,
            }),
          )

    return baseList.filter((app) => {
      if (appFilter === 'blocked' && !blockedSet.has(app.packageName)) return false
      if (appFilter === 'allowed' && !allowedSet.has(app.packageName)) return false
      if (!query) return true
      return (
        app.label.toLowerCase().includes(query) ||
        app.packageName.toLowerCase().includes(query)
      )
    })
  }, [
    installedApps,
    config.blockedPackages,
    config.allowedPackages,
    appFilter,
    appSearch,
    blockedSet,
    allowedSet,
  ])

  const setAppMode = useCallback(
    (app: InstalledAppInfo, mode: 'off' | 'allowed' | 'blocked') => {
      const applyChange = () => {
        onUpdateConfig((prev) => {
          const nextBlocked = prev.blockedPackages.filter((p) => p !== app.packageName)
          const nextAllowed = prev.allowedPackages.filter((p) => p !== app.packageName)

          if (mode === 'blocked') {
            nextBlocked.push(app.packageName)
          } else if (mode === 'allowed') {
            nextAllowed.push(app.packageName)
          }

          return {
            ...prev,
            blockedPackages: nextBlocked,
            allowedPackages: nextAllowed,
          }
        })
      }

      if (mode === 'blocked' && app.isSystemRecommendedAllowed && !blockedSet.has(app.packageName)) {
        Alert.alert(
          'Essential system app',
          `"${app.label}" is recommended to stay allowed (calls, messages, alarms, payments, or settings). Blocking it could interfere with urgent access. Are you sure you want to block it?`,
          [
            { text: 'Keep allowed', style: 'cancel' },
            { text: 'Block anyway', style: 'destructive', onPress: applyChange },
          ],
        )
        return
      }

      applyChange()
    },
    [onUpdateConfig, blockedSet],
  )

  const updateTimer = useCallback(
    <K extends keyof FocusTimers>(key: K, value: FocusTimers[K]) => {
      onUpdateConfig((prev) => ({
        ...prev,
        timers: {
          ...prev.timers,
          [key]: value,
        },
      }))
    },
    [onUpdateConfig],
  )

  const handleOpenSettings = useCallback(
    async (target: PermissionTarget) => {
      if (isActionBusyRef.current) return
      isActionBusyRef.current = true
      try {
        if (!nativeAvailable) {
          Alert.alert(
            'Android build required',
            'App blocking settings are available in the installed Android .apk build.',
          )
          return
        }
        const ok = await openPermissionSettings(target)
        if (!ok) {
          Alert.alert(
            'Could not open settings',
            'Please open your phone Settings app manually to grant this permission.',
          )
        }
      } finally {
        isActionBusyRef.current = false
      }
    },
    [nativeAvailable],
  )

  const handlePreviewBlocker = useCallback(async () => {
    if (isActionBusyRef.current) return
    isActionBusyRef.current = true
    try {
      if (!nativeAvailable) {
        Alert.alert(
          'Android build required',
          'Previewing the lock screen requires the installed Android .apk build.',
        )
        return
      }
      const ok = await openTestBlocker()
      if (!ok) {
        Alert.alert(
          'Preview unavailable',
          'Could not launch the lock screen preview on this device right now.',
        )
      }
    } finally {
      isActionBusyRef.current = false
    }
  }, [nativeAvailable])

  const handleClearLog = useCallback(() => {
    if (bypassLog.length === 0) return
    Alert.alert(
      'Clear bypass log?',
      'This removes local Break Glass history stored on this phone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear Log',
          style: 'destructive',
          onPress: () => {
            void clearLocalBypassLog().then(() => setBypassLog([]))
          },
        },
      ],
    )
  }, [bypassLog.length])

  // Solid opaque surfaces prevent Android elevation shadow bleed
  const screenBg = theme.isDark ? '#020617' : '#f1f5f9'
  const cardBg = theme.isDark ? '#0f172a' : '#ffffff'
  const cardBorder = theme.isDark ? '#1e293b' : '#cbd5e1'
  const surfaceBg = theme.isDark ? '#1e293b' : '#f8fafc'

  const grantedCount = PERMISSION_ITEMS.filter((item) => permissions[item.key]).length
  const activePassValid = activePass !== null && activePass.expiresAtMs > nowMs
  const activePassMinutesLeft = activePassValid
    ? Math.max(1, Math.ceil((activePass.expiresAtMs - nowMs) / 60_000))
    : 0

  const isDeadlinePreset = config.timers.lockOffsetMinutes === 0
  const isEarlyPreset = config.timers.lockOffsetMinutes === 20

  // Sample 4:00 PM preview times
  const lockOffset = config.timers.lockOffsetMinutes
  const lockTimePreview = formatMinutesFromBase(16, 0, -lockOffset)
  const warn1Preview = formatMinutesFromBase(
    16,
    0,
    -lockOffset - config.timers.warningCount * config.timers.warningIntervalMinutes,
  )
  const warn2Preview = formatMinutesFromBase(
    16,
    0,
    -lockOffset - config.timers.warningIntervalMinutes,
  )

  const renderAppRow = useCallback(
    ({ item }: { item: InstalledAppInfo }) => (
      <AppRow
        item={item}
        isBlocked={blockedSet.has(item.packageName)}
        isAllowed={allowedSet.has(item.packageName)}
        iconUri={iconCache[item.packageName]}
        cardBg={cardBg}
        cardBorder={cardBorder}
        surfaceBg={surfaceBg}
        theme={theme}
        onSetMode={setAppMode}
      />
    ),
    [blockedSet, allowedSet, iconCache, cardBg, cardBorder, surfaceBg, theme, setAppMode],
  )

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView
        edges={['top', 'bottom']}
        style={[styles.safe, { backgroundColor: screenBg }]}
      >
        {/* Modal Header */}
        <View
          style={[
            styles.header,
            { backgroundColor: cardBg, borderBottomColor: cardBorder },
          ]}
        >
          <View style={styles.headerTitleWrap}>
            <View
              style={[
                styles.headerIconBox,
                {
                  backgroundColor: config.enabled ? theme.accentSoft : surfaceBg,
                  borderColor: config.enabled ? theme.accent : cardBorder,
                },
              ]}
            >
              <SentryGuardIcon size={18} color={config.enabled ? theme.accent : theme.textMuted} />
            </View>
            <View>
              <Text style={[styles.headerTitle, { color: theme.textTitle }]}>
                Sentry
              </Text>
              <Text style={[styles.headerSubtitle, { color: theme.textMuted }]}>
                {config.enabled
                  ? `${config.blockedPackages.length} blocked · On this phone only`
                  : 'Off · On this phone only'}
              </Text>
            </View>
          </View>

          <Pressable
            onPress={onClose}
            hitSlop={8}
            accessibilityLabel="Close Sentry"
            style={[styles.closeBtn, { backgroundColor: surfaceBg, borderColor: cardBorder }]}
          >
            <X size={18} color={theme.textTitle} />
          </Pressable>
        </View>

        {/* 4 Compact Tabs */}
        <View
          style={[
            styles.tabsBar,
            { backgroundColor: cardBg, borderBottomColor: cardBorder },
          ]}
        >
          {(
            [
              { id: 'status', label: 'Status', icon: ShieldCheck },
              { id: 'apps', label: 'Apps', icon: Smartphone },
              { id: 'timers', label: 'Timers', icon: Timer },
              { id: 'log', label: 'Log', icon: ScrollText },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id
            const Icon = tab.icon
            return (
              <Pressable
                key={tab.id}
                onPress={() => {
                  setActiveTab(tab.id)
                  if (tab.id === 'log') void loadLog()
                  if (tab.id === 'status') void refreshStatus()
                }}
                style={[
                  styles.tabBtn,
                  {
                    backgroundColor: active ? theme.accentSoft : 'transparent',
                    borderColor: active ? theme.accent : 'transparent',
                  },
                ]}
              >
                <Icon size={14} color={active ? theme.accentText : theme.textMuted} />
                <Text
                  style={[
                    styles.tabLabel,
                    { color: active ? theme.accentText : theme.textMuted },
                  ]}
                >
                  {tab.label}
                </Text>
              </Pressable>
            )
          })}
        </View>

        {/* TAB 1: STATUS */}
        {activeTab === 'status' ? (
          <ScrollView
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            {!nativeAvailable ? (
              <View
                style={[
                  styles.noticeCard,
                  {
                    backgroundColor: theme.warningSoft,
                    borderColor: theme.warningBorder,
                  },
                ]}
              >
                <AlertTriangle size={18} color={theme.warningText} />
                <Text style={[styles.noticeText, { color: theme.warningText }]}>
                  App blocking needs the Android .apk build — your lists and timer settings still
                  save right here.
                </Text>
              </View>
            ) : null}

            {/* Master Enable / Disable */}
            <View style={[styles.card, { backgroundColor: cardBg, borderColor: cardBorder }]}>
              <View style={styles.masterRow}>
                <View style={styles.flexOne}>
                  <Text style={[styles.cardTitle, { color: theme.textTitle }]}>
                    Enable Sentry
                  </Text>
                  <Text style={[styles.cardBody, { color: theme.textMuted }]}>
                    Blocks only the apps you pick when an incomplete task with a completion time
                    reaches its lock moment.
                  </Text>
                </View>
                <Switch
                  value={config.enabled}
                  onValueChange={(nextEnabled) =>
                    onUpdateConfig((prev) => ({ ...prev, enabled: nextEnabled }))
                  }
                  trackColor={{
                    false: theme.isDark ? '#334155' : '#cbd5e1',
                    true: theme.accent,
                  }}
                  thumbColor="#ffffff"
                />
              </View>

              <View style={[styles.statsRow, { borderTopColor: theme.divider }]}>
                <View style={[styles.statBox, { backgroundColor: surfaceBg, borderColor: cardBorder }]}>
                  <Text style={[styles.statNum, { color: theme.textTitle }]}>
                    {activeLockCount}
                  </Text>
                  <Text style={[styles.statLabel, { color: theme.textMuted }]}>
                    Active locks
                  </Text>
                </View>
                <View style={[styles.statBox, { backgroundColor: surfaceBg, borderColor: cardBorder }]}>
                  <Text style={[styles.statNum, { color: theme.dangerText }]}>
                    {config.blockedPackages.length}
                  </Text>
                  <Text style={[styles.statLabel, { color: theme.textMuted }]}>
                    Blocked
                  </Text>
                </View>
                <View style={[styles.statBox, { backgroundColor: surfaceBg, borderColor: cardBorder }]}>
                  <Text style={[styles.statNum, { color: theme.successText }]}>
                    {config.allowedPackages.length}
                  </Text>
                  <Text style={[styles.statLabel, { color: theme.textMuted }]}>
                    Allowed
                  </Text>
                </View>
              </View>
            </View>

            {/* Active Break Glass Pass Banner */}
            {activePassValid && activePass ? (
              <View
                style={[
                  styles.card,
                  {
                    backgroundColor: theme.accentSoft,
                    borderColor: theme.accent,
                  },
                ]}
              >
                <View style={styles.inlineRow}>
                  <Clock size={16} color={theme.accentText} />
                  <Text style={[styles.cardTitle, { color: theme.accentText }]}>
                    Break Glass pass active ({activePassMinutesLeft}m left)
                  </Text>
                </View>
                <Text style={[styles.cardBody, { color: theme.textMain }]}>
                  {[activePass.appLabel || activePass.packageName, activePass.reason]
                    .filter(Boolean)
                    .join(' · ') || 'Urgent pass'}
                </Text>
              </View>
            ) : null}

            {/* Permission Checklist */}
            <View style={[styles.card, { backgroundColor: cardBg, borderColor: cardBorder }]}>
              <View style={styles.cardHeaderRow}>
                <View>
                  <Text style={[styles.cardTitle, { color: theme.textTitle }]}>
                    Permission Checklist
                  </Text>
                  <Text style={[styles.cardSubtitle, { color: theme.textMuted }]}>
                    {nativeAvailable
                      ? `${grantedCount} of ${PERMISSION_ITEMS.length} ready`
                      : 'Checked automatically on Android .apk'}
                  </Text>
                </View>
                <Pressable
                  onPress={() => void refreshStatus()}
                  disabled={isRefreshingStatus}
                  style={[styles.refreshBtn, { backgroundColor: surfaceBg, borderColor: cardBorder }]}
                >
                  {isRefreshingStatus ? (
                    <ActivityIndicator size="small" color={theme.accent} />
                  ) : (
                    <RefreshCw size={14} color={theme.textTitle} />
                  )}
                </Pressable>
              </View>

              {PERMISSION_ITEMS.map((item, idx) => {
                const granted = permissions[item.key]
                return (
                  <View
                    key={item.key}
                    style={[
                      styles.permRow,
                      idx < PERMISSION_ITEMS.length - 1 && {
                        borderBottomWidth: 1,
                        borderBottomColor: theme.divider,
                      },
                    ]}
                  >
                    <View style={styles.flexOne}>
                      <View style={styles.permTitleLine}>
                        <Text style={[styles.permTitle, { color: theme.textTitle }]}>
                          {item.title}
                        </Text>
                        <View
                          style={[
                            styles.permPill,
                            {
                              backgroundColor: granted ? theme.successSoft : theme.warningSoft,
                              borderColor: granted ? theme.successBorder : theme.warningBorder,
                            },
                          ]}
                        >
                          <Text
                            style={[
                              styles.permPillText,
                              { color: granted ? theme.successText : theme.warningText },
                            ]}
                          >
                            {granted ? 'Granted' : 'Missing'}
                          </Text>
                        </View>
                      </View>
                      <Text style={[styles.permDesc, { color: theme.textMuted }]}>
                        {item.description}
                      </Text>
                    </View>

                    <Pressable
                      onPress={() => void handleOpenSettings(item.target)}
                      style={[
                        styles.settingsBtn,
                        { backgroundColor: surfaceBg, borderColor: cardBorder },
                      ]}
                    >
                      <Text style={[styles.settingsBtnText, { color: theme.textTitle }]}>
                        Settings
                      </Text>
                    </Pressable>
                  </View>
                )
              })}
            </View>

            {/* Android 13+ Restricted Settings Helper */}
            <View
              style={[
                styles.card,
                {
                  backgroundColor: theme.isDark ? '#111d2e' : '#f0f9ff',
                  borderColor: theme.isDark ? '#1e3a5f' : '#bae6fd',
                },
              ]}
            >
              <Text style={[styles.cardTitle, { color: theme.accentText }]}>
                Android 13+ Accessibility locked?
              </Text>
              <Text style={[styles.cardBody, { color: theme.textMain }]}>
                If Android greys out Accessibility, open App Info → ⋮ → Allow restricted
                settings, then return and turn on Northstar Sentry.
              </Text>
              <Pressable
                onPress={() => void handleOpenSettings('app_details')}
                style={[
                  styles.helperBtn,
                  { backgroundColor: cardBg, borderColor: theme.accent },
                ]}
              >
                <ExternalLink size={14} color={theme.accentText} />
                <Text style={[styles.helperBtnText, { color: theme.accentText }]}>
                  Open App Info
                </Text>
              </Pressable>
            </View>

            {/* Preview Lock Screen */}
            <Pressable
              onPress={() => void handlePreviewBlocker()}
              style={[
                styles.primaryActionBtn,
                { backgroundColor: theme.primaryBtnBg },
              ]}
            >
              <Eye size={16} color={theme.primaryBtnText} />
              <Text style={[styles.primaryActionText, { color: theme.primaryBtnText }]}>
                Preview Lock Screen
              </Text>
            </Pressable>
          </ScrollView>
        ) : null}

        {/* TAB 2: APPS */}
        {activeTab === 'apps' ? (
          <View style={styles.flexOne}>
            <View style={[styles.appsControls, { backgroundColor: cardBg, borderBottomColor: cardBorder }]}>
              <View
                style={[
                  styles.searchBox,
                  { backgroundColor: surfaceBg, borderColor: cardBorder },
                ]}
              >
                <Search size={16} color={theme.textSubtle} />
                <TextInput
                  value={appSearch}
                  onChangeText={setAppSearch}
                  placeholder="Search installed apps..."
                  placeholderTextColor={theme.textSubtle}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[styles.searchInput, { color: theme.textTitle }]}
                />
                {appSearch ? (
                  <Pressable onPress={() => setAppSearch('')} hitSlop={8}>
                    <X size={15} color={theme.textSubtle} />
                  </Pressable>
                ) : null}
              </View>

              <View style={styles.filterPillsRow}>
                {(
                  [
                    { id: 'all', label: `All (${installedApps.length})` },
                    { id: 'blocked', label: `Blocked (${config.blockedPackages.length})` },
                    { id: 'allowed', label: `Allowed (${config.allowedPackages.length})` },
                  ] as const
                ).map((pill) => {
                  const active = appFilter === pill.id
                  return (
                    <Pressable
                      key={pill.id}
                      onPress={() => setAppFilter(pill.id)}
                      style={[
                        styles.filterPill,
                        {
                          backgroundColor: active ? theme.accentSoft : surfaceBg,
                          borderColor: active ? theme.accent : cardBorder,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.filterPillText,
                          { color: active ? theme.accentText : theme.textMuted },
                        ]}
                      >
                        {pill.label}
                      </Text>
                    </Pressable>
                  )
                })}
              </View>

              {config.blockedPackages.length === 0 ? (
                <View
                  style={[
                    styles.emptyHintBanner,
                    { backgroundColor: surfaceBg, borderColor: cardBorder },
                  ]}
                >
                  <ShieldOff size={15} color={theme.textMuted} />
                  <Text style={[styles.emptyHintText, { color: theme.textMuted }]}>
                    No apps blocked yet. Nothing is ever blocked unless you add it here.
                  </Text>
                </View>
              ) : null}
            </View>

            {isLoadingApps ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="small" color={theme.accent} />
                <Text style={[styles.emptyText, { color: theme.textMuted }]}>
                  Loading apps...
                </Text>
              </View>
            ) : !nativeAvailable && filteredApps.length === 0 ? (
              <View style={styles.centerBox}>
                <Smartphone size={28} color={theme.textSubtle} />
                <Text style={[styles.emptyTitle, { color: theme.textTitle }]}>
                  Install the Android .apk to pick apps
                </Text>
                <Text style={[styles.emptyText, { color: theme.textMuted }]}>
                  App blocking needs the Android .apk build — your lists and timer settings still
                  save right here.
                </Text>
              </View>
            ) : filteredApps.length === 0 ? (
              <View style={styles.centerBox}>
                <CheckCircle2 size={28} color={theme.textSubtle} />
                <Text style={[styles.emptyText, { color: theme.textMuted }]}>
                  {appFilter === 'blocked'
                    ? 'No apps blocked yet. Nothing is ever blocked unless you add it here.'
                    : 'No matching apps found.'}
                </Text>
              </View>
            ) : (
              <FlatList
                data={filteredApps}
                keyExtractor={(item) => item.packageName}
                renderItem={renderAppRow}
                contentContainerStyle={styles.appsList}
                keyboardShouldPersistTaps="handled"
                initialNumToRender={12}
                maxToRenderPerBatch={10}
                windowSize={7}
                viewabilityConfig={VIEWABILITY_CONFIG}
                onViewableItemsChanged={onViewableItemsChanged}
              />
            )}
          </View>
        ) : null}

        {/* TAB 3: TIMERS */}
        {activeTab === 'timers' ? (
          <ScrollView
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator={false}
          >
            <View
              style={[
                styles.noticeCard,
                { backgroundColor: cardBg, borderColor: cardBorder },
              ]}
            >
              <Clock size={16} color={theme.accent} />
              <Text style={[styles.noticeText, { color: theme.textMuted }]}>
                Stored only on this phone — never uploaded to your account.
              </Text>
            </View>

            {/* Presets */}
            <View style={[styles.card, { backgroundColor: cardBg, borderColor: cardBorder }]}>
              <Text style={[styles.cardTitle, { color: theme.textTitle }]}>Timing presets</Text>
              <View style={styles.presetsRow}>
                <Pressable
                  onPress={() => updateTimer('lockOffsetMinutes', 0)}
                  style={[
                    styles.presetBtn,
                    {
                      backgroundColor: isDeadlinePreset ? theme.accentSoft : surfaceBg,
                      borderColor: isDeadlinePreset ? theme.accent : cardBorder,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.presetTitle,
                      { color: isDeadlinePreset ? theme.accentText : theme.textTitle },
                    ]}
                  >
                    Deadline-Aligned
                  </Text>
                  <Text style={[styles.presetDesc, { color: theme.textMuted }]}>
                    Lock right at due time (e.g. remind 3:50 & 3:55, lock 4:00)
                  </Text>
                </Pressable>

                <Pressable
                  onPress={() => updateTimer('lockOffsetMinutes', 20)}
                  style={[
                    styles.presetBtn,
                    {
                      backgroundColor: isEarlyPreset ? theme.accentSoft : surfaceBg,
                      borderColor: isEarlyPreset ? theme.accent : cardBorder,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.presetTitle,
                      { color: isEarlyPreset ? theme.accentText : theme.textTitle },
                    ]}
                  >
                    Early-Warning
                  </Text>
                  <Text style={[styles.presetDesc, { color: theme.textMuted }]}>
                    Lock 20m early (e.g. remind 3:30 & 3:35, lock 3:40)
                  </Text>
                </Pressable>
              </View>

              <View style={[styles.previewBox, { backgroundColor: surfaceBg, borderColor: cardBorder }]}>
                <Text style={[styles.previewLabel, { color: theme.textMuted }]}>
                  EXAMPLE FOR A 4:00 PM TASK
                </Text>
                <Text style={[styles.previewText, { color: theme.textTitle }]}>
                  Warnings: {config.timers.warningCount === 1 ? warn2Preview : `${warn1Preview} … ${warn2Preview}`} · Lock: {lockTimePreview}
                </Text>
              </View>
            </View>

            {/* Stepper Controls */}
            <View style={[styles.card, { backgroundColor: cardBg, borderColor: cardBorder }]}>
              <Text style={[styles.cardTitle, { color: theme.textTitle, marginBottom: 4 }]}>
                Custom intervals
              </Text>

              <StepperRow
                theme={theme}
                label="Lock offset before due"
                hint="0m locks right on deadline"
                value={config.timers.lockOffsetMinutes}
                unit="m"
                min={0}
                max={60}
                step={5}
                onChange={(v) => updateTimer('lockOffsetMinutes', v)}
              />
              <StepperRow
                theme={theme}
                label="Early silent check-in"
                hint="Quiet reminder before lock"
                value={config.timers.earlyCheckInMinutes}
                unit="m"
                min={15}
                max={180}
                step={15}
                onChange={(v) => updateTimer('earlyCheckInMinutes', v)}
              />
              <StepperRow
                theme={theme}
                label="Mid gentle nudge"
                hint="Progress-aware reminder"
                value={config.timers.midCheckInMinutes}
                unit="m"
                min={10}
                max={90}
                step={5}
                onChange={(v) => updateTimer('midCheckInMinutes', v)}
              />
              <StepperRow
                theme={theme}
                label="Warning reminders"
                hint="High-priority alerts before lock"
                value={config.timers.warningCount}
                unit="×"
                min={1}
                max={4}
                step={1}
                onChange={(v) => updateTimer('warningCount', v)}
              />
              <StepperRow
                theme={theme}
                label="Warning interval"
                hint="Spacing between warnings"
                value={config.timers.warningIntervalMinutes}
                unit="m"
                min={2}
                max={15}
                step={1}
                onChange={(v) => updateTimer('warningIntervalMinutes', v)}
              />
              <StepperRow
                theme={theme}
                label="Snooze (+m)"
                hint="Notification snooze button"
                value={config.timers.snoozeMinutes}
                unit="m"
                min={5}
                max={60}
                step={5}
                onChange={(v) => updateTimer('snoozeMinutes', v)}
              />
              <StepperRow
                theme={theme}
                label="Break Glass cooldown"
                hint="Wait time before bypass options"
                value={config.timers.breakGlassCooldownSeconds}
                unit="s"
                min={15}
                max={180}
                step={15}
                onChange={(v) => updateTimer('breakGlassCooldownSeconds', v)}
              />
              <StepperRow
                theme={theme}
                label="Urgent pass duration"
                hint="Temporary access length"
                value={config.timers.urgentPassMinutes}
                unit="m"
                min={5}
                max={30}
                step={5}
                onChange={(v) => updateTimer('urgentPassMinutes', v)}
              />
              <StepperRow
                theme={theme}
                label="Max urgent passes / day"
                hint="Extra wait applies beyond limit"
                value={config.timers.maxUrgentPassesPerDay}
                unit="/d"
                min={1}
                max={5}
                step={1}
                onChange={(v) => updateTimer('maxUrgentPassesPerDay', v)}
              />
            </View>

            <Pressable
              onPress={() =>
                onUpdateConfig((prev) => ({
                  ...prev,
                  timers: { ...DEFAULT_FOCUS_TIMERS },
                }))
              }
              style={[
                styles.secondaryActionBtn,
                { backgroundColor: cardBg, borderColor: cardBorder },
              ]}
            >
              <RotateCcw size={15} color={theme.textMuted} />
              <Text style={[styles.secondaryActionText, { color: theme.textMuted }]}>
                Reset timers to defaults
              </Text>
            </Pressable>
          </ScrollView>
        ) : null}

        {/* TAB 4: LOG */}
        {activeTab === 'log' ? (
          <View style={styles.flexOne}>
            <View
              style={[
                styles.logHeaderBar,
                { backgroundColor: cardBg, borderBottomColor: cardBorder },
              ]}
            >
              <Text style={[styles.logCountText, { color: theme.textMuted }]}>
                {bypassLog.length} {bypassLog.length === 1 ? 'entry' : 'entries'} · Stored locally
              </Text>
              <Pressable
                onPress={handleClearLog}
                disabled={bypassLog.length === 0}
                style={[
                  styles.clearLogBtn,
                  {
                    backgroundColor: surfaceBg,
                    borderColor: cardBorder,
                    opacity: bypassLog.length > 0 ? 1 : 0.45,
                  },
                ]}
              >
                <Trash2 size={13} color={theme.dangerText} />
                <Text style={[styles.clearLogText, { color: theme.dangerText }]}>
                  Clear Log
                </Text>
              </Pressable>
            </View>

            {isLoadingLog ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="small" color={theme.accent} />
                <Text style={[styles.emptyText, { color: theme.textMuted }]}>
                  Loading local log...
                </Text>
              </View>
            ) : bypassLog.length === 0 ? (
              <View style={styles.centerBox}>
                <ScrollText size={28} color={theme.textSubtle} />
                <Text style={[styles.emptyTitle, { color: theme.textTitle }]}>
                  No bypass history yet
                </Text>
                <Text style={[styles.emptyText, { color: theme.textMuted }]}>
                  Any Break Glass overrides are recorded only on this phone.
                </Text>
              </View>
            ) : (
              <ScrollView
                contentContainerStyle={styles.scrollContent}
                showsVerticalScrollIndicator={false}
              >
                {bypassLog.map((entry) => {
                  const badgeBg =
                    entry.action === 'urgent_pass'
                      ? theme.dangerSoft
                      : entry.action === 'cancel'
                      ? theme.warningSoft
                      : theme.accentSoft
                  const badgeBorder =
                    entry.action === 'urgent_pass'
                      ? theme.dangerBorder
                      : entry.action === 'cancel'
                      ? theme.warningBorder
                      : theme.accent
                  const badgeText =
                    entry.action === 'urgent_pass'
                      ? theme.dangerText
                      : entry.action === 'cancel'
                      ? theme.warningText
                      : theme.accentText
                  const actionLabel =
                    entry.action === 'urgent_pass'
                      ? 'URGENT PASS'
                      : entry.action === 'cancel'
                      ? 'CANCELLED'
                      : 'POSTPONED'

                  return (
                    <View
                      key={entry.id}
                      style={[
                        styles.logCard,
                        { backgroundColor: cardBg, borderColor: cardBorder },
                      ]}
                    >
                      <View style={styles.logTopRow}>
                        <View
                          style={[
                            styles.logBadge,
                            { backgroundColor: badgeBg, borderColor: badgeBorder },
                          ]}
                        >
                          <Text style={[styles.logBadgeText, { color: badgeText }]}>
                            {actionLabel}
                          </Text>
                        </View>
                        {entry.durationMinutes ? (
                          <Text style={[styles.logDuration, { color: theme.textMuted }]}>
                            {entry.durationMinutes} min
                          </Text>
                        ) : null}
                      </View>

                      <Text style={[styles.logAppLabel, { color: theme.textTitle }]}>
                        {entry.appLabel || entry.packageName}
                      </Text>
                      <Text style={[styles.logReason, { color: theme.textMain }]}>
                        Reason: {entry.reason}
                      </Text>
                      {entry.taskTitle ? (
                        <Text style={[styles.logMeta, { color: theme.textMuted }]}>
                          Task: {entry.taskTitle}
                        </Text>
                      ) : null}
                      <Text style={[styles.logTime, { color: theme.textSubtle }]}>
                        {formatTimestamp(entry.timestampMs)}
                      </Text>
                    </View>
                  )
                })}
              </ScrollView>
            )}
          </View>
        ) : null}
      </SafeAreaView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flexOne: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 1,
    gap: 12,
  },
  headerTitleWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  headerIconBox: {
    width: 38,
    height: 38,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  headerSubtitle: {
    fontSize: 12,
    marginTop: 1,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabsBar: {
    flexDirection: 'row',
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 6,
    borderBottomWidth: 1,
  },
  tabBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  tabLabel: {
    fontSize: 12,
    fontWeight: '700',
  },
  scrollContent: {
    padding: 14,
    gap: 12,
    paddingBottom: 28,
  },
  noticeCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  noticeText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    lineHeight: 17,
  },
  card: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  cardTitle: {
    fontSize: 15,
    fontWeight: '700',
  },
  cardSubtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  cardBody: {
    fontSize: 13,
    lineHeight: 19,
  },
  masterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  statsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingTop: 10,
    borderTopWidth: 1,
  },
  statBox: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 10,
    alignItems: 'center',
  },
  statNum: {
    fontSize: 18,
    fontWeight: '800',
  },
  statLabel: {
    fontSize: 11,
    fontWeight: '600',
    marginTop: 2,
  },
  inlineRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  refreshBtn: {
    width: 34,
    height: 34,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  permRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
  },
  permTitleLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  permTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  permPill: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 1,
  },
  permPillText: {
    fontSize: 10,
    fontWeight: '700',
  },
  permDesc: {
    fontSize: 12,
    marginTop: 2,
    lineHeight: 16,
  },
  settingsBtn: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  settingsBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  helperBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 9,
    marginTop: 2,
  },
  helperBtnText: {
    fontSize: 13,
    fontWeight: '700',
  },
  primaryActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    borderRadius: 14,
    paddingVertical: 13,
  },
  primaryActionText: {
    fontSize: 14,
    fontWeight: '700',
  },
  secondaryActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 14,
    borderWidth: 1,
    paddingVertical: 12,
  },
  secondaryActionText: {
    fontSize: 13,
    fontWeight: '700',
  },
  appsControls: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 8,
    borderBottomWidth: 1,
  },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 11,
    minHeight: 40,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 6,
  },
  filterPillsRow: {
    flexDirection: 'row',
    gap: 6,
  },
  filterPill: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 7,
    alignItems: 'center',
  },
  filterPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  emptyHintBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  emptyHintText: {
    flex: 1,
    fontSize: 12,
    lineHeight: 16,
  },
  appsList: {
    padding: 14,
    gap: 10,
    paddingBottom: 28,
  },
  appRow: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 12,
    gap: 10,
  },
  appRowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  appIcon: {
    width: 40,
    height: 40,
    borderRadius: 10,
  },
  appIconFallback: {
    width: 40,
    height: 40,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  appIconFallbackText: {
    fontSize: 16,
    fontWeight: '700',
  },
  appLabel: {
    fontSize: 14,
    fontWeight: '700',
  },
  appPkg: {
    fontSize: 11,
    marginTop: 1,
  },
  essentialPill: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 4,
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 7,
    paddingVertical: 2,
    marginTop: 5,
  },
  essentialPillText: {
    fontSize: 10,
    fontWeight: '700',
  },
  modeRow: {
    flexDirection: 'row',
    gap: 6,
  },
  modeBtn: {
    flex: 1,
    borderRadius: 10,
    borderWidth: 1,
    paddingVertical: 7,
    alignItems: 'center',
  },
  modeBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  presetsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  presetBtn: {
    flex: 1,
    borderRadius: 14,
    borderWidth: 1,
    padding: 11,
    gap: 4,
  },
  presetTitle: {
    fontSize: 13,
    fontWeight: '700',
  },
  presetDesc: {
    fontSize: 11,
    lineHeight: 15,
  },
  previewBox: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  previewLabel: {
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 1,
  },
  previewText: {
    fontSize: 12,
    fontWeight: '700',
    marginTop: 2,
  },
  stepperRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  stepperLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  stepperHint: {
    fontSize: 11,
    marginTop: 1,
  },
  stepperControls: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  stepperBtn: {
    width: 32,
    height: 32,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepperValue: {
    minWidth: 42,
    textAlign: 'center',
    fontSize: 13,
    fontWeight: '800',
  },
  logHeaderBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  logCountText: {
    fontSize: 12,
    fontWeight: '600',
  },
  clearLogBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  clearLogText: {
    fontSize: 12,
    fontWeight: '700',
  },
  logCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    gap: 4,
  },
  logTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  logBadge: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  logBadgeText: {
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.6,
  },
  logDuration: {
    fontSize: 11,
    fontWeight: '700',
  },
  logAppLabel: {
    fontSize: 14,
    fontWeight: '700',
  },
  logReason: {
    fontSize: 13,
  },
  logMeta: {
    fontSize: 12,
  },
  logTime: {
    fontSize: 11,
    marginTop: 2,
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 28,
    gap: 10,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptyText: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
})
