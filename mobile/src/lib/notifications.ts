import { Platform } from 'react-native'
import * as Notifications from 'expo-notifications'

export const REMINDER_CHANNEL_ID = 'northstar-reminders'

// Default reminder hours (24h local device time): 9 AM, 1 PM, 6 PM, 12 AM
export const DEFAULT_REMINDER_HOURS = [9, 13, 18, 0] as const

if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  })
}

// Serialize cancel + schedule operations so overlapping effect runs cannot
// duplicate alarms or wipe an in-flight test reminder.
let scheduleChain: Promise<unknown> = Promise.resolve()

function withNotificationLock<T>(task: () => Promise<T>): Promise<T> {
  const run = scheduleChain.then(task, task)
  scheduleChain = run.catch(() => {})
  return run
}

export async function ensureNotificationChannel(): Promise<void> {
  if (Platform.OS !== 'android') return

  await Notifications.setNotificationChannelAsync(REMINDER_CHANNEL_ID, {
    name: 'Task Reminders',
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 200, 120, 200],
    lightColor: '#0891b2',
    sound: 'default',
  })
}

export async function hasNotificationPermission(): Promise<boolean> {
  if (Platform.OS === 'web') return false
  const { status } = await Notifications.getPermissionsAsync()
  return status === 'granted'
}

export async function requestNotificationPermission(): Promise<boolean> {
  if (Platform.OS === 'web') return false

  await ensureNotificationChannel()

  const { status: existingStatus } = await Notifications.getPermissionsAsync()
  if (existingStatus === 'granted') return true

  const { status } = await Notifications.requestPermissionsAsync()
  return status === 'granted'
}

async function cancelDailyRemindersInternal(): Promise<void> {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync()
  await Promise.all(
    scheduled
      .filter((item) => item.content.data?.source === 'daily-reminder')
      .map((item) => Notifications.cancelScheduledNotificationAsync(item.identifier)),
  )
}

/**
 * Replaces only scheduled daily reminders with local Android notifications
 * at the given hours (using the phone's own local timezone — no server cron needed).
 *
 * When `promptIfMissing` is false (used during background/startup sync), it checks
 * OS permission silently and returns false if the user revoked it in Settings.
 */
export function scheduleDailyReminders(
  pendingDueCount: number,
  hours: readonly number[] = DEFAULT_REMINDER_HOURS,
  options: { promptIfMissing?: boolean } = {},
): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(false)

  const { promptIfMissing = true } = options

  return withNotificationLock(async () => {
    const granted = promptIfMissing
      ? await requestNotificationPermission()
      : await hasNotificationPermission()

    if (!granted) return false

    await ensureNotificationChannel()
    await cancelDailyRemindersInternal()

    const body =
      pendingDueCount > 0
        ? `Your goals are calling! You have ${pendingDueCount} task${pendingDueCount === 1 ? '' : 's'} due today or overdue. Open Northstar to keep momentum going.`
        : 'All caught up! Did you forget to add any new tasks to your board?'

    for (const hour of hours) {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: 'Northstar Board',
          body,
          sound: 'default',
          data: { source: 'daily-reminder', hour },
        },
        trigger: {
          type: Notifications.SchedulableTriggerInputTypes.DAILY,
          hour,
          minute: 0,
          channelId: REMINDER_CHANNEL_ID,
        },
      })
    }

    return true
  })
}

export async function clearNotificationBadge(): Promise<void> {
  if (Platform.OS === 'web') return
  try {
    await Notifications.setBadgeCountAsync(0)
  } catch {
    // Safe no-op on launchers/platforms without badge support
  }
}

export function cancelAllReminders(): Promise<void> {
  if (Platform.OS === 'web') return Promise.resolve()
  return withNotificationLock(async () => {
    await Notifications.cancelAllScheduledNotificationsAsync()
  })
}

export function sendTestNotification(pendingDueCount: number): Promise<boolean> {
  if (Platform.OS === 'web') return Promise.resolve(false)

  return withNotificationLock(async () => {
    const granted = await requestNotificationPermission()
    if (!granted) return false

    const body =
      pendingDueCount > 0
        ? `Test reminder: ${pendingDueCount} task${pendingDueCount === 1 ? '' : 's'} due today or overdue.`
        : 'Test reminder: All caught up! Ready to add new tasks?'

    await Notifications.scheduleNotificationAsync({
      content: {
        title: 'Northstar Board',
        body,
        sound: 'default',
        data: { source: 'test' },
      },
      trigger: {
        type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
        seconds: 2,
        channelId: REMINDER_CHANNEL_ID,
      },
    })

    return true
  })
}
