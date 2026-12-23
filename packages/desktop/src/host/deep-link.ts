/**
 * Deep-link parser and window focus router.
 * Handles `<scheme>://connect?url=...` and `<scheme>://server?url=...` links.
 */

export interface ParsedDeepLink {
  scheme: string;
  action: string;
  params: Record<string, string>;
}

export interface DeepLinkRouterOptions {
  urlScheme: string;
  onConnect?: (serverUrl: string, raw: ParsedDeepLink) => void;
  onFocus?: (raw: ParsedDeepLink) => void;
  onUnknown?: (raw: ParsedDeepLink) => void;
  /** Bring the main window to the front; injected so this module has no native dep. */
  focusWindow?: () => void;
  /** Feed the app's own server connect logic; injectable for tests. */
  connectServer?: (serverUrl: string) => Promise<void> | void;
}

const ALLOWED_ACTIONS = new Set(["connect", "server", "focus", "open"]);

export function parseDeepLink(raw: string, expectedScheme: string): ParsedDeepLink | null {
  const trimmed = raw.trim();
  const schemeRe = new RegExp(`^${expectedScheme.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:\\/\\/`, "i");
  if (!schemeRe.test(trimmed)) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  const action = url.hostname.toLowerCase();
  if (!ALLOWED_ACTIONS.has(action)) return null;
  const params: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    params[key] = value;
  });
  return { scheme: expectedScheme, action, params };
}

/** Extract the `url` param from a connect/server deep-link after validation. */
export function extractConnectUrl(link: ParsedDeepLink): string | null {
  if (link.action !== "connect" && link.action !== "server") return null;
  const target = link.params.url;
  return target && target.trim() ? target.trim() : null;
}

/**
 * Process a raw deep-link string: parse, focus the window, and route to the
 * registered handler. Returns true if the link was handled.
 */
export async function routeDeepLink(raw: string, options: DeepLinkRouterOptions): Promise<boolean> {
  const parsed = parseDeepLink(raw, options.urlScheme);
  if (!parsed) return false;
  options.focusWindow?.();
  if (parsed.action === "connect" || parsed.action === "server") {
    const serverUrl = extractConnectUrl(parsed);
    if (serverUrl) {
      if (options.connectServer) await options.connectServer(serverUrl);
      options.onConnect?.(serverUrl, parsed);
      return true;
    }
    options.onUnknown?.(parsed);
    return false;
  }
  if (parsed.action === "focus" || parsed.action === "open") {
    options.onFocus?.(parsed);
    return true;
  }
  options.onUnknown?.(parsed);
  return false;
}
