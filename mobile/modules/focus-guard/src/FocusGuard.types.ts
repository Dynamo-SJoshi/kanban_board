export type PermissionTarget =
  | 'accessibility'
  | 'usage_stats'
  | 'overlay'
  | 'notifications'
  | 'exact_alarm'
  | 'battery'
  | 'app_details';

export interface PermissionStatus {
  accessibilityEnabled: boolean;
  usageStatsEnabled: boolean;
  overlayEnabled: boolean;
  notificationsEnabled: boolean;
  exactAlarmEnabled: boolean;
  ignoringBatteryOptimizations: boolean;
}

export interface InstalledAppInfo {
  packageName: string;
  label: string;
  isSystemRecommendedAllowed: boolean;
  category: 'essential' | 'app';
}

export interface ActivePassInfo {
  packageName: string;
  appLabel: string;
  reason: string;
  startedAtMs: number;
  expiresAtMs: number;
  durationMinutes: number;
}

export interface FocusTimersNative {
  lockOffsetMinutes: number;
  earlyCheckInMinutes: number;
  midCheckInMinutes: number;
  warningCount: number;
  warningIntervalMinutes: number;
  snoozeMinutes: number;
  breakGlassCooldownSeconds: number;
  urgentPassMinutes: number;
  maxUrgentPassesPerDay: number;
}

export interface NativeFocusTask {
  id: string;
  title: string;
  columnTitle: string;
  dueDate: string;
  dueTime: string;
  progress: string;
  description?: string;
  classification: string;
  snoozedUntilMs?: number;
  cancelledLocally?: boolean;
}

export interface NativeFocusSnapshot {
  version: 1;
  userId: string;
  enabled: boolean;
  blockedPackages: string[];
  allowedPackages: string[];
  timers: FocusTimersNative;
  tasks: NativeFocusTask[];
  updatedAtMs: number;
}

export interface PendingNativeAction {
  id: string;
  userId: string;
  cardId: string;
  type: 'progress' | 'done' | 'snooze' | 'postpone' | 'cancel';
  newProgress?: string;
  snoozeUntilMs?: number;
  newDueDate?: string;
  newDueTime?: string;
  wasBeforeTarget?: boolean;
  reason?: string;
  createdAtMs: number;
}

export interface BypassLogEntry {
  id: string;
  timestampMs: number;
  packageName: string;
  appLabel: string;
  action: 'postpone' | 'cancel' | 'urgent_pass';
  reason: string;
  taskTitle?: string;
  durationMinutes?: number;
}

export interface FocusGuardNativeModule {
  isAvailable(): boolean;
  getPermissionStatus(): Promise<PermissionStatus>;
  openPermissionSettings(target: PermissionTarget): Promise<boolean>;
  listInstalledApps(): Promise<InstalledAppInfo[]>;
  getAppIcon(packageName: string): Promise<string | null>;
  syncStateSnapshot(snapshotJson: string): Promise<boolean>;
  getPendingNotificationActions(): Promise<string>;
  clearPendingNotificationActions(actionIds: string[]): Promise<boolean>;
  getLocalBypassLog(): Promise<string>;
  clearLocalBypassLog(): Promise<boolean>;
  getActivePass(): Promise<string | null>;
  openTestBlocker(): Promise<boolean>;
}
