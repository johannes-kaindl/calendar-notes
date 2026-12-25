# Plugin-API v1

`calendar-notes` (CalDAV/CardDAV → Notizen, Server = SSOT) bietet anderen Obsidian-Plugins eine schmale, versionierte API an — Lese-Zugriff auf Termine/Kontakte, Kommandos als LLM-Tool-Definitionen, ein zweistufiges Plan/Execute für Schreibvorgänge und einen Registrierungspunkt für Mail-Transporte (RFC 6047 iMIP). Implementierung: `src/vendor/kit-app/calendar-notes/obsidian/api.ts` (`createPluginApi`), Typen: `src/vendor/kit-app/calendar-notes/core/api/types.ts` (pure, kein Obsidian-Import).

Muster: `vault-rag/src/plugin_api.ts` (Anbieter-Seite), `koda-agent/src/vendor/kit-app/calendar-notes/obsidian/retrieval.ts` (Konsumenten-Seite), Dach-`REGISTRY.md` § „Plugin-zu-Plugin".

## Zugriff

```ts
const cn = app.plugins.plugins["calendar-notes"]?.api;
if (cn?.apiVersion === 1 || cn?.version === 1) {
  const events = await cn.events({ from: "2026-09-01", to: "2026-09-30" });
}
```

## Konsumenten-Regeln (verbindlich für jeden Aufrufer)

1. **Bei jedem Aufruf frisch lesen, nie beim Laden cachen.** `calendar-notes` kann zur Laufzeit deaktiviert werden — der Zugriff über `app.plugins.plugins[...]` ist nur ein Objekt-Lookup, kein teurer Vorgang.
2. **`apiVersion` (oder `version`) prüfen, bevor du dich auf die Form verlässt.** Beide tragen dieselbe Zahl; `version: 1` erhöht sich bei jeder brechenden Änderung. Ein Konsument, der eine andere Version sieht, behandelt die API als nicht vorhanden statt zu raten.
3. **Typen kopieren statt importieren, mit Herkunftsstempel.** `calendar-notes` und der konsumierende Plugin sind zwei eigenständige Store-Repos (kein Monorepo) — kein Build-Coupling über TypeScript-Importe. Die Versionsnummer ist der vereinbarte Ersatz für den Compiler.
4. **`{ error }` prüfen, nie auf einen Wurf hoffen.** Jede Methode fängt intern und liefert `{ error: string }` statt eine Ausnahme mitten in deinem eigenen Lauf zu werfen. `error` ist ein rohes, unübersetztes Diagnosewort.
5. **Die API öffnet nie ein Modal.** Bestätigung eines Schreibvorgangs liegt beim Aufrufer — ein Konsument mit Mensch danebensitzend (z. B. Koda) bestätigt je Schreibvorgang selbst; ein unbeaufsichtigter Konsument (z. B. eine `vault-crews`-Crew) darf nur schema-validiert `plan()` + `execute()` verwenden, nie ungeprüfte Eingaben durchreichen.

## Lesen

```ts
events(q?: { from?: string; to?: string; collectionId?: string }): Promise<ApiEvent[] | ApiError>
contacts(q?: { query?: string; collectionId?: string }): Promise<ApiContact[] | ApiError>
get(ref: { uid: string; source?: string }): Promise<ApiEvent | ApiContact | null | ApiError>
```

- `ApiEvent = { uid, source, collectionId, path?, data: EventData }`, `ApiContact = { uid, source, collectionId, path?, data: ContactData }` — `data` ist die bereits geparste ical.js-/vCard-Struktur (`src/vendor/kit-app/calendar-notes/core/ical/event.ts` / `src/vendor/kit-app/calendar-notes/core/vcard/contact.ts`), `path` fehlt nur, solange (noch) keine Master-Notiz existiert.
- `events()` filtert nur Sammlungen, deren Profil `kind: "event"` ist; `from`/`to` sind ISO-Strings und werden als einfacher String-Vergleich gegen `EventData.start` angewendet (kein Zeitzonen-Normalisieren — für die meisten Fälle ausreichend, bei gemischten Zeitzonen/floating-Zeiten mit Vorsicht zu genießen).
- `contacts()` filtert per Teilstring-Suche (case-insensitive) über `fn` und alle `emails[].value`.
- `get()` sucht über `uid` (+ optional `source` zur Eingrenzung) über alle Sammlungen; `null` ist ein regulärer „nichts gefunden"-Wert, kein `ApiError`.
- **Pseudonymisierende Sammlungen** (Schalter „Pseudonymisieren“): `events()`, `contacts()` und `get()` liefern Klartext, solange der Pseudonymizer ihn auflöst, sonst `{ error: "placeholder-unresolved" }` (fehlt, gesperrt) statt einer Liste mit Platzhaltern oder Lücken. Die Werkzeuge von `executeTool()` (sie gehen an ein Modell) sowie das CLI liefern die gespeicherte Form mit Platzhaltern; `plan()` und `summary`/`diff` ebenso. Einträge, die auf den Pseudonymizer warten, lassen die lesenden Werkzeuge und das CLI aus und nennen deren Zahl, die schreibenden Werkzeuge lehnen sie ab. Ein Notizpfad entfällt in den Antworten der lesenden Werkzeuge und des CLI, solange der Dateiname noch den Klarnamen trägt; die Rückfrage (`confirm`) des aufrufenden Plugins bekommt die Pfade dagegen unverändert. Das Geburtsdatum (`bday`) geht bei diesen Sammlungen auf keinem Leseweg hinaus; `ApiPlan.newRaw` trägt den gespeicherten Rohtext samt Datum, weil `execute()` ihn zum Server schreibt.
- **Deaktivierte Sammlungen werden übersprungen** (`events()`/`contacts()`/`get()`, Fix Review-Runde 3, Punkt M8): eine abgeschaltete Sammlung wird nicht mehr synchronisiert, ihr gespeicherter State kann veraltet sein — die Lese-API liefert also nur, was aus aktuell aktivierten Sammlungen stammt. Genauso lehnt `plan()` ein Ziel in einer deaktivierten Sammlung ab (`{ error: "collection-disabled" }`) — sowohl für ein bestehendes Objekt (`{ uid, source }`) als auch für ein neues (`{ new: true, collectionId }`). Genauso lehnt `plan()` ein Ziel in einer Sammlung mit Aufgaben-Profil ab (`{ error: "unsupported-kind" }`) — die Sammlung führt eine Objektsorte, für die es keine Kommandos gibt (Aufgaben).

### `collections()` (ab 0.18.0, additiv zur API 1)

`collections(): { collectionId, source, displayName, pseudonymize }[]` nennt die aktiven Kontakt-Sammlungen, auch leere. Ein neues Ziel darf zusätzlich `source` tragen (`{ new: true, collectionId, source }`), damit bei gleicher Kennung in zwei Konten die gemeinte Sammlung gewinnt. Ältere Versionen haben die Methode nicht: vor dem Aufruf prüfen.

## Kommandos / Tool-Calling

```ts
commands(): { id, kind, title, titleKey, description, descriptionKey, schema }[]
commandTools(): { name, description, parameters }[]
```

`commandTools()` (bis 0.3.2: `tools()`) baut auf `toolDefinitions()` aus der Kommando-Registry auf — `name` ersetzt Punkte durch Unterstriche (`event.set-title` → `event_set-title`, Bindestriche bleiben), `parameters` ist dasselbe Mini-JSON-Schema wie `commands()[i].schema` (flache Untermenge von JSON Schema, tool-calling-tauglich). Die Registry ist mit einem eingebauten Kommando-Satz vorbefüllt (`ensureDefaultCommands()`, `src/vendor/kit-app/calendar-notes/core/commands/registry.ts` — idempotent, läuft sowohl in `main.ts::onload()` als auch defensiv beim Bau der API selbst): alle `event.*`/`contact.*`- Kommandos plus `undo.last` (stellt den letzten Verlaufseintrag des Zielobjekts wieder her, `kind: "any"` — wirkt auf Termine UND Kontakte, `appliesTo` prüft nur, ob überhaupt ein Verlauf vorliegt).

**Sprachabhängigkeit (M5, Task 1):** `title`/`description`/`plan(...).summary` sind UI-sprachabhängig — sie folgen der aktuell eingestellten Plugin-Sprache (`settings.language`, DE/EN) und ändern sich bei einem Sprachwechsel. `commands()` liefert zusätzlich `titleKey`/`descriptionKey`, `plan(...)` intern `summaryKey`/`summaryArgs` — ein Konsument, der über Sprachwechsel hinweg STABIL vergleichen will (Logging, Caching, Diffing), verlässt sich auf `id`/die Keys, nie auf den übersetzten Text. `commands()[i].schema` bleibt bewusst UNübersetzt (Key + englischer Fallback je Feld via `descriptionKey`/`description`) — ein UI-Konsument übersetzt Formularfelder selbst. `commandTools()` übersetzt dagegen `description` UND jede Schema-Feld-`description`: Tool-Definitionen gehen direkt an ein LLM, das fertigen Text statt eines Key+Fallback-Paars braucht.

## Schreiben: `plan()` → `execute()`

```ts
plan(commandId: string, input: Record<string, unknown>, target: { uid: string; source: string } | { new: true; collectionId: string }): Promise<ApiPlan | ApiError>
execute(plan: ApiPlan): Promise<ApiExecuteResult | ApiError>
```

`plan()` schreibt NICHTS — sie prüft die Eingabe zuerst gegen `descriptor.schema` (`validateInput()` aus code-kit `validate-input`, hier über `src/vendor/kit-app/calendar-notes/core/commands/schema.ts`; ein Verstoß kommt als `{ error: "validation: <Meldungen>" }` mit englischen, stabilen Meldungen der Form `feld: text` zurück, BEVOR irgendein Ziel aufgelöst wird), löst dann das Ziel im Collection-State auf (ohne Notiz-Frontmatter, die API hat keine „aktive Notiz") und baut den `CommandContext`. `ApiPlan` ist ein serialisierbarer `CommandPlan` (Zusammenfassung, Diff, neuer Rohtext, Ziel-Etag) plus — falls der Plan eine Einladung auslöst — `inviteRoute` (`"server" | "transport" | "ics"`), damit ein Konsument VOR `execute()` weiß, ob eine E-Mail verschickt würde. `summary` ist wie bei `commands()` UI-sprachabhängig — für einen stabilen Vergleich über Sprachwechsel hinweg dient `commandId` (+ `diff`), nicht der übersetzte Text.

`execute()` führt den Plan gegen den Server aus (PUT/DELETE mit `If-Match`/`If-None-Match`) und synct das Objekt gezielt zurück. Bei Erfolg **und** einer Einladung im Plan:
- `route: "server"` — der DAV-Server verschickt selbst (RFC 6638 schedule-outbox), nichts zu tun.
- `route: "transport"` — ein registrierter `MailTransport` (s. u.) verschickt; `delivered` zeigt, ob `send()` erfolgreich war.
- `route: "ics"` — **die API öffnet nie das `.ics`-Modal**: der fertige iMIP-Text kommt im Feld `ics` zurück, der Aufrufer entscheidet selbst, was er damit tut (anzeigen, speichern, weiterreichen).

**Wann genau `"ics"` gewählt wird** (`InviteRouter.route()`, `src/vendor/kit-app/calendar-notes/obsidian/invite.ts` — async seit Fix-Runde 1, Punkt 2): der Server hat KEINEN `scheduling.outbox` **UND** entweder ist KEIN `MailTransport` registriert **ODER** kein registrierter Transport meldet über `accounts()` mindestens eine Absender-Identität. Ein Transport ohne Identitäten (z. B. mailstone ohne konfiguriertes Postfach) zählt also NICHT als „Transport verfügbar" — vorher genügte allein die Registrierung, `deliver()` scheiterte dann live mit „keine Absender-Konten". Ein werfender `accounts()`-Aufruf blockiert die Routen-Wahl ebenfalls nicht (naechster Transport bzw. Fallback `ics`). Beim Transport-Weg selbst wählt die API (anders als das UI-Modal) die ERSTE verfügbare Identität automatisch — kein Mensch da, der wählen könnte.

Fehler laufen über den `ExecuteResult`-Vertrag von `core/sync/execute.ts` (`{ ok: false, conflict: true, freshEtag? }` bei einem 412-Konflikt, `{ ok: false, conflict: false, error: ExecuteErrorCode }` sonst) — ein unerwarteter Wurf (z. B. State-Store kaputt) wird zusätzlich zu `{ error: string }` (`ApiError`).

### Beispiel: Koda (Tool-Calling, Mensch bestätigt)

```ts
const tools = cn.commandTools();        // alle 27 Kommandos als Tool-Definitionen (ins System-Prompt / Tool-Register)
// … LLM waehlt ein Tool + Argumente …
const plan = await cn.plan("event.move", { start: "2026-09-01T14:00" }, { uid, source });
if ("error" in plan) { /* melden, abbrechen */ }
// Mensch sieht plan.summary/plan.diff und bestaetigt …
const result = await cn.execute(plan);
if ("error" in result || !result.ok) { /* melden */ }
```

### Beispiel: eine Crew (`vault-crews`, unbeaufsichtigt, schema-validiert)

Ein Crew-Step, dessen `write_scope`/`allowed_actions` `calendar-notes`-Kommandos erlaubt, ruft `plan()` + `execute()` mit bereits schema-validierten Argumenten — nie mit einem freien Modell-Output ungeprüft durchgereicht.

## Mail-Transport (mailstone-Vertrag)

```ts
registerMailTransport(t: MailTransport): { ok: true } | ApiError
unregisterMailTransport(id: string): void
```

`mailstone` registriert sich bei `calendar-notes`, nicht umgekehrt — `calendar-notes` kennt keine Plugin-ID von mailstone:

```ts
const cn = app.plugins.plugins["calendar-notes"]?.api;
if (cn?.apiVersion === 1 || cn?.version === 1) cn.registerMailTransport(transport);
// beim Entladen:
cn?.unregisterMailTransport(transport.id);
```

**Vertragspflichten für den Transport (Betriebsbefund mailbox.org, 2026-08-23):** `accounts()` liefert **nur tatsächlich sendefähige Identitäten** — bei einem Postfach mit Catch-All kommen Mails an beliebige Kennungen an, *gesendet* werden kann nur von angelegten Identitäten; beobachtete Empfängeradressen gehören nicht in die Liste. `send()` muss über den **authentifizierten SMTP des Anbieters** gehen (DMARC `p=quarantine`, Ziel `p=reject`): direkter MX-Versand ist unsigniert und landet im Spam oder wird abgewiesen — eine Einladung im Spam ist schlechter als keine. calendar-notes zeigt die Absenderauswahl unverändert aus `accounts()` und verlässt sich darauf. Details: `mailstone/docs/2026-08-23-anforderungen-aus-mailbox-org-betrieb.md` § 6/§ 7.

```ts
interface MailTransport {
  id: string;
  label: string;
  accounts(): Promise<{ id: string; address: string; label: string }[]>;  // nur sendefaehige Identitaeten
  send(msg: ImipMessage): Promise<{ ok: true; messageId?: string } | { ok: false; error: string }>;
}
interface ImipMessage {                 // RFC 6047
  method: "REQUEST" | "CANCEL" | "REPLY";
  from: string;                         // Account-ID aus accounts()
  to: string[];
  subject: string;
  text: string;
  ics: string;                          // vollstaendiges VCALENDAR mit METHOD:<method>
}
```

`registerMailTransport` validiert die Form defensiv (fremder Aufrufer, kein TS-Vertrauen) — ein unvollständiges Objekt kommt als `{ error: "invalid-mail-transport" }` zurück, ohne registriert zu werden. Details/Kontext: `../mailstone/docs/2026-08-22-anforderungen-aus-calendar-notes.md`.

`MailTransport` hat GENAU EINE Deklaration (`src/vendor/kit-app/calendar-notes/core/api/types.ts`, pure) — `src/vendor/kit-app/calendar-notes/obsidian/ invite.ts` und `src/vendor/kit-app/calendar-notes/obsidian/plugin-host.ts` importieren sie von dort (Fix-Runde 1, Punkt 4; vorher trug `invite.ts` eine eigenständige Kopie, die auseinanderdriften konnte).

## Events

```ts
on(event: "synced", cb: (e: { collectionId: string; counts: {...} }) => void): () => void
on(event: "changed", cb: (e: { path: string; op: string; uid: string }) => void): () => void
```

- `synced` — einmal je Sammlungs-Ergebnis eines Sync-Laufs (Trockenlauf inklusive), mit den Zählern (`created`/`updated`/`skipped`/`archived`/`deleted`/`errors`) aus diesem Lauf.
- `changed` — je tatsächlich ausgeführtem Notiz-Plan: sowohl aus einem regulären Sync-Lauf als auch aus dem gezielten Resync nach einem Kommando (`executeCommandPlan`).
- Beide geben eine `unsubscribe()`-Funktion zurück. Es gibt keinen `off()` — abbestellen über den Rückgabewert von `on()`.
- Ein werfender Listener wird geschluckt (`src/vendor/kit-app/calendar-notes/core/sync/events.ts::createEmitter`, Fix-Runde 1, Punkt 1) — ein kaputter Callback in DEINEM Plugin stoppt weder `emit()` selbst noch (unabhängig davon nochmal abgesichert) den Sync-/Kommando-Lauf, der ihn ausgelöst hat.

## Werkzeug-Vertrag: `tools()` und `executeTool()`

Seit der Hebung auf obsidian-kit 0.60 erfüllt das API-Objekt den Kit-Vertrag `tool-provider` (`isToolProviderApi`): ein Wirt mit Agenten-Loop (koda-agent) montiert die Werkzeuge, statt sie nachzubauen.

```ts
tools(opts?: { lang?: "de" | "en" }): { name, description, parameters, writes }[]
executeTool(name, args, opts?: { lang?, confirm?(preview) }): Promise<ProviderResult>
```

Sechs Werkzeuge statt der 27 Kommandos: lesend `list_events`, `list_contacts`, `get_item`; schreibend `create_event`, `move_event`, `update_contact` (Sammelwerkzeug, `field`: `name`, `email`, `phone`, `org`, `title`, `note`, `birthday`). Das Ziel steht in den Parametern (`uid` + `source` aus einer Liste, `collectionId` für neue Termine). Jedes schreibende Werkzeug macht `plan → confirm → execute` intern und ruft `confirm` genau einmal vor dem ersten Schreiben, mit `summary`, `paths` (Obergrenze der Vault-Pfade: bei einem bestehenden Objekt alle Notizen aus dem State, bei einem neuen der Pfad, den der Resync wählt) und `outside` (CalDAV/CardDAV, Mail). Ohne `confirm` oder bei `false` endet es mit `needs-confirm`; geschrieben ist dann nichts. **Bekannte Grenze:** Bei einem neuen Objekt ist `paths` der Pfad, den der Resync nach dem PUT wählen wird (gleiches Namensverfahren, gegen den Vault zum Zeitpunkt der Vorschau). Entsteht zwischen `confirm` und Resync eine gleichnamige Notiz, wählt der Resync einen anderen Namen (Suffix), und die geschriebene Notiz liegt nicht in `paths`; eine Obergrenze dafür gibt es nicht, ohne den Resync an den vorab genannten Pfad zu binden. **Ausnahme `notePath`:** Mit `create_event` bzw. `event.create` und dem Feld `notePath` (Pfad einer vorhandenen Notiz) bindet der Plan den neuen Termin an genau diese Notiz (`claimsNote`, wie bei `todo.create`): `paths` ist dann dieser eine Pfad, und der Resync schreibt `dav_uid`, `dav_source` und `dav_etag` in diese Notiz, statt eine zweite anzulegen. Eine fehlende Notiz (`noteNotFound`) und eine Notiz, die schon eine `dav_uid` trägt (`noteAlreadyBound`, damit ein zweiter Lauf desselben Plans keinen zweiten Termin anlegt), brechen `plan()` ab. Der Hinweis „schon gebunden" liest das Frontmatter aus dem Metadaten-Cache von Obsidian; unmittelbar nach dem ersten `execute()` kann er dem Schreiben der Notiz um Augenblicke hinterherhinken.

**Erinnerungen:** `create_event` und `event.create` nehmen `alarms`, eine Liste von Abständen zum Beginn als ISO-8601-Dauer (`-P1D` ein Tag vorher, `-PT15M` 15 Minuten vorher). Jeder Eintrag wird eine `VALARM` (`ACTION:DISPLAY`, Text = Titel, `TRIGGER` = der Abstand); ein Eintrag, der keine Dauer ist, bricht `plan()` mit `alarmInvalid` ab, statt still zu verschwinden. Spätere Änderungen (`event.move`, `event.set-title`, …) lassen vorhandene `VALARM`-Blöcke unberührt. Erinnerungen eines bestehenden Termins nachträglich zu setzen oder zu ändern ist nicht Teil dieser Fassung.

**Entfernen statt Leerwert:** Ort, URL und Beschreibung eines Termins entfernen `event.clear-location`, `event.clear-url` und `event.clear-description` (ohne Eingabe); die `set`-Befehle verlangen einen Wert und lehnen einen leeren ab (wie bei den Kontakten). Die Kommandoliste wächst damit additiv, `version` bleibt `1`.

`execute(plan: ApiPlan)` bleibt unverändert neben `executeTool` bestehen (der Zwei-Schritt-Weg für Crews). `version` ist die Zahl des Kit-Vertrags (`TOOL_PROVIDER_API_VERSION`), `apiVersion` die eigene Zählung dieser API; beide sind heute `1`.

## Fehlerformat

Jede Methode ist entweder `Promise<T | ApiError>` oder gibt synchron `T | ApiError` zurück, nie eine Ausnahme. `ApiError = { error: string }`. Ausnahme: `get()` liefert zusätzlich `null` als regulären „nichts gefunden"-Wert (kein Fehler).

## Versionierung

**Zwei Felder, dieselbe Zahl, feste Bedeutung (Entscheidung 2026-10-12):** `version` ist der Kit-Vertrag (Form-Guard der Anbieter-API v1, REGISTRY „Anbieter-API v1"), `apiVersion` die plugin-eigene Zählung dieser API. Beide stehen im API-Objekt und tragen heute `1`; ein Konsument prüft eines davon (neuere Konsumenten `apiVersion`, ältere weiter `version`). `version` bleibt, damit ausgelieferte Konsumenten nicht brechen.

`version: 1` ist Teil jeder Antwort/des API-Objekts. Eine brechende Änderung (Feld entfernt/ umbenannt, Fehlerform geändert, ein Aufruf öffnet neu doch ein Modal) erhöht die Zahl; ein altes `version === 1`-Objekt bleibt für bereits ausgelieferte Plugin-Versionen unverändert erreichbar, solange `calendar-notes` beide Formen anbietet — oder die Major-Version wird angehoben und alte Konsumenten sehen `version !== 1` und behandeln die API als fehlend.

Intern kommt `apiVersion` aus `CALENDAR_NOTES_API_VERSION` (`src/vendor/kit-app/calendar-notes/core/api/types.ts`) und `version` aus `TOOL_PROVIDER_API_VERSION` (Kit) — `src/ obsidian/api.ts` setzt beide darüber, kein Literal `1` (Fix-Runde 1, Punkt 3): eine künftige Versionserhöhung ändert genau EINE Konstante.
