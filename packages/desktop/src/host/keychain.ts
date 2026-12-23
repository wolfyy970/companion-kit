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
}

export function createKeychainStore(
  config: { appId: string; legacyKeychainServices?: string[] },
  options: KeychainStoreOptions = {},
): KeychainStoreWithConfig {
  const service = validateService(resolveKeychainService(config));
  const legacyServices = resolveLegacyKeychainServices(config).map(validateService);
  const spawner = options.spawner ?? ((argv, stdin) => defaultSpawner(argv, stdin, options.platform));
  let lastRead: string | null = null;

  function run(argv: string[], stdin: string): SpawnResult {
    // Invariant: argv is strictly the constant ["-i"] after the binary.
    if (argv.length !== 1 || argv[0] !== "-i") {
      throw new Error("Keychain argv must be exactly ['-i']");
    }
    return spawner([...SECURITY_ARGS], stdin);
  }

  function readFrom(targetService: string, account: string): string | null {
    const line = findPasswordLine(targetService, account);
    const res = run([...SECURITY_ARGS], line);
    if (!securitySucceeded(res)) return null;
    const value = res.stdout.replace(/\n$/, "");
    return value.length > 0 ? value : null;
  }

  async function get(account: string): Promise<string | null> {
    validateAccount(account);
    const primary = readFrom(service, account);
    if (primary !== null) {
      lastRead = service;
      return primary;
    }
    for (const legacy of legacyServices) {
      const value = readFrom(legacy, account);
      if (value !== null) {
        lastRead = legacy;
        return value;
      }
    }
    lastRead = null;
    return null;
  }

  async function set(account: string, secret: string): Promise<boolean> {
    let line: string;
    try {
      line = addPasswordLine(service, account, secret);
    } catch {
      return false;
    }
    const res = run([...SECURITY_ARGS], line);
    return securitySucceeded(res);
  }

  async function del(account: string): Promise<boolean> {
    let line: string;
    try {
      line = deletePasswordLine(service, account);
    } catch {
      return false;
    }
    const res = run([...SECURITY_ARGS], line);
    return securitySucceeded(res);
  }

  return {
    service,
    legacyServices,
    lastReadService: () => lastRead,
    get,
    set,
    delete: del,
    async getToken(account: string): Promise<string | null> {
      return get(account);
    },
    async setToken(account: string, secret: string): Promise<void> {
      const ok = await set(account, secret);
      if (!ok) throw new Error("Keychain write failed");
    },
    async deleteToken(account: string): Promise<void> {
      await del(account);
    },
  };
}

/**
 * Synchronous convenience wrapper over the exact same hardened stdin engine.
 * Exists for services that are synchronous by contract (e.g. a settings layer
 * that reads one key before building a request). Every validation and quoting
 * rule is identical: argv is still exactly ["-i"] and secrets travel on stdin.
 */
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
}

export function createSyncKeychainStore(
  config: { appId: string; legacyKeychainServices?: string[] },
  options: KeychainStoreOptions = {},
): SyncKeychainStoreWithConfig {
  const service = validateService(resolveKeychainService(config));
  const legacyServices = resolveLegacyKeychainServices(config).map(validateService);
  const spawner = options.spawner ?? ((argv, stdin) => defaultSpawner(argv, stdin, options.platform));
  let lastRead: string | null = null;

  function run(argv: string[], stdin: string): SpawnResult {
    // Invariant: argv is strictly the constant ["-i"] after the binary. Same
    // runtime assertion as the async store so sync callers cannot widen argv.
    if (argv.length !== 1 || argv[0] !== "-i") {
      throw new Error("Keychain argv must be exactly ['-i']");
    }
    return spawner([...SECURITY_ARGS], stdin);
  }

  function readFrom(targetService: string, account: string): string | null {
    const res = run([...SECURITY_ARGS], findPasswordLine(targetService, account));
    if (!securitySucceeded(res)) return null;
    const value = res.stdout.replace(/\n$/, "");
    return value.length > 0 ? value : null;
  }

  function get(account: string): string | null {
    validateAccount(account);
    const primary = readFrom(service, account);
    if (primary !== null) {
      lastRead = service;
      return primary;
    }
    for (const legacy of legacyServices) {
      const value = readFrom(legacy, account);
      if (value !== null) {
        lastRead = legacy;
        return value;
      }
    }
    lastRead = null;
    return null;
  }

  function set(account: string, secret: string): boolean {
    let line: string;
    try {
      line = addPasswordLine(service, account, secret);
    } catch {
      return false;
    }
    return securitySucceeded(run([...SECURITY_ARGS], line));
  }

  function del(account: string): boolean {
    let line: string;
    try {
      line = deletePasswordLine(service, account);
    } catch {
      return false;
    }
    return securitySucceeded(run([...SECURITY_ARGS], line));
  }

  return {
    service,
    legacyServices,
    lastReadService: () => lastRead,
    get,
    set,
    delete: del,
    getToken: (account) => get(account),
    setToken: (account, secret) => {
      if (!set(account, secret)) throw new Error("Keychain write failed");
    },
    deleteToken: (account) => {
      del(account);
    },
  };
}
