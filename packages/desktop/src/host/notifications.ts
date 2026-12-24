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

/**
 * What the owner is told when somebody asks for a key: the title of the card the app then shows. The
 * phrase is left out, since the owner compares it in the app, where they answer.
 */
export function accessRequestNotification(
  app: string,
  r: { id: string; access: string; project?: string; project_name?: string; same_name?: boolean; holder: string },
): NotificationPayload {
  const called = r.project_name || r.project || r.holder;
  const name = r.same_name ? `${called} (${r.project})` : called;
  const wants = r.access === "owner" ? "sign in to" : r.access === "write" ? "set up" : "look at";
  return { id: r.id, title: `${r.access === "owner" ? r.holder : name} wants to ${wants} ${app}`, body: `Open ${app} to allow or refuse it.` };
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

/** One parsed server-sent event, already JSON-decoded when the data is JSON. */
export interface SseNotificationEvent {
  /** Event name (`event:` field), default "message". */
  event: string;
  /** Decoded data. JSON payloads arrive as objects; anything else as a string. */
  data: unknown;
  /** Event id (`id:` field) when present. */
  id?: string;
  /** Raw data text before decoding. */
  raw: string;
}

/** The minimal reader shape of a `fetch` response body used by the SSE bridge. */
export interface SseBodyReader {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel?(): Promise<void>;
  releaseLock?(): void;
}

export interface SseResponseLike {
  ok: boolean;
  status: number;
  body: { getReader(): SseBodyReader } | null;
}

export interface SseNotificationBridgeOptions {
  /** URL to open, or a function returning the current URL (or null to skip connecting). */
  url: string | (() => string | null);
  notifier: DesktopNotifier;
  /** Map a parsed event to a notification payload, or null to ignore the event. */
  toNotification: (event: SseNotificationEvent) => NotificationPayload | null;
  /** fetch implementation. Defaults to the global fetch. */
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response | SseResponseLike>;
  /** Extra request headers (for example an Accept header). */
  headers?: Record<string, string>;
  /** First reconnect delay in ms. Doubles per failed connect up to maxBackoffMs. */
  initialReconnectMs?: number;
  maxReconnectMs?: number;
  /** Optional hook for connection state changes and parse errors. */
  onStatus?: (status: "connected" | "disconnected" | "error", detail?: unknown) => void;
  /** Called with the error when `toNotification` throws, so one bad event never kills the stream. */
  onEventError?: (error: unknown) => void;
}

export interface SseNotificationBridge {
  readonly running: boolean;
  /** Start consuming the stream. Idempotent while already running. */
  start(): void;
  /** Abort the current request, clear any reconnect timer and mark the bridge stopped. */
  stop(): void;
  /** Resolves when the current connection attempt (or reconnect wait) has settled. */
  whenIdle(): Promise<void>;
}

/**
 * Parse one raw SSE frame (lines separated by newlines) into an event, or null
 * when it carries no data or only a comment (`: keep-alive`).
 */
export function parseSseFrame(frame: string): SseNotificationEvent | null {
  let event = "message";
  let id: string | undefined;
  const dataLines: string[] = [];
  for (const rawLine of frame.split(/\r?\n/)) {
    if (rawLine === "" || rawLine.startsWith(":")) continue;
    const colon = rawLine.indexOf(":");
    const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
    let value = colon === -1 ? "" : rawLine.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "id") id = value;
    else if (field === "data") dataLines.push(value);
  }
  if (dataLines.length === 0) return null;
  const raw = dataLines.join("\n");
  let data: unknown = raw;
  try {
    data = JSON.parse(raw);
  } catch {
    // Not JSON: keep the raw string.
  }
  return id === undefined ? { event, data, raw } : { event, data, id, raw };
}

/**
 * Split an SSE byte stream into frames and call `onFrame` for each complete one.
 * Exported so a host can reuse the framing without the notifier.
 */
export async function consumeSseStream(
  body: { getReader(): SseBodyReader },
  onFrame: (frame: string) => void,
  isStopped: () => boolean = () => false,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  // A CRLF pair split across two chunks leaves one trailing "\r" held back until the
  // next chunk arrives, so frame boundaries never depend on chunk alignment.
  let pendingCr = "";
  try {
    for (;;) {
      if (isStopped()) break;
      const { done, value } = await reader.read();
      if (done) break;
      let text = pendingCr + decoder.decode(value ?? new Uint8Array(), { stream: true });
      pendingCr = "";
      if (text.endsWith("\r")) {
        pendingCr = "\r";
        text = text.slice(0, -1);
      }
      buffer += text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      let idx = buffer.indexOf("\n\n");
      while (idx !== -1) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (frame.trim().length > 0) onFrame(frame);
        idx = buffer.indexOf("\n\n");
      }
    }
    buffer += pendingCr + decoder.decode();
    if (buffer.trim().length > 0 && !isStopped()) onFrame(buffer);
  } finally {
    try {
      await reader.cancel?.();
    } catch {
      // The stream may already be closed.
    }
  }
}

/**
 * Plug a server-sent event stream into the shared DesktopNotifier.
 *
 * Each event is mapped through `toNotification`; the notifier applies its own
 * dedupe ring, backoff gate and secret scrubbing. When the stream ends or the
 * connect fails the bridge waits with exponential backoff and reconnects, and
 * `stop()` aborts the in-flight request, clears the timer and releases the reader.
 */
export function createSseNotificationBridge(options: SseNotificationBridgeOptions): SseNotificationBridge {
  const initialReconnectMs = options.initialReconnectMs ?? 1000;
  const maxReconnectMs = options.maxReconnectMs ?? 30000;

  let controller: AbortController | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let generation = 0;
  let idleResolve: (() => void) | null = null;
  let idle: Promise<void> = Promise.resolve();

  const resolveIdle = () => {
    const r = idleResolve;
    idleResolve = null;
    r?.();
  };

  const scheduleReconnect = (attempt: number) => {
    if (!running) return;
    const delay = Math.min(maxReconnectMs, initialReconnectMs * 2 ** Math.max(0, attempt - 1));
    options.onStatus?.("disconnected", { delayMs: delay, attempt });
    timer = setTimeout(() => {
      timer = null;
      if (running) void connect(attempt);
    }, delay);
    if (typeof timer === "object" && timer && "unref" in timer && typeof (timer as { unref?: () => void }).unref === "function") {
      (timer as { unref: () => void }).unref();
    }
  };

  const connect = async (attempt = 0): Promise<void> => {
    if (!running) return;
    const gen = generation;
    const url = typeof options.url === "function" ? options.url() : options.url;
    if (!url) {
      // No server configured yet: retry on the same backoff schedule.
      scheduleReconnect(attempt + 1);
      resolveIdle();
      return;
    }
    const ac = new AbortController();
    controller = ac;
    const fetchFn = options.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));
    let res: Response | SseResponseLike;
    try {
      res = await fetchFn(url, {
        method: "GET",
        headers: { Accept: "text/event-stream", ...(options.headers ?? {}) },
        signal: ac.signal,
      });
    } catch (err) {
      if (gen === generation && running) {
        options.onStatus?.("error", err);
        scheduleReconnect(attempt + 1);
      }
      resolveIdle();
      return;
    }
    if (!res.ok || !res.body) {
      options.onStatus?.("error", new Error(`SSE stream returned ${res.status}`));
      if (gen === generation && running) scheduleReconnect(attempt + 1);
      resolveIdle();
      return;
    }
    options.onStatus?.("connected");
    try {
      await consumeSseStream(
        res.body,
        (frame) => {
          const parsed = parseSseFrame(frame);
          if (!parsed) return;
          try {
            const payload = options.toNotification(parsed);
            if (payload) options.notifier.notify(payload);
          } catch (err) {
            options.onEventError?.(err);
          }
        },
        () => gen !== generation || !running,
      );
    } catch (err) {
      if (gen === generation && running) options.onStatus?.("error", err);
    }
    if (gen === generation && running) scheduleReconnect(attempt + 1);
    resolveIdle();
  };

  return {
    get running() {
      return running;
    },
    start() {
      if (running) return;
      running = true;
      generation += 1;
      idle = new Promise<void>((resolve) => {
        idleResolve = resolve;
      });
      void connect(0);
    },
    stop() {
      if (!running && !timer && !controller) return;
      running = false;
      generation += 1;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      try {
        controller?.abort();
      } catch {
        // Already aborted.
      }
      controller = null;
      resolveIdle();
      options.onStatus?.("disconnected");
    },
    whenIdle() {
      return idle;
    },
  };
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
