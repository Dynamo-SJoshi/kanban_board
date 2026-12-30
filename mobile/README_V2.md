# Northstar Board v2 (Android / Expo)

Isolated mobile workspace on branch `v2-mobile` (`c:\Users\DELL\Downloads\northstar_board\kanban_board_v2`).

- **Live v1 web app (`main`)** stays untouched at `c:\Users\DELL\Downloads\northstar_board\kanban_board` (Netlify continues deploying `main`).
- **v2 native Android app** lives inside `mobile/` as an Expo (React Native + TypeScript) project.
- **v1 web source** stays right next to it in `../src/` as read-only reference during migration.

## Shared Supabase Backend

Uses the same Supabase project (configured in `mobile/.env.local`, gitignored):
- `boards` (`id`, `owner_id`, `title`, `created_at`)
- `columns` (`id`, `board_id`, `owner_id`, `title`, `accent`, `position`, `wip_limit`)
- `cards` (`id`, `column_id`, `owner_id`, `title`, `description` [JSON metadata], `due`, `classification`, `position`)
- `activity_logs` (`id`, `board_id`, `user_id`, `card_title`, `action`, `details`, `created_at`)
- `user_stats` (`user_id`, `early_completions_count`) + `early_completion_events` (`user_id`, `card_id`) + RPC `record_early_completion(p_card_id uuid)`
- Migration file: `../supabase/migrations/20261227_early_completion_idempotency.sql`

Card `description` stores JSON `{ description, due, progress }` — handled by `parseCardMetadata` and `serializeCardMetadata` in `src/types/kanban.ts`.

## Offline-First & Closed-App Background Sync

- Local board cache & durable per-user outbox live in `src/lib/offlineStore.ts` (`AsyncStorage`).
- Mutex-safe sync engine with temp-ID rewriting & server-row merge lives in `src/lib/syncEngine.ts`.
- Android `WorkManager` closed-app sync task (`NORTHSTAR_OFFLINE_SYNC`, min interval 15 min) lives in `src/lib/backgroundSync.ts` and is registered at top level in `index.ts`.
- Install the 3 required native packages before running `tsc` or building:
  ```cmd
  npx.cmd expo install expo-background-task expo-task-manager @react-native-community/netinfo
  ```
- **Note:** Foreground offline saving & auto-sync on reconnect work in Expo Go too, while true **closed-app Android background sync** requires a dev build or `.apk` (and Android may delay periodic `WorkManager` runs under Doze/battery optimization).

## Useful Commands (run inside `mobile/`)

```powershell
# Start Metro dev server
npx.cmd expo start

# Generate native android/ folder when ready to build APK locally
npx.cmd expo prebuild --platform android

# Build debug APK locally (requires JDK 17/21 + Android SDK)
cd android
.\gradlew.bat assembleDebug
```

> Note: PowerShell blocks `.ps1` scripts on this machine, so use `npm.cmd`, `npx.cmd`, or `pnpm.cmd`.
> This PC currently has JDK 26 installed; React Native 0.88.2 requires **JDK 17 or 21**, **Android SDK 37** (`compileSdk 37` / `build-tools 37.0.0`), and **NDK 27.1.12297006**, with `JAVA_HOME` and `ANDROID_HOME` set. Alternatively, use EAS Build (`npx.cmd eas-cli build -p android --profile preview`) for cloud APK builds.
