import { memo, useEffect, useRef, useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { CalendarDays, CheckCircle2, GripVertical, X } from 'lucide-react-native'
import type { Card, CardUpdateInput } from '../types/kanban'
import {
  formatShortDate,
  getClassificationColors,
  getDueDateAlert,
  type ThemeColors,
} from '../theme'

type KanbanCardProps = {
  card: Card
  columnId: string
  theme: ThemeColors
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

  return (
    <Pressable
      onLongPress={() => onOpenMoveSheet(columnId, card)}
      delayLongPress={240}
      style={[
        styles.card,
        {
          backgroundColor: isOverdue
            ? theme.isDark
              ? 'rgba(136, 19, 55, 0.16)'
              : 'rgba(255, 241, 242, 0.5)'
            : isSuccess
            ? theme.isDark
              ? 'rgba(6, 78, 59, 0.22)'
              : 'rgba(236, 253, 245, 0.7)'
            : theme.cardBg,
          borderColor: isOverdue
            ? theme.danger
            : isSuccess
            ? theme.success
            : theme.cardBorder,
          shadowColor: isOverdue
            ? theme.danger
            : isSuccess
            ? theme.success
            : '#0f172a',
          shadowOpacity: isOverdue ? 0.28 : isSuccess ? 0.2 : theme.isDark ? 0.28 : 0.07,
          shadowRadius: isOverdue || isSuccess ? 12 : 14,
          elevation: isOverdue || isSuccess ? 5 : 2,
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
            {formatShortDate(card.due)}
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
    borderRadius: 18,
    borderWidth: 2,
    padding: 15,
    shadowOffset: { width: 0, height: 6 },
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
