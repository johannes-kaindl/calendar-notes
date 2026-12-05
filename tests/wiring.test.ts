// Verdrahtung der Plugin-Hülle: die Klasse ruft die App, und die styles.css ist die erzeugte Fassung der vendorten CSS-Konstante. Die Fachtests laufen in obsidian-kit (`tests/apps/calendar-notes/`).
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import CalendarNotesPlugin from "../src/main";
import * as app from "../src/vendor/kit-app/calendar-notes/index";
import { buildStyles } from "../scripts/build-styles.mjs";

vi.mock("../src/vendor/kit-app/calendar-notes/index", async (original) => ({ ...(await original<typeof app>()), mountCalendarNotes: vi.fn() }));

describe("Plugin-Hülle", () => {
  it("onload ruft mountCalendarNotes mit dem Plugin", async () => {
    const plugin = Object.create(CalendarNotesPlugin.prototype) as CalendarNotesPlugin;
    await plugin.onload();
    expect(app.mountCalendarNotes).toHaveBeenCalledWith(plugin);
  });
});

describe("styles.css", () => {
  const css = readFileSync("styles.css", "utf8");
  it("ist die erzeugte Fassung (nach jedem Neu-Vendoring: npm run styles)", () => {
    expect(css).toBe(buildStyles());
  });
});
