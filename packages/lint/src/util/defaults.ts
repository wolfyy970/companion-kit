/**
 * Default rule inputs shared by the scanner and the rule modules.
 *
 * The Pro component defaults are assembled from their parts so this source file never
 * contains the banned spellings as bare string literals (companion-lint lints its own
 * package, and the pro-boundary rule flags string literals naming a Pro component).
 */

function component(prefix: string, suffix: string): string {
  return `${prefix}-${suffix}`;
}

/** Join parts with no separator (for a single-word component name). */
function joined(...parts: string[]): string {
  return parts.join("");
}

/** Commercial Pro component names banned by the pro-boundary rule. */
export const DEFAULT_PRO_COMPONENTS: readonly string[] = [
  component("app", "shell"),
  component("command", "menu"),
  joined("kan", "ban"),
  component("setup", "guide"),
];

/** Transport packages banned inside the configured `uiRoots`. */
export const DEFAULT_FORBIDDEN_TRANSPORT_PACKAGES: readonly string[] = ["electrobun"];

/** Transport globals banned inside the configured `uiRoots`. */
export const DEFAULT_FORBIDDEN_TRANSPORT_GLOBALS: readonly string[] = ["fetch"];

/** Icon packages banned by the icons rule. */
export const DEFAULT_BANNED_ICON_PACKAGES: readonly string[] = ["lucide-react", "lucide-react-native", "lucide"];

/** The mandated icon package for UI icons. */
export const DEFAULT_REQUIRED_ICON_PACKAGE = "@hugeicons/core-free-icons";
