import { describe, expect, it } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AppShell } from "../src/shell/AppShell";
import { PreviewHarness } from "../src/preview/PreviewHarness";
import { Icon } from "../src/primitives/Icon";
import { DashboardSquare01Icon } from "@hugeicons/core-free-icons";

/**
 * SSR / hydration safety. These run with `window` undefined (bun test has no DOM),
 * so any component that reads `window` or `matchMedia` during render throws here.
 */

const groups = [
  {
    id: "views",
    heading: "Views",
    collapsible: true,
    count: 1,
    items: [{ id: "overview", label: "Overview", icon: <Icon icon={DashboardSquare01Icon} />, shortcutIndex: 1 }],
  },
];

function shell(extra: Partial<Parameters<typeof AppShell>[0]> = {}) {
  return (
    <AppShell
      brand={{ name: "Kit", mark: <Icon icon={DashboardSquare01Icon} size={14} /> }}
      groups={groups}
      activeId="overview"
      onSelect={() => undefined}
      connection={{ state: "live", serverLabel: "local.example:4400", onOpenSettings: () => undefined }}
      {...extra}
    >
      <p>Body</p>
    </AppShell>
  );
}

describe("SSR safety (no window during render)", () => {
  it("window is undefined in this environment", () => {
    expect(typeof (globalThis as { window?: unknown }).window).toBe("undefined");
  });

  it("AppShell renders deterministically with the desktop rail, never touching matchMedia", () => {
    const merged = renderToStaticMarkup(shell());
    // Initial render is always the desktop layout (useIsMobile starts false and syncs in an effect).
    expect(merged).toContain('class="ck-shell"');
    expect(merged).toContain('class="ck-rail"');
    expect(merged).not.toContain("ck-topbar");
    expect(merged).not.toContain('data-mobile="true"');
    // Two renders are byte-identical: no per-render viewport probe.
    expect(renderToStaticMarkup(shell())).toBe(merged);
  });

  it("AppShell forceMobile renders the mobile top bar and drawer markup during SSR", () => {
    const html = renderToStaticMarkup(shell({ forceMobile: true }));
    expect(html).toContain('data-mobile="true"');
    expect(html).toContain("ck-topbar");
    expect(html).not.toContain('class="ck-rail"');
  });

  it("PreviewHarness renders cleanly without window and defaults to the populated scenario", () => {
    const html = renderToStaticMarkup(<PreviewHarness />);
    expect(html).toContain("ck-preview");
    expect(html).toContain('data-scenario="populated"');
    expect(html).toContain('data-viewport="desktop"');
    // The initial scenario does not depend on window.location.search.
    expect(html).not.toContain("ck-topbar");
  });

  it("PreviewHarness renders every scenario deterministically without window", () => {
    for (const state of ["populated", "empty", "loading", "offline", "auth", "error", "conversation", "settings"] as const) {
      const first = renderToStaticMarkup(<PreviewHarness scenario={state} />);
      expect(first).toContain(`data-scenario="${state}"`);
      expect(renderToStaticMarkup(<PreviewHarness scenario={state} />)).toBe(first);
    }
  });
});
