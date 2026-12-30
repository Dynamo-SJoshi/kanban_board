import { Platform } from 'react-native'
import * as TaskManager from 'expo-task-manager'
import * as BackgroundTask from 'expo-background-task'
import { isSupabaseConfigured, supabase } from './supabase'
import { loadCachedBoard } from './offlineStore'
import { drainNativeNotificationActions } from './focusGuard'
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

      // Drain any native notification actions (+25%, Done, Snooze, Break Glass)
      // into the offline outbox BEFORE flushing to Supabase so shade actions sync
      // even when the app is completely closed or killed.
      const cachedBoard = await loadCachedBoard(userId)
      await drainNativeNotificationActions(userId, cachedBoard?.columns ?? [])

      const result = await flushOutbox(userId)

      if (result.remainingCount > 0 && result.skippedOffline) {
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
