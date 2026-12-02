# Field app

The Android app that cooperative clerks use to register farmers, record consent, map plots and record deliveries. It works without a connection and sends its work when the phone is back online. It's built with Expo SDK 58 (React Native 0.88), in English and Swahili.

**Don't use it with real farmers yet.** The consent text and plot limits are placeholders, and the Swahili text needs checking by a native speaker.

## How it works

- **Offline first:** each action saves the record and its request on the phone, in one SQLite transaction. The request waits in an outbox until there's a connection.
- **Safe retries:** each request is sent with its outbox ID as the `Idempotency-Key`. If a response is lost, the app sends the request again and the server returns the saved record instead of saving it twice.
- **IDs from the phone:** the phone gives each new farmer, plot and delivery a UUIDv7, so a plot or delivery recorded offline can refer to a farmer who isn't synced yet.
- **Requests the server refuses** are kept and shown under "Sync problems". Later requests are still sent.
- **Encrypted storage:** the local database is encrypted with SQLCipher. Its key is in the Android Keystore (through expo-secure-store). Android backups are turned off. The app stops rather than run without encryption. After a request is sent, its contents are deleted from the phone.
- **Fake locations:** a location the phone reports as mocked is refused, and a whole walk is abandoned if any point is fake. The server rejects any plot marked as mocked.
- **Mapping a plot:** use one point (for plots of 4 ha or less) or walk the boundary. While walking, the app records a point every few seconds with its time and GPS accuracy, and shows the shape and area. It won't save a boundary that crosses itself. The server flags a walk that needed an impossible speed. The app doesn't draw on a map or download map tiles, to save mobile data.
- **Location use:** only while the app is open. The app never asks for background location.

The code in `src/core` doesn't depend on React Native. Tests run it on Node's built-in SQLite, with the same SQL. `src/platform` connects it to the phone, and `src/ui` has the screens.

## Tests

From the repository root:

```sh
npm test
```

`apps/field/test/integration/offline.test.ts` is the Milestone 2 acceptance test. It runs the real API and PostGIS, and:

1. Records 20 deliveries in airplane mode, then reconnects on a connection that loses responses.
2. Checks that every delivery reaches the server exactly once.
3. Checks that a mocked location is refused.

The tests can't show how the app behaves on a real phone, so test it on a phone or emulator too.

To check that the app bundles for Android, which CI also runs:

```sh
pnpm --filter @asili-trace/field build
```

## Run it on a phone or emulator

The app needs a **development build**. Expo Go won't work, because it doesn't include SQLCipher.

1. Install Android Studio with an Android SDK, the NDK and CMake. The first build downloads several gigabytes and can take a long time.
2. Start the API, then register a phone for a clerk with `POST /devices`. The response contains the phone's ID and secret, which are only shown once.
3. Let the phone reach the API:
   - On the emulator, use `http://10.0.2.2:4000`.
   - On a USB phone, run `adb reverse tcp:4000 tcp:4000` and use `http://127.0.0.1:4000`.

   Development builds allow plain HTTP. Release builds need HTTPS.

4. Build and start the app from `apps/field`:

   ```sh
   pnpm android
   ```

5. Enter the server address, phone ID and phone secret, then the clerk's PIN.

To test fake-location handling, turn on a mock location app in the phone's developer options. Try to map a plot and check that the app refuses it.

## Not included yet

- **Drawing plots on a map:** this needs map tiles and possibly an API key.
- **Quality tests on deliveries:** these come with Milestones 3 and 5.
- **QR code setup:** for now, the phone's ID and secret have to be pasted in.
- **Faster downloads:** the app downloads the whole farmer and plot lists each time, at most once an hour unless the clerk taps "Sync now". Only downloading changes would use less data.
- **Discarding refused requests:** they stay under "Sync problems" until someone deals with them on the server.
