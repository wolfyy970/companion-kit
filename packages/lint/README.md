# @companion/lint

Deterministic design-token, icon, Pro-boundary, transport-boundary, hygiene and kit gate for
Companion Kit repositories. Runs identically under Bun and Node >= 20.19 (compiled ESM,
no runtime dependencies).

## Usage

```bash
companion-lint --config companion-lint.config.json .
# or
node packages/lint/dist/cli.js --config companion-lint.config.json .
```

Exit code `0` means clean; `1` means violations were found or the config was invalid.

| Flag | Meaning |
|---|---|
| `--config <path>` | Path to `companion-lint.config.json` (relative to cwd or the root) |
| `--root <path>` | Repository root to scan (alias for the positional root) |
| `--json` | Machine-readable JSON report on stdout |
| `--quiet`, `-q` | Suppress the clean summary line |
| `--help`, `-h` | Show usage |
| `--version`, `-v` | Print the package version |

## Programmatic API

```ts
import { lintCompanionRepo, formatReport } from "@companion/lint";

const result = lintCompanionRepo({ root: process.cwd(), configPath: "companion-lint.config.json" });
if (result.violations.length > 0) {
  console.error(formatReport(result));
  process.exitCode = 1;
}
```

`LintResult` carries `root`, `violations`, per-rule `counts`, `filesScanned` and
`durationMs`. Each `LintViolation` has `rule`, `code`, `file`, `line`, `column`,
`message` and `snippet`.

## Rule groups

### `tokens`
- Fails on raw hex, `rgb()`, `rgba()`, `hsl()`, `oklch()` (and `oklab()`, `hwb()`) literals
  outside `allowedTokenFiles` (default `tokens.css`) and `.icon` vector assets.
- Fails on `--color-status-*` / `--ck-status-*` used as `background` / `background-color`
  (and the Tailwind arbitrary `bg-[var(...)]` form).
- Fails on `box-shadow` values other than `var(--shadow-modal)` or `none`.
- Fails on a color for every bare `button` or `a` in some place, such as `.page button { color: inherit }`: it is stronger than one class, so it takes the color from the kit's own buttons there. Give yours a class, or write `:where(.page) button`. A real exception says why: `companion-lint-allow tag-color: the reason`.

### `icons`
- Fails on `lucide-react` (and `lucide-react-native`, `lucide`) imports.
- Enforces `@hugeicons/core-free-icons` for UI icons.

### `pro-boundary`
- `AppShell` imported by name from `@companion/ui` is the native replacement and passes.
- Fails if a commercial Pro component (`app-shell`, `command-menu`, `kanban`,
  `setup-guide` by default) appears as a vendored file path, an import/re-export, a
  component identifier, a string literal, or a committed registry JSON entry.
- `allowedProPaths` exempts canonical native replacement paths (for example
  `packages/ui/src/shell/AppShell.tsx`): the file keeps its name, and relative imports
  that resolve exactly to that module are exempt from the import and string checks.

### `transport-boundary`
- Fails if files under the configured `uiRoots` (default `packages/ui/src`) import
  `electrobun` or invoke the global `fetch(`.

### `hygiene`
- Fails on configurable `bannedLiterals` (case-insensitive substrings) and `bannedWords`
  (whole-word, case-insensitive).
- Fails on personal home paths (`/Users/<name>`, `/home/<name>`, `C:\Users\<name>`).
- Fails on Unicode em dash (U+2014) and en dash (U+2013) anywhere in code, tests or docs.

### `kit`
An app takes the kit as it is. The kit itself turns this rule off.
- `kit-class`: fails on a style for the kit's own classes (`.ck-...`), in a stylesheet, a Tailwind
  variant or a string.
- `kit-token`: fails on setting one of the kit's tokens (`--ck-...`, `--rail-width`,
  `--inspector-width`, `--titlebar-height`), in a stylesheet, a style object, a Tailwind class or
  through `setProperty`. Reading them is fine. A rule is one finding, however many it sets.
- `own-settings`: fails on a place called Settings or Preferences, or with the id `settings`. The
  shell adds Settings itself.
- `kit-version`: fails if a `package.json` asks for another release of `@companion/ui`,
  `@companion/desktop` or `@companion/lint` than this check is from. They are released together,
  so one of them is older than it should be. That a newer release exists can't be known here
  without a network. `ignorePaths` doesn't hide a `package.json` from this.

A real exception says why, on the same line or in a comment just above it:

```css
/* companion-lint-allow kit-class: this page is printed, and paper has no sidebar */
```

For `kit-token` one reason stands for the whole rule, inside its braces above the first token:

```css
:root {
  /* companion-lint-allow kit-token: a website with a brand of its own, and the kit's parts in it */
  --ck-canvas: var(--brand-canvas);
  --ck-ink: var(--brand-ink);
}
```

In a `package.json`: `"//": "companion-lint-allow kit-version: the reason"`. Without a reason it
doesn't count.

## Configuration

See the root `companion-lint.config.json` in `companion-kit` for a complete example. All
fields are optional:

| Field | Default | Notes |
|---|---|---|
| `rules` | all `true` | Per-rule toggle map |
| `allowedTokenFiles` | `["tokens.css"]` | Suffix or basename match |
| `ignoreColorFiles` | `[]` | Exempt from color literal checks |
| `allowedIconFiles` | `[]` | Exempt from the icon rule |
| `ignorePaths` | config file, lockfiles | Globs / prefixes never scanned |
| `proComponents` | `["app-shell", "command-menu", "kanban", "setup-guide"]` | Pro boundary |
| `allowedProPaths` | `[]` | Canonical native replacement paths |
| `uiRoots` | `["packages/ui/src"]` | Transport-agnostic roots |
| `forbiddenTransportPackages` | `["electrobun"]` | Inside `uiRoots` |
| `forbiddenTransportGlobals` | `["fetch"]` | Inside `uiRoots` |
| `bannedLiterals` | `[]` | Case-insensitive substrings |
| `bannedWords` | `[]` | Whole-word, case-insensitive |
| `excludePaths` | alias for `ignorePaths` | |
