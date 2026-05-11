# RNFB v24 — `withConverter` + `serverTimestamps: 'estimate'` returns `null` on pending writes

Minimal repro for a [@react-native-firebase/firestore](https://rnfirebase.io/) v24 behavior where
`snapshot.data({ serverTimestamps: 'estimate' })` inside a `FirestoreDataConverter.fromFirestore`
callback returns `null` for fields written with `serverTimestamp()`, even though the `'estimate'`
option is supposed to resolve pending sentinels to client-clock values.

## Versions

- `@react-native-firebase/app` `^24.0.0`
- `@react-native-firebase/firestore` `^24.0.0`
- Expo SDK 55 / React Native 0.81
- iOS 18 / Android 14+ (both reproduce; iOS used for the original observation)

## What this repro does

A single screen with one button. Pressing it:

1. Creates a `FirestoreDataConverter<Sample, Omit<Sample, 'id'>>`. The converter's `toFirestore`
   writes both `createdAt` and `updatedAt` as `serverTimestamp()` sentinels. The `fromFirestore`
   calls `snapshot.data({ serverTimestamps: 'estimate' })` and returns the timestamps as-is.
2. Pre-generates a doc reference (`doc(collection.withConverter(converter))`).
3. Starts an `onSnapshot` listener on that ref with `{ includeMetadataChanges: true }` —
   this is what guarantees we see the local-write echo (`hasPendingWrites: true`) as a
   separate emission from the server-acked one.
4. Calls `setDoc(docRef, {})` to fire the write. Not awaited — emissions arrive through the
   listener.
5. The listener resolves once it sees a settled emission (`hasPendingWrites: false`).

The UI prints every emission with `hasPendingWrites`, `fromCache`, and the runtime shape of
`createdAt` / `updatedAt` (`null`, `undefined`, `Date(...)`, or `Timestamp(...)`).

## Expected behavior

Per the [Firestore docs for `SnapshotOptions.serverTimestamps`](https://firebase.google.com/docs/reference/js/firestore_.snapshotoptions),
`'estimate'` should substitute pending serverTimestamp sentinels with the client's local clock,
returning a Timestamp-like value. So both `createdAt` and `updatedAt` should be
`Timestamp(<estimate>)` in the output.

## Observed behavior

Every emission with `hasPendingWrites: true` returns `null` for both timestamp fields despite
`'estimate'` being explicitly passed to `data()`. Only the settled (`hasPendingWrites: false`)
emission returns real `Timestamp` values. Example output:

```
Doc id: <some-id>
Emissions: 3

[0] exists=true  hasPendingWrites=true   fromCache=true
     createdAt: null
     updatedAt: null

[1] exists=true  hasPendingWrites=true   fromCache=false
     createdAt: null
     updatedAt: null

[2] exists=true  hasPendingWrites=false  fromCache=false
     createdAt: Timestamp(2026-05-11T19:17:03.498Z)
     updatedAt: Timestamp(2026-05-11T19:17:03.498Z)
```

Two pending emissions, not just one — `fromCache=true` (local-write echo) followed by
`fromCache=false` (network round-trip frame still in pending state). Both return `null`. The
bug therefore isn't simply "the local cache returns null before the network frame arrives" —
even after the snapshot has been refreshed from network, the pending-write phase bypasses the
`'estimate'` substitution.

Code that runs schema validation or any downstream `.toMillis()` on the converter output
crashes on these pending emissions.

## Why this matters

Any consumer that validates the converter output (Zod, runtime type assertion, a downstream
`.toMillis()` call) crashes on the immediate read-back of a freshly-written document. The
documented `'estimate'` workaround does not prevent the crash.

The current workaround (used in the originating codebase) is to check
`snapshot.metadata.hasPendingWrites` inside `fromFirestore` and substitute the current `Date`
manually for known-server-set fields. That works but duplicates what `'estimate'` is supposed
to do natively.

## Setup

The repo runs against the **Firestore emulator** — `connectFirestoreEmulator()` in `App.tsx`
routes every read/write to `localhost:8080` so you never touch a real Firebase database.

That said, **Firebase iOS SDK validates `GOOGLE_APP_ID` against the bundle id at startup with
an internal hash check**, so you do need a real `GoogleService-Info.plist` (and
`google-services.json` for Android) just to boot the app. Easiest path:

1. [Create a free Firebase project](https://console.firebase.google.com/) (or reuse a sandbox
   one). Nothing needs to be enabled — Firestore traffic from the running app goes to the
   local emulator, not the project.
2. In the Firebase console, register an **iOS app** with bundle id
   `com.example.rnfbtimestamprepro` → download `GoogleService-Info.plist` → drop in repo root.
3. Register an **Android app** with package name `com.example.rnfbtimestamprepro` → download
   `google-services.json` → drop in repo root.

(Or change the bundle id and package name in `app.json` to match an existing project of yours.)

Both files are `.gitignore`d so you can't accidentally commit them.

```bash
pnpm install
pnpm prebuild
```

Then in two terminals:

```bash
# terminal 1 — start the Firestore emulator
pnpm emulators

# terminal 2 — launch the app on iOS simulator (or `pnpm android`)
pnpm ios
```

Once the app boots, tap **Run repro**. The on-screen log shows the actual return values of
`data()` after the converter.

### Notes for Android / physical devices

- **Android emulator**: `App.tsx` already maps the emulator host to `10.0.2.2` automatically.
- **Physical device**: run `adb reverse tcp:8080 tcp:8080` (Android) or share the host's LAN
  IP and update the host literal in `App.tsx` (iOS). Real devices can't reach the host's
  `localhost` directly.

### Testing against a real Firebase project instead of the emulator

Same plist setup as above — just set `USE_EMULATOR = false` near the top of `App.tsx` and
make sure Cloud Firestore is enabled in the project's Firebase console. Reads and writes
will hit real Firestore instead of localhost.

## Filing the issue

The intent of this repro is to attach to a [react-native-firebase issue](https://github.com/invertase/react-native-firebase/issues/new/choose).
The relevant signal: with `withConverter` + `serverTimestamps: 'estimate'` + immediate read-back
of a doc that wrote `serverTimestamp()` fields, the pending fields appear as `null` in `data()`'s
return value instead of as a client-clock-estimated Timestamp.

If the maintainers can confirm this is expected behavior given the v24 `withConverter`
implementation, the docs should clarify it. If it's a bug, the fix is most likely in how the
`serverTimestamps` option propagates through the new converter pipeline.
