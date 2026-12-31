import { memo, useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import CalendarDays from 'lucide-react-native/icons/calendar-days'
import CheckCircle2 from 'lucide-react-native/icons/check-circle-2'
import GripVertical from 'lucide-react-native/icons/grip-vertical'
import X from 'lucide-react-native/icons/x'
import type { Card, CardUpdateInput } from '../types/kanban'
import { formatTime12h } from '../lib/focusGuardRules'
import {
  formatLocalISODate,
  formatShortDate,
  getClassificationColors,
  getDueDateAlert,
  getTodayMidnight,
  type ThemeColors,
} from '../theme'

type KanbanCardProps = {
  card: Card
  columnId: string
  theme: ThemeColors
  localDueTime?: string
  onDeleteCard: (columnId: string, cardId: string) => void
  onUpdateCard: (columnId: string, cardId: string, updates: CardUpdateInput) => void
  onOpenDuePicker: (columnId: string, card: Card) => void
  onOpenProgressPicker: (columnId: string, card: Card) => void
  onOpenMoveSheet: (columnId: string, card: Card) => void
}

export const KanbanCard = memo(function KanbanCard({
  card,
  columnId,
  theme,
  localDueTime,
  onDeleteCard,
  onUpdateCard,
  onOpenDuePicker,
  onOpenProgressPicker,
  onOpenMoveSheet,
}: KanbanCardProps) {
  const [isEditingTitle, setIsEditingTitle] = useState(false)
  const [editingTitle, setEditingTitle] = useState(card.title)
  const isCommittingRef = useRef(false)

  // Keep local edit text synced if updated via Realtime while not actively editing
  useEffect(() => {
    if (!isEditingTitle) {
      setEditingTitle(card.title)
    }
  }, [card.title, isEditingTitle])

  const classColors = getClassificationColors(card.classification, theme.isDark)
  const dueAlert = getDueDateAlert(card, theme)
  const isOverdue = dueAlert?.isAlert ?? false
  const isSuccess = dueAlert?.isSuccess ?? false
  const isDueToday =
    typeof card.due === 'string' && card.due.trim() === formatLocalISODate(getTodayMidnight())
  const dueChipLabel = card.due
    ? localDueTime
      ? `${isDueToday ? 'Today' : formatShortDate(card.due)} · ${formatTime12h(localDueTime)}`
      : isDueToday
      ? 'Today'
      : formatShortDate(card.due)
    : 'Set date'

  function commitTitle() {
    if (isCommittingRef.current) return
    isCommittingRef.current = true
    setIsEditingTitle(false)
    const trimmed = editingTitle.trim()
    if (trimmed && trimmed !== card.title) {
      onUpdateCard(columnId, card.id, { title: trimmed })
    } else {
      setEditingTitle(card.title)
    }
    setTimeout(() => {
      isCommittingRef.current = false
    }, 0)
  }

  // Use solid opaque surfaces on Android so elevation shadows never bleed
  // through translucent rgba() card interiors.
  const cardBg = isOverdue
    ? theme.isDark
      ? '#1d131a'
      : '#fff5f5'
    : isSuccess
    ? theme.isDark
      ? '#0f1f1b'
      : '#f2fcf7'
    : theme.cardBg

  const borderColor = isOverdue
    ? theme.isDark
      ? '#dc2626'
      : '#ef4444'
    : isSuccess
    ? theme.isDark
      ? '#10b981'
      : '#34d399'
    : theme.cardBorder

  return (
    <Pressable
      onLongPress={() => onOpenMoveSheet(columnId, card)}
      delayLongPress={240}
      style={[
        styles.card,
        {
          backgroundColor: cardBg,
          borderColor,
          borderWidth: isOverdue || isSuccess ? 1.5 : 1,
          shadowColor: '#0f172a',
          shadowOpacity: theme.isDark ? 0.25 : 0.06,
          shadowRadius: 8,
          elevation: theme.isDark ? 1 : 2,
        },
      ]}
    >
      {/* Top Row: Classification Pill (tap to move/edit) + Due Alert + Delete */}
      <View style={styles.topRow}>
        <View style={styles.badgesWrap}>
          <Pressable
            onPress={() => onOpenMoveSheet(columnId, card)}
            style={({ pressed }) => [
              styles.classBadge,
              { backgroundColor: classColors.bg, opacity: pressed ? 0.75 : 1 },
            ]}
            accessibilityLabel={`Move or edit ${card.title}`}
          >
            <GripVertical size={13} color={classColors.text} />
            <Text style={[styles.classText, { color: classColors.text }]}>
              {card.classification}
            </Text>
          </Pressable>

          {dueAlert ? (
            <View
              style={[
                styles.dueBadge,
                {
                  backgroundColor: dueAlert.bg,
                  borderColor: dueAlert.border,
                },
              ]}
            >
              <Text style={[styles.dueBadgeText, { color: dueAlert.text }]}>
                {dueAlert.label}
              </Text>
            </View>
          ) : null}
        </View>

        <Pressable
          onPress={() => onDeleteCard(columnId, card.id)}
          hitSlop={10}
          accessibilityLabel={`Delete ${card.title}`}
          style={({ pressed }) => [
            styles.deleteBtn,
            pressed && { backgroundColor: theme.dangerSoft },
          ]}
        >
          <X size={16} color={theme.textSubtle} />
        </Pressable>
      </View>

      {/* Title (tap to inline edit) */}
      {isEditingTitle ? (
        <TextInput
          autoFocus
          value={editingTitle}
          onChangeText={setEditingTitle}
          onBlur={commitTitle}
          onSubmitEditing={commitTitle}
          returnKeyType="done"
          style={[
            styles.titleInput,
            {
              backgroundColor: theme.surface,
              borderColor: theme.accent,
              color: theme.textTitle,
            },
          ]}
        />
      ) : (
        <Pressable
          onPress={() => {
            setEditingTitle(card.title)
            setIsEditingTitle(true)
          }}
        >
          <Text style={[styles.title, { color: theme.textTitle }]}>{card.title}</Text>
        </Pressable>
      )}

      {/* Description */}
      {card.description ? (
        <Text style={[styles.description, { color: theme.textMuted }]}>
          {card.description}
        </Text>
      ) : null}

      {/* Bottom Chips: Due Date + Progress */}
      <View style={styles.chipsRow}>
        <Pressable
          onPress={() => onOpenDuePicker(columnId, card)}
          style={({ pressed }) => [
            styles.chip,
            {
              backgroundColor: theme.surface,
              borderColor: theme.surfaceBorder,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <CalendarDays size={13} color={theme.textMuted} />
          <Text style={[styles.chipText, { color: theme.textMain }]}>
            {dueChipLabel}
          </Text>
        </Pressable>

        <Pressable
          onPress={() => onOpenProgressPicker(columnId, card)}
          style={({ pressed }) => [
            styles.chip,
            {
              backgroundColor: theme.surface,
              borderColor: theme.surfaceBorder,
              opacity: pressed ? 0.75 : 1,
            },
          ]}
        >
          <CheckCircle2 size={13} color={theme.accent} />
          <Text style={[styles.chipText, { color: theme.textMain }]}>
            {card.progress ?? 'Yet to be started'}
          </Text>
        </Pressable>
      </View>
    </Pressable>
  )
})

const styles = StyleSheet.create({
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 15,
    overflow: 'hidden',
    shadowOffset: { width: 0, height: 3 },
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 10,
  },
  badgesWrap: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 6,
  },
  classBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
  },
  classText: {
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1.4,
    textTransform: 'uppercase',
  },
  dueBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  dueBadgeText: {
    fontSize: 9,
    fontWeight: '800',
    letterSpacing: 0.7,
    textTransform: 'uppercase',
  },
  deleteBtn: {
    padding: 5,
    borderRadius: 999,
  },
  title: {
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 22,
  },
  titleInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 9,
    paddingVertical: 6,
    fontSize: 14,
    fontWeight: '600',
  },
  description: {
    marginTop: 7,
    fontSize: 13,
    lineHeight: 19,
  },
  chipsRow: {
    marginTop: 14,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 8,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '500',
  },
})
