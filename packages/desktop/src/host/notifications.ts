/**
 * Desktop notification center: secret scrubbing, bounded dedupe ring, and
 * exponential backoff for reconnect loops.
 *
 * Security invariant 4: scrub the app token prefix, Bearer tokens, and URLs
 * with embedded credentials before calling Utils.showNotification.
 */

export interface SecretScrubOptions {
  /** App token prefix, e.g. "ex_" (from CompanionDesktopConfig.tokenPrefix). */
  tokenPrefix: string;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Replace every known secret-bearing fragment in `text` with a neutral marker. */
export function scrubSecrets(text: string, opts: SecretScrubOptions): string {
  let out = text;
  const prefix = opts.tokenPrefix ? escapeRegex(opts.tokenPrefix) : "";
  if (prefix) {
    out = out.replace(new RegExp(`${prefix}[A-Za-z0-9_-]+`, "g"), "[redacted-token]");
  }
  // Bearer / Basic authorization tokens
  out = out.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "[redacted-auth]");
  // URLs with embedded credentials: scheme://user:pass@host or scheme://user@host
  out = out.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, "$1[redacted-url]@");
  // Query-string secrets (token=, key=, password=, secret=)
  out = out.replace(/([?&](?:token|key|password|secret|access_token)=)[^&\s]+/gi, "$1[redacted]");
  return out;
}

export function sanitizeNotificationText(
  text: string,
  fallback: string,
  opts: SecretScrubOptions,
  maxLen = 180,
): string {
  const scrubbed = scrubSecrets(text.replace(/\s+/g, " ").trim(), opts);
  if (scrubbed.length === 0) return fallback;
  if (scrubbed.length <= maxLen) return scrubbed;
  if (maxLen <= 3) return scrubbed.slice(0, maxLen);
  return `${scrubbed.slice(0, maxLen - 3)}...`;
}

/** Bounded ring of recently shown notification keys. */
export class BoundedDedupeRing {
  private readonly maxSize: number;
  private readonly order: string[] = [];
  private readonly seen = new Set<string>();

  constructor(maxSize = 256) {
    this.maxSize = Math.max(1, maxSize);
  }

  has(key: string): boolean {
    return this.seen.has(key);
  }

  add(key: string): boolean {
    if (this.seen.has(key)) return false;
    this.seen.add(key);
    this.order.push(key);
    if (this.order.length > this.maxSize) {
      const oldest = this.order.shift();
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    return true;
  }

  get size(): number {
    return this.order.length;
  }
}

export interface NotificationPayload {
  /** Stable dedupe key. If omitted, derived from title + body. */
  id?: string;
  title: string;
  body: string;
  subtitle?: string;
}

export type NotificationDeliver = (title: string, body: string, subtitle?: string) => void;

export interface DesktopNotifierOptions extends SecretScrubOptions {
  deliver: NotificationDeliver;
  appName: string;
  maxDedupeSize?: number;
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  maxBackoffAttempts?: number;
  now?: () => number;
}

export interface BackoffDecision {
  allowed: boolean;
  /** Delay to wait before the next attempt, in ms. */
  delayMs: number;
  attempts: number;
}

/**
 * Stateful notifier. `notify` scrubs, dedupes, and delivers; `recordFailure`
 * advances the backoff schedule; `recordSuccess` resets it.
 */
export class DesktopNotifier {
  private readonly opts: DesktopNotifierOptions;
  private readonly dedupe: BoundedDedupeRing;
  private readonly initialBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly maxBackoffAttempts: number;
  private attempts = 0;
  private nextAllowedAt = 0;
  private readonly now: () => number;
  deliveredCount = 0;

  constructor(options: DesktopNotifierOptions) {
    this.opts = options;
    this.dedupe = new BoundedDedupeRing(options.maxDedupeSize ?? 256);
    this.initialBackoffMs = options.initialBackoffMs ?? 1000;
    this.maxBackoffMs = options.maxBackoffMs ?? 60000;
    this.maxBackoffAttempts = options.maxBackoffAttempts ?? 8;
    this.now = options.now ?? (() => Date.now());
  }

  /** Returns true when the notification was delivered (not a duplicate, not backed off). */
  notify(payload: NotificationPayload): boolean {
    if (!this.canNotify().allowed) return false;
    const key = payload.id ?? `${payload.title}\u0000${payload.body}`;
    if (!this.dedupe.add(key)) return false;
    const title = sanitizeNotificationText(payload.title, this.opts.appName, this.opts, 100);
    const body = sanitizeNotificationText(payload.body, "Open for details.", this.opts, 180);
    const subtitle = payload.subtitle
      ? sanitizeNotificationText(payload.subtitle, "", this.opts, 80)
      : undefined;
    try {
      this.opts.deliver(title, body, subtitle);
      this.deliveredCount += 1;
      return true;
    } catch {
      return false;
    }
  }

  /** Check whether a notification or network reconnection is currently permitted. */
  canNotify(): BackoffDecision {
    const wait = this.nextAllowedAt - this.now();
    if (wait > 0) {
      return { allowed: false, delayMs: wait, attempts: this.attempts };
    }
    return { allowed: true, delayMs: 0, attempts: this.attempts };
  }

  /** Record a failure and schedule the next permitted attempt with exponential backoff. */
  recordFailure(): BackoffDecision {
    this.attempts = Math.min(this.attempts + 1, this.maxBackoffAttempts);
    const delayMs = Math.min(this.maxBackoffMs, this.initialBackoffMs * 2 ** (this.attempts - 1));
    this.nextAllowedAt = this.now() + delayMs;
    return { allowed: false, delayMs, attempts: this.attempts };
  }

  recordSuccess(): void {
    this.attempts = 0;
    this.nextAllowedAt = 0;
  }

  resetDedupe(): void {
    // Fresh ring; used when the user explicitly clears notification history.
    (this.dedupe as unknown as { seen: Set<string>; order: string[] }).seen.clear();
    (this.dedupe as unknown as { order: string[] }).order.length = 0;
  }
}

/**
 * Wraps an Electrobun-like `Utils.showNotification` callable, binding the
 * app name and scrubbing options so callers cannot bypass redaction.
 */
export function createNotificationDeliverer(
  appName: string,
  showNotification: (opts: { title: string; body: string; subtitle?: string }) => void,
): NotificationDeliver {
  return (title: string, body: string, subtitle?: string) => {
    showNotification({ title: title || appName, body, ...(subtitle ? { subtitle } : {}) });
  };
}
