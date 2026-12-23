import { join } from "node:path";
import {
  ensurePrivateDir,
  readPrivateFileIfExists,
  writePrivateFileAtomic,
} from "./fsprivate.js";
import { resolveStateDir, type CompanionDesktopConfig } from "./config.js";

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

export interface DesktopSettings {
  schemaVersion: 1;
  windowBounds?: WindowBounds;
  trayEnabled?: boolean;
  launchAtLogin?: boolean;
  notificationsEnabled?: boolean;
  theme?: "system" | "dark" | "light";
  lastServerUrl?: string;
  confirmedLanHosts?: string[];
  acknowledgedLanHttp?: boolean;
  [key: string]: unknown;
}

export function defaultDesktopSettings(): DesktopSettings {
  return { schemaVersion: 1, trayEnabled: true, notificationsEnabled: true, theme: "system" };
}

export function settingsFilePath(stateDir: string): string {
  return join(stateDir, "settings.json");
}

export function stateFilePath(stateDir: string): string {
  return join(stateDir, "state.json");
}

/**
 * Load the persisted desktop settings.
 * Primary state dir wins; each legacy dir in declaration order is a zero-loss fallback.
 */
export function loadSettings(
  stateDir: string,
  legacyStateDirs: string[] = [],
): DesktopSettings {
  const candidates = [stateDir, ...legacyStateDirs];
  for (const dir of candidates) {
    const path = settingsFilePath(dir);
    try {
      const raw = readPrivateFileIfExists(path);
      if (raw === null) continue;
      const parsed = JSON.parse(raw) as Partial<DesktopSettings>;
      if (parsed && typeof parsed === "object") {
        return sanitizeSettings(parsed);
      }
    } catch {
      // Corrupt or inaccessible files fall through to the next candidate.
    }
  }
  return defaultDesktopSettings();
}

function sanitizeSettings(input: Partial<DesktopSettings>): DesktopSettings {
  const out: DesktopSettings = { ...defaultDesktopSettings(), ...input, schemaVersion: 1 };
  if (out.windowBounds) {
    const b = out.windowBounds;
    const width = Number(b.width);
    const height = Number(b.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 320 || height < 240) {
      delete out.windowBounds;
    } else {
      out.windowBounds = {
        width: Math.round(width),
        height: Math.round(height),
        ...(Number.isFinite(b.x) ? { x: Math.round(Number(b.x)) } : {}),
        ...(Number.isFinite(b.y) ? { y: Math.round(Number(b.y)) } : {}),
      };
    }
  }
  if (out.confirmedLanHosts && !Array.isArray(out.confirmedLanHosts)) {
    delete out.confirmedLanHosts;
  }
  return out;
}

export function saveSettings(stateDir: string, settings: DesktopSettings): void {
  ensurePrivateDir(stateDir);
  const payload = JSON.stringify({ ...settings, schemaVersion: 1 }, null, 2);
  writePrivateFileAtomic(settingsFilePath(stateDir), `${payload}\n`);
}

/** Convenience loader bound to a desktop config, including legacy dir fallbacks. */
export function loadSettingsForConfig(
  config: Pick<CompanionDesktopConfig, "stateDirName" | "legacyStateDirNames">,
  platform: NodeJS.Platform = process.platform,
  home?: string,
): DesktopSettings {
  const primary = resolveStateDir(config, platform, home);
  const legacy = (config.legacyStateDirNames ?? []).map((name) =>
    resolveStateDir({ stateDirName: name }, platform, home),
  );
  return loadSettings(primary, legacy);
}

/** Merge a partial update into persisted settings and write atomically. */
export function updateSettings(
  stateDir: string,
  patch: Partial<DesktopSettings>,
  legacyStateDirs: string[] = [],
): DesktopSettings {
  const current = loadSettings(stateDir, legacyStateDirs);
  const next: DesktopSettings = { ...current, ...patch, schemaVersion: 1 };
  saveSettings(stateDir, next);
  return next;
}
