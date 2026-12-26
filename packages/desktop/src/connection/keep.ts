import type { KeychainStoreWithConfig } from "../host/keychain.js";
import { loadSettings, updateSettings } from "../host/settings.js";
import { SAVED_NAME_MAX, type ConnectionKeys, type ConnectionOptions, type LastServer, type SavedConnection } from "./connection.js";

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

/** A saved connection read from settings.json, with only the shape it had. Never a key. */
function readSaved(raw: unknown): SavedConnection | null {
  if (!raw || typeof raw !== "object") return null;
  const { kind, id, name } = raw as Partial<SavedConnection>;
  if (typeof id !== "string" || !id) return null;
  const name_ = typeof name === "string" ? name.slice(0, SAVED_NAME_MAX) : "";
  if (kind === "way") return name_ ? { kind: "way", id, name: name_ } : null;
  return { kind: "server", id, name: name_ };
}

/**
 * What was open last, and the connections that worked before, in the app's settings.json. Whether an address may be
 * opened is for the connection to say. `legacyStateDirs` are the app's older folders, as for `loadSettings`: the first
 * save takes along what is in them. A settings.json that only has `connection` (`last`) still loads: its `saved` list
 * starts with that one, once the connection has it.
 */
export function settingsStore(stateDir: string, legacyStateDirs: string[] = []): ConnectionOptions["store"] {
  return {
    load() {
      const { connection } = loadSettings(stateDir, legacyStateDirs);
      if (connection === undefined || connection === null) return connection;
      const { server, way, at, saved } = connection as Partial<LastServer>;
      const when = typeof at === "string" ? { at } : {};
      const kept = Array.isArray(saved) ? saved.map(readSaved).filter((entry): entry is SavedConnection => entry !== null) : undefined;
      const list = kept && kept.length ? { saved: kept } : {};
      if (typeof way === "string") return { way, ...when, ...list };
      if (typeof server?.id !== "string") {
        // Nothing was open last, or what was is gone. The saved list stays: forgetting the open one leaves the rest.
        return kept && kept.length ? { saved: kept } : null;
      }
      return { server: { id: server.id, name: String(server.name ?? "") }, ...when, ...list };
    },
    save: (last, saved) => {
      const list = saved && saved.length ? [...saved] : undefined;
      // Never `null` when there is still a saved list: forgetting the open one must not wipe the others.
      const next: LastServer | null = last ? { ...last, ...(list ? { saved: list } : {}) } : list ? { saved: list } : null;
      updateSettings(stateDir, { connection: next }, legacyStateDirs);
    },
  };
}
