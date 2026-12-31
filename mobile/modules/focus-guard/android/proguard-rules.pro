# Keep Focus Guard native module and Android components intact under R8/ProGuard
-keep class expo.modules.focusguard.FocusGuardModule { *; }
-keep class expo.modules.focusguard.FocusGuardAccessibilityService { *; }
-keep class expo.modules.focusguard.FocusGuardBlockerActivity { *; }
-keep class expo.modules.focusguard.TaskReminderReceiver { *; }
-keep class expo.modules.focusguard.FocusGuardBootReceiver { *; }
