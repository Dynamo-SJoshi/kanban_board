package expo.modules.focusguard

import android.content.Context
import android.content.Intent
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class FocusGuardModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("FocusGuard")

    Function("isAvailable") {
      true
    }

    AsyncFunction("getPermissionStatus") {
      PermissionHelper.getPermissionStatus(context)
    }

    AsyncFunction("openPermissionSettings") { target: String ->
      PermissionHelper.openPermissionSettings(context, target)
    }

    AsyncFunction("listInstalledApps") {
      AppCatalog.listInstalledApps(context)
    }

    AsyncFunction("getAppIcon") { packageName: String ->
      AppCatalog.getAppIcon(context, packageName)
    }

    AsyncFunction("syncStateSnapshot") { snapshotJson: String ->
      val saved = FocusGuardStore.saveSnapshotJson(context, snapshotJson)
      if (saved) {
        TaskAlarmScheduler.rescheduleAll(context)
      }
      saved
    }

    AsyncFunction("getPendingNotificationActions") {
      FocusGuardStore.getPendingActionsJson(context)
    }

    AsyncFunction("clearPendingNotificationActions") { actionIds: List<String> ->
      FocusGuardStore.clearPendingActionsByIds(context, actionIds)
    }

    AsyncFunction("getLocalBypassLog") {
      FocusGuardStore.getBypassLogJson(context)
    }

    AsyncFunction("clearLocalBypassLog") {
      FocusGuardStore.clearBypassLog(context)
    }

    AsyncFunction("getActivePass") {
      FocusGuardStore.getActivePassJson(context)
    }

    AsyncFunction("openTestBlocker") {
      try {
        val intent = Intent(context, FocusGuardBlockerActivity::class.java).apply {
          putExtra(FocusGuardBlockerActivity.EXTRA_BLOCKED_PACKAGE, "")
          putExtra(FocusGuardBlockerActivity.EXTRA_TEST_MODE, true)
          addFlags(
            Intent.FLAG_ACTIVITY_NEW_TASK or
              Intent.FLAG_ACTIVITY_CLEAR_TOP or
              Intent.FLAG_ACTIVITY_SINGLE_TOP or
              Intent.FLAG_ACTIVITY_EXCLUDE_FROM_RECENTS
          )
        }
        context.startActivity(intent)
        true
      } catch (_: Throwable) {
        false
      }
    }
  }
}
