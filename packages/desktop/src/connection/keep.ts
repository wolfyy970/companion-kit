import type { KeychainStoreWithConfig } from "../host/keychain.js";
import { loadSettings, updateSettings } from "../host/settings.js";
import type { ConnectionKeys, ConnectionOptions, LastServer } from "./connection.js";

/**
 * Keys in the Keychain, each in an entry of its own that carries the address it is for. `account` is for an app that
 * already names its entries another way.
 */
export function keychainKeys(store: Pick<KeychainStoreWithConfig, "read" | "set" | "delete">, account = (address: string) => address): ConnectionKeys {
  return {
    get: (address) => store.read(account(address)),
    set: (address, key) => store.set(account(address), key),
    delete: async (address) => void (await store.delete(account(address))),
  };
}

/**
 * What was open last, in the app's settings.json. Whether its address may be opened is for the connection to say.
 * `legacyStateDirs` are the app's older folders, as for `loadSettings`: the first save takes along what is in them.
 */
export function settingsStore(stateDir: string, legacyStateDirs: string[] = []): ConnectionOptions["store"] {
  return {
    load() {
      const { connection } = loadSettings(stateDir, legacyStateDirs);
      if (connection === undefined || connection === null) return connection;
      const { server, way, at } = connection as Partial<LastServer>;
      const when = typeof at === "string" ? { at } : {};
      if (typeof way === "string") return { way, ...when };
      if (typeof server?.id !== "string") return null;
      return { server: { id: server.id, name: String(server.name ?? "") }, ...when };
    },
    save: (last) => void updateSettings(stateDir, { connection: last }, legacyStateDirs),
  };
}
