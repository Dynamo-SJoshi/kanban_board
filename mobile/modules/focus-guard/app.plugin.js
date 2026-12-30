const {
  withAndroidManifest,
  withGradleProperties,
  createRunOncePlugin,
} = require('expo/config-plugins');

const REQUIRED_PERMISSIONS = [
  'android.permission.QUERY_ALL_PACKAGES',
  'android.permission.PACKAGE_USAGE_STATS',
  'android.permission.SYSTEM_ALERT_WINDOW',
  'android.permission.SCHEDULE_EXACT_ALARM',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
];

const GRADLE_FLAGS = [
  { key: 'enableProguardInReleaseBuilds', value: 'true' },
  { key: 'enableShrinkResourcesInReleaseBuilds', value: 'true' },
];

const SERVICE_NAME = 'expo.modules.focusguard.FocusGuardAccessibilityService';
const ACTIVITY_NAME = 'expo.modules.focusguard.FocusGuardBlockerActivity';
const REMINDER_RECEIVER_NAME = 'expo.modules.focusguard.TaskReminderReceiver';
const BOOT_RECEIVER_NAME = 'expo.modules.focusguard.FocusGuardBootReceiver';

function ensureUsesPermission(manifest, permissionName) {
  if (!manifest['uses-permission']) {
    manifest['uses-permission'] = [];
  }
  const exists = manifest['uses-permission'].some(
    (entry) => entry.$ && entry.$['android:name'] === permissionName
  );
  if (!exists) {
    manifest['uses-permission'].push({
      $: { 'android:name': permissionName },
    });
  }
}

function upsertByName(list, componentName, entry) {
  const index = list.findIndex(
    (item) => item.$ && item.$['android:name'] === componentName
  );
  if (index >= 0) {
    list[index] = entry;
  } else {
    list.push(entry);
  }
}

function withFocusGuardGradleProperties(config) {
  return withGradleProperties(config, (modConfig) => {
    const props = modConfig.modResults;
    for (const { key, value } of GRADLE_FLAGS) {
      const existing = props.find(
        (item) => item.type === 'property' && item.key === key
      );
      if (existing) {
        existing.value = value;
      } else {
        props.push({ type: 'property', key, value });
      }
    }
    return modConfig;
  });
}

function withFocusGuardManifest(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;

    for (const perm of REQUIRED_PERMISSIONS) {
      ensureUsesPermission(manifest, perm);
    }

    if (!manifest.application || manifest.application.length === 0) {
      return modConfig;
    }
    const app = manifest.application[0];

    if (!app.service) app.service = [];
    upsertByName(app.service, SERVICE_NAME, {
      $: {
        'android:name': SERVICE_NAME,
        'android:exported': 'false',
        'android:label': '@string/focus_guard_accessibility_label',
        'android:permission': 'android.permission.BIND_ACCESSIBILITY_SERVICE',
      },
      'intent-filter': [
        {
          action: [
            {
              $: {
                'android:name':
                  'android.accessibilityservice.AccessibilityService',
              },
            },
          ],
        },
      ],
      'meta-data': [
        {
          $: {
            'android:name': 'android.accessibilityservice',
            'android:resource': '@xml/focus_guard_accessibility',
          },
        },
      ],
    });

    if (!app.activity) app.activity = [];
    upsertByName(app.activity, ACTIVITY_NAME, {
      $: {
        'android:name': ACTIVITY_NAME,
        'android:configChanges':
          'orientation|screenSize|keyboardHidden|smallestScreenSize|screenLayout',
        'android:excludeFromRecents': 'true',
        'android:exported': 'false',
        'android:launchMode': 'singleTask',
        'android:noHistory': 'false',
        'android:screenOrientation': 'portrait',
        'android:taskAffinity': '',
        'android:theme': '@style/Theme.FocusGuardBlocker',
        'android:windowSoftInputMode': 'adjustResize',
      },
    });

    if (!app.receiver) app.receiver = [];
    upsertByName(app.receiver, REMINDER_RECEIVER_NAME, {
      $: {
        'android:name': REMINDER_RECEIVER_NAME,
        'android:enabled': 'true',
        'android:exported': 'false',
      },
    });

    upsertByName(app.receiver, BOOT_RECEIVER_NAME, {
      $: {
        'android:name': BOOT_RECEIVER_NAME,
        'android:enabled': 'true',
        'android:exported': 'true',
      },
      'intent-filter': [
        {
          action: [
            { $: { 'android:name': 'android.intent.action.BOOT_COMPLETED' } },
            {
              $: { 'android:name': 'android.intent.action.MY_PACKAGE_REPLACED' },
            },
            { $: { 'android:name': 'android.intent.action.TIME_SET' } },
            { $: { 'android:name': 'android.intent.action.TIMEZONE_CHANGED' } },
          ],
        },
      ],
    });

    return modConfig;
  });
}

function withFocusGuard(config) {
  let next = withFocusGuardGradleProperties(config);
  next = withFocusGuardManifest(next);
  return next;
}

module.exports = createRunOncePlugin(withFocusGuard, 'focus-guard', '1.0.0');
