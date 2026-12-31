package expo.modules.focusguard

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

internal object TaskAlarmScheduler {
  const val CHANNEL_SILENT = "northstar-checkin-silent"
  const val CHANNEL_WARNINGS = "northstar-focus-warnings"

  const val ACTION_EARLY_CHECKIN = "expo.modules.focusguard.ACTION_EARLY_CHECKIN"
  const val ACTION_MID_CHECKIN = "expo.modules.focusguard.ACTION_MID_CHECKIN"
  const val ACTION_WARNING = "expo.modules.focusguard.ACTION_WARNING"
  const val ACTION_LOCK_CHECK = "expo.modules.focusguard.ACTION_LOCK_CHECK"
  const val ACTION_SNOOZE_WAKEUP = "expo.modules.focusguard.ACTION_SNOOZE_WAKEUP"

  const val ACTION_MARK_PROGRESS = "expo.modules.focusguard.ACTION_MARK_PROGRESS"
  const val ACTION_MARK_DONE = "expo.modules.focusguard.ACTION_MARK_DONE"
  const val ACTION_SNOOZE = "expo.modules.focusguard.ACTION_SNOOZE"

  const val EXTRA_CARD_ID = "extra_card_id"
  const val EXTRA_STAGE = "extra_stage"
  const val EXTRA_WARNING_INDEX = "extra_warning_index"

  private const val MAX_WARNING_SLOTS = 6
  // Keep total scheduled alarms safely below Android's 500-alarm per-app ceiling.
  private const val MAX_TOTAL_ALARMS = 400

  fun ensureChannels(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return

    if (nm.getNotificationChannel(CHANNEL_SILENT) == null) {
      val silent = NotificationChannel(
        CHANNEL_SILENT,
        "Focus Check-ins (Silent)",
        NotificationManager.IMPORTANCE_LOW
      ).apply {
        description = "Quiet early check-ins before scheduled task deadlines."
        setSound(null, null)
        enableVibration(false)
        setShowBadge(false)
      }
      nm.createNotificationChannel(silent)
    }

    if (nm.getNotificationChannel(CHANNEL_WARNINGS) == null) {
      val warnings = NotificationChannel(
        CHANNEL_WARNINGS,
        "Focus Lock Warnings",
        NotificationManager.IMPORTANCE_HIGH
      ).apply {
        description = "Actionable warnings before Focus Guard locks selected apps."
        enableVibration(true)
      }
      nm.createNotificationChannel(warnings)
    }
  }

  fun rescheduleAll(context: Context) {
    ensureChannels(context)
    val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
    val snapshot = FocusGuardStore.getSnapshot(context)
    val previouslyScheduled = FocusGuardStore.getScheduledTaskIds(context)

    if (snapshot == null || !snapshot.enabled) {
      previouslyScheduled.forEach { cardId ->
        cancelTaskAlarms(context, am, cardId)
      }
      FocusGuardStore.saveScheduledTaskIds(context, emptySet())
      return
    }

    val nowMs = System.currentTimeMillis()
    val effectiveTasks = FocusGuardStore.getEffectiveTasks(context, snapshot)
    val nextScheduledIds = mutableSetOf<String>()

    // Cancel all existing alarms for current & previously known tasks first.
    val allKnownIds = previouslyScheduled + effectiveTasks.map { it.id }
    allKnownIds.forEach { id -> cancelTaskAlarms(context, am, id) }

    // Prioritize soonest-due tasks so we stay safely under Android's 500-alarm cap.
    val prioritized = effectiveTasks.sortedBy { task ->
      if (task.snoozedUntilMs != null && task.snoozedUntilMs > nowMs) {
        task.snoozedUntilMs
      } else {
        FocusTimeUtils.computeScheduleTimes(task.dueDate, task.dueTime, snapshot.timers)?.lockAtMs
          ?: Long.MAX_VALUE
      }
    }

    var scheduledAlarmCount = 0

    for (task in prioritized) {
      if (FocusTimeUtils.isDoneProgress(task.progress) || task.cancelledLocally == true) {
        dismissTaskNotification(context, task.id)
        continue
      }

      if (scheduledAlarmCount >= MAX_TOTAL_ALARMS) {
        break
      }

      if (task.snoozedUntilMs != null && task.snoozedUntilMs > nowMs) {
        if (scheduleAlarm(context, am, task.id, ACTION_SNOOZE_WAKEUP, 0, task.snoozedUntilMs)) {
          scheduledAlarmCount++
          nextScheduledIds.add(task.id)
        }
        continue
      }

      val times = FocusTimeUtils.computeScheduleTimes(task.dueDate, task.dueTime, snapshot.timers)
        ?: continue

      var scheduledAny = false

      if (scheduledAlarmCount < MAX_TOTAL_ALARMS && times.earlyCheckInAtMs > nowMs) {
        if (scheduleAlarm(context, am, task.id, ACTION_EARLY_CHECKIN, 0, times.earlyCheckInAtMs)) {
          scheduledAlarmCount++
          scheduledAny = true
        }
      }

      if (scheduledAlarmCount < MAX_TOTAL_ALARMS &&
        times.midCheckInAtMs > nowMs &&
        times.midCheckInAtMs != times.earlyCheckInAtMs
      ) {
        if (scheduleAlarm(context, am, task.id, ACTION_MID_CHECKIN, 0, times.midCheckInAtMs)) {
          scheduledAlarmCount++
          scheduledAny = true
        }
      }

      times.warningTimesMs.forEachIndexed { index, warningAtMs ->
        if (scheduledAlarmCount < MAX_TOTAL_ALARMS && warningAtMs > nowMs) {
          if (scheduleAlarm(context, am, task.id, ACTION_WARNING, index, warningAtMs)) {
            scheduledAlarmCount++
            scheduledAny = true
          }
        }
      }

      if (scheduledAlarmCount < MAX_TOTAL_ALARMS && times.lockAtMs > nowMs) {
        if (scheduleAlarm(context, am, task.id, ACTION_LOCK_CHECK, 0, times.lockAtMs)) {
          scheduledAlarmCount++
          scheduledAny = true
        }
      }

      if (scheduledAny) {
        nextScheduledIds.add(task.id)
      }
    }

    FocusGuardStore.saveScheduledTaskIds(context, nextScheduledIds)
  }

  fun cancelTaskAlarms(context: Context, cardId: String) {
    val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
    cancelTaskAlarms(context, am, cardId)
  }

  private fun cancelTaskAlarms(context: Context, am: AlarmManager, cardId: String) {
    val actions = listOf(
      ACTION_EARLY_CHECKIN to 0,
      ACTION_MID_CHECKIN to 0,
      ACTION_LOCK_CHECK to 0,
      ACTION_SNOOZE_WAKEUP to 0
    )
    for ((action, idx) in actions) {
      val pi = buildBroadcastPendingIntent(context, cardId, action, idx, noCreate = true)
      if (pi != null) {
        am.cancel(pi)
        pi.cancel()
      }
    }
    for (i in 0 until MAX_WARNING_SLOTS) {
      val pi = buildBroadcastPendingIntent(context, cardId, ACTION_WARNING, i, noCreate = true)
      if (pi != null) {
        am.cancel(pi)
        pi.cancel()
      }
    }
  }

  fun scheduleSnoozeWakeup(context: Context, cardId: String, snoozeUntilMs: Long) {
    val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
    cancelTaskAlarms(context, am, cardId)
    if (scheduleAlarm(context, am, cardId, ACTION_SNOOZE_WAKEUP, 0, snoozeUntilMs)) {
      val ids = FocusGuardStore.getScheduledTaskIds(context).toMutableSet()
      ids.add(cardId)
      FocusGuardStore.saveScheduledTaskIds(context, ids)
    }
  }

  private fun scheduleAlarm(
    context: Context,
    am: AlarmManager,
    cardId: String,
    action: String,
    warningIndex: Int,
    triggerAtMs: Long
  ): Boolean {
    val pi = buildBroadcastPendingIntent(context, cardId, action, warningIndex, noCreate = false)
      ?: return false
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        if (am.canScheduleExactAlarms()) {
          am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
        } else {
          am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
        }
      } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
        am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
      } else {
        am.setExact(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
      }
      true
    } catch (_: SecurityException) {
      try {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
        } else {
          am.set(AlarmManager.RTC_WAKEUP, triggerAtMs, pi)
        }
        true
      } catch (_: Throwable) {
        false
      }
    } catch (_: IllegalStateException) {
      // Android 500-alarm ceiling or restricted background state; fail safe.
      false
    }
  }

  fun showTaskNotification(
    context: Context,
    task: FocusTaskSnapshot,
    timers: FocusTimers,
    stage: String,
    onlyAlertOnce: Boolean? = null
  ) {
    ensureChannels(context)
    val isSilent = stage == ACTION_EARLY_CHECKIN
    val channelId = if (isSilent) CHANNEL_SILENT else CHANNEL_WARNINGS
    val priority = if (isSilent) NotificationCompat.PRIORITY_LOW else NotificationCompat.PRIORITY_HIGH
    val formattedDue = FocusTimeUtils.formatTime12h(task.dueTime)

    val (title, body) = when (stage) {
      ACTION_EARLY_CHECKIN -> {
        "Check-in: ${task.title}" to
          "Target $formattedDue · Currently ${task.progress}. Tap +25% if you've started."
      }
      ACTION_MID_CHECKIN -> {
        val nudge = when (task.progress.trim()) {
          "Yet to be started" -> "Not started yet — a quick start now keeps apps open."
          "1/4" -> "Quarter way there! Keep going to beat $formattedDue."
          "1/2" -> "Halfway done! One push left before $formattedDue."
          "3/4" -> "Almost finished (3/4)! Wrap up before $formattedDue."
          else -> "Currently ${task.progress}. Target $formattedDue."
        }
        "Heads-up: ${task.title}" to nudge
      }
      ACTION_LOCK_CHECK -> {
        "Focus lock active: ${task.title}" to
          "Target time ($formattedDue) reached · Progress: ${task.progress}. Mark Done to unlock."
      }
      ACTION_SNOOZE_WAKEUP -> {
        "Snooze ended: ${task.title}" to
          "Back on your radar · Progress: ${task.progress}. Target was $formattedDue."
      }
      else -> {
        "Almost lock time: ${task.title}" to
          "Due at $formattedDue · Progress: ${task.progress}. Update now to stay unlocked."
      }
    }

    val smallIcon = resolveSmallNotificationIcon(context)

    val contentIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)
    val contentPi = if (contentIntent != null) {
      contentIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      PendingIntent.getActivity(
        context,
        notificationIdFor(task.id),
        contentIntent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    } else {
      null
    }

    val progressPi = buildActionPendingIntent(context, task.id, ACTION_MARK_PROGRESS, stage)
    val donePi = buildActionPendingIntent(context, task.id, ACTION_MARK_DONE, stage)
    val snoozePi = buildActionPendingIntent(context, task.id, ACTION_SNOOZE, stage)

    val builder = NotificationCompat.Builder(context, channelId)
      .setSmallIcon(smallIcon)
      .setContentTitle(title)
      .setContentText(body)
      .setStyle(NotificationCompat.BigTextStyle().bigText(body))
      .setPriority(priority)
      .setCategory(
        if (isSilent) NotificationCompat.CATEGORY_STATUS else NotificationCompat.CATEGORY_REMINDER
      )
      .setAutoCancel(false)
      .setOnlyAlertOnce(onlyAlertOnce ?: isSilent)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)

    if (contentPi != null) {
      builder.setContentIntent(contentPi)
    }

    if (progressPi != null) {
      builder.addAction(0, "+25%", progressPi)
    }
    if (donePi != null) {
      builder.addAction(0, "Done", donePi)
    }
    if (snoozePi != null) {
      builder.addAction(0, "+${timers.snoozeMinutes}m", snoozePi)
    }

    try {
      NotificationManagerCompat.from(context).notify(notificationIdFor(task.id), builder.build())
    } catch (_: SecurityException) {
      // POST_NOTIFICATIONS not granted on Android 13+; fail silently.
    }
  }

  private fun resolveSmallNotificationIcon(context: Context): Int {
    val resId = try {
      context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
    } catch (_: Throwable) {
      0
    }
    if (resId != 0) return resId
    return context.applicationInfo.icon.takeIf { it != 0 }
      ?: android.R.drawable.ic_lock_idle_alarm
  }

  fun dismissTaskNotification(context: Context, cardId: String) {
    try {
      NotificationManagerCompat.from(context).cancel(notificationIdFor(cardId))
    } catch (_: Throwable) {
    }
  }

  private fun notificationIdFor(cardId: String): Int {
    val raw = (cardId.hashCode() and 0x7FFFFFFF) % 100_000
    return 40_000 + raw
  }

  private fun requestCodeFor(cardId: String, action: String, warningIndex: Int): Int {
    val slot = when (action) {
      ACTION_EARLY_CHECKIN -> 1
      ACTION_MID_CHECKIN -> 2
      ACTION_WARNING -> 10 + warningIndex.coerceIn(0, MAX_WARNING_SLOTS - 1)
      ACTION_LOCK_CHECK -> 20
      ACTION_SNOOZE_WAKEUP -> 21
      ACTION_MARK_PROGRESS -> 30
      ACTION_MARK_DONE -> 31
      ACTION_SNOOZE -> 32
      else -> 99
    }
    val hash = (cardId + "|" + action + "|" + warningIndex).hashCode() and 0x7FFFFFFF
    return (hash % 10_000_000) * 100 + slot
  }

  private fun buildBroadcastPendingIntent(
    context: Context,
    cardId: String,
    action: String,
    warningIndex: Int,
    noCreate: Boolean
  ): PendingIntent? {
    val intent = Intent(context, TaskReminderReceiver::class.java).apply {
      this.action = action
      putExtra(EXTRA_CARD_ID, cardId)
      putExtra(EXTRA_STAGE, action)
      putExtra(EXTRA_WARNING_INDEX, warningIndex)
    }
    val flags = if (noCreate) {
      PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE
    } else {
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    }
    return PendingIntent.getBroadcast(
      context,
      requestCodeFor(cardId, action, warningIndex),
      intent,
      flags
    )
  }

  private fun buildActionPendingIntent(
    context: Context,
    cardId: String,
    action: String,
    currentStage: String
  ): PendingIntent? {
    val intent = Intent(context, TaskReminderReceiver::class.java).apply {
      this.action = action
      putExtra(EXTRA_CARD_ID, cardId)
      putExtra(EXTRA_STAGE, currentStage)
    }
    return PendingIntent.getBroadcast(
      context,
      requestCodeFor(cardId, action, 0),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }
}
