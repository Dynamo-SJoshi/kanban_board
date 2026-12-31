package expo.modules.focusguard

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.text.Editable
import android.text.InputFilter
import android.text.InputType
import android.text.TextWatcher
import android.util.TypedValue
import android.view.ActionMode
import android.view.Gravity
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.graphics.PathParser
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import java.security.SecureRandom
import java.util.Calendar
import java.util.UUID

class FocusGuardBlockerActivity : Activity() {
  private enum class Stage {
    LOCKED,
    COOLDOWN,
    REASON,
    CONFIRM_CANCEL,
    URGENT_FORM,
    EXTRA_WAIT,
    PASS_GRANTED
  }

  private val handler = Handler(Looper.getMainLooper())
  private val rng = SecureRandom()

  private var blockedPackage: String = ""
  private var blockedAppLabel: String = "App"
  private var isTestMode: Boolean = false

  private var stage: Stage = Stage.LOCKED
  private var lockingTasks: List<FocusTaskSnapshot> = emptyList()
  private var snapshot: NativeFocusSnapshot? = null
  private var applyToAllTasks: Boolean = false
  private var selectedTaskId: String? = null

  // Cooldown / extra-wait timer state (strictly pauses on onPause / screen off)
  private var isResumedState: Boolean = false
  private var isScreenInteractive: Boolean = true
  private var countdownTotalMs: Long = 45_000L
  private var countdownRemainingMs: Long = 45_000L
  private var lastTickElapsedMs: Long = 0L
  private var countdownRing: CountdownRingView? = null
  private var countdownText: TextView? = null

  // Urgent Need state
  private var selectedUrgentReason: String = URGENT_REASONS.first()
  private var confirmationPhrase: String = ""
  private var lastInputLength: Int = 0
  private var suppressTextWatcher: Boolean = false
  private var grantedPassMinutes: Int = 10

  private lateinit var rootContainer: LinearLayout
  private var backInvokedCallback: Any? = null
  private var screenReceiverRegistered: Boolean = false

  private val screenStateReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      when (intent?.action) {
        Intent.ACTION_SCREEN_OFF -> {
          isScreenInteractive = false
          pauseCountdown()
        }
        Intent.ACTION_SCREEN_ON -> {
          isScreenInteractive = checkScreenInteractive()
          if (isResumedState && isScreenInteractive) {
            resumeCountdownIfNeeded()
          }
        }
      }
    }
  }

  private val countdownRunnable = object : Runnable {
    override fun run() {
      if (!isResumedState || !isScreenInteractive) return
      if (stage != Stage.COOLDOWN && stage != Stage.EXTRA_WAIT) return

      val nowElapsed = SystemClock.elapsedRealtime()
      val delta = (nowElapsed - lastTickElapsedMs).coerceAtLeast(0L)
      lastTickElapsedMs = nowElapsed
      countdownRemainingMs = (countdownRemainingMs - delta).coerceAtLeast(0L)

      updateCountdownUi()

      if (countdownRemainingMs <= 0L) {
        if (stage == Stage.COOLDOWN) {
          stage = Stage.REASON
          render()
        } else if (stage == Stage.EXTRA_WAIT) {
          grantUrgentPass()
        }
      } else {
        handler.postDelayed(this, TICK_INTERVAL_MS)
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)

    @Suppress("DEPRECATION")
    window.statusBarColor = COLOR_BG
    @Suppress("DEPRECATION")
    window.navigationBarColor = COLOR_BG

    readIntentExtras(intent)
    loadCurrentLockState()

    // Fail-safe: if nothing is actually locking and not in preview mode, close cleanly.
    if (!isTestMode && lockingTasks.isEmpty()) {
      finish()
      return
    }

    val scroll = ScrollView(this).apply {
      setBackgroundColor(COLOR_BG)
      isFillViewport = true
    }

    rootContainer = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(20), dp(28), dp(20), dp(28))
    }

    scroll.addView(
      rootContainer,
      ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
    )

    // Safe system-bar, cutout, and IME inset handling for Android 15/16 edge-to-edge
    scroll.setOnApplyWindowInsetsListener { view, insets ->
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val bars = insets.getInsets(
          android.view.WindowInsets.Type.systemBars() or
            android.view.WindowInsets.Type.displayCutout() or
            android.view.WindowInsets.Type.ime()
        )
        view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      } else {
        @Suppress("DEPRECATION")
        view.setPadding(
          insets.systemWindowInsetLeft,
          insets.systemWindowInsetTop,
          insets.systemWindowInsetRight,
          insets.systemWindowInsetBottom
        )
      }
      insets
    }

    setContentView(scroll)
    registerBackHandler()
    render()
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    setIntent(intent)
    // Do not disrupt or overwrite an in-progress Break Glass cooldown/form on stray events.
    val inActiveBreakGlassFlow =
      stage == Stage.COOLDOWN ||
        stage == Stage.EXTRA_WAIT ||
        stage == Stage.REASON ||
        stage == Stage.CONFIRM_CANCEL ||
        stage == Stage.URGENT_FORM
    if (inActiveBreakGlassFlow) {
      loadCurrentLockState()
      if (!isTestMode && lockingTasks.isEmpty()) {
        pauseCountdown()
        clearKeepScreenOn()
        finish()
      }
      return
    }

    val prevPkg = blockedPackage
    readIntentExtras(intent)
    loadCurrentLockState()

    if (!isTestMode && lockingTasks.isEmpty()) {
      pauseCountdown()
      clearKeepScreenOn()
      finish()
      return
    }

    if (prevPkg != blockedPackage) {
      pauseCountdown()
      stage = Stage.LOCKED
    }
    render()
  }

  override fun onStart() {
    super.onStart()
    registerScreenReceiver()
  }

  override fun onResume() {
    super.onResume()
    isResumedState = true
    isScreenInteractive = checkScreenInteractive()
    if (!isTestMode && stage != Stage.PASS_GRANTED) {
      val prevCount = lockingTasks.size
      loadCurrentLockState()
      if (lockingTasks.isEmpty()) {
        pauseCountdown()
        clearKeepScreenOn()
        finish()
        return
      }
      if (stage == Stage.LOCKED || lockingTasks.size != prevCount) {
        render()
      }
    }
    updateKeepScreenOnFlag()
    resumeCountdownIfNeeded()
  }

  override fun onPause() {
    isResumedState = false
    pauseCountdown()
    clearKeepScreenOn()
    super.onPause()
  }

  override fun onStop() {
    unregisterScreenReceiver()
    super.onStop()
  }

  override fun onDestroy() {
    pauseCountdown()
    clearKeepScreenOn()
    unregisterScreenReceiver()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val cb = backInvokedCallback as? OnBackInvokedCallback
      if (cb != null) {
        try {
          onBackInvokedDispatcher.unregisterOnBackInvokedCallback(cb)
        } catch (_: Throwable) {
        }
      }
      backInvokedCallback = null
    }
    super.onDestroy()
  }

  @Suppress("OVERRIDE_DEPRECATION", "DEPRECATION")
  override fun onBackPressed() {
    handleBackAction()
  }

  private fun registerBackHandler() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val cb = OnBackInvokedCallback { handleBackAction() }
      backInvokedCallback = cb
      onBackInvokedDispatcher.registerOnBackInvokedCallback(
        OnBackInvokedDispatcher.PRIORITY_DEFAULT,
        cb
      )
    }
  }

  private fun handleBackAction() {
    if (isTestMode) {
      finish()
      return
    }
    // Pressing Back returns to HOME launcher so Back can never bypass the lock.
    val home = Intent(Intent.ACTION_MAIN).apply {
      addCategory(Intent.CATEGORY_HOME)
      flags = Intent.FLAG_ACTIVITY_NEW_TASK
    }
    try {
      startActivity(home)
    } catch (_: Throwable) {
    }
  }

  private fun readIntentExtras(intent: Intent?) {
    blockedPackage = intent?.getStringExtra(EXTRA_BLOCKED_PACKAGE) ?: ""
    isTestMode = intent?.getBooleanExtra(EXTRA_TEST_MODE, false) ?: false
    blockedAppLabel = if (isTestMode && blockedPackage.isEmpty()) {
      "Preview App"
    } else {
      AppCatalog.getAppLabel(this, blockedPackage)
    }
  }

  private fun loadCurrentLockState() {
    snapshot = FocusGuardStore.getSnapshot(this)
    val realLocking = FocusGuardStore.getLockingTasks(this, System.currentTimeMillis())
    lockingTasks = if (isTestMode && realLocking.isEmpty()) {
      val now = System.currentTimeMillis()
      listOf(
        FocusTaskSnapshot(
          id = "__preview__",
          title = "Preview: Finish your scheduled focus task",
          columnTitle = "In Progress",
          dueDate = FocusTimeUtils.formatDateYMD(now),
          dueTime = FocusTimeUtils.formatTimeHHMM(now - 10 * 60_000L),
          progress = "1/2"
        )
      )
    } else {
      realLocking
    }
    if (selectedTaskId == null || lockingTasks.none { it.id == selectedTaskId }) {
      selectedTaskId = lockingTasks.firstOrNull()?.id
    }
  }

  private fun currentTimers(): FocusTimers = snapshot?.timers ?: FocusTimers()

  private fun getTargetedTasks(): List<FocusTaskSnapshot> {
    if (applyToAllTasks || lockingTasks.size <= 1) return lockingTasks
    return lockingTasks.filter { it.id == selectedTaskId }.ifEmpty { lockingTasks.take(1) }
  }

  private fun checkScreenInteractive(): Boolean {
    return try {
      val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return true
      pm.isInteractive
    } catch (_: Throwable) {
      true
    }
  }

  private fun registerScreenReceiver() {
    if (screenReceiverRegistered) return
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_SCREEN_OFF)
      addAction(Intent.ACTION_SCREEN_ON)
    }
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        registerReceiver(screenStateReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
      } else {
        registerReceiver(screenStateReceiver, filter)
      }
      screenReceiverRegistered = true
    } catch (_: Throwable) {
    }
  }

  private fun unregisterScreenReceiver() {
    if (!screenReceiverRegistered) return
    try {
      unregisterReceiver(screenStateReceiver)
    } catch (_: Throwable) {
    }
    screenReceiverRegistered = false
  }

  private fun startCountdown(seconds: Int) {
    pauseCountdown()
    countdownTotalMs = (seconds.coerceAtLeast(1) * 1000L)
    countdownRemainingMs = countdownTotalMs
    lastTickElapsedMs = SystemClock.elapsedRealtime()
    resumeCountdownIfNeeded()
  }

  private fun resumeCountdownIfNeeded() {
    if (!isResumedState || !isScreenInteractive) return
    if (stage != Stage.COOLDOWN && stage != Stage.EXTRA_WAIT) return
    handler.removeCallbacks(countdownRunnable)
    lastTickElapsedMs = SystemClock.elapsedRealtime()
    handler.postDelayed(countdownRunnable, TICK_INTERVAL_MS)
  }

  private fun pauseCountdown() {
    handler.removeCallbacks(countdownRunnable)
  }

  private fun updateCountdownUi() {
    val fraction = if (countdownTotalMs > 0L) {
      (countdownRemainingMs.toFloat() / countdownTotalMs.toFloat()).coerceIn(0f, 1f)
    } else {
      0f
    }
    countdownRing?.setProgress(fraction)
    val secsLeft = ((countdownRemainingMs + 999L) / 1000L).toInt().coerceAtLeast(0)
    countdownText?.text = "${secsLeft}s"
  }

  // --- Rendering ---

  private fun updateKeepScreenOnFlag() {
    if (stage == Stage.COOLDOWN || stage == Stage.EXTRA_WAIT) {
      window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    } else {
      window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
  }

  private fun clearKeepScreenOn() {
    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
  }

  private fun render() {
    rootContainer.removeAllViews()
    countdownRing = null
    countdownText = null
    updateKeepScreenOnFlag()

    when (stage) {
      Stage.LOCKED -> renderLocked()
      Stage.COOLDOWN -> renderCooldown(extraWait = false)
      Stage.REASON -> renderReasonChoice()
      Stage.CONFIRM_CANCEL -> renderConfirmCancel()
      Stage.URGENT_FORM -> renderUrgentForm()
      Stage.EXTRA_WAIT -> renderCooldown(extraWait = true)
      Stage.PASS_GRANTED -> renderPassGranted()
    }
  }

  private fun renderLocked() {
    if (isTestMode) {
      rootContainer.addView(buildPill("PREVIEW MODE", COLOR_CYAN, Color.parseColor("#083344")))
      addSpacer(rootContainer, 12)
    } else {
      rootContainer.addView(buildPill("FOCUS LOCK ACTIVE", COLOR_ROSE, Color.parseColor("#4c0519")))
      addSpacer(rootContainer, 12)
    }

    rootContainer.addView(
      buildHeading("$blockedAppLabel is paused").apply {
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 26f)
      }
    )
    addSpacer(rootContainer, 8)
    rootContainer.addView(
      buildBody(
        if (lockingTasks.size == 1) {
          "Finish your scheduled task to unlock $blockedAppLabel automatically."
        } else {
          "${lockingTasks.size} scheduled tasks need attention before $blockedAppLabel unlocks."
        }
      )
    )
    addSpacer(rootContainer, 20)

    val taskCard = buildCard()
    val nowMs = System.currentTimeMillis()
    val timers = currentTimers()
    lockingTasks.forEachIndexed { index, task ->
      if (index > 0) {
        taskCard.addView(buildDivider())
      }
      val row = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(0, if (index > 0) dp(12) else 0, 0, if (index < lockingTasks.lastIndex) dp(12) else 0)
      }
      row.addView(
        TextView(this).apply {
          text = task.title
          setTextColor(COLOR_TEXT)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
          typeface = Typeface.DEFAULT_BOLD
        }
      )
      val times = FocusTimeUtils.computeScheduleTimes(task.dueDate, task.dueTime, timers)
      val overdueLabel = if (times != null) {
        FocusTimeUtils.formatOverdueLabel(times.lockAtMs, nowMs)
      } else {
        "Scheduled"
      }
      val dueLabel = FocusTimeUtils.formatTime12h(task.dueTime)
      row.addView(
        TextView(this).apply {
          text = "$overdueLabel · Target $dueLabel · ${task.progress}"
          setTextColor(COLOR_ROSE)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
          setPadding(0, dp(4), 0, 0)
        }
      )
      taskCard.addView(row)
    }
    rootContainer.addView(taskCard)
    addSpacer(rootContainer, 24)

    rootContainer.addView(
      buildPrimaryButton("Open Northstar Board") {
        openNorthstarBoard()
      }
    )
    addSpacer(rootContainer, 12)
    rootContainer.addView(
      buildSecondaryButton("Need to get in? (Break Glass)") {
        stage = Stage.COOLDOWN
        startCountdown(currentTimers().breakGlassCooldownSeconds)
        render()
      }
    )
    if (isTestMode) {
      addSpacer(rootContainer, 10)
      rootContainer.addView(
        buildTextLink("Close Preview") { finish() }
      )
    }
  }

  private fun renderCooldown(extraWait: Boolean) {
    val timers = currentTimers()
    val usedToday = FocusGuardStore.getUrgentPassesUsedToday(this)

    val badgeText = if (extraWait) "DAILY LIMIT WAIT (+60s)" else "STEP 1 OF 3 · PAUSE"
    val badgeColor = if (extraWait) COLOR_AMBER else COLOR_CYAN
    val badgeBg = if (extraWait) Color.parseColor("#451a03") else Color.parseColor("#083344")
    rootContainer.addView(buildPill(badgeText, badgeColor, badgeBg))
    addSpacer(rootContainer, 12)

    rootContainer.addView(
      buildHeading(if (extraWait) "Daily urgent limit reached" else "Take a quick breath")
    )
    addSpacer(rootContainer, 8)
    rootContainer.addView(
      buildBody(
        if (extraWait) {
          "You've already used $usedToday of ${timers.maxUrgentPassesPerDay} urgent passes today. Wait 60 seconds with this screen open to unlock a temporary pass."
        } else {
          "Keep this screen open while the timer runs. Switching apps or locking the screen pauses the countdown."
        }
      )
    )
    addSpacer(rootContainer, 28)

    val ringWrapper = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
    }
    val ringColor = if (extraWait) COLOR_AMBER else COLOR_CYAN
    val ring = CountdownRingView(this, ringColor).apply {
      layoutParams = LinearLayout.LayoutParams(dp(180), dp(180))
    }

    val timerLabel = TextView(this).apply {
      setTextColor(COLOR_TEXT)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 36f)
      typeface = Typeface.DEFAULT_BOLD
      gravity = Gravity.CENTER
      setPadding(0, dp(14), 0, 0)
    }
    countdownRing = ring
    countdownText = timerLabel
    updateCountdownUi()

    ringWrapper.addView(ring)
    ringWrapper.addView(timerLabel)
    rootContainer.addView(ringWrapper)

    if (!extraWait && usedToday >= timers.maxUrgentPassesPerDay) {
      addSpacer(rootContainer, 16)
      val warnCard = buildCard(borderColor = COLOR_AMBER)
      warnCard.addView(
        TextView(this).apply {
          text = "Heads up: Urgent passes used today ($usedToday/${timers.maxUrgentPassesPerDay}). Choosing Urgent Need will require an extra 60s wait."
          setTextColor(COLOR_AMBER)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        }
      )
      rootContainer.addView(warnCard)
    }

    addSpacer(rootContainer, 28)
    rootContainer.addView(
      buildPrimaryButton("Go Back to Northstar") {
        pauseCountdown()
        openNorthstarBoard()
      }
    )
    addSpacer(rootContainer, 10)
    rootContainer.addView(
      buildTextLink("Cancel Break Glass") {
        pauseCountdown()
        stage = Stage.LOCKED
        render()
      }
    )
  }

  private fun renderReasonChoice() {
    rootContainer.addView(buildPill("STEP 2 OF 3 · CHOOSE REASON", COLOR_CYAN, Color.parseColor("#083344")))
    addSpacer(rootContainer, 12)
    rootContainer.addView(buildHeading("Why do you need $blockedAppLabel?"))
    addSpacer(rootContainer, 8)
    rootContainer.addView(buildBody("Pick an honest option so your board stays accurate."))
    addSpacer(rootContainer, 16)

    if (lockingTasks.size > 1) {
      val selectorCard = buildCard()
      selectorCard.addView(
        TextView(this).apply {
          text = "Apply postpone / cancel to:"
          setTextColor(COLOR_MUTED)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
          setPadding(0, 0, 0, dp(8))
        }
      )
      lockingTasks.forEach { task ->
        val isSelected = !applyToAllTasks && selectedTaskId == task.id
        selectorCard.addView(
          buildChoiceChip(task.title, isSelected) {
            applyToAllTasks = false
            selectedTaskId = task.id
            render()
          }
        )
        addSpacer(selectorCard, 6)
      }
      selectorCard.addView(
        buildChoiceChip("All ${lockingTasks.size} overdue tasks", applyToAllTasks) {
          applyToAllTasks = true
          render()
        }
      )
      rootContainer.addView(selectorCard)
      addSpacer(rootContainer, 14)
    }

    // Option 1: Postpone task
    val postponeCard = buildCard()
    postponeCard.addView(buildCardTitle("Postpone task"))
    postponeCard.addView(buildCardSubtitle("Move the target time forward and unlock right away."))
    addSpacer(postponeCard, 12)
    val postponeRow = LinearLayout(this).apply {
      orientation = LinearLayout.HORIZONTAL
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
    }
    listOf(
      "+30m" to 30,
      "+1h" to 60,
      "Tomorrow" to -1
    ).forEachIndexed { idx, (label, minutes) ->
      val btn = buildCompactButton(label, COLOR_CYAN) {
        handlePostpone(minutes, label)
      }
      val lp = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
      if (idx > 0) lp.leftMargin = dp(8)
      postponeRow.addView(btn, lp)
    }
    postponeCard.addView(postponeRow)
    rootContainer.addView(postponeCard)
    addSpacer(rootContainer, 12)

    // Option 2: Cancel / Drop task
    val cancelCard = buildCard()
    cancelCard.addView(buildCardTitle("Cancel / drop task"))
    cancelCard.addView(
      buildCardSubtitle("Stops blocking for this task without falsely marking it Done.")
    )
    addSpacer(cancelCard, 10)
    cancelCard.addView(
      buildSecondaryButton("Drop selected task", strokeColor = COLOR_ROSE, textColor = COLOR_ROSE) {
        stage = Stage.CONFIRM_CANCEL
        render()
      }
    )
    rootContainer.addView(cancelCard)
    addSpacer(rootContainer, 12)

    // Option 3: Urgent Need
    val timers = currentTimers()
    val usedToday = FocusGuardStore.getUrgentPassesUsedToday(this)
    val urgentCard = buildCard()
    urgentCard.addView(buildCardTitle("Urgent need (time-boxed pass)"))
    urgentCard.addView(
      buildCardSubtitle(
        "Unlocks $blockedAppLabel for ${timers.urgentPassMinutes} min only. Used today: $usedToday/${timers.maxUrgentPassesPerDay}."
      )
    )
    addSpacer(urgentCard, 10)
    urgentCard.addView(
      buildSecondaryButton("Continue with Urgent Pass", strokeColor = COLOR_AMBER, textColor = COLOR_AMBER) {
        confirmationPhrase = generateConfirmationPhrase()
        lastInputLength = 0
        stage = Stage.URGENT_FORM
        render()
      }
    )
    rootContainer.addView(urgentCard)

    addSpacer(rootContainer, 14)
    rootContainer.addView(
      buildTextLink("Go back to lock screen") {
        stage = Stage.LOCKED
        render()
      }
    )
  }

  private fun renderConfirmCancel() {
    val targets = getTargetedTasks()
    rootContainer.addView(buildPill("CONFIRM DROP", COLOR_ROSE, Color.parseColor("#4c0519")))
    addSpacer(rootContainer, 12)
    rootContainer.addView(buildHeading("Drop ${if (targets.size == 1) "this task" else "${targets.size} tasks"}?"))
    addSpacer(rootContainer, 8)
    rootContainer.addView(
      buildBody("Focus Guard will stop blocking on it. Your board will keep it open (it won't count as completed).")
    )
    addSpacer(rootContainer, 16)

    val card = buildCard(borderColor = COLOR_ROSE)
    targets.forEach { t ->
      card.addView(
        TextView(this).apply {
          text = "• ${t.title}"
          setTextColor(COLOR_TEXT)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
          setPadding(0, dp(4), 0, dp(4))
        }
      )
    }
    rootContainer.addView(card)
    addSpacer(rootContainer, 24)

    rootContainer.addView(
      buildPrimaryButton("Yes, Drop & Unlock", bgColor = COLOR_ROSE, textColor = Color.WHITE) {
        handleCancelTasks(targets)
      }
    )
    addSpacer(rootContainer, 10)
    rootContainer.addView(
      buildSecondaryButton("Back") {
        stage = Stage.REASON
        render()
      }
    )
  }

  private fun renderUrgentForm() {
    val timers = currentTimers()
    val usedToday = FocusGuardStore.getUrgentPassesUsedToday(this)
    val willAddExtraWait = usedToday >= timers.maxUrgentPassesPerDay

    rootContainer.addView(buildPill("STEP 3 OF 3 · URGENT PASS", COLOR_AMBER, Color.parseColor("#451a03")))
    addSpacer(rootContainer, 12)
    rootContainer.addView(buildHeading("Confirm urgent access"))
    addSpacer(rootContainer, 6)
    rootContainer.addView(
      buildBody(
        "Choose a reason and type the 6-character code below (exact uppercase, paste disabled)."
      )
    )

    if (willAddExtraWait) {
      addSpacer(rootContainer, 10)
      val warn = buildCard(borderColor = COLOR_AMBER)
      warn.addView(
        TextView(this).apply {
          text = "Daily urgent pass limit reached ($usedToday/${timers.maxUrgentPassesPerDay}). Submitting adds an extra 60s wait."
          setTextColor(COLOR_AMBER)
          setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        }
      )
      rootContainer.addView(warn)
    }

    addSpacer(rootContainer, 14)

    val reasonCard = buildCard()
    reasonCard.addView(buildCardTitle("Short reason"))
    addSpacer(reasonCard, 8)
    URGENT_REASONS.forEach { reason ->
      reasonCard.addView(
        buildChoiceChip(reason, selectedUrgentReason == reason) {
          selectedUrgentReason = reason
          lastInputLength = 0
          render()
        }
      )
      addSpacer(reasonCard, 6)
    }
    rootContainer.addView(reasonCard)
    addSpacer(rootContainer, 14)

    lastInputLength = 0

    val phraseCard = buildCard()
    phraseCard.addView(buildCardTitle("Type this code exactly"))
    addSpacer(phraseCard, 8)
    phraseCard.addView(
      TextView(this).apply {
        text = confirmationPhrase
        setTextColor(COLOR_CYAN)
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 28f)
        typeface = Typeface.MONOSPACE
        letterSpacing = 0.25f
        gravity = Gravity.CENTER
        setPadding(dp(12), dp(14), dp(12), dp(14))
        background = roundedRect(COLOR_BG, dp(10).toFloat(), COLOR_BORDER, dp(1))
        setTextIsSelectable(false)
      }
    )
    addSpacer(phraseCard, 12)

    val errorText = TextView(this).apply {
      setTextColor(COLOR_ROSE)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      visibility = View.GONE
      setPadding(0, dp(6), 0, 0)
    }

    val input = EditText(this).apply {
      hint = "Enter 6 characters"
      setHintTextColor(COLOR_MUTED)
      setTextColor(COLOR_TEXT)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
      typeface = Typeface.MONOSPACE
      letterSpacing = 0.2f
      gravity = Gravity.CENTER
      isSingleLine = true
      isLongClickable = false
      setTextIsSelectable(false)
      inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
      filters = arrayOf(InputFilter.LengthFilter(confirmationPhrase.length))
      background = roundedRect(COLOR_BG, dp(10).toFloat(), COLOR_BORDER, dp(1))
      setPadding(dp(12), dp(12), dp(12), dp(12))
      val blockPasteCallback = object : ActionMode.Callback {
        override fun onCreateActionMode(mode: ActionMode?, menu: Menu?): Boolean = false
        override fun onPrepareActionMode(mode: ActionMode?, menu: Menu?): Boolean = false
        override fun onActionItemClicked(mode: ActionMode?, item: MenuItem?): Boolean = false
        override fun onDestroyActionMode(mode: ActionMode?) {}
      }
      customSelectionActionModeCallback = blockPasteCallback
      customInsertionActionModeCallback = blockPasteCallback
    }

    val submitBtn = buildPrimaryButton(
      if (willAddExtraWait) "Start +60s Extra Wait" else "Grant ${timers.urgentPassMinutes}m Pass",
      bgColor = COLOR_AMBER,
      textColor = Color.parseColor("#0f172a")
    ) {
      val typed = input.text.toString()
      if (typed != confirmationPhrase) {
        errorText.text = "Code doesn't match. Please try again."
        errorText.visibility = View.VISIBLE
        return@buildPrimaryButton
      }
      errorText.visibility = View.GONE
      if (willAddExtraWait) {
        stage = Stage.EXTRA_WAIT
        startCountdown(EXTRA_WAIT_SECONDS)
        render()
      } else {
        grantUrgentPass()
      }
    }
    submitBtn.isEnabled = false
    submitBtn.alpha = 0.45f

    input.addTextChangedListener(object : TextWatcher {
      override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
      override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
        if (suppressTextWatcher) return
        val currentLen = s?.length ?: 0
        // Reject paste (more than 1 char inserted at once).
        if (count > 1 && (currentLen - lastInputLength) > 1) {
          suppressTextWatcher = true
          input.setText("")
          lastInputLength = 0
          suppressTextWatcher = false
          errorText.text = "Pasting is disabled — type the 6 characters manually."
          errorText.visibility = View.VISIBLE
          submitBtn.isEnabled = false
          submitBtn.alpha = 0.45f
          return
        }
        lastInputLength = currentLen
        val matches = s?.toString() == confirmationPhrase
        submitBtn.isEnabled = matches
        submitBtn.alpha = if (matches) 1f else 0.45f
        if (matches) {
          errorText.visibility = View.GONE
        } else if (currentLen == confirmationPhrase.length) {
          errorText.text = "Code doesn't match. Please try again."
          errorText.visibility = View.VISIBLE
        } else {
          errorText.visibility = View.GONE
        }
      }
      override fun afterTextChanged(s: Editable?) {}
    })

    phraseCard.addView(input)
    phraseCard.addView(errorText)
    rootContainer.addView(phraseCard)
    addSpacer(rootContainer, 20)

    rootContainer.addView(submitBtn)
    addSpacer(rootContainer, 10)
    rootContainer.addView(
      buildSecondaryButton("Back") {
        stage = Stage.REASON
        render()
      }
    )
  }

  private fun renderPassGranted() {
    rootContainer.addView(buildPill("PASS ACTIVE", COLOR_EMERALD, Color.parseColor("#064e3b")))
    addSpacer(rootContainer, 12)
    rootContainer.addView(
      buildHeading(
        if (isTestMode) "Preview complete" else "$blockedAppLabel unlocked for ${grantedPassMinutes}m"
      )
    )
    addSpacer(rootContainer, 8)
    rootContainer.addView(
      buildBody(
        if (isTestMode) {
          "Nothing was saved or changed. Real Break Glass unlocks work the exact same way."
        } else {
          "Reason logged: $selectedUrgentReason. Focus Guard will automatically re-lock when your ${grantedPassMinutes}-minute pass expires."
        }
      )
    )
    addSpacer(rootContainer, 24)
    rootContainer.addView(
      buildPrimaryButton(if (isTestMode) "Close Preview" else "Open $blockedAppLabel") {
        if (isTestMode) {
          finish()
        } else {
          launchBlockedAppAndFinish()
        }
      }
    )
  }

  // --- Actions ---

  private fun handlePostpone(minutesToAdd: Int, label: String) {
    val targets = getTargetedTasks()
    if (isTestMode) {
      grantedPassMinutes = 0
      selectedUrgentReason = "Preview postpone ($label)"
      stage = Stage.PASS_GRANTED
      render()
      return
    }

    val snap = snapshot ?: return
    val nowMs = System.currentTimeMillis()

    for (task in targets) {
      val baseMs = maxOf(
        nowMs,
        FocusTimeUtils.parseDueAtMs(task.dueDate, task.dueTime) ?: nowMs
      )
      val newDueMs = if (minutesToAdd < 0) {
        // Tomorrow same time-of-day (preserving original hour:minute even if >1 day overdue)
        val parsed = FocusTimeUtils.parseDueAtMs(task.dueDate, task.dueTime) ?: nowMs
        val origCal = Calendar.getInstance().apply { timeInMillis = parsed }
        val origHour = origCal.get(Calendar.HOUR_OF_DAY)
        val origMinute = origCal.get(Calendar.MINUTE)
        val cal = Calendar.getInstance().apply { timeInMillis = parsed }
        cal.add(Calendar.DAY_OF_YEAR, 1)
        if (cal.timeInMillis <= nowMs) {
          cal.timeInMillis = nowMs
          cal.add(Calendar.DAY_OF_YEAR, 1)
          cal.set(Calendar.HOUR_OF_DAY, origHour)
          cal.set(Calendar.MINUTE, origMinute)
          cal.set(Calendar.SECOND, 0)
          cal.set(Calendar.MILLISECOND, 0)
        }
        cal.timeInMillis
      } else {
        baseMs + minutesToAdd * 60_000L
      }

      val newDate = FocusTimeUtils.formatDateYMD(newDueMs)
      val newTime = FocusTimeUtils.formatTimeHHMM(newDueMs)

      FocusGuardStore.applyPostponeUpdate(
        this,
        cardId = task.id,
        newDate = newDate,
        newTime = newTime,
        action = PendingNativeAction(
          id = UUID.randomUUID().toString(),
          userId = snap.userId,
          cardId = task.id,
          type = "postpone",
          newDueDate = newDate,
          newDueTime = newTime,
          reason = "Postponed $label via Break Glass",
          createdAtMs = nowMs
        ),
        bypassLogPackage = blockedPackage,
        bypassLogAppLabel = blockedAppLabel,
        bypassLogReason = "Postponed $label",
        taskTitle = task.title,
        nowMs = nowMs
      )

      TaskAlarmScheduler.dismissTaskNotification(this, task.id)
    }

    snapshot = FocusGuardStore.getSnapshot(this)
    TaskAlarmScheduler.rescheduleAll(this)

    refreshOrUnlock()
  }

  private fun handleCancelTasks(targets: List<FocusTaskSnapshot>) {
    if (isTestMode) {
      selectedUrgentReason = "Preview cancel"
      stage = Stage.PASS_GRANTED
      render()
      return
    }

    val snap = snapshot ?: return
    val nowMs = System.currentTimeMillis()

    for (task in targets) {
      FocusGuardStore.applyCancelUpdate(
        this,
        cardId = task.id,
        action = PendingNativeAction(
          id = UUID.randomUUID().toString(),
          userId = snap.userId,
          cardId = task.id,
          type = "cancel",
          reason = "Dropped via Break Glass",
          createdAtMs = nowMs
        ),
        bypassLogPackage = blockedPackage,
        bypassLogAppLabel = blockedAppLabel,
        bypassLogReason = "Dropped task",
        taskTitle = task.title,
        nowMs = nowMs
      )

      TaskAlarmScheduler.cancelTaskAlarms(this, task.id)
      TaskAlarmScheduler.dismissTaskNotification(this, task.id)
    }

    snapshot = FocusGuardStore.getSnapshot(this)

    refreshOrUnlock()
  }

  private fun grantUrgentPass() {
    val timers = currentTimers()
    grantedPassMinutes = timers.urgentPassMinutes.coerceAtLeast(1)

    if (!isTestMode) {
      val nowMs = System.currentTimeMillis()
      val expiresAtMs = nowMs + grantedPassMinutes * 60_000L
      FocusGuardStore.saveActivePass(
        this,
        ActivePass(
          packageName = blockedPackage,
          appLabel = blockedAppLabel,
          reason = selectedUrgentReason,
          startedAtMs = nowMs,
          expiresAtMs = expiresAtMs,
          durationMinutes = grantedPassMinutes
        )
      )
      FocusGuardStore.incrementUrgentPassesUsedToday(this, nowMs)
      FocusGuardStore.appendBypassLog(
        this,
        packageName = blockedPackage,
        appLabel = blockedAppLabel,
        action = "urgent_pass",
        reason = selectedUrgentReason,
        taskTitle = lockingTasks.firstOrNull()?.title,
        durationMinutes = grantedPassMinutes,
        timestampMs = nowMs
      )
    }

    stage = Stage.PASS_GRANTED
    render()
  }

  private fun refreshOrUnlock() {
    loadCurrentLockState()
    if (lockingTasks.isEmpty()) {
      launchBlockedAppAndFinish()
    } else {
      applyToAllTasks = false
      stage = Stage.LOCKED
      render()
    }
  }

  private fun openNorthstarBoard() {
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    if (launch != null) {
      launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      try {
        startActivity(launch)
      } catch (_: Throwable) {
      }
    }
    finish()
  }

  private fun launchBlockedAppAndFinish() {
    if (blockedPackage.isNotEmpty()) {
      val launch = packageManager.getLaunchIntentForPackage(blockedPackage)
      if (launch != null) {
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
        try {
          startActivity(launch)
        } catch (_: Throwable) {
        }
      }
    }
    finish()
  }

  private fun generateConfirmationPhrase(): String {
    val chars = PHRASE_ALPHABET
    val sb = StringBuilder(6)
    for (i in 0 until 6) {
      sb.append(chars[rng.nextInt(chars.length)])
    }
    return sb.toString()
  }

  // --- UI Helpers ---

  private fun buildPill(label: String, textColor: Int, bgColor: Int): TextView {
    return TextView(this).apply {
      text = label
      setTextColor(textColor)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f)
      typeface = Typeface.DEFAULT_BOLD
      letterSpacing = 0.08f
      setPadding(dp(14), dp(6), dp(14), dp(6))
      background = OctagonBadgeDrawable(bgColor, textColor, dp(1).toFloat(), dp(8).toFloat())
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
    }
  }

  private fun buildHeading(label: String): TextView {
    return TextView(this).apply {
      text = label
      setTextColor(COLOR_TEXT)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 23f)
      typeface = Typeface.DEFAULT_BOLD
    }
  }

  private fun buildBody(label: String): TextView {
    return TextView(this).apply {
      text = label
      setTextColor(COLOR_MUTED)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      setLineSpacing(dp(2).toFloat(), 1f)
    }
  }

  private fun buildCard(borderColor: Int = COLOR_BORDER): LinearLayout {
    return LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(16), dp(16), dp(16), dp(16))
      background = roundedRect(COLOR_SURFACE, dp(14).toFloat(), borderColor, dp(1))
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
    }
  }

  private fun buildCardTitle(label: String): TextView {
    return TextView(this).apply {
      text = label
      setTextColor(COLOR_TEXT)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
      typeface = Typeface.DEFAULT_BOLD
    }
  }

  private fun buildCardSubtitle(label: String): TextView {
    return TextView(this).apply {
      text = label
      setTextColor(COLOR_MUTED)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      setPadding(0, dp(3), 0, 0)
    }
  }

  private fun buildPrimaryButton(
    label: String,
    bgColor: Int = COLOR_CYAN,
    textColor: Int = Color.parseColor("#082f49"),
    onClick: () -> Unit
  ): Button {
    return Button(this).apply {
      text = label
      isAllCaps = false
      setTextColor(textColor)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
      typeface = Typeface.DEFAULT_BOLD
      setPadding(dp(16), dp(14), dp(16), dp(14))
      background = roundedRect(bgColor, dp(12).toFloat(), bgColor, 0)
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
      setOnClickListener { onClick() }
    }
  }

  private fun buildSecondaryButton(
    label: String,
    strokeColor: Int = COLOR_BORDER,
    textColor: Int = COLOR_TEXT,
    onClick: () -> Unit
  ): Button {
    return Button(this).apply {
      text = label
      isAllCaps = false
      setTextColor(textColor)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      typeface = Typeface.DEFAULT_BOLD
      setPadding(dp(14), dp(12), dp(14), dp(12))
      background = roundedRect(COLOR_SURFACE, dp(12).toFloat(), strokeColor, dp(1))
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
      setOnClickListener { onClick() }
    }
  }

  private fun buildCompactButton(label: String, accentColor: Int, onClick: () -> Unit): Button {
    return Button(this).apply {
      text = label
      isAllCaps = false
      setTextColor(accentColor)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      typeface = Typeface.DEFAULT_BOLD
      setPadding(dp(8), dp(10), dp(8), dp(10))
      background = roundedRect(COLOR_BG, dp(10).toFloat(), accentColor, dp(1))
      setOnClickListener { onClick() }
    }
  }

  private fun buildChoiceChip(label: String, selected: Boolean, onClick: () -> Unit): TextView {
    return TextView(this).apply {
      text = if (selected) "✓  $label" else label
      setTextColor(if (selected) COLOR_CYAN else COLOR_TEXT)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
      typeface = if (selected) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
      setPadding(dp(12), dp(10), dp(12), dp(10))
      background = roundedRect(
        if (selected) Color.parseColor("#083344") else COLOR_BG,
        dp(10).toFloat(),
        if (selected) COLOR_CYAN else COLOR_BORDER,
        dp(1)
      )
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
      setOnClickListener { onClick() }
    }
  }

  private fun buildTextLink(label: String, onClick: () -> Unit): TextView {
    return TextView(this).apply {
      text = label
      setTextColor(COLOR_MUTED)
      setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
      gravity = Gravity.CENTER
      setPadding(dp(8), dp(10), dp(8), dp(10))
      layoutParams = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
      )
      setOnClickListener { onClick() }
    }
  }

  private fun buildDivider(): View {
    return View(this).apply {
      setBackgroundColor(COLOR_BORDER)
      layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1))
    }
  }

  private fun addSpacer(parent: LinearLayout, heightDp: Int) {
    parent.addView(
      View(this).apply {
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(heightDp))
      }
    )
  }

  private fun roundedRect(fillColor: Int, radiusPx: Float, strokeColor: Int, strokeWidthPx: Int): GradientDrawable {
    return GradientDrawable().apply {
      shape = GradientDrawable.RECTANGLE
      cornerRadius = radiusPx
      setColor(fillColor)
      if (strokeWidthPx > 0) {
        setStroke(strokeWidthPx, strokeColor)
      }
    }
  }

  private class OctagonBadgeDrawable(
    fillColor: Int,
    strokeColor: Int,
    strokeWidthPx: Float,
    private val cornerCutPx: Float
  ) : Drawable() {
    private val path = Path()
    private val fillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.FILL
      color = fillColor
    }
    private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = strokeWidthPx
      color = strokeColor
      strokeJoin = Paint.Join.MITER
    }

    override fun draw(canvas: Canvas) {
      val half = strokePaint.strokeWidth / 2f
      val left = bounds.left + half
      val top = bounds.top + half
      val right = bounds.right - half
      val bottom = bounds.bottom - half
      val w = (right - left).coerceAtLeast(0f)
      val h = (bottom - top).coerceAtLeast(0f)
      val cut = cornerCutPx.coerceAtMost(minOf(w, h) / 2.6f)

      path.reset()
      path.moveTo(left + cut, top)
      path.lineTo(right - cut, top)
      path.lineTo(right, top + cut)
      path.lineTo(right, bottom - cut)
      path.lineTo(right - cut, bottom)
      path.lineTo(left + cut, bottom)
      path.lineTo(left, bottom - cut)
      path.lineTo(left, top + cut)
      path.close()

      canvas.drawPath(path, fillPaint)
      canvas.drawPath(path, strokePaint)
    }

    override fun setAlpha(alpha: Int) {
      fillPaint.alpha = alpha
      strokePaint.alpha = alpha
      invalidateSelf()
    }

    override fun setColorFilter(colorFilter: ColorFilter?) {
      fillPaint.colorFilter = colorFilter
      strokePaint.colorFilter = colorFilter
      invalidateSelf()
    }

    @Deprecated("Deprecated in Drawable")
    override fun getOpacity(): Int = PixelFormat.TRANSLUCENT
  }

  private fun dp(value: Int): Int {
    return TypedValue.applyDimension(
      TypedValue.COMPLEX_UNIT_DIP,
      value.toFloat(),
      resources.displayMetrics
    ).toInt()
  }

  private class CountdownRingView(context: Context, private val accentColor: Int) : View(context) {
    private var progress: Float = 1f
    private val rect = RectF()
    private val trackPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = dpLocal(10)
      color = COLOR_BORDER
    }
    private val arcPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.STROKE
      strokeWidth = dpLocal(10)
      strokeCap = Paint.Cap.ROUND
      color = accentColor
    }
    private val iconPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      style = Paint.Style.FILL
      color = accentColor
    }
    private val dangerPath: Path? = try {
      PathParser.createPathFromPathData(DANGER_ICON_PATH_DATA)?.apply {
        fillType = Path.FillType.EVEN_ODD
      }
    } catch (_: Throwable) {
      null
    }

    fun setProgress(value: Float) {
      progress = value.coerceIn(0f, 1f)
      invalidate()
    }

    override fun onDraw(canvas: Canvas) {
      super.onDraw(canvas)
      val pad = dpLocal(12)
      rect.set(pad, pad, width.toFloat() - pad, height.toFloat() - pad)
      canvas.drawArc(rect, 0f, 360f, false, trackPaint)
      canvas.drawArc(rect, -90f, 360f * progress, false, arcPaint)

      val path = dangerPath ?: return
      val iconSize = minOf(width, height) * 0.42f
      val scale = iconSize / 24f
      if (scale > 0f) {
        canvas.save()
        canvas.translate((width - iconSize) / 2f, (height - iconSize) / 2f)
        canvas.scale(scale, scale)
        canvas.drawPath(path, iconPaint)
        canvas.restore()
      }
    }

    private fun dpLocal(value: Int): Float {
      return TypedValue.applyDimension(
        TypedValue.COMPLEX_UNIT_DIP,
        value.toFloat(),
        resources.displayMetrics
      )
    }
  }

  companion object {
    const val EXTRA_BLOCKED_PACKAGE = "extra_blocked_package"
    const val EXTRA_TEST_MODE = "extra_test_mode"

    private const val TICK_INTERVAL_MS = 200L
    private const val EXTRA_WAIT_SECONDS = 60
    private const val PHRASE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
    private const val DANGER_ICON_PATH_DATA =
      "M7.84308 3.80211C9.8718 2.6007 10.8862 2 12 2C13.1138 2 14.1282 2.6007 16.1569 3.80211L16.8431 4.20846C18.8718 5.40987 19.8862 6.01057 20.4431 7C21 7.98943 21 9.19084 21 11.5937V12.4063C21 14.8092 21 16.0106 20.4431 17C19.8862 17.9894 18.8718 18.5901 16.8431 19.7915L16.1569 20.1979C14.1282 21.3993 13.1138 22 12 22C10.8862 22 9.8718 21.3993 7.84308 20.1979L7.15692 19.7915C5.1282 18.5901 4.11384 17.9894 3.55692 17C3 16.0106 3 14.8092 3 12.4063V11.5937C3 9.19084 3 7.98943 3.55692 7C4.11384 6.01057 5.1282 5.40987 7.15692 4.20846L7.84308 3.80211ZM13 16C13 16.5523 12.5523 17 12 17C11.4477 17 11 16.5523 11 16C11 15.4477 11.4477 15 12 15C12.5523 15 13 15.4477 13 16ZM12 6.25C12.4142 6.25 12.75 6.58579 12.75 7V13C12.75 13.4142 12.4142 13.75 12 13.75C11.5858 13.75 11.25 13.4142 11.25 13V7C11.25 6.58579 11.5858 6.25 12 6.25Z"

    private val URGENT_REASONS = listOf(
      "OTP / Verification",
      "Family / Call",
      "Work / Study",
      "Other"
    )

    private val COLOR_BG = Color.parseColor("#0f172a")
    private val COLOR_SURFACE = Color.parseColor("#1e293b")
    private val COLOR_BORDER = Color.parseColor("#334155")
    private val COLOR_TEXT = Color.parseColor("#f8fafc")
    private val COLOR_MUTED = Color.parseColor("#94a3b8")
    private val COLOR_CYAN = Color.parseColor("#22d3ee")
    private val COLOR_ROSE = Color.parseColor("#fb7185")
    private val COLOR_AMBER = Color.parseColor("#fbbf24")
    private val COLOR_EMERALD = Color.parseColor("#10b981")
  }
}
