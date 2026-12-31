import NetInfo from '@react-native-community/netinfo'
import { isSupabaseConfigured, supabase } from './supabase'
import {
  parseCardMetadata,
  serializeCardMetadata,
  type CardRow,
  type ColumnRow,
} from '../types/kanban'
import {
  isStorageQuotaError,
  isTempId,
  loadOutbox,
  loadTempIdMap,
  makeClientUuid,
  removeOutboxOpById,
  rewriteTempIdInOutbox,
  saveTempIdMap,
  updateOutboxOpById,
  type OutboxOp,
} from './offlineStore'

export type FlushResult = {
  syncedCount: number
  remainingCount: number
  droppedCount: number
  idMap: Record<string, string>
  latestEarlyCount?: number
  skippedOffline: boolean
  lastError?: string
}

const MAX_NON_NETWORK_ATTEMPTS = 3

// Process-wide mutex so foreground reconnect, AppState resume, manual sync,
// and headless WorkManager background runs never double-upload the same op.
let flushChain: Promise<FlushResult> = Promise.resolve({
  syncedCount: 0,
  remainingCount: 0,
  droppedCount: 0,
  idMap: {},
  skippedOffline: false,
})

function extractErrorInfo(error: unknown): { message: string; code?: string; status?: number } {
  if (!error || typeof error !== 'object') {
    return { message: String(error ?? 'Unknown error') }
  }
  const rec = error as Record<string, unknown>
  return {
    message: typeof rec.message === 'string' ? rec.message : 'Unknown error',
    code: typeof rec.code === 'string' ? rec.code : undefined,
    status: typeof rec.status === 'number' ? rec.status : undefined,
  }
}

function isTempPendingError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  return (error as { isTempPending?: unknown }).isTempPending === true
}

export function isNetworkLikeError(error: unknown): boolean {
  const { message, code, status } = extractErrorInfo(error)
  const lower = message.toLowerCase()

  if (status !== undefined && (status === 0 || status === 408 || status === 429 || status >= 500)) {
    return true
  }
  if (code === 'PGRST000' || code === 'PGRST002' || code === 'PGRST003') {
    return true
  }
  return (
    lower.includes('network request failed') ||
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('offline') ||
    lower.includes('econnreset') ||
    lower.includes('enotfound') ||
    lower.includes('connection')
  )
}

export async function isDeviceOnline(): Promise<boolean> {
  try {
    const state = await NetInfo.fetch()
    // Treat `isInternetReachable === null` as possibly online (Android sets null briefly on wake)
    return state.isConnected !== false && state.isInternetReachable !== false
  } catch {
    return true
  }
}

function getMissingParentTempId(
  op: OutboxOp,
  liveOps: readonly OutboxOp[],
  droppedTempIds: ReadonlySet<string>,
): string | null {
  const hasProducer = (tempId: string): boolean =>
    !droppedTempIds.has(tempId) &&
    liveOps.some(
      (candidate) =>
        (candidate.type === 'add_column' || candidate.type === 'add_card') &&
        candidate.tempId === tempId,
    )

  switch (op.type) {
    case 'rename_column':
    case 'update_wip':
    case 'add_card':
      return isTempId(op.columnId) && !hasProducer(op.columnId) ? op.columnId : null
    case 'update_card':
    case 'record_early_completion':
      return isTempId(op.cardId) && !hasProducer(op.cardId) ? op.cardId : null
    default:
      return null
  }
}

async function ensureClientIdForInsert(userId: string, op: OutboxOp): Promise<string | undefined> {
  if (op.type !== 'add_column' && op.type !== 'add_card') return undefined
  if (op.clientId) return op.clientId
  const generated = makeClientUuid()
  // Persist the generated UUID before the network request so any OS kill or
  // retry sends the exact same primary key (idempotent insert).
  await updateOutboxOpById(userId, op.id, (existing) =>
    existing.type === 'add_column' || existing.type === 'add_card'
      ? { ...existing, clientId: generated }
      : existing,
  )
  return generated
}

async function executeSingleOp(
  op: OutboxOp,
  userId: string,
  clientId?: string,
): Promise<{
  mapped?: { tempId: string; realId: string }
  earlyCount?: number
  skip?: boolean
  remainingChanges?: { cardId: string; columnId: string; position: number }[]
}> {
  switch (op.type) {
    case 'add_column': {
      const insertId = clientId ?? op.clientId ?? makeClientUuid()
      const { data, error } = await supabase
        .from('columns')
        .insert({
          id: insertId,
          board_id: op.boardId,
          owner_id: userId,
          title: op.title,
          accent: op.accent,
          position: op.position,
        })
        .select('id')
        .single<Pick<ColumnRow, 'id'>>()

      if (error) {
        // Unique constraint violation on client-generated UUID means a prior
        // timed-out request already succeeded on the server — treat as idempotent success.
        if (extractErrorInfo(error).code === '23505') {
          return { mapped: { tempId: op.tempId, realId: insertId } }
        }
        throw error
      }
      return { mapped: { tempId: op.tempId, realId: data.id } }
    }

    case 'rename_column': {
      if (isTempId(op.columnId)) {
        throw Object.assign(new Error('Parent column not yet synced'), { isTempPending: true })
      }
      const { error } = await supabase
        .from('columns')
        .update({ title: op.title })
        .eq('id', op.columnId)
        .eq('owner_id', userId)
      if (error) throw error
      return {}
    }

    case 'update_wip': {
      if (isTempId(op.columnId)) {
        throw Object.assign(new Error('Parent column not yet synced'), { isTempPending: true })
      }
      const { error } = await supabase
        .from('columns')
        .update({ wip_limit: op.wipLimit })
        .eq('id', op.columnId)
        .eq('owner_id', userId)
      if (error) throw error
      return {}
    }

    case 'delete_column': {
      if (isTempId(op.columnId)) return { skip: true }
      const { error } = await supabase
        .from('columns')
        .delete()
        .eq('id', op.columnId)
        .eq('owner_id', userId)
      if (error) throw error
      return {}
    }

    case 'add_card': {
      if (isTempId(op.columnId)) {
        throw Object.assign(new Error('Parent column not yet synced'), { isTempPending: true })
      }
      const insertId = clientId ?? op.clientId ?? makeClientUuid()
      const { data, error } = await supabase
        .from('cards')
        .insert({
          id: insertId,
          column_id: op.columnId,
          owner_id: userId,
          title: op.title,
          classification: op.classification,
          position: op.position,
        })
        .select('id')
        .single<Pick<CardRow, 'id'>>()

      if (error) {
        if (extractErrorInfo(error).code === '23505') {
          return { mapped: { tempId: op.tempId, realId: insertId } }
        }
        throw error
      }
      return { mapped: { tempId: op.tempId, realId: data.id } }
    }

    case 'update_card': {
      if (isTempId(op.cardId)) {
        throw Object.assign(new Error('Parent card not yet synced'), { isTempPending: true })
      }
      // Fetch latest server row before merging so offline edits never clobber
      // unrelated fields changed on another device.
      const { data: existing, error: fetchError } = await supabase
        .from('cards')
        .select('id, column_id, title, description, due, classification, position')
        .eq('id', op.cardId)
        .eq('owner_id', userId)
        .maybeSingle<CardRow>()

      if (fetchError) throw fetchError
      if (!existing) {
        // Card was deleted remotely on another device
        return { skip: true }
      }

      const currentCard = parseCardMetadata(existing)
      const newTitle = op.updates.title !== undefined ? op.updates.title : currentCard.title
      const newClassification =
        op.updates.classification !== undefined
          ? op.updates.classification
          : currentCard.classification
      const newDescription =
        op.updates.description === null
          ? undefined
          : op.updates.description !== undefined
          ? op.updates.description
          : currentCard.description
      const newDue =
        op.updates.due === null
          ? undefined
          : op.updates.due !== undefined
          ? op.updates.due
          : currentCard.due
      const newProgress =
        op.updates.progress !== undefined
          ? op.updates.progress
          : (currentCard.progress ?? 'Yet to be started')

      const { error } = await supabase
        .from('cards')
        .update({
          title: newTitle,
          classification: newClassification,
          description: serializeCardMetadata(newDescription, newDue, newProgress),
          due: newDue || null,
        })
        .eq('id', op.cardId)
        .eq('owner_id', userId)

      if (error) throw error
      return {}
    }

    case 'delete_card': {
      if (isTempId(op.cardId)) return { skip: true }
      const { error } = await supabase
        .from('cards')
        .delete()
        .eq('id', op.cardId)
        .eq('owner_id', userId)
      if (error) throw error
      return {}
    }

    case 'move_positions': {
      const readyChanges = op.changes.filter(
        (c) => !isTempId(c.cardId) && !isTempId(c.columnId),
      )
      const pendingChanges = op.changes.filter(
        (c) => isTempId(c.cardId) || isTempId(c.columnId),
      )
      if (readyChanges.length === 0) return { skip: true, remainingChanges: pendingChanges }

      const results = await Promise.all(
        readyChanges.map((change) =>
          supabase
            .from('cards')
            .update({ column_id: change.columnId, position: change.position })
            .eq('id', change.cardId)
            .eq('owner_id', userId),
        ),
      )
      const failed = results.find((r) => r.error)
      if (failed?.error) throw failed.error
      return pendingChanges.length > 0 ? { remainingChanges: pendingChanges } : {}
    }

    case 'record_early_completion': {
      if (isTempId(op.cardId)) {
        throw Object.assign(new Error('Parent card not yet synced'), { isTempPending: true })
      }
      const { data: nextCount, error } = await supabase.rpc('record_early_completion', {
        p_card_id: op.cardId,
      })
      if (error) throw error
      return {
        earlyCount: typeof nextCount === 'number' ? nextCount : undefined,
      }
    }
  }
}

async function flushOutboxInternal(userId: string): Promise<FlushResult> {
  if (!isSupabaseConfigured) {
    return {
      syncedCount: 0,
      remainingCount: 0,
      droppedCount: 0,
      idMap: {},
      skippedOffline: true,
    }
  }

  let liveOps = await loadOutbox(userId)
  if (liveOps.length === 0) {
    return {
      syncedCount: 0,
      remainingCount: 0,
      droppedCount: 0,
      idMap: {},
      skippedOffline: false,
    }
  }

  const online = await isDeviceOnline()
  if (!online) {
    return {
      syncedCount: 0,
      remainingCount: liveOps.length,
      droppedCount: 0,
      idMap: {},
      skippedOffline: true,
    }
  }

  // Safety: never replay User A's queued mutations under User B's session.
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession()
  if (sessionError || !sessionData.session?.user || sessionData.session.user.id !== userId) {
    return {
      syncedCount: 0,
      remainingCount: liveOps.length,
      droppedCount: 0,
      idMap: {},
      skippedOffline: true,
    }
  }

  const idMap = await loadTempIdMap(userId)
  const newlyMapped: Record<string, string> = {}
  const droppedTempIds = new Set<string>()
  const visitedOpIds = new Set<string>()
  let syncedCount = 0
  let droppedCount = 0
  let latestEarlyCount: number | undefined
  let lastError: string | undefined

  while (liveOps.length > 0) {
    // Apply any already-known tempId mappings to the head snapshot view
    let currentOp = liveOps[0]
    for (const [tempId, realId] of Object.entries(idMap)) {
      const rewritten = rewriteTempIdInOutbox([currentOp], tempId, realId)
      currentOp = rewritten[0]
    }

    // Drop orphaned child ops immediately if their parent temp entity was dropped
    // or no longer exists anywhere in the queue.
    const orphanParentId = getMissingParentTempId(currentOp, liveOps, droppedTempIds)
    if (orphanParentId) {
      droppedCount++
      try {
        liveOps = await removeOutboxOpById(userId, currentOp.id)
      } catch (storageErr) {
        return {
          syncedCount,
          remainingCount: liveOps.length,
          droppedCount,
          idMap: newlyMapped,
          latestEarlyCount,
          skippedOffline: false,
          lastError: extractErrorInfo(storageErr).message,
        }
      }
      continue
    }

    // Guard against infinite loops if a temp child somehow sits ahead of its parent
    if (visitedOpIds.has(currentOp.id)) {
      break
    }
    visitedOpIds.add(currentOp.id)

    try {
      const clientId = await ensureClientIdForInsert(userId, currentOp)
      const outcome = await executeSingleOp(currentOp, userId, clientId)

      if (outcome.mapped) {
        const { tempId, realId } = outcome.mapped
        idMap[tempId] = realId
        newlyMapped[tempId] = realId
        await saveTempIdMap(userId, idMap)
      }

      if (outcome.earlyCount !== undefined) {
        latestEarlyCount = outcome.earlyCount
      }

      if (!outcome.skip) {
        syncedCount++
      }

      // If a mixed move_positions op synced its ready entries, keep only the
      // still-pending temp entries in the outbox so nothing is dropped.
      if (currentOp.type === 'move_positions' && outcome.remainingChanges && outcome.remainingChanges.length > 0) {
        const pendingLeft = outcome.remainingChanges
        liveOps = await updateOutboxOpById(userId, currentOp.id, (existing) =>
          existing.type === 'move_positions'
            ? { ...existing, changes: pendingLeft }
            : existing,
        )
        // If all entries were pending, leave it for after parent inserts resolve.
        if (outcome.skip) {
          continue
        }
      } else {
        // Atomically remove ONLY currentOp.id from the live outbox (and rewrite
        // any newly mapped tempId inside all remaining/concurrently-added ops).
        liveOps = await removeOutboxOpById(userId, currentOp.id, outcome.mapped)
      }
    } catch (err) {
      const { message } = extractErrorInfo(err)
      lastError = message

      if (isStorageQuotaError(err)) {
        return {
          syncedCount,
          remainingCount: liveOps.length,
          droppedCount,
          idMap: newlyMapped,
          latestEarlyCount,
          skippedOffline: false,
          lastError: message,
        }
      }

      if (isNetworkLikeError(err)) {
        // Stop immediately on connectivity loss — retry intact queue when back online.
        return {
          syncedCount,
          remainingCount: liveOps.length,
          droppedCount,
          idMap: newlyMapped,
          latestEarlyCount,
          skippedOffline: true,
          lastError: message,
        }
      }

      // If parent temp ID is still pending in the queue, drop if orphaned or stop cleanly
      if (isTempPendingError(err)) {
        const missing = getMissingParentTempId(currentOp, liveOps, droppedTempIds)
        if (missing) {
          droppedCount++
          try {
            liveOps = await removeOutboxOpById(userId, currentOp.id)
          } catch (storageErr) {
            return {
              syncedCount,
              remainingCount: liveOps.length,
              droppedCount,
              idMap: newlyMapped,
              latestEarlyCount,
              skippedOffline: false,
              lastError: extractErrorInfo(storageErr).message,
            }
          }
          continue
        }
        return {
          syncedCount,
          remainingCount: liveOps.length,
          droppedCount,
          idMap: newlyMapped,
          latestEarlyCount,
          skippedOffline: false,
          lastError: message,
        }
      }

      // Permanent 4xx / server rejection: retry a bounded number of times then drop
      // so one bad mutation cannot permanently block all subsequent queued changes.
      const nextAttempts = currentOp.attempts + 1
      if (nextAttempts >= MAX_NON_NETWORK_ATTEMPTS) {
        if (currentOp.type === 'add_column' || currentOp.type === 'add_card') {
          droppedTempIds.add(currentOp.tempId)
        }
        droppedCount++
        try {
          liveOps = await removeOutboxOpById(userId, currentOp.id)
        } catch (storageErr) {
          return {
            syncedCount,
            remainingCount: liveOps.length,
            droppedCount,
            idMap: newlyMapped,
            latestEarlyCount,
            skippedOffline: false,
            lastError: extractErrorInfo(storageErr).message,
          }
        }
      } else {
        try {
          liveOps = await updateOutboxOpById(userId, currentOp.id, (existing) => ({
            ...existing,
            attempts: nextAttempts,
          }))
        } catch (storageErr) {
          return {
            syncedCount,
            remainingCount: liveOps.length,
            droppedCount,
            idMap: newlyMapped,
            latestEarlyCount,
            skippedOffline: false,
            lastError: extractErrorInfo(storageErr).message,
          }
        }
        return {
          syncedCount,
          remainingCount: liveOps.length,
          droppedCount,
          idMap: newlyMapped,
          latestEarlyCount,
          skippedOffline: false,
          lastError: message,
        }
      }
    }
  }

  // Queue fully drained (confirmed against live storage): clear temp-ID map safely.
  if (liveOps.length === 0 && Object.keys(idMap).length > 0) {
    await saveTempIdMap(userId, {})
  }

  return {
    syncedCount,
    remainingCount: liveOps.length,
    droppedCount,
    idMap: newlyMapped,
    latestEarlyCount,
    skippedOffline: false,
    lastError,
  }
}

export function flushOutbox(userId: string): Promise<FlushResult> {
  const run = flushChain.then(
    () => flushOutboxInternal(userId),
    () => flushOutboxInternal(userId),
  )
  flushChain = run.catch(() => ({
    syncedCount: 0,
    remainingCount: 0,
    droppedCount: 0,
    idMap: {},
    skippedOffline: true,
  }))
  return run
}
