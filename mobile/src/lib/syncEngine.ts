import NetInfo from '@react-native-community/netinfo'
import { isSupabaseConfigured, supabase } from './supabase'
import {
  parseCardMetadata,
  serializeCardMetadata,
  type CardRow,
  type ColumnRow,
} from '../types/kanban'
import {
  isTempId,
  loadOutbox,
  loadTempIdMap,
  replaceOutbox,
  rewriteTempIdInOutbox,
  saveTempIdMap,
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

async function executeSingleOp(
  op: OutboxOp,
  userId: string,
): Promise<{
  mapped?: { tempId: string; realId: string }
  earlyCount?: number
  skip?: boolean
}> {
  switch (op.type) {
    case 'add_column': {
      const { data, error } = await supabase
        .from('columns')
        .insert({
          board_id: op.boardId,
          owner_id: userId,
          title: op.title,
          accent: op.accent,
          position: op.position,
        })
        .select('id')
        .single<Pick<ColumnRow, 'id'>>()

      if (error) throw error
      return { mapped: { tempId: op.tempId, realId: data.id } }
    }

    case 'rename_column': {
      if (isTempId(op.columnId)) {
        // Parent add_column hasn't resolved yet; skip until retried or drop if orphaned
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
      const { data, error } = await supabase
        .from('cards')
        .insert({
          column_id: op.columnId,
          owner_id: userId,
          title: op.title,
          classification: op.classification,
          position: op.position,
        })
        .select('id')
        .single<Pick<CardRow, 'id'>>()

      if (error) throw error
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
      if (readyChanges.length === 0) return { skip: true }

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
      return {}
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

  let ops = await loadOutbox(userId)
  if (ops.length === 0) {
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
      remainingCount: ops.length,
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
      remainingCount: ops.length,
      droppedCount: 0,
      idMap: {},
      skippedOffline: true,
    }
  }

  const idMap = await loadTempIdMap(userId)
  const newlyMapped: Record<string, string> = {}
  let syncedCount = 0
  let droppedCount = 0
  let latestEarlyCount: number | undefined
  let lastError: string | undefined

  while (ops.length > 0) {
    const currentOp = ops[0]
    try {
      const outcome = await executeSingleOp(currentOp, userId)
      ops = ops.slice(1)

      if (outcome.mapped) {
        const { tempId, realId } = outcome.mapped
        idMap[tempId] = realId
        newlyMapped[tempId] = realId
        ops = rewriteTempIdInOutbox(ops, tempId, realId)
        await saveTempIdMap(userId, idMap)
      }

      if (outcome.earlyCount !== undefined) {
        latestEarlyCount = outcome.earlyCount
      }

      if (!outcome.skip) {
        syncedCount++
      }

      // Persist progress after every single op so an OS kill mid-flush never re-uploads completed items.
      await replaceOutbox(userId, ops)
    } catch (err) {
      const { message } = extractErrorInfo(err)
      lastError = message

      if (isNetworkLikeError(err)) {
        // Stop immediately on connectivity loss — retry intact queue when back online.
        return {
          syncedCount,
          remainingCount: ops.length,
          droppedCount,
          idMap: newlyMapped,
          latestEarlyCount,
          skippedOffline: true,
          lastError: message,
        }
      }

      // Permanent 4xx / orphaned op: retry a bounded number of times then drop
      // so one bad mutation cannot permanently block all subsequent queued changes.
      const nextAttempts = currentOp.attempts + 1
      if (nextAttempts >= MAX_NON_NETWORK_ATTEMPTS) {
        ops = ops.slice(1)
        droppedCount++
        await replaceOutbox(userId, ops)
      } else {
        ops = [{ ...currentOp, attempts: nextAttempts }, ...ops.slice(1)]
        await replaceOutbox(userId, ops)
        return {
          syncedCount,
          remainingCount: ops.length,
          droppedCount,
          idMap: newlyMapped,
          latestEarlyCount,
          skippedOffline: false,
          lastError: message,
        }
      }
    }
  }

  // Queue fully drained: clear temp-ID map safely.
  if (Object.keys(idMap).length > 0) {
    await saveTempIdMap(userId, {})
  }

  return {
    syncedCount,
    remainingCount: 0,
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
