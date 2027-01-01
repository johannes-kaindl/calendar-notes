# Calendar and Contact Notes

> [🇬🇧 English](https://github.com/johannes-kaindl/calendar-notes/blob/main/README.md) · 🇩🇪 Deutsch

**Spiegelt CalDAV-Termine, CalDAV-Aufgaben und CardDAV-Kontakte als Notizen im Vault — der Server bleibt die Wahrheit, und jede Änderung zurück auf den Server läuft über ein explizites Kommando.**

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](https://github.com/johannes-kaindl/calendar-notes/blob/main/LICENSE) [![Doku: CC BY-SA 4.0](https://img.shields.io/badge/docs-CC%20BY--SA%204.0-lightgrey.svg)](https://github.com/johannes-kaindl/calendar-notes/blob/main/LICENSE-DOCS) [![Release](https://img.shields.io/github/v/release/johannes-kaindl/calendar-notes?label=release)](https://github.com/johannes-kaindl/calendar-notes/releases) ![Obsidian](https://img.shields.io/badge/obsidian-1.16.2%2B%20·%20desktop%20%26%20mobile-7c3aed)

Die Bilder zeigen die englische Oberfläche.

<p align="center"><img src="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/hero-clip.webp" width="800" alt="Die Vorschau des Abgleichs nennt fünf Änderungen, „Run now“ wird geklickt, fünf Notizen erscheinen in der Dateiliste, und die Notiz „Robin's birthday“ öffnet sich mit Beginn, Ende und Ort."></p>

<p align="center">Erster Abgleich gegen einen lokalen Testserver: Die Vorschau nennt fünf Änderungen, <i>Run now</i> legt die Notizen an, danach wird eine Termin-Notiz geöffnet. Der Clip dehnt die Wartezeit; hier dauerte der Abgleich unter 0,2 s.</p>

Kalender, Aufgaben und Kontakte liegen normalerweise auf einem Server, den man aus Obsidian heraus nie sieht — nicht verlinkbar, nicht auswertbar, nicht Teil des Vaults. Dieses Plugin spiegelt CalDAV-Kalender und CardDAV-Adressbücher als Markdown-Notizen, eine Notiz je Termin, Aufgabe oder Kontakt, im Intervall synchronisiert. Der Spiegel ist per Konvention nur lesend: Frontmatter von Hand ändern schreibt nicht auf den Server zurück. Änderungen laufen ausschließlich über explizite Kommandos — einen Termin verschieben, eine Telefonnummer ändern, eine:n Teilnehmer:in hinzufügen — jedes mit einer Vorschau, bevor irgendetwas gesendet wird.

## Was es tut

- **Lesen automatisch, schreiben nur bewusst.** Der Stand des Servers wird automatisch zu Notizen; die Notizen ändern den Server nur über ein Kommando, das man selbst ausführt und bestätigt.
- **Auch Aufgaben — vom Kalender-Server in den Vault.** Wer seine Aufgaben in Thunderbird, der iOS-Erinnerungen-App oder einem anderen CalDAV-Client führt, findet sie als Notizen wieder — mit Fälligkeit, Status, Priorität und Kategorien im Frontmatter, in der Schreibweise, die [TaskNotes](https://github.com/callumalpass/tasknotes) erwartet. Ein Knopf in den Einstellungen liest die Statusnamen **aus der TaskNotes-Installation dieses Vaults** aus und trägt sie ins Profil ein; mitgelieferte Vorgaben wären falsch, weil die Namen frei umbenennbar sind. Aufgaben und Termine liegen bei den meisten Anbietern in getrennten Kalendern — das erkennt das Plugin selbst und weist das passende Profil zu. Eine offene Aufgabe wird immer gespiegelt, auch ohne Datum — anders als Termine, die nur im eingestellten Zeitfenster erscheinen.
- **Aufgaben gehen auch zurück.** Hake eine Aufgabe im Vault ab, verschiebe ihre Fälligkeit oder benenne sie um und führe dann **Aufgaben mit dem Server abgleichen** aus; eine im Vault angelegte Aufgabe entsteht im selben Lauf auf dem Server. Der Befehl schreibt nie von selbst: Er listet zuerst **jede** abweichende Aufgabe, gruppiert nach *im Vault geändert*, *neu* und *auf beiden Seiten geändert*, mit den Namen der geänderten Felder (nicht mit ihren Werten), und fragt je Zeile, welche Seite gewinnt. Vorausgewählt ist, was du offensichtlich gemeint hast: Abhaken und Anlegen gehen mit, ein Konflikt bleibt unberührt, bis jemand entscheidet. Felder, die sich nicht übertragen lassen, nennt er **vor** dem Senden. Eine abgebrochene Aufgabe wird nie zu einer erledigten, obwohl TaskNotes meist beiden denselben Status gibt.
- **CalDAV und CardDAV in einem Plugin**, ein gemeinsamer Transport, server-agnostische Discovery (RFC 4791/6352/6578) — getestet gegen [Radicale](https://radicale.org), entworfen nach denselben Standards wie mailbox.org und Nextcloud (gegen keinen der beiden bisher live verifiziert).
- **Ein verwalteter Block, keine verwaltete Notiz.** Frontmatter-Felder und ein `%% dav:begin %%…%% dav:end %%`-Body-Block werden synchron gehalten; alles andere in der Notiz — eigene Notizen, Links, was auch immer ergänzt wird — überlebt jeden Sync unangetastet.
- **Bestehende Notizen übernehmen statt duplizieren.** Zeigt das Plugin auf einen Ordner mit bereits vorhandenen Kontakt- oder Termin-Notizen — migriert aus einem anderen System, von Hand geschrieben —, schlägt es Zuordnungen vor (E-Mail/Telefon exakt, Name/Titel fuzzy) mit einer Konfidenzstufe, sodass verknüpft statt dupliziert wird.
- **Explizite Kommandos zum Schreiben**, kein Freitext-Editieren: einen Termin verschieben/ verlängern, Ort oder Teilnehmer:in ändern, ein Kontaktfeld bearbeiten, die letzte Änderung zurücknehmen, einen Termin löschen — jedes zeigt eine Vorschau dessen, was passiert, und schreibt erst nach Bestätigung.
- **Eine Lese-/Schreib-API für andere Plugins** (`app.plugins.plugins["calendar-notes"].api`, versioniert) — Termine/Kontakte als Daten, Kommandos als LLM-Tool-Definitionen, ein `plan()`→`execute()`-Schritt für alles Schreibende. Siehe [`docs/API.md`](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/API.md).
- **Kein eingebauter Mailversand.** Eine Einladung geht über das eigene Scheduling des Servers (RFC 6638), falls vorhanden, sonst über ein Mail-Plugin, das sich bei `calendar-notes` registriert, sonst als `.ics`-Datei zum Kopieren oder Speichern.
- **Pseudonymisieren je Kalender oder Adressbuch** (optional, mit dem Plugin [pseudonymizer](https://github.com/johannes-kaindl/pseudonymizer)) — die Notizen tragen Platzhalter statt Namen, Anschriften und Telefonnummern. Siehe [Pseudonymisieren](#pseudonymisieren).

## Voraussetzungen

- **Obsidian 1.16.2 oder neuer**, Desktop oder Mobil (`isDesktopOnly` ist nicht gesetzt).
- **Ein per HTTPS erreichbarer CalDAV-/CardDAV-Server** mit Basic Auth — mailbox.org oder Nextcloud sind die vorgesehenen Ziele; getestet ist das Plugin Ende-zu-Ende gegen [Radicale](https://radicale.org) und folgt denselben Standards (RFC 4791/6352/6578), die auch die beiden anderen Server implementieren — live verifiziert ist das bei keinem der beiden bisher. Eine Abweichung gerne als Issue melden.
- **Ein Server ohne HTTPS im Heimnetz** geht erst, wenn du beim Konto **Unverschlüsselt im Heimnetz erlauben** einschaltest (ab Werk aus). Ohne den Schalter geht das Passwort über http nur an diesen Rechner.
- Sonst nichts. Keine Telemetrie, kein Fremddienst außer dem konfigurierten DAV-Server und, falls genutzt, dem selbst registrierten Mail-Transport.

## Installation

### Über den Community-Plugin-Browser (empfohlen)

1. **Einstellungen → Externe Erweiterungen → Durchsuchen**, nach **„Calendar and Contact Notes“** suchen, **Installieren** wählen.
2. **Aktivieren.**

Updates kommen dann wie bei jedem Community-Plugin.

### Mit dem AnySource Sideloader

Der [AnySource Sideloader](https://git.jkaindl.de/jkaindl/anysource-sideloader) installiert und aktualisiert Plugins aus beliebigen Git-Forges, unabhängig vom Community Store. Dieses Repository als Quelle eintragen: `https://git.jkaindl.de/jkaindl/calendar-notes`, dann **Calendar and Contact Notes** installieren und aktivieren.

### Manuelle Installation

`main.js`, `manifest.json` und `styles.css` aus dem [letzten Forgejo-Release](https://git.jkaindl.de/jkaindl/calendar-notes/releases/latest) herunterladen und in den Vault kopieren. Ab 0.1.10 liegt jedem Release zusätzlich `checksums.sha256` bei — damit lässt sich das Heruntergeladene mit `shasum -a 256 -c checksums.sha256` prüfen.

```bash
cp main.js manifest.json styles.css "<dein-vault>/.obsidian/plugins/calendar-notes/"
```

Danach: Obsidian → **Einstellungen → Externe Erweiterungen → neu laden** → **Calendar and Contact Notes** aktivieren.

### Aus dem Quelltext

```bash
git clone https://git.jkaindl.de/jkaindl/calendar-notes
cd calendar-notes && npm install && npm run build
# main.js manifest.json styles.css → <vault>/.obsidian/plugins/calendar-notes/
```

Repository: [git.jkaindl.de/jkaindl/calendar-notes](https://git.jkaindl.de/jkaindl/calendar-notes)

## Verwendung

### Einrichtung: Konto → Discovery → Sammlungen → Profil

<img src="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/preview.png" width="584" alt="Der Dialog „Preview“ nach der Discovery: eine Karte mit der Überschrift „8 change(s)“, je eine Zeile für „Kalender: 3 created“, „Aufgaben: 3 created“ und „Kontakte: 2 created“, darunter die Gruppe „Create: 8“, mit den Knöpfen „Close“ und „Run now“ — es wird noch nichts geschrieben">

1. **Einstellungen → Calendar and Contact Notes → Verbindung → + (Konto hinzufügen).** Name, Server-Basis-URL und Benutzername eintragen, dann **Verbindung prüfen und Kalender suchen**. Das Passwort landet im eigenen Schlüsselbund von Obsidian — siehe [Sicherheit](#sicherheit--datenschutz).
2. Eine erfolgreiche Discovery trägt jeden vom Server gemeldeten Kalender und jedes Adressbuch unter **Kalender & Adressbücher** ein, jeweils mit einem **Als Notizen spiegeln**-Schalter (standardmäßig aus) und einem **Profil**-Dropdown. Die gewünschten Sammlungen einschalten.
3. Jede Sammlung nutzt ein **Zuordnungsprofil** — welche Frontmatter-Felder geschrieben werden, welcher Ordner, welches Dateinamensmuster. Zwei Standardprofile sind vorhanden (`Contacts (default)`, `Events (default)`, schreiben nach `Contacts/`/`Events/`); unter **Profile** lässt sich eines als JSON bearbeiten, im-/exportieren, oder aus einer bestehenden Notiz ableiten (**Aus Notiz erzeugen**, oder das Kommando **Zuordnungsprofil aus aktueller Notiz erzeugen**) — praktisch, wenn der Vault bereits eine eigene Kontakt-/Termin-Struktur hat.
4. **Alle Sammlungen synchronisieren** ausführen (oder **Jetzt alles abgleichen** unter **Aktionen**, oder das Intervall abwarten), um die erste Charge Notizen zu holen. **Synchronisation als Vorschau anzeigen** (in den Einstellungen: **Vorschau: was würde ein Abgleich ändern?**) zeigt jederzeit, was passieren würde — Neu/Aktualisiert/Archiviert/Gelöscht je Sammlung —, ohne etwas zu schreiben.

Eine gespiegelte Termin-Notiz sieht danach so aus:

<img src="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/event-note.png" width="820" alt="Eine gespiegelte Termin-Notiz im Lesemodus: Frontmatter mit type, dav_uid, dav_source, dav_etag, dav_state, title, start, end, all_day, online und rrule">

### Adoption: bestehende Notizen verknüpfen statt duplizieren

<img src="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/adoption.png" width="584" alt="Der Dialog „Match existing notes“ schlägt vor, die bestehende Notiz „2026-09-01 Zahnärztin“ mit dem Server-Eintrag „Zahnärztin Dr. Müller“ zu verknüpfen („start+title (likely, 0.75)“), mit den Knöpfen „Adopt all sure matches“, „Cancel“ und „Link“">

Liegen im Zielordner einer Sammlung bereits Notizen — aus einem anderen System migriert, von Hand geschrieben —, **Bestehende Notizen verknüpfen…** ausführen (oder den Button neben der Sammlung). Das Plugin schlägt Zuordnungen zwischen Server-Einträgen und eigenen Notizen vor (E-Mail/Telefon exakt, Name/Titel fuzzy) in drei Konfidenzstufen — `sure` und `likely` verknüpfen standardmäßig, `weak` bleibt zur Bestätigung offen — in einer Tabelle, die sich zeilenweise übersteuern lässt, bevor irgendetwas geschrieben wird. Verknüpfte Notizen bekommen ihre `dav_uid`/`dav_source`-Felder gesetzt und werden ab dem nächsten Sync aktualisiert statt ein Duplikat zu erzeugen.

### Kommandos

<a href="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/command-form.png"><img src="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/thumbs/command-form.png" width="380" alt="Das aus dem Schema erzeugte Formular „Create event“: „Title“, „Start“, „End“, „All day“, „Location“, „Description“ und „URL“, mit den Knöpfen „Cancel“ und „Save“ — geschrieben wird erst mit „Save“"></a><br><sub>Vorschau anklicken für volle Größe</sub>

Die mittlere Spalte ist, was in der Befehlspalette getippt wird.

| Kommando | In der Befehlspalette | Was es tut |
|---|---|---|
| Alles synchronisieren | `Alle Sammlungen synchronisieren` | Echter Sync-Lauf über alle aktivierten Sammlungen |
| Vorschau | `Synchronisation als Vorschau anzeigen` | Zeigt geplante Operationen, ohne zu schreiben |
| Eine Sammlung synchronisieren | `Eine Sammlung synchronisieren…` | Wählt eine einzelne Sammlung zum Synchronisieren |
| Bestehende Notizen verknüpfen | `Bestehende Notizen verknüpfen…` | Öffnet die Adoptions-Übersicht für eine Sammlung |
| Profil aus Notiz | `Zuordnungsprofil aus aktueller Notiz erzeugen` | Leitet ein Zuordnungsprofil aus dem Frontmatter der aktiven Notiz ab |
| Termin/Kontakt ändern | `Termin/Kontakt ändern…` | Schlägt anwendbare Kommandos für die aktive Notiz vor, öffnet ein Formular, zeigt eine Vorschau |
| Termin anlegen | `Termin anlegen…` | Legt einen Termin auf dem Server an (und seine Notiz) über ein Formular |
| Kontakt anlegen | `Kontakt anlegen…` | Legt einen Kontakt auf dem Server an (und seine Notiz) über ein Formular |
| Rückgängig | `Letzte Änderung rückgängig machen` | Nimmt die letzte protokollierte Änderung des Ziels zurück |
| Aufgaben abgleichen | `Aufgaben mit dem Server abgleichen` | Listet jede Aufgabe, die zwischen Notiz und Server abweicht, mit den geänderten Feldnamen und fragt je Zeile, welche Seite gewinnt |
| Handänderungen übertragen | `Handänderungen auf den Server übertragen` | Vergleicht manuelle Frontmatter-Änderungen mit dem Server und bietet an, sie zu schreiben |
| Handänderungen entscheiden | `Auf beiden Seiten geänderte Werte entscheiden` | Zeigt die Felder, die von Hand und auf dem Server geändert wurden, und lässt je Feld wählen: Notiz behalten, Server übernehmen oder später |
| Sammlung neu aufbauen | `Sammlung neu aus dem Server aufbauen…` | Zeigt eine Vorschau und baut dann jede Notiz einer Sammlung neu aus dem Server auf, damit bestehende Notizen ihrer Einstellung **Pseudonymisieren** folgen |

### Konfiguration

<a href="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/settings.png"><img src="https://raw.githubusercontent.com/johannes-kaindl/calendar-notes/main/docs/images/thumbs/settings.png" width="380" alt="Der Einstellungen-Tab: die Gruppe „Connection“ mit „Name“, „Server address“, „Allow unencrypted on the home network“, „Username“, „Password“ und dem Knopf „Test connection and find calendars“, darunter „Found — what should be mirrored?“ mit je einem Schalter für „Kalender“, „Aufgaben“ und „Kontakte“"></a><br><sub>Vorschau anklicken für volle Größe</sub>

| Einstellung | Was sie tut | Standard |
|---|---|---|
| Verbindung | Je Konto ein Eintrag: Server-URL, Benutzername; Passwort im Schlüsselbund von Obsidian | — |
| Verbindung → Unverschlüsselt im Heimnetz erlauben | Das Passwort dieses Kontos darf über http an einen Server gehen, der nicht dieser Rechner ist | aus |
| Kalender & Adressbücher → Als Notizen spiegeln | Ob ein gefundener Kalender/Adressbuch synchronisiert wird | aus |
| Kalender & Adressbücher → Profil | Welches Zuordnungsprofil eine Sammlung nutzt | das passende Standardprofil |
| Kalender & Adressbücher → Abweichender Zielordner | Überschreibt den Ordner des Profils nur für diese Sammlung | Ordner des Profils |
| Kalender → Eine Notiz je Vorkommen einer Serie | Jedes Vorkommen im Abgleich-Zeitraum bekommt eine eigene Notiz mit Link zur Serien-Notiz | aus |
| Kalender → Serientermine auslassen | Termine einer Serie bekommen keine neue Notiz | aus |
| Kalender → Termine nach Titel überspringen | Ein Muster je Zeile, Groß-/Kleinschreibung egal; ein bloßes Wort trifft irgendwo im Titel, mit `*` beschreibt das Muster den ganzen Titel (`Urlaub *`). Die Statuszeile zählt die übersprungenen Termine | leer |
| Kalender & Adressbücher → Pseudonymisieren | Aus, Wenn verfügbar oder Verlangt (Termine und Kontakte, keine Aufgaben), siehe [Pseudonymisieren](#pseudonymisieren) | Aus |
| Abstand zwischen zwei Läufen (Desktop, Minuten) | Minuten zwischen automatischen Syncs; 0 schaltet sie ab, auch den Sync beim Start | 15 |
| Abstand zwischen zwei Läufen (Mobil, Minuten) | Minuten zwischen automatischen Syncs auf Mobilgeräten; 0 schaltet sie dort ab, auch den Sync beim Start | 60 |
| Von Hand geänderte Werte | Was geschieht, wenn der Server ein Feld ändert, das du von Hand geändert hast. **Nachfragen:** Dein Wert bleibt, und du entscheidest, wann es dir passt. **Notiz bleibt:** Dein Wert bleibt, bis der Server dieses Feld ändert; dann ersetzt der Serverwert ihn, und du bekommst eine Meldung. **Server gewinnt:** Sobald sich am Eintrag auf dem Server etwas ändert, gelten wieder die Serverwerte, und du bekommst eine Meldung. In allen drei Stellungen wird ein geleertes Feld wieder gefüllt und Text im Kalenderblock ersetzt | Nachfragen |
| Tage zurück | Wie weit rückwirkend Termine gespiegelt werden (ältere werden archiviert, nicht gelöscht) | 90 |
| Tage voraus | Wie weit vorausschauend Termine gespiegelt werden | 365 |
| Wartezeit nach dem Start (Sekunden) | Sekunden nach dem Laden von Obsidian bis zum ersten Sync (nur wenn der Abstand zwischen zwei Läufen der Plattform über 0 liegt) | 10 |
| Sprache der Plugin-Texte | UI-Sprache: Automatisch (folgt Obsidian), Englisch, Deutsch | Automatisch |

## Pseudonymisieren

Mit dem Plugin pseudonymizer kann ein Kalender oder Adressbuch mit Platzhaltern statt Namen, Mailadressen, Telefonnummern, Anschriften und Freitext geschrieben werden. Es ist eine Einstellung je Sammlung (**Pseudonymisieren**); Aufgaben sind nicht abgedeckt.

- **Aus:** Objekte werden geschrieben, wie sie eintreffen.
- **Wenn verfügbar:** Objekte werden pseudonymisiert, solange pseudonymizer bereit ist. Fehlt er, ist er nicht eingerichtet oder gesperrt, werden sie als Klartext geschrieben; kann er seine eigenen Einstellungen nicht lesen, warten sie auf dem Server. Das Letzte gilt ab pseudonymizer 0.8.0. Frühere Fassungen starten stattdessen mit Vorgaben: Objekte werden dann meist trotzdem pseudonymisiert, aber ohne deine eigenen Muster, auch bei **Verlangt**. Ist das Plugin in diesem Zustand nicht bereit, schreibt **Wenn verfügbar** Klartext, bei **Verlangt** warten die Objekte.
- **Verlangt:** Ohne bereites pseudonymizer (fehlt, nicht eingerichtet oder gesperrt) **entsteht keine Notiz**. Das Objekt wartet auf dem Server, ein späterer Abgleich holt es nach.

Die Einstellung gilt für Objekte, die ab dann eintreffen. Bestehende Notizen ziehst du mit **Sammlung neu aus dem Server aufbauen…** nach (auch als Knopf unter der Einstellung): Du siehst vorher eine Vorschau, von Hand geänderte Werte folgen der Einstellung **Von Hand geänderte Werte** und werden genannt (ein behaltenes Feld bleibt, wie du es geschrieben hast, auch wenn darin ein Name steht), und der Rückgängig-Verlauf der Sammlung entfällt, weil er den früheren Klartext enthielt. **Aus** plus Neuaufbau bringt den Klartext zurück.

- Was zum Server geht, bekommt seine Platzhalter vorher zurück; lässt sich einer nicht auflösen, wird nichts gesendet.
- Die Vorschau eines Befehls zeigt den Klartext, soweit das Plugin ihn auflöst. Die Plugin-API liefert Klartext oder einen Fehler; die Werkzeuge für ein Modell und die Befehle der Kommandozeile zeigen die Platzhalter, lassen Einträge aus, die auf den Pseudonymizer warten, und nennen deren Zahl. Bevor ein Werkzeug einen Eintrag ändert, bekommt das aufrufende Plugin für seine Rückfrage die Pfade der Notizen, auch einen Dateinamen, der noch den Klarnamen trägt.
- Teilnehmende werden nur dann mit Kontaktnotizen verlinkt, wenn beide pseudonymisiert sind.
- Ein Link, den du selbst in ein gespiegeltes Feld setzt, bleibt stehen, wenn der Server denselben Text schickt, auch wenn sein Ziel noch einen Namen trägt; der Abgleich nennt solche Notizen.
- Ein Geburtsdatum steht nicht in pseudonymisierten Notizen. Es bleibt in der gespeicherten Kopie des Plugins, damit ein Zurückschreiben es beim Anbieter nicht löscht.
- **Eine Firma, die anders heißt als der Kontakt, bleibt im Klartext**, in der Notiz, in der gespeicherten Kopie und für ein Modell, auch bei **Verlangt**: Nichts kennzeichnet sie als Person. Dasselbe gilt für alles andere, was die Erkennung nicht findet, etwa einen einzelnen Ortsnamen. Prüfe, was dir wichtig ist. Einen Namen, den du einmal in einer Notiz mit **Auswahl pseudonymisieren** ersetzt, kennt der Pseudonymizer danach; ein Neuaufbau ersetzt ihn dann in den bestehenden Notizen.
- **Die Fassungen 0.16.0 bis 0.18.0 konnten einen Klarnamen an ein Sprachmodell oder die Kommandozeile geben**, auch bei **Verlangt**, und zwar in zwei Fällen. Ein Name mit einem Semikolon, zwei oder mehr Kommas oder einem Rückstrich stand in der gespeicherten Kopie im Klartext, obwohl die Notiz einen Platzhalter zeigte. Ein Name, der mit etwas anderem als einem Buchstaben oder einer Ziffer beginnt oder endet (`'Kim Muster'`, `Kim Muster (Vertrieb)`, `Kim Muster 😀`), stand auch in der Notiz im Klartext, selbst wenn du ihn bestätigt hattest. Neuere Fassungen lassen Einträge aus einer solchen Fassung dort aus, bis ein Abgleich sie noch einmal gelesen und die Namen ersetzt hat: bei **Verlangt** alle Einträge der Sammlung, bei **Wenn verfügbar** die, die schon einen Platzhalter tragen; ein Eintrag ganz ohne Platzhalter bleibt bis dahin in den Antworten. Ist der Pseudonymizer bereit, erledigt das der erste Abgleich nach dem Update. Er dauert etwa so lange wie ein Neuaufbau, beendet den Rückgängig-Verlauf dieser Einträge und fragt dich zu diesen Namen vielleicht noch einmal. Eine Notiz, in der du ein gespiegeltes Feld von Hand geändert hast, schreibt er nicht um, sondern nennt sie. **Aktualisiere alle Geräte, die sich den Vault teilen:** Ein Gerät mit einer älteren Fassung schreibt Notizen auf die alte Art.
- **Der Dateiname einer bestehenden Notiz ändert sich nicht.** Entstand er aus einem Klarnamen, bevor du das Pseudonymisieren eingeschaltet hast oder durch eine dieser Fassungen, bleibt der Name dort lesbar. Benenne die Notiz selbst um; der Abgleich findet sie weiterhin.

Bekannte Grenzen bei pseudonymisierten Terminen und Kontakten:

- Namen, Anschriften und Nummern gehen in der Schreibweise zurück, die der Pseudonymizer zuerst gespeichert hat. Steht ein Wert in mehreren Schreibweisen da, kommen alle in dieser einen an, etwa eine Meeting-ID einmal mit und einmal ohne Leerzeichen. Eine Telefonnummer in Klammern kann eine Klammer verlieren.
- Läuft ein bekannter Name, eine Anschrift oder eine Nummer über einen Zeilenumbruch, kann der Wert nach einer Änderung in einer Zeile beim Server ankommen. Mit dem Pseudonymizer vor Fassung 0.8.0 kommt `_Name_` als `*Name*` an.
- Im Text eines Termins oder Kontakts bleiben Namen in Code (einfache Backticks oder ein Codeblock), ein Tag (`#Kim`), eine Formel, ein Kommentar oder eine Linkadresse lesbar, auch in der Notiz. Eine Zeile, die mit drei Backticks oder `~~~` beginnt und kein Gegenstück hat, macht den Rest einer Beschreibung zum Codeblock.
- **Erkannt wird nur der ganze Name.** Ein Titel, der bloß den Nachnamen einer teilnehmenden Person nennt (`Gespräch Muster`), behält ihn, auch in der Notiz. Ebenso bleibt ein ganzer Name stehen, den ein Unterstrich mit einem Wort oder einer Zahl verbindet (`Rückruf_Kim Muster`, `Kim Muster_2`).
- In der Notiz bleibt ein Name lesbar, der selbst eine Kategorie ist oder am Anfang eines Textes zwischen zwei Zeilen aus `---` steht.
- In der gespeicherten Kopie des Plugins können Namen hinter einem Codeblock ganz am Anfang einer Beschreibung lesbar bleiben, obwohl die Notiz einen Platzhalter zeigt; dann zeigen sie auch die Werkzeuge für ein Modell und die Kommandozeile.
- Solange das Formular zum Hinzufügen oder Entfernen von Teilnehmenden offen ist, steht die echte Adresse im Textfeld. Obsidian legt eine unverschlüsselte Kopie des sichtbaren Fensters außerhalb des Vaults ab, darin kann die Adresse stehen.
- Solange der Pseudonymizer gesperrt ist, lässt sich ein Termin oder Kontakt nicht ändern, wenn im Text eine Kennung steht, die einem Platzhalter ähnelt, etwa ein Link mit `mail_5f3a9c2b1d8e`. Entsperre ihn und versuche es noch einmal.
- Die Notiz eines vergangenen Termins außerhalb des Zeitraums, die schon einen Klarnamen trägt, behält ihn auch nach einem Neuaufbau; ersetzt wird nur die gespeicherte Kopie. Soll auch die Notiz ersetzt werden, vergrößere **Tage zurück**, sodass der Zeitraum den Termin umfasst, und gleiche von Hand ab.
- Ein vergangener Termin außerhalb des Zeitraums mit einem Namen, zu dem du nie gefragt wurdest, fehlt auf der Kommandozeile und in Werkzeugen anderer Plugins, bis du selbst einen Abgleich startest und antwortest. Der Abgleich nennt, wie viele Einträge warten.

### Ordner für neue Notizen

Der Ordner eines Profils (oder **Abweichender Zielordner** einer Sammlung) nimmt Platzhalter: `{year}` (Termine und Aufgaben), `{fn}`, `{family}`, `{given}`, `{org}` (Kontakte) und die übrigen Platzhalter des Dateinamens, etwa `Contacts/{fn}` oder `Events/{year}`. Ein Termin- oder Aufgaben-Profil kann neue Notizen auch nach Status sortieren, mit `"statusFolders": { "geplant": "1_geplant", "abgesagt": "9_abgesagt" }` in seinem JSON; die Schlüssel sind die Werte des Statusfelds in deinen Notizen, ein unbekannter Status bleibt im Ordner. Beides gilt nur für neue Notizen: Vorhandene ziehen nicht um.

## Wie es denkt

**Der Server ist die Wahrheit, die Notiz ist ein Spiegel.** Jeder Sync holt den aktuellen Server-Stand — per Sync-Token oder ctag/etag-Vergleich, je nachdem, was der Server unterstützt — und macht daraus einen Plan: eine Notiz anlegen, ihre verwalteten Felder aktualisieren, sie archivieren (aus dem Sync-Fenster gefallen) oder sie in Obsidians Papierkorb schicken (auf dem Server gelöscht — außer die Notiz trägt Backlinks, eigenen Inhalt, eigene Felder oder ein von Hand geändertes gespiegeltes Feld oder es gibt eine Kopie mit gleicher Kennung, dann wird sie stattdessen `dav_state: deleted` markiert, damit nichts Geschriebenes stillschweigend verloren geht). **Frontmatter von Hand ändern schreibt nicht auf den Server** — es gibt keinen Merge, in keine Richtung, außerhalb eines expliziten Kommandos.

Schreiben läuft bewusst schmal in die andere Richtung: ein **Kommando** nimmt das zuletzt gespiegelte Server-Objekt, wendet eine Mutation an (Datum verschieben, Feld ändern, Teilnehmer:in hinzufügen) und sendet ein `PUT` mit `If-Match: <etag>`. Eine widersprüchliche Server-Änderung (412) wird als „mit frischem Stand erneut versuchen" angezeigt, nie stillschweigend überschrieben. **Termin/Kontakt ändern…** und **Handänderungen auf den Server übertragen** zeigen eine Vorschau, bevor etwas gesendet wird (die geänderten Felder; bei **Termin löschen** eine einzeilige Zusammenfassung), **Aufgaben mit dem Server abgleichen** listet je Aufgabe die Namen der geänderten Felder, und der vorherige Stand bleibt in einem Verlauf je Objekt — **Letzte Änderung rückgängig machen** nimmt sie zurück. Deshalb erreicht Frontmatter von Hand nie den Server: ein Spiegel, der sich per Text-Editieren zurückschreiben ließe, bräuchte einen bidirektionalen Merge, und den hat dieses Plugin bewusst nicht (siehe [Grenzen](#grenzen)).

## Plugin-API

Andere Plugins können Termine/Kontakte lesen, die Kommandos des Plugins als LLM-Tool- Definitionen bekommen und über denselben `plan()`→`execute()`-Schritt schreiben, den auch die Oberfläche nutzt — nie an der Diff-Vorschau vorbei, und die API selbst öffnet nie ein Modal (Bestätigung ist Sache des Aufrufers). Vollständige Referenz, Versionierungsregeln und ein Mail-Transport-Vertrag: [`docs/API.md`](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/API.md).

## Kommandozeile

Das Plugin meldet Befehle an der Kommandozeile von Obsidian an (sie muss in den allgemeinen Einstellungen von Obsidian eingeschaltet sein; es gibt sie seit Obsidian 1.12.2, und dieses Plugin braucht ohnehin 1.16.2). Sie laufen als `obsidian <befehl>` gegen die laufende Desktop-App und antworten auf Englisch. **Alle lesen nur:** was der letzte Sync gespeichert hat oder was das Anlegen eines Eintrags senden würde. Keiner spricht mit einem Server, schreibt eine Notiz oder ändert eine Einstellung. Abgleich, Verknüpfen, Aufgaben-Abgleich und jede Änderung auf dem Server bleiben in der App.

| Befehl | Parameter | Was er tut |
|---|---|---|
| `calendar-notes:status` | | Nennt die Befehle, die Sync-Einstellungen und je Sammlung eine Zeile (Id, Sorte, aktiv, Profil, Ordner, letzter Lauf) |
| `calendar-notes:events` | `from=`, `to=`, `collection=`, `limit=` | Die gespeicherten Termine der aktiven Kalender, früheste zuerst |
| `calendar-notes:contacts` | `query=`, `collection=`, `limit=` | Die gespeicherten Kontakte der aktiven Adressbücher; `query=` sucht in Name und E-Mail |
| `calendar-notes:get` | `uid=` (Pflicht), `source=` | Ein gespeicherter Termin oder Kontakt |
| `calendar-notes:commands` | | Die Schreib-Befehle der App mit ihren Feldern; keiner läuft hier |
| `calendar-notes:profile-export` | `id=` (Pflicht) | Ein Zuordnungsprofil als das JSON, das **Exportieren** in den Einstellungen kopiert |
| `calendar-notes:plan-create-event` | `collection=`, `title=`, `start=` (Pflicht), `end=`, `all-day`, `location=`, `description=` | Vorschau, was **Termin anlegen…** in diesen Kalender schreiben würde; gesendet wird nichts |
| `calendar-notes:plan-create-contact` | `collection=`, `name=` (Pflicht), `email=`, `phone=`, `org=` | Vorschau, was **Kontakt anlegen…** in dieses Adressbuch schreiben würde; gesendet wird nichts |

`limit=` ist ohne Angabe 40 (1 bis 500); die Antwort sagt, wie viele Einträge fehlen. `from=` und `to=` nehmen `2026-09-01` oder `2026-09-01T10:00` (ohne Zeitzonen-Angabe) und werden als Text mit dem gespeicherten Beginn verglichen, ein reines Datum in `to=` lässt also Termine mit Uhrzeit an diesem Tag weg. Für Skripte `format=json` anhängen.

```text
$ obsidian calendar-notes:events
2 events in the enabled collections, as of the last sync.
- 2026-09-01T10:00:00 · Planting @ Room 1 [uid: soon | source: acc1/col-cal | collectionId: col-cal]
- 2026-10-02T10:00:00 · Harvest @ Room 1 [uid: late | source: acc1/col-cal | collectionId: col-cal]

$ obsidian calendar-notes:contacts query=KIM@ collection=col-book format=json
{"contract":1,"ok":true,"command":"calendar-notes:contacts","effect":"none","paths":[],"data":{"total":1,"omitted":0,"contacts":[{"uid":"kim","source":"acc1/col-book","collection_id":"col-book","path":"Mirror/kim.md","name":"Kim Sample","organization":["Example Works"],"emails":["kim@example.test"]}]}}

$ obsidian calendar-notes:events collection=col-off format=json
{"contract":1,"ok":false,"command":"calendar-notes:events","error":{"code":"refused","message":"the collection \"col-off\" is disabled, so what is stored for it may be out of date","hint":"Enable it in the settings of the plugin and sync."}}
```

- **Was eine Antwort enthält:** Termine mit Titel, Beginn, Ende, Ort und Notizpfad; Kontakte mit Name, Organisation, E-Mail-Adressen und Notizpfad. In einer pseudonymisierten Sammlung fehlt der Pfad, solange der Dateiname noch den Klarnamen trägt. Titel und Orte erscheinen wie gespeichert. Beschreibungen, Teilnehmende, Telefonnummern, Postadressen und Notizen eines Kontakts bleiben weg. Keine Antwort trägt ein Passwort, eine Server-Adresse, einen Konto- oder Benutzernamen oder den Fehlertext eines Sync-Laufs.
- `vault=<Name>` **vor** den Befehl setzen, um einen Vault zu wählen. Ein Plugin-Befehl in einem Vault, der nicht der Standard-Vault ist, wird nur so erreicht; ohne das antwortet die Kommandozeile mit `Error: Command … not found`.
- Der Exit-Code von `obsidian` ist auch bei Fehlern 0: `ok` in der JSON-Antwort lesen. `obsidian-shell run` macht aus einer Fehlerantwort den Exit-Code 20.

## Sicherheit & Datenschutz

- **Passwörter liegen im eigenen Schlüsselbund von Obsidian, pro Gerät.** Sie stehen nicht in Notizen, nicht in der Einstellungsdatei und werden nicht mit dem Vault synchronisiert — ein zweites Gerät braucht sein eigenes, einmal eingegebenes Passwort.
- **Ab Werk geht das Passwort nicht unverschlüsselt hinaus.** Über http geht es nur an diesen Rechner, oder wenn du beim Konto **Unverschlüsselt im Heimnetz erlauben** einschaltest; dann kann es jeder im selben Netz mitlesen. Ein Konto mit https schickt es nie an eine unverschlüsselte Adresse.
- **Am Handy und Tablet kann eine Weiterleitung das Passwort mitnehmen.** Dort folgt Obsidian Weiterleitungen selbst und kann das Passwort weitergeben, auch an einen anderen Server. Trag deshalb als **Server-Adresse** die endgültige Adresse deines Servers ein, die nicht weiterleitet. Am Desktop folgt das Plugin Weiterleitungen selbst und lässt das Passwort weg, wenn das Ziel ein anderer Server ist.
- **Kein Mailversand durch dieses Plugin.** Eine Einladung läuft über das eigene Scheduling des Servers, falls vorhanden, sonst über ein explizit registriertes Mail-Plugin, sonst gibt es eine `.ics`-Datei zum selbst Verschicken.
- **Text vom Server bleibt Text.** Titel, Beschreibungen, Orte und Namen in deinen Kalendern und Adressbüchern stammen oft von anderen. Das Plugin schreibt solchen Text so in deine Notizen, dass er Text bleibt. Das ist eine Vorsorge, kein lückenloser Schutz. Das Übrige wirkt wie in jeder Notiz: Formatierung, Links, Tags, Aufgabenkästchen, Einbettungen und Codeblöcke. Ein Bild aus dem Netz steht in der Notiz als Text mit seiner Adresse, Obsidian lädt es beim Anzeigen also nicht. Ein Diagramm, das eines laden würde, erscheint als Quelltext, und aus `<img` in einem Codeblock wird `&lt;img`. An seltenen Stellen setzt das Plugin für den Schutz ein unsichtbares Zeichen; kopierst du genau so eine Stelle aus der Notiz, kopierst du es mit. Zum Server schickt das Plugin dieses Zeichen nicht, und es gilt nicht als Handänderung.
  - Der erste Abgleich nach dem Update geht die vorhandenen Notizen jeder Sammlung einmal durch, auch ohne Verbindung. Die Sammlung muss dafür eingeschaltet und ihr Passwort auf diesem Gerät hinterlegt sein. Er ändert nur diese Stellen, auch in Notizen, die du von Hand geändert hast; eine Vorschau ändert nichts.
  - Aktualisiere alle Geräte, die sich den Vault teilen. Ein Gerät mit einer älteren Fassung schreibt solchen Text ohne diesen Schutz.
- **Keine Telemetrie, keine Analyse, kein Fremddienst.** Der einzige Netzwerkverkehr des Plugins geht an den/die konfigurierten DAV-Server und, falls genutzt, den registrierten Mail-Transport.

## Grenzen

- **Kein bidirektionaler Merge.** Der Server ist die Wahrheit; das Frontmatter einer Notiz ist aus Sicht des Plugins nur lesend, außerhalb eines expliziten Kommandos (**Handänderungen auf den Server übertragen** und **Aufgaben mit dem Server abgleichen** sind die bewussten Ausnahmen: Beide senden das in der Notiz Geänderte erst nach deiner Bestätigung, nie als stiller Merge).
- **Eine Notiz zu löschen löscht nie auf dem Server.** Wird eine Termin-, Aufgaben- oder Kontakt-Notiz im Vault gelöscht, bleibt der Eintrag auf dem Server. Das ist Absicht: Ein versehentlich gelöschter Spiegel darf keine Server-Daten mitnehmen. Die andere Richtung wird gespiegelt: Was auf dem Server gelöscht wird, schickt seine Notiz in Obsidians Papierkorb, oder markiert sie nur als `dav_state: deleted`, wenn sie Backlinks, eigenen Text, eigene Felder oder ein von Hand geändertes gespiegeltes Feld trägt oder es eine Kopie mit gleicher Kennung gibt (siehe [Wie es denkt](#wie-es-denkt)). Um einen Termin aus Obsidian heraus auf dem Server zu löschen, führt man an seiner Notiz **Termin/Kontakt ändern…** aus und wählt **Termin löschen**.
- **Das Zurückschreiben von Aufgaben deckt die Felder ab, die die Zuordnung kennt** — Titel, Fälligkeit, Start, Beschreibung, Status, Priorität und Kategorien. Fortschritt und Erledigungszeit folgen aus dem Statuswechsel und lassen sich nicht von Hand schreiben, Wiederholungsregeln werden gar nicht zurückgeschrieben. Was eine Änderung darüber hinaus berührt, steht vor dem Senden im Dialog.
- **Wiederholende Termine sind eine Notiz je Serie**, solange **Eine Notiz je Vorkommen einer Serie** beim Kalender aus ist. Dann bekommt eine serverseitige Ausnahme für ein einzelnes Vorkommen eine eigene Notiz.
- **Mit einer Notiz je Vorkommen:** Die Serien-Notiz trägt die Regel und keinen Beginn, jede Vorkommens-Notiz verlinkt sie in `series`. Vergangene Vorkommen werden archiviert; ein entfallenes (EXDATE, gekürzte Serie) wird entfernt, mit eigenem Text, eigenen Eigenschaften oder geänderten Werten nur als gelöscht markiert. Ein Vorkommen, das am selben Tag auf eine andere Zeit rückt, behält seine Notiz. Wird der Schalter ausgeschaltet, werden die Vorkommens-Notizen archiviert. Befehle laufen an der Serien-Notiz, nicht an einem Vorkommen. Serien, die sich öfter als täglich wiederholen oder mehr als 1000 Vorkommen im Zeitraum haben, bleiben eine Notiz.
- **Ein Kontakt mit zwei Firmen, Positionen oder Notizen** zeigt in der Notiz den jeweils ersten Eintrag. Die übrigen bleiben am Server; leerst du den ersten, rückt der nächste nach.
- **Import-Filter verhindern nur neue Notizen.** Vorhandene bleiben und werden weiter abgeglichen; wegen eines Filters wird nichts gelöscht oder archiviert.
- **Teilnehmende, die du selbst geändert hast:** Hast du eine Person selbst verlinkt und der Server lädt sie später ein, tritt der Link auf die Kontaktnotiz an die Stelle deines Links, ohne Meldung. Hast du jemanden ergänzt und der Server lädt eine Person aus, bleibt sie in der Notiz stehen; der Abgleich zählt die Notiz als von Hand geändert.
- **Auf Mobilgeräten ist das Passwort pro Gerät** — es gibt bewusst keine geräteübergreifende Zugangsdaten-Synchronisation (siehe [Sicherheit](#sicherheit--datenschutz)).
- **Kalender synchronisieren innerhalb eines Zeitfensters** (standardmäßig 90 Tage zurück / 365 Tage voraus); Termine außerhalb werden archiviert, nicht gelöscht, und tauchen bei einem breiteren Fenster wieder auf. Eine Serie, die sich mehrmals am Tag wiederholt oder ihre Termine als Zeitspannen aufführt, wird archiviert, wenn sie am Server gelöscht wird; ihre Notiz kommt nicht in den Papierkorb. Legt der Server einen Eintrag unter einer neuen Adresse (URL) ab und verweigert seinen Inhalt oder liefert ihn drei Abgleiche hintereinander nicht, kann die Notiz im Papierkorb landen, obwohl es den Eintrag noch gibt. Der Eintrag auf dem Server bleibt unberührt; das Plugin fragt weiter nach ihm und legt die Notiz wieder an, sobald der Server ihn liefert.
- **Gegen mailbox.org oder Nextcloud noch nicht live verifiziert** — das Plugin folgt denselben Standards, die diese Server implementieren, und ist Ende-zu-Ende gegen Radicale getestet; eine Abweichung live gerne als Issue melden.

## Entwicklung

```bash
npm install
npm run gate    # Lint + Typecheck + Unit-Tests + Build — der volle Pre-Commit-Check
npm test        # nur Unit-Tests
npm run test:integration   # startet ein wegwerfbares Radicale per uvx, fährt Integrationstests
```

Architektur, Meilenstein-Stand und der manuelle Smoke-Ablauf: [`AGENTS.md`](https://github.com/johannes-kaindl/calendar-notes/blob/main/AGENTS.md). GUI-Smoke-Checkliste (läuft gegen ein laufendes Obsidian per CDP): [`docs/SMOKE.md`](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/SMOKE.md).

## Dokumentation

- [Dokumentations-Index](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/README.md) (Englisch)
- [Getting started](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/getting-started.md) — von der Installation zur ersten gespiegelten Termin-Notiz
- [Troubleshooting](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/troubleshooting.md) — die Meldungen, die auftreten können, was sie bedeuten und was zu tun ist
- [Plugin-API](https://github.com/johannes-kaindl/calendar-notes/blob/main/docs/API.md) — für Plugin-Autoren

## Lizenz

- **Code:** AGPL-3.0-or-later ([`LICENSE`](https://github.com/johannes-kaindl/calendar-notes/blob/main/LICENSE)).
- **Dokumentation:** CC BY-SA 4.0 ([`LICENSE-DOCS`](https://github.com/johannes-kaindl/calendar-notes/blob/main/LICENSE-DOCS)).
- **Fremdcode:** [`ical.js`](https://github.com/kewisch/ical.js) (MPL-2.0, iCalendar-/ vCard-Parsing), [`fast-xml-parser`](https://github.com/NaturalIntelligence/fast-xml-parser) (MIT, WebDAV-Multistatus-Parsing).
- Vollständige Drittlizenz-Hinweise: [`THIRD-PARTY.md`](https://github.com/johannes-kaindl/calendar-notes/blob/main/THIRD-PARTY.md). Eine kommerzielle Lizenz ist auf Anfrage erhältlich, falls das AGPL-3.0-Copyleft nicht passt: [`LICENSING.md`](https://github.com/johannes-kaindl/calendar-notes/blob/main/LICENSING.md).

Copyright © 2026 Johannes Kaindl.
