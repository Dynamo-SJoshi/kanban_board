import AsyncStorage from '@react-native-async-storage/async-storage'
import type { Card, CardUpdateInput, Column } from '../types/kanban'

export type BoardSnapshot = {
  boardId: string
  columns: Column[]
  earlyCompletionsCount: number
  cachedAt: string
}

export type PositionChange = {
  cardId: string
  columnId: string
  position: number
}

export type OutboxPayload =
  | {
      type: 'add_column'
      tempId: string
      boardId: string
      title: string
      accent: string
      position: number
    }
  | {
      type: 'rename_column'
      columnId: string
      title: string
    }
  | {
      type: 'update_wip'
      columnId: string
      wipLimit: number | null
    }
  | {
      type: 'delete_column'
      columnId: string
    }
  | {
      type: 'add_card'
      tempId: string
      columnId: string
      title: string
      classification: string
      position: number
    }
  | {
      type: 'update_card'
      cardId: string
      updates: CardUpdateInput
    }
  | {
      type: 'delete_card'
      cardId: string
    }
  | {
      type: 'move_positions'
      changes: PositionChange[]
    }
  | {
      type: 'record_early_completion'
      cardId: string
    }

export type OutboxOp = OutboxPayload & {
  id: string
  createdAt: string
  attempts: number
}

const BOARD_CACHE_PREFIX = '@northstar:board-cache:'
const OUTBOX_PREFIX = '@northstar:outbox:'
const TEMP_ID_MAP_PREFIX = '@northstar:temp-ids:'

// Serialize AsyncStorage read-modify-write ops so concurrent UI taps
// and background workers never overwrite each other's queued mutations.
let storageChain: Promise<unknown> = Promise.resolve()

function withStorageLock<T>(task: () => Promise<T>): Promise<T> {
  const run = storageChain.then(task, task)
  storageChain = run.catch(() => {})
  return run
}

export function isTempId(id: string): boolean {
  return id.startsWith('local-col-') || id.startsWith('local-card-')
}

export function makeTempColumnId(): string {
  return `local-col-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

export function makeTempCardId(): string {
  return `local-card-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

function makeOpId(): string {
  return `op-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
}

export async function loadCachedBoard(userId: string): Promise<BoardSnapshot | null> {
  try {
    const raw = await AsyncStorage.getItem(`${BOARD_CACHE_PREFIX}${userId}`)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const snap = parsed as Partial<BoardSnapshot>
    if (typeof snap.boardId !== 'string' || !Array.isArray(snap.columns)) return null
    return {
      boardId: snap.boardId,
      columns: snap.columns,
      earlyCompletionsCount:
        typeof snap.earlyCompletionsCount === 'number' ? snap.earlyCompletionsCount : 0,
      cachedAt: typeof snap.cachedAt === 'string' ? snap.cachedAt : new Date().toISOString(),
    }
  } catch {
    return null
  }
}

export async function saveCachedBoard(
  userId: string,
  snapshot: Omit<BoardSnapshot, 'cachedAt'>,
): Promise<void> {
  try {
    const payload: BoardSnapshot = {
      ...snapshot,
      cachedAt: new Date().toISOString(),
    }
    await AsyncStorage.setItem(`${BOARD_CACHE_PREFIX}${userId}`, JSON.stringify(payload))
  } catch {
    // Non-fatal: storage quota or transient serialization issue
  }
}

export async function loadOutbox(userId: string): Promise<OutboxOp[]> {
  try {
    const raw = await AsyncStorage.getItem(`${OUTBOX_PREFIX}${userId}`)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as OutboxOp[]) : []
  } catch {
    return []
  }
}

export async function saveOutbox(userId: string, ops: OutboxOp[]): Promise<void> {
  if (ops.length === 0) {
    await AsyncStorage.removeItem(`${OUTBOX_PREFIX}${userId}`)
    return
  }
  await AsyncStorage.setItem(`${OUTBOX_PREFIX}${userId}`, JSON.stringify(ops))
}

export async function loadTempIdMap(userId: string): Promise<Record<string, string>> {
  try {
    const raw = await AsyncStorage.getItem(`${TEMP_ID_MAP_PREFIX}${userId}`)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, string>
  } catch {
    return {}
  }
}

export async function saveTempIdMap(
  userId: string,
  map: Record<string, string>,
): Promise<void> {
  if (Object.keys(map).length === 0) {
    await AsyncStorage.removeItem(`${TEMP_ID_MAP_PREFIX}${userId}`)
    return
  }
  await AsyncStorage.setItem(`${TEMP_ID_MAP_PREFIX}${userId}`, JSON.stringify(map))
}

/**
 * Replaces every reference to `tempId` with the real Supabase UUID `realId`
 * inside all remaining queued operations.
 */
export function rewriteTempIdInOutbox(
  ops: OutboxOp[],
  tempId: string,
  realId: string,
): OutboxOp[] {
  return ops.map((op) => {
    switch (op.type) {
      case 'rename_column':
      case 'update_wip':
      case 'delete_column':
        return op.columnId === tempId ? { ...op, columnId: realId } : op
      case 'add_card':
        return op.columnId === tempId ? { ...op, columnId: realId } : op
      case 'update_card':
      case 'delete_card':
      case 'record_early_completion':
        return op.cardId === tempId ? { ...op, cardId: realId } : op
      case 'move_positions':
        return {
          ...op,
          changes: op.changes.map((c) => ({
            cardId: c.cardId === tempId ? realId : c.cardId,
            columnId: c.columnId === tempId ? realId : c.columnId,
            position: c.position,
          })),
        }
      default:
        return op
    }
  })
}

/**
 * Compacts a newly enqueued mutation against existing queued items so offline
 * churn (create + rename + delete, repeated edits, rapid drags) stays minimal.
 */
function compactAndAppend(existing: OutboxOp[], payload: OutboxPayload): OutboxOp[] {
  const newOp: OutboxOp = {
    ...payload,
    id: makeOpId(),
    createdAt: new Date().toISOString(),
    attempts: 0,
  }

  // Merge rename_column into an unsynced add_column or previous rename_column
  if (payload.type === 'rename_column') {
    for (let i = existing.length - 1; i >= 0; i--) {
      const op = existing[i]
      if (op.type === 'add_column' && op.tempId === payload.columnId) {
        const copy = [...existing]
        copy[i] = { ...op, title: payload.title }
        return copy
      }
      if (op.type === 'rename_column' && op.columnId === payload.columnId) {
        const copy = [...existing]
        copy[i] = { ...op, title: payload.title }
        return copy
      }
    }
    return [...existing, newOp]
  }

  // Merge update_wip into latest update_wip for same column
  if (payload.type === 'update_wip') {
    for (let i = existing.length - 1; i >= 0; i--) {
      const op = existing[i]
      if (op.type === 'update_wip' && op.columnId === payload.columnId) {
        const copy = [...existing]
        copy[i] = { ...op, wipLimit: payload.wipLimit }
        return copy
      }
    }
    return [...existing, newOp]
  }

  // Deleting a column cancels obsolete queued ops targeting it and its local cards
  // (for real server IDs, we still append delete_column to remove it remotely).
  if (payload.type === 'delete_column') {
    const localCardIds = new Set<string>()
    for (const op of existing) {
      if (op.type === 'add_card' && op.columnId === payload.columnId) {
        localCardIds.add(op.tempId)
      }
    }

    const pruned = existing
      .filter((op) => {
        if (op.type === 'add_column' && op.tempId === payload.columnId) return false
        if (
          (op.type === 'rename_column' ||
            op.type === 'update_wip' ||
            op.type === 'add_card') &&
          op.columnId === payload.columnId
        ) {
          return false
        }
        if (
          (op.type === 'update_card' ||
            op.type === 'delete_card' ||
            op.type === 'record_early_completion') &&
          localCardIds.has(op.cardId)
        ) {
          return false
        }
        if (op.type === 'delete_column' && op.columnId === payload.columnId) {
          return false
        }
        return true
      })
      .map((op) =>
        op.type === 'move_positions'
          ? {
              ...op,
              changes: op.changes.filter(
                (c) => c.columnId !== payload.columnId && !localCardIds.has(c.cardId),
              ),
            }
          : op,
      )
      .filter((op) => op.type !== 'move_positions' || op.changes.length > 0)

    return isTempId(payload.columnId) ? pruned : [...pruned, newOp]
  }

  // Merge update_card into existing update_card for the same card
  if (payload.type === 'update_card') {
    for (let i = existing.length - 1; i >= 0; i--) {
      const op = existing[i]
      if (op.type === 'update_card' && op.cardId === payload.cardId) {
        const copy = [...existing]
        copy[i] = { ...op, updates: { ...op.updates, ...payload.updates } }
        return copy
      }
    }
    return [...existing, newOp]
  }

  // Deleting a local-only card cancels its add/update/early/move ops
  if (payload.type === 'delete_card') {
    if (isTempId(payload.cardId)) {
      return existing
        .filter((op) => {
          if (op.type === 'add_card' && op.tempId === payload.cardId) return false
          if (
            (op.type === 'update_card' ||
              op.type === 'delete_card' ||
              op.type === 'record_early_completion') &&
            op.cardId === payload.cardId
          ) {
            return false
          }
          return true
        })
        .map((op) =>
          op.type === 'move_positions'
            ? { ...op, changes: op.changes.filter((c) => c.cardId !== payload.cardId) }
            : op,
        )
        .filter((op) => op.type !== 'move_positions' || op.changes.length > 0)
    }
    // Remove superseded pending updates for the deleted server card
    const cleaned = existing.filter(
      (op) => !(op.type === 'update_card' && op.cardId === payload.cardId),
    )
    return [...cleaned, newOp]
  }

  // Deduplicate record_early_completion for same cardId
  if (payload.type === 'record_early_completion') {
    if (
      existing.some(
        (op) => op.type === 'record_early_completion' && op.cardId === payload.cardId,
      )
    ) {
      return existing
    }
    return [...existing, newOp]
  }

  // Merge latest move_positions per cardId
  if (payload.type === 'move_positions') {
    if (payload.changes.length === 0) return existing
    const byCard = new Map<string, PositionChange>()
    const others: OutboxOp[] = []

    for (const op of existing) {
      if (op.type === 'move_positions') {
        for (const c of op.changes) byCard.set(c.cardId, c)
      } else {
        others.push(op)
      }
    }
    for (const c of payload.changes) {
      byCard.set(c.cardId, c)
    }

    return [
      ...others,
      {
        ...payload,
        id: newOp.id,
        createdAt: newOp.createdAt,
        attempts: newOp.attempts,
        changes: Array.from(byCard.values()),
      },
    ]
  }

  return [...existing, newOp]
}

export function enqueueOutboxOp(
  userId: string,
  payload: OutboxPayload,
): Promise<OutboxOp[]> {
  return withStorageLock(async () => {
    const existing = await loadOutbox(userId)
    const next = compactAndAppend(existing, payload)
    await saveOutbox(userId, next)
    return next
  })
}

export function replaceOutbox(userId: string, ops: OutboxOp[]): Promise<void> {
  return withStorageLock(async () => {
    await saveOutbox(userId, ops)
  })
}

export function applyTempIdMapToColumns(
  columns: Column[],
  idMap: Record<string, string>,
): Column[] {
  if (Object.keys(idMap).length === 0) return columns
  return columns.map((col) => ({
    ...col,
    id: idMap[col.id] ?? col.id,
    cards: col.cards.map((card) => ({
      ...card,
      id: idMap[card.id] ?? card.id,
    })),
  }))
}

/**
 * Replays pending outbox mutations on top of a fresh server board snapshot so
 * unsynced offline edits are never clobbered by a foreground/reconnect refetch.
 */
export function applyOutboxToColumns(serverColumns: Column[], ops: OutboxOp[]): Column[] {
  let next: Column[] = serverColumns.map((col) => ({
    ...col,
    cards: col.cards.map((c) => ({ ...c })),
  }))

  for (const op of ops) {
    switch (op.type) {
      case 'add_column': {
        if (!next.some((c) => c.id === op.tempId)) {
          next.push({
            id: op.tempId,
            title: op.title,
            accent: op.accent,
            position: op.position,
            cards: [],
          })
          next.sort((a, b) => a.position - b.position)
        }
        break
      }
      case 'rename_column': {
        next = next.map((c) => (c.id === op.columnId ? { ...c, title: op.title } : c))
        break
      }
      case 'update_wip': {
        next = next.map((c) =>
          c.id === op.columnId
            ? { ...c, wipLimit: op.wipLimit ?? undefined }
            : c,
        )
        break
      }
      case 'delete_column': {
        next = next.filter((c) => c.id !== op.columnId)
        break
      }
      case 'add_card': {
        next = next.map((col) => {
          if (col.id !== op.columnId) return col
          if (col.cards.some((c) => c.id === op.tempId)) return col
          return {
            ...col,
            cards: [
              ...col.cards,
              {
                id: op.tempId,
                title: op.title,
                classification: op.classification,
                position: op.position,
                progress: 'Yet to be started',
              },
            ].sort((a, b) => a.position - b.position),
          }
        })
        break
      }
      case 'update_card': {
        next = next.map((col) => ({
          ...col,
          cards: col.cards.map((card): Card => {
            if (card.id !== op.cardId) return card
            return {
              ...card,
              title: op.updates.title !== undefined ? op.updates.title : card.title,
              classification:
                op.updates.classification !== undefined
                  ? op.updates.classification
                  : card.classification,
              description:
                op.updates.description === null
                  ? undefined
                  : op.updates.description !== undefined
                  ? op.updates.description
                  : card.description,
              due:
                op.updates.due === null
                  ? undefined
                  : op.updates.due !== undefined
                  ? op.updates.due
                  : card.due,
              progress:
                op.updates.progress !== undefined
                  ? op.updates.progress
                  : card.progress,
            }
          }),
        }))
        break
      }
      case 'delete_card': {
        next = next.map((col) => ({
          ...col,
          cards: col.cards.filter((c) => c.id !== op.cardId),
        }))
        break
      }
      case 'move_positions': {
        const changeMap = new Map(op.changes.map((c) => [c.cardId, c]))
        const movingCards = new Map<string, Card>()

        next = next.map((col) => ({
          ...col,
          cards: col.cards.filter((c) => {
            if (changeMap.has(c.id)) {
              movingCards.set(c.id, c)
              return false
            }
            return true
          }),
        }))

        for (const change of op.changes) {
          const card = movingCards.get(change.cardId)
          if (!card) continue
          next = next.map((col) =>
            col.id === change.columnId
              ? {
                  ...col,
                  cards: [...col.cards, { ...card, position: change.position }].sort(
                    (a, b) => a.position - b.position,
                  ),
                }
              : col,
          )
        }
        break
      }
      case 'record_early_completion':
        break
    }
  }

  return next
}
