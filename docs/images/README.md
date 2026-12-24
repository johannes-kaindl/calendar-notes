# Aufnahme-Vertrag — README-Bilder

Dieser Ordner soll die Bilder halten, die `README.md` und `README.de.md` einbetten. Diese Datei ist der **Vertrag** dafür: welche Bilder es geben soll, was jedes zeigen muss, in welcher Klasse es steht — und wie man sie reproduzierbar aufnimmt. Aufnahme über `scripts/shots.ts` (`npm run shots`), Prüfung über `readme_lint.py` (`npm run shots:check`).

## Status

**Aufnahme gefahren am 2026-08-23** (`npm run shots`, fünf Bilder, `npm run shots:check` ohne Befund). Beide READMEs binden die Bilder per absoluter GitHub-Raw-URL ein (`raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/…`) — die URL trägt erst, sobald das GitHub-Remote existiert (Handover „Erst-Release"); bis dahin sind die Bilder lokal unter `docs/images/` vorhanden.

Was die erste Aufnahme gelehrt hat (beides im Rezept verdrahtet): Discovery + aktivierte Sammlungen sind Voraussetzung für vier der fünf Bilder, und der deklarative Settings-Tab zeigt den Stand des letzten `update()` — wer `plugin.settings` am Tab vorbei setzt, muss `settingTab.update()` nachziehen. Zwischen den Bildern schließt das Rezept offene Modals. Modals werden bei 584 CSS-px Breite aufgenommen und deshalb mit `width="584"` eingebettet (`image-scale`).

## Voraussetzung für den Lauf

⚠️ **Vor dem Quit koordinieren — Obsidian ist geteilte Infrastruktur.** Dieses Rezept braucht den frischen Start (ein Bild pro Start, jeder Lauf hinterlässt Zustand); Mitnutzen ist hier keine Alternative. Aber Obsidian ist Single-Instance: der Quit trifft die Instanz, an der möglicherweise eine andere Session arbeitet, und zerstört deren Zustand. Der eigene Lauf ist danach sauber grün; der Schaden fällt nicht auf.

```bash
lsof -nP -iTCP:9222 -sTCP:LISTEN >/dev/null && echo "belegt — erst fragen, wem"
```

Hört der Port, hängt jemand dran: **erst fragen, dann quitten.** ⚠️ Und die Prüfung ersetzt die Frage nicht — sie zeigt aktive CDP-Treiber, aber nicht, wer ein Fenster offen hält oder auf den Port wartet; am 2026-08-30 hätte sie einen zwei Stunden alten Reindex nicht gezeigt, denn der hing an Ollama, nicht am Port.

```bash
# STAGING_VAULTS_DIR steht in ~/.zshenv (Ort: obsidian-plugins/AGENTS.md § Staging-Vaults).
# Hier bewusst KEIN Beispielwert: ein Beispielort in der Doku ist ein zweiter Ort.
npm run build && OBSIDIAN_PLUGIN_DIR="$STAGING_VAULTS_DIR/calendar-notes/.obsidian/plugins/calendar-notes" npm run deploy
npm run shots -- --setup                            # baut den Vault aus fixtures/vault neu

# Zweitinstanz mit eigenem Profil, Port und HOME starten: Rezept im Kopfkommentar von scripts/shots.ts
# (Quelle: Dach-AGENTS.md § Staging-Vaults, tools/obsidian-cdp/README.md § Zweitinstanz und Obsidian-CLI)

npm run shots -- --port <port>                       # nimmt alle fünf Bilder auf
npm run shots:check                                  # gleicht Vertrag ↔ Dateien ↔ README ab
```

Der Treiber startet für die Dauer des Laufs sein eigenes Radicale (Port 5299, getrennt von `scripts/dav-server.ts`s Standardport 5232 und dem GUI-Smoke-Port 5298, damit kein parallel laufender Server kollidiert) und stoppt es im `finally`. Fixture-Quelle ist `fixtures/vault/` — dasselbe Vault, das auch `scripts/gui-smoke.ts --setup` baut (s. dort „README-Screenshots" im Verwendungs-Abschnitt).

## Konventionen

Verbindlich ist der workspace-weite Bild-Standard in `_docs/readme/readme-spec.json` (`images`-Block). Kurzfassung:

| Klasse | Einbettung | Grenze |
|---|---|---|
| `hero` | `width="820"`, zentriert, direkt nach den Badges | Querformat (H ≤ B) |
| `feature` | `width="820"` | H/B ≤ 1.6 |
| `detail` | Vorschaubild `width="380"`, verlinkt auf die Vollauflösung | keine Höhengrenze |

Aufnahme bei 1200 px Breite, Thumbs 380 px unter `thumbs/`. Einbettung ausschließlich per `<img width="…">` (nie `![](…)`), absolute Raw-URLs, Alt-Text Pflicht. Budget: PNG ≤ 400 KB, GIF ≤ 2 MB, Ordner ≤ 5 MB.

## Die Bilder

| Datei | Klasse | Referenziert von | Muss zeigen |
|---|---|---|---|
| `settings.png` | detail | `README.md`/`README.de.md` (Configuration) | Der Einstellungen-Tab (eigenes Fenster, Obsidian 1.13) als Ausschnitt der Gruppe **Connection**: ein Konto-Eintrag mit Name, Server-URL (http), dem Schalter „Allow unencrypted on the home network", Benutzername und der Passwort-Zeile (Kit-Geheimnis-Zeile, maskiert; `settings.accounts.*`), darunter die nach „Verbindung prüfen und Kalender suchen" gefundene Sammlungsgruppe **„Gefunden — was soll gespiegelt werden?"** mit je einem Schalter für Kalender/Aufgaben/Kontakte (seit B1, `4ed710c`). Zeigt, dass Zugangsdaten pro Gerät liegen (nicht im Bild lesbar), und dass die Auswahl, was gespiegelt wird, ein bewusster Schritt nach der Discovery ist. |
| `preview.png` | feature | `README.md`/`README.de.md` (Usage → Setup) | Die Vorschau-Modal (`PreviewModal`, Kommando **Preview sync (dry run)**) nach einem Trockenlauf gegen das Fixture-Radicale: Gesamtzahl der geplanten Operationen und die Aufschlüsselung nach Sammlung (create/update/skip/archive/delete). Zeigt, dass vor jedem echten Lauf ein Trockenlauf möglich ist. |
| `hero-clip.webp` | hero-video | `README.md`, `README.de.md` | Der README-Clip aus clipwerk (`plugins/calendar-notes`, gebaut mit `bin/plugin-stueck calendar-notes`) aus der Aufnahme `sync/` (§ Store listing; Aufnahme-Commit `12b7fbf`, Calendar and Contact Notes 0.17.1, Obsidian 1.16.2, Radicale auf 127.0.0.1): Vorschau mit fünf Änderungen, **Run now**, fünf Notizen in der Dateiliste, Klick auf „Robin's birthday“. Der Abgleich dauerte 112 ms, der Clip hält die Stelle 0,7 s, die Unterschrift sagt es. 10,5 s. Jede Handlung wird angesagt, bevor sie geschieht. 1280 px breit, animiertes WebP. Nicht von `npm run shots` aufgenommen. |
| `event-note.png` | feature | `README.md`/`README.de.md` (Usage → Setup, am Ende) | Eine gespiegelte Termin-Notiz im **Lesemodus** nach einem echten Sync-Lauf: Frontmatter mit `dav_uid`/`dav_source`/`dav_etag`/`start`/`end` (Properties-Ansicht) und darunter der verwaltete Body-Block. Zeigt den „Server ist Wahrheit, Notiz ist Spiegel"-Kern ohne ein Wort Text. |
| `adoption.png` | feature | `README.md`/`README.de.md` (Adoption) | Die AdoptionModal (Kommando **Match existing notes…**) mit vorbelegten Zeilen: Spalten Server-Eintrag/Notiz/Grund-Konfidenz/Aktion, mindestens eine Zeile mit `sure`→`link` und eine mit `weak`→`skip` sichtbar, dazu der Button **Adopt all sure matches**. Zeigt, dass Verknüpfen ein bestätigter Schritt ist, kein automatischer. |
| `command-form.png` | detail | `README.md`/`README.de.md` (Commands) | Das schema-generierte Formular (`SchemaFormModal`) für **Create event…** — Titel-/Orts-/Zeitfelder aus dem Kommando-Schema, bevor irgendetwas geschrieben wird. Zeigt, dass Schreiben immer über ein Formular läuft, nie über Frontmatter-Editieren. |

## UI-Strings (verbatim aus `src/apps/calendar-notes/strings.ts` in obsidian-kit, hier vendort unter `src/vendor/kit-app/calendar-notes/strings.ts`)

- Settings-Gruppen: **Accounts** · **Calendars & address books** · **Profiles** · **Sync** · **Actions** (DE: **Konten** · **Kalender & Adressbücher** · **Profile** · **Abgleich** · **Aktionen**)
- Konto-Zeile: **Test connection and find calendars** · „No password stored yet.“ (DE: **Verbindung prüfen und Kalender suchen**)
- Adoption: **Match existing notes** · **Adopt all sure matches** · Spalten **Server entry** / **Note** / **Reason / confidence** / **Action**
- Befehle (Palette, EN): **Sync all collections** · **Preview sync (dry run)** · **Sync one collection…** · **Match existing notes…** · **Create mapping profile from active note** · **Change event/contact…** · **Create event…** · **Create contact…** · **Undo last change** · **Write hand edits to the server**

## Fixture

`fixtures/vault/` (s. `fixtures/vault/README.md`) — dasselbe Fixture wie beim GUI-Smoke, bewusst nicht dupliziert: eine gewachsene Beispielstruktur (Kontakte/Termine) plus generische `Events/`/`Contacts/`-Ordner für die Standard-Profile. Server-Gegenstück: `fixtures/radicale/` (drei Termine — `simple-1`, `allday-1`, `rec-1` — samt Kontakten), gestartet über `scripts/dav-server.ts::startRadicale`. **Nichts Privates:** Namen und Adressen im Fixture sind generisch (s. `fixtures/vault/notes/Pallas/…/Alex Aguado.md`, `ADAC.md` — Platzhalter, keine echten Kontakte).

## Store listing

The pictures for the Obsidian store and the README clip are composed in clipwerk (`plugins/calendar-notes`) from recordings made by `scripts/listing.ts` (`npm run listing`). The output (`out/listing/`) is not tracked; next to each picture lies a JSON file with size, font size of the main spot, commit, versions and date. The README images above stay with `npm run shots`.

State: default theme in dark, no ribbon, no status bar, sync interval 0 (only the runs the driver starts). Phone pictures use Obsidian's mobile emulation, 440 × 956; the emulation is not the device.

Data is invented (`fixture/listing/`, domain `example.org`). The server is a throwaway Radicale on `127.0.0.1:5297`, started by the driver with its data in `.radicale-run/` and removed afterwards. No recording may show that address. Events carry no attendees or organizer, contacts no note and no photo: the plugin writes German labels for these.

| Recording | Must show | The run fails unless |
|---|---|---|
| `ergebnis` | The event note "Robin's birthday" with its properties and text. | location and text are shown and the sync left the server unchanged |
| `vorher`, `nachher` | The same note with an own line, before and after the location changed on the server and was synced. | the new location arrived and the own line is still there |
| `diff` | The command **Change location** at its preview dialog, the note behind it. | the dialog names both locations, the server is unchanged before **Run** and changed after it (picture removed otherwise) |
| `termin`, `aufgabe`, `kontakt-mobil` | An event, a task and a contact note (the contact only on the phone). | the named properties are shown in full |
| `liste` | The three folders with their notes: Robin's birthday, the present to buy and the contact (picture 4). | all seven notes are listed and not cut off |
| `<name>-mobil` | The same on the phone. | the same checks |
| `sync/` | Preview with 5 changes, click **Run now**, the five notes appear in the explorer, click "Robin's birthday", scroll to `title`. The vault name line lies below the frame. | no note exists before the click, all five appear after it, the server is unchanged; the time between click and notes is in `sequenz.json` (`herkunft.wartezeit_ms`) |

```bash
npm run build && npm run shots -- --setup --port <port>
npm run listing -- --port <port>                    # everything; --only sync,kontakt-mobil for a selection
```
