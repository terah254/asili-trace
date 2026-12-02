// Everything that needs the phone itself. The rest of the app is plain TypeScript, tested on Node.
import { uuidv7 } from '@asili-trace/shared';
import * as Crypto from 'expo-crypto';
import * as Location from 'expo-location';
import * as SecureStore from 'expo-secure-store';
import * as SQLite from 'expo-sqlite';
import type { SecretStore } from '../core/api';
import type { LocationSample } from '../core/capture';
import { migrate, serialised, type SqlConnection, type SqlDatabase } from '../core/database';

export const newId = (): string => uuidv7(Crypto.getRandomBytes(10));

/** expo-secure-store: encrypted with the Android Keystore, and removed if the app is uninstalled. */
export const secureStore: SecretStore = {
  get: (key) => SecureStore.getItemAsync(key),
  set: (key, value) => SecureStore.setItemAsync(key, value),
  delete: (key) => SecureStore.deleteItemAsync(key),
};

const DATABASE_KEY = 'asili.database_key';

/**
 * Opens the phone's database, encrypted with SQLCipher. The key is 32 random bytes kept in the
 * secure store. Refuses to continue if SQLCipher isn't in the build, because `PRAGMA key` is then
 * silently ignored and personal data would be stored unencrypted. Expo Go doesn't include it, so
 * the app needs a development build.
 */
export async function openDatabase(): Promise<SqlDatabase> {
  let key = await SecureStore.getItemAsync(DATABASE_KEY);
  if (!key) {
    key = Array.from(Crypto.getRandomBytes(32), (b) => b.toString(16).padStart(2, '0')).join('');
    await SecureStore.setItemAsync(DATABASE_KEY, key);
  }
  if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('The stored database key is invalid');

  const db = await SQLite.openDatabaseAsync('asili-field.db');
  // A raw 256-bit key. It's checked above to be hex only, so it can't change the statement.
  await db.execAsync(`PRAGMA key = "x'${key}'"`);
  const cipher = await db.getFirstAsync<{ cipher_version: string }>('PRAGMA cipher_version');
  if (!cipher?.cipher_version) {
    await db.closeAsync();
    throw new Error('This build has no SQLCipher, so it cannot store data safely');
  }
  await db.execAsync('PRAGMA journal_mode = WAL');

  const connection: SqlConnection = {
    exec: (sql) => db.execAsync(sql),
    run: async (sql, params = []) => ({ changes: (await db.runAsync(sql, [...params])).changes }),
    all: (sql, params = []) => db.getAllAsync(sql, [...params]),
    get: (sql, params = []) => db.getFirstAsync(sql, [...params]),
  };
  await migrate(connection);
  return serialised(connection);
}

/** Asks for location while the app is open. Background location is never used. */
export async function requestLocation(): Promise<boolean> {
  const { granted } = await Location.requestForegroundPermissionsAsync();
  return granted;
}

/** One good reading: the best of several over a few seconds. */
export async function readLocation(): Promise<LocationSample> {
  return Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Highest });
}

/**
 * Reports a reading every few seconds while the clerk walks. High accuracy uses the GPS, which uses
 * battery, so call the returned function as soon as the walk ends.
 */
export async function watchLocation(
  onSample: (sample: LocationSample) => void,
): Promise<() => void> {
  const subscription = await Location.watchPositionAsync(
    { accuracy: Location.Accuracy.High, timeInterval: 4000, distanceInterval: 2 },
    onSample,
  );
  return () => subscription.remove();
}
