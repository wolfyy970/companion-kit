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

  it("AppShell renders a switcher button with saved connections, closed, without window", () => {
    const html = renderToStaticMarkup(
      <AppShell
        brand={{ name: "Kit", mark: null }}
        places={[{ id: "overview", label: "Overview", icon: DashboardSquare01Icon }]}
        activeId="overview"
        onSelect={() => undefined}
        connection={{
          state: "live",
          serverLabel: "attic",
          saved: [
            { id: "http://attic.local:4400", name: "attic", address: "attic.local", kind: "server" },
            { id: "mac", name: "This Mac", kind: "way" },
          ],
          onSwitch: () => undefined,
          onChangeServer: () => undefined,
        }}
      >
        <p>Body</p>
      </AppShell>,
    );
    expect(html).toContain("ck-rail__switcher");
    expect(html).toContain('ck-switcher__current">attic<');
    expect(html).toContain("ck-switcher__button");
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("Kit: attic. Switch connection");
    // Closed: no menu, no list of saved connections in the page.
    expect(html).not.toContain('role="menu"');
    expect(renderToStaticMarkup(
      <AppShell
        brand={{ name: "Kit", mark: null }}
        places={[{ id: "overview", label: "Overview", icon: DashboardSquare01Icon }]}
        activeId="overview"
        onSelect={() => undefined}
        connection={{ state: "live", serverLabel: "attic", saved: [], onSwitch: () => undefined }}
      >
        <p>Body</p>
      </AppShell>,
    )).not.toContain("ck-switcher");
  });

  it("PreviewHarness renders cleanly without window and defaults to the populated scenario", () => {
    const html = renderToStaticMarkup(<PreviewHarness />);
    expect(html).toContain("ck-preview");
    expect(html).toContain('ck-switcher__current">Storefront<');
    expect(html).not.toContain("Add a project…");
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
