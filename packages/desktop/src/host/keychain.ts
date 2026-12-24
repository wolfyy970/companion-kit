import { spawnSync } from "node:child_process";
import { resolveKeychainService, resolveLegacyKeychainServices } from "./config.js";

/**
 * Keychain access for the desktop host.
 *
 * Five invariants enforced here (security invariant 1 of the spec):
 * 1. Secrets never appear in argv. `/usr/bin/security` is always invoked as
 *    `["/usr/bin/security", "-i"]` with the whole command on standard input.
 * 2. `service` must match ^[A-Za-z0-9._-]+$.
 * 3. `account` may be a plain label or a URL-shaped server account; it is quoted
 *    with single quotes on the stdin line and must not contain quotes, control
 *    chars, or line breaks.
 * 4. Secrets containing \n, \r, or \0 are rejected before spawning.
 * 5. A write succeeds only when the process started, exited 0, and wrote nothing
 *    to stderr.
 */

export const SECURITY_BIN = "/usr/bin/security";
export const SECURITY_ARGS: readonly string[] = Object.freeze(["-i"]);

const SERVICE_PATTERN = /^[A-Za-z0-9._-]+$/;
// Safe single-quoted account characters: URL accounts (https://host:port, @, :, /, ?)
// plus plain labels. Anything with a quote, control char, or line break is refused.
const ACCOUNT_PATTERN = /^[\x20-\x26\x28-\x7e]+$/;
const SECRET_UNSAFE_PATTERN = /[\n\r\0]/;
const MAX_ACCOUNT_LENGTH = 512;
const MAX_SECRET_LENGTH = 4096;

export function validateService(service: string): string {
  if (typeof service !== "string" || !SERVICE_PATTERN.test(service) || service.length > 128) {
    throw new Error("Invalid Keychain service: must match ^[A-Za-z0-9._-]+$");
  }
  return service;
}

export function validateAccount(account: string): string {
  if (typeof account !== "string" || account.length === 0) {
    throw new Error("Invalid Keychain account: must not be empty");
  }
  if (account.length > MAX_ACCOUNT_LENGTH) {
    throw new Error("Invalid Keychain account: exceeds length limit");
  }
  if (!ACCOUNT_PATTERN.test(account) || account.includes("'")) {
    throw new Error(
      "Invalid Keychain account: must not contain single quotes, line breaks, or control characters",
    );
  }
  return account;
}

export function validateSecret(secret: string): string {
  if (typeof secret !== "string" || secret.length === 0) {
    throw new Error("Invalid Keychain secret: must not be empty");
  }
  if (secret.length > MAX_SECRET_LENGTH) {
    throw new Error("Invalid Keychain secret: exceeds length limit");
  }
  if (SECRET_UNSAFE_PATTERN.test(secret)) {
    throw new Error("Invalid Keychain secret: must not contain line breaks or NUL bytes");
  }
  if (secret.includes("'")) {
    throw new Error("Invalid Keychain secret: must not contain single quotes");
  }
  return secret;
}

/** Wrap one value in single quotes for a `security -i` command line. */
function quote(value: string): string {
  return `'${value}'`;
}

/** One `security -i` line that adds or replaces a generic password. Ends in a newline. */
export function addPasswordLine(service: string, account: string, secret: string): string {
  validateService(service);
  validateAccount(account);
  validateSecret(secret);
  return `add-generic-password -U -s ${quote(service)} -a ${quote(account)} -w ${quote(secret)}\n`;
}

/** One `security -i` line that reads a generic password (prints the secret alone). */
export function findPasswordLine(service: string, account: string): string {
  validateService(service);
  validateAccount(account);
  return `find-generic-password -s ${quote(service)} -a ${quote(account)} -w\n`;
}

/** One `security -i` line that deletes a generic password. */
export function deletePasswordLine(service: string, account: string): string {
  validateService(service);
  validateAccount(account);
  return `delete-generic-password -s ${quote(service)} -a ${quote(account)}\n`;
}

export interface SpawnResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: unknown;
}

export type SpawnSecurity = (argv: string[], stdin: string) => SpawnResult;

/**
 * Default spawner: refuses to run off macOS so unit tests on Linux CI always
 * inject a double instead of touching a nonexistent binary.
 */
export function defaultSpawner(argv: string[], stdin: string, platform: NodeJS.Platform = process.platform): SpawnResult {
  if (platform !== "darwin") {
    return { status: null, stdout: "", stderr: "security is only available on macOS", error: new Error("unsupported platform") };
  }
  const res = spawnSync(SECURITY_BIN, argv, {
    input: stdin,
    encoding: "utf8",
    timeout: 8000,
  });
  return {
    status: res.status,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
    ...(res.error ? { error: res.error } : {}),
  };
}

/** Strict success check: started, exit 0, silent stderr. */
export function securitySucceeded(res: SpawnResult): boolean {
  return !res.error && res.status === 0 && (res.stderr ?? "").trim() === "";
}

export interface KeychainStore {
  get(account: string): Promise<string | null>;
  set(account: string, secret: string): Promise<boolean>;
  delete(account: string): Promise<boolean>;
  getToken(account: string): Promise<string | null>;
  setToken(account: string, secret: string): Promise<void>;
  deleteToken(account: string): Promise<void>;
}

export interface KeychainStoreOptions {
  spawner?: SpawnSecurity;
  platform?: NodeJS.Platform;
}

export interface KeychainStoreWithConfig extends KeychainStore {
  readonly service: string;
  readonly legacyServices: string[];
  /** Which service the most recent successful read came from (null if miss). */
  lastReadService(): string | null;
  /** Like `get`, but it fails when the Keychain wouldn't say. Null means that there is no such item. */
  read(account: string): Promise<string | null>;
}

/** The same store without waiting, for the apps that read a key in the middle of a call. Goes when they have moved. */
export interface SyncKeychainStore {
  get(account: string): string | null;
  set(account: string, secret: string): boolean;
  delete(account: string): boolean;
  getToken(account: string): string | null;
  setToken(account: string, secret: string): void;
  deleteToken(account: string): void;
}

export interface SyncKeychainStoreWithConfig extends SyncKeychainStore {
  readonly service: string;
  readonly legacyServices: string[];
  /** Which service the most recent successful read came from (null if miss). */
  lastReadService(): string | null;
  /** Like `get`, but it fails when the Keychain wouldn't say. Null means that there is no such item. */
  read(account: string): string | null;
}

/** `errSecItemNotFound`, as the `security` command reports it. */
const NOT_FOUND = 44;

/** Whether `security` said that there is no such item, as opposed to not saying anything of use. */
function isMissing(res: SpawnResult): boolean {
  if (res.error) return false;
  if (securitySucceeded(res)) return res.stdout.trim() === "";
  return res.status === NOT_FOUND || /returned 44\b|could not be found/.test(res.stderr);
}

export function createSyncKeychainStore(
  config: { appId: string; legacyKeychainServices?: string[] },
  options: KeychainStoreOptions = {},
): SyncKeychainStoreWithConfig {
  const service = validateService(resolveKeychainService(config));
  const legacyServices = resolveLegacyKeychainServices(config).map(validateService);
  const spawner = options.spawner ?? ((argv, stdin) => defaultSpawner(argv, stdin, options.platform));
  let lastRead: string | null = null;

  /** Everything goes on standard input: the arguments are always the constant ["-i"]. */
  const run = (stdin: string): SpawnResult => spawner([...SECURITY_ARGS], stdin);

  function read(account: string): string | null {
    lastRead = null;
    let refused = false;
    for (const from of [service, ...legacyServices]) {
      const res = run(findPasswordLine(from, account));
      const value = securitySucceeded(res) ? res.stdout.replace(/\n$/, "") : "";
      if (value) {
        lastRead = from;
        return value;
      }
      refused ||= !isMissing(res);
    }
    if (refused) throw new Error("The Keychain can't be read");
    return null;
  }

  function get(account: string): string | null {
    validateAccount(account);
    try {
      return read(account);
    } catch {
      return null;
    }
  }

  /** An account or a secret that isn't fit to be written down is refused before anything is started. */
  function change(line: () => string): SpawnResult | null {
    let stdin: string;
    try {
      stdin = line();
    } catch {
      return null;
    }
    return run(stdin);
  }

  function set(account: string, secret: string): boolean {
    const res = change(() => addPasswordLine(service, account, secret));
    return res !== null && securitySucceeded(res);
  }

  /** From every service that `read` looks in, or an older one would give it back. True when none is left. */
  function del(account: string): boolean {
    const all = [service, ...legacyServices].map((from) => change(() => deletePasswordLine(from, account)));
    return all.every((res) => res !== null && (securitySucceeded(res) || isMissing(res)));
  }

  return {
    service,
    legacyServices,
    lastReadService: () => lastRead,
    read,
    get,
    set,
    delete: del,
    getToken: get,
    setToken: (account, secret) => {
      if (!set(account, secret)) throw new Error("Keychain write failed");
    },
    deleteToken: (account) => {
      del(account);
    },
  };
}

export function createKeychainStore(
  config: { appId: string; legacyKeychainServices?: string[] },
  options: KeychainStoreOptions = {},
): KeychainStoreWithConfig {
  const store = createSyncKeychainStore(config, options);
  return {
    service: store.service,
    legacyServices: store.legacyServices,
    lastReadService: store.lastReadService,
    read: async (account) => store.read(account),
    get: async (account) => store.get(account),
    set: async (account, secret) => store.set(account, secret),
    delete: async (account) => store.delete(account),
    getToken: async (account) => store.getToken(account),
    setToken: async (account, secret) => store.setToken(account, secret),
    deleteToken: async (account) => store.deleteToken(account),
  };
}
