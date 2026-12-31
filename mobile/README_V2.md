# Northstar Board v2 (Android / Expo)

Isolated mobile workspace on branch `v2-mobile` (`c:\Users\DELL\Downloads\northstar_board\kanban_board_v2`).

- **Live v1 web app (`main`)** stays untouched at `c:\Users\DELL\Downloads\northstar_board\kanban_board` (Netlify continues deploying `main`).
- **v2 native Android app** lives inside `mobile/` as an Expo (React Native + TypeScript) project.
- **v1 web source** stays right next to it in `../src/` as read-only reference during migration.

## Shared Supabase Backend

Uses the same Supabase project (configured locally in `mobile/.env.local`, gitignored):
- `boards` (`id`, `owner_id`, `title`, `created_at`)
- `columns` (`id`, `board_id`, `owner_id`, `title`, `accent`, `position`, `wip_limit`)
- `cards` (`id`, `column_id`, `owner_id`, `title`, `description` [JSON metadata], `due`, `classification`, `position`)
- `activity_logs` (`id`, `board_id`, `user_id`, `card_title`, `action`, `details`, `created_at`)
- `user_stats` (`user_id`, `early_completions_count`) + `early_completion_events` (`user_id`, `card_id`) + RPC `record_early_completion(p_card_id uuid)`
- Migration files: `../supabase/migrations/`

Card `description` stores JSON `{ description, due, progress }` — handled by `parseCardMetadata` and `serializeCardMetadata` in `src/types/kanban.ts`.

## Offline-First & Closed-App Background Sync

- Local board cache & durable per-user outbox live in `src/lib/offlineStore.ts` (`AsyncStorage`).
- Mutex-safe sync engine with client-generated UUID idempotency, exact `op.id` removal, temp-ID rewriting, and server-row merge lives in `src/lib/syncEngine.ts`.
- Android `WorkManager` closed-app sync task (`NORTHSTAR_OFFLINE_SYNC`, min interval 15 min) lives in `src/lib/backgroundSync.ts` and is registered at top level in `index.ts`.
- **Note:** Foreground offline saving & auto-sync on reconnect work in Expo Go too, while true **closed-app Android background sync** and **Focus Guard app blocking** require a dev build or `.apk`.

## Environment Variables (EAS Build)

Configure these EAS secrets/environment variables before running cloud builds (never commit `.env` files):

```cmd
npx.cmd eas-cli env:create --name EXPO_PUBLIC_SUPABASE_URL --value <your-supabase-url> --environment preview --environment production --visibility plaintext
npx.cmd eas-cli env:create --name EXPO_PUBLIC_SUPABASE_ANON_KEY --value <your-supabase-anon-key> --environment preview --environment production --visibility sensitive
```

## APK Profiles: BlueStacks vs Phone

- **`preview` (`arm64-v8a,x86_64`)**: Larger internal APK that runs cleanly on both physical phones and x86_64 emulators like **BlueStacks**.
  ```cmd
  npx.cmd eas-cli build -p android --profile preview
  ```
- **`production` (`arm64-v8a`)**: Slimmer APK optimized for modern physical Android phones (inherits `reactNativeArchitectures=arm64-v8a`, R8 minify, resource shrinking, English locale filter, and disabled GIF/animated-WebP codecs from `modules/focus-guard/app.plugin.js`).
  ```cmd
  npx.cmd eas-cli build -p android --profile production
  ```

## Maintenance & Local Commands (run inside `mobile/`)

```powershell
# Sync package-lock.json after removing the unused expo-device dependency
npm.cmd uninstall expo-device

# Start Metro dev server
npx.cmd expo start

# Generate native android/ folder when ready to build APK locally
npx.cmd expo prebuild --platform android

# Build debug APK locally (requires JDK 17/21 + Android SDK)
cd android
.\gradlew.bat assembleDebug
```

> Note: PowerShell blocks `.ps1` scripts on this machine, so use `npm.cmd`, `npx.cmd`, or `pnpm.cmd`.
> React Native 0.88.2 requires **JDK 17 or 21**, **Android SDK 37** (`compileSdk 37` / `build-tools 37.0.0`), and **NDK 27.1.12297006**, with `JAVA_HOME` and `ANDROID_HOME` set.
