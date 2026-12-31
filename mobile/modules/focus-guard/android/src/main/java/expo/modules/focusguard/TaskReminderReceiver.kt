package expo.modules.focusguard

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import java.util.UUID

class TaskReminderReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context?, intent: Intent?) {
    if (context == null || intent == null) return
    val action = intent.action ?: return
    val cardId = intent.getStringExtra(TaskAlarmScheduler.EXTRA_CARD_ID) ?: return
    val stage = intent.getStringExtra(TaskAlarmScheduler.EXTRA_STAGE) ?: action

    val appCtx = context.applicationContext
    val snapshot = FocusGuardStore.getSnapshot(appCtx) ?: return
    if (!snapshot.enabled) return

    val task = FocusGuardStore.getEffectiveTaskById(appCtx, cardId) ?: return
    val nowMs = System.currentTimeMillis()

    when (action) {
      TaskAlarmScheduler.ACTION_EARLY_CHECKIN,
      TaskAlarmScheduler.ACTION_MID_CHECKIN,
      TaskAlarmScheduler.ACTION_WARNING,
      TaskAlarmScheduler.ACTION_LOCK_CHECK,
      TaskAlarmScheduler.ACTION_SNOOZE_WAKEUP -> {
        if (FocusTimeUtils.isDoneProgress(task.progress) || task.cancelledLocally == true) {
          TaskAlarmScheduler.dismissTaskNotification(appCtx, cardId)
          return
        }
        // Skip stale reminders while a task is actively snoozed.
        if (action != TaskAlarmScheduler.ACTION_SNOOZE_WAKEUP &&
          task.snoozedUntilMs != null &&
          nowMs < task.snoozedUntilMs
        ) {
          return
        }
        TaskAlarmScheduler.showTaskNotification(appCtx, task, snapshot.timers, action)
      }

      TaskAlarmScheduler.ACTION_MARK_PROGRESS -> {
        val nextProgress = FocusTimeUtils.nextProgressStep(task.progress)
        val isNowDone = FocusTimeUtils.isDoneProgress(nextProgress)
        val wasBeforeTarget = FocusTimeUtils.isBeforeTarget(task.dueDate, task.dueTime, nowMs)

        // Atomically update override, snapshot, and pending action queue.
        FocusGuardStore.applyProgressUpdate(
          appCtx,
          cardId = cardId,
          newProgress = nextProgress,
          action = PendingNativeAction(
            id = UUID.randomUUID().toString(),
            userId = snapshot.userId,
            cardId = cardId,
            type = if (isNowDone) "done" else "progress",
            newProgress = nextProgress,
            wasBeforeTarget = wasBeforeTarget,
            createdAtMs = nowMs
          ),
          nowMs = nowMs
        )

        if (isNowDone) {
          TaskAlarmScheduler.cancelTaskAlarms(appCtx, cardId)
          TaskAlarmScheduler.dismissTaskNotification(appCtx, cardId)
        } else {
          val updatedTask = task.copy(progress = nextProgress)
          TaskAlarmScheduler.showTaskNotification(
            appCtx,
            updatedTask,
            snapshot.timers,
            stage,
            onlyAlertOnce = true
          )
        }
      }

      TaskAlarmScheduler.ACTION_MARK_DONE -> {
        val wasBeforeTarget = FocusTimeUtils.isBeforeTarget(task.dueDate, task.dueTime, nowMs)

        FocusGuardStore.applyProgressUpdate(
          appCtx,
          cardId = cardId,
          newProgress = "Done",
          action = PendingNativeAction(
            id = UUID.randomUUID().toString(),
            userId = snapshot.userId,
            cardId = cardId,
            type = "done",
            newProgress = "Done",
            wasBeforeTarget = wasBeforeTarget,
            createdAtMs = nowMs
          ),
          nowMs = nowMs
        )

        TaskAlarmScheduler.cancelTaskAlarms(appCtx, cardId)
        TaskAlarmScheduler.dismissTaskNotification(appCtx, cardId)
      }

      TaskAlarmScheduler.ACTION_SNOOZE -> {
        val snoozeMs = snapshot.timers.snoozeMinutes.coerceAtLeast(1) * 60_000L
        val snoozeUntilMs = nowMs + snoozeMs

        FocusGuardStore.applySnoozeUpdate(
          appCtx,
          cardId = cardId,
          snoozeUntilMs = snoozeUntilMs,
          action = PendingNativeAction(
            id = UUID.randomUUID().toString(),
            userId = snapshot.userId,
            cardId = cardId,
            type = "snooze",
            snoozeUntilMs = snoozeUntilMs,
            createdAtMs = nowMs
          ),
          nowMs = nowMs
        )

        TaskAlarmScheduler.scheduleSnoozeWakeup(appCtx, cardId, snoozeUntilMs)
        TaskAlarmScheduler.dismissTaskNotification(appCtx, cardId)
      }
    }
  }
}
