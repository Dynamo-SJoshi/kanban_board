<div align="center">
  <img src="public/icon-512.webp" alt="Northstar Board logo" width="88" height="88" />
  <h1>Northstar Board</h1>
  <p>A Kanban board for the web (PWA) and Android (Expo), backed by one shared Supabase database. It syncs live across tabs and devices, works offline on Android, and can block apps you choose when a scheduled task runs late.</p>

  <p>
    <a href="https://northstarkanbanboard.netlify.app/"><img src="https://img.shields.io/badge/web_app-live-0ea5e9?style=flat-square" alt="Live Web App" /></a>
    <img src="https://img.shields.io/badge/release-v2.0.0-0f172a?style=flat-square" alt="Release v2.0.0" />
    <img src="https://img.shields.io/badge/React-19-20232A?style=flat-square&logo=react&logoColor=61DAFB" alt="React 19" />
    <img src="https://img.shields.io/badge/Expo_SDK-58-000020?style=flat-square&logo=expo&logoColor=white" alt="Expo SDK 58" />
    <img src="https://img.shields.io/badge/Supabase-Postgres_%2B_Realtime-3ECF8E?style=flat-square&logo=supabase&logoColor=white" alt="Supabase" />
    <img src="https://img.shields.io/badge/TypeScript-6-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  </p>

  <p>
    <a href="https://northstarkanbanboard.netlify.app/">Open web app</a> ·
    <a href="#android-app">Android app</a> ·
    <a href="#northstar-sentry">Northstar Sentry</a> ·
    <a href="#local-setup">Local setup</a>
  </p>
</div>

---

## How it works under the hood

Northstar handles the small failure modes that get annoying once you use a board every day:

- Deleting a card or lane hides it immediately and waits 6 seconds before sending `DELETE` to Postgres. Clicking Undo cancels the queued request, so nothing gets dropped and recreated.
- Rapid edits on the same card run through a per-card queue. Changing a due date and then progress a second later keeps both changes.
- On Android, offline changes save into a per-user outbox with client-generated UUIDs so retries don't create duplicates. `WorkManager` flushes the queue when the connection comes back, even with the app closed.
- Early completions go through `record_early_completion(p_card_id)` with a `(user_id, card_id)` primary key. Toggling a card to `Done` repeatedly won't inflate the counter, and deleting the card keeps the count without keeping task text.
- PostgreSQL triggers on `cards` and `columns` write directly to `activity_logs`, so web and mobile history stay aligned without extra client calls.
- On Android, **Northstar Sentry** handles local reminders and blocks only the apps you select once a scheduled task passes its due time.

## Web and Android side by side

Both apps connect to the same Supabase tables, Row Level Security policies, and Realtime channels.

| Feature | Web (PWA) | Android (`mobile/`) |
| :--- | :---: | :---: |
| Live sync via Supabase Realtime | Yes | Yes |
| Move cards and lanes | Drag and drop (`@dnd-kit`) | Reorder and move sheet |
| 6-second Undo (moves, deletes, lanes) | Yes | Yes |
| Per-lane WIP limits and alert styling | Yes | Yes |
| Search, tags, progress steps, due-date sort | Yes | Yes |
| Activity history drawer (cards and lanes) | Yes | Yes |
| Idempotent early-completion counter | Yes | Yes |
| Dark and light mode | Yes | Yes |
| Reminders | Web Push (4× daily IST) | Local daily reminders and task alarms |
| Auth | Email/password + forgot/reset password | Email/password (OAuth pending) |
| Offline cache and background sync | No | Yes (`WorkManager`) |
| App blocking (Northstar Sentry) | No | Yes (dev build or APK) |

## Web app

Hosted at **[northstarkanbanboard.netlify.app](https://northstarkanbanboard.netlify.app/)** and deployed from `main` on Netlify.

Drag and drop uses `@dnd-kit/core` and `@dnd-kit/sortable`. Sorting by due date temporarily disables dragging so screen order and stored `position` values stay in sync.

Each lane supports a Work-In-Progress limit (entering `0` or clearing it saves `NULL`). Due dates mark tasks as **Due Today** or **Overdue** in local time and clear once progress reaches `Done`.

The site ships as an installable PWA via `vite-plugin-pwa` with a custom `public/push-sw.js` service worker. `netlify/functions/send-reminders.ts` runs four times a day in IST (9 AM, 1 PM, 6 PM, 12 AM) using paginated queries. `KanbanCard` and `KanbanColumn` are memoized with ref-backed callbacks so editing one card avoids re-rendering the rest of the board.

## Android app

The Android client lives in `mobile/` and uses Expo SDK 58, React Native 0.88.2, React 19.3, TypeScript, and a local Kotlin native module at `mobile/modules/focus-guard`.

### Offline sync

Board snapshots and a per-user mutation outbox live in `AsyncStorage` (`src/lib/offlineStore.ts`). `src/lib/syncEngine.ts` flushes queued operations under a mutex with client UUID idempotency, atomic per-op removal, temp-ID rewriting (including Focus Guard due times and overrides), and compaction when a lane with moved cards is deleted offline. `src/lib/backgroundSync.ts` registers a `WorkManager` task through `expo-background-task` and `expo-task-manager` to sync when the app is closed.

### Northstar Sentry

`mobile/modules/focus-guard` is a local Kotlin module for deadline accountability. It ships with an empty blocklist, so nothing is blocked until you explicitly add apps.

Once a scheduled task approaches its due time, Sentry fires check-in notifications and warnings before locking your chosen apps. Getting past the lock uses a Break Glass flow with a cooldown timer, a selected or typed reason, a daily urgent-pass limit, and a local bypass log (`postpone`, `cancel`, or `urgent_pass`).

Emergency dialer, InCallUI, Settings, PermissionController, PackageInstaller, home launchers, active calls, the lock screen, and enabled keyboards are hard-exempt so a bad rule can't lock you out of your phone. The accessibility service sets `canRetrieveWindowContent="false"`, reads no screen content, and makes no network requests. `QUERY_ALL_PACKAGES`, `PACKAGE_USAGE_STATS`, and `SYSTEM_ALERT_WINDOW` were removed in favor of targeted `<queries>` intents.

### Android build size

Direct `lucide-react-native/icons/*` subpath imports replaced the barrel import across all six UI files, cutting the Android bundle from **3,095 to 927 modules** and build time from **52.4s to 13.2s**. Total raw exported payload dropped from **4.95 MiB to 2.29 MiB** (−53.7%). The runtime logo (`northstar-logo.webp`) went from **970 KB to 10.6 KB**, and Hermes bytecode compresses to **0.96 MiB gzip-9**.

`modules/focus-guard/app.plugin.js` turns on R8 minification, resource shrinking, bundle compression, legacy `.so` packaging for direct APKs, English-only `localeFilters`, and disables unused GIF and animated WebP codecs. `eas.json` defines two APK profiles: `preview` (`arm64-v8a,x86_64` for phones and emulators like BlueStacks) and `production` (`arm64-v8a` only for smaller phone APKs).

## Tech stack

- Web: React 19, TypeScript, Vite 8, Tailwind CSS v4, `@dnd-kit`, `lucide-react`, `vite-plugin-pwa`, Netlify Scheduled Functions (`web-push`)
- Android: Expo SDK 58, React Native 0.88, TypeScript, Kotlin (`expo-modules-core`), `AsyncStorage`, `NetInfo`, `expo-notifications`, `expo-background-task`, `lucide-react-native`
- Backend: Supabase (PostgreSQL, Auth, Row Level Security, Realtime Channels, PL/pgSQL triggers and RPC)

## Repository layout

```text
.
├── src/                      # Web app (React, TypeScript, Tailwind CSS v4)
├── public/                   # PWA icons and push-sw.js service worker
├── netlify/functions/        # 4x daily IST Web Push reminder scheduler
├── supabase/migrations/      # Early-completion & column history SQL
├── mobile/                   # Expo SDK 58 Android app
│   ├── App.tsx
│   ├── src/
│   │   ├── components/       # Board, cards, lanes, auth, modals, FocusGuardModal
│   │   ├── lib/              # Supabase, offline store, sync engine, Focus Guard bridge
│   │   └── types/            # Shared card/column metadata parser & types
│   └── modules/focus-guard/  # Local Kotlin native module + Expo config plugin
├── vite.config.ts
└── package.json
```

## Database setup

Both apps expect the shared Supabase tables (`boards`, `columns`, `cards`, `activity_logs`, `push_subscriptions`, `user_stats`) with Row Level Security enabled. Run both migrations in the Supabase SQL Editor:

1. [`supabase/migrations/20261227_early_completion_idempotency.sql`](supabase/migrations/20261227_early_completion_idempotency.sql) adds `early_completion_events` (`(user_id, card_id)` PK), locks down `user_stats`, and creates `record_early_completion(p_card_id uuid)`.
2. [`supabase/migrations/20261228_column_activity_history.sql`](supabase/migrations/20261228_column_activity_history.sql) adds `log_column_activity()` triggers for lane create, rename, WIP updates, and deletes while skipping cascade noise when a whole board is deleted.

Card `description` stores JSON `{ description, due, progress }` so web and mobile read and write the same rows.

## Local setup

### Web app

```bash
git clone https://github.com/Dynamo-SJoshi/kanban_board.git
cd kanban_board
npm install
```

Add `.env.local` in the repo root (gitignored):

```env
VITE_SUPABASE_URL=your_supabase_project_url
VITE_SUPABASE_ANON_KEY=your_supabase_publishable_or_anon_key
VITE_VAPID_PUBLIC_KEY=your_web_push_vapid_public_key
```

Run the dev server, or verify a production build:

```bash
npm run dev

npx tsc -b --noEmit
npm run lint
npm run build
```

For the Netlify reminder function, set `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` in Netlify's environment settings.

### Android app

```bash
cd mobile
npm install
```

Create `mobile/.env.local` (UTF-8 without BOM; copy from `mobile/.env.example`):

```env
EXPO_PUBLIC_SUPABASE_URL=your_supabase_project_url
EXPO_PUBLIC_SUPABASE_ANON_KEY=your_supabase_publishable_or_anon_key
```

Start Metro:

```bash
npx expo start
```

If Windows PowerShell blocks `.ps1` scripts, run `npm.cmd` and `npx.cmd` instead.

### Building an APK with EAS

Expo Go can't run the local Kotlin module (`focus-guard`) or `expo-background-task`, so testing those requires an EAS build or local native build:

```bash
# One-time: store Supabase vars in EAS (gitignored .env.local isn't uploaded)
npx eas-cli@latest env:create --name EXPO_PUBLIC_SUPABASE_URL --value <url> --environment preview --environment production --visibility plaintext
npx eas-cli@latest env:create --name EXPO_PUBLIC_SUPABASE_ANON_KEY --value <key> --environment preview --environment production --visibility sensitive

# Phones and x86_64 emulators like BlueStacks
npx eas-cli@latest build -p android --profile preview

# Smaller arm64-v8a-only APK for modern physical phones
npx eas-cli@latest build -p android --profile production
```

Local native builds on React Native 0.88.2 require JDK 17 or 21, Android SDK 37 (`compileSdk 37` / `build-tools 37.0.0`), and NDK 27.1.12297006. More details are in [`mobile/README_V2.md`](mobile/README_V2.md).

## Known limits

Google and GitHub sign-in buttons on Android aren't wired up yet (they need `expo-auth-session`), and password reset links still route to the web app. Email and password sign-in works on both clients.

There is no automated test suite yet; checks currently rely on `tsc`, `eslint`, Vite/Expo bundle builds, and manual QA.

`eas.json` builds direct `.apk` files for both `preview` and `production`. Before publishing to Google Play, switch `production` to `app-bundle` (`.aab`) with `useLegacyPackaging: false` and `enableBundleCompression: false`.
