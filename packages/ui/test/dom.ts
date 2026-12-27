import { afterAll, jest } from "bun:test";
import { Window } from "happy-dom";

export function installDOM() {
  const win = new Window({ url: "http://localhost/" });
  const g = globalThis as unknown as Record<string, unknown>;

  /**
   * Every global this file writes, so it can put the environment back exactly as it
   * found it. Two details matter:
   *
   *  - Keys this environment never had are DELETED on restore, never set to
   *    undefined. A key left present counts as defined for `typeof x !== "undefined"`
   *    in other test files' module scope.
   *  - `window` and `document` go up LAST and come down FIRST.
   *
   * `@ui-sdk/core` caches `isBrowser = typeof window !== "undefined" && typeof
   * document !== "undefined"` when it is first imported. `bun test` evaluates every
   * test module in one process, so a half-installed DOM (window + document present,
   * `HTMLElement` not yet attached) makes `isBrowser` true for every later file and
   * leaves `platform.js` reading `HTMLElement.prototype` with no `HTMLElement`.
   * Installing the whole DOM before exposing it, and removing the window first,
   * keeps any window where `isBrowser` is true one where `HTMLElement` exists.
   */
  const DOM_KEYS = [
    "navigator", "matchMedia", "HTMLElement", "Element", "Node", "Event", "KeyboardEvent",
    "MouseEvent", "requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle",
    "MutationObserver", "customElements",
  ] as const;
  const EXTRA_DOM_KEYS = [
    "ShadowRoot", "DocumentFragment", "Text", "Comment", "HTMLSlotElement",
    "HTMLInputElement", "HTMLTextAreaElement", "HTMLButtonElement", "HTMLAnchorElement",
    "SVGElement", "CSSStyleSheet", "DOMRect", "Range", "Selection", "FocusEvent", "InputEvent",
    "MessageChannel", "queueMicrotask", "IntersectionObserver", "ResizeObserver",
  ] as const;

  const saved: Record<string, unknown> = {};
  const added: string[] = [];
  const saveKey = (key: string): void => {
    if (Object.prototype.hasOwnProperty.call(saved, key)) return;
    saved[key] = g[key];
    if (!Object.prototype.hasOwnProperty.call(g, key)) added.push(key);
  };

  for (const key of DOM_KEYS) saveKey(key);
  for (const key of DOM_KEYS) {
    if (key === "navigator") g[key] = win.navigator;
    else if (key === "matchMedia") g[key] = (win as unknown as { matchMedia: (q: string) => unknown }).matchMedia.bind(win);
    else g[key] = (win as unknown as Record<string, unknown>)[key];
  }
  for (const name of EXTRA_DOM_KEYS) {
    if ((win as unknown as Record<string, unknown>)[name] === undefined) continue;
    saveKey(name);
    g[name] = (win as unknown as Record<string, unknown>)[name];
  }
  // The complete DOM is attached before `window` exists in the global scope.
  saveKey("window");
  saveKey("document");
  g.document = win.document;
  g.window = win;
  saveKey("IS_REACT_ACT_ENVIRONMENT");
  g.IS_REACT_ACT_ENVIRONMENT = true;

  afterAll(() => {
    // The window goes first so no later module scope sees a DOM without the
    // constructors that belong to it.
    const order = ["window", "document", ...Object.keys(saved).filter((key) => key !== "window" && key !== "document")];
    for (const key of order) {
      if (added.includes(key)) delete g[key];
      else g[key] = saved[key];
    }
    // A later SSR test must not inherit the popup library's cached browser detection.
    // On Bun versions without resetModules, the test script runs each DOM file separately.
    if (typeof (jest as { resetModules?: () => void }).resetModules === "function") {
      jest.resetModules();
    }
  });
  return win;
}
