// The plugin's commands at the Obsidian CLI, wired through the real `onload` against the kit mock (`runCli` stands in for
// the CLI). Accounts, servers and items are invented; the sync state lies in an in-memory adapter.
import { describe, expect, it, vi } from "vitest";
import type { App } from "obsidian";
import CalendarNotesPlugin from "../../src/main";
import { profileJson, defaultContactProfile, defaultEventProfile } from "../../src/core/mirror/profile";
import { DEFAULT_SYNC, type PluginSettings } from "../../src/core/settings";
import { emptyState, type CollectionState } from "../../src/core/state/collection-state";
import { validateCliEnvelope, validateCliStatus } from "../../src/vendor/code-kit/cli-contract";
import { registerCliActions } from "../../src/vendor/kit-obsidian/cli-actions";
import { calendarCliActions } from "../../src/obsidian/cli";
import { Plugin, makeFakeApp, runCli } from "../vendor/kit/obsidian-mock";

const COMMANDS = ["calendar-notes:status", "calendar-notes:events", "calendar-notes:contacts", "calendar-notes:profile-export"];
const MANIFEST = { id: "calendar-notes", name: "Calendar and Contact Notes", version: "9.9.9", dir: ".obsidian/plugins/calendar-notes" };

const ics = (uid: string, start: string, summary: string): string =>
  `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//test//EN\r\nBEGIN:VEVENT\r\nUID:${uid}\r\nDTSTART:${start}\r\nSUMMARY:${summary}\r\nDESCRIPTION:private words\r\nEND:VEVENT\r\nEND:VCALENDAR`;
const vcard = (uid: string, name: string, mail: string): string =>
  `BEGIN:VCARD\r\nVERSION:4.0\r\nUID:${uid}\r\nFN:${name}\r\nEMAIL:${mail}\r\nORG:Example Works\r\nTEL:+49 000 111\r\nNOTE:private words\r\nEND:VCARD\r\n`;

function stateWith(source: string, raws: Record<string, string>): CollectionState {
  const s = emptyState(source);
  for (const [uid, raw] of Object.entries(raws)) {
    s.objects[`/${uid}`] = { uid, etag: "1", raw, history: [], notes: { "": { path: `Mirror/${uid}.md`, written: {}, hash: "h" } } };
  }
  return s;
}

const SETTINGS: PluginSettings = {
  version: 1,
  language: "en",
  accounts: [{ id: "acc1", name: "ACCOUNTNAME", baseUrl: "https://dav.invalid.example/", username: "USERNAME", secretId: "SECRETID" }],
  collections: [
    { id: "col-cal", accountId: "acc1", href: "https://dav.invalid.example/cal/", kind: "calendar", displayName: "DISPLAYNAME", enabled: true, profileId: "default-event", readOnly: false },
    { id: "col-book", accountId: "acc1", href: "https://dav.invalid.example/book/", kind: "addressbook", displayName: "DISPLAYNAME", enabled: true, profileId: "default-contact", readOnly: false },
    { id: "col-off", accountId: "acc1", href: "https://dav.invalid.example/off/", kind: "calendar", displayName: "DISPLAYNAME", enabled: false, profileId: "default-event", readOnly: false },
  ],
  profiles: [defaultContactProfile(), defaultEventProfile()],
  sync: { ...DEFAULT_SYNC, intervalMinutes: 0, mobileIntervalMinutes: 0 },
};

const CAL_STATE: CollectionState = {
  ...stateWith("acc1/col-cal", { late: ics("late", "20261002T100000", "Later"), soon: ics("soon", "20260901T100000", "Sooner") }),
  lastRun: { at: "2026-09-01T08:00:00.000Z", ok: false, error: "https://dav.invalid.example/cal/x: boom", counts: { created: 0, updated: 0, skipped: 0, archived: 0, deleted: 0, errors: 1 } },
};

async function loaded() {
  const app = makeFakeApp();
  const files = new Map<string, string>([
    [`${MANIFEST.dir}/state/acc1__col-cal.json`, JSON.stringify(CAL_STATE)],
    [`${MANIFEST.dir}/state/acc1__col-book.json`, JSON.stringify(stateWith("acc1/col-book", { alex: vcard("alex", "Alex Example", "alex@example.test"), kim: vcard("kim", "Kim Sample", "kim@example.test") }))],
  ]);
  const writes: string[] = [];
  app.vault.adapter = {
    exists: vi.fn(async (p: string) => files.has(p)),
    read: vi.fn(async (p: string) => files.get(p) ?? ""),
    write: vi.fn(async (p: string) => { writes.push(p); }),
    mkdir: vi.fn(async (p: string) => { writes.push(p); }),
    remove: vi.fn(async (p: string) => { writes.push(p); }),
  };
  const plugin = new CalendarNotesPlugin(app as unknown as App, MANIFEST as never);
  const stored = plugin as unknown as { loadData(): Promise<unknown>; saveData(d: unknown): Promise<void> };
  stored.loadData = async () => structuredClone(SETTINGS);
  const saves = vi.fn(async () => {});
  stored.saveData = saves;
  await plugin.onload();
  const call = async (action: string, params: Record<string, string> = {}) => {
    const answer = JSON.parse(await runCli(plugin as never, `calendar-notes:${action}`, { format: "json", ...params })) as {
      ok: boolean; effect?: string; data?: Record<string, unknown>; error?: { code: string; message: string; hint?: string };
    };
    expect(validateCliEnvelope(answer)).toEqual([]);
    return answer;
  };
  return { plugin, call, writes, saves, files, app };
}

const rows = (answer: { data?: Record<string, unknown> }, key: string) => answer.data![key] as Array<Record<string, unknown>>;

describe("the commands of the plugin", () => {
  it("registers status and the three reading actions without a defect", async () => {
    const { plugin } = await loaded();
    expect(Object.keys((plugin as unknown as { cliHandlers: object }).cliHandlers).sort()).toEqual([...COMMANDS].sort());
    const probe = new Plugin(makeFakeApp(), MANIFEST as never);
    const registered = registerCliActions(probe as never, calendarCliActions({ settings: () => SETTINGS, api: () => plugin.api }));
    expect(registered.defects).toEqual([]);
  });

  it("refuses an unknown parameter on every command", async () => {
    const { call } = await loaded();
    for (const command of COMMANDS) {
      const answer = await call(command.split(":")[1]!, { bogus: "1" });
      expect(answer.error?.code, command).toBe("usage");
    }
  });

  it("reads without writing a file or the settings", async () => {
    const { call, writes, saves, app } = await loaded();
    await call("status");
    await call("events");
    await call("contacts");
    await call("profile-export", { id: "default-event" });
    expect(writes).toEqual([]);
    expect(saves).not.toHaveBeenCalled();
    expect(app.vault.modify).not.toHaveBeenCalled();
    expect(app.vault.create).not.toHaveBeenCalled();
  });
});

describe("calendar-notes:status", () => {
  it("shows counts, settings and one line per collection, nothing of the account or the server", async () => {
    const { call } = await loaded();
    const answer = await call("status");
    expect(validateCliStatus(answer)).toEqual([]);
    expect(answer.data!.state).toMatchObject({
      accounts: 1, collections: 3, collections_enabled: 2, busy: false,
      profiles: "default-contact (contact), default-event (event), default-todo (todo)",
      collection_1: "col-cal · event · enabled · profile default-event · folder Events · last run 2026-09-01T08:00:00.000Z with errors",
      collection_3: "col-off · event · disabled · profile default-event · folder Events · no run yet",
    });
    expect(JSON.stringify(answer)).not.toMatch(/ACCOUNTNAME|USERNAME|SECRETID|DISPLAYNAME|invalid\.example|boom/);
  });
});

describe("calendar-notes:events", () => {
  it("lists the stored events soonest first with a positive list of fields", async () => {
    const { call } = await loaded();
    const answer = await call("events");
    expect(answer.effect).toBe("none");
    expect(answer.data).toMatchObject({ total: 2, omitted: 0 });
    expect(rows(answer, "events").map((e) => e.uid)).toEqual(["soon", "late"]);
    expect(rows(answer, "events")[0]).toEqual({
      uid: "soon", source: "acc1/col-cal", collection_id: "col-cal", path: "Mirror/soon.md",
      summary: "Sooner", start: "2026-09-01T10:00:00", end: null, all_day: false, location: null,
    });
    expect(JSON.stringify(answer)).not.toContain("private words");
  });

  it("narrows with from, to, collection and limit and answers as text", async () => {
    const { call, plugin } = await loaded();
    expect(rows(await call("events", { from: "2026-10-01" }), "events").map((e) => e.uid)).toEqual(["late"]);
    expect(rows(await call("events", { to: "2026-09-30T23:59", collection: "col-cal" }), "events").map((e) => e.uid)).toEqual(["soon"]);
    expect((await call("events", { limit: "1" })).data).toMatchObject({ total: 2, omitted: 1 });
    const text = await runCli(plugin as never, "calendar-notes:events", { limit: "1" });
    expect(text.split("\n")[0]).toBe("2 events in the enabled collections, as of the last sync; showing 1.");
    expect(text).toContain("(+1 more; narrow with from=, to= or collection= or raise limit=)");
  });

  it.each([
    [{ from: "tomorrow" }, "usage"],
    [{ to: "2026-02-30" }, "usage"],
    [{ from: "" }, "usage"],
    [{ collection: "" }, "usage"],
    [{ collection: "nope" }, "not-found"],
    [{ collection: "col-off" }, "refused"],
    [{ collection: "col-book" }, "usage"],
    [{ limit: "0" }, "usage"],
    [{ limit: "501" }, "usage"],
    [{ limit: "1.5" }, "usage"],
  ] as Array<[Record<string, string>, string]>)("answers %o with %s", async (params, code) => {
    const { call } = await loaded();
    expect((await call("events", params)).error?.code).toBe(code);
  });

  it("answers failed when the plugin API reports an error", async () => {
    const { call, app } = await loaded();
    app.vault.adapter.exists.mockRejectedValue(new Error("disk gone"));
    expect((await call("events")).error).toMatchObject({ code: "failed", message: "disk gone" });
    expect((await call("contacts")).error?.code).toBe("failed");
  });
});

describe("calendar-notes:contacts", () => {
  it("searches name and email and keeps phone numbers and notes out", async () => {
    const { call } = await loaded();
    expect((await call("contacts")).data).toMatchObject({ total: 2 });
    const answer = await call("contacts", { query: "KIM@", collection: "col-book" });
    expect(rows(answer, "contacts")).toEqual([{
      uid: "kim", source: "acc1/col-book", collection_id: "col-book", path: "Mirror/kim.md",
      name: "Kim Sample", organization: ["Example Works"], emails: ["kim@example.test"],
    }]);
    expect(JSON.stringify(answer)).not.toMatch(/000 111|private words/);
  });

  it.each([
    [{ query: "" }, "usage"],
    [{ collection: "nope" }, "not-found"],
    [{ collection: "col-cal" }, "usage"],
    [{ limit: "many" }, "usage"],
  ] as Array<[Record<string, string>, string]>)("answers %o with %s", async (params, code) => {
    const { call } = await loaded();
    expect((await call("contacts", params)).error?.code).toBe(code);
  });
});

describe("calendar-notes:profile-export", () => {
  it("answers with the JSON the settings export", async () => {
    const { call } = await loaded();
    const answer = await call("profile-export", { id: "default-event" });
    expect(answer.data!.profile).toEqual(JSON.parse(profileJson(defaultEventProfile())));
  });

  it("needs an id and names the profiles for a wrong one", async () => {
    const { call } = await loaded();
    expect((await call("profile-export")).error?.code).toBe("usage");
    expect((await call("profile-export", { id: "" })).error?.code).toBe("usage");
    const missing = await call("profile-export", { id: "nope" });
    expect(missing.error?.code).toBe("not-found");
    expect(missing.error?.hint).toContain("default-event (event)");
  });
});
