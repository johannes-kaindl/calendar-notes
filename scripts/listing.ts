/**
 * Aufnahmen fuer die Store-Bilder und den README-Clip: dunkel, am Desktop und in der Mobil-Emulation. Die README-Bilder bleiben bei
 * `shots.ts`. Vertrag: `docs/images/README.md` § Store listing. Gemeinsame Schritte (dunkel, Fenstermass, Herkunft, Bild samt JSON,
 * Sequenz): `tools/obsidian-cdp/` im Dach.
 *
 * ```bash
 * npm run build && npm run shots -- --setup --port <port>
 * # Zweitinstanz mit eigenem Profil und Port, Lock holen, Arbeitsbaum committet (Dach: tools/obsidian-cdp/messlauf.sh mit RUNNER=listing)
 * npm run listing -- --port <port> [--only sync,kontakt-mobil]
 * ```
 *
 * Kein echtes Konto: der Treiber startet ein eigenes Radicale auf 127.0.0.1 mit `docs/images/fixture/listing/radicale/` in
 * `.radicale-run/`, beendet es auch bei Fehlern und loescht das Verzeichnis. Abgleich und Befehle sind echt. Kein Motiv darf
 * "127.0.0.1" zeigen. Der Wegwerf-Vault wird am Ende wieder auf `fixtures/vault/` gestellt.
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { argv, cwd, env, exit } from "node:process";
import { Buffer } from "node:buffer";

import { type Cdp, attachTo, bereiteInstanzVor, closeExtraLeaves, installiereAbbruch, mitAufraeumen, mitPlatzhalterSchluessel, openExisting, pollUntil, requireVisible } from "../../../tools/obsidian-cdp/cdp.js";
import { mobilAus, mobilEin } from "../../../tools/obsidian-cdp/chat-layout.js";
import { bereichSetzen, dunkelBereit, herkunftAus, nimmMotiv, sequenzSchrift, type Herkunft, type Motiv } from "../../../tools/obsidian-cdp/listing.js";
import type { Schritt } from "../../../tools/obsidian-cdp/sequenz.js";
import { aufnehmen, ergebnisSchreiben } from "../../../tools/obsidian-cdp/sequenz-aufnahme.js";
import { setWindowSize, type Rect } from "../../../tools/obsidian-cdp/shot.js";
import { requireEigenerBuild, stagingVaultDir } from "../../../tools/obsidian-cdp/vault.js";
import { secretIdWithin } from "../src/vendor/kit-obsidian/secret-link";
import { startRadicale, type RunningServer } from "./dav-server.js";

const REPO_NAME = "calendar-notes";
const PLUGIN_ID = "calendar-notes";
const OUT_DIR = "out/listing";
const FIXTURE = "docs/images/fixture/listing";
/** Eigener Port: 5232 ist der Standard von dav-server.ts, 5298 der GUI-Smoke, 5299 `shots.ts`. */
const RADICALE_PORT = 5297;
const ACCOUNT_ID = "acc-demo";
const SALZ = "0123456789abcdef0123456789abcdef";
const SECRET_ID = secretIdWithin("calendar-notes", ACCOUNT_ID, SALZ);
const PASSWORT = "seedling";
const ORDNER = ["Contacts", "Events", "Tasks"];
/** iPhone Pro Max, wie bei den Schwester-Plugins. */
const TELEFON: Rect = { x: 0, y: 0, width: 440, height: 956 };
const SEQUENZ = { name: "sync", breite: 800, hoehe: 316, dichte: 3, links: 190 };

const TERMIN = "Events/2027-04-04 Robin's birthday.md";
const AUFGABE = "Tasks/Buy present for Robin.md";
const KONTAKT = "Contacts/Robin Vale.md";
const NOTIZEN_CLIP = [TERMIN, "Events/2027-05-05 Choir night.md", "Events/2027-06-06 Repair café.md", KONTAKT, "Contacts/Sam Field.md"];
const EIGENE_ZEILE = "Take the big table.";
const ORT_ALT = "Garden café";
const ORT_NEU = "Town hall";
const BESCHREIBUNG = "Robin likes carrot cake.";
const TERMIN_ICS = "calendar/robins-birthday.ics";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const q = (wert: unknown): string => JSON.stringify(wert);
const PLUGIN = `app.plugins.plugins[${q(PLUGIN_ID)}]`;
const LEAF = ".workspace-leaf.mod-active";
const eigenschaft = (key: string): string => `${LEAF} .metadata-property[data-property-key="${key}"]`;
const wertStelle = (key: string): string => `${eigenschaft(key)} .metadata-property-value .metadata-input-longtext`;
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

/** Der Treiber erkennt den Zustand nicht (anderes DOM, andere Version): der Lauf bricht ab. */
class ZustandUnbekannt extends Error {}

async function diagnose(cdp: Cdp): Promise<string> {
  const ordner = env["LISTING_DIAGNOSE"] ?? join(cwd(), OUT_DIR);
  mkdirSync(ordner, { recursive: true });
  const pfad = join(ordner, "zustand-unbekannt.html");
  writeFileSync(pfad, await cdp.evaluate<string>("return document.body.outerHTML;").catch((e: unknown) => String(e)));
  return pfad;
}

async function warte<T>(cdp: Cdp, ausdruck: string, was: string, ms = 15_000): Promise<T> {
  const wert = await pollUntil<T>(cdp, `const w = await (async () => (${ausdruck}))(); return w ? w : null;`, ms, 100);
  if (wert === null) throw new ZustandUnbekannt(`${was} (HTML: ${await diagnose(cdp)})`);
  return wert;
}

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

const sammlungen = (server: RunningServer): string => join(server.dir, "collections/collection-root/sam");

/** Alle Eintraege des Servers mit Inhalt (ohne Radicales Cache): damit laesst sich belegen, ob etwas geschrieben wurde. */
function serverStand(server: RunningServer): string {
  const wurzel = sammlungen(server);
  return (readdirSync(wurzel, { recursive: true }) as string[])
    .filter((p) => /\.(ics|vcf)$/.test(p) && !p.includes(".Radicale.cache"))
    .sort()
    .map((p) => `${p}\n${readFileSync(join(wurzel, p), "utf-8")}`)
    .join("\n");
}

function serverZuruecksetzen(server: RunningServer): void {
  const ziel = join(server.dir, "collections");
  rmSync(ziel, { recursive: true, force: true });
  cpSync(join(cwd(), FIXTURE, "radicale/collections"), ziel, { recursive: true });
}

const terminAufServer = (server: RunningServer): string => readFileSync(join(sammlungen(server), TERMIN_ICS), "utf-8");

/** Aendert den Ort des Termins auf dem Server, wie es ein anderes Kalenderprogramm taete. */
async function ortAufServerAendern(server: RunningServer): Promise<void> {
  const res = await fetch(`${server.baseUrl}sam/${TERMIN_ICS}`, {
    method: "PUT",
    headers: { Authorization: `Basic ${Buffer.from(`sam:${PASSWORT}`).toString("base64")}`, "Content-Type": "text/calendar; charset=utf-8" },
    body: terminAufServer(server).replace(`LOCATION:${ORT_ALT}`, `LOCATION:${ORT_NEU}`),
  });
  if (!res.ok) throw new Error(`PUT auf den Testserver: ${res.status}`);
}

// ---------------------------------------------------------------------------
// Vault und Plugin
// ---------------------------------------------------------------------------

async function dialogeZu(cdp: Cdp): Promise<void> {
  await cdp.evaluate(`
    for (let i = 0; i < 4; i++) {
      const offen = [...document.querySelectorAll(".modal-container .modal-close-button, .modal-container .modal-header-button")];
      if (offen.length === 0) break;
      offen.at(-1).click();
      await new Promise((r) => setTimeout(r, 300));
    }
    for (const m of document.querySelectorAll(".modal-container, .notice")) m.remove();
    return true;
  `);
}

/** Frisches Plugin (ohne Einstellungen und Zustand), frischer Server, leere Ordner, Konto mit eingeschalteten Sammlungen; noch keine Notiz. */
async function zuruecksetzen(cdp: Cdp, server: RunningServer, namen: string[] = ["Calendar", "Tasks", "Contacts"]): Promise<void> {
  await dialogeZu(cdp);
  await closeExtraLeaves(cdp).catch(() => undefined);
  await cdp.evaluate(`
    await app.plugins.disablePlugin(${q(PLUGIN_ID)});
    app.workspace.detachLeavesOfType("markdown");
    for (const d of ${q(ORDNER)}) {
      const f = app.vault.getAbstractFileByPath(d);
      if (f) await app.vault.delete(f, true);
      await app.vault.createFolder(d);
    }
    const a = app.vault.adapter;
    const dir = app.vault.configDir + "/plugins/" + ${q(PLUGIN_ID)};
    if (await a.exists(dir + "/data.json")) await a.remove(dir + "/data.json");
    if (await a.exists(dir + "/state")) await a.rmdir(dir + "/state", true);
    return true;
  `);
  serverZuruecksetzen(server);
  const eingeschaltet = await cdp.evaluate<number>(`
    await app.plugins.enablePlugin(${q(PLUGIN_ID)});
    const p = ${PLUGIN};
    const konto = { id: ${q(ACCOUNT_ID)}, name: "Demo", baseUrl: ${q(server.baseUrl)}, username: "sam", secretId: ${q(SECRET_ID)} };
    // Abstand 0 (eine Einstellung der Nutzer): kein Lauf von selbst, jeder Abgleich im Bild ist der vom Treiber ausgeloeste.
    p.settings = { ...p.settings, vaultSalt: ${q(SALZ)}, sync: { ...p.settings.sync, intervalMinutes: 0, mobileIntervalMinutes: 0 }, accounts: [konto] };
    await p.saveSettings();
    const gefunden = await p.discoverAccount(konto);
    p.settingTab.mergeDiscoveredCollections(p.settings.accounts[0], gefunden);
    p.settings = { ...p.settings, collections: p.settings.collections.map((c) => ({ ...c, enabled: ${q(namen)}.includes(c.displayName) })) };
    await p.saveSettings();
    return p.settings.collections.filter((c) => c.enabled).length;
  `);
  if (eingeschaltet !== namen.length) throw new ZustandUnbekannt(`${eingeschaltet} Sammlungen eingeschaltet statt ${namen.length}`);
}

const feld = (pfad: string, key: string): string =>
  `app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${q(pfad)}) ?? {})?.frontmatter?.[${q(key)}]`;

/** Echter Abgleich des Plugins; prueft, dass er auf dem Server nichts aendert. */
async function abgleichen(cdp: Cdp, server: RunningServer, erwartet: string[] = [TERMIN, AUFGABE, KONTAKT]): Promise<void> {
  const vorher = serverStand(server);
  await cdp.evaluate(`await ${PLUGIN}.runAll(); return true;`);
  for (const pfad of erwartet) await warte(cdp, `!!${feld(pfad, "dav_uid")}`, `Notiz ${pfad} entstand nicht`);
  if (serverStand(server) !== vorher) throw new Error("der Abgleich hat auf dem Testserver etwas geaendert");
}

/** Fenster auf genau diese Innenmasse. */
async function fenster(cdp: Cdp, breite: number, hoehe: number): Promise<void> {
  await cdp.evaluate(`window.require("electron").remote.getCurrentWindow().setMinimumSize(200, 200); return true;`);
  await setWindowSize(cdp, breite, hoehe);
  const ist = await cdp.evaluate<{ w: number; h: number }>("return { w: window.innerWidth, h: window.innerHeight };");
  if (Math.abs(ist.w - breite) > 2 || Math.abs(ist.h - hoehe) > 2) throw new Error(`Fenster ${ist.w} × ${ist.h} statt ${breite} × ${hoehe}`);
}

async function bereit(cdp: Cdp, o: { clip?: boolean } = {}): Promise<void> {
  await cdp.evaluate(`
    app.vault.setConfig("showRibbon", false);
    app.vault.setConfig("readableLineLength", false);
    app.vault.setConfig("showInlineTitle", ${String(!o.clip)});
    app.vault.setConfig("defaultViewMode", "preview");
    app.vault.setConfig("propertiesInDocument", "visible");
    return true;
  `);
  await dunkelBereit(cdp, { schriftPx: 16, zoom: 1 });
}

const zeigerWeg = (cdp: Cdp, x = 1, y = 1): Promise<unknown> => cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, buttons: 0 });

async function ohneAdresse(cdp: Cdp): Promise<void> {
  const da = await cdp.evaluate<boolean>(`return document.body.innerText.includes("127.0.0.1") || [...document.querySelectorAll("input")].some((e) => e.value.includes("127.0.0.1"));`);
  if (da) throw new Error("im Fenster steht die Adresse des Testservers");
}

/** Jedes Element ist sichtbar, liegt ganz im Ausschnitt und ist nicht gekuerzt. */
async function ganz(cdp: Cdp, box: Rect, selektor: string): Promise<void> {
  const befund = await cdp.evaluate<string | null>(`
    const els = [...document.querySelectorAll(${q(selektor)})].filter((e) => e.getBoundingClientRect().height > 1);
    if (els.length === 0) return "fehlt";
    for (const e of els) {
      const r = e.getBoundingClientRect();
      if (r.left < ${box.x - 1} || r.right > ${box.x + box.width + 1} || r.top < ${box.y - 1} || r.bottom > ${box.y + box.height + 1}) return "ragt heraus: " + e.textContent.trim();
      if (e.scrollWidth > e.clientWidth + 1) return "gekuerzt: " + e.textContent.trim();
    }
    return null;
  `);
  if (befund !== null) throw new Error(`${selektor} ${befund}`);
}

async function oeffnen(cdp: Cdp, pfad: string): Promise<void> {
  if (!(await openExisting(cdp, pfad, "preview"))) throw new ZustandUnbekannt(`${pfad} liess sich nicht oeffnen (HTML: ${await diagnose(cdp)})`);
  await sleep(600);
}

async function notizZeigen(cdp: Cdp, pfad: string): Promise<void> {
  await oeffnen(cdp, pfad);
  await warte(cdp, `document.querySelector(${q(eigenschaft("title"))})`, `${pfad}: Eigenschaften fehlen`);
}

const blattText = `(document.querySelector(${q(`${LEAF} .markdown-preview-view`)})?.innerText ?? "")`;

/** Wert einer Eigenschaft, wie er im Fenster steht (Eingabefeld oder Textfeld). */
const angezeigt = (key: string): string =>
  `(() => { const v = document.querySelector(${q(`${eigenschaft(key)} .metadata-property-value`)}); return v ? (v.querySelector("input")?.value || v.textContent) : ""; })()`;

/** Desktop: Blatt auf feste Masse; Telefon: der ganze Bildschirm. */
async function blatt(cdp: Cdp, mobil: boolean, pfad: string, breite: number, hoehe: number): Promise<Rect> {
  if (mobil) {
    await cdp.evaluate(`app.workspace.leftSplit.collapse(); app.workspace.rightSplit.collapse(); return true;`);
    await notizZeigen(cdp, pfad);
    return TELEFON;
  }
  await fenster(cdp, 900, hoehe + 120);
  await notizZeigen(cdp, pfad);
  const box = await bereichSetzen(cdp, breite, hoehe);
  await sleep(500);
  return box;
}

async function explorerAuf(cdp: Cdp, breite: number, ordner: string[]): Promise<void> {
  await cdp.evaluate(`
    app.workspace.leftSplit.expand();
    await app.workspace.revealLeaf(app.workspace.getLeavesOfType("file-explorer")[0]);
    app.workspace.leftSplit.setSize?.(${breite});
    return true;
  `);
  // Ueber die Ansicht statt per Klick: ein einzelner Klick auf den Ordnertitel hielt nicht immer (Motiv „liste“, Contacts blieb zu).
  // Jeder Durchgang klappt erneut auf und verlangt, dass alle Ordner offen stehen und ihre Dateien gezeichnet sind.
  await warte(cdp, `(() => {
    const view = app.workspace.getLeavesOfType("file-explorer")[0]?.view;
    return ${q(ordner)}.every((pfad) => {
      const item = view?.fileItems?.[pfad];
      if (!item) return false;
      if (item.collapsed) { item.setCollapsed(false); return false; }
      const titel = document.querySelector('.nav-folder-title[data-path="' + pfad + '"]');
      const dateien = app.vault.getAbstractFileByPath(pfad)?.children ?? [];
      return !!titel && !titel.parentElement.classList.contains("is-collapsed")
        && dateien.every((f) => document.querySelector('.nav-file-title[data-path="' + f.path + '"]'));
    });
  })()`, `Explorer klappt ${ordner.join(", ")} nicht auf`);
  await sleep(300);
}

// ---------------------------------------------------------------------------
// Motive
// ---------------------------------------------------------------------------

interface Vorlage {
  name: string;
  /** Nur in der Mobil-Emulation aufnehmen. */
  nurMobil?: boolean;
  hauptstelle: string;
  lauf: (cdp: Cdp, server: RunningServer, mobil: boolean) => Promise<Rect>;
  /** Nach der Aufnahme: was das Bild behauptet, muss eintreten; wirft, dann wird das Bild wieder geloescht. */
  nachher?: (cdp: Cdp, server: RunningServer) => Promise<void>;
}

async function terminBild(cdp: Cdp, server: RunningServer, mobil: boolean, stand: "frisch" | "vorher" | "nachher"): Promise<Rect> {
  await zuruecksetzen(cdp, server);
  await abgleichen(cdp, server);
  if (stand !== "frisch") {
    // Vor den verwalteten Block: so steht die eigene Zeile direkt unter den Eigenschaften und passt neben `location` ins Bild.
    await cdp.evaluate(`const f = app.vault.getAbstractFileByPath(${q(TERMIN)}); await app.vault.process(f, (t) => t.replace(/^---\\n[\\s\\S]*?\\n---\\n/, (kopf) => kopf + ${q(EIGENE_ZEILE)} + "\\n\\n")); return true;`);
    if (stand === "nachher") {
      await ortAufServerAendern(server);
      await abgleichen(cdp, server, []);
      await warte(cdp, `${feld(TERMIN, "location")} === ${q(ORT_NEU)}`, "der Abgleich brachte den neuen Ort nicht");
    }
  }
  await bereit(cdp);
  // 700 statt 620: der Titel der Notiz bricht am Desktop um, darunter muss die Beschreibung noch im Blatt liegen.
  const box = await blatt(cdp, mobil, TERMIN, 380, 700);
  const ort = stand === "nachher" ? ORT_NEU : ORT_ALT;
  await warte(cdp, `${angezeigt("location")}.includes(${q(ort)})`, `die Notiz zeigt den Ort ${ort} nicht`);
  await warte(cdp, `${blattText}.includes(${q(BESCHREIBUNG)})`, "der Text des Termins fehlt");
  if (stand !== "frisch") await warte(cdp, `${blattText}.includes(${q(EIGENE_ZEILE)})`, "die eigene Zeile fehlt nach dem Abgleich");
  await ganz(cdp, box, `${wertStelle("title")}, ${wertStelle("location")}`);
  // Sichtbar, nicht nur vorhanden: Beschreibung und eigene Zeile gehoeren zur Aussage der Bilder.
  await ganz(cdp, box, `${LEAF} .markdown-preview-view p`);
  return box;
}

async function diffBild(cdp: Cdp, server: RunningServer, mobil: boolean): Promise<Rect> {
  await zuruecksetzen(cdp, server);
  await abgleichen(cdp, server);
  await bereit(cdp);
  // Schmales, hohes Fenster: so wird der Dialog schmal und seine Zellen in der Vergroesserung lesbar.
  if (!mobil) await fenster(cdp, 420, 720);
  await notizZeigen(cdp, TERMIN);
  await cdp.evaluate(`app.commands.executeCommandById(${q(`${PLUGIN_ID}:run-on-note`)}); return true;`);
  await warte(cdp, `(() => { const i = [...document.querySelectorAll(".suggestion-item")].find((e) => e.textContent.trim().startsWith("Change location")); i?.click(); return !!i; })()`, "Befehl „Change location“ fehlt in der Auswahl");
  await warte(cdp, `(() => { const s = [...document.querySelectorAll(".modal .setting-item")].find((e) => e.querySelector(".setting-item-name")?.textContent.trim() === "Location"); const i = s?.querySelector("input, textarea"); if (!i) return false; i.focus(); i.select(); return true; })()`, "Formularfeld Location fehlt");
  await cdp.send("Input.insertText", { text: ORT_NEU });
  await sleep(300);
  await warte(cdp, `(() => { const b = [...document.querySelectorAll(".modal button")].find((e) => e.textContent.trim() === "Save"); b?.click(); return !!b; })()`, "Knopf Save fehlt");
  await warte(cdp, `(() => { const t = document.querySelector(".calendar-notes-plan")?.textContent ?? ""; return t.includes(${q(ORT_ALT)}) && t.includes(${q(ORT_NEU)}); })()`, "der Diff-Dialog nennt nicht beide Orte");
  if (!terminAufServer(server).includes(`LOCATION:${ORT_ALT}`)) throw new Error("der Server wurde schon vor „Run“ geaendert");
  await cdp.evaluate("document.activeElement?.blur?.(); return true;");
  await sleep(500);
  const box = mobil ? TELEFON : await cdp.evaluate<Rect>("return { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };");
  await ganz(cdp, box, ".calendar-notes-plan button, .calendar-notes-plan td, .calendar-notes-plan th");
  return box;
}

async function diffBestaetigen(cdp: Cdp, server: RunningServer): Promise<void> {
  await warte(cdp, `(() => { const b = [...document.querySelectorAll(".calendar-notes-plan button")].find((e) => e.textContent.trim() === "Run"); b?.click(); return !!b; })()`, "Knopf Run fehlt");
  await warte(cdp, `${feld(TERMIN, "location")} === ${q(ORT_NEU)}`, "nach „Run“ traegt die Notiz den neuen Ort nicht");
  if (!terminAufServer(server).includes(`LOCATION:${ORT_NEU}`)) throw new Error("nach „Run“ traegt der Server den neuen Ort nicht");
}

async function notizBild(cdp: Cdp, server: RunningServer, mobil: boolean, pfad: string, keys: string[]): Promise<Rect> {
  await zuruecksetzen(cdp, server);
  await abgleichen(cdp, server);
  await bereit(cdp);
  const box = await blatt(cdp, mobil, pfad, 360, 560);
  for (const key of keys) {
    await warte(cdp, `${angezeigt(key)}.trim()`, `Eigenschaft ${key} fehlt`);
    await ganz(cdp, box, `${eigenschaft(key)} .metadata-property-value`);
  }
  return box;
}

const VORLAGEN: Vorlage[] = [
  { name: "ergebnis", hauptstelle: wertStelle("location"), lauf: (c, s, m) => terminBild(c, s, m, "frisch") },
  { name: "vorher", hauptstelle: wertStelle("location"), lauf: (c, s, m) => terminBild(c, s, m, "vorher") },
  { name: "nachher", hauptstelle: wertStelle("location"), lauf: (c, s, m) => terminBild(c, s, m, "nachher") },
  { name: "diff", hauptstelle: ".calendar-notes-plan td", lauf: diffBild, nachher: diffBestaetigen },
  { name: "termin", hauptstelle: wertStelle("location"), lauf: (c, s, m) => notizBild(c, s, m, TERMIN, ["start", "location"]) },
  { name: "aufgabe", hauptstelle: wertStelle("status"), lauf: (c, s, m) => notizBild(c, s, m, AUFGABE, ["due", "status"]) },
  // Nur mobil: am Desktop ist die Wertspalte des Blatts fuer die Adresse zu schmal, und kein Stueck braucht das Motiv.
  { name: "kontakt", nurMobil: true, hauptstelle: wertStelle("title"), lauf: (c, s, m) => notizBild(c, s, m, KONTAKT, ["email", "phone_mobile"]) },
  {
    // Bild 4: die drei Ordner mit ihren Notizen; Eigenschaftswerte passen nicht mit Rand in die Kacheln der Vorlage.
    name: "liste", hauptstelle: ".nav-file-title-content",
    async lauf(cdp, server, mobil) {
      await zuruecksetzen(cdp, server);
      await abgleichen(cdp, server);
      await bereit(cdp);
      if (!mobil) await fenster(cdp, 900, 560);
      // 360 statt 230: „2027-04-04 Robin's birthday“ wurde in der schmalen Leiste gekuerzt (Obsidian 1.16.2).
      await explorerAuf(cdp, 360, ORDNER);
      await sleep(600);
      const box = mobil ? TELEFON : await cdp.evaluate<Rect>(`const r = document.querySelector(".nav-files-container").getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height };`);
      await warte(cdp, `document.querySelectorAll(".nav-folder .nav-file").length >= 7`, "Explorer zeigt nicht alle Notizen");
      await ganz(cdp, box, ".nav-folder .nav-file-title-content");
      return box;
    },
  },
];

function motiv(v: Vorlage, mobil: boolean, server: RunningServer): Motiv<Cdp> {
  return {
    name: mobil ? `${v.name}-mobil` : v.name, mobil, hauptstelle: v.hauptstelle,
    async run(cdp) {
      await zeigerWeg(cdp);
      const box = await v.lauf(cdp, server, mobil);
      await zeigerWeg(cdp);
      await sleep(400);
      await ohneAdresse(cdp);
      return box;
    },
  };
}

// ---------------------------------------------------------------------------
// Sequenz
// ---------------------------------------------------------------------------

const RUN_NOW = `[...document.querySelectorAll(".modal button")].find((b) => b.textContent.trim() === "Run now")`;
const dateiZeile = `.nav-file-title[data-path=${q(TERMIN)}]`;

/** Vorschau → „Run now“ → die Notizen stehen im Explorer → Termin oeffnen → bis `title` rollen. */
async function sequenz(cdp: Cdp, server: RunningServer, herkunft: Herkunft): Promise<string> {
  await zuruecksetzen(cdp, server, ["Calendar", "Contacts"]);
  await cdp.evaluate(`const f = app.vault.getAbstractFileByPath("Tasks"); if (f) await app.vault.delete(f, true); return true;`);
  await bereit(cdp, { clip: true });
  await fenster(cdp, SEQUENZ.breite, SEQUENZ.hoehe + 50);
  await explorerAuf(cdp, SEQUENZ.links, ["Contacts", "Events"]);
  // Der Vault-Name steht unter dem Dateibaum: das Fenster so hoch ziehen, dass diese Zeile genau unter dem Ausschnitt beginnt.
  for (let i = 0; i < 3; i++) {
    const m = await cdp.evaluate<{ fuss: number; h: number } | null>(`const f = document.querySelector(".workspace-sidedock-vault-profile"); return f ? { fuss: f.getBoundingClientRect().top, h: window.innerHeight } : null;`);
    if (!m) throw new ZustandUnbekannt(`Fusszeile mit dem Vault-Namen nicht gefunden (HTML: ${await diagnose(cdp)})`);
    if (Math.abs(m.fuss - SEQUENZ.hoehe) < 1) break;
    await fenster(cdp, SEQUENZ.breite, Math.round(m.h + SEQUENZ.hoehe - m.fuss));
  }
  const box: Rect = { x: 0, y: 0, width: SEQUENZ.breite, height: SEQUENZ.hoehe };
  if (await cdp.evaluate<boolean>(`return document.querySelector(".workspace-sidedock-vault-profile").getBoundingClientRect().top < ${SEQUENZ.hoehe - 1};`)) throw new Error("die Fusszeile mit dem Vault-Namen liegt im Ausschnitt");
  await oeffnen(cdp, "Garden plan.md");
  if (await cdp.evaluate<boolean>(`return ${q(NOTIZEN_CLIP)}.some((p) => app.vault.getAbstractFileByPath(p));`)) throw new Error("vor dem Abgleich liegen schon Notizen");
  await cdp.evaluate(`app.commands.executeCommandById(${q(`${PLUGIN_ID}:sync-preview`)}); return true;`);
  await warte(cdp, `(${RUN_NOW}) && /5 change/.test(document.querySelector(".modal")?.textContent ?? "")`, "Vorschau mit 5 Aenderungen erschien nicht");
  await sleep(600);
  await ganz(cdp, box, ".modal button, .modal .modal-title");
  if (await cdp.evaluate<boolean>(`const c = document.querySelector(".modal-content"); return c.scrollHeight > c.clientHeight + 1;`)) throw new Error("die Vorschau rollt, sie passt nicht ins Fenster");
  await zeigerWeg(cdp, SEQUENZ.breite - 5, 5);
  const vorher = serverStand(server);

  const klicks: { key: string; x: number; y: number }[] = [];
  const herk: Record<string, unknown> = { ...herkunft, license: "AGPL-3.0-or-later", theme: "Standard dunkel (Obsidian)", inhalt: `Radicale-Fixture ${FIXTURE}/radicale`, klicks };
  const klick = (key: string, finde: string, fertig: string) => async (): Promise<void> => {
    const p = await cdp.evaluate<{ x: number; y: number } | null>(`const e = ${finde}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };`);
    if (!p) throw new Error(`${key}: Klickziel fehlt`);
    klicks.push({ key, x: Number(((p.x - box.x) / box.width).toFixed(4)), y: Number(((p.y - box.y) / box.height).toFixed(4)) });
    const m = { x: p.x, y: p.y, button: "left", clickCount: 1 };
    await cdp.send("Input.dispatchMouseEvent", { ...m, type: "mouseMoved", button: "none" });
    const t0 = Date.now();
    await cdp.send("Input.dispatchMouseEvent", { ...m, type: "mousePressed" });
    await cdp.send("Input.dispatchMouseEvent", { ...m, type: "mouseReleased" });
    for (let i = 0; i < 200; i++) {
      if (await cdp.evaluate<boolean>(`return !!(${fertig});`)) {
        if (key === "Run") herk["wartezeit_ms"] = Date.now() - t0;
        await zeigerWeg(cdp, SEQUENZ.breite - 5, 5);
        await sleep(500);
        return;
      }
      await sleep(50);
    }
    throw new Error(`${key}: Klick ohne Wirkung`);
  };
  const imExplorer = `${q(NOTIZEN_CLIP)}.every((p) => document.querySelector('.nav-file-title[data-path="' + p + '"]'))`;
  const rollen = async (): Promise<void> => {
    const weg = await cdp.evaluate<{ x: number; y: number; dy: number }>(`
      const sicht = document.querySelector(${q(`${LEAF} .markdown-preview-view`)});
      const s = sicht.getBoundingClientRect();
      const t = document.querySelector(${q(eigenschaft("title"))}).getBoundingClientRect();
      return { x: s.x + s.width / 2, y: s.y + s.height / 2, dy: Math.round(t.top - s.top - 8) };
    `);
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: weg.x, y: weg.y, deltaX: 0, deltaY: weg.dy });
    await sleep(700);
    await zeigerWeg(cdp, SEQUENZ.breite - 5, 5);
    await ganz(cdp, box, `${eigenschaft("title")}, ${eigenschaft("start")}, ${eigenschaft("location")}`);
  };
  const schritte: Schritt[] = [
    { key: "Run", kind: "key", target: "run-now", halt: 0.6, aktion: klick("Run", RUN_NOW, `!document.querySelector(".modal") && ${imExplorer}`) },
    { key: "Open", kind: "key", target: "termin", halt: 0.6, aktion: klick("Open", `document.querySelector(${q(dateiZeile)})`, `app.workspace.getActiveFile()?.path === ${q(TERMIN)} && ${blattText}.includes(${q(BESCHREIBUNG)})`) },
    { key: "Scroll", kind: "key", target: "title", halt: 0.4, aktion: rollen },
  ];
  const scale = SEQUENZ.dichte / (await cdp.evaluate<number>("return window.devicePixelRatio;"));
  const ergebnis = await aufnehmen(cdp, SEQUENZ.name, schritte, { outDir: join(OUT_DIR, SEQUENZ.name), modus: "schritt", clip: box, scale, anschlag: 0.1, vorhalt: 0.8, herkunft: herk });
  if (serverStand(server) !== vorher) throw new Error("der Abgleich hat auf dem Testserver etwas geaendert");
  await ohneAdresse(cdp);
  const schrift = await sequenzSchrift(cdp, ".nav-file-title-content", ergebnis.pixel_je_css);
  return ergebnisSchreiben(join(OUT_DIR, SEQUENZ.name), { ...ergebnis, ...schrift });
}

// ---------------------------------------------------------------------------
// Lauf
// ---------------------------------------------------------------------------

/** Der Vault traegt danach nur die Notizen aus `notizen`; `.obsidian` bleibt. */
function vaultNotizen(vault: string, notizen: string): void {
  for (const eintrag of readdirSync(vault)) if (eintrag !== ".obsidian") rmSync(join(vault, eintrag), { recursive: true, force: true });
  cpSync(join(cwd(), notizen), vault, { recursive: true });
}

async function serverAntwortetSchon(): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${RADICALE_PORT}/`, { signal: AbortSignal.timeout(2000) });
    return true;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const namen = [SEQUENZ.name, ...VORLAGEN.filter((v) => !v.nurMobil).map((v) => v.name), ...VORLAGEN.map((v) => `${v.name}-mobil`)];
  if (argv.includes("--list")) { console.log(namen.join("\n")); return; }
  const port = Number(flag("--port"));
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 9222) throw new Error("--port <1024-65535> ist Pflicht (Port der eigenen Zweitinstanz, nie 9222).");
  const nur = flag("--only")?.split(",");
  const unbekannt = (nur ?? []).filter((n) => !namen.includes(n));
  if (unbekannt.length > 0) throw new Error(`Unbekanntes Motiv ${unbekannt.join(", ")}; bekannt: ${namen.join(", ")}`);
  const dran = namen.filter((n) => !nur || nur.includes(n));
  const vault = stagingVaultDir(REPO_NAME);
  if (!existsSync(join(vault, ".obsidian"))) throw new Error(`${vault} fehlt: erst npm run shots -- --setup`);
  requireEigenerBuild(join(vault, ".obsidian", "plugins", PLUGIN_ID, "main.js"), join(cwd(), "main.js"));
  if (await serverAntwortetSchon()) throw new Error(`Auf Port ${RADICALE_PORT} antwortet schon ein Server`);

  const haenge = async (): Promise<Cdp> => {
    const c = await attachTo("workspace", port, REPO_NAME);
    if (!c) throw new Error(`Kein Obsidian-Fenster mit dem Vault "${REPO_NAME}" auf Port ${port}.`);
    await requireVisible(c);
    console.log(`Instanz: ${(await bereiteInstanzVor(c, { pluginIds: [PLUGIN_ID], nurVault: REPO_NAME, sprache: "en" })).hinweis}`);
    return c;
  };

  installiereAbbruch();
  const runDir = join(cwd(), `.radicale-run/${RADICALE_PORT}`);
  let server: RunningServer | undefined;
  let fehler = 0;
  await mitAufraeumen(async () => {
    server = await startRadicale({ port: RADICALE_PORT, fixtureDir: join(cwd(), FIXTURE, "radicale"), runDir });
    const s = server;
    let cdp = await haenge();
    let mobil = false;
    // Nach `mobilEin` ist die Verbindung neu; der Schluessel wird ueber die jeweils aktuelle entfernt.
    const aktuell = { evaluate: <T>(a: string): Promise<T> => cdp.evaluate<T>(a) } as unknown as Cdp;
    try {
      const herkunft = await herkunftAus(cdp, cwd(), PLUGIN_ID);
      await mitPlatzhalterSchluessel(aktuell, { id: SECRET_ID, wert: PASSWORT }, async () => {
        vaultNotizen(vault, `${FIXTURE}/notes`);
        await sleep(1500);
        for (const name of dran) {
          try {
            if (name === SEQUENZ.name) {
              console.log(`  ✓ ${await sequenz(cdp, s, herkunft)}`);
              continue;
            }
            const istMobil = name.endsWith("-mobil");
            const v = VORLAGEN.find((x) => x.name === name.replace(/-mobil$/, "")) as Vorlage;
            if (istMobil && !mobil) {
              mobil = true;
              cdp = await mobilEin(cdp, haenge, { dichte: 4, breite: TELEFON.width, hoehe: TELEFON.height });
            }
            const bild = await nimmMotiv(cdp, motiv(v, istMobil, s), { outDir: OUT_DIR, dichte: istMobil ? 4 : 3, herkunft });
            try {
              await v.nachher?.(cdp, s);
            } catch (e) {
              rmSync(bild, { force: true });
              rmSync(bild.replace(/\.png$/, ".json"), { force: true });
              throw e;
            }
            console.log(`  ✓ ${bild}`);
          } catch (e) {
            fehler++;
            console.log(`  ✗ ${name}: ${(e as Error).message}`);
            if (e instanceof ZustandUnbekannt) throw e;
          }
        }
      });
    } finally {
      try {
        if (mobil) { await mobilAus(cdp); cdp = await haenge(); }
        await dialogeZu(cdp);
        await cdp.evaluate(`await app.plugins.disablePlugin(${q(PLUGIN_ID)}); return true;`);
        vaultNotizen(vault, "fixtures/vault/notes");
        rmSync(join(vault, ".obsidian", "plugins", PLUGIN_ID, "data.json"), { force: true });
        rmSync(join(vault, ".obsidian", "plugins", PLUGIN_ID, "state"), { recursive: true, force: true });
      } catch (e) {
        fehler++;
        console.log(`  ✗ Vault steht nicht wieder wie vorher: ${(e as Error).message}`);
      }
      cdp.close();
    }
  }, async () => {
    await server?.stop();
    rmSync(runDir, { recursive: true, force: true });
  }, "Radicale beenden und Daten loeschen");
  if (fehler > 0) throw new Error(`${fehler} Motiv(e) offen`);
  console.log("\nJetzt die Bilder ANSEHEN.");
}

main().then(() => exit(0), (e: Error) => { console.error(e.message); exit(1); });
