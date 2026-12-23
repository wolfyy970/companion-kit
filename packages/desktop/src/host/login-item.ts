import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { loginAgentFilename, resolveInstalledAppPath } from "./config.js";

export interface LoginAgentPaths {
  agentPath: string;
  installedAppPath: string;
}

export function defaultLoginAgentPaths(
  config: { appId: string; appName: string; installedAppPath?: string },
  home: string = homedir(),
): LoginAgentPaths {
  return {
    agentPath: join(home, "Library", "LaunchAgents", loginAgentFilename(config)),
    installedAppPath: resolveInstalledAppPath(config),
  };
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * LaunchAgent that opens the installed app at login via `open -g -b <bundle id>`.
 * RunAtLoad with no KeepAlive: fires once per login and never restarts the app.
 */
export function buildLoginAgentPlist(bundleId: string): string {
  const label = loginAgentFilename({ appId: bundleId }).replace(/\.plist$/, "");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>${xmlEscape(label)}</string>
	<key>ProgramArguments</key>
	<array>
		<string>/usr/bin/open</string>
		<string>-g</string>
		<string>-b</string>
		<string>${xmlEscape(bundleId)}</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>ProcessType</key>
	<string>Interactive</string>
</dict>
</plist>
`;
}

export interface LoginItemOptions {
  agentPath: string;
  installedAppPath: string;
  bundleId: string;
  platform?: NodeJS.Platform;
  /** The path this running copy lives at; anything but the installed app is refused. */
  runningAppPath?: string;
  /** Run a copy from a directory other than /Applications (tests, dev builds). */
  allowUninstalled?: boolean;
  exists?: (path: string) => boolean;
}

/** "Open at login" switch backed by one user LaunchAgent plist. */
export class LoginItem {
  readonly agentPath: string;
  readonly installedAppPath: string;
  private readonly bundleId: string;
  private readonly platform: NodeJS.Platform;
  private readonly allowUninstalled: boolean;
  private readonly runningAppPath?: string;
  private readonly exists: (path: string) => boolean;

  constructor(options: LoginItemOptions) {
    this.agentPath = options.agentPath;
    this.installedAppPath = options.installedAppPath;
    this.bundleId = options.bundleId;
    this.platform = options.platform ?? process.platform;
    this.allowUninstalled = options.allowUninstalled ?? false;
    this.runningAppPath = options.runningAppPath;
    this.exists = options.exists ?? existsSync;
  }

  supported(): boolean {
    if (this.platform !== "darwin") return false;
    if (this.allowUninstalled) return true;
    if (this.runningAppPath !== undefined && this.runningAppPath !== this.installedAppPath) return false;
    return this.exists(this.installedAppPath);
  }

  enabled(): boolean {
    return existsSync(this.agentPath);
  }

  async setEnabled(on: boolean): Promise<boolean> {
    if (on) {
      if (!this.supported()) return false;
      mkdirSync(dirname(this.agentPath), { recursive: true });
      writeFileSync(this.agentPath, buildLoginAgentPlist(this.bundleId), { mode: 0o644 });
      return true;
    }
    if (existsSync(this.agentPath)) unlinkSync(this.agentPath);
    return false;
  }
}
