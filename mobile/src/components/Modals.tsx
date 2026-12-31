import { useEffect, useRef, useState } from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import Activity from 'lucide-react-native/icons/activity'
import ArrowDown from 'lucide-react-native/icons/arrow-down'
import ArrowRight from 'lucide-react-native/icons/arrow-right'
import ArrowUp from 'lucide-react-native/icons/arrow-up'
import Bell from 'lucide-react-native/icons/bell'
import CalendarDays from 'lucide-react-native/icons/calendar-days'
import Check from 'lucide-react-native/icons/check'
import Clock from 'lucide-react-native/icons/clock'
import Columns3 from 'lucide-react-native/icons/columns-3'
import Gauge from 'lucide-react-native/icons/gauge'
import History from 'lucide-react-native/icons/history'
import LogOut from 'lucide-react-native/icons/log-out'
import Moon from 'lucide-react-native/icons/moon'
import Pencil from 'lucide-react-native/icons/pencil'
import Plus from 'lucide-react-native/icons/plus'
import { SentryGuardIcon } from './SentryGuardIcon'
import Sun from 'lucide-react-native/icons/sun'
import Trash2 from 'lucide-react-native/icons/trash-2'
import X from 'lucide-react-native/icons/x'
import { formatTime12h, isValidTimeHHMM } from '../lib/focusGuardRules'
import {
  CLASSIFICATION_OPTIONS,
  PROGRESS_OPTIONS,
  type ActivityLog,
  type Card,
  type CardUpdateInput,
  type Column,
} from '../types/kanban'
import {
  formatLocalISODate,
  getAccentHex,
  getTodayMidnight,
  parseLocalDate,
  type ThemeColors,
} from '../theme'

export type SearchFilter = 'all' | 'title' | 'classification' | 'lane'

const FILTER_OPTIONS: { value: SearchFilter; label: string }[] = [
  { value: 'all', label: 'All fields' },
  { value: 'title', label: 'Title' },
  { value: 'classification', label: 'Classification' },
  { value: 'lane', label: 'Lane Name' },
]

export function FilterPickerModal({
  visible,
  theme,
  selected,
  onSelect,
  onClose,
}: {
  visible: boolean
  theme: ThemeColors
  selected: SearchFilter
  onSelect: (filter: SearchFilter) => void
  onClose: () => void
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={[styles.centerBackdrop, { backgroundColor: theme.backdrop }]} onPress={onClose}>
        <Pressable
          style={[
            styles.dialogCard,
            { backgroundColor: theme.columnHeaderBg, borderColor: theme.surfaceBorder },
          ]}
          onPress={() => {}}
        >
          <View style={styles.dialogHeader}>
            <Text style={[styles.dialogTitle, { color: theme.textTitle }]}>Search filter</Text>
            <Pressable onPress={onClose} hitSlop={8}>
              <X size={18} color={theme.textSubtle} />
            </Pressable>
          </View>
          {FILTER_OPTIONS.map((opt) => {
            const active = selected === opt.value
            return (
              <Pressable
                key={opt.value}
                onPress={() => {
                  onSelect(opt.value)
                  onClose()
                }}
                style={[
                  styles.optionRow,
                  active && { backgroundColor: theme.accentSoft },
                ]}
              >
                <Text
                  style={[
                    styles.optionText,
                    { color: active ? theme.accentText : theme.textMain },
                  ]}
                >
                  {opt.label}
                </Text>
                {active ? <Check size={16} color={theme.accentText} /> : null}
              </Pressable>
            )
          })}
        </Pressable>
      </Pressable>
    </Modal>
  )
}

export function ProgressPickerModal({
  visible,
  theme,
  currentProgress,
  onSelect,
  onClose,
}: {
  visible: boolean
  theme: ThemeColors
  currentProgress: string
  onSelect: (progress: string) => void
  onClose: () => void
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={[styles.centerBackdrop, { backgroundColor: theme.backdrop }]} onPress={onClose}>
        <Pressable
          style={[
            styles.dialogCard,
            { backgroundColor: theme.columnHeaderBg, borderColor: theme.surfaceBorder },
          ]}
          onPress={() => {}}
        >
          <View style={styles.dialogHeader}>
            <Text style={[styles.dialogTitle, { color: theme.textTitle }]}>Card progress</Text>
            <Pressable onPress={onClose} hitSlop={8}>
              <X size={18} color={theme.textSubtle} />
            </Pressable>
          </View>
          {PROGRESS_OPTIONS.map((opt) => {
            const active = currentProgress === opt
            return (
              <Pressable
                key={opt}
                onPress={() => {
                  onSelect(opt)
                  onClose()
                }}
                style={[
                  styles.optionRow,
                  active && { backgroundColor: theme.accentSoft },
                ]}
              >
                <Text
                  style={[
                    styles.optionText,
                    { color: active ? theme.accentText : theme.textMain },
                  ]}
                >
                  {opt}
                </Text>
                {active ? <Check size={16} color={theme.accentText} /> : null}
              </Pressable>
            )
          })}
        </Pressable>
      </Pressable>
    </Modal>
  )
}

const QUICK_TIME_PRESETS: { label: string; value: string }[] = [
  { label: 'No time', value: '' },
  { label: '2:00 PM', value: '14:00' },
  { label: '4:00 PM', value: '16:00' },
  { label: '6:00 PM', value: '18:00' },
  { label: '9:00 PM', value: '21:00' },
  { label: '11:00 PM', value: '23:00' },
]

export function DueDateModal({
  visible,
  theme,
  currentDue,
  dueTime,
  onSave,
  onClose,
}: {
  visible: boolean
  theme: ThemeColors
  currentDue?: string
  dueTime?: string
  onSave: (due: string | null, dueTime?: string | null) => void
  onClose: () => void
}) {
  const [dateInput, setDateInput] = useState(currentDue ?? '')
  const [timeInput, setTimeInput] = useState(dueTime ?? '')
  const [inputError, setInputError] = useState('')
  const [timeError, setTimeError] = useState('')

  useEffect(() => {
    if (visible) {
      setDateInput(currentDue ?? '')
      setTimeInput(dueTime ?? '')
      setInputError('')
      setTimeError('')
    }
  }, [visible, currentDue, dueTime])

  function getValidatedTimeOrUndefined(): string | null | undefined {
    const trimmed = timeInput.trim()
    if (!trimmed) return null
    if (!isValidTimeHHMM(trimmed)) return undefined
    return trimmed
  }

  function applyOffset(days: number) {
    const d = getTodayMidnight()
    d.setDate(d.getDate() + days)
    const validatedTime = getValidatedTimeOrUndefined()
    if (validatedTime === undefined) {
      setTimeError('Use a valid 24h time in HH:MM format (e.g. 16:00).')
      return
    }
    onSave(formatLocalISODate(d), validatedTime)
    onClose()
  }

  function handleSaveCustom() {
    const trimmed = dateInput.trim()
    if (!trimmed) {
      onSave(null, null)
      onClose()
      return
    }
    if (!parseLocalDate(trimmed)) {
      setInputError('Use a valid date in YYYY-MM-DD format (e.g. 2026-12-31).')
      return
    }
    const trimmedTime = timeInput.trim()
    if (trimmedTime && !isValidTimeHHMM(trimmedTime)) {
      setTimeError('Use a valid 24h time in HH:MM format (e.g. 16:00).')
      return
    }
    onSave(trimmed, trimmedTime || null)
    onClose()
  }

  const trimmedTimePreview = timeInput.trim()
  const hasValidTimePreview = Boolean(trimmedTimePreview && isValidTimeHHMM(trimmedTimePreview))

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.flexOne}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
      <Pressable style={[styles.centerBackdrop, { backgroundColor: theme.backdrop }]} onPress={onClose}>
        <Pressable
          style={[
            styles.dialogCard,
            { backgroundColor: theme.columnHeaderBg, borderColor: theme.surfaceBorder },
          ]}
          onPress={() => {}}
        >
          <View style={styles.dialogHeader}>
            <View style={styles.inlineTitle}>
              <CalendarDays size={18} color={theme.accent} />
              <Text style={[styles.dialogTitle, { color: theme.textTitle }]}>Due date</Text>
            </View>
            <Pressable onPress={onClose} hitSlop={8}>
              <X size={18} color={theme.textSubtle} />
            </Pressable>
          </View>

          <View style={styles.quickDatesRow}>
            {[
              { label: 'Today', days: 0 },
              { label: 'Tomorrow', days: 1 },
              { label: '+3 days', days: 3 },
              { label: '+1 week', days: 7 },
            ].map((item) => (
              <Pressable
                key={item.label}
                onPress={() => applyOffset(item.days)}
                style={[
                  styles.quickChip,
                  { backgroundColor: theme.surface, borderColor: theme.surfaceBorder },
                ]}
              >
                <Text style={[styles.quickChipText, { color: theme.textMain }]}>
                  {item.label}
                </Text>
              </Pressable>
            ))}
          </View>

          <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
            CUSTOM DATE (YYYY-MM-DD)
          </Text>
          <TextInput
            value={dateInput}
            onChangeText={(text) => {
              setDateInput(text)
              if (inputError) setInputError('')
            }}
            placeholder="YYYY-MM-DD"
            placeholderTextColor={theme.textSubtle}
            autoCapitalize="none"
            autoCorrect={false}
            style={[
              styles.modalInput,
              {
                backgroundColor: theme.surface,
                borderColor: inputError ? theme.danger : theme.surfaceBorder,
                color: theme.textTitle,
              },
            ]}
          />
          {inputError ? (
            <Text style={[styles.inlineError, { color: theme.dangerText }]}>{inputError}</Text>
          ) : null}

          <View style={styles.timeSectionHeader}>
            <Clock size={12} color={theme.textMuted} />
            <Text style={[styles.fieldLabel, styles.timeSectionLabel, { color: theme.textMuted }]}>
              Completion time (saved on this phone for Sentry)
            </Text>
          </View>
          <View style={styles.timeInputRow}>
            <TextInput
              value={timeInput}
              onChangeText={(text) => {
                setTimeInput(text)
                if (timeError) setTimeError('')
              }}
              placeholder="HH:MM (24h, e.g. 16:00)"
              placeholderTextColor={theme.textSubtle}
              keyboardType={Platform.select({
                ios: 'numbers-and-punctuation',
                default: 'default',
              })}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={5}
              style={[
                styles.modalInput,
                styles.timeInputField,
                {
                  backgroundColor: theme.surface,
                  borderColor: timeError ? theme.danger : theme.surfaceBorder,
                  color: theme.textTitle,
                },
              ]}
            />
            {hasValidTimePreview ? (
              <View
                style={[
                  styles.timePreviewPill,
                  {
                    backgroundColor: theme.accentSoft,
                    borderColor: theme.accent,
                  },
                ]}
              >
                <Text style={[styles.timePreviewText, { color: theme.accentText }]}>
                  {formatTime12h(trimmedTimePreview)}
                </Text>
              </View>
            ) : null}
          </View>
          {timeError ? (
            <Text style={[styles.inlineError, { color: theme.dangerText }]}>{timeError}</Text>
          ) : null}

          <View style={styles.quickDatesRow}>
            {QUICK_TIME_PRESETS.map((preset) => {
              const active = trimmedTimePreview === preset.value
              return (
                <Pressable
                  key={preset.label}
                  onPress={() => {
                    setTimeInput(preset.value)
                    if (timeError) setTimeError('')
                  }}
                  style={[
                    styles.quickChip,
                    {
                      backgroundColor: active ? theme.accentSoft : theme.surface,
                      borderColor: active ? theme.accent : theme.surfaceBorder,
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.quickChipText,
                      { color: active ? theme.accentText : theme.textMain },
                    ]}
                  >
                    {preset.label}
                  </Text>
                </Pressable>
              )
            })}
          </View>

          <View style={styles.modalActions}>
            <Pressable
              onPress={() => {
                onSave(null, null)
                onClose()
              }}
              style={[styles.secondaryModalBtn, { borderColor: theme.surfaceBorder }]}
            >
              <Text style={[styles.secondaryModalText, { color: theme.textMuted }]}>Clear</Text>
            </Pressable>
            <Pressable
              onPress={handleSaveCustom}
              style={[styles.primaryModalBtn, { backgroundColor: theme.primaryBtnBg }]}
            >
              <Text style={[styles.primaryModalText, { color: theme.primaryBtnText }]}>
                Save date
              </Text>
            </Pressable>
          </View>
        </Pressable>
      </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  )
}

export function MoveCardModal({
  visible,
  theme,
  card,
  sourceColumnId,
  columns,
  reorderDisabled = false,
  onMoveToColumn,
  onReorder,
  onUpdateDetails,
  onClose,
}: {
  visible: boolean
  theme: ThemeColors
  card: Card | null
  sourceColumnId: string | null
  columns: Column[]
  reorderDisabled?: boolean
  onMoveToColumn: (cardId: string, fromColumnId: string, toColumnId: string) => void
  onReorder: (cardId: string, columnId: string, direction: 'up' | 'down') => void
  onUpdateDetails: (columnId: string, cardId: string, updates: CardUpdateInput) => void
  onClose: () => void
}) {
  const [description, setDescription] = useState('')
  const [classification, setClassification] = useState('')
  const lastInitializedCardIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!visible || !card) {
      lastInitializedCardIdRef.current = null
      return
    }
    // Only reset draft inputs when opening the sheet or switching to a different card,
    // so background Realtime / sync updates never wipe unsaved edits.
    if (lastInitializedCardIdRef.current !== card.id) {
      lastInitializedCardIdRef.current = card.id
      setDescription(card.description ?? '')
      setClassification(card.classification)
    }
  }, [visible, card])

  if (!card || !sourceColumnId) return null

  const sourceCol = columns.find((c) => c.id === sourceColumnId)
  const cardIdx = sourceCol?.cards.findIndex((c) => c.id === card.id) ?? -1
  const canMoveUp = !reorderDisabled && cardIdx > 0
  const canMoveDown =
    !reorderDisabled &&
    sourceCol !== undefined &&
    cardIdx >= 0 &&
    cardIdx < sourceCol.cards.length - 1

  function handleSaveDetails() {
    if (!card || !sourceColumnId) return
    const nextClass = classification.trim() || 'Planning'
    const trimmedDesc = description.trim()
    const nextDesc: string | null = trimmedDesc ? trimmedDesc : null
    if (nextClass !== card.classification || (trimmedDesc || undefined) !== card.description) {
      onUpdateDetails(sourceColumnId, card.id, {
        classification: nextClass,
        description: nextDesc,
      })
    }
    onClose()
  }

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.flexOne}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
      <Pressable style={[styles.sheetBackdrop, { backgroundColor: theme.backdrop }]} onPress={onClose}>
        <Pressable
          style={[
            styles.sheetCard,
            { backgroundColor: theme.columnHeaderBg, borderColor: theme.surfaceBorder },
          ]}
          onPress={() => {}}
        >
          <View style={styles.dialogHeader}>
            <Text numberOfLines={1} style={[styles.dialogTitle, styles.flexOne, { color: theme.textTitle }]}>
              {card.title}
            </Text>
            <Pressable onPress={onClose} hitSlop={8}>
              <X size={18} color={theme.textSubtle} />
            </Pressable>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            style={styles.sheetScroll}
          >
            {/* Reorder within current lane */}
            <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
              {reorderDisabled
                ? 'REORDER IN LANE (TURN OFF SORT TO REORDER)'
                : 'REORDER IN LANE'}
            </Text>
            <View style={styles.reorderRow}>
              <Pressable
                disabled={!canMoveUp}
                onPress={() => {
                  onReorder(card.id, sourceColumnId, 'up')
                  onClose()
                }}
                style={[
                  styles.reorderBtn,
                  {
                    backgroundColor: theme.surface,
                    borderColor: theme.surfaceBorder,
                    opacity: canMoveUp ? 1 : 0.4,
                  },
                ]}
              >
                <ArrowUp size={15} color={theme.textMain} />
                <Text style={[styles.quickChipText, { color: theme.textMain }]}>Move up</Text>
              </Pressable>
              <Pressable
                disabled={!canMoveDown}
                onPress={() => {
                  onReorder(card.id, sourceColumnId, 'down')
                  onClose()
                }}
                style={[
                  styles.reorderBtn,
                  {
                    backgroundColor: theme.surface,
                    borderColor: theme.surfaceBorder,
                    opacity: canMoveDown ? 1 : 0.4,
                  },
                ]}
              >
                <ArrowDown size={15} color={theme.textMain} />
                <Text style={[styles.quickChipText, { color: theme.textMain }]}>Move down</Text>
              </Pressable>
            </View>

            {/* Move to another lane */}
            <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>MOVE TO LANE</Text>
            <View style={styles.lanesList}>
              {columns.map((col) => {
                const isCurrent = col.id === sourceColumnId
                return (
                  <Pressable
                    key={col.id}
                    disabled={isCurrent}
                    onPress={() => {
                      onMoveToColumn(card.id, sourceColumnId, col.id)
                      onClose()
                    }}
                    style={[
                      styles.optionRow,
                      {
                        borderColor: theme.surfaceBorder,
                        borderWidth: 1,
                        marginBottom: 6,
                        opacity: isCurrent ? 0.55 : 1,
                      },
                      isCurrent && { backgroundColor: theme.accentSoft },
                    ]}
                  >
                    <View style={styles.inlineTitle}>
                      <View
                        style={[styles.dot, { backgroundColor: getAccentHex(col.accent) }]}
                      />
                      <Text style={[styles.optionText, { color: theme.textMain }]}>
                        {col.title}
                      </Text>
                    </View>
                    {isCurrent ? (
                      <Text style={[styles.currentTag, { color: theme.accentText }]}>Current</Text>
                    ) : (
                      <ArrowRight size={15} color={theme.textSubtle} />
                    )}
                  </Pressable>
                )
              })}
            </View>

            {/* Edit Classification */}
            <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>CLASSIFICATION</Text>
            <View style={styles.quickDatesRow}>
              {CLASSIFICATION_OPTIONS.map((cls) => {
                const active = classification === cls
                return (
                  <Pressable
                    key={cls}
                    onPress={() => setClassification(cls)}
                    style={[
                      styles.quickChip,
                      {
                        backgroundColor: active ? theme.accentSoft : theme.surface,
                        borderColor: active ? theme.accent : theme.surfaceBorder,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        styles.quickChipText,
                        { color: active ? theme.accentText : theme.textMain },
                      ]}
                    >
                      {cls}
                    </Text>
                  </Pressable>
                )
              })}
            </View>
            <TextInput
              value={classification}
              onChangeText={setClassification}
              placeholder="Custom classification"
              placeholderTextColor={theme.textSubtle}
              style={[
                styles.modalInput,
                {
                  backgroundColor: theme.surface,
                  borderColor: theme.surfaceBorder,
                  color: theme.textTitle,
                },
              ]}
            />

            {/* Edit Description / Notes */}
            <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>NOTES / DESCRIPTION</Text>
            <TextInput
              value={description}
              onChangeText={setDescription}
              placeholder="Add card details or notes..."
              placeholderTextColor={theme.textSubtle}
              multiline
              textAlignVertical="top"
              style={[
                styles.modalTextarea,
                {
                  backgroundColor: theme.surface,
                  borderColor: theme.surfaceBorder,
                  color: theme.textTitle,
                },
              ]}
            />
          </ScrollView>

          <Pressable
            onPress={handleSaveDetails}
            style={[styles.saveFullBtn, { backgroundColor: theme.primaryBtnBg }]}
          >
            <Text style={[styles.primaryModalText, { color: theme.primaryBtnText }]}>
              Save changes
            </Text>
          </Pressable>
        </Pressable>
      </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  )
}

export function HistoryDrawerModal({
  visible,
  theme,
  logs,
  pendingLogs = [],
  isLoading,
  onClose,
}: {
  visible: boolean
  theme: ThemeColors
  logs: ActivityLog[]
  pendingLogs?: ActivityLog[]
  isLoading: boolean
  onClose: () => void
}) {
  const combinedLogs = [...pendingLogs, ...logs]

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.drawerOverlay}>
        <Pressable
          style={[StyleSheet.absoluteFill, { backgroundColor: theme.backdrop }]}
          onPress={onClose}
        />
        <SafeAreaView
          edges={['top', 'bottom']}
          style={[
            styles.drawerPanel,
            {
              backgroundColor: theme.isDark ? '#020617' : '#ffffff',
              borderLeftColor: theme.surfaceBorder,
            },
          ]}
        >
          <View style={[styles.drawerHeader, { borderBottomColor: theme.divider }]}>
            <View style={styles.inlineTitle}>
              <History size={20} color={theme.accent} />
              <Text style={[styles.dialogTitle, { color: theme.textTitle }]}>
                Activity History
              </Text>
            </View>
            <Pressable onPress={onClose} hitSlop={8}>
              <X size={18} color={theme.textSubtle} />
            </Pressable>
          </View>

          {isLoading && combinedLogs.length === 0 ? (
            <View style={styles.drawerEmpty}>
              <ActivityIndicator size="small" color={theme.accent} />
              <Text style={[styles.emptyText, { color: theme.textMuted }]}>Loading activity...</Text>
            </View>
          ) : combinedLogs.length === 0 ? (
            <View style={styles.drawerEmpty}>
              <Activity size={30} color={theme.textSubtle} />
              <Text style={[styles.emptyText, { color: theme.textMuted }]}>
                No activity logged yet.
              </Text>
            </View>
          ) : (
            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.drawerList}
            >
              {combinedLogs.map((log) => {
                const isPending = log.id.startsWith('pending-')
                const date = new Date(log.created_at)
                const validDate = !Number.isNaN(date.getTime())
                const timeString = validDate
                  ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
                  : ''
                const dateString = validDate
                  ? date.toLocaleDateString([], { month: 'short', day: 'numeric' })
                  : ''

                let bg = theme.surfaceMuted
                let fg = theme.textMuted
                let actionText = log.action
                let icon = <Activity size={14} color={fg} />
                let suffix = ''

                const fromCol =
                  typeof log.details?.from_column === 'string'
                    ? log.details.from_column
                    : undefined
                const toCol =
                  typeof log.details?.to_column === 'string'
                    ? log.details.to_column
                    : undefined
                const fromTitle =
                  typeof log.details?.from_title === 'string'
                    ? log.details.from_title
                    : undefined
                const toTitle =
                  typeof log.details?.to_title === 'string'
                    ? log.details.to_title
                    : undefined
                const cardCount =
                  typeof log.details?.card_count === 'number'
                    ? log.details.card_count
                    : undefined
                const fromWip =
                  typeof log.details?.from_wip === 'number' && log.details.from_wip > 0
                    ? String(log.details.from_wip)
                    : 'None'
                const toWip =
                  typeof log.details?.to_wip === 'number' && log.details.to_wip > 0
                    ? String(log.details.to_wip)
                    : 'None'

                if (log.action === 'created') {
                  bg = theme.successSoft
                  fg = theme.successText
                  actionText = 'created card'
                  icon = <Plus size={14} color={fg} />
                } else if (log.action === 'moved') {
                  bg = theme.accentSoft
                  fg = theme.accentText
                  actionText = 'moved card'
                  icon = <ArrowRight size={14} color={fg} />
                } else if (log.action === 'deleted') {
                  bg = theme.dangerSoft
                  fg = theme.dangerText
                  actionText = 'deleted card'
                  icon = <Trash2 size={14} color={fg} />
                } else if (log.action === 'column_created') {
                  bg = theme.successSoft
                  fg = theme.successText
                  actionText = 'created lane'
                  icon = <Columns3 size={14} color={fg} />
                } else if (log.action === 'column_renamed') {
                  bg = theme.accentSoft
                  fg = theme.accentText
                  actionText = 'renamed lane'
                  icon = <Pencil size={14} color={fg} />
                  if (fromTitle && toTitle) {
                    suffix = ` from "${fromTitle}" to "${toTitle}"`
                  }
                } else if (log.action === 'column_wip_updated') {
                  bg = theme.warningSoft
                  fg = theme.warningText
                  actionText = 'updated WIP limit'
                  icon = <Gauge size={14} color={fg} />
                  suffix = ` (${fromWip} → ${toWip})`
                } else if (log.action === 'column_deleted') {
                  bg = theme.dangerSoft
                  fg = theme.dangerText
                  actionText = 'deleted lane'
                  icon = <Trash2 size={14} color={fg} />
                  if (cardCount !== undefined && cardCount > 0) {
                    suffix = ` (${cardCount} ${cardCount === 1 ? 'card' : 'cards'})`
                  }
                }

                return (
                  <View key={log.id} style={styles.logItem}>
                    <View style={[styles.logIcon, { backgroundColor: bg }]}>{icon}</View>
                    <View style={styles.flexOne}>
                      <View style={styles.logTitleRow}>
                        <Text
                          numberOfLines={1}
                          style={[styles.logTitle, styles.flexOne, { color: theme.textTitle }]}
                        >
                          {log.card_title}
                        </Text>
                        {isPending ? (
                          <View
                            style={[
                              styles.pendingBadge,
                              { backgroundColor: theme.warningSoft, borderColor: theme.warningBorder },
                            ]}
                          >
                            <Text style={[styles.pendingBadgeText, { color: theme.warningText }]}>
                              Pending
                            </Text>
                          </View>
                        ) : null}
                      </View>
                      <Text style={[styles.logSubtitle, { color: theme.textMuted }]}>
                        <Text style={{ fontWeight: '700', color: theme.textMain }}>
                          {actionText}
                        </Text>
                        {log.action === 'moved' && fromCol && toCol ? (
                          <>
                            {' from '}
                            <Text style={{ fontStyle: 'italic' }}>{fromCol}</Text>
                            {' to '}
                            <Text style={{ fontStyle: 'italic' }}>{toCol}</Text>
                          </>
                        ) : suffix ? (
                          suffix
                        ) : null}
                      </Text>
                      {dateString ? (
                        <Text style={[styles.logTime, { color: theme.textSubtle }]}>
                          {dateString} at {timeString}
                        </Text>
                      ) : null}
                    </View>
                  </View>
                )
              })}
            </ScrollView>
          )}
        </SafeAreaView>
      </View>
    </Modal>
  )
}

export function UserMenuModal({
  visible,
  theme,
  email,
  isDarkMode,
  isPushEnabled,
  focusGuardBadge,
  focusGuardActive = false,
  onOpenFocusGuard,
  onToggleTheme,
  onSendTestNotification,
  onSignOut,
  onClose,
}: {
  visible: boolean
  theme: ThemeColors
  email?: string
  isDarkMode: boolean
  isPushEnabled: boolean
  focusGuardBadge?: string
  focusGuardActive?: boolean
  onOpenFocusGuard?: () => void
  onToggleTheme: () => void
  onSendTestNotification: () => void
  onSignOut: () => void
  onClose: () => void
}) {
  const insets = useSafeAreaInsets()
  const initial = email?.trim().charAt(0).toUpperCase() || 'U'

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable
        style={[styles.menuBackdrop, { backgroundColor: theme.backdrop, paddingTop: insets.top + 64 }]}
        onPress={onClose}
      >
        <Pressable
          style={[
            styles.menuCard,
            { backgroundColor: theme.columnHeaderBg, borderColor: theme.surfaceBorder },
          ]}
          onPress={() => {}}
        >
          <View style={[styles.menuUserRow, { borderBottomColor: theme.divider }]}>
            <View
              style={[
                styles.menuAvatar,
                { backgroundColor: theme.isDark ? '#0891b2' : '#0f172a' },
              ]}
            >
              <Text style={styles.menuAvatarText}>{initial}</Text>
            </View>
            <View style={styles.flexOne}>
              <Text style={[styles.menuSignedInLabel, { color: theme.textSubtle }]}>
                SIGNED IN AS
              </Text>
              <Text numberOfLines={1} style={[styles.menuEmail, { color: theme.textTitle }]}>
                {email ?? 'User'}
              </Text>
            </View>
          </View>

          {onOpenFocusGuard ? (
            <Pressable
              onPress={() => {
                onClose()
                onOpenFocusGuard()
              }}
              style={styles.menuItemSpace}
            >
              <View style={styles.inlineTitle}>
                <SentryGuardIcon size={16} color={focusGuardActive ? theme.accent : theme.textMuted} />
                <Text
                  style={[
                    styles.menuItemText,
                    { color: focusGuardActive ? theme.accentText : theme.textMain },
                  ]}
                >
                  Sentry
                </Text>
              </View>
              <View
                style={[
                  styles.menuBadgePill,
                  {
                    backgroundColor: focusGuardActive ? theme.accentSoft : theme.surfaceMuted,
                    borderColor: focusGuardActive ? theme.accent : theme.surfaceBorder,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.menuBadgeText,
                    { color: focusGuardActive ? theme.accentText : theme.textMuted },
                  ]}
                >
                  {focusGuardBadge ?? 'Off'}
                </Text>
              </View>
            </Pressable>
          ) : null}

          <Pressable
            onPress={() => {
              onToggleTheme()
              onClose()
            }}
            style={styles.menuItem}
          >
            {isDarkMode ? (
              <Sun size={16} color={theme.amber} />
            ) : (
              <Moon size={16} color="#4f46e5" />
            )}
            <Text
              style={[
                styles.menuItemText,
                { color: isDarkMode ? theme.amber : '#4f46e5' },
              ]}
            >
              {isDarkMode ? 'Switch to Light mode' : 'Switch to Dark mode'}
            </Text>
          </Pressable>

          {isPushEnabled ? (
            <Pressable
              onPress={() => {
                onClose()
                onSendTestNotification()
              }}
              style={styles.menuItem}
            >
              <Bell size={16} color={theme.accent} />
              <Text style={[styles.menuItemText, { color: theme.accentText }]}>
                Send test reminder (2s)
              </Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={() => {
              onClose()
              onSignOut()
            }}
            style={styles.menuItem}
          >
            <LogOut size={16} color={theme.dangerText} />
            <Text style={[styles.menuItemText, { color: theme.dangerText }]}>Sign out</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  )
}

const styles = StyleSheet.create({
  flexOne: { flex: 1 },
  inlineTitle: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  centerBackdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  dialogCard: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 24,
    borderWidth: 1,
    padding: 18,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 20,
    elevation: 10,
  },
  dialogHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
    gap: 8,
  },
  dialogTitle: {
    fontSize: 17,
    fontWeight: '700',
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 12,
  },
  optionText: {
    fontSize: 14,
    fontWeight: '600',
  },
  quickDatesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 12,
  },
  quickChip: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  quickChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  fieldLabel: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.5,
    marginBottom: 6,
    marginTop: 4,
  },
  modalInput: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    marginBottom: 8,
  },
  modalTextarea: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    minHeight: 84,
    marginBottom: 8,
  },
  inlineError: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 8,
  },
  modalActions: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 6,
  },
  secondaryModalBtn: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 11,
    alignItems: 'center',
  },
  secondaryModalText: {
    fontSize: 14,
    fontWeight: '600',
  },
  primaryModalBtn: {
    flex: 1.4,
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: 'center',
  },
  primaryModalText: {
    fontSize: 14,
    fontWeight: '700',
  },
  sheetBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheetCard: {
    maxHeight: '82%',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    borderWidth: 1,
    padding: 20,
    paddingBottom: 28,
  },
  sheetScroll: {
    marginBottom: 10,
  },
  reorderRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 14,
  },
  reorderBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 10,
  },
  lanesList: {
    marginBottom: 10,
  },
  dot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  currentTag: {
    fontSize: 11,
    fontWeight: '700',
  },
  saveFullBtn: {
    borderRadius: 14,
    paddingVertical: 13,
    alignItems: 'center',
  },
  drawerOverlay: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  drawerPanel: {
    width: '86%',
    maxWidth: 360,
    height: '100%',
    borderLeftWidth: 1,
    paddingHorizontal: 18,
  },
  drawerHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  drawerEmpty: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  emptyText: {
    fontSize: 14,
  },
  drawerList: {
    paddingVertical: 14,
    gap: 12,
  },
  logItem: {
    flexDirection: 'row',
    gap: 12,
    padding: 8,
    borderRadius: 12,
  },
  logIcon: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  logTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  pendingBadge: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  pendingBadgeText: {
    fontSize: 9,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  logTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  logSubtitle: {
    fontSize: 12,
    marginTop: 2,
    lineHeight: 17,
  },
  logTime: {
    fontSize: 10,
    marginTop: 4,
  },
  menuBackdrop: {
    flex: 1,
    alignItems: 'flex-end',
    paddingRight: 16,
  },
  menuCard: {
    width: 256,
    borderRadius: 20,
    borderWidth: 1,
    padding: 8,
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 22,
    elevation: 12,
  },
  menuUserRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderBottomWidth: 1,
    marginBottom: 4,
  },
  menuAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuAvatarText: {
    color: '#ffffff',
    fontSize: 17,
    fontWeight: '700',
    fontStyle: 'italic',
    fontFamily: Platform.select({ ios: 'Georgia', android: 'serif' }),
  },
  menuSignedInLabel: {
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 1.2,
  },
  menuEmail: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 1,
  },
  menuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 12,
  },
  menuItemSpace: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 12,
  },
  menuBadgePill: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  menuBadgeText: {
    fontSize: 10,
    fontWeight: '700',
  },
  menuItemText: {
    fontSize: 14,
    fontWeight: '600',
  },
  timeSectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 6,
    marginBottom: 6,
  },
  timeSectionLabel: {
    marginTop: 0,
    marginBottom: 0,
    letterSpacing: 0.2,
    fontSize: 11,
    fontWeight: '600',
  },
  timeInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  timeInputField: {
    flex: 1,
    marginBottom: 0,
  },
  timePreviewPill: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 9,
  },
  timePreviewText: {
    fontSize: 12,
    fontWeight: '700',
  },
})
