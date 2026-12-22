/**
 * Aufnahme-Treiber fuer die README-Bilder (Skill `readme-shots`) — faehrt den Vertrag aus
 * `docs/images/README.md` gegen ein LAUFENDES Obsidian, statt die fuenf Bilder von Hand zu
 * klicken. Teilt sich Bruecke, Aufnahme-Primitive und Fixture→Vault mit `scripts/gui-smoke.ts`
 * (zentral: `obsidian-plugins/tools/obsidian-cdp/`) und dasselbe Fixture (`fixtures/vault/`).
 *
 * ## Ablauf
 *
 * Aufgenommen wird in einer **Zweitinstanz** (eigenes Profil, eigener Port, Oberflaeche Englisch) — nie
 * in der regulaeren Instanz und nie mit `quit`. Der Port ist PFLICHT (`--port <n>`, dokumentierter Wert
 * dieses Rezepts: 9384; `SHOTS_PORT` gilt als Ersatz fuer das Flag); es gibt keinen Default.
 *
 * ```bash
 * # STAGING_VAULTS_DIR steht in ~/.zshenv (Ort: obsidian-plugins/AGENTS.md § Staging-Vaults).
 * npm run build && OBSIDIAN_PLUGIN_DIR="$STAGING_VAULTS_DIR/calendar-notes/.obsidian/plugins/calendar-notes" npm run deploy
 * npm run shots -- --setup                          # Vault aus dem Fixture bauen
 *
 * UD=/tmp/obs-test-calendar-notes; mkdir -p "$UD"
 * lsof -nP -iTCP:9384 -sTCP:LISTEN; pgrep -f "user-data-dir=$UD"      # beides leer, sonst ausweichen
 * cp ~/Library/Application\ Support/obsidian/obsidian-<version>.asar "$UD"/
 * # Vault "$STAGING_VAULTS_DIR/calendar-notes" und "language":"en" in "$UD/obsidian.json" eintragen
 * /Applications/Obsidian.app/Contents/MacOS/Obsidian --user-data-dir="$UD" --remote-debugging-port=9384 &
 * python3 ~/.claude/hooks/obsidian-cdp-lock.py acquire --label calendar-notes --intent "Shots :9384" --exclusive focus --port 9384 --ttl 300
 *
 * npm run shots -- --port 9384                      # alles aufnehmen
 * npm run shots -- --port 9384 --only settings.png  # ein Bild nachziehen
 * npm run shots -- --list                           # Vertrag anzeigen
 * ```
 *
 * Braucht Fensterfokus (`Page.bringToFront`, echte Klicks) — nicht CI-faehig, nie automatisch
 * gestartet. Dieselbe Betriebsbedingung wie `scripts/gui-smoke.ts`: EIN Bild pro frischem
 * Obsidian-Start ist der sichere Weg (`--only`), ein Sammellauf ist nicht als stabil belegt.
 */
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { argv, cwd, env, exit } from "node:process";

import {
  attachTo,
  bereiteInstanzVor,
  Cdp,
  closeExtraLeaves,
  notices,
  openExisting,
  pollUntil,
  releaseAlwaysOnTop,
  requireVisible,
  schliesseDialog,
} from "../../../tools/obsidian-cdp/cdp.js";
import {
  boxAround,
  boxOf,
  capture,
  setWindowSize,
  withMetrics,
  writeShot,
  type Rect,
  type ShotOptions,
} from "../../../tools/obsidian-cdp/shot.js";
import { buildVault, stagingVaultDir } from "../../../tools/obsidian-cdp/vault.js";
import { startRadicale, type RunningServer } from "./dav-server.js";

const PLUGIN_ID = "calendar-notes";
const REPO_NAME = "calendar-notes";
const OUT_DIR = "docs/images";
const CAPTURE_WIDTH = 1200;
const THUMB_WIDTH = 380;
const PADDING = 12;
const FENSTER_BREITE = 1440;
const FENSTER_HOEHE = 900;
// Eigener Port: getrennt vom Default 5232 (scripts/dav-server.ts) und vom
// GUI-Smoke-Port 5298 (scripts/gui-smoke.ts) — dieser Treiber kann parallel zu beiden laufen.
const RADICALE_PORT = 5299;
const ACCOUNT_ID = "acc-shots";
const ACCOUNT_NAME = "Demo";
const SECRET_ID = `calendar-notes-${ACCOUNT_ID}`;
// `deleteSecret` statt `setSecret(id, "")`: das Leeren lässt den Meta-Eintrag im Schlüsselbund stehen (Task „Treiber-Skripte räumen ihren Platzhalter-Schlüssel nicht ab“).
const SECRET_WEG = (idAusdruck: string): string =>
  `{ const s = app.secretStorage; if (typeof s.deleteSecret === "function") await s.deleteSecret(${idAusdruck}); else await s.setSecret(${idAusdruck}, ""); }`;
// `settings.accounts.collectionsHeading` aus src/vendor/kit-app/calendar-notes/strings.ts, DE + EN — dasselbe Muster
// wie `scripts/gui-smoke.ts::COLLECTION_PICKER_LABELS`, hier lokal, weil die beiden Treiber
// keine gemeinsame Konstantendatei teilen.
const COLLECTION_PICKER_LABELS = ["Found — what should be mirrored?", "Gefunden — was soll gespiegelt werden?"];

// --- Rezept ------------------------------------------------------------------

interface Shot {
  name: string;
  /** Klasse nach dem Bild-Standard — steuert, ob ein Vorschaubild entsteht. */
  klasse: "hero" | "feature" | "detail";
  /** Stellt den Zustand her und liefert den Bildausschnitt (null = nicht aufnehmbar). */
  run(cdp: Cdp, radicale: RunningServer): Promise<Rect | null>;
}

/** Konto anlegen + Passwort im Schluesselbund hinterlegen — Zustand fuer settings.png
 *  UND Voraussetzung fuer Discovery/Sync in den folgenden Bildern. */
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
    // Feste Fixture-Daten (September 2026): das Standardfenster von 90 Tagen zurueck liesse die Termine herausfallen.
    plugin.settings = { ...plugin.settings, sync: { ...plugin.settings.sync, pastDays: 36500 }, accounts: [...plugin.settings.accounts, account] };
    await plugin.saveSettings();
    app.secretStorage.setSecret(${JSON.stringify(SECRET_ID)}, ${JSON.stringify(radicale.pass)});
    return true;
  `);
}

/** Discovery + Merge — legt die zwei Sammlungen (Kalender/Adressbuch) an und aktiviert sie,
 *  damit Sync/Adoption in den folgenden Bildern etwas zu tun haben. */
async function discoverAndEnable(cdp: Cdp): Promise<void> {
  await cdp.evaluate(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const account = plugin.settings.accounts.find((a) => a.id === ${JSON.stringify(ACCOUNT_ID)});
    const result = await plugin.discoverAccount(account);
    plugin.settingTab.mergeDiscoveredCollections(account, result);
    plugin.settings = {
      ...plugin.settings,
      collections: plugin.settings.collections.map((c) => ({ ...c, enabled: true })),
    };
    await plugin.saveSettings();
    // Deklarativer Tab (getSettingDefinitions): zeigt den Stand des letzten update() —
    // ein Setzen von plugin.settings am Tab vorbei ist fuer ihn unsichtbar (gemessen
    // 2026-08-23: settings.png zeigte "Noch keine Konten" bei gesetztem Konto).
    plugin.settingTab.update();
    return true;
  `);
}

/** Fuer adoption.png: eigene Profile aus den Pallas-Fixture-Notizen ableiten (wie
 *  `scripts/gui-smoke.ts::createPallasProfiles`) und die Sammlungen darauf umstellen, DAMIT
 *  die Adoption ueberhaupt Kandidaten findet (Notizen ohne `dav_source`). */
async function wirePallasForAdoption(cdp: Cdp): Promise<string> {
  return cdp.evaluate<string>(`
    const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const alex = app.vault.getAbstractFileByPath(
      "Gewachsen/Kontakte/Alex Aguado.md");
    const zahn = app.vault.getAbstractFileByPath(
      "Gewachsen/Termine/Anstehend/2026-09-01 Zahnärztin.md");
    if (!alex || !zahn) throw new Error("Pallas-Fixture-Notizen fehlen — --setup gelaufen?");
    await plugin.createProfileFromNote("contact", alex);
    await plugin.createProfileFromNote("event", zahn);
    const profiles = plugin.settings.profiles;
    const contactProfileId = profiles[profiles.length - 2].id;
    const eventProfileId = profiles[profiles.length - 1].id;
    plugin.settings = {
      ...plugin.settings,
      collections: plugin.settings.collections.map((c) => ({
        ...c,
        enabled: true,
        profileId: c.kind === "addressbook" ? contactProfileId : eventProfileId,
      })),
    };
    await plugin.saveSettings();
    const calendarCollection = plugin.settings.collections.find((c) => c.kind === "calendar");
    return calendarCollection.id;
  `);
}

/** Offene Modals schliessen — jedes Bild startet sonst unter dem Overlay des vorigen
 *  (preview → PreviewModal, adoption → AdoptionModal bleiben offen; gemessen 2026-08-23:
 *  drei Modals uebereinander, event-note.png waere abgedunkelt gewesen). */
async function closeModals(cdp: Cdp): Promise<void> {
  // schliesseDialog schliesst den obersten Dialog (Knopf in beiden Formen, sonst Escape); drei Modals uebereinander
  // brauchen drei Durchgaenge. Was danach noch steht, wird entfernt (wie vorher).
  for (let i = 0; i < 6; i++) {
    const r = await schliesseDialog(cdp);
    if (r.offenVorher === 0) break;
  }
  // Offene Notizen weg: event-note.png laesst die Termin-Notiz stehen, und ihr Text schaute in adoption.png und
  // command-form.png am rechten Rand des Ausschnitts neben dem Modal hervor (fremder UI-Rest).
  await cdp.evaluate(`
    for (const l of app.workspace.getLeavesOfType("markdown")) l.detach();
    for (const m of Array.from(document.querySelectorAll(".modal-container"))) m.remove();
    await new Promise((r) => setTimeout(r, 300));
    return true;
  `);
}

const SHOTS: Shot[] = [
  {
    name: "settings.png",
    klasse: "detail",
    async run(cdp, radicale) {
      await seedAccount(cdp, radicale);
      // Discovery + Sammlungen aktivieren — Voraussetzung fuer preview/event-note/adoption/
      // command-form; ohne aktivierte Sammlung hat der Sync nichts zu tun, die Adoption keinen
      // Kalender und das Formular keine Auswahl (gemessen 2026-08-23: 3 von 5 Bildern leer).
      await discoverAndEnable(cdp);
      // Einstellungen-Tab: eigenes Fenster seit Obsidian 1.13 (URL about:blank), s.
      // docs/SMOKE.md P8. Wird unten in main() ueber attachTo("settings", …) fotografiert,
      // nicht hier — dieser Shot liefert nur den Zustand, den main() dann aufnimmt.
      return null;
    },
  },
  {
    name: "preview.png",
    klasse: "feature",
    async run(cdp) {
      // Kommando statt privater Methode: "Preview sync (dry run)" fuehrt runAll({dryRun:true})
      // aus und oeffnet die PreviewModal selbst.
      await cdp.evaluate(`
        await app.commands.executeCommandById(${JSON.stringify(`${PLUGIN_ID}:sync-preview`)});
        return true;
      `);
      const da = await pollUntil<boolean>(cdp, `
        return !!document.querySelector(".modal-container .modal-content");
      `, 15_000, 300);
      if (!da) return null;
      return boxOf(cdp, ".modal-container .modal", PADDING);
    },
  },
  {
    name: "event-note.png",
    klasse: "feature",
    async run(cdp) {
      // Echter Sync-Lauf legt die Notizen erst an — vorher gibt es unter Events/ nur den
      // Fixture-Platzhalter _index.md.
      await cdp.evaluate(`
        await app.commands.executeCommandById(${JSON.stringify(`${PLUGIN_ID}:sync-all`)});
        return true;
      `);
      const gefunden = await pollUntil<string | null>(cdp, `
        const f = app.vault.getMarkdownFiles()
          .find((f) => f.path.startsWith("Events/") && f.path.includes("Teamrunde"));
        return f ? f.path : null;
      `, 20_000, 500);
      if (!gefunden) return null;
      if (!(await openExisting(cdp, gefunden, "preview"))) return null;
      await closeExtraLeaves(cdp);
      // Nur Titel und Eigenschaften, nicht die ganze Lesefläche: der Rest des Fensters war leerer Hintergrund
      // (31 % identische Zeilen im Bild, readme_lint image-whitespace, Grenze 25 %).
      const leaf = ".workspace-leaf.mod-active .markdown-reading-view";
      // Eine Eigenschaftszeile trägt unter dem Mauszeiger einen Rahmen (im Bild die Zeile „title“): Zeiger an den rechten
      // Fensterrand setzen, weg vom Aufnahmeausschnitt, und den Fokus lösen.
      await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: FENSTER_BREITE - 4, y: FENSTER_HOEHE / 2, buttons: 0 });
      await cdp.evaluate(`
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        await new Promise((r) => setTimeout(r, 300));
        return true;
      `);
      return boxAround(cdp, [`${leaf} .inline-title`, `${leaf} .metadata-container`], 3 * PADDING);
    },
  },
  {
    name: "adoption.png",
    klasse: "feature",
    async run(cdp) {
      const collectionId = await wirePallasForAdoption(cdp);
      await cdp.evaluate(`
        const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
        await plugin.startAdoption(${JSON.stringify(collectionId)});
        return true;
      `);
      const da = await pollUntil<boolean>(cdp, `
        return !!document.querySelector(".modal-container .modal-content");
      `, 15_000, 300);
      if (!da) return null;
      return boxOf(cdp, ".modal-container .modal", PADDING);
    },
  },
  {
    name: "command-form.png",
    klasse: "detail",
    async run(cdp) {
      await cdp.evaluate(`
        const plugin = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
        plugin.commandFlow.newEvent();
        return true;
      `);
      // KindCollectionSuggestModal (Fuzzy-Suggest) zuerst — irgendeine aktivierte
      // Kalender-Sammlung waehlen, danach oeffnet sich das eigentliche Formular.
      const gewaehlt = await pollUntil<boolean>(cdp, `
        const item = document.querySelector(".suggestion-item");
        if (!item) return false;
        item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        return true;
      `, 10_000, 300);
      if (!gewaehlt) return null;
      const da = await pollUntil<boolean>(cdp, `
        return !!document.querySelector(".modal-container .modal-content form, .modal-container .modal-content .setting-item");
      `, 10_000, 300);
      if (!da) return null;
      return boxOf(cdp, ".modal-container .modal", PADDING);
    },
  },
];

/** Der Einstellungen-Tab lebt in einem EIGENEN Fenster (Obsidian 1.13, URL about:blank) —
 *  dasselbe Muster wie in `3d-codeblocks/scripts/shots.ts::settingsBild`. Schliesst sich,
 *  sobald ein anderes Fenster den Fokus bekommt, deshalb passiert alles in einem Zug. */
async function settingsBild(port: number, opts: ShotOptions): Promise<string> {
  const werkspace = await attachTo("workspace", port, REPO_NAME);
  if (!werkspace) return "settings.png — kein Werkstatt-Fenster gefunden";
  // Mutation und Wartephase getrennt (Muster aus obsidian-plugins/AGENTS.md, Referenz
  // paperless-storage/scripts/gui-smoke.ts:201): dieser Aufruf loest nur das Oeffnen aus,
  // keine feste Frist mehr. Vorher stand hier `await new Promise((r) => setTimeout(r, 900))` —
  // reichte bei einem bereits existierenden Demo-Konto nicht, bis die Discovery-Zeilen
  // ("Gefunden — was soll gespiegelt werden?") gerendert waren; das Bild zeigte nur den
  // Konto-Teil, ohne die drei Schalter.
  // `seedAccount` legt das Passwort unter einer festen Treiber-Kennung an; an der Zeile stünde dann der Hinweis auf den fremden Eintrag. Ein
  // neues Konto hat keinen: das Neuladen übernimmt den Eintrag unter die EIGENE Kennung des Kontos (wie bei jedem Start).
  await werkspace.evaluate(`
    await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)});
    await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)});
    return true;
  `);
  await werkspace.evaluate(`
    app.setting.open();
    app.setting.openTabById(${JSON.stringify(PLUGIN_ID)});
    return true;
  `);
  werkspace.close();
  // Das Einstellungen-Fenster entsteht asynchron — eigene Wartephase fuer die
  // Fensterexistenz, getrennt von der Wartephase fuer den Inhalt weiter unten (Muster wie
  // scripts/gui-smoke.ts::checkP8SettingsUi).
  const fenster = await (async () => {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      const c = await attachTo("settings", port, REPO_NAME).catch(() => null);
      if (c) return c;
      await new Promise((r) => setTimeout(r, 300));
    }
    return null;
  })();
  if (!fenster) return "settings.png — kein Einstellungen-Fenster gefunden";
  try {
    await requireVisible(fenster);
    // `.vertical-tab-content` scrollt bei Standardgroesse intern — `getBoundingClientRect`
    // liefert dann nur die SICHTBARE Hoehe (`clientHeight`), nicht `scrollHeight`. Ohne diese
    // Zeile schnitt der Screenshot die Discovery-Zeilen still ab, selbst wenn sie laengst
    // gerendert waren — gemessen an dieser Gegenprobe: mit reiner Timing-Korrektur, aber ohne
    // Resize, zeigte settings.png weiterhin nur den Konto-Teil. Muster + Wert aus
    // `3d-codeblocks/scripts/shots.ts::settingsBild` (dort seit 0.4.0 fuer denselben Effekt).
    await setWindowSize(fenster, 1100, 1500);
    await new Promise((r) => setTimeout(r, 600));
    // Wartephase: bis die Discovery-Zeilen (Checkbox je Sammlung) unter der Ueberschrift
    // gerendert sind — dasselbe Kriterium wie P8 in scripts/gui-smoke.ts.
    const gerendert = await pollUntil<boolean>(
      fenster,
      `
      const pickerLabels = ${JSON.stringify(COLLECTION_PICKER_LABELS)};
      const items = [...document.querySelectorAll(".setting-item")];
      const nameOf = (el) => (el.querySelector(".setting-item-name")?.textContent ?? "").trim();
      const heading = items.find((el) => pickerLabels.includes(nameOf(el)));
      if (!heading) return false;
      for (let n = heading.nextElementSibling; n && !n.classList.contains("setting-item-heading"); n = n.nextElementSibling) {
        if (n.querySelector(".checkbox-container")) return true;
      }
      return false;
    `,
      10_000,
      300,
    );
    if (!gerendert) return "settings.png — Discovery-Zeilen nicht gerendert (Timeout)";
    // Die Seite ist höher als der Bildschirm: die Darstellung hoch simulieren und die Konten-Gruppe (Konto-Formular samt gefundenen
    // Sammlungen) ausschneiden, von der Gruppen-Überschrift bis zur letzten Zeile.
    const png = await withMetrics(fenster, 1100, 3400, async () => {
      await new Promise((r) => setTimeout(r, 800));
      const box = await fenster.evaluate<Rect | null>(`
        const zeile = [...document.querySelectorAll(".setting-item")].find((e) => (e.querySelector(".setting-item-name")?.textContent ?? "").trim() === "Allow unencrypted on the home network");
        const gruppe = zeile?.closest(".setting-group");
        if (!gruppe) return null;
        const r = gruppe.getBoundingClientRect();
        return { x: r.x - 24, y: r.y - 24, width: r.width + 48, height: r.height + 48 };`);
      return box ? capture(fenster, box, 2) : null;
    });
    if (!png) return "settings.png — Konten-Gruppe nicht gefunden";
    return await writeShot(fenster, "settings.png", png, { ...opts, thumb: true });
  } finally {
    await releaseAlwaysOnTop(fenster).catch(() => undefined);
    await fenster.evaluate("window.close(); return true;").catch(() => undefined);
    fenster.close();
  }
}

function flag(name: string): string | undefined {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
}

async function main(): Promise<void> {
  const repoRoot = cwd();
  const outDir = join(repoRoot, OUT_DIR);

  if (argv.includes("--list")) {
    for (const s of SHOTS) console.log(`  ${s.klasse.padEnd(8)} ${s.name}`);
    return;
  }

  if (argv.includes("--setup")) {
    const vaultDir = stagingVaultDir(REPO_NAME);
    console.log(`Aufnahme-Vault: ${vaultDir}`);
    for (const zeile of buildVault({
      repoRoot,
      vaultDir,
      fixtureDir: join(repoRoot, "fixtures/vault"),
      pluginId: PLUGIN_ID,
    })) {
      console.log(`  ${zeile}`);
    }
    console.log(
      "\nJetzt eine Zweitinstanz mit eigenem Profil und Port starten (Rezept im Dateikopf), den\n" +
      "Vault dort eintragen und den Vertrauensdialog einmalig bestaetigen — danach:\n" +
      "  npm run shots -- --port 9384",
    );
    return;
  }

  const portArg = flag("--port") ?? env.SHOTS_PORT;
  if (portArg === undefined || !Number.isInteger(Number(portArg))) {
    console.error("--port <n> fehlt (oder SHOTS_PORT). Es gibt keinen Standardport; das Rezept steht im Dateikopf.");
    exit(1);
  }
  const port = Number(portArg);
  const nur = flag("--only");

  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });

  const radicale = await startRadicale({
    port: RADICALE_PORT,
    fixtureDir: join(repoRoot, "fixtures/radicale"),
    runDir: join(repoRoot, `.radicale-run/${RADICALE_PORT}`),
  });
  console.log(`Radicale (Fixture) auf ${radicale.baseUrl}.`);

  // Der Platzhalter-Schlüssel (seedAccount) wird im finally entfernt, auch wenn ein Bild scheitert.
  let cdpFuerAufraeumen: Cdp | null = null;
  try {
    const cdp = await attachTo("workspace", port, REPO_NAME);
    cdpFuerAufraeumen = cdp;
    if (!cdp) {
      throw new Error(
        `Kein Obsidian-Fenster mit dem Vault "${REPO_NAME}" auf Port ${port}.\n` +
        "Den Aufnahme-Vault oeffnen (er darf neben anderen Vaults offen sein):\n" +
        `  open -a Obsidian "$STAGING_VAULTS_DIR/${REPO_NAME}"`,
      );
    }
    console.log(`Verbunden auf Port ${port}.\n`);
    await requireVisible(cdp);
    await new Promise((r) => setTimeout(r, 2000));

    // Frisches Profil: Vertrauensdialog bestätigen, Restricted Mode aufheben, Plugin laden, Aufnahmesprache setzen. Ohne den Aufruf zeigt jedes Bild
    // den Vertrauensdialog, und das Plugin fehlt im Renderer (Brücke README § Frisches Profil vorbereiten).
    const vor = await bereiteInstanzVor(cdp, { pluginIds: [PLUGIN_ID], nurVault: REPO_NAME, sprache: "en" });
    console.log(`Instanz: ${vor.hinweis}`);

    await setWindowSize(cdp, FENSTER_BREITE, FENSTER_HOEHE);

    // `--only` überspringt settings.png, das Konto und Sammlungen anlegt: ohne diese Voraussetzung
    // hat der Sync nichts zu tun und jedes andere Bild scheitert mit „Zustand kam nicht zustande“.
    if (nur && nur !== "settings.png") {
      await seedAccount(cdp, radicale);
      await discoverAndEnable(cdp);
    }

    let ok = 0;
    let fehlend = 0;
    for (const shot of SHOTS) {
      if (nur && shot.name !== nur) continue;
      // settings.png hat keinen eigenen Ausschnitt (eigenes Fenster) — Konto einmalig
      // anlegen und danach ueber settingsBild() aufnehmen.
      if (shot.name === "settings.png") {
        await shot.run(cdp, radicale);
        console.log(`  · ${await settingsBild(port, {
          outDir, captureWidth: CAPTURE_WIDTH, thumbWidth: THUMB_WIDTH,
        })}`);
        continue;
      }
      try {
        await closeModals(cdp);
        const box = await shot.run(cdp, radicale);
        const png = box ? await capture(cdp, box) : null;
        if (!png) {
          console.log(`  ✗ ${shot.name} — Zustand kam nicht zustande`);
          fehlend++;
          continue;
        }
        console.log(`  ✓ ${await writeShot(cdp, shot.name, png, {
          outDir,
          captureWidth: CAPTURE_WIDTH,
          thumbWidth: THUMB_WIDTH,
          thumb: shot.klasse === "detail",
        })}`);
        ok++;
      } catch (err) {
        console.log(`  ✗ ${shot.name} — ${(err as Error).message}`);
        fehlend++;
      }
    }

    const meldungen = await notices(cdp);
    if (meldungen) console.log(`\nNotices waehrend des Laufs:\n${meldungen}`);

    cdp.close();
    console.log(`\n${ok} Bild(er) geschrieben, ${fehlend} offen.`);
    if (fehlend) exit(1);
  } finally {
    await cdpFuerAufraeumen?.evaluate(`${SECRET_WEG(JSON.stringify(SECRET_ID))} return true;`).catch(() => undefined);
    await radicale.stop();
  }
}

main().catch((err: Error) => {
  console.error(err.message);
  exit(1);
});
