import { memo, useEffect, useRef, useState, type ComponentRef } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import Plus from 'lucide-react-native/icons/plus'
import X from 'lucide-react-native/icons/x'
import type { Card, CardUpdateInput, Classification, Column } from '../types/kanban'
import { getAccentHex, type ThemeColors } from '../theme'
import { KanbanCard } from './KanbanCard'

type KanbanColumnProps = {
  column: Column
  width: number
  theme: ThemeColors
  newCardTitle: string
  newCardClassification: Classification
  localDueTimes?: Record<string, string>
  onAddCard: (columnId: string) => Promise<boolean>
  onDeleteCard: (columnId: string, cardId: string) => void
  onUpdateCard: (columnId: string, cardId: string, updates: CardUpdateInput) => void
  onUpdateWipLimit: (columnId: string, wipLimit: number | undefined) => void
  onDeleteColumn: (columnId: string) => void
  onRenameColumn: (columnId: string, title: string) => void
  onUpdateNewCardTitle: (columnId: string, title: string) => void
  onUpdateNewCardClassification: (columnId: string, classification: Classification) => void
  onOpenDuePicker: (columnId: string, card: Card) => void
  onOpenProgressPicker: (columnId: string, card: Card) => void
  onOpenMoveSheet: (columnId: string, card: Card) => void
}

export const KanbanColumn = memo(function KanbanColumn({
  column,
  width,
  theme,
  newCardTitle,
  newCardClassification,
  localDueTimes,
  onAddCard,
  onDeleteCard,
  onUpdateCard,
  onUpdateWipLimit,
  onDeleteColumn,
  onRenameColumn,
  onUpdateNewCardTitle,
  onUpdateNewCardClassification,
  onOpenDuePicker,
  onOpenProgressPicker,
  onOpenMoveSheet,
}: KanbanColumnProps) {
  const [isEditingTitle, setIsEditingTitle] = useState(false)
  const [editingTitle, setEditingTitle] = useState(column.title)
  const [isAddingCard, setIsAddingCard] = useState(false)
  const [isSavingCard, setIsSavingCard] = useState(false)
  const isSavingCardRef = useRef(false)
  const isCommittingTitleRef = useRef(false)
  const isCommittingWipRef = useRef(false)
  const classificationInputRef = useRef<ComponentRef<typeof TextInput>>(null)

  const [isEditingWip, setIsEditingWip] = useState(false)
  const [wipInput, setWipInput] = useState(
    column.wipLimit !== undefined ? String(column.wipLimit) : '',
  )

  useEffect(() => {
    if (!isEditingTitle) {
      setEditingTitle(column.title)
    }
  }, [column.title, isEditingTitle])

  useEffect(() => {
    if (!isEditingWip) {
      setWipInput(column.wipLimit !== undefined ? String(column.wipLimit) : '')
    }
  }, [column.wipLimit, isEditingWip])

  function commitTitle() {
    if (isCommittingTitleRef.current) return
    isCommittingTitleRef.current = true
    setIsEditingTitle(false)
    const trimmed = editingTitle.trim()
    if (trimmed && trimmed !== column.title) {
      onRenameColumn(column.id, trimmed)
    } else {
      setEditingTitle(column.title)
    }
    setTimeout(() => {
      isCommittingTitleRef.current = false
    }, 0)
  }

  function saveWipLimit() {
    if (isCommittingWipRef.current) return
    isCommittingWipRef.current = true
    setIsEditingWip(false)
    const val = wipInput.trim()
    if (val === '') {
      if (column.wipLimit !== undefined) {
        onUpdateWipLimit(column.id, undefined)
      }
    } else {
      const parsed = parseInt(val, 10)
      if (Number.isNaN(parsed) || parsed <= 0 || !Number.isFinite(parsed)) {
        onUpdateWipLimit(column.id, undefined)
        setWipInput('')
      } else {
        onUpdateWipLimit(column.id, parsed)
      }
    }
    setTimeout(() => {
      isCommittingWipRef.current = false
    }, 0)
  }

  async function handleSaveCard() {
    if (isSavingCardRef.current) return
    isSavingCardRef.current = true
    setIsSavingCard(true)
    try {
      const succeeded = await onAddCard(column.id)
      // Only close the composer when creation actually succeeded so typed text isn't lost
      if (succeeded) {
        setIsAddingCard(false)
      }
    } finally {
      isSavingCardRef.current = false
      setIsSavingCard(false)
    }
  }

  const isWipExceeded =
    column.wipLimit !== undefined &&
    column.wipLimit > 0 &&
    column.cards.length > column.wipLimit

  const showComposer = column.cards.length === 0 || isAddingCard

  // Solid opaque surfaces prevent Android elevation bleed inside columns.
  const columnBg = isWipExceeded
    ? theme.isDark
      ? '#1d141c'
      : '#fff5f6'
    : theme.isDark
    ? '#162032'
    : '#f8fafc'

  return (
    <View
      style={[
        styles.column,
        {
          width,
          backgroundColor: columnBg,
          borderColor: isWipExceeded
            ? theme.isDark
              ? '#dc2626'
              : '#ef4444'
            : theme.columnBorder,
          borderWidth: isWipExceeded ? 1.5 : 1,
          shadowColor: '#0f172a',
          shadowOpacity: theme.isDark ? 0.22 : 0.06,
          elevation: 1,
        },
      ]}
    >
      {/* Lane Header Card */}
      <View
        style={[
          styles.headerCard,
          {
            backgroundColor: theme.columnHeaderBg,
            borderColor: isWipExceeded
              ? theme.isDark
                ? '#dc2626'
                : '#ef4444'
              : theme.columnHeaderBorder,
            borderWidth: isWipExceeded ? 1.5 : 1,
          },
        ]}
      >
        <View style={styles.headerRow}>
          <View style={styles.headerLeft}>
            <View style={styles.titleRow}>
              <View
                style={[styles.accentDot, { backgroundColor: getAccentHex(column.accent) }]}
              />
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
                    setEditingTitle(column.title)
                    setIsEditingTitle(true)
                  }}
                  style={styles.flexShrink}
                >
                  <Text
                    numberOfLines={1}
                    style={[styles.columnTitle, { color: theme.textTitle }]}
                  >
                    {column.title}
                  </Text>
                </Pressable>
              )}
            </View>

            <View style={styles.metaRow}>
              <Text style={[styles.metaText, { color: theme.textMuted }]}>
                {column.cards.length} {column.cards.length === 1 ? 'card' : 'cards'}
              </Text>
              <Text style={[styles.metaText, { color: theme.textSubtle }]}>•</Text>
              <Text style={[styles.metaText, { color: theme.textMuted }]}>WIP Limit:</Text>
              {isEditingWip ? (
                <TextInput
                  autoFocus
                  keyboardType="number-pad"
                  value={wipInput}
                  onChangeText={(text) => setWipInput(text.replace(/[^0-9]/g, ''))}
                  onBlur={saveWipLimit}
                  onSubmitEditing={saveWipLimit}
                  placeholder="None"
                  placeholderTextColor={theme.textSubtle}
                  maxLength={4}
                  style={[
                    styles.wipInput,
                    {
                      backgroundColor: theme.surface,
                      borderColor: theme.accent,
                      color: theme.textTitle,
                    },
                  ]}
                />
              ) : (
                <Pressable
                  onPress={() => setIsEditingWip(true)}
                  hitSlop={8}
                  style={[
                    styles.wipButton,
                    { borderBottomColor: theme.surfaceBorder },
                  ]}
                >
                  <Text
                    style={[
                      styles.wipValue,
                      {
                        color: isWipExceeded ? theme.dangerText : theme.textMain,
                      },
                    ]}
                  >
                    {column.wipLimit !== undefined && column.wipLimit > 0
                      ? column.wipLimit
                      : 'None'}
                  </Text>
                </Pressable>
              )}
            </View>
          </View>

          <Pressable
            onPress={() => onDeleteColumn(column.id)}
            hitSlop={8}
            accessibilityLabel={`Delete ${column.title}`}
            style={({ pressed }) => [
              styles.deleteBtn,
              pressed && { backgroundColor: theme.dangerSoft },
            ]}
          >
            <X size={16} color={theme.textSubtle} />
          </Pressable>
        </View>
      </View>

      {/* Cards Stack */}
      <View style={styles.cardsStack}>
        {column.cards.map((card) => (
          <KanbanCard
            key={card.id}
            card={card}
            columnId={column.id}
            theme={theme}
            localDueTime={localDueTimes?.[card.id]}
            onDeleteCard={onDeleteCard}
            onUpdateCard={onUpdateCard}
            onOpenDuePicker={onOpenDuePicker}
            onOpenProgressPicker={onOpenProgressPicker}
            onOpenMoveSheet={onOpenMoveSheet}
          />
        ))}
      </View>

      {/* Add Card Composer or Trigger */}
      {showComposer ? (
        <View
          style={[
            styles.composer,
            {
              backgroundColor: theme.cardBg,
              borderColor: theme.surfaceBorder,
            },
          ]}
        >
          <TextInput
            autoFocus={isAddingCard}
            value={newCardTitle}
            onChangeText={(text) => onUpdateNewCardTitle(column.id, text)}
            onSubmitEditing={() => classificationInputRef.current?.focus()}
            submitBehavior="submit"
            placeholder="Add a new card title..."
            placeholderTextColor={theme.textSubtle}
            returnKeyType="next"
            style={[
              styles.composerInput,
              {
                backgroundColor: theme.surface,
                borderColor: theme.surfaceBorder,
                color: theme.textTitle,
              },
            ]}
          />
          <TextInput
            ref={classificationInputRef}
            value={newCardClassification}
            onChangeText={(text) => onUpdateNewCardClassification(column.id, text)}
            onSubmitEditing={handleSaveCard}
            placeholder="Classification, e.g. Planning"
            placeholderTextColor={theme.textSubtle}
            returnKeyType="done"
            style={[
              styles.composerInput,
              styles.composerSecond,
              {
                backgroundColor: theme.cardBg,
                borderColor: theme.surfaceBorder,
                color: theme.textMain,
              },
            ]}
          />
          <View style={styles.composerActions}>
            <Pressable
              onPress={handleSaveCard}
              disabled={isSavingCard}
              style={({ pressed }) => [
                styles.saveBtn,
                {
                  backgroundColor: theme.primaryBtnBg,
                  opacity: isSavingCard ? 0.65 : pressed ? 0.88 : 1,
                },
              ]}
            >
              <Plus size={15} color={theme.primaryBtnText} />
              <Text style={[styles.saveBtnText, { color: theme.primaryBtnText }]}>
                Save card
              </Text>
            </Pressable>
            {column.cards.length > 0 ? (
              <Pressable
                onPress={() => setIsAddingCard(false)}
                accessibilityLabel="Cancel"
                style={[styles.cancelBtn, { backgroundColor: theme.surfaceMuted }]}
              >
                <X size={16} color={theme.textMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : (
        <Pressable
          onPress={() => setIsAddingCard(true)}
          style={({ pressed }) => [
            styles.addTrigger,
            {
              borderColor: theme.surfaceBorder,
              backgroundColor: theme.isDark
                ? 'rgba(15, 23, 42, 0.35)'
                : 'rgba(248, 250, 252, 0.6)',
              opacity: pressed ? 0.72 : 1,
            },
          ]}
        >
          <Plus size={15} color={theme.textMuted} />
          <Text style={[styles.addTriggerText, { color: theme.textMuted }]}>
            Add card
          </Text>
        </Pressable>
      )}
    </View>
  )
})

const styles = StyleSheet.create({
  column: {
    borderRadius: 24,
    borderWidth: 1,
    padding: 12,
    overflow: 'hidden',
    shadowOffset: { width: 0, height: 4 },
    shadowRadius: 12,
    elevation: 1,
  },
  headerCard: {
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerLeft: {
    flex: 1,
    minWidth: 0,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  accentDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  flexShrink: {
    flexShrink: 1,
  },
  columnTitle: {
    fontSize: 15,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  titleInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    fontSize: 14,
    fontWeight: '600',
  },
  metaRow: {
    marginTop: 6,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 5,
  },
  metaText: {
    fontSize: 12,
  },
  wipInput: {
    width: 48,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    textAlign: 'center',
    fontSize: 12,
    fontWeight: '600',
  },
  wipButton: {
    borderBottomWidth: 1,
    borderStyle: 'dashed',
  },
  wipValue: {
    fontSize: 12,
    fontWeight: '700',
  },
  deleteBtn: {
    padding: 5,
    borderRadius: 999,
  },
  cardsStack: {
    gap: 12,
  },
  composer: {
    marginTop: 12,
    borderRadius: 22,
    borderWidth: 1,
    borderStyle: 'dashed',
    padding: 12,
  },
  composerInput: {
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
  },
  composerSecond: {
    marginTop: 8,
  },
  composerActions: {
    marginTop: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  saveBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderRadius: 14,
    paddingVertical: 11,
  },
  saveBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  cancelBtn: {
    borderRadius: 14,
    padding: 11,
  },
  addTrigger: {
    marginTop: 12,
    borderRadius: 22,
    borderWidth: 1,
    borderStyle: 'dashed',
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  addTriggerText: {
    fontSize: 14,
    fontWeight: '600',
  },
})
