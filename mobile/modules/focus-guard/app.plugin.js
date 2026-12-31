const {
  withAndroidManifest,
  withAppBuildGradle,
  withGradleProperties,
  createRunOncePlugin,
} = require('expo/config-plugins');

const REQUIRED_PERMISSIONS = [
  'android.permission.SCHEDULE_EXACT_ALARM',
  'android.permission.POST_NOTIFICATIONS',
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
];

const REMOVED_PERMISSIONS = new Set([
  'android.permission.QUERY_ALL_PACKAGES',
  'android.permission.PACKAGE_USAGE_STATS',
  'android.permission.SYSTEM_ALERT_WINDOW',
]);

const LEGACY_GRADLE_KEYS = new Set([
  'enableProguardInReleaseBuilds',
  'enableShrinkResourcesInReleaseBuilds',
]);

const GRADLE_FLAGS = [
  { key: 'android.enableMinifyInReleaseBuilds', value: 'true' },
  { key: 'android.enableShrinkResourcesInReleaseBuilds', value: 'true' },
  { key: 'android.enablePngCrunchInReleaseBuilds', value: 'false' },
  { key: 'android.enableBundleCompression', value: 'true' },
  { key: 'expo.useLegacyPackaging', value: 'true' },
  { key: 'expo.gif.enabled', value: 'false' },
  { key: 'expo.webp.enabled', value: 'true' },
  { key: 'expo.webp.animated', value: 'false' },
  { key: 'reactNativeArchitectures', value: 'arm64-v8a' },
];

const REQUIRED_QUERY_INTENTS = [
  {
    action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
    category: [{ $: { 'android:name': 'android.intent.category.LAUNCHER' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.intent.action.DIAL' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.intent.action.SENDTO' } }],
    data: [{ $: { 'android:scheme': 'smsto' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.intent.action.MAIN' } }],
    category: [{ $: { 'android:name': 'android.intent.category.HOME' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.settings.SETTINGS' } }],
  },
  {
    action: [{ $: { 'android:name': 'android.intent.action.SHOW_ALARMS' } }],
  },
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

function intentSignature(intentObj) {
  const action = intentObj.action?.[0]?.$?.['android:name'] || '';
  const category = intentObj.category?.[0]?.$?.['android:name'] || '';
  const scheme = intentObj.data?.[0]?.$?.['android:scheme'] || '';
  return `${action}|${category}|${scheme}`;
}

function ensureTargetedQueries(manifest) {
  if (!manifest.queries) {
    manifest.queries = [{ intent: [] }];
  }
  const queriesNode = manifest.queries[0];
  if (!queriesNode.intent) {
    queriesNode.intent = [];
  }
  const existing = new Set(queriesNode.intent.map(intentSignature));
  for (const required of REQUIRED_QUERY_INTENTS) {
    const sig = intentSignature(required);
    if (!existing.has(sig)) {
      queriesNode.intent.push(required);
      existing.add(sig);
    }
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
    modConfig.modResults = modConfig.modResults.filter(
      (item) => !(item.type === 'property' && LEGACY_GRADLE_KEYS.has(item.key))
    );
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

function withEnglishLocaleOnly(config) {
  return withAppBuildGradle(config, (modConfig) => {
    let contents = modConfig.modResults.contents;
    if (/localeFilters\s*(\+=|=)/.test(contents)) {
      return modConfig;
    }

    const isKotlinDsl = modConfig.modResults.language === 'kt';
    const filterLine = isKotlinDsl
      ? 'localeFilters += listOf("en")'
      : 'localeFilters += ["en"]';

    if (/androidResources\s*\{/.test(contents)) {
      contents = contents.replace(
        /androidResources\s*\{/,
        `androidResources {\n        ${filterLine}`
      );
    } else if (/^android\s*\{/m.test(contents)) {
      contents = contents.replace(
        /^android\s*\{/m,
        `android {\n    androidResources {\n        ${filterLine}\n    }`
      );
    }

    modConfig.modResults.contents = contents;
    return modConfig;
  });
}

function withFocusGuardManifest(config) {
  return withAndroidManifest(config, (modConfig) => {
    const manifest = modConfig.modResults.manifest;

    if (manifest['uses-permission']) {
      manifest['uses-permission'] = manifest['uses-permission'].filter(
        (entry) => !(entry.$ && REMOVED_PERMISSIONS.has(entry.$['android:name']))
      );
    }

    for (const perm of REQUIRED_PERMISSIONS) {
      ensureUsesPermission(manifest, perm);
    }

    ensureTargetedQueries(manifest);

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
            {
              $: {
                'android:name':
                  'android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED',
              },
            },
          ],
        },
      ],
    });

    return modConfig;
  });
}

function withFocusGuard(config) {
  let next = withFocusGuardGradleProperties(config);
  next = withEnglishLocaleOnly(next);
  next = withFocusGuardManifest(next);
  return next;
}

module.exports = createRunOncePlugin(withFocusGuard, 'focus-guard', '1.0.0');
