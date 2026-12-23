/**
 * Release feed checker. Reads a small JSON feed (e.g. GitHub releases API or a
 * self-hosted release manifest) and compares the latest version with the
 * running app version. Network access is fully injectable for tests.
 */

export interface ReleaseFeedItem {
  version: string;
  notes?: string;
  url?: string;
  publishedAt?: string;
}

export interface UpdateCheckResult {
  updateAvailable: boolean;
  currentVersion: string;
  latestVersion: string | null;
  url?: string;
  notes?: string;
}

export interface UpdateCheckOptions {
  currentVersion: string;
  feedUrl: string;
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  timeoutMs?: number;
}

function parseSemver(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Returns true when `candidate` is a strictly higher semver than `current`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const a = parseSemver(candidate);
  const b = parseSemver(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i]! > b[i]!) return true;
    if (a[i]! < b[i]!) return false;
  }
  return false;
}

/** Normalize GitHub releases API or plain feed JSON into a ReleaseFeedItem. */
export function normalizeReleaseFeed(payload: unknown): ReleaseFeedItem | null {
  if (Array.isArray(payload)) {
    for (const item of payload) {
      const n = normalizeReleaseFeed(item);
      if (n) return n;
    }
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  const o = payload as Record<string, unknown>;
  const rawVersion =
    (typeof o.version === "string" && o.version) ||
    (typeof o.tag_name === "string" && o.tag_name) ||
    (typeof o.latestVersion === "string" && o.latestVersion) ||
    "";
  if (!rawVersion) return null;
  const version = rawVersion.replace(/^v/i, "");
  return {
    version,
    ...(typeof o.notes === "string" ? { notes: o.notes } : {}),
    ...(typeof o.body === "string" ? { notes: o.body } : {}),
    ...(typeof o.url === "string" ? { url: o.url } : {}),
    ...(typeof o.html_url === "string" ? { url: o.html_url } : {}),
    ...(typeof o.publishedAt === "string" ? { publishedAt: o.publishedAt } : {}),
    ...(typeof o.published_at === "string" ? { publishedAt: o.published_at } : {}),
  };
}

export async function checkForUpdate(options: UpdateCheckOptions): Promise<UpdateCheckResult> {
  const fetchFn = options.fetchImpl ?? ((input, init) => fetch(input, init));
  const timeoutMs = options.timeoutMs ?? 5000;
  let payload: unknown = null;
  try {
    const res = await fetchFn(options.feedUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.ok) payload = await res.json();
  } catch {
    payload = null;
  }
  const latest = normalizeReleaseFeed(payload);
  if (!latest) {
    return { updateAvailable: false, currentVersion: options.currentVersion, latestVersion: null };
  }
  const updateAvailable = isNewerVersion(latest.version, options.currentVersion);
  return {
    updateAvailable,
    currentVersion: options.currentVersion,
    latestVersion: latest.version,
    ...(latest.url ? { url: latest.url } : {}),
    ...(latest.notes ? { notes: latest.notes } : {}),
  };
}
