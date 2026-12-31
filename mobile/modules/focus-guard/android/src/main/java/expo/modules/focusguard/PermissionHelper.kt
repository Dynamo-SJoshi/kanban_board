package expo.modules.focusguard

import android.app.AlarmManager
import android.app.AppOpsManager
import android.app.NotificationManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.provider.Settings
import android.text.TextUtils
import androidx.core.app.NotificationManagerCompat

internal object PermissionHelper {
  fun getPermissionStatus(context: Context): Map<String, Boolean> {
    return mapOf(
      "accessibilityEnabled" to isAccessibilityEnabled(context),
      "usageStatsEnabled" to isUsageStatsEnabled(context),
      "overlayEnabled" to isOverlayEnabled(context),
      "notificationsEnabled" to isNotificationsEnabled(context),
      "exactAlarmEnabled" to isExactAlarmEnabled(context),
      "ignoringBatteryOptimizations" to isIgnoringBatteryOptimizations(context)
    )
  }

  fun isAccessibilityEnabled(context: Context): Boolean {
    val masterEnabled = try {
      Settings.Secure.getInt(
        context.contentResolver,
        Settings.Secure.ACCESSIBILITY_ENABLED,
        0
      ) == 1
    } catch (_: Throwable) {
      false
    }
    if (!masterEnabled) return false

    val expected = ComponentName(context, FocusGuardAccessibilityService::class.java)
    val enabledServices = try {
      Settings.Secure.getString(
        context.contentResolver,
        Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES
      )
    } catch (_: Throwable) {
      null
    } ?: return false

    val splitter = TextUtils.SimpleStringSplitter(':')
    splitter.setString(enabledServices)
    while (splitter.hasNext()) {
      val componentStr = splitter.next()
      val enabledComponent = ComponentName.unflattenFromString(componentStr)
      if (enabledComponent != null && enabledComponent == expected) {
        return true
      }
    }
    return false
  }

  fun isUsageStatsEnabled(context: Context): Boolean {
    return try {
      val appOps = context.getSystemService(Context.APP_OPS_SERVICE) as? AppOpsManager
        ?: return false
      val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
        appOps.unsafeCheckOpNoThrow(
          AppOpsManager.OPSTR_GET_USAGE_STATS,
          Process.myUid(),
          context.packageName
        )
      } else {
        @Suppress("DEPRECATION")
        appOps.checkOpNoThrow(
          AppOpsManager.OPSTR_GET_USAGE_STATS,
          Process.myUid(),
          context.packageName
        )
      }
      mode == AppOpsManager.MODE_ALLOWED
    } catch (_: Throwable) {
      false
    }
  }

  fun isOverlayEnabled(context: Context): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      try {
        Settings.canDrawOverlays(context)
      } catch (_: Throwable) {
        false
      }
    } else {
      true
    }
  }

  fun isNotificationsEnabled(context: Context): Boolean {
    return try {
      val enabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
      if (!enabled) return false
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        val channel = nm?.getNotificationChannel(TaskAlarmScheduler.CHANNEL_WARNINGS)
        if (channel != null && channel.importance == NotificationManager.IMPORTANCE_NONE) {
          return false
        }
      }
      true
    } catch (_: Throwable) {
      false
    }
  }

  fun isExactAlarmEnabled(context: Context): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      try {
        val am = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
        am?.canScheduleExactAlarms() ?: false
      } catch (_: Throwable) {
        false
      }
    } else {
      true
    }
  }

  fun isIgnoringBatteryOptimizations(context: Context): Boolean {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      try {
        val pm = context.getSystemService(Context.POWER_SERVICE) as? PowerManager
        pm?.isIgnoringBatteryOptimizations(context.packageName) ?: false
      } catch (_: Throwable) {
        false
      }
    } else {
      true
    }
  }

  fun openPermissionSettings(context: Context, target: String): Boolean {
    val pkgUri = Uri.parse("package:${context.packageName}")
    val intent: Intent = when (target) {
      "accessibility" -> Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)
      "usage_stats" -> Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)
      "overlay" -> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, pkgUri)
        } else {
          appDetailsIntent(pkgUri)
        }
      }
      "notifications" -> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
          Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
            putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
          }
        } else {
          appDetailsIntent(pkgUri)
        }
      }
      "exact_alarm" -> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
          Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, pkgUri)
        } else {
          appDetailsIntent(pkgUri)
        }
      }
      "battery" -> {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
          Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
        } else {
          appDetailsIntent(pkgUri)
        }
      }
      "app_details" -> appDetailsIntent(pkgUri)
      else -> appDetailsIntent(pkgUri)
    }

    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return try {
      context.startActivity(intent)
      true
    } catch (_: Throwable) {
      // OEM fallback to App Info screen
      try {
        val fallback = appDetailsIntent(pkgUri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        context.startActivity(fallback)
        true
      } catch (_: Throwable) {
        false
      }
    }
  }

  private fun appDetailsIntent(pkgUri: Uri): Intent {
    return Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, pkgUri)
  }
}
