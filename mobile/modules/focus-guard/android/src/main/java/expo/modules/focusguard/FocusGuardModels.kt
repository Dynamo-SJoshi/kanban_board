package expo.modules.focusguard

import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.Locale

internal val PROGRESS_STEPS: List<String> = listOf(
  "Yet to be started",
  "1/4",
  "1/2",
  "3/4",
  "Done"
)

internal fun JSONObject.optNonNullString(key: String): String? {
  if (!has(key) || isNull(key)) return null
  val raw = optString(key, "")
  return raw.ifEmpty { null }
}

internal fun JSONObject.optNullableLong(key: String): Long? {
  if (!has(key) || isNull(key)) return null
  return optLong(key)
}

internal fun JSONObject.optNullableBoolean(key: String): Boolean? {
  if (!has(key) || isNull(key)) return null
  return optBoolean(key)
}

internal fun JSONObject.optNullableInt(key: String): Int? {
  if (!has(key) || isNull(key)) return null
  return optInt(key)
}

data class FocusTimers(
  val lockOffsetMinutes: Int = 0,
  val earlyCheckInMinutes: Int = 60,
  val midCheckInMinutes: Int = 30,
  val warningCount: Int = 2,
  val warningIntervalMinutes: Int = 5,
  val snoozeMinutes: Int = 15,
  val breakGlassCooldownSeconds: Int = 45,
  val urgentPassMinutes: Int = 10,
  val maxUrgentPassesPerDay: Int = 2
) {
  fun toJson(): JSONObject = JSONObject().apply {
    put("lockOffsetMinutes", lockOffsetMinutes)
    put("earlyCheckInMinutes", earlyCheckInMinutes)
    put("midCheckInMinutes", midCheckInMinutes)
    put("warningCount", warningCount)
    put("warningIntervalMinutes", warningIntervalMinutes)
    put("snoozeMinutes", snoozeMinutes)
    put("breakGlassCooldownSeconds", breakGlassCooldownSeconds)
    put("urgentPassMinutes", urgentPassMinutes)
    put("maxUrgentPassesPerDay", maxUrgentPassesPerDay)
  }

  companion object {
    fun fromJson(obj: JSONObject?): FocusTimers {
      if (obj == null) return FocusTimers()
      return FocusTimers(
        lockOffsetMinutes = obj.optInt("lockOffsetMinutes", 0).coerceIn(0, 120),
        earlyCheckInMinutes = obj.optInt("earlyCheckInMinutes", 60).coerceIn(5, 360),
        midCheckInMinutes = obj.optInt("midCheckInMinutes", 30).coerceIn(5, 240),
        warningCount = obj.optInt("warningCount", 2).coerceIn(0, 6),
        warningIntervalMinutes = obj.optInt("warningIntervalMinutes", 5).coerceIn(1, 60),
        snoozeMinutes = obj.optInt("snoozeMinutes", 15).coerceIn(1, 120),
        breakGlassCooldownSeconds = obj.optInt("breakGlassCooldownSeconds", 45).coerceIn(10, 300),
        urgentPassMinutes = obj.optInt("urgentPassMinutes", 10).coerceIn(1, 60),
        maxUrgentPassesPerDay = obj.optInt("maxUrgentPassesPerDay", 2).coerceIn(0, 10)
      )
    }
  }
}

data class FocusTaskSnapshot(
  val id: String,
  val title: String,
  val columnTitle: String,
  val dueDate: String,
  val dueTime: String,
  val progress: String,
  val description: String? = null,
  val classification: String = "normal",
  val snoozedUntilMs: Long? = null,
  val cancelledLocally: Boolean? = null
) {
  fun toJson(): JSONObject = JSONObject().apply {
    put("id", id)
    put("title", title)
    put("columnTitle", columnTitle)
    put("dueDate", dueDate)
    put("dueTime", dueTime)
    put("progress", progress)
    if (description != null) put("description", description)
    put("classification", classification)
    if (snoozedUntilMs != null) put("snoozedUntilMs", snoozedUntilMs)
    if (cancelledLocally != null) put("cancelledLocally", cancelledLocally)
  }

  companion object {
    fun fromJson(obj: JSONObject): FocusTaskSnapshot? {
      val id = obj.optNonNullString("id") ?: return null
      val dueDate = obj.optNonNullString("dueDate") ?: return null
      val dueTime = obj.optNonNullString("dueTime") ?: return null
      return FocusTaskSnapshot(
        id = id,
        title = obj.optString("title", "Untitled Task"),
        columnTitle = obj.optString("columnTitle", ""),
        dueDate = dueDate,
        dueTime = dueTime,
        progress = obj.optString("progress", "Yet to be started"),
        description = obj.optNonNullString("description"),
        classification = obj.optString("classification", "normal"),
        snoozedUntilMs = obj.optNullableLong("snoozedUntilMs"),
        cancelledLocally = obj.optNullableBoolean("cancelledLocally")
      )
    }
  }
}

data class NativeFocusSnapshot(
  val version: Int = 1,
  val userId: String = "",
  val enabled: Boolean = false,
  val blockedPackages: List<String> = emptyList(),
  val allowedPackages: List<String> = emptyList(),
  val timers: FocusTimers = FocusTimers(),
  val tasks: List<FocusTaskSnapshot> = emptyList(),
  val updatedAtMs: Long = 0L
) {
  fun toJson(): JSONObject = JSONObject().apply {
    put("version", 1)
    put("userId", userId)
    put("enabled", enabled)
    put("blockedPackages", JSONArray(blockedPackages))
    put("allowedPackages", JSONArray(allowedPackages))
    put("timers", timers.toJson())
    val taskArray = JSONArray()
    tasks.forEach { taskArray.put(it.toJson()) }
    put("tasks", taskArray)
    put("updatedAtMs", updatedAtMs)
  }

  companion object {
    fun fromJsonString(raw: String?): NativeFocusSnapshot? {
      if (raw.isNullOrBlank()) return null
      return try {
        val obj = JSONObject(raw)
        val blocked = mutableListOf<String>()
        val blockedArr = obj.optJSONArray("blockedPackages")
        if (blockedArr != null) {
          for (i in 0 until blockedArr.length()) {
            val pkg = blockedArr.optString(i, "").trim()
            if (pkg.isNotEmpty() && !blocked.contains(pkg)) blocked.add(pkg)
          }
        }
        val allowed = mutableListOf<String>()
        val allowedArr = obj.optJSONArray("allowedPackages")
        if (allowedArr != null) {
          for (i in 0 until allowedArr.length()) {
            val pkg = allowedArr.optString(i, "").trim()
            if (pkg.isNotEmpty() && !allowed.contains(pkg)) allowed.add(pkg)
          }
        }
        val tasks = mutableListOf<FocusTaskSnapshot>()
        val tasksArr = obj.optJSONArray("tasks")
        if (tasksArr != null) {
          for (i in 0 until tasksArr.length()) {
            val item = tasksArr.optJSONObject(i) ?: continue
            FocusTaskSnapshot.fromJson(item)?.let { tasks.add(it) }
          }
        }
        NativeFocusSnapshot(
          version = obj.optInt("version", 1),
          userId = obj.optString("userId", ""),
          enabled = obj.optBoolean("enabled", false),
          blockedPackages = blocked,
          allowedPackages = allowed,
          timers = FocusTimers.fromJson(obj.optJSONObject("timers")),
          tasks = tasks,
          updatedAtMs = obj.optLong("updatedAtMs", 0L)
        )
      } catch (_: Throwable) {
        null
      }
    }
  }
}

data class PendingNativeAction(
  val id: String,
  val userId: String,
  val cardId: String,
  val type: String, // 'progress' | 'done' | 'snooze' | 'postpone' | 'cancel'
  val newProgress: String? = null,
  val snoozeUntilMs: Long? = null,
  val newDueDate: String? = null,
  val newDueTime: String? = null,
  val wasBeforeTarget: Boolean? = null,
  val reason: String? = null,
  val createdAtMs: Long
) {
  fun toJson(): JSONObject = JSONObject().apply {
    put("id", id)
    put("userId", userId)
    put("cardId", cardId)
    put("type", type)
    if (newProgress != null) put("newProgress", newProgress)
    if (snoozeUntilMs != null) put("snoozeUntilMs", snoozeUntilMs)
    if (newDueDate != null) put("newDueDate", newDueDate)
    if (newDueTime != null) put("newDueTime", newDueTime)
    if (wasBeforeTarget != null) put("wasBeforeTarget", wasBeforeTarget)
    if (reason != null) put("reason", reason)
    put("createdAtMs", createdAtMs)
  }

  companion object {
    fun fromJson(obj: JSONObject): PendingNativeAction? {
      val id = obj.optNonNullString("id") ?: return null
      val cardId = obj.optNonNullString("cardId") ?: return null
      val type = obj.optNonNullString("type") ?: return null
      return PendingNativeAction(
        id = id,
        userId = obj.optString("userId", ""),
        cardId = cardId,
        type = type,
        newProgress = obj.optNonNullString("newProgress"),
        snoozeUntilMs = obj.optNullableLong("snoozeUntilMs"),
        newDueDate = obj.optNonNullString("newDueDate"),
        newDueTime = obj.optNonNullString("newDueTime"),
        wasBeforeTarget = obj.optNullableBoolean("wasBeforeTarget"),
        reason = obj.optNonNullString("reason"),
        createdAtMs = obj.optLong("createdAtMs", 0L)
      )
    }
  }
}

data class BypassLogEntry(
  val id: String,
  val timestampMs: Long,
  val packageName: String,
  val appLabel: String,
  val action: String, // 'postpone' | 'cancel' | 'urgent_pass'
  val reason: String,
  val taskTitle: String? = null,
  val durationMinutes: Int? = null
) {
  fun toJson(): JSONObject = JSONObject().apply {
    put("id", id)
    put("timestampMs", timestampMs)
    put("packageName", packageName)
    put("appLabel", appLabel)
    put("action", action)
    put("reason", reason)
    if (taskTitle != null) put("taskTitle", taskTitle)
    if (durationMinutes != null) put("durationMinutes", durationMinutes)
  }

  companion object {
    fun fromJson(obj: JSONObject): BypassLogEntry? {
      val id = obj.optNonNullString("id") ?: return null
      val action = obj.optNonNullString("action") ?: return null
      return BypassLogEntry(
        id = id,
        timestampMs = obj.optLong("timestampMs", 0L),
        packageName = obj.optString("packageName", ""),
        appLabel = obj.optString("appLabel", ""),
        action = action,
        reason = obj.optString("reason", ""),
        taskTitle = obj.optNonNullString("taskTitle"),
        durationMinutes = obj.optNullableInt("durationMinutes")
      )
    }
  }
}

data class ActivePass(
  val packageName: String,
  val appLabel: String,
  val reason: String,
  val startedAtMs: Long,
  val expiresAtMs: Long,
  val durationMinutes: Int
) {
  fun toJson(): JSONObject = JSONObject().apply {
    put("packageName", packageName)
    put("appLabel", appLabel)
    put("reason", reason)
    put("startedAtMs", startedAtMs)
    put("expiresAtMs", expiresAtMs)
    put("durationMinutes", durationMinutes)
  }

  companion object {
    fun fromJsonString(raw: String?): ActivePass? {
      if (raw.isNullOrBlank()) return null
      return try {
        val obj = JSONObject(raw)
        val expiresAtMs = obj.optLong("expiresAtMs", 0L)
        if (expiresAtMs <= 0L) return null
        ActivePass(
          packageName = obj.optString("packageName", ""),
          appLabel = obj.optString("appLabel", ""),
          reason = obj.optString("reason", ""),
          startedAtMs = obj.optLong("startedAtMs", 0L),
          expiresAtMs = expiresAtMs,
          durationMinutes = obj.optInt("durationMinutes", 0)
        )
      } catch (_: Throwable) {
        null
      }
    }
  }
}

data class LocalTaskOverride(
  val cardId: String,
  val progress: String? = null,
  val snoozedUntilMs: Long? = null,
  val cancelledLocally: Boolean? = null,
  val dueDate: String? = null,
  val dueTime: String? = null,
  val updatedAtMs: Long = 0L
) {
  fun toJson(): JSONObject = JSONObject().apply {
    put("cardId", cardId)
    if (progress != null) put("progress", progress)
    if (snoozedUntilMs != null) put("snoozedUntilMs", snoozedUntilMs)
    if (cancelledLocally != null) put("cancelledLocally", cancelledLocally)
    if (dueDate != null) put("dueDate", dueDate)
    if (dueTime != null) put("dueTime", dueTime)
    put("updatedAtMs", updatedAtMs)
  }

  companion object {
    fun fromJson(obj: JSONObject): LocalTaskOverride? {
      val cardId = obj.optNonNullString("cardId") ?: return null
      return LocalTaskOverride(
        cardId = cardId,
        progress = obj.optNonNullString("progress"),
        snoozedUntilMs = obj.optNullableLong("snoozedUntilMs"),
        cancelledLocally = obj.optNullableBoolean("cancelledLocally"),
        dueDate = obj.optNonNullString("dueDate"),
        dueTime = obj.optNonNullString("dueTime"),
        updatedAtMs = obj.optLong("updatedAtMs", 0L)
      )
    }
  }
}

data class TaskScheduleTimes(
  val dueAtMs: Long,
  val lockAtMs: Long,
  val earlyCheckInAtMs: Long,
  val midCheckInAtMs: Long,
  val warningTimesMs: List<Long>
)

internal object FocusTimeUtils {
  fun nextProgressStep(current: String?): String {
    val normalized = (current ?: "").trim()
    val idx = PROGRESS_STEPS.indexOfFirst { it.equals(normalized, ignoreCase = true) }
    if (idx < 0) return "1/4"
    return if (idx + 1 < PROGRESS_STEPS.size) PROGRESS_STEPS[idx + 1] else "Done"
  }

  fun isDoneProgress(progress: String?): Boolean {
    return progress?.trim().equals("Done", ignoreCase = true)
  }

  fun parseDueAtMs(dueDate: String?, dueTime: String?): Long? {
    if (dueDate.isNullOrBlank() || dueTime.isNullOrBlank()) return null
    val dateParts = dueDate.trim().split("-")
    val timeParts = dueTime.trim().split(":")
    if (dateParts.size != 3 || timeParts.size < 2) return null

    val year = dateParts[0].toIntOrNull() ?: return null
    val month = dateParts[1].toIntOrNull() ?: return null
    val day = dateParts[2].toIntOrNull() ?: return null
    val hour = timeParts[0].toIntOrNull() ?: return null
    val minute = timeParts[1].toIntOrNull() ?: return null

    if (month !in 1..12 || day !in 1..31 || hour !in 0..23 || minute !in 0..59) return null

    val cal = Calendar.getInstance()
    cal.isLenient = false
    return try {
      cal.set(year, month - 1, day, hour, minute, 0)
      cal.set(Calendar.MILLISECOND, 0)
      cal.timeInMillis
    } catch (_: Throwable) {
      null
    }
  }

  fun computeScheduleTimes(
    dueDate: String,
    dueTime: String,
    timers: FocusTimers
  ): TaskScheduleTimes? {
    val dueAtMs = parseDueAtMs(dueDate, dueTime) ?: return null
    val lockAtMs = dueAtMs - timers.lockOffsetMinutes * 60_000L
    val earlyCheckInAtMs = lockAtMs - timers.earlyCheckInMinutes * 60_000L
    val midCheckInAtMs = lockAtMs - timers.midCheckInMinutes * 60_000L
    val warnings = mutableListOf<Long>()
    if (timers.warningCount > 0 && timers.warningIntervalMinutes > 0) {
      for (i in timers.warningCount downTo 1) {
        val ts = lockAtMs - i * timers.warningIntervalMinutes * 60_000L
        warnings.add(ts)
      }
    }
    return TaskScheduleTimes(
      dueAtMs = dueAtMs,
      lockAtMs = lockAtMs,
      earlyCheckInAtMs = earlyCheckInAtMs,
      midCheckInAtMs = midCheckInAtMs,
      warningTimesMs = warnings
    )
  }

  fun formatDateYMD(timeMs: Long): String {
    val cal = Calendar.getInstance()
    cal.timeInMillis = timeMs
    val y = cal.get(Calendar.YEAR)
    val m = cal.get(Calendar.MONTH) + 1
    val d = cal.get(Calendar.DAY_OF_MONTH)
    return String.format(Locale.US, "%04d-%02d-%02d", y, m, d)
  }

  fun formatTimeHHMM(timeMs: Long): String {
    val cal = Calendar.getInstance()
    cal.timeInMillis = timeMs
    val h = cal.get(Calendar.HOUR_OF_DAY)
    val min = cal.get(Calendar.MINUTE)
    return String.format(Locale.US, "%02d:%02d", h, min)
  }

  fun formatTime12h(hhmm: String?): String {
    if (hhmm.isNullOrBlank()) return ""
    val parts = hhmm.trim().split(":")
    if (parts.size < 2) return hhmm
    val hour24 = parts[0].toIntOrNull() ?: return hhmm
    val minute = parts[1].toIntOrNull() ?: return hhmm
    val suffix = if (hour24 >= 12) "PM" else "AM"
    val hour12 = when {
      hour24 == 0 -> 12
      hour24 > 12 -> hour24 - 12
      else -> hour24
    }
    return String.format(Locale.US, "%d:%02d %s", hour12, minute, suffix)
  }

  fun formatOverdueLabel(lockAtMs: Long, nowMs: Long): String {
    val diffMs = nowMs - lockAtMs
    if (diffMs <= 60_000L) return "Due now"
    val totalMinutes = (diffMs / 60_000L).toInt()
    val hours = totalMinutes / 60
    val mins = totalMinutes % 60
    return when {
      hours > 0 && mins > 0 -> "Overdue by ${hours}h ${mins}m"
      hours > 0 -> "Overdue by ${hours}h"
      else -> "Overdue by ${mins}m"
    }
  }

  fun isBeforeTarget(dueDate: String, dueTime: String, completedAtMs: Long): Boolean {
    val dueAtMs = parseDueAtMs(dueDate, dueTime) ?: return false
    return completedAtMs <= dueAtMs
  }
}
