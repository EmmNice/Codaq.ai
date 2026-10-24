import * as SecureStore from "expo-secure-store";

/**
 * Storage for amazon-cognito-identity-js, backed by the iOS Keychain / Android Keystore.
 *
 * Cognito's Storage interface is synchronous and its keys contain characters SecureStore
 * rejects ("CognitoIdentityServiceProvider.<client>.<user@mail>.idToken"), so values live in
 * memory, are written through to SecureStore under sanitized keys, and an index of the original
 * keys lets `hydrate()` restore them at launch (call it before touching the user pool).
 */
const INDEX_KEY = "codaq.auth.index";
const safeKey = (key: string) => `codaq.auth.${key.replace(/[^\w.-]/g, (c) => `_${c.charCodeAt(0).toString(16)}_`)}`;
const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

const memory = new Map<string, string>();

function saveIndex() {
  void SecureStore.setItemAsync(INDEX_KEY, JSON.stringify([...memory.keys()]), OPTIONS).catch(() => undefined);
}

export const secureStorage = {
  setItem(key: string, value: string) {
    memory.set(key, value);
    void SecureStore.setItemAsync(safeKey(key), value, OPTIONS).catch(() => undefined);
    saveIndex();
  },
  getItem(key: string): string | null {
    return memory.get(key) ?? null;
  },
  removeItem(key: string) {
    memory.delete(key);
    void SecureStore.deleteItemAsync(safeKey(key), OPTIONS).catch(() => undefined);
    saveIndex();
  },
  clear() {
    for (const key of [...memory.keys()]) secureStorage.removeItem(key);
  },
};

let hydrated: Promise<void> | null = null;

/** Loads the saved session into memory. Safe to call more than once. */
export function hydrate(): Promise<void> {
  hydrated ??= (async () => {
    try {
      const keys = JSON.parse((await SecureStore.getItemAsync(INDEX_KEY, OPTIONS)) ?? "[]") as string[];
      await Promise.all(
        keys.map(async (k) => {
          const v = await SecureStore.getItemAsync(safeKey(k), OPTIONS);
          if (v !== null) memory.set(k, v);
        }),
      );
    } catch {
      // Unreadable keychain (e.g. restored on a new device): start signed out.
      memory.clear();
    }
  })();
  return hydrated;
}
