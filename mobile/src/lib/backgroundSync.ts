import { Platform } from 'react-native'
import * as TaskManager from 'expo-task-manager'
import * as BackgroundTask from 'expo-background-task'
import { isSupabaseConfigured, supabase } from './supabase'
import {
  applyOutboxToColumns,
  applyTempIdMapToColumns,
  loadCachedBoard,
  loadOutbox,
  loadTempIdMap,
  saveCachedBoard,
} from './offlineStore'
import {
  drainNativeNotificationActions,
  loadFocusGuardConfig,
  migrateLocalFocusIds,
  syncFocusGuardSnapshot,
} from './focusGuard'
import { flushOutbox } from './syncEngine'

export const BACKGROUND_SYNC_TASK_NAME = 'NORTHSTAR_OFFLINE_SYNC'

// Define the headless task at module scope (imported from index.ts) so Android
// WorkManager can wake it up even when the app is completely closed or killed.
if (Platform.OS !== 'web' && !TaskManager.isTaskDefined(BACKGROUND_SYNC_TASK_NAME)) {
  TaskManager.defineTask(BACKGROUND_SYNC_TASK_NAME, async () => {
    try {
      if (!isSupabaseConfigured) {
        return BackgroundTask.BackgroundTaskResult.Success
      }

      const { data } = await supabase.auth.getSession()
      const userId = data.session?.user?.id
      if (!userId) {
        return BackgroundTask.BackgroundTaskResult.Success
      }

      // 1. Drain any native notification actions (+25%, Done, Snooze, Break Glass)
      // into the offline outbox BEFORE flushing to Supabase so shade actions sync
      // even when the app is completely closed or killed.
      const cachedBoard = await loadCachedBoard(userId)
      const drained = await drainNativeNotificationActions(userId, cachedBoard?.columns ?? [])

      // Snapshot the outbox (including freshly drained actions) BEFORE flushing
      // so a successful flush never reverts cachedBoard back to pre-action state.
      const preFlushOutbox = cachedBoard ? await loadOutbox(userId) : []
      const postDrainColumns = cachedBoard
        ? applyOutboxToColumns(cachedBoard.columns, preFlushOutbox)
        : []

      // 2. Flush queued offline mutations to Supabase.
      const result = await flushOutbox(userId)

      // 3. Migrate local Focus Guard keys for any offline-created cards that
      // just received real Supabase UUIDs during this background flush.
      const localState =
        Object.keys(result.idMap).length > 0
          ? await migrateLocalFocusIds(userId, result.idMap)
          : {
              localDueTimes: drained.localDueTimes,
              overrides: drained.overrides,
            }

      // 4. Refresh cached board snapshot and native Focus Guard alarms/locks so
      // closed-app actions immediately stay consistent across restarts.
      if (cachedBoard) {
        const [liveOutbox, remainingTempMap] = await Promise.all([
          loadOutbox(userId),
          loadTempIdMap(userId),
        ])
        const combinedMap = { ...remainingTempMap, ...result.idMap }
        const mappedCols = applyTempIdMapToColumns(postDrainColumns, combinedMap)
        const nextColumns = applyOutboxToColumns(mappedCols, liveOutbox)

        await saveCachedBoard(userId, {
          boardId: cachedBoard.boardId,
          columns: nextColumns,
          earlyCompletionsCount:
            result.latestEarlyCount ?? cachedBoard.earlyCompletionsCount,
        })

        const focusConfig = await loadFocusGuardConfig()
        await syncFocusGuardSnapshot({
          userId,
          config: focusConfig,
          columns: nextColumns,
          localDueTimes: localState.localDueTimes,
          overrides: localState.overrides,
        })
      }

      // Return Failed only when retryable work remains (offline or bounded
      // retry still pending). Permanent non-network drops already cleared their
      // bad op and return Success so WorkManager does not spin needlessly.
      if (result.remainingCount > 0) {
        return BackgroundTask.BackgroundTaskResult.Failed
      }
      return BackgroundTask.BackgroundTaskResult.Success
    } catch {
      return BackgroundTask.BackgroundTaskResult.Failed
    }
  })
}

/**
 * Registers the periodic Android WorkManager job (minimum 15 minutes, OS-scheduled
 * with connectivity constraints). Safe no-op on web or inside Expo Go where
 * closed-app background execution is restricted.
 */
export async function registerBackgroundSync(): Promise<boolean> {
  if (Platform.OS === 'web') return false

  try {
    const status = await BackgroundTask.getStatusAsync()
    if (status === BackgroundTask.BackgroundTaskStatus.Restricted) {
      return false
    }

    const isRegistered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK_NAME)
    if (isRegistered) return true

    await BackgroundTask.registerTaskAsync(BACKGROUND_SYNC_TASK_NAME, {
      minimumInterval: 15,
    })
    return true
  } catch {
    // Expected in Expo Go (full WorkManager support requires a dev build / APK).
    return false
  }
}

export async function unregisterBackgroundSync(): Promise<void> {
  if (Platform.OS === 'web') return

  try {
    const isRegistered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_SYNC_TASK_NAME)
    if (isRegistered) {
      await BackgroundTask.unregisterTaskAsync(BACKGROUND_SYNC_TASK_NAME)
    }
  } catch {
    // Safe no-op when unsupported or already unregistered.
  }
}
