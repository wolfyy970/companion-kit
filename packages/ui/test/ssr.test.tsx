import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppShell } from "../src/shell/AppShell";
import { PREVIEW_SCENARIOS, PreviewHarness } from "../src/preview/PreviewHarness";
import { DashboardSquare01Icon } from "@hugeicons/core-free-icons";

/**
 * SSR / hydration safety. These run with `window` undefined (bun test has no DOM),
 * so any component that reads `window` or `matchMedia` during render throws here.
 */

const shell = () => (
  <AppShell brand={{ name: "Kit", mark: null }} places={[{ id: "overview", label: "Overview", icon: DashboardSquare01Icon }]} activeId="overview" onSelect={() => undefined} connection={{ state: "live" }}>
    <p>Body</p>
  </AppShell>
);

describe("SSR safety (no window during render)", () => {
  it("window is undefined in this environment", () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe("undefined");
  });

  it("AppShell renders the wide layout, the same each time", () => {
    const html = renderToStaticMarkup(shell());
    expect(html).toContain("Overview");
    expect(html).not.toContain("Open navigation");
    expect(renderToStaticMarkup(shell())).toBe(html);
  });

  it("PreviewHarness renders cleanly without window and defaults to the populated scenario", () => {
    const html = renderToStaticMarkup(<PreviewHarness />);
    expect(html).toContain("ck-preview");
    expect(html).toContain('data-scenario="populated"');
    expect(html).toContain('data-viewport="desktop"');
  });

  it("PreviewHarness renders every scenario deterministically without window", () => {
    for (const state of PREVIEW_SCENARIOS) {
      const first = renderToStaticMarkup(<PreviewHarness scenario={state} />);
      expect(first).toContain(`data-scenario="${state}"`);
      expect(renderToStaticMarkup(<PreviewHarness scenario={state} />)).toBe(first);
    }
  });
});
