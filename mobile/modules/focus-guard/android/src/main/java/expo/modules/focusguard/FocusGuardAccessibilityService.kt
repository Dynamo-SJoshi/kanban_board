package expo.modules.focusguard

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.os.SystemClock
import android.provider.Settings
import android.view.accessibility.AccessibilityEvent

class FocusGuardAccessibilityService : AccessibilityService() {
  @Volatile
  private var lastCheckedPackage: String? = null

  @Volatile
  private var lastLaunchElapsedMs: Long = 0L

  @Volatile
  private var cachedImePackage: String? = null

  @Volatile
  private var cachedImeCheckedAtMs: Long = 0L

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (event == null) return
    if (event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return

    val rawPackage = event.packageName ?: return
    val packageName = rawPackage.toString()
    if (packageName.isEmpty()) return

    // Never block Northstar itself, Android system UI, or the blocker activity.
    if (FocusGuardStore.isPackageHardExempt(this, packageName)) return

    val className = event.className?.toString()
    if (className == FocusGuardBlockerActivity::class.java.name) return

    // Never block the active keyboard/IME so users can always type Break Glass confirmation.
    if (isActiveInputMethod(packageName)) return

    val nowMs = System.currentTimeMillis()
    if (!FocusGuardStore.shouldBlockPackage(this, packageName, nowMs)) return

    // Lightweight debounce to avoid double-launching on rapid window transitions.
    val elapsed = SystemClock.elapsedRealtime()
    if (packageName == lastCheckedPackage && (elapsed - lastLaunchElapsedMs) < DEBOUNCE_MS) {
      return
    }
    lastCheckedPackage = packageName
    lastLaunchElapsedMs = elapsed

    val blockerIntent = Intent(this, FocusGuardBlockerActivity::class.java).apply {
      putExtra(FocusGuardBlockerActivity.EXTRA_BLOCKED_PACKAGE, packageName)
      putExtra(FocusGuardBlockerActivity.EXTRA_TEST_MODE, false)
      addFlags(
        Intent.FLAG_ACTIVITY_NEW_TASK or
          Intent.FLAG_ACTIVITY_CLEAR_TOP or
          Intent.FLAG_ACTIVITY_SINGLE_TOP or
          Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
      )
    }

    try {
      startActivity(blockerIntent)
    } catch (_: Throwable) {
      // Fail safe; never crash the AccessibilityService.
    }
  }

  override fun onInterrupt() {
    // Event-driven only; no background threads or polling to stop.
  }

  override fun onDestroy() {
    lastCheckedPackage = null
    lastLaunchElapsedMs = 0L
    super.onDestroy()
  }

  private fun isActiveInputMethod(packageName: String): Boolean {
    val nowElapsed = SystemClock.elapsedRealtime()
    if (cachedImePackage == null || (nowElapsed - cachedImeCheckedAtMs) > IME_CACHE_MS) {
      cachedImeCheckedAtMs = nowElapsed
      cachedImePackage = try {
        val defaultIme = Settings.Secure.getString(
          contentResolver,
          Settings.Secure.DEFAULT_INPUT_METHOD
        )
        defaultIme?.substringBefore('/')
      } catch (_: Throwable) {
        null
      }
    }
    return cachedImePackage != null && packageName == cachedImePackage
  }

  companion object {
    private const val DEBOUNCE_MS = 450L
    private const val IME_CACHE_MS = 30_000L
  }
}
