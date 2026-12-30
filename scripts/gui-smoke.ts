/**
 * GUI-Smoke-Treiber (Skill gui-smoke-setup, CORE-TEST-02 b): faehrt die Pruefpunkte aus
 * `docs/SMOKE.md` gegen ein LAUFENDES Obsidian ueber CDP — echtes Vault, echtes DAV
 * (Radicale, lokal gestartet), echtes `app.secretStorage`, echte Frontmatter-Schreibpfade.
 *
 * Der Port ist PFLICHT (`--port <n>`, dokumentierter Wert dieses Rezepts: 9384); der Treiber hat keinen
 * Default und fasst die regulaere Instanz nie an. Gemessen wird in einer ZWEITINSTANZ (eigenes Profil,
 * eigener Port) — nie in der Instanz, an der eine andere Session haengt, und nie mit `quit`:
 *
 * Lauf: `tools/obsidian-cdp/messlauf.sh` (Dach, README § Messlauf in einem Aufruf) startet die Zweitinstanz, hält den Lock (`--exclusive focus`, davor, mit `export`)
 * und räumt auf; das Rezept steht nur dort. Für diesen Treiber: `REPO=calendar-notes PORT=9384` (Port als Vorschlag, jeder freie geht).
 *
 * Besonderheiten dieses Treibers (aus dem früheren Rezept übernommen):
 *   OBSIDIAN_PLUGIN_DIR="$STAGING_VAULTS_DIR/calendar-notes/.obsidian/plugins/calendar-notes" npm run deploy
 *
 * Vertrauensdialog und Restricted Mode erledigt der Treiber selbst (`bereiteInstanzVor`); einen
 * Prozessneustart je Messlauf vorausgesetzt (eine Zweitinstanz altert). Bilanz in vier Zustaenden
 * (CORE-TEST-19, `createBilanz`): die Soll-Liste je Abschnitt ist der Nenner, ein nie erreichter Punkt
 * zaehlt als „nichts gemessen" (Exit 1), ein Abbruch ist Exit 2.
 *
 * Aufruf:
 *   npm run smoke:gui -- --port 9384 --setup                # baut den Staging-Vault aus dem Fixture neu
 *   npm run smoke:gui -- --port 9384 --section generic         # Standard-Profile (Contacts/Events)
 *   npm run smoke:gui -- --port 9384 --section pallas          # Profile aus Pallas-Notizen + Adoption
 *   npm run smoke:gui -- --port 9384 --section todo            # Aufgaben-Spiegel + Rueckschreiben (M6a/M6b)
 *   npm run smoke:gui -- --port 9384 --section generic --focus # zusaetzlich P8 (Settings-UI, Screenshot)
 *   npm run smoke:gui -- --port 9384 --section zugang          # nur P33, P34, P36, P37 (auch Teil von generic)
 *   npm run smoke:gui -- --port 9384 --section uebernahme --alt-main <main.js>  # P35, Uebernahme aus der veroeffentlichten Fassung
 *
 * `--mutiertes-main <pfad>` (mit `--setup` und im Lauf) legt ein anderes main.js in den Staging-Vault und prueft gegen dieses
 * statt gegen den Build des Repos (Gegenprobe; Konvention von `messlauf.sh`, MUTMAIN).
 *
 * Jeder Lauf legt ein eigenes Konto + zwei Sammlungen an, benutzt Radicale auf Port 5298
 * (die produktive Kollisionsgefahr mit einem laufenden Port-5232-Radicale entfaellt damit),
 * und stellt am Ende den VORHER-Zustand des Vaults + der Plugin-Settings wieder her (Snapshot
 * vor jeder Aenderung, Restore im `finally` — s. Skill gui-smoke-setup § Aufraeumen). `--keep`
 * laesst den erzeugten Zustand stehen (zum Nachschauen).
 */
import { createServer } from "node:http";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Buffer } from "node:buffer";
import {
  Cdp,
  AbbruchAusnahme,
  attachTo,
  beimAbbruch,
  bereiteInstanzVor,
  clearNotices,
  clickReal,
  oeffnePluginEinstellungen,
  istAbgebrochen,
  notices,
  pollUntil,
  releaseAlwaysOnTop,
  requireUntil,
  requireVisible,
  schliesseEinstellungen,
} from "../../../tools/obsidian-cdp/cdp.js";
import { createBilanz, parseArgs, runDriver, type Bilanz } from "../../../tools/obsidian-cdp/bilanz.js";
import { buildVault, requireEigenerBuild, stagingVaultDir } from "../../../tools/obsidian-cdp/vault.js";
import { capture, writeShot } from "../../../tools/obsidian-cdp/shot.js";
import { warteBisMitStand } from "../../../tools/obsidian-cdp/warten.js";
import { startRadicale, type RunningServer } from "./dav-server.js";

const PLUGIN_ID = "calendar-notes";
const RADICALE_PORT = 5298;
const ACCOUNT_ID = "acc-smoke";
const SECRET_ID = `calendar-notes-${ACCOUNT_ID}`;

// Erwartete Reihenfolge der benannten Abschnitte der Einstellungsseite (getSettingDefinitions() in settings-tab.ts, seit
// 0.12.0 aus der Kit-Uebersicht: drei Fachbereiche, dann die Verbindung, deren Konten-Liste die Ueberschrift des Bereichs traegt) — DE und EN, weil die Sprache
// Obsidian folgt. Bewusst woertlich: P1 SOLL rot werden, wenn sich die Oberflaeche aendert. Wer eine Ueberschrift aendert,
// zieht hier nach.
const SETTING_HEADINGS_DE = ["Kalender & Adressbücher", "Profile", "Abgleich", "Verbindung"];
const SETTING_HEADINGS_EN = ["Calendars & address books", "Profiles", "Sync", "Connection"];

// `settings.accounts.testButton` aus src/vendor/kit-app/calendar-notes/strings.ts, DE + EN — P8 matcht den
// Discovery-Button exakt gegen dieses Label, statt per Substring-Regex zu raten.
// ⚠️ P8 laeuft NUR mit `--focus` und wird deshalb bei Umbenennungen leicht vergessen: bis
// 2026-08-30 standen hier die Labels von VOR der 0.1.9-Ueberarbeitung ("... & Sammlungen
// finden"), P8 waere also rot gewesen — gemerkt hat es niemand, weil der Normallauf ihn
// ueberspringt. Wer `settings.accounts.testButton` aendert, zieht hier nach.
const DISCOVER_BUTTON_LABELS = ["Test connection and find calendars", "Verbindung prüfen und Kalender suchen"];

// `settings.accounts.collectionsHeading` — die Auswahl „was spiegeln?" sitzt seit 2026-08-30
// auf der KONTO-Unterseite (B1 aus dem Erstkontakt-Befund). Der Unit-Test belegt, dass die
// Zeilen entstehen; dass sie im laufenden Obsidian auch DA sind, kann nur der Smoke sagen —
// genau die Haelfte, die eine strukturelle Pruefung nie erreicht.
const COLLECTION_PICKER_LABELS = ["Found — what should be mirrored?", "Gefunden — was soll gespiegelt werden?"];

const ACCOUNT_NAME = "Smoke";

// P2b geht den Weg des Nutzers durch die Oberflaeche — deshalb braucht er die Beschriftungen
// beider Sprachen (der Staging-Vault laeuft auf Englisch, ein fremder Rechner kann Deutsch
// stehen haben).
const ADD_ACCOUNT_LABELS = ["Add account", "Konto hinzufügen"];
const FIELD_NAME_LABELS = ["Name"];
const FIELD_BASEURL_LABELS = ["Server address", "Server-Adresse"];
const FIELD_USERNAME_LABELS = ["Username", "Benutzername"];
const FIELD_PASSWORD_LABELS = ["Password", "Passwort"];
const UI_ACCOUNT_NAME = "Smoke-UI";
// `deleteSecret` statt `setSecret(id, "")`: das Leeren lässt den Meta-Eintrag im Schlüsselbund stehen (Task „Treiber-Skripte räumen ihren Platzhalter-Schlüssel nicht ab“).
const SECRET_WEG = (idAusdruck: string): string =>
  `{ const s = app.secretStorage; if (typeof s.deleteSecret === "function") await s.deleteSecret(${idAusdruck}); else await s.setSecret(${idAusdruck}, ""); }`;
const UEBERNOMMEN_WEG = `for (const id of await app.secretStorage.listSecrets()) if (id.startsWith(${JSON.stringify(`${SECRET_ID}-`)})) ${SECRET_WEG("id")}`;

// `import.meta.url` zeigt nach dem esbuild-Buendeln auf `.gui-smoke.mjs` — das liegt im
// Repo-Root (esbuild schreibt dorthin, `outfile` ohne Pfadpraefix), NICHT in `scripts/`.
// Ein `resolve(HERE, "..")` waere deshalb ein Verzeichnis zu hoch (wie bei `dav-server.ts`s
// eigenem `import.meta.url`, s. Kommentar dort) — hier reicht HERE direkt als Repo-Wurzel.
const REPO_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)));

const ALEX_PATH = "Gewachsen/Kontakte/Alex Aguado.md";
const ADAC_PATH = "Gewachsen/Kontakte/ADAC.md";
const ZAHN_PATH = "Gewachsen/Termine/Anstehend/2026-09-01 Zahnärztin.md";
const KONTAKTE_FOLDER = "Gewachsen/Kontakte";
const ANSTEHEND_FOLDER = "Gewachsen/Termine/Anstehend";

// Soll-Liste (Nenner) ueber ALLE Abschnitte; die ID ist Teil des Namens (`kurz` der Bilanz zeigt sie
// in der Rot-Zeile). Ein Lauf misst nur die Punkte seines Abschnitts, `sollFuer` liefert den Nenner.
const PUNKT = {
  P0: "P0 Kein liegen gebliebenes Smoke-Konto aus einem abgebrochenen frueheren Lauf",
  P1: "P1 Laden",
  P2b: "P2b Konto ueber die Oberflaeche eingerichtet: Discovery antwortet (207, nicht 401)",
  P2a: "P2a Gegenprobe: falsches Passwort scheitert (401)",
  P2: "P2 Konto+Discovery",
  P2c: "P2c Update: ein vorhandenes Passwort wird nach dem Neuladen weiter gelesen",
  P3: "P3 Adoption (pallas)",
  P3b: "P3b Sync nach Adoption aktualisiert statt neu anzulegen",
  P4a: "P4a Trockenlauf (3+2 creates)",
  P4b: "P4b Sync legt Dateien mit Frontmatter an",
  P5: "P5 Update-Pfad (Server-PUT → Frontmatter+Body neu, handEdited leer)",
  P9: "P9 Notices nach P5 ohne Fehler",
  P6: "P6 Loeschung (Papierkorb, delete:trash im Plan)",
  P7: "P7 Zweiter Discovery-Lauf haelt aktivierte Sammlungen (Merge-Regel)",
  P10: "P10 Kommando via API (event.move)",
  P12: "P12 Undo (Letzte Änderung zurücknehmen) — DTSTART zurueck auf Vor-P10-Stand",
  P11: "P11 Einladung ohne Scheduling/Transport (Route ics)",
  P13: "P13 API-Lesen (events/contacts/commandTools==commands, tools() = sechs Werkzeuge mit writes)",
  P14: "P14 contact.clear-title und contact.clear-note entfernen TITLE und NOTE am Server, set-title mit leerem Wert wird abgewiesen",
  P15: "P15 event.create mit notePath bindet die vorhandene Notiz (keine zweite), alarms stehen als VALARM auf dem Server, eine zweite Ausfuehrung wird abgewiesen",
  P16: "P16 Weiteres Gerät (kein state/): Handeinträge bleiben beim ersten Abgleich, ein nie geschriebenes Feld auch beim nächsten Serverstand",
  P17: "P17 Offener Editor mit ungespeichertem Text: die am Server gelöschte Notiz bleibt, auch wenn sich nicht speichern lässt (Gegenprobe ohne Getipptes: Papierkorb)",
  P18: "P18 Wurf in processFrontMatter schreibt nichts (Bytes und mtime gleich; Gegenprobe ohne Wurf schreibt)",
  P19: "P19 contact.set-title ändert am Server nur TITLE: Zeitzone, zweite Firma, zweite Notiz und eigene Zeilen bleiben Zeichen für Zeichen",
  P31: "P31 Bild aus dem Netz steht als Text mit Adresse in der Notiz und wird nicht geladen, eigene Einbettungen bleiben",
  P32: "P32 Link zur Serie in den Vorkommen folgt einem neuen Titel und steht so geschrieben wie das Feld title",
  P20: "P20 Aufgaben-Sammlung erkannt und aktivierbar",
  P21: "P21 Aufgaben-Profil automatisch zugewiesen",
  P22: "P22 Sync legt Notiz fuer die offene Aufgabe an",
  P23: "P23 Frontmatter traegt den ABGEBILDETEN Status",
  P24: "P24 Notiz traegt die Sichtbarkeitsmarkierung",
  P25: "P25 Kommando nur bei aktiver Aufgaben-Sammlung anbietbar",
  P26: "P26 Modal fuehrt genau die geaenderte Notiz unter „im Vault geaendert“",
  P30: "P30 Senden-Knopf zaehlt mit — bei Einzelwahl und Sammelknopf",
  P27: "P27 Senden schreibt auf den Server und zieht die Notiz nach",
  P28: "P28 Im Vault entstandene Aufgabe wird angelegt UND gehoert danach dem Server",
  P29: "P29 Titel-Aenderung an einer ABGEBROCHENEN Aufgabe laesst CANCELLED stehen",
  PS_A1: "PS-A1 Einstellungen: Zeile „Pseudonymisieren“ mit drei Stellungen je Sammlung (nicht bei Aufgaben) und Knopf „Neu aus dem Server aufbauen…“",
  PS_A2: "PS-A2 Der gewählte Wert bleibt nach dem Neuladen erhalten (Plugin, data.json, Oberfläche)",
  PS_B1: "PS-B1 „Verlangt“ ohne bereites Plugin: Handsync schreibt keine Notiz, meldet Wartende, ctag/syncToken und State rücken nicht vor",
  PS_B2: "PS-B2 Kontrolle: derselbe Lauf mit Schalter Aus schreibt Klartext-Notizen, rückt ctag/syncToken vor, der Grep findet den Klartext",
  PS_C1: "PS-C1 „Verlangt“ mit bereitem Plugin: Handsync legt Termin und Kontakt mit Platzhaltern an (Prüffenster beantwortet)",
  PS_C2: "PS-C2 Grep über den ganzen Staging-Vault findet keinen Klartext (außerhalb des eigenen Speichers des Pseudonymizers)",
  PS_D1: "PS-D1 Rückweg: Handänderung geht als Klartext per PUT zum Server, nie ein Platzhalter",
  PS_D2: "PS-D2 Kontrolle: Plugin aus → kein PUT, Meldung „Nothing was sent“ (placeholder-unresolved)",
  PS_E1: "PS-E1 Neuaufbau Aus→Verlangt macht Platzhalter-Fassung, handgeänderte Notiz bleibt und wird genannt",
  PS_E2: "PS-E2 Rückrichtung: Aus + Neuaufbau bringt Klartext zurück",
  PS_F1: "PS-F1 Schalter Aus, Notiz mit Platzhaltern, Plugin bereit: Handänderung geht als Klartext zum Server",
  PS_F2: "PS-F2 Schalter Aus, Notiz mit Platzhaltern, Plugin nicht bereit: nichts gesendet, Meldung",
  PS_F3: "PS-F3 Anschrift (ADR mit PLZ und Ort) steht in der Notiz ohne Ort, PLZ, Straße im Klartext",
  PS_G1: "PS-G1 Normaler Abgleich gegen den DAV-Ersatzserver (Basic-Auth, Discovery, Listen, PUT) läuft grün",
  PS_G2: "PS-G2 302 auf anderen Ursprung: der Zielserver bekommt keinen Authorization-Kopf",
  PS_G3: "PS-G3 Kontrolle: gleicher Ursprung behält den Authorization-Kopf",
  P33: "P33 Von aussen geaenderte Serveradresse: das gespeicherte Passwort bleibt beim bisherigen Server",
  P34: "P34 Speichern mit Weiterleitung (307) auf einen anderen Server: dort kommt nichts an",
  P35: "P35 Uebernahme: mit der veroeffentlichten Fassung gespeichertes Passwort, Abgleich mit der neuen ohne neue Eingabe",
  P36: "P36 Ein Eintrag, an dem der Server mit 500 scheitert: die uebrigen kommen an, die Meldung nennt ihn",
  P37: "P37 Ohne Passwort: Status und Meldung nennen den Grund statt eines gelungenen Laufs",
  P8: "P8 Settings-UI (Konto-Unterseite: Passwort-Feld, Discovery-Button, Sammlungs-Auswahl)",
} as const;
type PunktId = keyof typeof PUNKT;
type PunktName = (typeof PUNKT)[PunktId];

const GRUND: PunktId[] = ["P0", "P1", "P2b", "P2a", "P2", "P2c"];
const SOLL_JE_ABSCHNITT: Record<Section, readonly PunktId[]> = {
  generic: [...GRUND, "P4a", "P4b", "P5", "P9", "P6", "P7", "P10", "P12", "P11", "P13", "P14", "P15", "P16", "P17", "P18", "P19", "P31", "P32", "P33", "P34", "P36", "P37"],
  zugang: [...GRUND, "P33", "P34", "P36", "P37"],
  uebernahme: [...GRUND, "P35"],
  pallas: [...GRUND, "P3", "P3b"],
  pseudonymize: ["P0", "P1", "P2b", "P2a", "P2", "P2c", "PS_A1", "PS_A2", "PS_B1", "PS_B2", "PS_C1", "PS_C2", "PS_D1", "PS_D2", "PS_E2", "PS_E1", "PS_F3", "PS_F1", "PS_F2", "PS_G1", "PS_G2", "PS_G3"],
  todo: [...GRUND, "P21", "P20", "P22", "P23", "P24", "P25", "P26", "P30", "P27", "P28", "P29"],
};
/** Nenner eines Laufs: die Punkte des Abschnitts, mit `--focus` zusaetzlich P8. */
function sollFuer(section: Section, focus: boolean): readonly PunktName[] {
  const ids = focus ? [...SOLL_JE_ABSCHNITT[section], "P8" as const] : SOLL_JE_ABSCHNITT[section];
  return ids.map((id) => PUNKT[id]);
}

// Die Bilanz entsteht in `main()`, sobald der Abschnitt bekannt ist (der Nenner haengt an ihm).
let bilanz: Bilanz<PunktName>;
function record(id: PunktId, passed: boolean, detail: string): void {
  bilanz.record(PUNKT[id], passed, detail);
}
/** Der Gegenstand des Punkts wurde nicht erreicht (Vorbedingung/Zugang fehlt) — „nichts gemessen“, nicht rot. */
function unmeasured(id: PunktId, grund: string): void {
  bilanz.unmeasured(PUNKT[id], grund);
}

const args = parseArgs(process.argv.slice(2));

function arg(name: string, def: string): string {
  return args.value(name) ?? def;
}

function flag(name: string): boolean {
  return args.has(name);
}

// Der Ort wird ueber `stagingVaultDir()` aufgeloest, nicht selbst zusammengebaut — Dach-Regel
// (obsidian-plugins/AGENTS.md § Staging-Vaults). Der fruehere Fallback auf
// `~/StagingVaults/calendar-notes` ist ersatzlos weg, und zwar nicht aus Ordnungsliebe: er zeigte
// seit dem 2026-08-30 auf ein Verzeichnis, das es nicht mehr gibt, und `buildVault` haette es
// stillschweigend NEU angelegt — der Lauf misst dann gegen ein leeres Fixture, waehrend der echte
// Vault danebenliegt. Genau diese Sorte Default hat den Drift erzeugt, den das Dach an dem Tag
// aufloeste (18 Vaults in zwei konkurrierenden Basen). Fehlt die Variable, wirft `stagingVaultDir`
// mit Anleitung; `--vault-dir <pfad>` bleibt als bewusster Einzelfall-Override.
function resolveVaultDir(): string {
  return arg("vault-dir", "") || stagingVaultDir(PLUGIN_ID);
}

async function waitForWorkspaceWindow(port: number, vault: string, timeoutMs: number): Promise<Cdp | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const c = await attachTo("workspace", port, vault);
      if (c) return c;
    } catch {
      // Debug-Port noch nicht wieder da — weiterversuchen bis zur Frist.
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return null;
}

// ── --setup: Vault aus dem Fixture neu bauen ────────────────────────────────
async function runSetup(port: number, vault: string): Promise<void> {
  const vaultDir = resolveVaultDir();
  const log = buildVault({
    repoRoot: REPO_ROOT,
    vaultDir,
    fixtureDir: join(REPO_ROOT, "fixtures/vault"),
    pluginId: PLUGIN_ID,
  });
  for (const line of log) console.log(`  ${line}`);
  console.log(`\nVault gebaut unter ${vaultDir}.`);
  const mutiert = arg("mutiertes-main", "");
  if (mutiert) {
    copyFileSync(resolve(mutiert), join(vaultDir, ".obsidian/plugins", PLUGIN_ID, "main.js"));
    console.log(`  main.js ersetzt durch ${mutiert}`);
  }
  if (arg("section", "generic") === "pseudonymize") {
    // Das echte Plugin `pseudonymizer` (gebaut, unveraendert) neben calendar-notes legen; der Treiber schaltet es ein und aus.
    const quelle = resolve(process.env["PSEUDONYMIZER_DIR"] ?? join(REPO_ROOT, "../pseudonymizer"));
    const ziel = join(vaultDir, ".obsidian/plugins", PSEU_ID);
    mkdirSync(ziel, { recursive: true });
    for (const f of ["main.js", "manifest.json", "styles.css"]) copyFileSync(join(quelle, f), join(ziel, f));
    const cp = join(vaultDir, ".obsidian/community-plugins.json");
    const liste: string[] = existsSync(cp) ? (JSON.parse(readFileSync(cp, "utf8")) as string[]) : [];
    if (!liste.includes(PSEU_ID)) liste.push(PSEU_ID);
    writeFileSync(cp, JSON.stringify(liste));
    console.log(`  pseudonymizer aus ${quelle} nach ${ziel} kopiert (${JSON.parse(readFileSync(join(quelle, "manifest.json"), "utf8")).version})`);
  }

  const before = await attachTo("workspace", port, vault).catch(() => null);
  if (before) {
    console.log(`Fenster "${vault}" ist bereits offen — loese app:reload aus, damit Notizen + Plugin frisch geladen werden.`);
    try {
      await before.evaluate(`app.commands.executeCommandById("app:reload"); return true;`);
    } catch (e) {
      console.log(`  app:reload fehlgeschlagen (${e instanceof Error ? e.message : String(e)}) — bitte manuell neu laden.`);
    }
    before.close();
    console.log("Warte, bis das Fenster wieder verbunden werden kann …");
    const back = await waitForWorkspaceWindow(port, vault, 30_000);
    if (back) {
      console.log("Fenster ist zurueck.");
      back.close();
    } else {
      console.log("Fenster kam in 30s nicht zurueck (Timeout) — vor dem naechsten Lauf manuell pruefen.");
    }
  } else {
    console.log(
      `Kein offenes Fenster fuer "${vault}" gefunden. In Obsidian oeffnen (z. B. ueber ` +
        `"Open folder as vault" oder aus einem anderen Fenster via ` +
        `window.electron.ipcRenderer.sendSync("vault-open", ${JSON.stringify(vaultDir)}, false)), ` +
        `dann erneut mit --section starten.`,
    );
  }
}

// ── Vault-Snapshot/Restore (Notizen) — funktioniert fuer jeden Abschnitt gleich ────────────
async function snapshotVault(cdp: Cdp): Promise<Record<string, string>> {
  return cdp.evaluate<Record<string, string>>(
    `
    const out = {};
    for (const f of app.vault.getMarkdownFiles()) out[f.path] = await app.vault.cachedRead(f);
    return out;
  `,
  );
}

async function restoreVault(cdp: Cdp, snapshot: Record<string, string>): Promise<void> {
  await cdp.evaluate(`
    const snap = ${JSON.stringify(snapshot)};
    const current = app.vault.getMarkdownFiles();
    for (const f of current) {
      if (!(f.path in snap)) await app.fileManager.trashFile(f);
    }
    for (const path of Object.keys(snap)) {
      const f = app.vault.getAbstractFileByPath(path);
      if (f) {
        const cur = await app.vault.cachedRead(f);
        if (cur !== snap[path]) await app.vault.modify(f, snap[path]);
      } else {
        await app.vault.create(path, snap[path]);
      }
    }
    return true;
  `);
}

async function snapshotState(cdp: Cdp): Promise<string[]> {
  return cdp.evaluate<string[]>(
    `
    const dir = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].manifest.dir + "/state";
    if (!(await app.vault.adapter.exists(dir))) return [];
    const listing = await app.vault.adapter.list(dir);
    return listing.files ?? [];
  `,
  );
}

async function pruneNewState(cdp: Cdp, before: string[]): Promise<void> {
  await cdp.evaluate(`
    const dir = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].manifest.dir + "/state";
    if (await app.vault.adapter.exists(dir)) {
      const listing = await app.vault.adapter.list(dir);
      const before = ${JSON.stringify(before)};
      for (const f of listing.files ?? []) if (!before.includes(f)) await app.vault.adapter.remove(f);
    }
    return true;
  `);
}

// ── Konto + Discovery (P2) ──────────────────────────────────────────────────
/** Rueckwaerts-Fenster des Abgleichs im Smoke: weit genug, dass feste Fixture-Daten nie herausfallen. */
const FIXTURE_PAST_DAYS = 36500;

async function seedAccount(cdp: Cdp, radicale: RunningServer): Promise<void> {
  await cdp.evaluate(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const account = {
      id: ${JSON.stringify(ACCOUNT_ID)},
      name: ${JSON.stringify(ACCOUNT_NAME)},
      baseUrl: ${JSON.stringify(radicale.baseUrl)},
      username: ${JSON.stringify(radicale.user)},
      secretId: ${JSON.stringify(SECRET_ID)},
    };
    // Die Fixture-Termine tragen feste Daten (September 2026). Mit dem Standardfenster (90 Tage zurueck) fielen sie seit dem
    // 30.11.2026 aus dem Abgleich und sieben Punkte wurden rot; der Lauf weitet das Fenster, Aufraeumen stellt die Settings zurueck.
    plugin.settings = { ...plugin.settings, sync: { ...plugin.settings.sync, pastDays: ${FIXTURE_PAST_DAYS} }, accounts: [...plugin.settings.accounts, account] };
    await plugin.saveSettings();
    app.secretStorage.setSecret(${JSON.stringify(SECRET_ID)}, ${JSON.stringify(radicale.pass)});
    return true;
  `);
}

type Section = "generic" | "pallas" | "todo" | "pseudonymize" | "zugang" | "uebernahme";

interface DiscoverInfo {
  collections: number;
  warnings: number;
  calendarId: string;
  addressbookId: string;
  todoId: string;
}

async function discoverAndMerge(cdp: Cdp): Promise<DiscoverInfo> {
  return cdp.evaluate<DiscoverInfo>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const account = plugin.settings.accounts.find((a) => a.id === ${JSON.stringify(ACCOUNT_ID)});
    const result = await plugin.discoverAccount(account);
    plugin.settingTab.mergeDiscoveredCollections(account, result);
    // NAMENTLICH waehlen, nicht ueber die Reihenfolge: seit dem VTODO-Fixture liegen ZWEI
    // Sammlungen mit kind === "calendar" im Home-Set (Termine und Aufgaben), und Radicale
    // sortiert nicht. Ein .find() auf kind allein zog hier mal die eine, mal die andere.
    // Derselbe Fehler stand im Integrationstest und wurde dort mit 299594e behoben; dieser
    // Zwilling blieb stehen, weil die Task-10-Review nur tests/ ansah.
    const mine = plugin.settings.collections.filter((c) => c.accountId === account.id);
    const cal = mine.find((c) => c.kind === "calendar" && c.displayName === "Kalender");
    const ab = mine.find((c) => c.kind === "addressbook");
    const todo = mine.find((c) => c.kind === "calendar" && c.displayName === "Aufgaben");
    return {
      collections: result.collections.length,
      warnings: result.warnings.length,
      calendarId: cal ? cal.id : "",
      addressbookId: ab ? ab.id : "",
      todoId: todo ? todo.id : "",
    };
  `,
  );
}

// ── P1: Laden ────────────────────────────────────────────────────────────
async function checkP1(cdp: Cdp): Promise<void> {
  try {
    const cmds = await cdp.evaluate<string[]>(
      `return Object.keys(app.commands.commands).filter((k) => k.startsWith(${JSON.stringify(PLUGIN_ID + ":")})).sort();`,
    );
    const headings = await cdp.evaluate<(string | undefined)[] | null>(
      `
      const tab = app.setting?.pluginTabs?.find?.((t) => t.id === ${JSON.stringify(PLUGIN_ID)});
      if (!tab || typeof tab.getSettingDefinitions !== "function") return null;
      return tab.getSettingDefinitions().map((d) => d.heading);
    `,
    );
    // Nicht jede Definition traegt eine Ueberschrift: Einzel-Settings zwischen den Gruppen
    // liefern `undefined`/`null`. Verglichen werden deshalb nur die BENANNTEN Gruppen, in ihrer
    // Reihenfolge — sonst scheitert der Vergleich schon an der Laenge und sagt nichts ueber die
    // Namen aus (gemessen 2026-08-30: 8 Definitionen, davon 6 benannt).
    const named = Array.isArray(headings) ? headings.filter((h): h is string => typeof h === "string" && h.length > 0) : null;
    const matchesOrder = (expected: string[]): boolean => named !== null && named.length === expected.length && expected.every((h, i) => named[i] === h);
    const headingsOk = matchesOrder(SETTING_HEADINGS_DE) || matchesOrder(SETTING_HEADINGS_EN);
    // Seit M4 (Task 6) kommen 5 weitere Kommandos dazu (run-on-note/new-event/new-contact/
    // undo-last-change/push-hand-edits, s. main.ts registerCommands()) — 5 aus M1-M3 + 5 neu = 10,
    // seit M6b dazu `todo-sync` = 11. Die Zahl steht hier bewusst hart: sie ist der einzige
    // Punkt, an dem ein VERSEHENTLICH weggefallenes Kommando auffiele. Wer eines hinzufuegt,
    // zieht sie mit — der Baseline-Lauf vor der Erweiterung meldet das von selbst.
    const ok = cmds.length === 12 && headingsOk; // 12 seit Welle 48 (rebuild-collection)
    record("P1", ok, `${cmds.length} Kommandos, benannte Settings-Gruppen: ${JSON.stringify(named)} (erwartet DE ${JSON.stringify(SETTING_HEADINGS_DE)} oder EN ${JSON.stringify(SETTING_HEADINGS_EN)})`);
  } catch (e) {
    unmeasured("P1", e instanceof Error ? e.message : String(e));
  }
}

// ── P2b: Auth ueber den echten UI-Weg ────────────────────────────────────
// Der Anlass ist derselbe wie bei P2a — der 401-Fehler vom 2026-08-25 —, aber die Luecke ist
// eine andere: P2a und P2 setzen `secretId` und das Geheimnis per `seedAccount` DIREKT, also
// auf einem Weg, den kein Nutzer geht. Genau dort sass der Defekt (0.1.4):
// `SecretComponent.onChange` liefert die ID des Schluesselbund-Eintrags, nicht dessen Wert —
// wer die ID als Passwort speichert, meldet sich mit dem Namen des Eintrags an und bekommt
// von jedem Server 401. `seedAccount` umgeht diesen Rueckruf und kann ihn deshalb nicht
// pruefen; die Zusicherung hier ist folglich NICHT "secretId ist gesetzt" (das waere beim
// 0.1.4-Stand ebenfalls wahr), sondern: **nach dem Weg durch die Oberflaeche antwortet die
// Discovery mit 207 statt 401.**
//
// Gemessen 2026-08-30 in der Gegenprobe (`onChange` auf den 0.1.4-Fehler zurueckgedreht,
// gebaut, deployt, Plugin neu geladen): P2b meldet dann `warf=true, "Zugang verweigert
// (401)", Sammlungen=0` — **bei korrekt gesetzter `secretId`**. Das ist der Beleg fuer die
// Wahl der Zusicherung: der Punkt "secretId ist gesetzt" waere in genau diesem Lauf gruen
// gewesen. P2a und P2 blieben beide gruen, weil sie ueber `seedAccount` laufen — die Luecke,
// um die es hier geht, ist also nicht theoretisch, sondern gemessen.
//
// Drei Dinge, die den Aufbau bestimmen und am 2026-08-30 gemessen wurden:
//   1. Der Tab ist DEKLARATIV (`getSettingDefinitions()`, kein `display()` — s. Kopf von
//      `settings-tab.ts`). Ein bereits offener Tab zeichnet einen neuen Kontostand nicht
//      nach, und `display()` ist wirkungslos. Deshalb wird hier geschlossen und neu geoeffnet.
//   2. Das Settings-DOM haengt zwar in einem EIGENEN Fenster (`ownerDocument !== document`),
//      ist aber ueber `plugin.settingTab.containerEl` aus dem Workspace-Target erreichbar.
//      Das erspart eine zweite Verbindung — und damit die Identitaetsfrage, welches von
//      mehreren Einstellungen-Fenstern man erwischt hat (`attachTo("settings")` trennt nach
//      Vault, nicht nach Fenster).
//   3. Das Passwort ist ein maskiertes Feld der Zeile selbst (Geheimnis-Zeile des Kits): Eingabe plus `change` schreibt es
//      unter der eigenen Id des Kontos in den Schluesselbund; einen Dialog gibt es nicht mehr.
async function checkP2bUiAuth(cdp: Cdp, radicale: RunningServer): Promise<void> {
  const TAB = `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].settingTab.containerEl`;
  const NAME_OF = `((el) => (el.querySelector(".setting-item-name") ? el.querySelector(".setting-item-name").textContent : "").trim())`;
  const ITEM_BY = (labels: string[]) =>
    `[...${TAB}.querySelectorAll(".setting-item")].find((el) => ${JSON.stringify(labels)}.includes(${NAME_OF}(el)))`;
  let angelegt = false;

  try {
    // (1) Einstellungen frisch aufbauen. Schliessen und Oeffnen sind getrennte Aufrufe mit
    //     einer Wartephase dazwischen — Mutation und Warten nicht im selben `evaluate`
    //     (Doktrin aus der Dach-AGENTS.md: warten gehoert auf die Node-Seite).
    await schliesseEinstellungen(cdp);
    await new Promise((r) => setTimeout(r, 400));
    await cdp.evaluate(`app.setting.open(); app.setting.openTabById(${JSON.stringify(PLUGIN_ID)}); return true;`);
    await requireUntil(cdp, ITEM_BY(["Connection", "Verbindung"]), "Konten-Liste nicht gezeichnet");

    // (2) Konto ueber den "+"-Knopf anlegen. Er ist ein `.clickable-icon` mit `aria-label`,
    //     kein <button> — ein Suchen nach <button> geht hier ins Leere.
    const vorher = await cdp.evaluate<number>(`return app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].settings.accounts.length;`);
    await cdp.evaluate(`
      const add = [...${TAB}.querySelectorAll(".clickable-icon")]
        .find((e) => ${JSON.stringify(ADD_ACCOUNT_LABELS)}.includes(e.getAttribute("aria-label")));
      if (!add) throw new Error("Knopf \\"Konto hinzufuegen\\" nicht gefunden");
      add.click();
      return true;
    `);
    angelegt = true;
    await requireUntil(cdp, `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].settings.accounts.length > ${vorher}`, "Add-Knopf hat kein Konto angelegt");
    await requireUntil(cdp, ITEM_BY(FIELD_PASSWORD_LABELS), "Passwort-Zeile nicht gezeichnet");

    // (3) Name, Server-Adresse und Benutzername ueber die Textfelder setzen — mit
    //     `input`-Event, sonst laeuft der `onChange`-Rueckruf des Plugins nicht.
    await cdp.evaluate(`
      const setzen = (labels, wert) => {
        const item = [...${TAB}.querySelectorAll(".setting-item")].find((el) => labels.includes(${NAME_OF}(el)));
        if (!item) throw new Error("Feld nicht gefunden: " + labels[0]);
        const input = item.querySelector("input");
        if (!input) throw new Error("Kein Eingabefeld in: " + labels[0]);
        input.value = wert;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        // Die Server-Adresse gilt erst beim Verlassen des Felds (nie eine halb getippte).
        input.dispatchEvent(new Event("blur"));
      };
      setzen(${JSON.stringify(FIELD_NAME_LABELS)}, ${JSON.stringify(UI_ACCOUNT_NAME)});
      setzen(${JSON.stringify(FIELD_BASEURL_LABELS)}, ${JSON.stringify(radicale.baseUrl)});
      setzen(${JSON.stringify(FIELD_USERNAME_LABELS)}, ${JSON.stringify(radicale.user)});
      return true;
    `);

    // (4) Passwort in das maskierte Feld der Zeile tippen; `change` ist das Verlassen des Felds.
    await cdp.evaluate(`
      const item = [...${TAB}.querySelectorAll(".setting-item")].find((el) => ${JSON.stringify(FIELD_PASSWORD_LABELS)}.includes(${NAME_OF}(el)));
      const input = item && item.querySelector('input[type="password"]');
      if (!input) throw new Error("Kein maskiertes Feld an der Passwort-Zeile");
      input.value = ${JSON.stringify(radicale.pass)};
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    `);
    const secretGesetzt = await requireUntilSecret(cdp, radicale.pass);

    // (5) Die eigentliche Zusicherung: Discovery ueber das UI-eingerichtete Konto.
    const r = await cdp.evaluate<{ threw: boolean; msg: string; collections: number; secretId: string }>(`
      const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
      const account = plugin.settings.accounts.find((a) => a.name === ${JSON.stringify(UI_ACCOUNT_NAME)});
      if (!account) throw new Error("UI-Konto nicht in den Einstellungen");
      let threw = false, msg = "", collections = 0;
      try {
        const result = await plugin.discoverAccount(account);
        collections = result.collections.length;
      } catch (e) {
        threw = true;
        msg = String((e && e.message) || e);
      }
      return { threw, msg, collections, secretId: account.secretId || "" };
    `);
    const ok = !r.threw && r.collections > 0 && r.secretId !== "";
    record("P2b", ok,
      `warf=${r.threw}${r.msg ? `, Meldung: ${JSON.stringify(r.msg.slice(0, 160))}` : ""}, Sammlungen=${r.collections}, secretId=${JSON.stringify(r.secretId)}, Secret hinterlegt=${secretGesetzt}`,
    );
  } catch (e) {
    unmeasured("P2b", e instanceof Error ? e.message : String(e));
  } finally {
    // Aufraeumen im Pruefpunkt selbst, nicht erst am Laufende: das UI-Konto brauchte eine
    // eigene ID, und ein zweites Konto mit denselben Sammlungen wuerde P2 und alles danach
    // an DIESER Hinterlassenschaft scheitern lassen statt an ihrem eigenen Gegenstand.
    if (angelegt) {
      await cdp.evaluate(`
        const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
        const konten = plugin.settings.accounts.filter((a) => a.name === ${JSON.stringify(UI_ACCOUNT_NAME)});
        const weg = konten.map((a) => a.id);
        const geheimnisse = konten.map((a) => a.secretId).filter(Boolean);
        plugin.settings = {
          ...plugin.settings,
          accounts: plugin.settings.accounts.filter((a) => !weg.includes(a.id)),
          collections: plugin.settings.collections.filter((c) => !weg.includes(c.accountId)),
        };
        await plugin.saveSettings();
        for (const id of geheimnisse) ${SECRET_WEG("id")}
        app.setting.close();
        return true;
      `).catch(() => undefined);
      await schliesseEinstellungen(cdp).catch(() => undefined);
    }
  }
}

/** Wartet darauf, dass die Eingabe im Schluesselbund angekommen ist, unter der Id, auf die das Konto verweist.
 *  Die Bedingung laeuft ueber PLUGIN und Schluesselbund, nicht ueber das DOM — genau das ist der Unterschied zwischen
 *  "das Feld sah gut aus" und "es ist angekommen". */
async function requireUntilSecret(cdp: Cdp, pass: string): Promise<boolean> {
  const da = await pollUntil<boolean>(
    cdp,
    `const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
     const a = p.settings.accounts.find((a) => a.name === ${JSON.stringify(UI_ACCOUNT_NAME)});
     return Boolean(a && a.secretId) && app.secretStorage.getSecret(a.secretId) === ${JSON.stringify(pass)};`,
    10_000,
    400,
  );
  return Boolean(da);
}

// ── P2a: Gegenprobe — falsches Passwort MUSS scheitern ───────────────────
// Anlass ist der 401-Fehler vom 2026-08-25 (SecretComponent.onChange liefert die Secret-ID,
// nicht das Passwort — Fix in 0.1.5/0.1.6): kein Test und kein Pruefpunkt hat ihn gesehen.
// Ein Pruefpunkt, der nur den Erfolgsfall kennt, haette auch den kaputten 0.1.4-Stand gruen
// gemeldet — er belegt nicht, dass Auth wirkt, sondern nur, dass irgendetwas antwortet.
// Die Fixture-Auth traegt das: `fixtures/radicale/config` faehrt `htpasswd` + `owner_only`,
// gemessen 2026-08-30 (ohne Header 401, falsches Passwort 401, falscher Benutzer 401,
// test:test 207). Geprueft wird zusaetzlich, dass die Meldung den Status NENNT — eine
// Fehlermeldung, die den Grund verschweigt, hat am 2026-08-29 einen ganzen Tag gekostet
// (s. _docs/LESSONS.md, "Wenn zwei direkte Wege scheitern …").
async function checkP2aAuth(cdp: Cdp, radicale: RunningServer): Promise<void> {
  try {
    const r = await cdp.evaluate<{ threw: boolean; msg: string }>(`
      const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
      const account = plugin.settings.accounts.find((a) => a.id === ${JSON.stringify(ACCOUNT_ID)});
      await app.secretStorage.setSecret(${JSON.stringify(SECRET_ID)}, "definitiv-falsches-passwort");
      let threw = false, msg = "";
      try {
        await plugin.discoverAccount(account);
      } catch (e) {
        threw = true;
        msg = String((e && e.message) || e);
      }
      // Richtiges Passwort zuruecksetzen, sonst scheitert jeder folgende Pruefpunkt an DIESER
      // Manipulation statt an seinem eigenen Gegenstand.
      await app.secretStorage.setSecret(${JSON.stringify(SECRET_ID)}, ${JSON.stringify(radicale.pass)});
      return { threw, msg };
    `);
    const nennt401 = /401/.test(r.msg);
    record("P2a", r.threw && nennt401, `warf=${r.threw}, Meldung nennt 401=${nennt401}, Meldung: ${JSON.stringify(r.msg.slice(0, 200))}`);
  } catch (e) {
    unmeasured("P2a", e instanceof Error ? e.message : String(e));
  }
}

// ── P2: Konto + Discovery ────────────────────────────────────────────────
async function checkP2(info: DiscoverInfo, variant: Section): Promise<void> {
  // DREI Sammlungen seit dem VTODO-Fixture: Kalender, Kontakte, Aufgaben. Die Zahl steht hier
  // ausgeschrieben und nicht als >= 2, damit eine im Fixture verlorene Sammlung auffaellt.
  const ok = info.collections === 3 && info.warnings === 0
    && info.calendarId !== "" && info.addressbookId !== "" && info.todoId !== "";
  record("P2", ok,
    `(${variant}) ${info.collections} Sammlungen, ${info.warnings} Warnungen, Aufgaben-Sammlung ${info.todoId ? "erkannt" : "FEHLT"}`);
}

// ── P2c: Update ─────────────────────────────────────────────────────────
// `seedAccount` legt das Konto so an, wie 0.13.0 es gespeichert hat (Kennung ohne Vault-Salz). Ein Neuladen ist der Moment,
// in dem die neue Fassung den Eintrag uebernimmt: das Konto muss auf die eigene Kennung zeigen, dasselbe Passwort lesen,
// der alte Eintrag bleibt stehen.
async function checkP2cUpdate(cdp: Cdp, radicale: RunningServer): Promise<void> {
  const P = `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]`;
  try {
    await cdp.evaluate(`await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); return true;`);
    await requireUntil(cdp, `${P} && typeof ${P}.discoverAccount === "function" && ${P}.settings.accounts.length > 0`, "Plugin nach dem Neuladen nicht bereit");
    const r = await cdp.evaluate<{ id: string; previous: string; neu: boolean; alt: boolean; sammlungen: number }>(`
      const plugin = ${P};
      const account = plugin.settings.accounts.find((a) => a.id === ${JSON.stringify(ACCOUNT_ID)});
      const result = await plugin.discoverAccount(account);
      return {
        id: account.secretId,
        previous: account.previousSecretId ?? "",
        neu: app.secretStorage.getSecret(account.secretId) === ${JSON.stringify(radicale.pass)},
        alt: app.secretStorage.getSecret(${JSON.stringify(SECRET_ID)}) === ${JSON.stringify(radicale.pass)},
        sammlungen: result.collections.length,
      };
    `);
    record("P2c", r.id !== SECRET_ID && r.id.startsWith(`${SECRET_ID}-`) && r.previous === SECRET_ID && r.neu && r.alt && r.sammlungen === 3, JSON.stringify(r));
  } catch (e) {
    unmeasured("P2c", e instanceof Error ? e.message : String(e));
  }
}

// ── P3: Adoption (nur --section pallas) ─────────────────────────────────
interface ProfileIds {
  contact: string;
  event: string;
}

async function createPallasProfiles(cdp: Cdp): Promise<ProfileIds> {
  return cdp.evaluate<ProfileIds>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const alex = app.vault.getAbstractFileByPath(${JSON.stringify(ALEX_PATH)});
    const zahn = app.vault.getAbstractFileByPath(${JSON.stringify(ZAHN_PATH)});
    if (!alex || !zahn) throw new Error("Fixture-Notizen fehlen (Pallas Alex Aguado / Zahnärztin) — --setup gelaufen?");
    await plugin.createProfileFromNote("contact", alex);
    await plugin.createProfileFromNote("event", zahn);
    const profiles = plugin.settings.profiles;
    return { contact: profiles[profiles.length - 2].id, event: profiles[profiles.length - 1].id };
  `,
  );
}

async function wirePallasCollections(cdp: Cdp, ids: ProfileIds): Promise<void> {
  await cdp.evaluate(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    plugin.settings = {
      ...plugin.settings,
      collections: plugin.settings.collections.map((c) => ({
        ...c,
        enabled: true,
        profileId: c.kind === "addressbook" ? ${JSON.stringify(ids.contact)} : ${JSON.stringify(ids.event)},
      })),
    };
    await plugin.saveSettings();
    return true;
  `);
}

/** Oeffnet die AdoptionModal fuer eine Sammlung und bestaetigt sie mit den VORBELEGTEN
 *  Aktionen (sure/likely -> link, weak -> skip, s. `defaultAction` in adoption-modal.ts) —
 *  ohne Dropdowns umzustellen, klickt also exakt das, was ein Mensch mit "Verknuepfen" ohne
 *  weitere Eingriffe bekaeme. */
async function runAdoption(cdp: Cdp, collectionId: string): Promise<void> {
  await cdp.evaluate(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    await plugin.startAdoption(${JSON.stringify(collectionId)});
    return true;
  `);
  // `.modal-container` ist Obsidians GETEILTE Modal-Wurzel, nicht unsere: jedes Plugin haengt
  // seine Modals dort ein. Dass die drei Zugriffe hier trotzdem treffen, ist eine Eigenschaft
  // der UMGEBUNG, nicht des Codes — im Staging-Vault ist nur calendar-notes aktiv, ein
  // Fremdmodal also praktisch ausgeschlossen. Waere beim Start eines offen, wuerde `opened`
  // sofort true liefern und dessen CTA klicken, und der `closed`-Check unten wuerde NIE true
  // (Meldung "Adoption-Modal schließt nicht", obwohl unseres laengst zu ist).
  // Das ist falsch-ROT, also laut und billig — deshalb bleibt es so. Wer diesen Treiber je gegen
  // einen Vault mit weiteren Plugins laufen laesst, muss vorher haerten: fremde Modals zaehlen,
  // `.pop()` statt des ersten Treffers, Titel pruefen (Referenzform koda-agent `e907f4c`).
  // Geprueft und so entschieden am 2026-08-30 mit der Dach-Session (Task "GUI-Smoke greift
  // geteilte Obsidian-DOM-Regionen").
  const opened = await pollUntil<boolean>(cdp, `return !!document.querySelector(".modal-container .mod-cta") || null;`, 15_000, 300);
  if (!opened) throw new Error(`Adoptions-Modal fuer Sammlung ${collectionId} ist nicht erschienen`);
  await cdp.evaluate(`document.querySelector(".modal-container .mod-cta").click(); return true;`);
  const closed = await pollUntil<boolean>(cdp, `return !document.querySelector(".modal-container") || null;`, 8_000, 200);
  if (!closed) throw new Error("Adoption-Modal schließt nicht (8 s)");
}

async function readFrontmatter(cdp: Cdp, path: string): Promise<Record<string, unknown>> {
  return cdp.evaluate<Record<string, unknown>>(
    `
    const f = app.vault.getAbstractFileByPath(${JSON.stringify(path)});
    if (!f) return {};
    return app.metadataCache.getFileCache(f)?.frontmatter ?? {};
  `,
  );
}

async function checkP3(cdp: Cdp, info: DiscoverInfo): Promise<void> {
  await runAdoption(cdp, info.addressbookId);
  const noticesAfterContacts = await notices(cdp);
  await runAdoption(cdp, info.calendarId);
  const noticesAfterEvents = await notices(cdp);

  const alex = await readFrontmatter(cdp, ALEX_PATH);
  const adac = await readFrontmatter(cdp, ADAC_PATH);
  const zahn = await readFrontmatter(cdp, ZAHN_PATH);

  // Auf den TATSAECHLICHEN Server-UID-Wert pruefen, nicht nur auf Schluesselpraesenz — Alex
  // Aguado.md traegt im Fixture (Plan-Vorgabe) bereits ein `vcard_uid`, das NICHT der echten
  // c4.vcf-UID entspricht; ein reiner Schluessel-Check waere hier ein falsches Gruen.
  const alexLinked = alex["vcard_uid"] === "urn:uuid:5e2f1a9c-0000-4000-8000-000000000001" || alex["dav_uid"] === "urn:uuid:5e2f1a9c-0000-4000-8000-000000000001";
  const zahnLinked = zahn["dav_uid"] === "simple-1@test";
  const adacUntouched = !Object.keys(adac).some((k) => k.startsWith("dav_") || k === "vcard_uid");
  const noErrors = !/fail|fehlgeschlagen|failed/i.test(noticesAfterContacts) && !/fail|fehlgeschlagen|failed/i.test(noticesAfterEvents);

  const ok = alexLinked && zahnLinked && adacUntouched && noErrors;
  record("P3", ok,
    `Alex verknuepft=${alexLinked}, Zahnärztin verknuepft=${zahnLinked}, ADAC unberuehrt=${adacUntouched}; ` +
      `Notices: "${noticesAfterContacts}" | "${noticesAfterEvents}"`,
  );

  // Sync danach: Alex/Zahnärztin werden AKTUALISIERT, nicht neu angelegt — freier Body bleibt.
  // "Nicht neu angelegt" heisst konkret: die Markdown-Dateizahl unter den beiden Pallas-Ordnern
  // aendert sich nicht (ein Fehlschlag der Verknuepfung wuerde sonst eine Datei mit
  // Suffix — "Alex Aguado 1.md" — anlegen, ohne dass alexExists/zahnExists das je bemerken).
  const countFn = `
    const countMd = (folder) => app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(folder + "/")).length;
  `;
  const before = await cdp.evaluate<{ kontakteCount: number; anstehendCount: number; zahnBody: string }>(
    `
    ${countFn}
    const zahn = app.vault.getAbstractFileByPath(${JSON.stringify(ZAHN_PATH)});
    return {
      kontakteCount: countMd(${JSON.stringify(KONTAKTE_FOLDER)}),
      anstehendCount: countMd(${JSON.stringify(ANSTEHEND_FOLDER)}),
      zahnBody: zahn ? await app.vault.cachedRead(zahn) : "",
    };
  `,
  );
  const sync = await cdp.evaluate<{ created: number; updated: number; ok: boolean }>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const r = await plugin.service.runAll();
    return {
      created: r.collections.reduce((n, c) => n + c.counts.created, 0),
      updated: r.collections.reduce((n, c) => n + c.counts.updated, 0),
      ok: r.collections.every((c) => c.ok),
    };
  `,
  );
  const after = await cdp.evaluate<{ kontakteCount: number; anstehendCount: number; zahnBody: string }>(
    `
    ${countFn}
    const zahn = app.vault.getAbstractFileByPath(${JSON.stringify(ZAHN_PATH)});
    return {
      kontakteCount: countMd(${JSON.stringify(KONTAKTE_FOLDER)}),
      anstehendCount: countMd(${JSON.stringify(ANSTEHEND_FOLDER)}),
      zahnBody: zahn ? await app.vault.cachedRead(zahn) : "",
    };
  `,
  );
  // Die drei UNVERKNUEPFTEN Server-Objekte (Florian Brandes, Weihnachten, Teamrunde) legen
  // legitim neue Notizen an — und zwar in genau diesen beiden Ordnern (das Profil aus
  // `createProfileFromNote` uebernimmt den Ordner der Beispielnotiz woertlich). Ein flaches
  // "Anzahl bleibt gleich" waere hier ein falsches Rot. Die scharfe Kondition ist: der
  // Gesamtzuwachs ueber beide Ordner entspricht GENAU `sync.created` — jede zusaetzliche
  // Datei (z. B. "Alex Aguado 1.md" durch einen fehlgeschlagenen Link) würde die Summe ueber
  // diese erwartete Zahl hinaus treiben.
  const kontakteDelta = after.kontakteCount - before.kontakteCount;
  const anstehendDelta = after.anstehendCount - before.anstehendCount;
  const noExtraFileForLinked = kontakteDelta + anstehendDelta === sync.created;
  const bodyKept = after.zahnBody.includes("Vorbereitung");
  const syncOk = sync.ok && sync.updated >= 2 && noExtraFileForLinked && bodyKept;
  record("P3b", syncOk,
    `created=${sync.created} updated=${sync.updated}, Dateizahl Kontakte ${before.kontakteCount}→${after.kontakteCount} (Δ${kontakteDelta}), ` +
      `Anstehend ${before.anstehendCount}→${after.anstehendCount} (Δ${anstehendDelta}), Summe Δ == created=${noExtraFileForLinked}, ` +
      `Body "Vorbereitung…" erhalten=${bodyKept}`,
  );
}

// ── P4-P7: Trockenlauf/Sync/Update/Loeschung/2. Discovery (--section generic) ────────
async function checkP4(cdp: Cdp): Promise<void> {
  const dry = await cdp.evaluate<{ created: number; ok: boolean }>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const r = await plugin.service.runAll({ dryRun: true });
    return { created: r.collections.reduce((n, c) => n + c.counts.created, 0), ok: r.collections.every((c) => c.ok) };
  `,
  );
  record("P4a", dry.created === 5 && dry.ok, `${dry.created} creates im Trockenlauf`);

  const real = await cdp.evaluate<{ created: number; ok: boolean }>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const r = await plugin.service.runAll();
    return { created: r.collections.reduce((n, c) => n + c.counts.created, 0), ok: r.collections.every((c) => c.ok) };
  `,
  );
  const files = await cdp.evaluate<{ events: number; contacts: number; fmKeys: string[] }>(
    `
    const ev = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith("Events/") && f.basename !== "_index");
    const co = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith("Contacts/") && f.basename !== "_index");
    const fm = ev[0] ? Object.keys(app.metadataCache.getFileCache(ev[0])?.frontmatter ?? {}) : [];
    return { events: ev.length, contacts: co.length, fmKeys: fm };
  `,
  );
  const ok = real.created === 5 && real.ok && files.events === 3 && files.contacts === 2;
  record("P4b", ok,
    `${real.created} creates, Events/=${files.events} Contacts/=${files.contacts}, FM-Keys: ${files.fmKeys.join(", ")}`,
  );
}

function davAuthHeader(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
}

async function davPut(radicale: RunningServer, relPath: string, body: string, contentType: string): Promise<number> {
  const url = new URL(relPath, radicale.baseUrl).toString();
  const res = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": contentType, Authorization: davAuthHeader(radicale.user, radicale.pass) },
    body,
  });
  return res.status;
}

async function davDelete(radicale: RunningServer, relPath: string): Promise<number> {
  const url = new URL(relPath, radicale.baseUrl).toString();
  const res = await fetch(url, { method: "DELETE", headers: { Authorization: davAuthHeader(radicale.user, radicale.pass) } });
  return res.status;
}

async function davGet(radicale: RunningServer, relPath: string): Promise<{ status: number; body: string }> {
  const url = new URL(relPath, radicale.baseUrl).toString();
  const res = await fetch(url, { headers: { Authorization: davAuthHeader(radicale.user, radicale.pass) } });
  return { status: res.status, body: await res.text() };
}

const UPDATED_SIMPLE_1 = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Test//DE
BEGIN:VEVENT
UID:simple-1@test
DTSTAMP:20260801T100000Z
DTSTART;TZID=Europe/Berlin:20260901T113000
DTEND;TZID=Europe/Berlin:20260901T130000
SUMMARY:Zahnärztin Dr. Müller
LOCATION:Praxis am Markt\\, Hauptstraße 1
DESCRIPTION:Kontrolle NEU\\nBitte fruehzeitig kommen
URL:https://example.test/termin
STATUS:CONFIRMED
CATEGORIES:arzt,privat
SEQUENCE:3
LAST-MODIFIED:20260803T090000Z
X-CUSTOM-KEEP:ja
END:VEVENT
END:VCALENDAR
`;

async function checkP5(cdp: Cdp, radicale: RunningServer): Promise<void> {
  const status = await davPut(radicale, "test/kalender/simple-1.ics", UPDATED_SIMPLE_1, "text/calendar; charset=utf-8");
  if (status < 200 || status >= 300) {
    unmeasured("P5", `Vorbedingung: PUT simple-1.ics → HTTP ${status}`);
    return;
  }
  const before = await cdp.evaluate<{ etag: string; body: string } | null>(
    `
    const ev = app.vault.getMarkdownFiles().find((f) => f.path.startsWith("Events/") && f.basename !== "_index" && f.basename.includes("Zahn"));
    if (!ev) return null;
    return { etag: String(app.metadataCache.getFileCache(ev)?.frontmatter?.["dav_etag"] ?? ""), body: await app.vault.cachedRead(ev) };
  `,
  );

  await cdp.evaluate(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    await plugin.runAll();
    return true;
  `);
  // `plugin.runAll()` ist im Browser bereits vollstaendig durchgelaufen, aber `metadataCache`
  // aktualisiert `dav_etag` ueber einen eigenen (asynchronen) Vault-Watcher-Zyklus — ein blindes
  // setTimeout(500) hat das geraten statt geprueft. Stattdessen: pollen, bis die Kondition
  // eintrifft (etag hat sich vom Vorher-Stand geloest), Ergebnis fliesst unten in `ok` ein.
  const etagSettled = await pollUntil<boolean>(
    cdp,
    `
    const ev = app.vault.getMarkdownFiles().find((f) => f.path.startsWith("Events/") && f.basename !== "_index" && f.basename.includes("Zahn"));
    const etag = ev ? String(app.metadataCache.getFileCache(ev)?.frontmatter?.["dav_etag"] ?? "") : "";
    return etag !== "" && etag !== ${JSON.stringify(before?.etag ?? "")} || null;
  `,
    5_000,
    200,
  );
  const noticesAfter = await notices(cdp);

  const after = await cdp.evaluate<{ etag: string; body: string; updated: number; handEdited: number } | null>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const last = plugin.service.lastResult();
    const ev = app.vault.getMarkdownFiles().find((f) => f.path.startsWith("Events/") && f.basename !== "_index" && f.basename.includes("Zahn"));
    if (!ev || !last) return null;
    return {
      etag: String(app.metadataCache.getFileCache(ev)?.frontmatter?.["dav_etag"] ?? ""),
      body: await app.vault.cachedRead(ev),
      updated: last.collections.reduce((n, c) => n + c.counts.updated, 0),
      handEdited: last.collections.reduce((n, c) => n + c.handEdited.length, 0),
    };
  `,
  );

  const etagChanged = !!before && !!after && before.etag !== after.etag && after.etag !== "";
  const bodyChanged = !!before && !!after && before.body !== after.body && /NEU/.test(after.body);
  const noErrorNotices = !/EXCEPTION|ERROR|fehlgeschlagen|failed/i.test(noticesAfter);
  const ok = !!etagSettled && !!after && etagChanged && bodyChanged && after.updated >= 1 && after.handEdited === 0 && noErrorNotices;
  record("P5", ok,
    `etagSettled(pollUntil)=${!!etagSettled}, etag ${before?.etag ?? "?"} → ${after?.etag ?? "?"}, updated=${after?.updated ?? "?"}, handEdited=${after?.handEdited ?? "?"}, Notices: "${noticesAfter}"`,
  );
  record("P9", noErrorNotices, `"${noticesAfter}"`);
}

async function checkP6(cdp: Cdp, radicale: RunningServer): Promise<void> {
  const before = await cdp.evaluate<number>( `return app.vault.getMarkdownFiles().filter((f) => f.path.startsWith("Events/") && f.basename !== "_index").length;`);
  const status = await davDelete(radicale, "test/kalender/allday-1.ics");
  if (status < 200 || status >= 300) {
    unmeasured("P6", `Vorbedingung: DELETE allday-1.ics → HTTP ${status}`);
    return;
  }
  const planned = await cdp.evaluate<boolean>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const r = await plugin.service.runAll({ dryRun: true });
    return r.collections.some((c) => c.plans.some((p) => p.op === "delete" && p.mode === "trash"));
  `,
  );
  await cdp.evaluate(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    await plugin.service.runAll();
    return true;
  `,
  );
  const after = await cdp.evaluate<number>( `return app.vault.getMarkdownFiles().filter((f) => f.path.startsWith("Events/") && f.basename !== "_index").length;`);
  const ok = planned && before - after === 1;
  record("P6", ok, `Events/ ${before} → ${after}, delete:trash im Trockenlauf-Plan=${planned}`);
}

async function checkP7(cdp: Cdp): Promise<void> {
  const result = await cdp.evaluate<{ enabledBefore: number; enabledAfter: number; collections: number }>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const account = plugin.settings.accounts.find((a) => a.id === ${JSON.stringify(ACCOUNT_ID)});
    const enabledBefore = plugin.settings.collections.filter((c) => c.accountId === account.id && c.enabled).length;
    const result = await plugin.discoverAccount(account);
    plugin.settingTab.mergeDiscoveredCollections(account, result);
    const enabledAfter = plugin.settings.collections.filter((c) => c.accountId === account.id && c.enabled).length;
    return { enabledBefore, enabledAfter, collections: result.collections.length };
  `,
  );
  // DREI Sammlungen seit dem VTODO-Fixture (Kalender, Kontakte, Aufgaben), davon ZWEI
  // aktiviert: `generic` laesst die Aufgaben-Sammlung bewusst aus. Die eigentliche Aussage
  // des Pruefpunkts ist enabledBefore === enabledAfter — die Sammlungszahl steht daneben,
  // damit ein veraendertes Fixture hier auffaellt und nicht in der Merge-Regel gesucht wird.
  const ok = result.collections === 3 && result.enabledBefore === result.enabledAfter && result.enabledAfter === 2;
  record("P7", ok,
    `aktiviert vorher=${result.enabledBefore} nachher=${result.enabledAfter}, Sammlungen=${result.collections}`);
}

// ── P10-P13: Kommandos ueber die Plugin-API (--section generic, Task 8) ─────────────────
// Alle vier laufen gegen dasselbe Objekt `simple-1@test` (die Zahnärztin-Termin-Notiz aus dem
// Fixture, bereits von P4 angelegt) — `source` wird aus der von P2 discoverten Kalender-Sammlung
// gebildet (`sourceOf` in src/vendor/kit-app/calendar-notes/core/settings.ts: `${accountId}/${collectionId}`), NICHT hart
// codiert, weil die Sammlungs-ID pro Lauf neu vergeben wird.

async function checkP10(cdp: Cdp, radicale: RunningServer, source: string): Promise<void> {
  const uid = "simple-1@test";
  const target = { uid, source };
  const result = await cdp.evaluate<{ planOk: boolean; planError?: string; execOk: boolean; execError?: string; execJson?: string }>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const plan = await plugin.api.plan("event.move", { start: "2026-09-03T09:00:00", end: "2026-09-03T10:00:00", tzid: "Europe/Berlin" }, ${JSON.stringify(target)});
    if ("error" in plan) return { planOk: false, planError: plan.error, execOk: false };
    const exec = await plugin.api.execute(plan);
    if ("error" in exec) return { planOk: true, execOk: false, execError: exec.error, execJson: JSON.stringify(exec).slice(0, 600) };
    return { planOk: true, execOk: !!exec.ok, execJson: JSON.stringify(exec).slice(0, 600) };
  `,
  );
  const get = await davGet(radicale, "test/kalender/simple-1.ics");
  const serverMoved = get.status === 200 && /DTSTART[^\n]*20260903T090000/.test(get.body);
  const fmMoved = await pollUntil<boolean>(
    cdp,
    `
    const ev = app.vault.getMarkdownFiles().find((f) => f.path.startsWith("Events/") && app.metadataCache.getFileCache(f)?.frontmatter?.["dav_uid"] === ${JSON.stringify(uid)});
    const start = ev ? String(app.metadataCache.getFileCache(ev)?.frontmatter?.["start"] ?? "") : "";
    return start.startsWith("2026-09-03") || null;
  `,
    5_000,
    200,
  );
  const ok = result.planOk && result.execOk && serverMoved && !!fmMoved;
  record("P10", ok,
    `plan=${result.planOk} exec=${result.execOk}${result.execError ? ` (${result.execError})` : ""}, Server-GET moved=${serverMoved} (HTTP ${get.status}), Frontmatter moved=${!!fmMoved}`,
  );
}

/** P14: die Befehle `contact.clear-title` / `contact.clear-note` ueber die Plugin-API (plan → execute) gegen den echten Server.
 *  Gegenprobe im selben Punkt: `contact.set-title` mit leerem Wert muss die Pruefung der API abweisen (frueher lief der tote
 *  Loeschzweig nie, der Weg ueber `validateInput` blieb unbemerkt). Kontakt `c3-1@test` traegt TITLE und NOTE (Fixture). */
async function checkP14(cdp: Cdp, radicale: RunningServer, source: string): Promise<void> {
  const target = { uid: "c3-1@test", source };
  const vorher = await davGet(radicale, "test/kontakte/c3-1.vcf");
  const hatVorher = /^TITLE:/m.test(vorher.body) && /^NOTE:/m.test(vorher.body);
  const lauf = await cdp.evaluate<{ title: string; note: string; leer: string }>(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const fuehre = async (id, input) => {
      const plan = await plugin.api.plan(id, input, ${JSON.stringify(target)});
      if ("error" in plan) return "plan-fehler: " + String(plan.error).slice(0, 200);
      const exec = await plugin.api.execute(plan);
      return "error" in exec ? "exec-fehler: " + String(exec.error).slice(0, 200) : (exec.ok ? "ok" : "nicht-ok: " + JSON.stringify(exec).slice(0, 200));
    };
    const title = await fuehre("contact.clear-title", {});
    const note = await fuehre("contact.clear-note", {});
    const leerPlan = await plugin.api.plan("contact.set-title", { title: "" }, ${JSON.stringify(target)});
    return { title, note, leer: "error" in leerPlan ? "abgewiesen" : "ANGENOMMEN" };
  `);
  const nachher = await davGet(radicale, "test/kontakte/c3-1.vcf");
  const titelWeg = nachher.status === 200 && !/^TITLE/m.test(nachher.body);
  const notizWeg = nachher.status === 200 && !/^NOTE/m.test(nachher.body);
  const rest = /^FN:/m.test(nachher.body) && /^ORG:/m.test(nachher.body);
  const ok = hatVorher && lauf.title === "ok" && lauf.note === "ok" && titelWeg && notizWeg && rest && lauf.leer === "abgewiesen";
  record("P14", ok,
    `Vorbedingung TITLE+NOTE=${hatVorher}, clear-title=${lauf.title}, clear-note=${lauf.note}, Server ohne TITLE=${titelWeg}, ohne NOTE=${notizWeg}, FN/ORG erhalten=${rest}, set-title leer=${lauf.leer}`,
  );
}

/** P15: `event.create` mit `notePath` und `alarms` ueber die Plugin-API gegen den echten Server (Task „Neuen Termin an eine bestehende
 *  Note binden“). Die Notiz liegt bewusst AUSSERHALB von `Events/`, wo der Sync sonst eine eigene anlegte: traegt sie danach die
 *  `dav_uid` und gibt es nirgends eine zweite Notiz zu diesem Termin, hat der Anspruch gewirkt. Gegenprobe im selben Punkt: derselbe
 *  Plan noch einmal wird abgewiesen (die Notiz gehoert schon zu einem Termin), und es entsteht kein zweiter Termin. */
async function checkP15(cdp: Cdp, radicale: RunningServer, calendarId: string): Promise<void> {
  const notePath = "Shiro-Termin-Notiz.md";
  const lauf = await cdp.evaluate<{ planError?: string; claim?: string; uid?: string; href?: string; execOk?: boolean; execError?: string }>(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    await app.vault.create(${JSON.stringify(notePath)}, ${JSON.stringify("---\ntype: termin\n---\n\nCheckliste: Unterlagen mitnehmen\n")});
    const plan = await plugin.api.plan("event.create", { title: "Shiro-Test", start: "2026-12-01T10:00:00", end: "2026-12-01T11:00:00", alarms: ["-P1D", "-PT15M"], notePath: ${JSON.stringify(notePath)} }, { new: true, collectionId: ${JSON.stringify(calendarId)} });
    if ("error" in plan) return { planError: plan.error };
    const exec = await plugin.api.execute(plan);
    return { claim: plan.claimsNote && plan.claimsNote.path, uid: plan.claimsNote && plan.claimsNote.uid, href: plan.hrefForPut, execOk: !("error" in exec) && !!exec.ok, execError: "error" in exec ? exec.error : undefined };
  `);
  if (lauf.planError !== undefined || !lauf.uid || !lauf.href) {
    record("P15", false, `plan fehlgeschlagen: ${lauf.planError ?? "ohne Anspruch/UID"}`);
    return;
  }
  const uid = lauf.uid;
  // Wartebedingung: die Notiz traegt die dav_uid (der Resync nach dem PUT schreibt sie).
  const gebunden = await pollUntil<boolean>(
    cdp,
    `
    const f = app.vault.getAbstractFileByPath(${JSON.stringify(notePath)});
    const fm = f ? app.metadataCache.getFileCache(f)?.frontmatter : undefined;
    return fm && fm["dav_uid"] === ${JSON.stringify(uid)} ? true : null;
  `,
    10_000,
    200,
  ).catch(() => null);
  const zaehl = await cdp.evaluate<{ mitUid: number; zweite: number }>(`
    const files = app.vault.getMarkdownFiles();
    const mitUid = files.filter((f) => app.metadataCache.getFileCache(f)?.frontmatter?.["dav_uid"] === ${JSON.stringify(uid)}).length;
    const zweite = files.filter((f) => f.path !== ${JSON.stringify(notePath)} && f.basename.includes("Shiro-Test")).length;
    return { mitUid, zweite };
  `);
  const server = await davGet(radicale, lauf.href);
  const alarme = (server.body.match(/BEGIN:VALARM/g) ?? []).length;
  const trigger = /TRIGGER:-P1D/.test(server.body) && /TRIGGER:-PT15M/.test(server.body);
  const nochmal = await cdp.evaluate<string>(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const plan = await plugin.api.plan("event.create", { title: "Shiro-Test", start: "2026-12-01T10:00:00", notePath: ${JSON.stringify(notePath)} }, { new: true, collectionId: ${JSON.stringify(calendarId)} });
    return "error" in plan ? "abgewiesen: " + String(plan.error).slice(0, 120) : "ANGENOMMEN";
  `);
  const ok = lauf.execOk === true && lauf.claim === notePath && gebunden === true && zaehl.mitUid === 1 && zaehl.zweite === 0
    && server.status === 200 && alarme === 2 && trigger && nochmal.startsWith("abgewiesen");
  record("P15", ok,
    `exec=${lauf.execOk}${lauf.execError ? ` (${lauf.execError})` : ""}, Anspruch=${lauf.claim}, Notiz traegt dav_uid=${gebunden === true}, Notizen mit der UID=${zaehl.mitUid} (erwartet 1), zweite Notiz "Shiro-Test"=${zaehl.zweite} (erwartet 0), Server HTTP ${server.status} VALARM=${alarme} (erwartet 2, Ausloeser ok=${trigger}), zweite Ausfuehrung ${nochmal}`,
  );
}

/** Zustandsbild fuer den sporadischen P11/P12-Wackler (Task „GUI-Smoke P11 und P12 sind sporadisch rot“): bei Rot das
 *  Ergebnis von `execute`, die Notiz-Datei so, wie sie auf der Platte steht (NICHT aus dem metadataCache), und den
 *  Collection-State des Objekts. Trennt „Plugin hat nicht geschrieben“ von „Cache hinkt“. */
async function dumpZustand(cdp: Cdp, source: string, uid: string, label: string, execJson: string | undefined): Promise<void> {
  const dump = await cdp
    .evaluate<string>(`
      const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
      const state = await plugin.deps.stateStore.load(${JSON.stringify(source)});
      const obj = Object.entries(state.objects).filter(([, o]) => o.uid === ${JSON.stringify(uid)}).map(([hp, o]) => ({ hp, etag: o.etag, notes: Object.fromEntries(Object.entries(o.notes).map(([k, n]) => [k, { path: n.path, hashLen: n.hash.length }])), at: o.at }));
      const files = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith("Events/"));
      const disk = [];
      for (const f of files) {
        const raw = await app.vault.adapter.read(f.path);
        if (raw.includes(${JSON.stringify(uid)})) disk.push({ path: f.path, frontmatter: raw.split("---")[1] });
      }
      return JSON.stringify({ stateObjects: obj, snapshotEtags: state.snapshot.etags, disk });
    `)
    .catch((e: unknown) => "Zustand nicht lesbar: " + String(e));
  console.log(`DEBUG ${label} exec=${execJson ?? "(kein)"}\nDEBUG ${label} zustand=${dump}`);
}

async function checkP11(cdp: Cdp, radicale: RunningServer, source: string): Promise<void> {
  const uid = "simple-1@test";
  const target = { uid, source };
  const result = await cdp.evaluate<{
    planOk: boolean;
    inviteRoute?: string;
    execOk: boolean;
    execError?: string;
    route?: string;
    icsHasMethod?: boolean;
    icsHasAttendee?: boolean;
    icsSample?: string;
    execJson?: string;
  }>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const plan = await plugin.api.plan("event.add-attendee", { email: "kim@example.test", name: "Kim" }, ${JSON.stringify(target)});
    if ("error" in plan) return { planOk: false, execOk: false, icsSample: "plan-error:" + plan.error };
    const exec = await plugin.api.execute(plan);
    if ("error" in exec) return { planOk: true, inviteRoute: plan.inviteRoute, execOk: false, execError: exec.error, execJson: JSON.stringify(exec).slice(0, 600) };
    const ics = exec.invite?.ics ?? "";
    return {
      execJson: JSON.stringify({ ...exec, invite: exec.invite ? { route: exec.invite.route } : undefined }).slice(0, 600),
      planOk: true,
      inviteRoute: plan.inviteRoute,
      execOk: !!exec.ok,
      route: exec.invite?.route,
      icsHasMethod: ics.includes("METHOD:REQUEST"),
      // RFC5545-Zeilenfaltung entfalten (CRLF/LF + Leerzeichen/Tab) — eine lange ATTENDEE-Zeile
      // (CN + PARTSTAT + ROLE + RSVP) bricht bei 75 Oktetten oft genau vor "mailto:", die
      // E-Mail landet dann auf der naechsten physischen Zeile.
      icsHasAttendee: /ATTENDEE[^\\n]*kim@example\\.test/i.test(ics.replace(/\\r?\\n[ \\t]/g, "")),
      icsSample: ics,
    };
  `,
  );
  const get = await davGet(radicale, "test/kalender/simple-1.ics");
  const unfold = (ics: string): string => ics.replace(/\r?\n[ \t]/g, "");
  const serverHasAttendee = get.status === 200 && /ATTENDEE[^\n]*kim@example\.test/i.test(unfold(get.body));
  const ok =
    result.planOk &&
    result.execOk &&
    result.inviteRoute === "ics" &&
    result.route === "ics" &&
    !!result.icsHasMethod &&
    !!result.icsHasAttendee &&
    serverHasAttendee;
  if (!ok) {
    console.log("DEBUG P11 icsSample:\n" + (result.icsSample ?? "") + "\nDEBUG P11 server body:\n" + get.body);
    await dumpZustand(cdp, source, uid, "P11", result.execJson);
  }
  record("P11", ok,
    `plan.inviteRoute=${result.inviteRoute}, exec.invite.route=${result.route}, METHOD:REQUEST=${result.icsHasMethod}, ATTENDEE kim im .ics=${result.icsHasAttendee}, Server hat ATTENDEE=${serverHasAttendee}${result.execError ? `, execError=${result.execError}` : ""}`,
  );
}

/** Extrahiert den DTSTART-Zeitwert (Ganzzahl `YYYYMMDDTHHMMSS`) aus einem VEVENT — verwendet
 *  von P10/P12, um den Server-Stand VOR/NACH einer Aenderung zu vergleichen, ohne einen
 *  Fixture-Wert hart zu codieren (`simple-1@test` kann zu Laufzeitbeginn bereits vom
 *  frueher gelaufenen P5-Update abweichen, s. Kommentar bei `checkP12`). */
function extractDtstart(ics: string): string | undefined {
  // NUR innerhalb des VEVENT suchen — ein VTIMEZONE traegt in seinen STANDARD/DAYLIGHT-
  // Unterkomponenten ebenfalls ein `DTSTART` (die Regelbeginn-Zeit der Zeitzonenregel, z. B.
  // `DTSTART:20001029T040000`), das sonst als erstes trifft und die Fixture-DTSTART verdeckt.
  const vevent = /BEGIN:VEVENT[\s\S]*?END:VEVENT/.exec(ics)?.[0] ?? ics;
  return /DTSTART[^\n]*:(\d{8}T\d{6})/.exec(vevent)?.[1];
}

// P12 (Undo): seit Fix-Runde 1 (Punkt 0, `src/vendor/kit-app/calendar-notes/core/commands/undo.ts::UNDO_LAST_COMMAND`) ist
// `undo.last` ein regulaerer Registry-Eintrag und damit ueber `plugin.api.plan("undo.last", …)`
// erreichbar — kein Sonderpfad mehr noetig. Laeuft bewusst DIREKT NACH P10 (nicht nach P11):
// P10 verschiebt `simple-1@test`, wodurch `state.objects[…].history[0]` genau den
// VOR-P10-Stand traegt — der Undo-Plan stellt den VOR-P10-DTSTART wieder her. `beforeDtstart`
// wird vom Aufrufer VOR `checkP10` gemessen (nicht aus der Fixture geraten): P5 laeuft in
// derselben Sektion vorher und aendert `simple-1.ics` bereits einmal serverseitig — die
// Fixture-Zeit `20260901T100000` ist zum Zeitpunkt von P10/P12 also NICHT mehr der Ist-Stand.
// Liefe P12 erst NACH P11 (Teilnehmer-Zusage), waere das letzte Verlauf-Element die
// Attendee-Aenderung, nicht mehr die Verschiebung — der Test bliebe gueltig, aber "DTSTART
// zurueck auf VOR-P10" nicht mehr die richtige Formulierung.
async function checkP12(cdp: Cdp, radicale: RunningServer, source: string, beforeDtstart: string | undefined): Promise<void> {
  const uid = "simple-1@test";
  const target = { uid, source };
  const result = await cdp.evaluate<{ planOk: boolean; planError?: string; execOk: boolean; execError?: string; execJson?: string }>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const plan = await plugin.api.plan("undo.last", {}, ${JSON.stringify(target)});
    if ("error" in plan) return { planOk: false, planError: plan.error, execOk: false };
    const exec = await plugin.api.execute(plan);
    if ("error" in exec) return { planOk: true, execOk: false, execError: exec.error, execJson: JSON.stringify(exec).slice(0, 600) };
    return { planOk: true, execOk: !!exec.ok, execJson: JSON.stringify(exec).slice(0, 600) };
  `,
  );
  const get = await davGet(radicale, "test/kalender/simple-1.ics");
  const serverRestored = get.status === 200 && beforeDtstart !== undefined && get.body.includes(beforeDtstart);
  if (!serverRestored) console.log(`DEBUG P12 beforeDtstart=${beforeDtstart} get.body:\n` + get.body);
  // "20260901T113000" → "2026-09-01" (Frontmatter-`start` ist ISO, der Server-Wert Basic-Format).
  const beforeDatePrefix = beforeDtstart ? `${beforeDtstart.slice(0, 4)}-${beforeDtstart.slice(4, 6)}-${beforeDtstart.slice(6, 8)}` : undefined;
  const fmRestored = await pollUntil<boolean>(
    cdp,
    `
    const ev = app.vault.getMarkdownFiles().find((f) => f.path.startsWith("Events/") && app.metadataCache.getFileCache(f)?.frontmatter?.["dav_uid"] === ${JSON.stringify(uid)});
    const start = ev ? String(app.metadataCache.getFileCache(ev)?.frontmatter?.["start"] ?? "") : "";
    return (${JSON.stringify(beforeDatePrefix)} && start.startsWith(${JSON.stringify(beforeDatePrefix)})) || null;
  `,
    5_000,
    200,
  );
  if (!fmRestored) {
    const dbg = await cdp.evaluate<string>(`
      const ev = app.vault.getMarkdownFiles().find((f) => f.path.startsWith("Events/") && app.metadataCache.getFileCache(f)?.frontmatter?.["dav_uid"] === ${JSON.stringify(uid)});
      return JSON.stringify({ path: ev?.path, fm: ev ? app.metadataCache.getFileCache(ev)?.frontmatter : null });
    `);
    console.log(`DEBUG P12 beforeDatePrefix=${beforeDatePrefix} fm=` + dbg);
    await dumpZustand(cdp, source, uid, "P12", result.execJson);
  }
  const ok = result.planOk && result.execOk && serverRestored && !!fmRestored;
  record("P12", ok,
    `plan=${result.planOk} exec=${result.execOk}${result.execError ? ` (${result.execError})` : ""}, Server-GET restored=${serverRestored} (HTTP ${get.status}), Frontmatter restored=${!!fmRestored}`,
  );
}

/** P16: ein weiteres Gerät hat die Notizen (Vault-Sync) und `data.json`, aber keinen Stand unter `state/`. Nachgestellt durch Löschen der Stand-Dateien und
 *  Verwerfen von ctag/syncToken (alle Objekte kommen erneut, der ungünstigste Fall). Danach ein neuer Serverstand: das nie geschriebene Feld muss bleiben. */
async function checkP16(cdp: Cdp, radicale: RunningServer): Promise<void> {
  const vorher = await cdp.evaluate<string | null>(`
    const f = app.vault.getMarkdownFiles().find((x) => app.metadataCache.getFileCache(x)?.frontmatter?.["dav_uid"] === "c3-1@test");
    if (!f) return null;
    await app.fileManager.processFrontMatter(f, (fm) => { fm["email"] = "hand@example.test"; fm["job_title"] = "von Hand"; });
    return f.path;
  `);
  if (!vorher) return unmeasured("P16", "Vorbedingung: keine Notiz zu c3-1@test (P4b nicht gelaufen)");
  const lese = async (): Promise<{ email: string; job: string; url: string }> =>
    cdp.evaluate(`
      const f = app.vault.getFileByPath(${JSON.stringify(vorher)});
      const fm = app.metadataCache.getFileCache(f)?.frontmatter ?? {};
      return { email: String(fm["email"] ?? ""), job: String(fm["job_title"] ?? ""), url: String(fm["website"] ?? "") };
    `);
  await pollUntil<boolean>(cdp, `return app.metadataCache.getFileCache(app.vault.getFileByPath(${JSON.stringify(vorher)}))?.frontmatter?.["email"] === "hand@example.test" || null;`, 5_000, 200);
  const erster = await cdp.evaluate<{ ok: boolean; handEdited: boolean }>(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const dir = plugin.manifest.dir + "/state";
    for (const f of (await app.vault.adapter.list(dir)).files) await app.vault.adapter.remove(f);
    plugin.settings = { ...plugin.settings, collections: plugin.settings.collections.map(({ ctag: _c, syncToken: _s, ...rest }) => rest) };
    await plugin.saveSettings();
    const r = await plugin.service.runAll();
    return { ok: r.collections.every((c) => c.ok), handEdited: r.collections.some((c) => c.handEdited.some((h) => h.path === ${JSON.stringify(vorher)})) };
  `);
  await new Promise((r) => setTimeout(r, 1000));
  const a = await lese();
  const server = await davGet(radicale, "test/kontakte/c3-1.vcf");
  const geaendert = server.body.replace(/^URL:.*$/m, "URL:https://neu.example.test");
  const status = await davPut(radicale, "test/kontakte/c3-1.vcf", geaendert, "text/vcard; charset=utf-8");
  await cdp.evaluate(`await app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].service.runAll(); return true;`);
  const zweitesOk = await pollUntil<boolean>(cdp, `return String(app.metadataCache.getFileCache(app.vault.getFileByPath(${JSON.stringify(vorher)}))?.frontmatter?.["website"] ?? "").includes("neu.example") || null;`, 5_000, 200);
  const b = await lese();
  const ok = erster.ok && erster.handEdited && a.email === "hand@example.test" && a.job === "von Hand" && status >= 200 && status < 300 && !!zweitesOk && b.job === "von Hand";
  record("P16", ok,
    `1. Lauf: ok=${erster.ok} handEdited=${erster.handEdited} email=${a.email} job_title=${a.job}; 2. Serverstand (PUT ${status}, angekommen=${!!zweitesOk}): job_title=${b.job} email=${b.email}`,
  );
}

/** P17: Obsidian speichert einen offenen Editor erst nach rund zwei Sekunden. Nachgestellt durch Stilllegen von `requestSave` an der Ansicht, damit der getippte Text
 *  sicher nicht auf der Platte steht; `save()` bleibt echt. Die Gegenprobe legt zusätzlich `save()` still und muss die Notiz im Papierkorb finden. */
async function checkP17(cdp: Cdp, radicale: RunningServer): Promise<void> {
  const lauf = async (uid: string, ohneSave: boolean, tippen = true): Promise<{ vorher: boolean; vorhanden: boolean; getippt: boolean; meldung: string } | string> => {
    const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//DE", "BEGIN:VEVENT", `UID:${uid}`, "DTSTAMP:20260801T100000Z", "DTSTART:20261115T100000Z", "DTEND:20261115T110000Z", `SUMMARY:${uid.split("@")[0]}`, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
    const put = await davPut(radicale, `test/kalender/${uid.split("@")[0]}.ics`, ics, "text/calendar; charset=utf-8");
    if (put < 200 || put >= 300) return `PUT → HTTP ${put}`;
    await cdp.evaluate(`await app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].service.runAll(); return true;`);
    const path = await pollUntil<string>(cdp, `return app.vault.getMarkdownFiles().find((x) => app.metadataCache.getFileCache(x)?.frontmatter?.["dav_uid"] === ${JSON.stringify(uid)})?.path ?? null;`, 5_000, 200);
    if (!path) return "keine gespiegelte Notiz";
    const del = await davDelete(radicale, `test/kalender/${uid.split("@")[0]}.ics`);
    if (del < 200 || del >= 300) return `DELETE → HTTP ${del}`;
    return cdp.evaluate(`
      const file = app.vault.getFileByPath(${JSON.stringify(path)});
      const leaf = app.workspace.getLeaf(true);
      await leaf.openFile(file, { state: { mode: "source" } });
      const view = leaf.view;
      view.requestSave = () => {};
      if (${String(ohneSave)}) view.save = async () => {};
      if (${String(tippen)}) view.editor.replaceRange("\\nGETIPPT-P17", { line: view.editor.lastLine(), ch: view.editor.getLine(view.editor.lastLine()).length });
      const vorher = !(await app.vault.adapter.read(file.path)).includes("GETIPPT-P17");
      const r = await app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].service.runAll();
      const vorhanden = await app.vault.adapter.exists(${JSON.stringify(path)});
      const getippt = vorhanden && (await app.vault.adapter.read(${JSON.stringify(path)})).includes("GETIPPT-P17");
      leaf.detach();
      return { vorher, vorhanden, getippt, meldung: JSON.stringify(r.collections.map((c) => ({ ok: c.ok, error: c.error }))) };
    `);
  };
  const fall = await lauf("p17a@test", false);
  if (typeof fall === "string") return unmeasured("P17", `Vorbedingung: ${fall}`);
  const fest = await lauf("p17b@test", true);
  if (typeof fest === "string") return unmeasured("P17", `Vorbedingung ohne save(): ${fest}`);
  const gegen = await lauf("p17c@test", false, false);
  if (typeof gegen === "string") return unmeasured("P17", `Vorbedingung Gegenprobe: ${gegen}`);
  if (!fall.vorher || !fest.vorher) return unmeasured("P17", "Vorbedingung: der getippte Text stand schon vor dem Abgleich auf der Platte");
  const gemeldet = fest.meldung.includes('"ok":false');
  record("P17", fall.vorhanden && fall.getippt && fest.vorhanden && gemeldet && !gegen.vorhanden,
    `mit save(): Notiz da=${fall.vorhanden}, Text auf der Platte=${fall.getippt}; ohne save(): Notiz da=${fest.vorhanden}, Sammlung meldet Fehler=${gemeldet}; Gegenprobe ohne Getipptes: Notiz da=${gegen.vorhanden}; Lauf ohne save(): ${fest.meldung.slice(0, 260)}`);
}

/** P18: der Abbruch ohne Schreiben, auf den `assertUnchanged` baut, war nur am Quelltext belegt. Geschlossene Datei und offener Editor mit ungespeichertem Text. */
async function checkP18(cdp: Cdp): Promise<void> {
  const r = await cdp.evaluate<{ warf: boolean; gleich: boolean; mtime: boolean; gegen: boolean; offenWarf: boolean; offenFeld: boolean; offenText: boolean; offenBytes: boolean }>(`
    const inhalt = "---\\n# Kommentar\\ntags: [a,  b]\\nname: \\"x\\"\\n---\\nKörper\\n";
    const file = await app.vault.create("P18.md", inhalt);
    const wirf = async () => { try { await app.fileManager.processFrontMatter(file, (fm) => { fm.neu = 1; delete fm.name; throw new Error("P18"); }); return false; } catch (e) { return e.message === "P18"; } };
    await new Promise((r) => setTimeout(r, 1100));
    const m0 = (await app.vault.adapter.stat(file.path)).mtime;
    const warf = await wirf();
    await new Promise((r) => setTimeout(r, 500));
    const gleich = (await app.vault.adapter.read(file.path)) === inhalt;
    const mtime = (await app.vault.adapter.stat(file.path)).mtime === m0;
    const leaf = app.workspace.getLeaf(true);
    await leaf.openFile(file, { state: { mode: "source" } });
    const view = leaf.view;
    const original = view.requestSave;
    view.requestSave = () => {};
    view.editor.replaceRange("GETIPPT", { line: view.editor.lastLine(), ch: 0 });
    const offenWarf = await wirf();
    await new Promise((r) => setTimeout(r, 500));
    const offen = await app.vault.adapter.read(file.path);
    const offenFeld = !offen.includes("neu:") && offen.includes("name:");
    const offenText = view.editor.getValue().includes("GETIPPT");
    const offenBytes = offen === inhalt;
    view.requestSave = original;
    leaf.detach();
    await app.fileManager.processFrontMatter(file, (fm) => { fm.neu = 1; });
    const gegen = (await app.vault.adapter.read(file.path)).includes("neu: 1");
    await app.vault.delete(file);
    return { warf, gleich, mtime, gegen, offenWarf, offenFeld, offenText, offenBytes };
  `);
  record("P18", r.warf && r.gleich && r.mtime && r.gegen && r.offenWarf && r.offenFeld && r.offenText, JSON.stringify(r));
}

const syncJetzt = (cdp: Cdp): Promise<boolean> => cdp.evaluate(`return (await app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].service.runAll()).collections.every((c) => c.ok);`);

/** P19: Verglichen wird der Stand am Server vor und nach dem Befehl, beide so, wie Radicale sie ausliefert. TITLE und REV sind ausgenommen. */
async function checkP19(cdp: Cdp, radicale: RunningServer, source: string): Promise<void> {
  const uid = "p19@test", href = "test/kontakte/p19.vcf";
  const vcf = ["BEGIN:VCARD", "VERSION:3.0", `UID:${uid}`, "FN:Kim Probe", "N:Probe;Kim;;;", "ORG:Erste Firma;Technik", "ORG:Zweite Firma", "TITLE:Leitung", "TZ:Europe/Berlin", "NOTE:Erste Notiz", "NOTE:Zweite Notiz", "X-PROBE:a\\;b\\,c", "END:VCARD", ""].join("\r\n");
  const put = await davPut(radicale, href, vcf, "text/vcard; charset=utf-8");
  if (put < 200 || put >= 300 || !(await syncJetzt(cdp))) return unmeasured("P19", `Vorbedingung: PUT → HTTP ${put} oder Abgleich nicht grün`);
  const zeilen = (vcard: string): string[] => vcard.replace(/\r?\n[ \t]/g, "").split(/\r?\n/).filter((z) => z !== "" && !/^(TITLE|REV)\b/.test(z)).sort();
  const vorher = await davGet(radicale, href);
  const befehl = await cdp.evaluate<string>(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const plan = await plugin.api.plan("contact.set-title", { title: "Neue Aufgabe" }, ${JSON.stringify({ uid, source })});
    if ("error" in plan) return "plan-fehler: " + String(plan.error).slice(0, 200);
    const exec = await plugin.api.execute(plan);
    return "error" in exec ? "exec-fehler: " + String(exec.error).slice(0, 200) : (exec.ok ? "ok" : "nicht-ok");
  `);
  const nachher = await davGet(radicale, href);
  const alt = zeilen(vorher.body), neu = zeilen(nachher.body);
  const vollstaendig = alt.filter((z) => /^(ORG|NOTE)\b/.test(z)).length === 4 && alt.some((z) => z.startsWith("TZ"));
  if (!vollstaendig) return unmeasured("P19", `Vorbedingung: Radicale lieferte nicht alle Zeilen: ${alt.join(" | ").slice(0, 400)}`);
  record("P19", befehl === "ok" && /^TITLE:Neue Aufgabe/m.test(nachher.body) && JSON.stringify(alt) === JSON.stringify(neu),
    `Befehl=${befehl}; weg: ${JSON.stringify(alt.filter((z) => !neu.includes(z)))}; neu: ${JSON.stringify(neu.filter((z) => !alt.includes(z)))}`);
}

/** P31: Die Adresse liegt unter `.test` und löst nie auf. Gezählt wird in der Leseansicht; die Kontrolle ist die eigene Einbettung, die als Einbettung gezeichnet werden muss. */
async function checkP31(cdp: Cdp, radicale: RunningServer): Promise<void> {
  const uid = "p31@test", bild = "https://bild.example.test/p31.png";
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//DE", "BEGIN:VEVENT", `UID:${uid}`, "DTSTAMP:20260801T100000Z", "DTSTART:20261116T100000Z", "DTEND:20261116T110000Z", "SUMMARY:P31", `DESCRIPTION:Vorher ![Lageplan](${bild}) nachher ![[eigenes-p31.png]]`, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
  const put = await davPut(radicale, "test/kalender/p31.ics", ics, "text/calendar; charset=utf-8");
  if (put < 200 || put >= 300 || !(await syncJetzt(cdp))) return unmeasured("P31", `Vorbedingung: PUT → HTTP ${put} oder Abgleich nicht grün`);
  const path = await pollUntil<string>(cdp, `return app.vault.getMarkdownFiles().find((x) => app.metadataCache.getFileCache(x)?.frontmatter?.["dav_uid"] === ${JSON.stringify(uid)})?.path ?? null;`, 5_000, 200);
  if (!path) return unmeasured("P31", "Vorbedingung: keine gespiegelte Notiz");
  const r = await cdp.evaluate<{ text: string; netz: number; eigene: number; adresse: boolean }>(`
    const file = app.vault.getFileByPath(${JSON.stringify(path)});
    const leaf = app.workspace.getLeaf(true);
    await leaf.openFile(file, { state: { mode: "preview" } });
    const el = leaf.view.containerEl;
    for (let i = 0; i < 40 && !el.querySelector(".markdown-preview-view .internal-embed"); i++) await new Promise((r) => setTimeout(r, 100));
    const out = { text: await app.vault.adapter.read(file.path), netz: el.querySelectorAll('.markdown-preview-view img[src^="http"]').length, eigene: el.querySelectorAll(".markdown-preview-view .internal-embed").length, adresse: (el.querySelector(".markdown-preview-view")?.textContent ?? "").includes(${JSON.stringify(bild)}) };
    leaf.detach();
    return out;
  `);
  if (r.eigene === 0) return unmeasured("P31", "Vorbedingung: Die Leseansicht zeigt die eigene Einbettung nicht, sie ist nicht fertig gezeichnet");
  record("P31", r.netz === 0 && r.adresse && !r.text.includes("![Lageplan]") && r.text.includes("![[eigenes-p31.png]]"),
    `Netzbilder=${r.netz}, eigene Einbettungen=${r.eigene}, Adresse als Text=${r.adresse}`);
}

/** P32: Serie mit einer Notiz je Vorkommen. Der Titel kommt aus SMOKE_SERIENTITEL, sonst ein gewöhnlicher; verglichen wird, ob der Link zur Serie
 *  dasselbe unsichtbare Zeichen trägt wie das Feld title derselben Notiz, vor und nach einer Änderung des Titels am Server. */
async function checkP32(cdp: Cdp, radicale: RunningServer, calendarId: string): Promise<void> {
  const uid = "p32@test", titel = process.env["SMOKE_SERIENTITEL"] ?? "Probe P32", ZEICHEN = "\u2060";
  const start = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
  const sende = (summary: string, seq: number): Promise<number> =>
    davPut(radicale, "test/kalender/p32.ics", ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//DE", "BEGIN:VEVENT", `UID:${uid}`, `SEQUENCE:${seq}`, "DTSTAMP:20260801T100000Z", `DTSTART:${start}T100000Z`, `DTEND:${start}T110000Z`, "RRULE:FREQ=WEEKLY;COUNT=3", `SUMMARY:${summary}`, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n"), "text/calendar; charset=utf-8");
  await cdp.evaluate(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    plugin.settings = { ...plugin.settings, collections: plugin.settings.collections.map((c) => c.id === ${JSON.stringify(calendarId)} ? { ...c, expandSeries: true } : c) };
    await plugin.saveSettings(); return true;
  `);
  const lies = async (): Promise<{ title: string; series: string }[]> => {
    await new Promise((r) => setTimeout(r, 1500));
    const texte = await cdp.evaluate<string[]>(`
      const out = [];
      for (const f of app.vault.getMarkdownFiles()) { const fm = app.metadataCache.getFileCache(f)?.frontmatter; if (fm?.["dav_uid"] === ${JSON.stringify(uid)} && fm["dav_recurrence_id"]) out.push(await app.vault.adapter.read(f.path)); }
      return out;
    `);
    const feld = (text: string, key: string): string => new RegExp(`^${key}: .*(?:\\n[ \\t]+.*)*`, "m").exec(text)?.[0] ?? "";
    return texte.map((x) => ({ title: feld(x, "title"), series: feld(x, "series") }));
  };
  const put1 = await sende(titel, 0), ok1 = await syncJetzt(cdp), a = await lies();
  const put2 = await sende(`${titel} neu`, 1), ok2 = await syncJetzt(cdp), b = await lies();
  if (put1 >= 300 || put2 >= 300 || !ok1 || !ok2 || a.length !== 3 || b.length !== 3) return unmeasured("P32", `Vorbedingung: PUT ${put1}/${put2}, Abgleich ${ok1}/${ok2}, Vorkommen ${a.length}/${b.length}`);
  const gleich = (n: { title: string; series: string }): boolean => n.series !== "" && n.series.includes(ZEICHEN) === n.title.includes(ZEICHEN);
  record("P32", a.every(gleich) && b.every(gleich) && b.every((n) => n.series.includes(" neu")),
    `Titel mit Zeichen=${a.filter((n) => n.title.includes(ZEICHEN)).length}/3, Link gleich geschrieben: angelegt ${a.filter(gleich).length}/3, nach neuem Titel ${b.filter(gleich).length}/3, Link nennt den neuen Titel ${b.filter((n) => n.series.includes(" neu")).length}/3`);
}

async function checkP13(cdp: Cdp): Promise<void> {
  const result = await cdp.evaluate<{
    eventsHasSimple1: boolean;
    contactsHasBrandes: boolean;
    toolCount: number;
    providerTools: string;
    commandCount: number;
    toolNamesHaveDot: boolean;
  }>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const events = await plugin.api.events({ from: "2026-09-01", to: "2026-09-30" });
    const contacts = await plugin.api.contacts({ query: "Brandes" });
    const tools = plugin.api.commandTools();
    const providerTools = plugin.api.tools({ lang: "en" });
    const commands = plugin.api.commands();
    return {
      eventsHasSimple1: Array.isArray(events) && events.some((e) => e.uid === "simple-1@test"),
      contactsHasBrandes: Array.isArray(contacts) && contacts.some((c) => /florian brandes/i.test(c.data?.fn ?? "")),
      toolCount: Array.isArray(tools) ? tools.length : -1,
      providerTools: Array.isArray(providerTools) ? providerTools.map((t) => t.name + (t.writes ? "!" : "")).join(",") : "",
      commandCount: Array.isArray(commands) ? commands.length : -1,
      toolNamesHaveDot: Array.isArray(tools) && tools.some((t) => t.name.includes(".")),
    };
  `,
  );
  const ok =
    result.eventsHasSimple1 &&
    result.contactsHasBrandes &&
    result.toolCount === result.commandCount &&
    result.toolCount > 0 &&
    result.providerTools === "list_events,list_contacts,get_item,create_event!,move_event!,update_contact!" &&
    !result.toolNamesHaveDot;
  record("P13", ok,
    `events hat simple-1=${result.eventsHasSimple1}, contacts hat Florian Brandes=${result.contactsHasBrandes}, commandTools=${result.toolCount} commands=${result.commandCount}, tools()=${result.providerTools}, Tool-Name mit Punkt=${result.toolNamesHaveDot}`,
  );
}

// ── P8: Settings-UI (nur --focus) ───────────────────────────────────────
// ── P20-P24: Aufgaben-Spiegel (--section todo, M6a Task 11) ────────────────────────────
//
// Gegenstand ist die Statusabbildung, nicht "es entsteht eine Datei". Ein Pruefpunkt auf
// blosse Existenz waere auch dann gruen, wenn `statusValue` gar nicht liefe — die Gegenprobe
// in docs/SMOKE.md baut genau diesen Defekt ein und muss P23 rot faerben.
//
// Geprueft wird gegen das FRONTMATTER, nicht gegen TaskNotes (Ruling 13): der Staging-Vault
// fuehrt kein TaskNotes, und die Spec zieht die Grenze bei "wir transportieren, TaskNotes
// verwaltet". Ob TaskNotes aus der Notiz eine Aufgabe macht, ist TaskNotes' Zusage.

const TODO_UID_OPEN = "radicale-todo-1@test";

async function enableOnlyTodo(cdp: Cdp, todoId: string): Promise<void> {
  await cdp.evaluate(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const todoId = ${JSON.stringify(todoId)};
    plugin.settings = { ...plugin.settings, collections: plugin.settings.collections.map((c) => ({ ...c, enabled: c.id === todoId })) };
    await plugin.saveSettings();
    return true;
  `);
}

async function checkP20(cdp: Cdp, info: DiscoverInfo): Promise<void> {
  const st = await cdp.evaluate<{ found: boolean; enabled: boolean; components: string[]; kind: string }>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const c = plugin.settings.collections.find((x) => x.id === ${JSON.stringify(info.todoId)});
    if (!c) return { found: false, enabled: false, components: [], kind: "" };
    return { found: true, enabled: !!c.enabled, components: c.components ?? [], kind: c.kind };
  `,
  );
  const ok = st.found && st.enabled && st.kind === "calendar" && st.components.some((x) => x.toUpperCase() === "VTODO");
  record("P20", ok,
    st.found ? `kind=${st.kind}, components=[${st.components.join(", ")}], enabled=${st.enabled}` : "Sammlung nicht in den Einstellungen");
}

async function checkP21(cdp: Cdp, info: DiscoverInfo): Promise<void> {
  const got = await cdp.evaluate<{ profileId: string; calProfileId: string }>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const t = plugin.settings.collections.find((x) => x.id === ${JSON.stringify(info.todoId)});
    const c = plugin.settings.collections.find((x) => x.id === ${JSON.stringify(info.calendarId)});
    return { profileId: t ? t.profileId : "", calProfileId: c ? c.profileId : "" };
  `,
  );
  // Die zweite Haelfte ist die Gegenprobe innerhalb des Pruefpunkts: bekaeme JEDE
  // Kalender-Sammlung "default-todo", saehe der erste Vergleich genauso gruen aus.
  const ok = got.profileId === "default-todo" && got.calProfileId === "default-event";
  record("P21", ok,
    `Aufgaben=${got.profileId || "—"}, Termine=${got.calProfileId || "—"}`);
}

interface TodoNote {
  path: string; uid: string; status: unknown; type: unknown; tags: unknown; total: number;
  // Das Sync-Ergebnis gehoert in den Pruefpunkt, nicht in eine Nebenmessung: ein rotes P22
  // soll selbst sagen, ob der Sync gar nicht lief, ob er warf, oder ob er lief und nichts
  // anlegte. Ohne das misst man danach den aufgeraeumten Zustand und sieht nichts.
  syncOk: boolean; created: number; syncDetail: string;
}

async function syncTodosAndRead(cdp: Cdp): Promise<TodoNote> {
  const sync = await cdp.evaluate<TodoNote>(
    `
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const r = await plugin.service.runAll();
    const created = r.collections.reduce((n, c) => n + c.counts.created, 0);
    const syncOk = r.collections.every((c) => c.ok);
    const syncDetail = r.collections
      .map((c) => c.collectionId + ": ok=" + c.ok + " created=" + c.counts.created
        + " skipped=" + (c.counts.skipped ?? "?") + (c.error ? " error=" + c.error : ""))
      .join(" | ") || "runAll lieferte KEINE Sammlung";
    const files = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith("Tasks/") && f.basename !== "_index");
    return { path: "", uid: "", status: null, type: null, tags: null, total: files.length, syncOk, created, syncDetail };
  `,
  );

  // MUTATION UND WARTEPHASE TRENNEN: der Sync oben schreibt die Dateien, aber
  // `metadataCache` indiziert sie erst danach — ein `getFileCache` im selben Ausdruck
  // liefert deshalb ein leeres Frontmatter, und der Pruefpunkt sieht rot aus, obwohl die
  // Notiz korrekt entstanden ist (gemessen 2026-09-03: Tasks/=2, created=2, dav_uid nicht
  // auffindbar). Das Warten laeuft auf der Node-Seite, nicht im Renderer.
  const found = await pollUntil<TodoNote>(
    cdp,
    `
    const files = app.vault.getMarkdownFiles().filter((f) => f.path.startsWith("Tasks/") && f.basename !== "_index");
    for (const f of files) {
      const fm = app.metadataCache.getFileCache(f)?.frontmatter ?? {};
      if (fm["dav_uid"] === ${JSON.stringify(TODO_UID_OPEN)}) {
        return { path: f.path, uid: fm["dav_uid"], status: fm["status"] ?? null, type: fm["type"] ?? null, tags: fm["tags"] ?? null, total: files.length, syncOk: true, created: 0, syncDetail: "" };
      }
    }
    return null;
  `,
    20_000,
    400,
  );

  // Die Sync-Diagnose stammt aus dem ersten Ausdruck und bleibt erhalten, auch wenn das
  // Warten scheitert — sonst verliert ein rotes P22 genau die Information, die es erklaert.
  return found
    ? { ...found, syncOk: sync.syncOk, created: sync.created, syncDetail: sync.syncDetail }
    : sync;
}

async function checkP22to24(cdp: Cdp, note: TodoNote): Promise<void> {
  // P22 haengt die Zusicherung an dav_uid, nicht an die Anzahl der Notizen: ob die ERLEDIGTE
  // Fixture-Aufgabe mitgespiegelt wird, entscheidet `todoInWindow` am heutigen Datum
  // (COMPLETED liegt im August 2026) — eine Zahl waere hier ein Prueferfolg mit Ablaufdatum.
  record("P22", note.path !== "" && note.uid === TODO_UID_OPEN,
    note.path
      ? `${note.path} (dav_uid=${note.uid}), ${note.total} Notiz(en) in Tasks/`
      : `keine Notiz mit dav_uid=${TODO_UID_OPEN}; Tasks/=${note.total}, Sync: ok=${note.syncOk} created=${note.created} — ${note.syncDetail}`);

  // DER Pruefpunkt dieses Abschnitts. Der Server sagt NEEDS-ACTION, das Profil bildet auf
  // "open" ab. Steht hier der Rohwert, ist die Abbildung ausgefallen.
  record("P23", note.status === "open",
    `status=${JSON.stringify(note.status)} (Server: NEEDS-ACTION, erwartet: "open")`);

  // Die Sichtbarkeitsmarkierung ist `type`, nicht `tags`: das Profil setzt sie ueber
  // onCreate ({ type: "task" }), waehrend `tags` auf das Server-Feld CATEGORIES gemappt ist
  // und bei dieser Aufgabe "Finanzen, Privat" traegt.
  const tagsInfo = Array.isArray(note.tags) ? `[${(note.tags as string[]).join(", ")}]` : JSON.stringify(note.tags);
  record("P24", note.type === "task",
    `type=${JSON.stringify(note.type)}, tags=${tagsInfo}`);
}

// ── P25-P30: Aufgaben ZURUECKSCHREIBEN (--section todo, M6b Task 11) ────────────────────
//
// P20-P24 oben messen die Hinrichtung (Server → Notiz). Hier geht es um die Rueckrichtung,
// und die hat einen anderen Gegenstand: nicht "es wurde etwas geschrieben", sondern "es
// wurde GENAU das geschrieben, was der Nutzer im Modal gesehen hat" — inklusive dessen,
// was NICHT geschrieben werden darf (P29).

const TODO_UID_CANCELLED = "radicale-todo-3@test";
const TODO_CMD = `${PLUGIN_ID}:todo-sync`;
const TODO_NEUE_NOTIZ = "Tasks/Fahrrad reparieren.md";

/** Das Auswahl-Modal — ueber den Titel identifiziert, nicht ueber "das oberste Modal": ein
 *  stehengebliebener fremder Dialog machte den Punkt sonst rot mit einer Meldung ueber
 *  fehlende Tabellenzeilen, und die Ursache stuende nicht drin. DE und EN, wie bei P8. */
const TODO_MODAL = `[...document.querySelectorAll(".modal-container .modal")]`
  + `.find((m) => /aufgaben mit dem server|sync tasks with the server/i.test(((m.querySelector(".modal-title") || {}).textContent) || ""))`;

const GRUPPE = {
  vaultOnly: /im vault geändert|im vault geaendert|changed in the vault/i,
  neu: /noch nicht auf dem server|not on the server yet/i,
  konflikt: /auf beiden seiten|changed on both sides/i,
};

interface ModalZeile { path: string; felder: string; wahl: string }
interface ModalSicht { gruppen: { label: string; zeilen: ModalZeile[] }[]; cta: string }

function zeilenVon(s: ModalSicht, re: RegExp): ModalZeile[] {
  return s.gruppen.filter((g) => re.test(g.label)).flatMap((g) => g.zeilen);
}

/** Die Zahl im CTA-Knopf. `-1` heisst "keine gefunden" und ist damit von einer echten 0
 *  unterscheidbar — die 0 ist bei P30 ein ERWARTETER Wert, kein Fehlerfall. */
function ctaZahl(s: string): number {
  const m = s.match(/\d+/);
  return m ? Number(m[0]) : -1;
}

async function leseTodoModal(cdp: Cdp): Promise<ModalSicht> {
  const sicht = await cdp.evaluate<ModalSicht | null>(`
    const m = ${TODO_MODAL};
    if (!m) return null;
    const gruppen = [];
    let aktuell = null;
    // Reihenfolge im DOM traegt die Zuordnung: jede Ueberschrift eroeffnet eine Gruppe, die
    // folgende Tabelle gehoert zu ihr. Leere Gruppen zeichnet das Modal gar nicht.
    for (const el of m.querySelectorAll("h3, table.okit-diff-table, table.calendar-notes-diff-table")) {
      if (el.tagName === "H3") { aktuell = { label: (el.textContent || "").trim(), zeilen: [] }; gruppen.push(aktuell); continue; }
      if (!aktuell) continue;
      for (const tr of el.querySelectorAll("tbody tr")) {
        const td = tr.querySelectorAll("td");
        const sel = tr.querySelector("select");
        aktuell.zeilen.push({
          path: ((td[0] || {}).textContent || "").trim(),
          felder: ((td[1] || {}).textContent || "").trim(),
          wahl: sel ? sel.value : "",
        });
      }
    }
    const cta = m.querySelector("button.mod-cta");
    return { gruppen, cta: cta ? (cta.textContent || "").trim() : "" };
  `);
  if (!sicht) throw new Error("Auswahl-Modal ist nicht (mehr) offen");
  return sicht;
}

async function oeffneTodoModal(cdp: Cdp): Promise<ModalSicht> {
  await cdp.evaluate(`app.commands.executeCommandById(${JSON.stringify(TODO_CMD)}); return true;`);
  // Das Kommando laeuft ueber `fireAndForget` und holt vorher den Serverstand (ein REPORT je
  // Sammlung) — das Modal ist also NICHT im selben Tick da.
  await requireUntil(cdp, TODO_MODAL, "Auswahl-Modal ist nicht aufgegangen", 30_000);
  return leseTodoModal(cdp);
}

/** Eine Zeile im Modal auf eine Entscheidung stellen — ueber das SICHTBARE Dropdown, damit
 *  der Weg derselbe ist wie beim Nutzer (`change`-Ereignis inklusive). */
async function setzeWahl(cdp: Cdp, path: string, wahl: string): Promise<void> {
  await cdp.evaluate(`
    const m = ${TODO_MODAL};
    if (!m) throw new Error("Auswahl-Modal nicht offen");
    const tr = [...m.querySelectorAll("tbody tr")].find((r) => ((r.querySelector("td") || {}).textContent || "").trim() === ${JSON.stringify(path)});
    if (!tr) throw new Error("Zeile nicht im Modal: " + ${JSON.stringify(path)});
    const sel = tr.querySelector("select");
    if (!sel) throw new Error("Zeile ohne Dropdown: " + ${JSON.stringify(path)});
    sel.value = ${JSON.stringify(wahl)};
    sel.dispatchEvent(new Event("change"));
    return true;
  `);
}

async function klickeImModal(cdp: Cdp, muster: RegExp, was: string): Promise<void> {
  await cdp.evaluate(`
    const m = ${TODO_MODAL};
    if (!m) throw new Error("Auswahl-Modal nicht offen");
    const b = [...m.querySelectorAll(".modal-button-container button")].find((x) => ${muster}.test((x.textContent || "").trim()));
    if (!b) throw new Error("Knopf nicht gefunden: " + ${JSON.stringify(was)});
    b.click();
    return true;
  `);
}

/** Senden = der CTA-Knopf. Er traegt keinen festen Text (die Zahl steckt drin), deshalb
 *  ueber die Klasse — dieselbe, die `setCta()` setzt. */
async function sendeTodoModal(cdp: Cdp): Promise<void> {
  await cdp.evaluate(`
    const m = ${TODO_MODAL};
    if (!m) throw new Error("Auswahl-Modal nicht offen");
    const b = m.querySelector("button.mod-cta");
    if (!b) throw new Error("Senden-Knopf nicht gefunden");
    b.click();
    return true;
  `);
  await requireUntil(cdp, `!(${TODO_MODAL})`, "Modal hat sich nach dem Senden nicht geschlossen");
}

async function setzeFrontmatter(cdp: Cdp, path: string, key: string, wert: string): Promise<void> {
  await cdp.evaluate(`
    const f = app.vault.getAbstractFileByPath(${JSON.stringify(path)});
    if (!f) throw new Error("Notiz nicht gefunden: " + ${JSON.stringify(path)});
    await app.fileManager.processFrontMatter(f, (fm) => { fm[${JSON.stringify(key)}] = ${JSON.stringify(wert)}; });
    return true;
  `);
  // MUTATION UND WARTEPHASE TRENNEN (s. `syncTodosAndRead`): das Kommando liest das
  // Frontmatter aus dem `metadataCache`, und der laeuft dem Schreibvorgang hinterher.
  await requireUntil(
    cdp,
    `((app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(path)})) || {}).frontmatter || {})[${JSON.stringify(key)}] === ${JSON.stringify(wert)}`,
    `Frontmatter-Aenderung (${key}) ist im metadataCache nicht angekommen`,
  );
}

async function frontmatterVon(cdp: Cdp, path: string): Promise<Record<string, unknown>> {
  return cdp.evaluate<Record<string, unknown>>(`
    const f = app.vault.getAbstractFileByPath(${JSON.stringify(path)});
    if (!f) return {};
    return (app.metadataCache.getFileCache(f) || {}).frontmatter || {};
  `);
}

/** Notiz zu einer dav_uid — der Pfad haengt am Titel und wird deshalb nicht geraten. */
async function notizMitUid(cdp: Cdp, uid: string): Promise<string> {
  const p = await pollUntil<string>(cdp, `
    for (const f of app.vault.getMarkdownFiles()) {
      const fm = (app.metadataCache.getFileCache(f) || {}).frontmatter || {};
      if (fm["dav_uid"] === ${JSON.stringify(uid)}) return f.path;
    }
    return null;
  `, 20_000, 400);
  if (!p) throw new Error(`Keine Notiz mit dav_uid=${uid} — wurde sie gespiegelt?`);
  return p;
}

/** RFC5545-Zeilenfaltung entfalten, bevor irgendetwas gesucht wird — eine SUMMARY bricht bei
 *  75 Oktetten, und der gesuchte Text stuende dann auf zwei physischen Zeilen. */
function entfalte(ics: string): string {
  return ics.replace(/\r?\n[ \t]/g, "");
}

/** Node-seitig auf einen Serverzustand warten. Der PUT laeuft asynchron im Renderer; ein
 *  sofortiges GET misst den Stand davor. Praedikat statt Regex, weil die gesuchten Titel
 *  Klammern tragen — als Regex waeren das Gruppen, und `(geprueft)` matchte auch ohne sie. */
async function warteAufServer(
  radicale: RunningServer,
  relPath: string,
  passt: (body: string) => boolean,
  timeoutMs = 30_000,
): Promise<string> {
  const r = await warteBisMitStand(async () => entfalte((await davGet(radicale, relPath)).body), passt, timeoutMs, `Server ${relPath}`, { intervalMs: 500 });
  return r.wert;
}

/** Die Ressourcen-Namen einer Sammlung, direkt vom Server (PROPFIND Depth: 1). Der Name der
 *  neu angelegten Aufgabe leitet sich aus einer im Plugin erzeugten UID ab — er ist von
 *  aussen nicht vorhersagbar, und ihn aus dem Plugin zu lesen hiesse, den Pruefling nach dem
 *  Ergebnis zu fragen. */
async function davNamen(radicale: RunningServer, relPath: string): Promise<string[]> {
  const url = new URL(relPath, radicale.baseUrl).toString();
  const res = await fetch(url, {
    method: "PROPFIND",
    headers: { Authorization: davAuthHeader(radicale.user, radicale.pass), Depth: "1", "Content-Type": "application/xml" },
    body: `<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getetag/></d:prop></d:propfind>`,
  });
  const text = await res.text();
  return [...text.matchAll(/<[^>]*href[^>]*>([^<]*\.ics)<\/[^>]*href[^>]*>/gi)].map((m) => (m[1] ?? "").split("/").pop() ?? "");
}

async function checkP25(cdp: Cdp): Promise<void> {
  const r = await cdp.evaluate<{ vorhanden: boolean; mit: boolean; ohne: boolean }>(`
    const cmd = app.commands.commands[${JSON.stringify(TODO_CMD)}];
    if (!cmd || typeof cmd.checkCallback !== "function") return { vorhanden: false, mit: false, ohne: true };
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const vorher = plugin.settings;
    const mit = !!cmd.checkCallback(true);
    // Gegenprobe IM Pruefpunkt (wie bei P21): ohne aktive Aufgaben-Sammlung darf das Kommando
    // NICHT anbietbar sein. Ohne diese Haelfte waere ein checkCallback, das stumpf true
    // liefert, genauso gruen. Nur der Speicher-Zustand wird angefasst, nicht saveSettings —
    // die Einstellungen auf der Platte bleiben unberuehrt.
    let ohne = true;
    try {
      plugin.settings = { ...vorher, collections: vorher.collections.map((c) => ({ ...c, enabled: false })) };
      ohne = !!cmd.checkCallback(true);
    } finally {
      plugin.settings = vorher;
    }
    return { vorhanden: true, mit, ohne };
  `);
  record("P25", r.vorhanden && r.mit && !r.ohne,
    r.vorhanden ? `mit Sammlung=${r.mit}, ohne Sammlung=${r.ohne} (erwartet: true/false)` : `Kommando ${TODO_CMD} nicht registriert`);
}

/**
 * P26 (Gruppierung), P30 (die Zahl im Senden-Knopf) und P27 (der Schreibvorgang) haengen an
 * EINEM Szenario: die gespiegelte offene Aufgabe wird im Vault abgehakt. Sie zu trennen
 * hiesse, dreimal denselben Zustand herzustellen.
 */
async function checkP26P30P27(cdp: Cdp, radicale: RunningServer, notePath: string): Promise<void> {
  const vorher = await frontmatterVon(cdp, notePath);
  await setzeFrontmatter(cdp, notePath, "status", "done");

  const sicht = await oeffneTodoModal(cdp);
  const imVault = zeilenVon(sicht, GRUPPE.vaultOnly);
  const uebrige = zeilenVon(sicht, GRUPPE.neu).length + zeilenVon(sicht, GRUPPE.konflikt).length;
  record("P26", imVault.length === 1 && imVault[0]?.path === notePath && uebrige === 0,
    `vault-only=[${imVault.map((z) => `${z.path} (${z.felder})`).join(" | ")}], neu+konflikt=${uebrige}, `
      + `Gruppen=[${sicht.gruppen.map((g) => g.label).join(" | ")}]`);

  // P30: die Beschriftung wird nach JEDER Aenderung neu gezogen — Einzel-Dropdown UND
  // Sammelknopf. Kein Unit-Test faengt das: entfernt man `aktualisiereSendenKnopf()` aus
  // `onChange`, bleiben alle Tests gruen (gemessen in Task 8).
  const start = ctaZahl(sicht.cta);
  await setzeWahl(cdp, notePath, "skip");
  const nachSkip = ctaZahl((await leseTodoModal(cdp)).cta);
  await klickeImModal(cdp, /alle auswählen|alle auswaehlen|select all/i, "Alle auswaehlen");
  const nachAlle = await leseTodoModal(cdp);
  const zeileNachAlle = zeilenVon(nachAlle, GRUPPE.vaultOnly)[0];
  record("P30", start === 1 && nachSkip === 0 && ctaZahl(nachAlle.cta) === 1 && zeileNachAlle?.wahl === "vault",
    `Start=${start}, nach „Überspringen“=${nachSkip}, nach „Alle auswählen“=${ctaZahl(nachAlle.cta)} `
      + `(Dropdown steht auf "${zeileNachAlle?.wahl ?? "—"}")`);

  await sendeTodoModal(cdp);
  const body = await warteAufServer(radicale, "test/aufgaben/t1.ics", (b) => b.includes("STATUS:COMPLETED"));
  const etagVorher = String(vorher["dav_etag"] ?? "");
  const nachher = await pollUntil<Record<string, unknown>>(cdp, `
    const f = app.vault.getAbstractFileByPath(${JSON.stringify(notePath)});
    const fm = f ? ((app.metadataCache.getFileCache(f) || {}).frontmatter || {}) : {};
    return String(fm["dav_etag"] || "") !== ${JSON.stringify(etagVorher)} ? fm : null;
  `, 30_000, 500) ?? await frontmatterVon(cdp, notePath);
  const etagNeu = String(nachher["dav_etag"] ?? "");
  // Beide Haelften gehoeren in EINEN Punkt: ein neues ETag ohne Serveraenderung waere ein
  // Resync von irgendetwas, ein COMPLETED ohne neues ETag hiesse, die Notiz kennt den
  // Stand nicht, den sie selbst ausgeloest hat.
  record("P27", /STATUS:COMPLETED/.test(body) && etagNeu !== "" && etagNeu !== etagVorher,
    `Server: ${(body.match(/STATUS:[A-Z-]+/) ?? ["kein STATUS"])[0]}, dav_etag ${etagVorher || "—"} → ${etagNeu || "—"}`);
}

async function checkP28(cdp: Cdp, radicale: RunningServer): Promise<void> {
  await cdp.evaluate(`
    const p = ${JSON.stringify(TODO_NEUE_NOTIZ)};
    if (!app.vault.getAbstractFileByPath(p)) {
      await app.vault.create(p, "---\\ntype: task\\ntitle: Fahrrad reparieren\\nstatus: open\\ndue: 2026-10-01\\n---\\n\\nSchlauch flicken.\\n");
    }
    return true;
  `);
  await requireUntil(
    cdp,
    `((app.metadataCache.getFileCache(app.vault.getAbstractFileByPath(${JSON.stringify(TODO_NEUE_NOTIZ)})) || {}).frontmatter || {})["title"] === "Fahrrad reparieren"`,
    "Neue Aufgaben-Notiz ist im metadataCache nicht angekommen",
  );

  const sicht = await oeffneTodoModal(cdp);
  const neu = zeilenVon(sicht, GRUPPE.neu);
  const inListe = neu.some((z) => z.path === TODO_NEUE_NOTIZ);
  await klickeImModal(cdp, /auswahl aufheben|clear selection/i, "Auswahl aufheben");
  await setzeWahl(cdp, TODO_NEUE_NOTIZ, "vault");
  await sendeTodoModal(cdp);

  // Der Server ist die eine Haelfte: eine neue Ressource mit dem Titel muss entstehen.
  const deadline = Date.now() + 30_000;
  let gefunden = "";
  while (Date.now() < deadline && gefunden === "") {
    for (const name of await davNamen(radicale, "test/aufgaben/")) {
      const r = await davGet(radicale, `test/aufgaben/${name}`);
      if (entfalte(r.body).includes("SUMMARY:Fahrrad reparieren")) { gefunden = name; break; }
    }
    if (gefunden === "") await new Promise((r2) => setTimeout(r2, 500));
  }

  // Die andere Haelfte ist der Punkt: die AUSGANGSNOTIZ muss danach zum Server-Objekt
  // gehoeren. Tut sie es nicht, ist sie beim naechsten Lauf wieder "neu" — und legt die
  // Aufgabe ein zweites Mal an.
  const fm = await pollUntil<Record<string, unknown>>(cdp, `
    const f = app.vault.getAbstractFileByPath(${JSON.stringify(TODO_NEUE_NOTIZ)});
    const c = f ? ((app.metadataCache.getFileCache(f) || {}).frontmatter || {}) : {};
    return c["dav_uid"] ? c : null;
  `, 20_000, 500) ?? await frontmatterVon(cdp, TODO_NEUE_NOTIZ);
  // Der metadataCache hinkt dem Schreiben nach (einmal in sechs Durchgaengen war die Liste hier leer, obwohl dav_uid schon an
  // der Notiz stand): warten, bis er den Titel wieder fuehrt. Die Dubletten-Aussage bleibt: genau eine Notiz.
  const zaehlen = `
    const out = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!f.path.startsWith("Tasks/")) continue;
      const c = (app.metadataCache.getFileCache(f) || {}).frontmatter || {};
      if (c["title"] === "Fahrrad reparieren") out.push(f.path);
    }
  `;
  const dubletten = await pollUntil<string[]>(cdp, `${zaehlen} return out.length > 0 ? out : null;`, 10_000, 500)
    ?? await cdp.evaluate<string[]>(`${zaehlen} return out;`);
  const ok = inListe && gefunden !== "" && !!fm["dav_uid"] && dubletten.length === 1;
  // Bei Rot der Stand auf der Platte, am Cache vorbei: so ist Treiber (Cache zu spaet) von Plugin (Titel weg) zu unterscheiden.
  const platte = ok ? "" : await cdp.evaluate<string>(`
    const f = app.vault.getAbstractFileByPath(${JSON.stringify(TODO_NEUE_NOTIZ)});
    return f ? await app.vault.read(f) : "Ausgangsnotiz fehlt";
  `);
  record("P28", ok,
    `in Gruppe „neu“=${inListe}, Server-Ressource=${gefunden || "keine"}, `
      + `dav_uid der Ausgangsnotiz=${JSON.stringify(fm["dav_uid"] ?? null)}, Notizen mit diesem Titel=[${dubletten.join(" | ")}]`
      + (ok ? "" : `, Platte=${JSON.stringify(platte.slice(0, 400))}`));
}

/**
 * P29 — die Bewahrungsprobe, und der Punkt, der einen Defekt faengt statt einen Erfolg zu
 * bestaetigen.
 *
 * Gegenstand ist die nutzersichtbare Zusage aus der Spec: **eine abgebrochene Aufgabe wird
 * nicht zu einer erledigten umgedeutet.** Server: `STATUS:CANCELLED`; das Default-Profil
 * bildet CANCELLED **und** COMPLETED auf `done` ab. Geaendert wird nur der Titel — der
 * Status bleibt in der Notiz, was er ist.
 *
 * ⚠️ Die Gegenprobe dazu ist NICHT „die Bewahrungsregel in `reverseStatus` auskommentieren“,
 * wie der Plan sie vorsah. Gemessen beim Bau: auf diesem Weg ist `status` gar kein
 * geaenderter Schluessel, `planTodoHandEdits` erzeugt fuer ihn also keine Mutation, und der
 * Punkt bliebe auch ohne die Regel gruen. Der Defekt, den er faengt, sitzt eine Ebene
 * darueber: eine Fassung, die alle unterstuetzten Felder mutiert statt nur der geaenderten
 * (die naheliegende Alternative — „schreib die Notiz auf den Server“). Genau die Fassung
 * braeuchte die Bewahrungsregel, und genau die faerbt diesen Punkt rot. Das Rezept steht in
 * `docs/SMOKE.md`.
 */
async function checkP29(cdp: Cdp, radicale: RunningServer): Promise<void> {
  const path = await notizMitUid(cdp, TODO_UID_CANCELLED);
  const neuerTitel = "Umzug nach Bremen (geprueft)";
  await setzeFrontmatter(cdp, path, "title", neuerTitel);

  const sicht = await oeffneTodoModal(cdp);
  const zeile = zeilenVon(sicht, GRUPPE.vaultOnly).find((z) => z.path === path);
  await klickeImModal(cdp, /auswahl aufheben|clear selection/i, "Auswahl aufheben");
  await setzeWahl(cdp, path, "vault");
  await sendeTodoModal(cdp);

  const body = await warteAufServer(radicale, "test/aufgaben/t3.ics", (b) => b.includes(`SUMMARY:${neuerTitel}`));
  const status = (body.match(/STATUS:[A-Z-]+/) ?? ["kein STATUS"])[0];
  record("P29", zeile !== undefined && body.includes(`SUMMARY:${neuerTitel}`) && status === "STATUS:CANCELLED",
    `Zeile im Modal=${zeile ? `ja (${zeile.felder})` : "nein"}, Server: ${status}, `
      + `SUMMARY=${(body.match(/SUMMARY:.*/) ?? ["—"])[0].trim()}`);
}

async function checkP8(port: number, vault: string): Promise<void> {
  const workspace = await attachTo("workspace", port, vault);
  if (!workspace) {
    unmeasured("P8", "Workspace-Fenster nicht gefunden");
    return;
  }
  try {
    await workspace.evaluate(`app.setting.open(); app.setting.openTabById(${JSON.stringify(PLUGIN_ID)}); return true;`);
  } finally {
    workspace.close();
  }
  const settingsCdp = await (async () => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const c = await attachTo("settings", port, PLUGIN_ID).catch(() => null);
      if (c) return c;
      await new Promise((r) => setTimeout(r, 500));
    }
    return null;
  })();
  if (!settingsCdp) {
    unmeasured("P8", "Einstellungen-Fenster nicht gefunden");
    return;
  }
  try {
    await requireVisible(settingsCdp);
    const info = await settingsCdp.evaluate<{ hasPwLabel: boolean; hasDiscoverBtn: boolean; hasAccountRow: boolean; hasCollectionPicker: boolean; insecureToggles: number; insecureOn: number }>(
      `
      const items = [...document.querySelectorAll(".setting-item")];
      const nameOf = (el) => (el.querySelector(".setting-item-name")?.textContent ?? "").trim();
      const hasPwLabel = items.some((el) => /password|passwort/i.test(nameOf(el)));
      const discoverLabels = ${JSON.stringify(DISCOVER_BUTTON_LABELS)};
      const hasDiscoverBtn = [...document.querySelectorAll("button")].some((b) => discoverLabels.includes((b.textContent ?? "").trim()));
      const hasAccountRow = items.some((el) => (el.textContent ?? "").includes(${JSON.stringify(ACCOUNT_NAME)}));
      // Die Auswahl-Zeilen stehen zwischen der Ueberschrift und der naechsten Ueberschrift.
      // Geprueft wird ein echter Schalter (.checkbox-container), nicht die blosse Ueberschrift:
      // eine Ueberschrift ohne Zeilen darunter waere genau der Fehlstand, der gruen aussieht.
      const pickerLabels = ${JSON.stringify(COLLECTION_PICKER_LABELS)};
      const heading = items.find((el) => pickerLabels.includes(nameOf(el)));
      let hasCollectionPicker = false;
      for (let n = heading?.nextElementSibling; n && !n.classList.contains("setting-item-heading"); n = n.nextElementSibling) {
        if (n.querySelector(".checkbox-container")) { hasCollectionPicker = true; break; }
      }
      // Heimnetz-Schalter je Konto (settings.accounts.insecureHttp, EN + DE): da und ab Werk aus.
      const insecure = items.filter((el) => ["Allow unencrypted on the home network", "Unverschlüsselt im Heimnetz erlauben"].includes(nameOf(el)))
        .map((el) => el.querySelector(".checkbox-container")).filter(Boolean);
      const insecureToggles = insecure.length;
      const insecureOn = insecure.filter((el) => el.classList.contains("is-enabled")).length;
      return { hasPwLabel, hasDiscoverBtn, hasAccountRow, hasCollectionPicker, insecureToggles, insecureOn };
    `,
    );
    const shotsDir = join(REPO_ROOT, "docs/smoke/shots");
    let shotDetail = "";
    try {
      const png = await capture(settingsCdp);
      shotDetail = await writeShot(settingsCdp, "settings.png", png, { outDir: shotsDir, captureWidth: 1200, thumbWidth: 400, thumb: false });
    } catch (e) {
      shotDetail = `Screenshot fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`;
    }
    const ok = info.hasPwLabel && info.hasDiscoverBtn && info.hasAccountRow && info.hasCollectionPicker && info.insecureToggles > 0 && info.insecureOn === 0;
    record("P8", ok, `${JSON.stringify(info)}; ${shotDetail}`);
  } finally {
    settingsCdp.close();
  }
}

// ── PS: Pseudonymisieren (--section pseudonymize, Welle 48 Linie p-cal) ─────────────────────────────
// Misst die Schalter-Stellungen je Sammlung gegen das ECHTE Plugin `pseudonymizer` (Plugin-API v1, Erkennung ohne Modell: Regex fuer Mail
// und Telefon, Namen und Anschrift ueber die mitgegebenen Entitaeten), gegen Radicale und gegen den Vault. Der Staging-Vault bekommt das Plugin
// ueber `--setup --section pseudonymize` (kopiert main.js/manifest.json/styles.css aus PSEUDONYMIZER_DIR, Standard `../pseudonymizer`).
const PSEU_ID = "pseudonymizer";
const PSEU_EV_UID = "ev-pseu-1@test";
const PSEU_CO_UID = "c-pseu-1@test";
const PSEU_EV_HREF = "test/kalender/ev-pseu-1.ics";
const PSEU_CO_HREF = "test/kontakte/c-pseu-1.vcf";
/** Eindeutig suchbare Klartext-Werte (Name, Familienname, Mail, Telefon, Ort, PLZ, Strasse). Die UID tragen sie bewusst nicht. */
const PSEU_KLARTEXT = ["Zorro", "Quarkmann", "zorro.quarkmann@beispiel.test", "5550123", "Quarkstadt", "80331", "Quarkweg"];
const PSEU_EV_ICS = [
  "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//DE", "BEGIN:VEVENT", `UID:${PSEU_EV_UID}`, "DTSTAMP:20260801T100000Z",
  "DTSTART;TZID=Europe/Berlin:20260910T140000", "DTEND;TZID=Europe/Berlin:20260910T150000",
  "SUMMARY:Besprechung mit Zorro Quarkmann", "LOCATION:Quarkweg 7, 80331 Quarkstadt", "DESCRIPTION:Rueckruf unter +49 89 5550123 oder zorro.quarkmann@beispiel.test",
  "ATTENDEE;CN=Zorro Quarkmann:mailto:zorro.quarkmann@beispiel.test", "STATUS:CONFIRMED", "SEQUENCE:0", "END:VEVENT", "END:VCALENDAR", "",
].join("\r\n");
const PSEU_CO_VCF = [
  "BEGIN:VCARD", "VERSION:3.0", `UID:${PSEU_CO_UID}`, "FN:Zorro Quarkmann", "N:Quarkmann;Zorro;;;", "EMAIL;TYPE=work:zorro.quarkmann@beispiel.test",
  "TEL;TYPE=cell:+49 89 5550123", "ADR;TYPE=home:;;Quarkweg 7;Quarkstadt;;80331;Deutschland", "END:VCARD", "",
].join("\r\n");
const PSEU_PLATZHALTER = /\b(?:Person|Mail|Telefon|Phone|Adresse|Address|Ort|Place)_[a-z0-9]{4,}/gi;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const PSEU_P = `app.plugins.plugins[${JSON.stringify(PSEU_ID)}]`;
const PSEU_MODAL_BTN = (text: string): string => `(Array.from(document.querySelectorAll(".modal button")).find((b) => b.textContent.trim() === ${JSON.stringify(text)}) || null)`;
const PSEU_LETZTER_KNOPF = `(Array.from(document.querySelectorAll(".modal.pseu-review-modal .modal-button-container button")).pop() || null)`;
const PSEU_CTA = `(document.querySelector(".modal button.mod-cta") || null)`;

let bilderDir = "";
async function pseuBild(cdp: Cdp, name: string, sicht?: Cdp): Promise<string> {
  if (!bilderDir) return "(kein --bilder)";
  const ziel = sicht ?? cdp;
  await sleep(500);
  const png = await capture(ziel);
  return writeShot(ziel, name, png, { outDir: bilderDir, captureWidth: 1200, thumbWidth: 400, thumb: false });
}

async function pseuSetMode(cdp: Cdp, ids: string[], mode: "off" | "if-available" | "required"): Promise<void> {
  await cdp.evaluate(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const ids = ${JSON.stringify(ids)}; const mode = ${JSON.stringify(mode)};
    plugin.settings = { ...plugin.settings, collections: plugin.settings.collections.map((c) => {
      if (!ids.includes(c.id)) return c;
      const { pseudonymize, ...rest } = c;
      return mode === "off" ? rest : { ...rest, pseudonymize: mode };
    }) };
    await plugin.saveSettings();
    return true;
  `);
}

/** Das Plugin `pseudonymizer` einrichten (Befehl „Set up“, Dialog, Kontrollkaestchen, „Continue“) und auf `ready` warten; vorher schon bereit: nichts tun. */
async function pseuMachBereit(cdp: Cdp): Promise<{ ok: boolean; state: string | null; detail: string }> {
  const lies = (): Promise<string | null> => cdp.evaluate<string | null>(`const p = ${PSEU_P}; return p ? p.api.status().state : null;`);
  const s0 = await lies();
  if (s0 === "ready") return { ok: true, state: s0, detail: "war bereit" };
  if (s0 === null) return { ok: false, state: null, detail: "Plugin pseudonymizer nicht geladen" };
  await cdp.evaluate(`app.commands.executeCommandById(${JSON.stringify(`${PSEU_ID}:set-up`)}); return true;`);
  const d1 = await pollUntil<string>(cdp, `const t = document.querySelector(".modal .modal-title"); return t && t.textContent.trim() === "Set up the table" ? "ok" : null;`, 8000, 250);
  if (!d1) return { ok: false, state: s0, detail: "Dialog „Set up the table“ erscheint nicht" };
  await clickReal(cdp, PSEU_MODAL_BTN("Set up"));
  const code = await pollUntil<string>(cdp, `return document.querySelector(".modal .okit-code") ? "ok" : null;`, 8000, 250);
  if (!code) return { ok: false, state: s0, detail: "Code-Dialog erscheint nicht" };
  await clickReal(cdp, `document.querySelector(".modal .okit-code-confirm input")`);
  await sleep(300);
  await clickReal(cdp, PSEU_MODAL_BTN("Continue"));
  const bereit = await pollUntil<boolean>(cdp, `const p = ${PSEU_P}; return p && p.api.status().state === "ready" ? true : null;`, 12_000, 250);
  return { ok: Boolean(bereit), state: await lies(), detail: bereit ? "eingerichtet (frischer Schluessel im Wegwerf-Profil)" : "nicht ready nach Einrichten" };
}

interface SyncErgebnis { done: boolean; reviews: number; json: string; waiting: number; created: number; updated: number; handEdited: string[]; notices: string }
/** Handabgleich (`service.runAll({ interactive: true })`, derselbe Weg wie der Knopf und der Befehl „Sync all collections“); das Pruefenster des Pseudonymizers wird mit „uebernehmen“ beantwortet. */
async function pseuHandSync(cdp: Cdp, neuAufbauen = false): Promise<SyncErgebnis> {
  await cdp.evaluate(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    window.__psSync = { done: false };
    (${neuAufbauen} ? Promise.all(plugin.settings.collections.filter((c) => c.enabled).map((c) => plugin.service.runCollection(c.id, { interactive: true, rebuild: true }))) : plugin.service.runAll({ interactive: true })).then((r) => { window.__psSync = { done: true, r }; }, (e) => { window.__psSync = { done: true, err: String(e) }; });
    return true;
  `);
  return pseuWarteLauf(cdp, `window.__psSync && window.__psSync.done`, `window.__psSync.r`);
}

async function pseuWarteLauf(cdp: Cdp, fertigAusdruck: string, ergebnisAusdruck: string): Promise<SyncErgebnis> {
  let reviews = 0;
  const t0 = Date.now();
  let done = false;
  while (Date.now() - t0 < 120_000) {
    done = Boolean(await cdp.evaluate<boolean>(`return Boolean(${fertigAusdruck});`));
    if (done) break;
    const rev = await cdp.evaluate<boolean>(`return Boolean(document.querySelector(".modal.pseu-review-modal"));`);
    if (rev) {
      if (bilderDir && reviews === 0) await pseuBild(cdp, "pruefenster.png").catch(() => undefined);
      if (await clickReal(cdp, PSEU_LETZTER_KNOPF)) reviews++;
    }
    await sleep(400);
  }
  const r = await cdp.evaluate<{ json: string; waiting: number; created: number; updated: number; handEdited: string[] }>(`
    const r = ${ergebnisAusdruck};
    const cols = r && r.collections ? r.collections : [];
    const slim = cols.map((c) => ({ id: c.collectionId, ok: c.ok, counts: c.counts, waiting: c.waiting, handEdited: c.handEdited, strategy: c.strategy, skipped: c.skippedReason }));
    return {
      json: JSON.stringify(window.__psSync && window.__psSync.err ? { err: window.__psSync.err } : slim).slice(0, 900),
      waiting: cols.reduce((n, c) => n + (c.waiting ? c.waiting.length : 0), 0),
      created: cols.reduce((n, c) => n + c.counts.created, 0),
      updated: cols.reduce((n, c) => n + c.counts.updated, 0),
      handEdited: cols.flatMap((c) => (c.handEdited || []).map((h) => h.path)),
    };
  `);
  return { done, reviews, notices: await notices(cdp), ...r };
}

interface NotizInfo { path: string; text: string }
async function pseuNotiz(cdp: Cdp, uid: string): Promise<NotizInfo | null> {
  return cdp.evaluate<NotizInfo | null>(`
    const f = app.vault.getMarkdownFiles().find((x) => { const fm = app.metadataCache.getFileCache(x)?.frontmatter; return fm && fm["dav_uid"] === ${JSON.stringify(uid)}; });
    return f ? { path: f.path, text: await app.vault.adapter.read(f.path) } : null;
  `);
}

/** Alle Notizen des Smoke-Objekts im Vault (Frontmatter dav_uid), unabhaengig vom Metadaten-Cache: Dateiinhalt durchsucht. */
async function pseuNotizen(cdp: Cdp): Promise<NotizInfo[]> {
  return cdp.evaluate<NotizInfo[]>(`
    const out = [];
    for (const f of app.vault.getMarkdownFiles()) {
      if (!(f.path.startsWith("Events/") || f.path.startsWith("Contacts/")) || f.basename === "_index") continue;
      out.push({ path: f.path, text: await app.vault.adapter.read(f.path) });
    }
    return out;
  `);
}

function pseuWalk(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...pseuWalk(dir, r));
    else out.push(r);
  }
  return out;
}

interface GrepTreffer { datei: string; begriff: string; auszug?: string; bereich: "calendar-notes" | "pseudonymizer-eigen" | "sonstige" }
/** Grep ueber den GANZEN Staging-Vault (Dateinamen und Inhalt, auch .obsidian/plugins/calendar-notes/data.json und state/): jeder Treffer mit Bereich. */
function pseuGrep(basePath: string, begriffe: readonly string[]): { treffer: GrepTreffer[]; dateien: number } {
  const treffer: GrepTreffer[] = [];
  const dateien = pseuWalk(basePath);
  for (const d of dateien) {
    // Obsidians eigene Zuletzt-geoeffnet-Liste (Dateinamen frueherer Notizen, auch aus der Aus-Kontrolle PS_B2): kein Schreibweg des Plugins.
    if (d === ".obsidian/workspace.json") continue;
    const bereich = d.startsWith(".obsidian/plugins/pseudonymizer/") || d.startsWith("_pseudonymizer/") ? "pseudonymizer-eigen" : d.startsWith(".obsidian/plugins/calendar-notes/") || /^(Events|Contacts)\//.test(d) ? "calendar-notes" : "sonstige";
    let inhalt = "";
    try { inhalt = readFileSync(join(basePath, d)).toString("latin1").toLowerCase(); } catch { continue; }
    const name = d.toLowerCase();
    for (const b of begriffe) {
      const k = b.toLowerCase();
      if (name.includes(k) || inhalt.includes(k)) { const at = inhalt.indexOf(k); treffer.push({ datei: d, begriff: b, auszug: at >= 0 ? inhalt.slice(Math.max(0, at - 60), at + 40).replace(/\s+/g, " ") : "(Dateiname)", bereich }); }
    }
  }
  return { treffer, dateien: dateien.length };
}
const pseuTrefferText = (ts: GrepTreffer[]): string => ts.length === 0 ? "keine" : ts.slice(0, 8).map((t) => `${t.datei}:${t.begriff} [...${t.auszug ?? ""}...]`).join("; ") + (ts.length > 8 ? ` (+${ts.length - 8})` : "");

async function pseuStateInfo(cdp: Cdp): Promise<{ cols: { id: string; displayName: string; ctag: string | null; syncToken: string | null; mode: string | null }[]; stateDateien: string[]; stateMitObjekt: number }> {
  return cdp.evaluate(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const cols = plugin.settings.collections.map((c) => ({ id: c.id, displayName: c.displayName, ctag: c.ctag ?? null, syncToken: c.syncToken ?? null, mode: c.pseudonymize ?? null }));
    const dir = plugin.manifest.dir + "/state";
    let stateDateien = []; let mit = 0;
    if (await app.vault.adapter.exists(dir)) {
      const l = await app.vault.adapter.list(dir);
      stateDateien = l.files;
      for (const f of l.files) { const t = await app.vault.adapter.read(f); if (/pseu-1/.test(t)) mit++; }
    }
    return { cols, stateDateien, stateMitObjekt: mit };
  `);
}

async function pseuServerGet(radicale: RunningServer, href: string): Promise<string> {
  const g = await davGet(radicale, href);
  return g.status === 200 ? g.body : `HTTP ${g.status}`;
}

/** Notizen und State wie vor dem Teilpunkt (der Smoke nimmt sie fuer die naechste Stufe vom Server frisch). */
async function pseuLeereVault(cdp: Cdp): Promise<void> {
  await cdp.evaluate(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    for (const f of app.vault.getMarkdownFiles()) if ((f.path.startsWith("Events/") || f.path.startsWith("Contacts/")) && f.basename !== "_index") await app.vault.delete(f);
    const dir = plugin.manifest.dir + "/state";
    if (await app.vault.adapter.exists(dir)) { const l = await app.vault.adapter.list(dir); for (const f of l.files) await app.vault.adapter.remove(f); }
    plugin.settings = { ...plugin.settings, collections: plugin.settings.collections.map((c) => { const { ctag, syncToken, ...rest } = c; return rest; }) };
    await plugin.saveSettings();
    return true;
  `);
}

/** Einstellungen oeffnen und die Zeilen „Pseudonymize“, ihre Segmente und die Knoepfe „Rebuild from the server…“ lesen. */
const PSEU_TAB = `(() => { const t = app.setting.activeTab; if (!t || t.id !== ${JSON.stringify(PLUGIN_ID)}) return null; return t.containerEl.closest(".modal.mod-settings") || t.containerEl.ownerDocument.querySelector(".modal.mod-settings") || t.containerEl; })()`;
/** Die Unterseite der Sammlungen („Smoke — 3 found“) per Klick oeffnen, wenn die Zeilen noch nicht zu sehen sind (Unterseite liegt im Einstellungsfenster, nicht in containerEl des Tabs). */
const PSEU_SEITE_OEFFNEN = `
  const c = ${PSEU_TAB}; if (!c) return null;
  if (!Array.from(c.querySelectorAll(".setting-item-name")).some((n) => n.textContent.trim() === "Pseudonymize")) {
    const seite = Array.from(c.querySelectorAll(".setting-item")).find((z) => / found$/.test((z.querySelector(".setting-item-name")?.textContent ?? "").trim()));
    if (seite) { seite.click(); await new Promise((r) => setTimeout(r, 900)); }
  }
`;
const PSEU_ZEILEN_LESEN = `
  ${PSEU_SEITE_OEFFNEN}
  const name = (z) => { const n = z.querySelector(".setting-item-name"); return n ? n.textContent.trim() : ""; };
  const alle = Array.from(c.querySelectorAll(".setting-item"));
  const zeilen = alle.filter((z) => name(z) === "Pseudonymize").map((z) => ({
    segmente: Array.from(z.querySelectorAll(".okit-segmented-btn")).map((b) => ({ text: b.textContent.trim(), aktiv: b.classList.contains("is-active") || b.getAttribute("aria-pressed") === "true" || b.getAttribute("aria-checked") === "true" })),
  }));
  const knoepfe = alle.filter((z) => name(z) === "Rebuild from the server…" && z.querySelector("button")).length;
  const titel = alle.map(name).filter(Boolean);
  return { zeilen, knoepfe, titel };
`;
interface PseuZeilen { zeilen: { segmente: { text: string; aktiv: boolean }[] }[]; knoepfe: number; titel: string[] }

async function pseuOeffneEinstellungen(cdp: Cdp, port: number): Promise<{ sicht: Cdp; eigenesFenster: boolean }> {
  const e = await oeffnePluginEinstellungen(cdp, PLUGIN_ID);
  return { sicht: e.sicht as Cdp, eigenesFenster: e.eigenesFenster };
}

/** `sicht`: das Fenster, in dem die Einstellungen offen sind. Liegen sie in einem eigenen Fenster (Obsidian 1.15), oeffnet auch die Vorschau dort (activeWindow); `document` des Hauptfensters sieht sie nicht (W48 p-cal: PS-E1/PS-E2 waren dadurch rot, der Dialog stand da). */
async function pseuRebuildPerKnopf(cdp: Cdp, index: number, sicht: Cdp = cdp): Promise<SyncErgebnis & { vorschau: boolean }> {
  await cdp.evaluate(`window.__pseuErr = []; if (!window.__pseuHook) { window.__pseuHook = true; const oe = console.error.bind(console); console.error = (...a) => { window.__pseuErr.push(a.map(String).join(" ").slice(0, 300)); oe(...a); }; window.addEventListener("unhandledrejection", (e) => window.__pseuErr.push("unhandled: " + String(e.reason).slice(0, 300))); } return true;`);
  const lastFinished = (): Promise<string> => cdp.evaluate<string>(`const r = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].service.lastResult(); return r ? r.finishedAt : "";`);
  await cdp.evaluate(`
    ${PSEU_SEITE_OEFFNEN}
    const zl = Array.from(c.querySelectorAll(".setting-item")).filter((z) => (z.querySelector(".setting-item-name")?.textContent ?? "").trim() === "Rebuild from the server…")[${index}];
    const b = zl && zl.querySelector("button");
    if (b) b.click();
    return Boolean(b);
  `);
  // Dialog ODER Meldung abwarten (eine Fehlermeldung ist nach ~5 s weg, der Dialog wuerde sonst als „fehlt“ gezaehlt, ohne dass man den Grund sieht).
  const erstes = await pollUntil<string>(sicht, `return (document.querySelector(".modal button.mod-cta") || document.querySelector(".notice")) ? JSON.stringify({ cta: Boolean(document.querySelector(".modal button.mod-cta")), notices: Array.from(document.querySelectorAll(".notice")).map((n) => n.textContent), modale: Array.from(document.querySelectorAll(".modal")).map((m) => (m.textContent ?? "").slice(0, 100)) }) : null;`, 15_000, 100);
  let vorschau = Boolean(erstes && JSON.parse(erstes).cta);
  if (!vorschau) {
    vorschau = Boolean(await pollUntil<boolean>(sicht, `return document.querySelector(".modal button.mod-cta") ? true : null;`, 10_000, 300));
    if (!vorschau) console.log(`  [diag] Neuaufbau ${index}: erste Sicht ${erstes ?? "weder Dialog noch Meldung"}; Fehler in der Konsole: ${await sicht.evaluate<string>(`return JSON.stringify({ err: (window.__pseuErr ?? null), aktivesFenster: activeWindow === window, modalContainer: activeWindow.document.querySelectorAll(".modal-container").length, mod: Array.from(activeWindow.document.querySelectorAll(".modal")).map((m) => m.className + " :: " + (m.textContent ?? "").slice(0, 160) + " :: buttons=" + Array.from(m.querySelectorAll("button")).map((b) => b.className + "/" + b.textContent).join("|")) });`)}`);
  }
  // Erst jetzt den Stand merken: der Probelauf hat lastResult schon gesetzt, gewartet wird auf den ECHTEN Lauf nach „Run now“ (sonst liefert der naechste Aufruf den Rest des vorigen).
  const vorher = await lastFinished();
  if (vorschau) await clickReal(sicht, PSEU_CTA);
  const r = await pseuWarteLauf(cdp, `(() => { const r = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].service.lastResult(); return r && r.finishedAt !== ${JSON.stringify(vorher)}; })()`,
    `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].service.lastResult()`);
  return { ...r, vorschau: Boolean(vorschau) };
}

async function checkPseudonymize(cdp: Cdp, radicale: RunningServer, discovery: DiscoverInfo, port: number): Promise<void> {
  const basePath = await cdp.evaluate<string>(`return app.vault.adapter.basePath;`);
  const ids = [discovery.calendarId, discovery.addressbookId];
  const sammlungen = await cdp.evaluate<{ id: string; kind: string }[]>(`return app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].settings.collections.map((c) => ({ id: c.id, kind: c.kind }));`);
  void sammlungen;
  // Ausgangslage: nur das eigene Termin- und Kontaktobjekt auf dem Server, nur diese beiden Sammlungen aktiv (Aufgaben aus).
  for (const h of ["test/kalender/simple-1.ics", "test/kalender/allday-1.ics", "test/kalender/rec-1.ics", "test/kontakte/c3-1.vcf", "test/kontakte/c4-1.vcf"]) await davDelete(radicale, h);
  const s1 = await davPut(radicale, PSEU_EV_HREF, PSEU_EV_ICS, "text/calendar; charset=utf-8");
  const s2 = await davPut(radicale, PSEU_CO_HREF, PSEU_CO_VCF, "text/vcard; charset=utf-8");
  console.log(`  Server: PUT Termin HTTP ${s1}, PUT Kontakt HTTP ${s2}`);
  await cdp.evaluate(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    plugin.settings = { ...plugin.settings, collections: plugin.settings.collections.map((c) => ({ ...c, enabled: c.id === ${JSON.stringify(ids[0])} || c.id === ${JSON.stringify(ids[1])} })) };
    await plugin.saveSettings();
    return true;
  `);

  const diag = await cdp.evaluate<string>(`const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]; return JSON.stringify({ accounts: p.settings.accounts.map((a) => a.id), cols: p.settings.collections.map((c) => [c.id, c.accountId, c.kind, c.displayName, c.enabled, c.profileId]), profiles: p.settings.profiles.map((x) => [x.id, x.kind]) });`);
  console.log(`  Diagnose: ${diag}`);
  const diag2 = await cdp.evaluate<string>(`const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]; const r = await p.service.runAll({ dryRun: true }); return JSON.stringify({ cols: p.settings.collections.map((c) => ({ id: c.id, href: c.href, url: c.url, ctag: c.ctag, components: c.components })), pastDays: p.settings.sync.pastDays, dry: r.collections.map((c) => ({ id: c.collectionId, counts: c.counts, skipped: c.skippedReason, err: c.error, plans: c.plans.length })) }).slice(0, 1800);`);
  console.log(`  Diagnose Trockenlauf: ${diag2}`);
  console.log(`  Server GET Termin: ${(await pseuServerGet(radicale, PSEU_EV_HREF)).slice(0, 60).replace(/\r?\n/g, " ")}`);
  // ── A: Einstellungen ───────────────────────────────────────────────
  console.log("\nA · Einstellungen");
  await cdp.evaluate(`await app.plugins.disablePlugin(${JSON.stringify(PSEU_ID)}); return true;`);
  const e1 = await pseuOeffneEinstellungen(cdp, port);
  await sleep(600);
  const z1 = await cdp.evaluate<PseuZeilen | null>(PSEU_ZEILEN_LESEN);
  const bildA = await pseuBild(cdp, "A-einstellungen.png", e1.sicht).catch((e) => `Bild fehlgeschlagen: ${String(e)}`);
  const stellungen = z1 ? z1.zeilen.map((z) => z.segmente.map((s) => s.text).join("|")) : [];
  const dreiStellungen = z1 !== null && z1.zeilen.length === 2 && stellungen.every((s) => s === "Off|If available|Required");
  record("PS_A1", dreiStellungen && z1!.knoepfe === 2, `Zeilen „Pseudonymize“=${z1?.zeilen.length ?? "?"} (erwartet 2: Kalender, Kontakte; Aufgaben ohne), Stellungen=${JSON.stringify(stellungen)}, Knoepfe „Rebuild from the server…“=${z1?.knoepfe ?? "?"}; Zeilen der Seite: ${z1 ? z1.titel.join(" / ").slice(0, 400) : "-"}; ${bildA}`);
  // Klick auf „Required“ der ersten Zeile, Wert im Plugin und auf der Platte, dann Plugin neu laden.
  await cdp.evaluate(`
    const c = ${PSEU_TAB};
    const z = Array.from(c.querySelectorAll(".setting-item")).filter((z) => (z.querySelector(".setting-item-name")?.textContent ?? "").trim() === "Pseudonymize")[0];
    const b = z && Array.from(z.querySelectorAll(".okit-segmented-btn")).find((x) => x.textContent.trim() === "Required");
    if (b) b.click();
    return Boolean(b);
  `);
  await sleep(800);
  const gesetzt = await cdp.evaluate<string | null>(`const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]; const c = plugin.settings.collections.find((x) => x.id === ${JSON.stringify(ids[0])}); return c?.pseudonymize ?? null;`);
  const platte = await cdp.evaluate<string | null>(`const t = await app.vault.adapter.read(app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].manifest.dir + "/data.json"); const d = JSON.parse(t); const c = (d.collections || []).find((x) => x.id === ${JSON.stringify(ids[0])}); return c?.pseudonymize ?? null;`);
  await cdp.evaluate(`await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); return true;`);
  await sleep(800);
  const e2 = await pseuOeffneEinstellungen(cdp, port);
  await sleep(600);
  const z2 = await cdp.evaluate<PseuZeilen | null>(PSEU_ZEILEN_LESEN);
  const nachNeuladen = await cdp.evaluate<string | null>(`const c = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].settings.collections.find((x) => x.id === ${JSON.stringify(ids[0])}); return c?.pseudonymize ?? null;`);
  const aktivUi = z2 ? z2.zeilen.map((z) => z.segmente.filter((s) => s.aktiv).map((s) => s.text).join(",")) : [];
  record("PS_A2", gesetzt === "required" && platte === "required" && nachNeuladen === "required" && aktivUi[0] === "Required",
    `Klick „Required“: Plugin=${gesetzt}, data.json=${platte}; nach Plugin-Neuladen Plugin=${nachNeuladen}, Segment aktiv je Zeile=${JSON.stringify(aktivUi)} (Kontrolle: zweite Zeile bleibt „Off“: ${aktivUi[1] === "Off"})`);
  void e2;
  await schliesseEinstellungen(cdp);

  // ── B: „Verlangt“ ohne bereites Plugin ──────────────────────────────
  console.log("\nB · Verlangt ohne bereites Plugin");
  await cdp.evaluate(`await app.plugins.disablePlugin(${JSON.stringify(PSEU_ID)}); return true;`);
  await pseuSetMode(cdp, ids, "required");
  const vorB = await pseuStateInfo(cdp);
  await clearNotices(cdp);
  const rB = await pseuHandSync(cdp);
  const nachB = await pseuStateInfo(cdp);
  const notizenB = await pseuNotizen(cdp);
  const ctagBewegt = JSON.stringify(vorB.cols.map((c) => [c.ctag, c.syncToken])) !== JSON.stringify(nachB.cols.map((c) => [c.ctag, c.syncToken]));
  record("PS_B1", rB.done && notizenB.length === 0 && rB.created === 0 && rB.waiting >= 2 && !ctagBewegt && nachB.stateMitObjekt === 0,
    `Notizen=${notizenB.length}, created=${rB.created}, wartend=${rB.waiting}, ctag/syncToken vorher→nachher gleich=${!ctagBewegt} (${JSON.stringify(nachB.cols.map((c) => [c.ctag, c.syncToken]))}), State-Dateien mit dem Objekt=${nachB.stateMitObjekt}, Ergebnis=${rB.json}, Notices="${rB.notices.slice(0, 300)}"`);
  const grepB = pseuGrep(basePath, PSEU_KLARTEXT);
  // Kontrolle: derselbe Lauf mit Schalter Aus schreibt die Notizen im Klartext und rueckt ctag/syncToken vor.
  await pseuSetMode(cdp, ids, "off");
  const rBk = await pseuHandSync(cdp);
  const nachBk = await pseuStateInfo(cdp);
  const notizenBk = await pseuNotizen(cdp);
  const klartextBk = notizenBk.filter((n) => /Zorro Quarkmann/.test(n.text)).length;
  const grepBk = pseuGrep(basePath, PSEU_KLARTEXT);
  const bewegtBk = JSON.stringify(nachBk.cols.map((c) => [c.ctag, c.syncToken])) !== JSON.stringify(nachB.cols.map((c) => [c.ctag, c.syncToken]));
  record("PS_B2", rBk.created === 2 && notizenBk.length === 2 && klartextBk === 2 && bewegtBk && grepB.treffer.length === 0 && grepBk.treffer.length > 0,
    `Kontrolle Aus: created=${rBk.created}, Notizen=${notizenBk.length}, mit Klartext „Zorro Quarkmann“=${klartextBk}, ctag/syncToken bewegt=${bewegtBk}, Ergebnis=${rBk.json}, State-Dateien nach B=${JSON.stringify(nachB.stateDateien)}; Grep im ganzen Vault (${grepBk.dateien} Dateien): bei „Verlangt“ ${pseuTrefferText(grepB.treffer)} / bei Aus ${grepBk.treffer.length} Treffer (${pseuTrefferText(grepBk.treffer)})`);

  // ── C: „Verlangt“ mit bereitem Plugin ──────────────────────────────
  console.log("\nC · Verlangt mit bereitem Plugin");
  await pseuLeereVault(cdp);
  await cdp.evaluate(`await app.plugins.enablePlugin(${JSON.stringify(PSEU_ID)}); return true;`);
  await sleep(1500);
  const bereit = await pseuMachBereit(cdp);
  console.log(`  pseudonymizer: ${bereit.detail} (state=${bereit.state})`);
  await pseuSetMode(cdp, ids, "required");
  await clearNotices(cdp);
  const rC = await pseuHandSync(cdp);
  const notizenC = await pseuNotizen(cdp);
  const ev = notizenC.find((n) => n.path.startsWith("Events/"));
  const co = notizenC.find((n) => n.path.startsWith("Contacts/"));
  const platzC = (t: string | undefined): string[] => (t ?? "").match(PSEU_PLATZHALTER) ?? [];
  const grepC = pseuGrep(basePath, PSEU_KLARTEXT);
  const ausserhalb = grepC.treffer.filter((t) => t.bereich !== "pseudonymizer-eigen");
  record("PS_C1", bereit.ok && rC.created === 2 && notizenC.length === 2 && platzC(ev?.text).length >= 2 && platzC(co?.text).length >= 3,
    `ready=${bereit.ok}, created=${rC.created}, Prueffenster beantwortet=${rC.reviews}, Notizen=${notizenC.map((n) => n.path).join(", ")}, Platzhalter Termin=${JSON.stringify([...new Set(platzC(ev?.text))])}, Kontakt=${JSON.stringify([...new Set(platzC(co?.text))])}, Ergebnis=${rC.json}`);
  const bildC = await (async () => {
    if (!ev) return "(keine Notiz)";
    await cdp.evaluate(`const f = app.vault.getFileByPath(${JSON.stringify(ev.path)}); await app.workspace.getLeaf(false).openFile(f); return true;`);
    await sleep(1200);
    return pseuBild(cdp, "C-notiz-termin.png").catch((e) => `Bild fehlgeschlagen: ${String(e)}`);
  })();
  console.log(`  Notiz Termin:\n${(ev?.text ?? "").split("\n").map((l) => `    | ${l}`).join("\n")}\n  Notiz Kontakt:\n${(co?.text ?? "").split("\n").map((l) => `    | ${l}`).join("\n")}`);
  record("PS_C2", ausserhalb.length === 0 && grepC.dateien > 0 && grepBk.treffer.length > 0,
    `Grep ueber den ganzen Vault (${grepC.dateien} Dateien, inkl. data.json und state/) nach ${PSEU_KLARTEXT.length} Klartext-Werten: ausserhalb des eigenen Speichers des Pseudonymizers ${ausserhalb.length} Treffer (${pseuTrefferText(ausserhalb)}); im eigenen Speicher des Pseudonymizers ${grepC.treffer.length - ausserhalb.length} (${pseuTrefferText(grepC.treffer.filter((t) => t.bereich === "pseudonymizer-eigen"))}); Kontrolle (derselbe Grep bei Aus, PS_B2): ${grepBk.treffer.length} Treffer; ${bildC}`);

  // ── D: Rueckweg ───────────────────────────────────────────────────
  console.log("\nD · Rueckweg (Handaenderung → PUT)");
  const platzGesamt = [...new Set([...platzC(ev?.text), ...platzC(co?.text)])];
  const fmKey = await cdp.evaluate<string | null>(`
    const f = app.vault.getFileByPath(${JSON.stringify(ev?.path ?? "")}); if (!f) return null;
    const fm = app.metadataCache.getFileCache(f)?.frontmatter ?? {};
    return ["title", "summary", "location"].find((k) => typeof fm[k] === "string" && fm[k] !== "") ?? null;
  `);
  console.log(`  Hand-Aenderung am Feld: ${fmKey}`);
  const handAendern = async (suffix: string, pfad: string = ev?.path ?? ""): Promise<void> => {
    await cdp.evaluate(`
      const f = app.vault.getFileByPath(${JSON.stringify(pfad)});
      if (!f) return false;
      await app.fileManager.processFrontMatter(f, (fm) => { fm[${JSON.stringify(fmKey ?? "title")}] = String(fm[${JSON.stringify(fmKey ?? "title")}]) + ${JSON.stringify(suffix)}; });
      await app.workspace.getLeaf(false).openFile(f);
      return true;
    `);
    await sleep(1500);
  };
  const pushUndWarte = async (): Promise<{ vorschau: boolean; notices: string }> => {
    await clearNotices(cdp);
    await cdp.evaluate(`window.__pseuErr = []; if (!window.__pseuHook) { window.__pseuHook = true; const oe = console.error.bind(console); console.error = (...a) => { window.__pseuErr.push(a.map(String).join(" ").slice(0, 300)); oe(...a); }; window.addEventListener("unhandledrejection", (e) => window.__pseuErr.push("unhandled: " + String(e.reason).slice(0, 300))); } return true;`);
    const diagP = await cdp.evaluate<string>(`const f = app.workspace.getActiveFile(); const fm = f ? app.metadataCache.getFileCache(f)?.frontmatter : null; const ok = app.commands.executeCommandById(${JSON.stringify(`${PLUGIN_ID}:push-hand-edits`)}); return JSON.stringify({ aktiv: f?.path ?? null, title: fm?.title ?? null, befehlGefunden: ok, modale: document.querySelectorAll(".modal").length });`);
    console.log(`  [diag] push-hand-edits: ${diagP}`);
    // Modal ODER Meldung abwarten: ohne Plan zeigt der Befehl nur eine kurze Meldung, die nach 10 s laengst weg waere.
    await pollUntil<boolean>(cdp, `return (document.querySelector(".modal button.mod-cta") || document.querySelector(".notice")) ? true : null;`, 10_000, 100);
    const vorschau = await cdp.evaluate<boolean>(`return Boolean(document.querySelector(".modal button.mod-cta"));`);
    const vorab = vorschau ? "" : await notices(cdp);
    if (!vorschau && !vorab) console.log(`  [diag] push-hand-edits: weder Dialog noch Meldung; Konsole: ${await cdp.evaluate<string>(`return JSON.stringify(window.__pseuErr);`)}`);
    if (vorschau) { await sleep(400); await clickReal(cdp, PSEU_CTA); }
    await sleep(2500);
    return { vorschau: Boolean(vorschau), notices: vorab || (await notices(cdp)) };
  };
  await handAendern(" (neu)");
  const putD = await pushUndWarte();
  const serverD = await pseuServerGet(radicale, PSEU_EV_HREF);
  const platzImServer = (serverD.match(PSEU_PLATZHALTER) ?? []);
  const unfoldD = serverD.replace(/\r?\n[ \t]/g, "");
  record("PS_D1", putD.vorschau && /\(neu\)/.test(unfoldD) && /Zorro Quarkmann/.test(unfoldD) && platzImServer.length === 0,
    `Vorschau-Dialog=${putD.vorschau}, Server enthaelt „(neu)“=${/\(neu\)/.test(unfoldD)}, Klartext „Zorro Quarkmann“=${/Zorro Quarkmann/.test(unfoldD)}, Platzhalter auf dem Server=${platzImServer.length} (${platzImServer.join(",")}; gesucht: ${platzGesamt.join(",")}), Notices="${putD.notices.slice(0, 200)}", SUMMARY-Zeile: ${(unfoldD.match(/SUMMARY[^\r\n]*/) ?? [""])[0]}`);
  // Kontrolle: Plugin aus, dieselbe Aenderung → kein PUT und die Meldung.
  await cdp.evaluate(`await app.plugins.disablePlugin(${JSON.stringify(PSEU_ID)}); return true;`);
  await handAendern(" (neu2)");
  const putK = await pushUndWarte();
  const bildD = await pseuBild(cdp, "D-notice.png").catch((e) => `Bild fehlgeschlagen: ${String(e)}`);
  const serverK = (await pseuServerGet(radicale, PSEU_EV_HREF)).replace(/\r?\n[ \t]/g, "");
  record("PS_D2", putK.vorschau && !/\(neu2\)/.test(serverK) && /Nothing was sent/.test(putK.notices),
    `Plugin aus: Vorschau=${putK.vorschau}, Server enthaelt „(neu2)“=${/\(neu2\)/.test(serverK)} (erwartet false), Notice mit „Nothing was sent“=${/Nothing was sent/.test(putK.notices)}, Notices="${putK.notices.slice(0, 260)}"; ${bildD}`);
  await cdp.evaluate(`await app.plugins.enablePlugin(${JSON.stringify(PSEU_ID)}); return true;`);
  await sleep(1500);

  // ── E: Neuaufbau ───────────────────────────────────────────────────
  console.log("\nE · Neuaufbau");
  const bereit2 = await pseuMachBereit(cdp);
  console.log(`  pseudonymizer nach Wiedereinschalten: ${bereit2.detail} (state=${bereit2.state})`);
  // Ausgangslage Klartext: Aus + Neuaufbau (Rueckrichtung), dann Verlangt + Neuaufbau (Hinrichtung) mit einer handgeaenderten Notiz.
  const e3 = await pseuOeffneEinstellungen(cdp, port);
  const lesen = async (): Promise<PseuZeilen | null> => cdp.evaluate<PseuZeilen | null>(PSEU_ZEILEN_LESEN);
  const klickStellung = async (zeile: number, text: string): Promise<void> => {
    await cdp.evaluate(`
      ${PSEU_SEITE_OEFFNEN}
      const z = Array.from(c.querySelectorAll(".setting-item")).filter((z) => (z.querySelector(".setting-item-name")?.textContent ?? "").trim() === "Pseudonymize")[${zeile}];
      const b = z && Array.from(z.querySelectorAll(".okit-segmented-btn")).find((x) => x.textContent.trim() === ${JSON.stringify(text)});
      if (b) b.click();
      return true;
    `);
    await sleep(700);
  };
  void lesen;
  await klickStellung(0, "Off"); await klickStellung(1, "Off");
  const rueck0 = await pseuRebuildPerKnopf(cdp, 0, e3.sicht);
  const rueck1 = await pseuRebuildPerKnopf(cdp, 1, e3.sicht);
  const notizenE0 = await pseuNotizen(cdp);
  const klartextE0 = notizenE0.filter((n) => /Zorro/.test(n.text)).length;
  const klartextKontaktE0 = notizenE0.filter((n) => n.path.startsWith("Contacts/") && /Zorro/.test(n.text)).length;
  const terminUebersprungenE0 = [...rueck0.handEdited, ...rueck1.handEdited].some((p) => p.startsWith("Events/"));
  const grepE0 = pseuGrep(basePath, PSEU_KLARTEXT);
  const diagE0 = `Stellungen=${JSON.stringify((await pseuStateInfo(cdp)).cols.map((c) => c.mode))}; Notizen=${JSON.stringify(notizenE0.map((n) => ({ pfad: n.path, kopf: n.text.replace(/\s+/g, " ").slice(0, 260) })))}; Server-Kontakt=${(await pseuServerGet(radicale, PSEU_CO_HREF)).replace(/\r?\n/g, " ").slice(0, 260)}`;
  console.log(`  Diagnose E2: ${diagE0}`);
  // Soll: der Kontakt kommt im Klartext zurueck; der von Hand geaenderte Termin (Titel aus D) wird uebersprungen und genannt, er bleibt unveraendert (nicht „Klartext“).
  record("PS_E2", rueck0.vorschau && rueck1.vorschau && klartextKontaktE0 === 1 && terminUebersprungenE0 && grepE0.treffer.filter((t) => t.bereich !== "pseudonymizer-eigen").length > 0,
    `Rueckrichtung Aus + Neuaufbau: Vorschau je Sammlung=${rueck0.vorschau}/${rueck1.vorschau}, Kontakt-Notiz im Klartext=${klartextKontaktE0} von 1 (Notizen gesamt mit Klartext=${klartextE0}/${notizenE0.length}), Termin uebersprungen und genannt=${terminUebersprungenE0}, Grep-Treffer ausserhalb des Pseudonymizers=${grepE0.treffer.filter((t) => t.bereich !== "pseudonymizer-eigen").length}, Lauf=${rueck0.json} ${rueck1.json}`);
  // Hinrichtung mit einer handgeaenderten Notiz (der Kontakt bleibt unveraendert, der Termin wird von Hand geaendert).
  const evE = notizenE0.find((n) => n.path.startsWith("Events/"));
  const fmKeyE = await cdp.evaluate<string | null>(`
    const f = app.vault.getFileByPath(${JSON.stringify(evE?.path ?? "")}); if (!f) return null;
    const fm = app.metadataCache.getFileCache(f)?.frontmatter ?? {};
    return ["title", "summary", "location"].find((k) => typeof fm[k] === "string" && fm[k] !== "") ?? null;
  `);
  await cdp.evaluate(`
    const f = app.vault.getFileByPath(${JSON.stringify(evE?.path ?? "")});
    if (!f) return false;
    await app.fileManager.processFrontMatter(f, (fm) => { fm[${JSON.stringify(fmKeyE ?? "title")}] = String(fm[${JSON.stringify(fmKeyE ?? "title")}]) + " HAND"; });
    return true;
  `);
  await sleep(1500);
  await klickStellung(0, "Required"); await klickStellung(1, "Required");
  const hin0 = await pseuRebuildPerKnopf(cdp, 0, e3.sicht);
  const hin1 = await pseuRebuildPerKnopf(cdp, 1, e3.sicht);
  const bildE = await pseuBild(cdp, "E-neuaufbau.png", e3.sicht).catch((e) => `Bild fehlgeschlagen: ${String(e)}`);
  const notizenE1 = await pseuNotizen(cdp);
  const evE1 = notizenE1.find((n) => n.path.startsWith("Events/"));
  const coE1 = notizenE1.find((n) => n.path.startsWith("Contacts/"));
  const uebersprungen = [...hin0.handEdited, ...hin1.handEdited];
  const coKlartext = /Zorro|Quarkmann/.test(coE1?.text ?? "");
  record("PS_E1", hin0.vorschau && hin1.vorschau && platzC(coE1?.text).length >= 3 && !coKlartext && /HAND/.test(evE1?.text ?? "") && uebersprungen.some((p) => p.startsWith("Events/")),
    `Aus→Verlangt + Neuaufbau: Kontakt-Notiz mit Platzhaltern=${platzC(coE1?.text).length} Stueck, Kontakt ohne Klartext=${!coKlartext}; handgeaenderter Termin bleibt (HAND=${/HAND/.test(evE1?.text ?? "")}, Termin bleibt unveraendert, Titel aus D mit Platzhalter=${platzC(evE1?.text).length > 0}) und steht in handEdited=${JSON.stringify(uebersprungen)}; Notices="${(hin0.notices + " | " + hin1.notices).slice(0, 300)}"; ${bildE}`);

  // Einstellungsfenster schliessen: solange es das aktive Fenster ist, oeffnen Befehls-Vorschau und Meldungen dort, nicht im Hauptfenster (F1/F2 sahen sie nicht).
  await cdp.evaluate(`app.setting.close(); return true;`).catch(() => undefined);
  if (e3.eigenesFenster) { try { e3.sicht.close(); } catch { /* schon zu */ } }
  await sleep(800);

  // ── F: Schalter „Aus“ mit Platzhalter-Notiz (Review-Fixes, kit bd407b6f) und Anschrift ───────────────
  console.log("\nF · Aus mit Platzhalter-Notiz, Anschrift");
  await cdp.evaluate(`const f = app.vault.getFileByPath(${JSON.stringify(evE1?.path ?? "")}); if (f) await app.vault.delete(f); return true;`);
  await pseuSetMode(cdp, ids, "required");
  await pseuHandSync(cdp, true); // Notiz geloescht, Server-Objekt unveraendert: nur ein Neuaufbau legt sie wieder an (der Abgleich kennt das Objekt am ETag)
  // Hinweis: nach dem Loeschen ist der Termin nicht mehr im State als Notiz vorhanden; ein Rebuild-freier Abgleich legt ihn neu an oder meldet ihn; wir pruefen das Ergebnis.
  const evF = (await pseuNotizen(cdp)).find((n) => n.path.startsWith("Events/"));
  const coF = (await pseuNotizen(cdp)).find((n) => n.path.startsWith("Contacts/"));
  const adrZeile = (coF?.text ?? "").split("\n").filter((l) => /adr|address|anschrift|street|city|postal/i.test(l));
  record("PS_F3", Boolean(coF) && !/Quarkstadt|80331|Quarkweg/.test(coF?.text ?? "") && platzC(coF?.text).length >= 3,
    `Kontakt-Notiz mit Anschrift: Ort/PLZ/Strasse im Klartext=${/Quarkstadt|80331|Quarkweg/.test(coF?.text ?? "")} (erwartet false); Zeilen zur Anschrift: ${JSON.stringify(adrZeile).slice(0, 300)}`);
  const platzF = platzC(evF?.text).length;
  await pseuSetMode(cdp, ids, "off");
  const ersatzEv = evF;
  if (ersatzEv) {
    await cdp.evaluate(`const f = app.vault.getFileByPath(${JSON.stringify(ersatzEv.path)}); await app.workspace.getLeaf(false).openFile(f); return true;`);
    await handAendern(" (aus)", ersatzEv.path);
    const putF = await pushUndWarte();
    const serverF = (await pseuServerGet(radicale, PSEU_EV_HREF)).replace(/\r?\n[ \t]/g, "");
    record("PS_F1", platzF >= 2 && putF.vorschau && /\(aus\)/.test(serverF) && (serverF.match(PSEU_PLATZHALTER) ?? []).length === 0 && /Zorro Quarkmann/.test(serverF),
      `Schalter Aus, Notiz traegt ${platzF} Platzhalter, Plugin bereit: Server enthaelt „(aus)“=${/\(aus\)/.test(serverF)}, Klartext-Name=${/Zorro Quarkmann/.test(serverF)}, Platzhalter auf dem Server=${(serverF.match(PSEU_PLATZHALTER) ?? []).length}, Notices="${putF.notices.slice(0, 160)}"`);
    // Der Push in F1 hat die Notiz per Resync im Klartext neu geschrieben (Stellung Aus): fuer F2 mit bereitem Plugin wieder in die Platzhalter-Fassung bringen (Verlangt + Neuaufbau), dann Plugin aus und Stellung Aus.
    await pseuSetMode(cdp, ids, "required");
    await pseuHandSync(cdp, true);
    await cdp.evaluate(`await app.plugins.disablePlugin(${JSON.stringify(PSEU_ID)}); return true;`);
    await pseuSetMode(cdp, ids, "off");
    const noch = await pseuNotiz(cdp, PSEU_EV_UID);
    if (noch && platzC(noch.text).length >= 1) {
      await handAendern(" (aus2)", noch.path);
      const putF2 = await pushUndWarte();
      const serverF2 = (await pseuServerGet(radicale, PSEU_EV_HREF)).replace(/\r?\n[ \t]/g, "");
      record("PS_F2", putF2.vorschau && !/\(aus2\)/.test(serverF2) && /Nothing was sent/.test(putF2.notices),
        `Schalter Aus, Platzhalter-Notiz, Plugin nicht bereit: Server enthaelt „(aus2)“=${/\(aus2\)/.test(serverF2)} (erwartet false), Meldung „Nothing was sent“=${/Nothing was sent/.test(putF2.notices)}, Notices="${putF2.notices.slice(0, 200)}"`);
    } else record("PS_F2", false, `Notiz nach dem Push traegt keine Platzhalter mehr (Platzhalter=${noch ? platzC(noch.text).length : "keine Notiz"}): Kontrolle nicht erzeugbar`);
  } else {
    record("PS_F1", false, "Termin-Notiz nach Loeschen und Abgleich nicht neu entstanden");
    record("PS_F2", false, "Vorbedingung PS_F1 fehlt");
  }

  record("PS_G1", discovery.collections === 3 && discovery.warnings === 0 && rC.created === 2 && /\(neu\)/.test(unfoldD),
    `Discovery ${discovery.collections} Sammlungen/${discovery.warnings} Warnungen, Listen+Anlegen (C1 created=${rC.created}), PUT (D1: „(neu)“ auf dem Server=${/\(neu\)/.test(unfoldD)})`);
  // ── G: Weiterleitung mit Authorization-Kopf (kit request.ts / safe-redirect-request.ts) ─────────────
  console.log("\nG · 302 auf anderen Ursprung");
  const logA: { url: string; auth: string | null }[] = [];
  const logB: { url: string; auth: string | null }[] = [];
  const srvB = createServer((rq, rs) => { logB.push({ url: rq.url ?? "", auth: (rq.headers["authorization"] as string | undefined) ?? null }); rs.writeHead(404); rs.end(); });
  await new Promise<void>((ok) => srvB.listen(0, "127.0.0.1", ok));
  const portB = (srvB.address() as { port: number }).port;
  let ziel = `http://127.0.0.1:${portB}/ziel`;
  const srvA = createServer((rq, rs) => {
    logA.push({ url: rq.url ?? "", auth: (rq.headers["authorization"] as string | undefined) ?? null });
    if ((rq.url ?? "").startsWith("/gleich")) { rs.writeHead(404); rs.end(); return; }
    rs.writeHead(302, { Location: ziel }); rs.end();
  });
  await new Promise<void>((ok) => srvA.listen(0, "127.0.0.1", ok));
  const portA = (srvA.address() as { port: number }).port;
  const versuch = async (basis: string): Promise<string> => cdp.evaluate<string>(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const account = { id: "acc-redir", name: "Redir", baseUrl: ${JSON.stringify(basis)}, username: "u", secretId: ${JSON.stringify(SECRET_ID)}, insecureHttp: true };
    try { await plugin.discoverAccount(account); return "ok"; } catch (e) { return "Fehler: " + String(e && e.message || e).slice(0, 160); }
  `);
  const rAnders = await versuch(`http://127.0.0.1:${portA}/`);
  const aSahAuth = logA.some((l) => l.auth !== null);
  const bAuth = logB.filter((l) => l.auth !== null).length;
  // Eine Anfrage mit Inhalt (PROPFIND) folgt nicht auf einen anderen Server: der Zielserver darf auch leer ausgehen. Dass der Weg lebt, zeigen Quelle und PS-G3.
  record("PS_G2", aSahAuth && bAuth === 0,
    `302 auf anderen Port: Quelle sah Authorization=${aSahAuth} (Kontrolle: der Kopf wird gesendet), Zielserver bekam ${logB.length} Anfrage(n), davon mit Authorization=${bAuth} (erwartet 0); Discovery-Antwort: ${rAnders}`);
  logA.length = 0;
  ziel = `http://127.0.0.1:${portA}/gleich`;
  const rGleich = await versuch(`http://127.0.0.1:${portA}/`);
  const gleichMit = logA.filter((l) => l.url.startsWith("/gleich") && l.auth !== null).length;
  record("PS_G3", gleichMit >= 1, `Kontrolle gleicher Ursprung: Anfragen an /gleich mit Authorization=${gleichMit} (erwartet >=1); Antwort: ${rGleich}`);
  srvA.close(); srvB.close();
  await schliesseEinstellungen(cdp);
}

// ── P33-P35: Serveradresse von aussen, Weiterleitung beim Speichern, Uebernahme ───────────────────

interface Anfrage { method: string; url: string; auth: boolean; body: string }

/** Lokaler Mitschreib-Server auf freiem Port: haelt je Anfrage fest, ob ein Authorization-Kopf dabei war. */
async function mitschreibServer(antwort: (url: string) => { status: number; location?: string }): Promise<{ origin: string; log: Anfrage[]; close(): void }> {
  const log: Anfrage[] = [];
  const srv = createServer((rq, rs) => {
    const teile: Buffer[] = [];
    rq.on("data", (d: Buffer) => teile.push(d));
    rq.on("end", () => {
      log.push({ method: rq.method ?? "", url: rq.url ?? "", auth: rq.headers["authorization"] !== undefined, body: Buffer.concat(teile).toString("utf8") });
      const a = antwort(rq.url ?? "");
      rs.writeHead(a.status, a.location ? { Location: a.location } : {});
      rs.end();
    });
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  const origin = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  return { origin, log, close: () => { srv.closeAllConnections(); srv.close(); } };
}

async function schalteAufgabenAus(cdp: Cdp, todoId: string): Promise<void> {
  await cdp.evaluate(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    plugin.settings = { ...plugin.settings, collections: plugin.settings.collections.map((c) => ({ ...c, enabled: c.id !== ${JSON.stringify(todoId)} })) };
    await plugin.saveSettings();
    return true;
  `);
}

async function ladeNeu(cdp: Cdp): Promise<void> {
  const P = `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]`;
  await cdp.evaluate(`await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); return true;`);
  await requireUntil(cdp, `${P} && typeof ${P}.discoverAccount === "function" && ${P}.service && ${P}.settings`, "Plugin nach dem Neuladen nicht bereit");
}

/** Wartet, bis das laufende Plugin die von aussen geschriebene data.json uebernommen hat; kommt Obsidians Waechter nicht, ruft der Treiber den Weg selbst. */
async function uebernimmVonAussen(cdp: Cdp, origin: string): Promise<string> {
  const P = `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]`;
  const steht = `${P}.settings.accounts.some((a) => a.id === ${JSON.stringify(ACCOUNT_ID)} && a.baseUrl.startsWith(${JSON.stringify(`${origin}/`)}))`;
  if (await pollUntil<boolean>(cdp, `return ${steht} ? true : null;`, 8000, 300)) return "Obsidian rief onExternalSettingsChange";
  await cdp.evaluate(`await ${P}.onExternalSettingsChange(); return true;`);
  await requireUntil(cdp, steht, "Die von aussen geschriebene Adresse kam nicht im Plugin an");
  return "onExternalSettingsChange vom Treiber gerufen";
}

async function checkP33(cdp: Cdp, radicale: RunningServer): Promise<void> {
  const zweiter = await mitschreibServer(() => ({ status: 404 }));
  let zurueck: (() => void) | undefined;
  try {
    const datei = await cdp.evaluate<string>(`return app.vault.adapter.basePath + "/" + app.vault.configDir + "/plugins/${PLUGIN_ID}/data.json";`);
    const vorher = await syncJetzt(cdp);
    const original = readFileSync(datei, "utf8");
    const bisher = new URL(radicale.baseUrl).origin;
    // Wie von einem anderen Geraet: Kontoadresse und alle daraus gebildeten Adressen zeigen auf den zweiten Server.
    zurueck = () => writeFileSync(datei, original);
    writeFileSync(datei, original.split(bisher).join(zweiter.origin));
    const weg = await uebernimmVonAussen(cdp, zweiter.origin);
    const r = await cdp.evaluate<{ pruefung: string; abgleich: string[] }>(`
      const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
      const account = plugin.settings.accounts.find((a) => a.id === ${JSON.stringify(ACCOUNT_ID)});
      let pruefung = "ohne Fehler";
      try { await plugin.discoverAccount(account); } catch (e) { pruefung = String((e && e.message) || e).slice(0, 160); }
      const lauf = await plugin.service.runAll();
      return { pruefung, abgleich: lauf.collections.map((c) => (c.ok ? "ok" : String(c.error || c.skippedReason || "nicht ok").slice(0, 80))) };
    `);
    await new Promise((ok) => setTimeout(ok, 1500));
    const mitKopf = zweiter.log.filter((a) => a.auth).length;
    zurueck(); zurueck = undefined;
    await uebernimmVonAussen(cdp, bisher);
    const nachher = await syncJetzt(cdp);
    record("P33", vorher && mitKopf === 0 && nachher,
      `zweiter Server: ${zweiter.log.length} Anfrage(n), davon mit Authorization=${mitKopf} (erwartet 0); ${weg}; Abgleich vorher ok=${vorher}, nach Rueckkehr zur alten Adresse ohne neue Eingabe ok=${nachher}; Verbindungspruefung: ${r.pruefung}; Abgleich: ${JSON.stringify(r.abgleich)}`);
  } catch (e) {
    unmeasured("P33", e instanceof Error ? e.message : String(e));
  } finally {
    zurueck?.();
    zweiter.close();
  }
}

async function checkP34(cdp: Cdp): Promise<void> {
  const ziel = await mitschreibServer(() => ({ status: 201 }));
  let location = `${ziel.origin}/ziel.ics`;
  const quelle = await mitschreibServer((url) => (url.startsWith("/gleich") ? { status: 201 } : { status: 307, location }));
  try {
    const speichere = (): Promise<string> => cdp.evaluate<string>(`
      const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
      const account = { id: "acc-weiter", name: "Weiter", baseUrl: ${JSON.stringify(`${quelle.origin}/`)}, username: "u", secretId: "" };
      try {
        const res = await plugin.deps.transportFor(account, "nur-ein-platzhalter")({ url: ${JSON.stringify(`${quelle.origin}/x.ics`)}, method: "PUT", headers: { "Content-Type": "text/calendar" }, body: "BEGIN:VCALENDAR\\r\\nSUMMARY:p34\\r\\nEND:VCALENDAR\\r\\n" });
        return "Status " + res.status + " " + String(res.text || "").slice(0, 120);
      } catch (e) { return "Fehler: " + String((e && e.message) || e).slice(0, 160); }
    `);
    const anders = await speichere();
    await new Promise((ok) => setTimeout(ok, 500));
    const beimZiel = ziel.log.length;
    const gesendet = quelle.log.some((a) => a.method === "PUT" && a.auth && a.body.includes("p34"));
    location = `${quelle.origin}/gleich.ics`;
    const gleich = await speichere();
    const gefolgt = quelle.log.some((a) => a.url === "/gleich.ics" && a.method === "PUT" && a.body.includes("p34"));
    record("P34", gesendet && beimZiel === 0 && gefolgt,
      `anderer Server: ${beimZiel} Anfrage(n)${beimZiel > 0 ? ` (${ziel.log.map((a) => `${a.method}, Inhalt=${a.body.includes("p34")}, Authorization=${a.auth}`).join("; ")})` : ""} (erwartet 0), Quelle bekam das PUT=${gesendet}; Antwort: ${anders}. Kontrolle gleicher Server: PUT samt Inhalt am Ziel=${gefolgt}; Antwort: ${gleich}`);
  } catch (e) {
    unmeasured("P34", e instanceof Error ? e.message : String(e));
  } finally {
    ziel.close();
    quelle.close();
  }
}

// ── P36/P37: kaputter Eintrag, fehlendes Passwort ────────────────────────
/** Reicht alles an Radicale weiter; jedes Paket mit `kaputt` und der Einzelabruf davon enden mit 500. */
async function stoerServer(ziel: string, kaputt: string): Promise<{ baseUrl: string; gestoert: () => number; close(): void }> {
  let n = 0;
  const srv = createServer((rq, rs) => {
    const teile: Buffer[] = [];
    rq.on("data", (d: Buffer) => teile.push(d));
    rq.on("end", () => {
      const body = Buffer.concat(teile).toString("utf8");
      const url = rq.url ?? "/";
      if ((rq.method === "REPORT" && body.includes("multiget") && body.includes(kaputt)) || (rq.method === "GET" && url.endsWith(kaputt))) {
        n++;
        rs.writeHead(500); rs.end(); return;
      }
      const headers: Record<string, string> = {};
      for (const k of ["authorization", "content-type", "depth", "if-match", "if-none-match", "prefer"]) {
        const v = rq.headers[k];
        if (typeof v === "string") headers[k] = v;
      }
      void fetch(new URL(url, ziel), { method: rq.method ?? "GET", headers, body: body === "" ? undefined : body, redirect: "manual" })
        .then(async (res) => {
          const out: Record<string, string> = {};
          for (const k of ["content-type", "etag", "location", "dav"]) { const v = res.headers.get(k); if (v !== null) out[k] = v; }
          const text = Buffer.from(await res.arrayBuffer());
          rs.writeHead(res.status, out); rs.end(text);
        })
        .catch(() => { rs.writeHead(502); rs.end(); });
    });
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  return { baseUrl: `http://127.0.0.1:${(srv.address() as { port: number }).port}/`, gestoert: () => n, close: () => { srv.closeAllConnections(); srv.close(); } };
}

async function checkP36(cdp: Cdp, radicale: RunningServer): Promise<void> {
  const P = `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]`;
  const lauf = Date.now();
  const coll = `test/kaputt-${lauf}/`, accId = `acc-kaputt-${lauf}`, secretId = `calendar-notes-${accId}`;
  const uids = ["a", "b", "c"].map((x) => `p36-${x}-${lauf}@test`);
  const namen = ["p36-a.ics", "p36-kaputt.ics", "p36-c.ics"];
  let server: Awaited<ReturnType<typeof stoerServer>> | undefined;
  let vorher: string | undefined;
  try {
    const auth = davAuthHeader(radicale.user, radicale.pass);
    const mk = await fetch(new URL(coll, radicale.baseUrl), {
      method: "MKCALENDAR", headers: { Authorization: auth, "Content-Type": "application/xml; charset=utf-8" },
      body: '<?xml version="1.0" encoding="utf-8"?><C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:set><D:prop><D:displayname>Kaputt</D:displayname></D:prop></D:set></C:mkcalendar>',
    });
    const tag = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
    const puts: number[] = [];
    for (let i = 0; i < 3; i++) {
      const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//smoke//DE", "BEGIN:VEVENT", `UID:${uids[i]}`, "DTSTAMP:20260101T000000Z", `DTSTART:${tag}T1${i}0000Z`, `DTEND:${tag}T1${i}3000Z`, `SUMMARY:Probe P36 ${"abc"[i]}`, "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
      puts.push(await davPut(radicale, `${coll}${namen[i]}`, ics, "text/calendar; charset=utf-8"));
    }
    if (mk.status >= 300 || puts.some((p) => p >= 300)) {
      unmeasured("P36", `Vorbedingung: MKCALENDAR ${mk.status}, PUT ${puts.join("/")}`);
      return;
    }
    server = await stoerServer(radicale.baseUrl, "p36-kaputt.ics");
    vorher = await cdp.evaluate<string>(`return JSON.stringify(${P}.settings);`);
    const r = await cdp.evaluate<{ sammlungen: number; ok: boolean; text: string }>(`
      const plugin = ${P};
      const account = { id: ${JSON.stringify(accId)}, name: "Kaputt", baseUrl: ${JSON.stringify(server.baseUrl)}, username: ${JSON.stringify(radicale.user)}, secretId: ${JSON.stringify(secretId)} };
      plugin.settings = { ...plugin.settings, accounts: [...plugin.settings.accounts, account] };
      app.secretStorage.setSecret(${JSON.stringify(secretId)}, ${JSON.stringify(radicale.pass)});
      await plugin.saveSettings();
      plugin.settingTab.mergeDiscoveredCollections(account, await plugin.discoverAccount(account));
      plugin.settings = { ...plugin.settings, collections: plugin.settings.collections.map((c) => ({ ...c, enabled: c.accountId === account.id && c.displayName === "Kaputt" })) };
      await plugin.saveSettings();
      const ids = plugin.settings.collections.filter((c) => c.enabled).map((c) => c.id);
      const lauf = await plugin.service.runAll();
      const meine = lauf.collections.filter((c) => ids.includes(c.collectionId));
      return { sammlungen: ids.length, ok: meine.every((c) => c.ok), text: JSON.stringify(meine.map((c) => ({ ok: c.ok, error: c.error, errors: c.errors, counts: c.counts }))) };
    `);
    await new Promise((ok) => setTimeout(ok, 1500));
    const da: boolean[] = [];
    for (const uid of uids) da.push((await notizMitUid(cdp, uid).catch(() => "")) !== "");
    const genannt = r.text.includes("p36-kaputt");
    record("P36", server.gestoert() > 0 && r.sammlungen === 1 && da[0] === true && da[1] === false && da[2] === true && genannt,
      `Server antwortete ${server.gestoert()}x mit 500; Sammlungen=${r.sammlungen}; Notizen vorhanden a=${da[0]}, kaputter=${da[1]}, c=${da[2]} (erwartet true/false/true); Meldung nennt den Eintrag=${genannt}; Lauf: ${r.text.slice(0, 260)}`);
  } catch (e) {
    unmeasured("P36", e instanceof Error ? e.message : String(e));
  } finally {
    if (vorher !== undefined) {
      await cdp.evaluate(`${P}.settings = JSON.parse(${JSON.stringify(vorher)}); await ${P}.saveSettings(); for (const id of await app.secretStorage.listSecrets()) if (id.startsWith(${JSON.stringify(secretId)})) ${SECRET_WEG("id")} return true;`);
    }
    server?.close();
    await davDelete(radicale, coll).catch(() => 0);
  }
}

async function checkP37(cdp: Cdp, radicale: RunningServer): Promise<void> {
  const P = `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]`;
  const account = `${P}.settings.accounts.find((a) => a.id === ${JSON.stringify(ACCOUNT_ID)})`;
  try {
    await clearNotices(cdp);
    const r = await cdp.evaluate<{ weg: number; laeufe: { ok: boolean; error: string }[] }>(`
      const plugin = ${P};
      const acc = ${account};
      let weg = 0;
      for (const id of await app.secretStorage.listSecrets()) if (id === acc.secretId || id.startsWith(acc.secretId + "-")) { ${SECRET_WEG("id")} weg++; }
      const ids = plugin.settings.collections.filter((c) => c.accountId === acc.id && c.enabled).map((c) => c.id);
      const stand = () => ids.map((id) => plugin.settingTab.host.status(id).lastRun);
      const vorher = JSON.stringify(stand());
      app.commands.executeCommandById(${JSON.stringify(`${PLUGIN_ID}:sync-all`)});
      for (let i = 0; i < 60 && JSON.stringify(stand()) === vorher; i++) await new Promise((ok) => setTimeout(ok, 250));
      await new Promise((ok) => setTimeout(ok, 1000));
      return { weg, laeufe: stand().map((l) => ({ ok: !!(l && l.ok), error: String((l && l.error) || "") })) };
    `);
    const meldungen = await notices(cdp);
    const ehrlich = r.laeufe.length > 0 && r.laeufe.every((l) => !l.ok && /passwor/i.test(l.error) && l.error.includes(ACCOUNT_NAME));
    const gemeldet = /passwor/i.test(meldungen) && meldungen.includes(ACCOUNT_NAME);
    record("P37", r.weg > 0 && ehrlich && gemeldet,
      `${r.weg} Eintrag/Eintraege entfernt; Status je Sammlung: ${JSON.stringify(r.laeufe).slice(0, 240)}; Meldung nennt Passwort und Konto=${gemeldet}${meldungen ? `: ${meldungen.slice(0, 160)}` : ""}`);
  } catch (e) {
    unmeasured("P37", e instanceof Error ? e.message : String(e));
  } finally {
    await cdp.evaluate(`app.secretStorage.setSecret(${account}.secretId, ${JSON.stringify(radicale.pass)}); return true;`);
  }
}

/** Erst die veroeffentlichte Fassung (`--alt-main`) speichert das Passwort und gleicht ab, dann die neue im selben Profil und Vault. */
async function checkP35(cdp: Cdp, radicale: RunningServer, vaultMain: string, altMain: string): Promise<void> {
  if (altMain === "") {
    unmeasured("P35", "--alt-main <main.js der veroeffentlichten Fassung> fehlt");
    return;
  }
  try {
    const id = `acc-upgrade-${Date.now()}`, secretId = `calendar-notes-${id}`, uid = "p35@test";
    const neuesMain = readFileSync(vaultMain);
    // Geraetevermerk der neuen Fassung zu diesem Konto: Beleg, welche Fassung gerade lief.
    const vermerkt = (): Promise<boolean> => cdp.evaluate<boolean>(`return Object.keys(localStorage).some((k) => k.includes("account-hosts") && String(localStorage.getItem(k)).includes(${JSON.stringify(id)}));`);

    writeFileSync(vaultMain, readFileSync(resolve(altMain)));
    await ladeNeu(cdp);
    await cdp.evaluate(`
      const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
      const account = { id: ${JSON.stringify(id)}, name: "Uebernahme", baseUrl: ${JSON.stringify(radicale.baseUrl)}, username: ${JSON.stringify(radicale.user)}, secretId: ${JSON.stringify(secretId)} };
      plugin.settings = { ...plugin.settings, accounts: [account], collections: [], sync: { ...plugin.settings.sync, pastDays: ${FIXTURE_PAST_DAYS} } };
      app.secretStorage.setSecret(${JSON.stringify(secretId)}, ${JSON.stringify(radicale.pass)});
      await plugin.saveSettings();
      return true;
    `);
    await ladeNeu(cdp);
    const alt = await cdp.evaluate<{ sammlungen: number; ok: boolean }>(`
      const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
      const account = plugin.settings.accounts.find((a) => a.id === ${JSON.stringify(id)});
      plugin.settingTab.mergeDiscoveredCollections(account, await plugin.discoverAccount(account));
      plugin.settings = { ...plugin.settings, collections: plugin.settings.collections.map((c) => ({ ...c, enabled: c.displayName !== "Aufgaben" })) };
      await plugin.saveSettings();
      const lauf = await plugin.service.runAll();
      return { sammlungen: lauf.collections.length, ok: lauf.collections.every((c) => c.ok) };
    `);
    const altOhneVermerk = !(await vermerkt());

    const tag = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10).replaceAll("-", "");
    const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//smoke//DE", "BEGIN:VEVENT", `UID:${uid}`, "DTSTAMP:20260101T000000Z", `DTSTART:${tag}T100000Z`, `DTEND:${tag}T110000Z`, "SUMMARY:Probe P35", "END:VEVENT", "END:VCALENDAR", ""].join("\r\n");
    const put = await davPut(radicale, "test/kalender/p35.ics", ics, "text/calendar; charset=utf-8");

    await clearNotices(cdp);
    writeFileSync(vaultMain, neuesMain);
    await ladeNeu(cdp);
    const neu = await cdp.evaluate<{ abgleich: boolean; passwort: boolean }>(`
      const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
      const lauf = await plugin.service.runAll();
      const account = plugin.settings.accounts.find((a) => a.id === ${JSON.stringify(id)});
      return { abgleich: lauf.collections.length > 0 && lauf.collections.every((c) => c.ok), passwort: app.secretStorage.getSecret(account.secretId) === ${JSON.stringify(radicale.pass)} };
    `);
    const notiz = await notizMitUid(cdp, uid).catch(() => "");
    const meldungen = await notices(cdp);
    const nachfrage = /passwor|kennwort/i.test(meldungen);
    const neuVermerkt = await vermerkt();
    record("P35", alt.ok && alt.sammlungen > 0 && altOhneVermerk && put < 300 && neu.abgleich && neu.passwort && notiz !== "" && !nachfrage && neuVermerkt,
      `veroeffentlichte Fassung: ${alt.sammlungen} Sammlungen abgeglichen ok=${alt.ok}, Geraetevermerk=${!altOhneVermerk}; neue Fassung: Abgleich ok=${neu.abgleich}, Passwort unter der Kennung des Kontos=${neu.passwort}, neuer Server-Termin als Notiz=${notiz !== ""}, Passwort-Nachfrage=${nachfrage}, Geraetevermerk=${neuVermerkt}${meldungen ? `; Meldungen: ${meldungen.slice(0, 200)}` : ""}`);
  } catch (e) {
    unmeasured("P35", e instanceof Error ? e.message : String(e));
  }
}

// ── main ─────────────────────────────────────────────────────────────────
async function main(): Promise<void> {
  // Der Port ist PFLICHT: ein Default 9222 traefe die reguelaere Instanz (Dach-AGENTS § Staging-Vaults).
  const portArg = args.value("port");
  if (portArg === undefined || !Number.isInteger(Number(portArg))) {
    throw new Error("--port <n> fehlt. Dieser Treiber hat keinen Standardport; die Zweitinstanz-Anleitung steht im Dateikopf.");
  }
  const port = Number(portArg);
  const vault = arg("vault", "calendar-notes");
  const section = arg("section", "generic") as Section;
  if (!(section in SOLL_JE_ABSCHNITT)) throw new Error(`Unbekannter --section "${section}" (generic | pallas | todo | pseudonymize | zugang | uebernahme)`);
  const keep = flag("keep");
  const focus = flag("focus");
  const setup = flag("setup");
  bilanz = createBilanz({ punkte: sollFuer(section, focus) });

  if (setup) {
    await runSetup(port, vault);
    return;
  }

  const cdp = await attachTo("workspace", port, vault);
  if (!cdp) {
    console.error(
      `Kein Fenster fuer Vault "${vault}" auf Port ${port} gefunden. Pruefen:\n` +
        `  - Obsidian laeuft mit --remote-debugging-port=${port}\n` +
        `  - Der Staging-Vault ist als Fenster offen (ggf. window.electron.ipcRenderer.sendSync("vault-open", <pfad>, false) aus einem ANDEREN Fenster)\n` +
        `  - NICHT das eigene Arbeits-Vault verwenden — dieser Treiber schreibt Testdaten.`,
    );
    process.exitCode = 1;
    return;
  }
  if (focus) await requireVisible(cdp);
  // Frisches Profil: Vertrauensdialog bestaetigen, Restricted Mode aufheben, Plugin laden (nur im
  // eigenen Staging-Vault; ein fremdes Fenster bleibt unberuehrt und scheitert unten mit Ansage).
  bilderDir = arg("bilder", "");
  if (section === "pseudonymize" && bilderDir) await requireVisible(cdp);
  const instanz = await bereiteInstanzVor(cdp, { pluginIds: section === "pseudonymize" ? [PLUGIN_ID, PSEU_ID] : [PLUGIN_ID], nurVault: vault, sprache: "en" });
  console.log(`Instanz vorbereitet: ${instanz.hinweis}`);

  // HERKUNFT DES BUILDS, bevor irgendetwas gemessen wird — und bevor der try-Block den ersten
  // Zustand anfasst (Snapshots, Radicale, Sidebars). Ein Abbruch hier hinterlaesst nichts zum
  // Aufraeumen, deshalb steht er ausserhalb.
  //
  // Der Ort wird aus dem Fenster gelesen, an dem wir tatsaechlich haengen, nicht aus
  // `resolveVaultDir()`: `--vault` waehlt das Fenster ueber den Namen, und geprueft gehoert,
  // was gemessen wird. Faellt beides auseinander (offenes Fenster auf einem anderen Pfad als
  // der erwartete Staging-Vault), zeigt die Fehlermeldung den echten Pfad.
  //
  // Das zweite Argument ist nicht optional, sondern der ganze Punkt: einarmig bliebe nur das
  // `nosourcemap`-Suffix als Indiz, und das FEHLT beim haeufigsten Fehlfall — einem alten
  // eigenen Deploy. Der Guard warnte dann `ungeklaert` und liesse den Fehllauf durch.
  // Setzt voraus, dass `main.js` frisch gebaut ist (`npm run deploy` tut beides).
  //
  // ⚠️ Er ersetzt den Plugin-Reload weiter unten NICHT und wird von ihm nicht ersetzt: dies
  // hier belegt, dass der richtige Build auf der PLATTE liegt, der Reload, dass der PROZESS
  // ihn geladen hat. Beide Luecken sind real und keine deckt die andere ab.
  const ort = await cdp.evaluate<{ basePath: string; configDir: string }>(`
    return { basePath: app.vault.adapter.basePath, configDir: app.vault.configDir };
  `);
  requireEigenerBuild(
    join(ort.basePath, ort.configDir, "plugins", PLUGIN_ID, "main.js"),
    arg("mutiertes-main", "") ? resolve(arg("mutiertes-main", "")) : join(REPO_ROOT, "main.js"),
  );

  let radicale: RunningServer | undefined;

  // Alles, was dieser Lauf am Wirt oder am Rechner anlegt, meldet sich als EIGENER Aufraeumschritt beim
  // Abbruch-Modul der Brücke an (`beimAbbruch`), und zwar VOR der ersten Aenderung. Normalweg: `finally`
  // schliesst die Schritte rueckwaerts (`schliesse()`); Ctrl-C/SIGTERM: das Modul sperrt den Hauptzweig, faehrt
  // dieselben Schritte rueckwaerts (je Schritt hoechstens 1 s, deshalb nicht ein grosser), druckt die Bilanz und
  // endet mit Exit 130. Der fruehere lokale SIGINT-Handler lief neben dem `finally` her (Rennen). Gemessen vorher:
  // ein Ctrl-C ueberspringt das `finally` nicht, beendet aber Node sofort — Radicale, das Smoke-Konto, veraenderte
  // Vault-Notizen und State-Dateien blieben stehen, und der naechste Lauf las das Konto als „vorherigen Stand“ (P0).
  const schritte: ReturnType<typeof beimAbbruch>[] = [];
  const anmelden = (name: string, fn: () => Promise<unknown>): void => {
    schritte.push(
      beimAbbruch(async () => {
        try {
          await fn();
        } catch (e) {
          if (e instanceof AbbruchAusnahme) throw e;
          console.log(`Aufraeumen (${name}) fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
        }
      }, name),
    );
  };
  if (focus) anmelden("Vordergrund-Zwang loesen", () => releaseAlwaysOnTop(cdp).catch(() => undefined));

  try {
    const pluginPresent = await cdp.evaluate<boolean>( `return !!app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];`);
    if (!pluginPresent) throw new Error(`Plugin "${PLUGIN_ID}" ist im Fenster "${vault}" nicht geladen (${instanz.hinweis}) — deployt?`);

    // Das Plugin NEU LADEN, bevor irgendetwas gemessen wird. Ein offenes Fenster haelt den
    // Bundle, der beim Oeffnen im Speicher landete — ein frisch deployter `main.js` wird
    // nicht von selbst uebernommen. Ohne diesen Schritt misst der Lauf den ALTEN Stand, und
    // zwar unauffaellig: die Pruefpunkte bleiben gruen, sie sagen nur nichts ueber den Build,
    // den man gerade gebaut hat. Am teuersten faellt das bei der GEGENPROBE auf — ein
    // absichtlich eingebauter Defekt liegt dann gar nicht im laufenden Plugin, die Gegenprobe
    // bleibt gruen und sieht aus wie eine, die nichts findet.
    // (Anstoss von markdown-presentation-87 am 2026-09-03. Diese Stelle fuehrte deren
    // Lagebeschreibung zunaechst als falsch — das war eine Fehllesung: sie schrieb, ihr
    // Treiber tue das "hier" bereits, und "hier" meinte IHR Repo, wo es stimmt. Ich las es
    // als Aussage ueber diesen Treiber. Beide Saetze waren wahr; ein Deiktikon zeigt beim
    // Absender auf sein Repo und beim Empfaenger auf dessen. Vier Woerter mehr — das Repo
    // benennen statt zu zeigen — haetten es verhindert.)
    // Randnotiz: `requireEigenerBuild` (oben, vor dem try) belegt per sha1 die HERKUNFT des
    // Builds, nicht dass der Prozess ihn geladen hat — es ersetzt diesen Reload also nicht,
    // und dieser Reload ersetzt es nicht. Bis 2026-09-04 stand hier "Dieser Treiber nutzt es
    // bislang ohnehin nicht"; seitdem tut er es.
    const reloaded = await cdp.evaluate<string>(`
      const id = ${JSON.stringify(PLUGIN_ID)};
      const before = app.plugins.plugins[id];
      await app.plugins.disablePlugin(id);
      await app.plugins.enablePlugin(id);
      const after = app.plugins.plugins[id];
      if (!after) return "FEHLER: Plugin nach dem Neuladen nicht aktiv";
      return (after === before ? "unveraendert (verdaechtig)" : "frisch geladen") + ", Version " + after.manifest.version;
    `);
    console.log(`Plugin neu geladen: ${reloaded}`);

    // Das Smoke-Konto traegt IMMER die feste id `acc-smoke` (ACCOUNT_ID oben) — ein Rest aus
    // einem per SIGINT/SIGTERM abgebrochenen frueheren Lauf ist daran erkennbar, BEVOR dieser
    // Lauf `settingsSnapshot` erfasst. Ohne diesen Punkt wuerde der liegen gebliebene Zustand
    // als "vorheriger Stand" mitgesnapshotted und am Ende dieses Laufs wiederhergestellt statt
    // entfernt — die Aufraeumfunktion haette dann den falschen Zielzustand.
    const leftoverAccount = await cdp.evaluate<boolean>(`
      const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
      return (plugin.settings.accounts ?? []).some((a) => a.id === ${JSON.stringify(ACCOUNT_ID)});
    `);
    record("P0", !leftoverAccount,
      leftoverAccount
        ? `Konto "${ACCOUNT_ID}" gefunden und entfernt — vermutlich Ctrl-C/Crash im vorigen Lauf vor dessen Aufraeumen; dieser Lauf faehrt normal weiter`
        : "kein Rest in den Settings",
    );
    if (leftoverAccount) {
      await cdp.evaluate(`
        const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
        plugin.settings.accounts = (plugin.settings.accounts ?? []).filter((a) => a.id !== ${JSON.stringify(ACCOUNT_ID)});
        plugin.settings.collections = (plugin.settings.collections ?? []).filter((c) => c.accountId !== ${JSON.stringify(ACCOUNT_ID)});
        await plugin.saveSettings();
        ${SECRET_WEG(JSON.stringify(SECRET_ID))}
        ${UEBERNOMMEN_WEG}
        return true;
      `);
    }

    const settingsSnapshot = await cdp.evaluate<string>( `return JSON.stringify(app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].settings);`);
    const vaultSnapshot = await snapshotVault(cdp);
    const stateSnapshot = await snapshotState(cdp);
    if (!keep) {
      // Rueckwaerts gefahren: zuerst Settings, dann Vault-Notizen, dann State-Dateien (wie vor dem Umbau).
      anmelden("State-Dateien zuruecksetzen", () => pruneNewState(cdp, stateSnapshot));
      anmelden("Vault-Notizen zuruecksetzen", () => restoreVault(cdp, vaultSnapshot));
      anmelden("Settings zuruecksetzen", () =>
        cdp.evaluate(`
          const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
          plugin.settings = ${settingsSnapshot};
          await plugin.saveSettings();
          ${SECRET_WEG(JSON.stringify(SECRET_ID))}
          ${UEBERNOMMEN_WEG}
          return true;
        `),
      );
    }

    radicale = await startRadicale({
      port: RADICALE_PORT,
      fixtureDir: join(REPO_ROOT, "fixtures/radicale"),
      runDir: join(REPO_ROOT, ".radicale-run", String(RADICALE_PORT)),
    });
    const laufenderRadicale = radicale;
    anmelden("Radicale stoppen", async () => {
      await laufenderRadicale.stop();
      console.log("Radicale gestoppt.");
    });
    console.log(`Radicale: ${radicale.baseUrl}`);

    await checkP1(cdp);
    // P2b VOR `seedAccount`: er richtet sein eigenes Konto ueber die Oberflaeche ein und
    // raeumt es selbst wieder weg. Danach erst die Abkuerzung fuer alles Weitere — die
    // restlichen Pruefpunkte haben einen anderen Gegenstand als die Einrichtung.
    await checkP2bUiAuth(cdp, radicale);
    await seedAccount(cdp, radicale);
    // Gegenprobe VOR der echten Discovery: sie stellt das richtige Passwort selbst wieder her,
    // und P2 belegt danach den Erfolgsfall — erst beide zusammen sagen etwas ueber Auth aus.
    await checkP2aAuth(cdp, radicale);
    const discovery = await discoverAndMerge(cdp);
    await checkP2(discovery, section);
    await checkP2cUpdate(cdp, radicale);

    if (section === "pseudonymize") {
      // Der Schluessel der Messung (erfundener Schluessel im Wegwerf-Profil) bleibt nicht stehen; das Plugin `pseudonymizer` wird danach wieder eingeschaltet.
      anmelden("Pseudonymizer: Schluessel loeschen, Plugin wieder an", () =>
        cdp.evaluate(`
          try { await app.plugins.enablePlugin(${JSON.stringify(PSEU_ID)}); } catch {}
          const p = ${PSEU_P}; if (p && p.keys) p.keys.clear();
          return true;
        `),
      );
      await checkPseudonymize(cdp, radicale, discovery, port);
    } else if (section === "uebernahme") {
      const vaultMain = join(ort.basePath, ort.configDir, "plugins", PLUGIN_ID, "main.js");
      const neuesMain = readFileSync(vaultMain);
      // Nach den Settings-Schritten angemeldet, laeuft also VOR ihnen: erst wieder die neue Fassung, dann wird zurueckgesetzt.
      anmelden("Neue Fassung zuruecklegen, Schluesselbund-Eintraege der Uebernahme loeschen", async () => {
        writeFileSync(vaultMain, neuesMain);
        await ladeNeu(cdp);
        await cdp.evaluate(`for (const id of await app.secretStorage.listSecrets()) if (id.startsWith("calendar-notes-acc-upgrade-")) ${SECRET_WEG("id")} return true;`);
      });
      await checkP35(cdp, radicale, vaultMain, arg("alt-main", ""));
    } else if (section === "zugang") {
      await schalteAufgabenAus(cdp, discovery.todoId);
      await checkP33(cdp, radicale);
      await checkP34(cdp);
      await checkP36(cdp, radicale);
      await checkP37(cdp, radicale);
    } else if (section === "pallas") {
      const profileIds = await createPallasProfiles(cdp);
      await wirePallasCollections(cdp, profileIds);
      await checkP3(cdp, discovery);
    } else if (section === "todo") {
      // P21 misst die Zuweisung aus der Discovery — VOR jeder eigenen Aenderung, sonst
      // prueft er den selbst gesetzten Zustand.
      await checkP21(cdp, discovery);
      await enableOnlyTodo(cdp, discovery.todoId);
      await checkP20(cdp, discovery);
      const note = await syncTodosAndRead(cdp);
      await checkP22to24(cdp, note);
      // M6b (Rueckrichtung). Reihenfolge ist Absicht: P26 zaehlt die Zeilen im Modal, also
      // darf die neue Notiz aus P28 zu dem Zeitpunkt noch nicht existieren.
      await checkP25(cdp);
      if (note.path === "") {
        for (const id of ["P26", "P30", "P27"] as const) unmeasured(id, "Vorbedingung: keine gespiegelte Aufgaben-Notiz (s. P22)");
      }
      else await checkP26P30P27(cdp, radicale, note.path);
      await checkP28(cdp, radicale);
      await checkP29(cdp, radicale);
    } else {
      // Die Aufgaben-Sammlung bleibt in `generic` AUS. Sie hat ihren eigenen Abschnitt, und
      // die Zahlen hier (5 creates, Events/=3, Contacts/=2) sind Aussagen ueber Termine und
      // Kontakte — wer die Aufgaben mitlaufen laesst, macht aus jeder davon eine Summe, die
      // nichts mehr benennt.
      await schalteAufgabenAus(cdp, discovery.todoId);
      await checkP4(cdp);
      await checkP5(cdp, radicale);
      await checkP6(cdp, radicale);
      await checkP7(cdp);

      const commandSource = `${ACCOUNT_ID}/${discovery.calendarId}`;
      // Vor-P10-DTSTART fuer P12 messen (nicht aus der Fixture raten — P5 hat den Server-Stand
      // von simple-1@test bereits einmal veraendert, s. Kommentar bei `checkP12`).
      const beforeMove = await davGet(radicale, "test/kalender/simple-1.ics");
      const beforeDtstart = beforeMove.status === 200 ? extractDtstart(beforeMove.body) : undefined;
      await checkP10(cdp, radicale, commandSource);
      // P12 laeuft bewusst HIER (direkt nach P10, vor P11) — s. Kommentar bei `checkP12`.
      await checkP12(cdp, radicale, commandSource, beforeDtstart);
      await checkP11(cdp, radicale, commandSource);
      await checkP13(cdp);
      await checkP14(cdp, radicale, `${ACCOUNT_ID}/${discovery.addressbookId}`);
      await checkP15(cdp, radicale, discovery.calendarId);
      await checkP16(cdp, radicale);
      await checkP17(cdp, radicale);
      await checkP18(cdp);
      await checkP19(cdp, radicale, `${ACCOUNT_ID}/${discovery.addressbookId}`);
      await checkP31(cdp, radicale);
      await checkP32(cdp, radicale, discovery.calendarId);
      await checkP33(cdp, radicale);
      await checkP34(cdp);
      await checkP36(cdp, radicale);
      await checkP37(cdp, radicale);
    }

    if (focus) await checkP8(port, vault);
  } finally {
    // Normalweg: Schritte rueckwaerts schliessen. Nach Ctrl-C raeumt das Modul auf, beendet den Prozess und
    // druckt die Bilanz; dieser Zweig darf dann weder ein zweites Mal aufraeumen noch die Bilanz ein zweites Mal drucken.
    for (const schritt of schritte.reverse()) await schritt.schliesse();
    if (istAbgebrochen()) return;
    cdp.close();
  }

  bilanz.abschluss();
}

runDriver(main);
