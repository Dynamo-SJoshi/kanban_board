package expo.modules.focusguard

import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import android.telecom.TelecomManager
import android.view.inputmethod.InputMethodManager
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal object FocusGuardStore {
  private const val PREFS_NAME = "northstar_focus_guard"
  private const val KEY_SNAPSHOT = "snapshot_v1"
  private const val KEY_PENDING_ACTIONS = "pending_actions_v1"
  private const val KEY_BYPASS_LOG = "bypass_log_v1"
  private const val KEY_ACTIVE_PASS = "active_pass_v1"
  private const val KEY_URGENT_PASSES = "urgent_passes_v1"
  private const val KEY_LOCAL_OVERRIDES = "local_task_overrides_v1"
  private const val KEY_SCHEDULED_TASK_IDS = "scheduled_task_ids_v1"

  private const val MAX_BYPASS_LOG_ENTRIES = 100
  private const val MAX_SNAPSHOT_BYTES = 64 * 1024 // safety cap; normalized snapshot omits descriptions
  private const val EXEMPT_CACHE_TTL_MS = 30_000L

  private val HARD_EXEMPT_PACKAGES: Set<String> = setOf(
    "android",
    "com.android.systemui",
    "com.android.settings",
    "com.android.permissioncontroller",
    "com.google.android.permissioncontroller",
    "com.android.packageinstaller",
    "com.google.android.packageinstaller",
    "com.android.phone",
    "com.android.server.telecom",
    "com.android.dialer",
    "com.google.android.dialer",
    "com.samsung.android.dialer",
    "com.samsung.android.incallui",
    "com.android.incallui",
    "com.android.emergency",
    "com.google.android.apps.safetyhub"
  )

  private val lock = Any()

  // In-memory snapshot cache invalidated on every write inside `lock`.
  private var snapshotLoaded: Boolean = false
  private var cachedSnapshot: NativeFocusSnapshot? = null

  // Monotonic timestamp guard so rapid local overrides never tie or regress.
  private var lastOverrideTsMs: Long = 0L

  // Cached runtime hard-exempt packages (default dialer, launchers, enabled IMEs).
  @Volatile
  private var cachedRuntimeExempts: Set<String> = emptySet()

  @Volatile
  private var runtimeExemptsCheckedAtElapsedMs: Long = 0L

  private fun prefs(context: Context): SharedPreferences {
    return context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  }

  private fun nextMonotonicTimestampLocked(nowMs: Long): Long {
    val next = if (nowMs > lastOverrideTsMs) nowMs else lastOverrideTsMs + 1L
    lastOverrideTsMs = next
    return next
  }

  private fun readSnapshotLocked(sp: SharedPreferences): NativeFocusSnapshot? {
    if (!snapshotLoaded) {
      val raw = sp.getString(KEY_SNAPSHOT, null)
      cachedSnapshot = NativeFocusSnapshot.fromJsonString(raw)
      snapshotLoaded = true
    }
    return cachedSnapshot
  }

  private fun writeSnapshotLocked(sp: SharedPreferences, snapshot: NativeFocusSnapshot) {
    cachedSnapshot = snapshot
    snapshotLoaded = true
    sp.edit().putString(KEY_SNAPSHOT, snapshot.toJson().toString()).apply()
  }

  // --- Snapshot ---

  fun saveSnapshotJson(context: Context, snapshotJson: String): Boolean {
    val parsed = NativeFocusSnapshot.fromJsonString(snapshotJson) ?: return false
    val normalizedJson = parsed.toJson().toString()
    if (normalizedJson.toByteArray(Charsets.UTF_8).size > MAX_SNAPSHOT_BYTES) {
      return false
    }
    synchronized(lock) {
      val sp = prefs(context)
      val pendingCardIds = readPendingActionsLocked(sp).map { it.cardId }.toSet()
      val overrides = readOverridesLocked(sp).toMutableMap()

      // Drop stale overrides once a strictly newer snapshot arrives and no pending action remains.
      val iter = overrides.entries.iterator()
      while (iter.hasNext()) {
        val (cardId, ov) = iter.next()
        if (cardId !in pendingCardIds && parsed.updatedAtMs > ov.updatedAtMs) {
          iter.remove()
        }
      }
      writeOverridesLocked(sp, overrides)

      cachedSnapshot = parsed
      snapshotLoaded = true
      sp.edit().putString(KEY_SNAPSHOT, normalizedJson).apply()
    }
    return true
  }

  fun getSnapshot(context: Context): NativeFocusSnapshot? {
    synchronized(lock) {
      return readSnapshotLocked(prefs(context))
    }
  }

  fun saveSnapshotInternal(context: Context, snapshot: NativeFocusSnapshot) {
    synchronized(lock) {
      writeSnapshotLocked(prefs(context), snapshot)
    }
  }

  // --- Atomic read-modify-write helpers ---

  fun applyProgressUpdate(
    context: Context,
    cardId: String,
    newProgress: String,
    action: PendingNativeAction,
    nowMs: Long
  ) {
    synchronized(lock) {
      val sp = prefs(context)
      val monotonicTs = nextMonotonicTimestampLocked(nowMs)
      upsertOverrideLocked(
        sp,
        LocalTaskOverride(cardId = cardId, progress = newProgress, updatedAtMs = monotonicTs),
        clearSnooze = false
      )
      val current = readSnapshotLocked(sp)
      if (current != null) {
        val updatedTasks = current.tasks.map { task ->
          if (task.id == cardId) task.copy(progress = newProgress) else task
        }
        writeSnapshotLocked(sp, current.copy(tasks = updatedTasks))
      }
      enqueuePendingActionLocked(sp, action)
    }
  }

  fun applySnoozeUpdate(
    context: Context,
    cardId: String,
    snoozeUntilMs: Long,
    action: PendingNativeAction,
    nowMs: Long
  ) {
    synchronized(lock) {
      val sp = prefs(context)
      val monotonicTs = nextMonotonicTimestampLocked(nowMs)
      upsertOverrideLocked(
        sp,
        LocalTaskOverride(cardId = cardId, snoozedUntilMs = snoozeUntilMs, updatedAtMs = monotonicTs),
        clearSnooze = false
      )
      val current = readSnapshotLocked(sp)
      if (current != null) {
        val updatedTasks = current.tasks.map { task ->
          if (task.id == cardId) task.copy(snoozedUntilMs = snoozeUntilMs) else task
        }
        writeSnapshotLocked(sp, current.copy(tasks = updatedTasks))
      }
      enqueuePendingActionLocked(sp, action)
    }
  }

  fun applyPostponeUpdate(
    context: Context,
    cardId: String,
    newDate: String,
    newTime: String,
    action: PendingNativeAction,
    bypassLogPackage: String,
    bypassLogAppLabel: String,
    bypassLogReason: String,
    taskTitle: String,
    nowMs: Long
  ) {
    synchronized(lock) {
      val sp = prefs(context)
      val monotonicTs = nextMonotonicTimestampLocked(nowMs)
      upsertOverrideLocked(
        sp,
        LocalTaskOverride(
          cardId = cardId,
          dueDate = newDate,
          dueTime = newTime,
          snoozedUntilMs = null,
          updatedAtMs = monotonicTs
        ),
        clearSnooze = true
      )
      val current = readSnapshotLocked(sp)
      if (current != null) {
        val updatedTasks = current.tasks.map { existing ->
          if (existing.id == cardId) {
            existing.copy(dueDate = newDate, dueTime = newTime, snoozedUntilMs = null)
          } else {
            existing
          }
        }
        writeSnapshotLocked(sp, current.copy(tasks = updatedTasks))
      }
      enqueuePendingActionLocked(sp, action)
      appendBypassLogLocked(
        sp,
        packageName = bypassLogPackage,
        appLabel = bypassLogAppLabel,
        action = "postpone",
        reason = bypassLogReason,
        taskTitle = taskTitle,
        durationMinutes = null,
        timestampMs = nowMs
      )
    }
  }

  fun applyCancelUpdate(
    context: Context,
    cardId: String,
    action: PendingNativeAction,
    bypassLogPackage: String,
    bypassLogAppLabel: String,
    bypassLogReason: String,
    taskTitle: String,
    nowMs: Long
  ) {
    synchronized(lock) {
      val sp = prefs(context)
      val monotonicTs = nextMonotonicTimestampLocked(nowMs)
      upsertOverrideLocked(
        sp,
        LocalTaskOverride(
          cardId = cardId,
          cancelledLocally = true,
          updatedAtMs = monotonicTs
        ),
        clearSnooze = false
      )
      val current = readSnapshotLocked(sp)
      if (current != null) {
        val updatedTasks = current.tasks.map { existing ->
          if (existing.id == cardId) existing.copy(cancelledLocally = true) else existing
        }
        writeSnapshotLocked(sp, current.copy(tasks = updatedTasks))
      }
      enqueuePendingActionLocked(sp, action)
      appendBypassLogLocked(
        sp,
        packageName = bypassLogPackage,
        appLabel = bypassLogAppLabel,
        action = "cancel",
        reason = bypassLogReason,
        taskTitle = taskTitle,
        durationMinutes = null,
        timestampMs = nowMs
      )
    }
  }

  // --- Local task overrides ---

  fun getOverrides(context: Context): Map<String, LocalTaskOverride> {
    synchronized(lock) {
      return readOverridesLocked(prefs(context))
    }
  }

  fun upsertOverride(context: Context, override: LocalTaskOverride, clearSnooze: Boolean = false) {
    synchronized(lock) {
      val sp = prefs(context)
      val monotonicTs = nextMonotonicTimestampLocked(override.updatedAtMs)
      upsertOverrideLocked(sp, override.copy(updatedAtMs = monotonicTs), clearSnooze)
    }
  }

  private fun upsertOverrideLocked(
    sp: SharedPreferences,
    override: LocalTaskOverride,
    clearSnooze: Boolean
  ) {
    val map = readOverridesLocked(sp).toMutableMap()
    val existing = map[override.cardId]
    val merged = if (existing == null) {
      if (clearSnooze) override.copy(snoozedUntilMs = null) else override
    } else {
      LocalTaskOverride(
        cardId = override.cardId,
        progress = override.progress ?: existing.progress,
        snoozedUntilMs = if (clearSnooze) null else (override.snoozedUntilMs ?: existing.snoozedUntilMs),
        cancelledLocally = override.cancelledLocally ?: existing.cancelledLocally,
        dueDate = override.dueDate ?: existing.dueDate,
        dueTime = override.dueTime ?: existing.dueTime,
        updatedAtMs = maxOf(override.updatedAtMs, existing.updatedAtMs)
      )
    }
    map[override.cardId] = merged
    writeOverridesLocked(sp, map)
  }

  private fun readOverridesLocked(sp: SharedPreferences): Map<String, LocalTaskOverride> {
    val raw = sp.getString(KEY_LOCAL_OVERRIDES, null) ?: return emptyMap()
    return try {
      val obj = JSONObject(raw)
      val map = mutableMapOf<String, LocalTaskOverride>()
      val keys = obj.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        val item = obj.optJSONObject(key) ?: continue
        LocalTaskOverride.fromJson(item)?.let { map[key] = it }
      }
      map
    } catch (_: Throwable) {
      emptyMap()
    }
  }

  private fun writeOverridesLocked(sp: SharedPreferences, map: Map<String, LocalTaskOverride>) {
    val obj = JSONObject()
    for ((k, v) in map) {
      obj.put(k, v.toJson())
    }
    sp.edit().putString(KEY_LOCAL_OVERRIDES, obj.toString()).apply()
  }

  // --- Effective tasks & locking ---

  fun getEffectiveTasks(
    context: Context,
    snapshot: NativeFocusSnapshot? = getSnapshot(context)
  ): List<FocusTaskSnapshot> {
    if (snapshot == null) return emptyList()
    val overrides = getOverrides(context)
    return mergeOverrides(snapshot.tasks, overrides)
  }

  private fun mergeOverrides(
    tasks: List<FocusTaskSnapshot>,
    overrides: Map<String, LocalTaskOverride>
  ): List<FocusTaskSnapshot> {
    if (overrides.isEmpty()) return tasks
    return tasks.map { task ->
      val ov = overrides[task.id] ?: return@map task
      task.copy(
        progress = ov.progress ?: task.progress,
        dueDate = ov.dueDate ?: task.dueDate,
        dueTime = ov.dueTime ?: task.dueTime,
        snoozedUntilMs = ov.snoozedUntilMs ?: task.snoozedUntilMs,
        cancelledLocally = ov.cancelledLocally ?: task.cancelledLocally
      )
    }
  }

  fun getEffectiveTaskById(context: Context, cardId: String): FocusTaskSnapshot? {
    synchronized(lock) {
      val sp = prefs(context)
      val snapshot = readSnapshotLocked(sp) ?: return null
      val overrides = readOverridesLocked(sp)
      return mergeOverrides(snapshot.tasks, overrides).firstOrNull { it.id == cardId }
    }
  }

  fun getLockingTasks(context: Context, nowMs: Long = System.currentTimeMillis()): List<FocusTaskSnapshot> {
    val snapshot: NativeFocusSnapshot
    val tasks: List<FocusTaskSnapshot>
    synchronized(lock) {
      val sp = prefs(context)
      snapshot = readSnapshotLocked(sp) ?: return emptyList()
      if (!snapshot.enabled) return emptyList()
      tasks = mergeOverrides(snapshot.tasks, readOverridesLocked(sp))
    }
    return computeLockingTasks(tasks, snapshot.timers, nowMs)
  }

  private fun computeLockingTasks(
    tasks: List<FocusTaskSnapshot>,
    timers: FocusTimers,
    nowMs: Long
  ): List<FocusTaskSnapshot> {
    return tasks.filter { task ->
      if (FocusTimeUtils.isDoneProgress(task.progress)) return@filter false
      if (task.cancelledLocally == true) return@filter false
      if (task.snoozedUntilMs != null && nowMs < task.snoozedUntilMs) return@filter false
      val times = FocusTimeUtils.computeScheduleTimes(task.dueDate, task.dueTime, timers)
        ?: return@filter false
      nowMs >= times.lockAtMs
    }.sortedBy { task ->
      FocusTimeUtils.parseDueAtMs(task.dueDate, task.dueTime) ?: Long.MAX_VALUE
    }
  }

  fun isPackageHardExempt(context: Context, packageName: String): Boolean {
    if (packageName.isBlank()) return true
    if (packageName == context.packageName) return true
    if (packageName in HARD_EXEMPT_PACKAGES) return true
    val runtimeExempts = getRuntimeExemptPackages(context)
    return packageName in runtimeExempts
  }

  private fun getRuntimeExemptPackages(context: Context): Set<String> {
    val nowElapsed = SystemClock.elapsedRealtime()
    val cached = cachedRuntimeExempts
    if (cached.isNotEmpty() && (nowElapsed - runtimeExemptsCheckedAtElapsedMs) < EXEMPT_CACHE_TTL_MS) {
      return cached
    }

    val appCtx = context.applicationContext
    val pm = appCtx.packageManager
    val resolved = mutableSetOf<String>()

    // Default dialer package
    try {
      val telecom = appCtx.getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
      telecom?.defaultDialerPackage?.takeIf { it.isNotBlank() }?.let { resolved.add(it) }
    } catch (_: Throwable) {
    }

    // All home launcher packages (prevents trapping the user on multi-launcher devices)
    try {
      val homeIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
      val homes = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        pm.queryIntentActivities(homeIntent, PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_ALL.toLong()))
      } else {
        @Suppress("DEPRECATION")
        pm.queryIntentActivities(homeIntent, PackageManager.MATCH_ALL)
      }
      homes.forEach { info ->
        info.activityInfo?.packageName?.takeIf { it.isNotBlank() }?.let { resolved.add(it) }
      }
    } catch (_: Throwable) {
    }

    // Default IME + ALL enabled IMEs so users can always type Break Glass confirmation.
    try {
      val defaultIme = Settings.Secure.getString(
        appCtx.contentResolver,
        Settings.Secure.DEFAULT_INPUT_METHOD
      )
      defaultIme?.substringBefore('/')?.takeIf { it.isNotBlank() }?.let { resolved.add(it) }
    } catch (_: Throwable) {
    }

    try {
      val imm = appCtx.getSystemService(Context.INPUT_METHOD_SERVICE) as? InputMethodManager
      imm?.enabledInputMethodList?.forEach { info ->
        info.packageName?.takeIf { it.isNotBlank() }?.let { resolved.add(it) }
      }
    } catch (_: Throwable) {
    }

    cachedRuntimeExempts = resolved
    runtimeExemptsCheckedAtElapsedMs = nowElapsed
    return resolved
  }

  fun shouldBlockPackage(context: Context, packageName: String, nowMs: Long = System.currentTimeMillis()): Boolean {
    if (isPackageHardExempt(context, packageName)) return false

    synchronized(lock) {
      val sp = prefs(context)
      val snapshot = readSnapshotLocked(sp) ?: return false
      if (!snapshot.enabled) return false
      if (snapshot.blockedPackages.isEmpty()) return false
      if (packageName in snapshot.allowedPackages) return false
      if (packageName !in snapshot.blockedPackages) return false

      // Active time-boxed Break Glass pass lets the user in until expiresAtMs.
      val activePass = readActivePassLocked(sp, nowMs)
      if (activePass != null && (activePass.packageName == packageName || activePass.packageName.isEmpty())) {
        return false
      }

      val tasks = mergeOverrides(snapshot.tasks, readOverridesLocked(sp))
      return computeLockingTasks(tasks, snapshot.timers, nowMs).isNotEmpty()
    }
  }

  // --- Pending native actions ---

  fun enqueuePendingAction(context: Context, action: PendingNativeAction) {
    synchronized(lock) {
      enqueuePendingActionLocked(prefs(context), action)
    }
  }

  private fun enqueuePendingActionLocked(sp: SharedPreferences, action: PendingNativeAction) {
    val list = readPendingActionsLocked(sp).toMutableList()
    list.add(action)
    val trimmed = if (list.size > 200) list.takeLast(200) else list
    writePendingActionsLocked(sp, trimmed)
  }

  fun getPendingActionsJson(context: Context): String {
    synchronized(lock) {
      val arr = JSONArray()
      readPendingActionsLocked(prefs(context)).forEach { arr.put(it.toJson()) }
      return arr.toString()
    }
  }

  fun clearPendingActionsByIds(context: Context, actionIds: List<String>): Boolean {
    if (actionIds.isEmpty()) return true
    val toRemove = actionIds.toSet()
    synchronized(lock) {
      val sp = prefs(context)
      val remaining = readPendingActionsLocked(sp).filter { it.id !in toRemove }
      writePendingActionsLocked(sp, remaining)
    }
    return true
  }

  private fun readPendingActionsLocked(sp: SharedPreferences): List<PendingNativeAction> {
    val raw = sp.getString(KEY_PENDING_ACTIONS, null) ?: return emptyList()
    return try {
      val arr = JSONArray(raw)
      val list = mutableListOf<PendingNativeAction>()
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        PendingNativeAction.fromJson(obj)?.let { list.add(it) }
      }
      list
    } catch (_: Throwable) {
      emptyList()
    }
  }

  private fun writePendingActionsLocked(sp: SharedPreferences, list: List<PendingNativeAction>) {
    val arr = JSONArray()
    list.forEach { arr.put(it.toJson()) }
    sp.edit().putString(KEY_PENDING_ACTIONS, arr.toString()).apply()
  }

  // --- Bypass log ring buffer (max 100) ---

  fun appendBypassLog(
    context: Context,
    packageName: String,
    appLabel: String,
    action: String,
    reason: String,
    taskTitle: String? = null,
    durationMinutes: Int? = null,
    timestampMs: Long = System.currentTimeMillis()
  ) {
    synchronized(lock) {
      appendBypassLogLocked(
        prefs(context),
        packageName = packageName,
        appLabel = appLabel,
        action = action,
        reason = reason,
        taskTitle = taskTitle,
        durationMinutes = durationMinutes,
        timestampMs = timestampMs
      )
    }
  }

  private fun appendBypassLogLocked(
    sp: SharedPreferences,
    packageName: String,
    appLabel: String,
    action: String,
    reason: String,
    taskTitle: String?,
    durationMinutes: Int?,
    timestampMs: Long
  ) {
    val entry = BypassLogEntry(
      id = UUID.randomUUID().toString(),
      timestampMs = timestampMs,
      packageName = packageName,
      appLabel = appLabel,
      action = action,
      reason = reason,
      taskTitle = taskTitle,
      durationMinutes = durationMinutes
    )
    val list = readBypassLogLocked(sp).toMutableList()
    list.add(0, entry) // newest first
    val capped = if (list.size > MAX_BYPASS_LOG_ENTRIES) {
      list.subList(0, MAX_BYPASS_LOG_ENTRIES).toList()
    } else {
      list
    }
    val arr = JSONArray()
    capped.forEach { arr.put(it.toJson()) }
    sp.edit().putString(KEY_BYPASS_LOG, arr.toString()).apply()
  }

  fun getBypassLogJson(context: Context): String {
    synchronized(lock) {
      val arr = JSONArray()
      readBypassLogLocked(prefs(context)).forEach { arr.put(it.toJson()) }
      return arr.toString()
    }
  }

  fun clearBypassLog(context: Context): Boolean {
    synchronized(lock) {
      prefs(context).edit().remove(KEY_BYPASS_LOG).apply()
    }
    return true
  }

  private fun readBypassLogLocked(sp: SharedPreferences): List<BypassLogEntry> {
    val raw = sp.getString(KEY_BYPASS_LOG, null) ?: return emptyList()
    return try {
      val arr = JSONArray(raw)
      val list = mutableListOf<BypassLogEntry>()
      for (i in 0 until arr.length()) {
        val obj = arr.optJSONObject(i) ?: continue
        BypassLogEntry.fromJson(obj)?.let { list.add(it) }
      }
      list
    } catch (_: Throwable) {
      emptyList()
    }
  }

  // --- Active Break Glass pass ---

  fun saveActivePass(context: Context, pass: ActivePass) {
    synchronized(lock) {
      prefs(context).edit().putString(KEY_ACTIVE_PASS, pass.toJson().toString()).apply()
    }
  }

  fun getActivePass(context: Context, nowMs: Long = System.currentTimeMillis()): ActivePass? {
    synchronized(lock) {
      return readActivePassLocked(prefs(context), nowMs)
    }
  }

  private fun readActivePassLocked(sp: SharedPreferences, nowMs: Long): ActivePass? {
    val pass = ActivePass.fromJsonString(sp.getString(KEY_ACTIVE_PASS, null)) ?: return null
    if (nowMs >= pass.expiresAtMs) {
      sp.edit().remove(KEY_ACTIVE_PASS).apply()
      return null
    }
    return pass
  }

  fun getActivePassJson(context: Context, nowMs: Long = System.currentTimeMillis()): String? {
    return getActivePass(context, nowMs)?.toJson()?.toString()
  }

  // --- Daily urgent pass counter ---

  fun getUrgentPassesUsedToday(context: Context, nowMs: Long = System.currentTimeMillis()): Int {
    val today = FocusTimeUtils.formatDateYMD(nowMs)
    synchronized(lock) {
      val raw = prefs(context).getString(KEY_URGENT_PASSES, null) ?: return 0
      return try {
        val obj = JSONObject(raw)
        if (obj.optNonNullString("date") == today) {
          obj.optStrictInt("count", 0).coerceAtLeast(0)
        } else {
          0
        }
      } catch (_: Throwable) {
        0
      }
    }
  }

  fun incrementUrgentPassesUsedToday(context: Context, nowMs: Long = System.currentTimeMillis()): Int {
    val today = FocusTimeUtils.formatDateYMD(nowMs)
    synchronized(lock) {
      val sp = prefs(context)
      val current = try {
        val raw = sp.getString(KEY_URGENT_PASSES, null)
        if (raw != null) {
          val obj = JSONObject(raw)
          if (obj.optNonNullString("date") == today) obj.optStrictInt("count", 0).coerceAtLeast(0) else 0
        } else {
          0
        }
      } catch (_: Throwable) {
        0
      }
      val next = current + 1
      val payload = JSONObject().apply {
        put("date", today)
        put("count", next)
      }
      sp.edit().putString(KEY_URGENT_PASSES, payload.toString()).apply()
      return next
    }
  }

  // --- Tracked scheduled alarm task IDs ---

  fun getScheduledTaskIds(context: Context): Set<String> {
    synchronized(lock) {
      val stored = prefs(context).getStringSet(KEY_SCHEDULED_TASK_IDS, null)
      return stored?.toSet() ?: emptySet()
    }
  }

  fun saveScheduledTaskIds(context: Context, ids: Set<String>) {
    synchronized(lock) {
      prefs(context).edit().putStringSet(KEY_SCHEDULED_TASK_IDS, ids.toSet()).apply()
    }
  }
}
