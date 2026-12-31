package expo.modules.focusguard

import android.accessibilityservice.AccessibilityService
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.os.PowerManager
import android.os.SystemClock
import android.telecom.TelecomManager
import android.view.accessibility.AccessibilityEvent

class FocusGuardAccessibilityService : AccessibilityService() {
  @Volatile
  private var lastCheckedPackage: String? = null

  @Volatile
  private var lastLaunchElapsedMs: Long = 0L

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    if (event == null) return
    if (event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return

    val rawPackage = event.packageName ?: return
    val packageName = rawPackage.toString()
    if (packageName.isEmpty()) return

    val className = event.className?.toString()
    if (className == FocusGuardBlockerActivity::class.java.name) return

    // Do not trigger while screen is off, lock screen is showing, or user is in a phone/VoIP call.
    if (!isScreenInteractiveAndUnlocked()) return
    if (isDeviceInCall()) return

    // Never block Northstar itself, system essentials, launchers, dialers, or any enabled IME.
    if (FocusGuardStore.isPackageHardExempt(this, packageName)) return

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

  private fun isScreenInteractiveAndUnlocked(): Boolean {
    val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
    if (pm != null && !pm.isInteractive) return false
    val km = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
    if (km != null && km.isKeyguardLocked) return false
    return true
  }

  private fun isDeviceInCall(): Boolean {
    try {
      val telecom = getSystemService(Context.TELECOM_SERVICE) as? TelecomManager
      if (telecom != null && telecom.isInCall) return true
    } catch (_: SecurityException) {
      // READ_PHONE_STATE is not requested; fall through to AudioManager mode check.
    } catch (_: Throwable) {
    }
    return try {
      val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
      am.mode == AudioManager.MODE_IN_CALL ||
        am.mode == AudioManager.MODE_IN_COMMUNICATION ||
        am.mode == AudioManager.MODE_RINGTONE
    } catch (_: Throwable) {
      false
    }
  }

  companion object {
    private const val DEBOUNCE_MS = 450L
  }
}
