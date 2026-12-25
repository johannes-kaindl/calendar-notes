// vendored from obsidian-kit@0.171.1, src/apps/calendar-notes/obsidian/api.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { App } from "obsidian";
import { collectContacts, collectEvents, findByUid, type CollectionStateEntry } from "../core/api/read";
import {
  CALENDAR_NOTES_API_VERSION,
  type ApiContact,
  type ApiError,
  type ApiEvent,
  type ApiExecuteResult,
  type ApiPlan,
  type ApiTargetRef,
  type CalendarNotesApi,
  type ContactsQuery,
  type EventsQuery,
} from "../core/api/types";
import { createToolProvider, type Withheld, type WithheldQuery } from "../core/api/tool-provider";
import { TOOL_PROVIDER_API_VERSION } from "../../../kit/tool-provider";
import { parseEvents, primaryEvent } from "../core/ical";
import { parseContact, type ContactData, type EventData } from "../core/ical";
import { contactValues, eventValues } from "../core/mirror/fields";
import { noteFolder } from "../core/mirror/folder";
import { noteBasename, notePath } from "../core/mirror/filename";
import { buildImip } from "../core/commands/imip";
import { ensureDefaultCommands, commandRegistry, findCommand } from "../core/commands/registry";
import { validateInput } from "../core/commands/schema";
import type { CommandContext, CommandPlan, CommandTarget } from "../core/commands/types";
import { resolveHref } from "../core/dav/url";
import { effectiveProfile, sourceOf, type Account, type PluginSettings } from "../core/settings";
import { executeCommandPlan, releaseInvite, revealRaw } from "../core/sync/execute";
import type { SyncEvents } from "../core/sync/events";
import { pathNames } from "../core/mirror/filename";
import { readBefore } from "../core/sync/filter";
import type { ObjectState } from "../core/state/collection-state";
import type { SyncDeps } from "../core/sync/types";
import { buildCommandContext } from "./command-context";
import { tr, trPlan } from "./command-i18n";
import { trSchema } from "../../../kit/schema-i18n";
import { isMailTransport, type MailTransportRegistry } from "./plugin-host";
import { imipLabels, type InviteRouter } from "./invite";
import { errorMessage } from "../../../code-kit/error-message";

/** Was `createPluginApi` braucht — main.ts baut das aus den bereits vorhandenen
 *  Plugin-Feldern (`deps`, `inviteRouter`, `mailTransports`) zusammen, s. `src/main.ts`. */
export interface PluginApiHost {
  app: App;
  deps: SyncDeps;
  inviteRouter: InviteRouter;
  mailTransports: MailTransportRegistry;
  /** `events`/`contacts`/`get` liefern die gespeicherte Form (Platzhalter statt Klartext), wie die Werkzeuge für ein Modell. Für das CLI, dessen Antworten ein Agent liest. */
  stored?: boolean;
}

function toErrorMessage(e: unknown): string {
  return errorMessage(e);
}

/** Fix M8 (Review-Runde 3): ueberspringt DEAKTIVIERTE Sammlungen — deren State wird seit dem
 *  Deaktivieren nicht mehr synchronisiert und kann veraltet sein; `events()`/`contacts()`/
 *  `get()` sollen keinen stillen, potenziell stalen Stand ausliefern. Dokumentiert in
 *  `docs/API.md`. */
async function loadStates(deps: SyncDeps, settings: PluginSettings): Promise<CollectionStateEntry[]> {
  const entries: CollectionStateEntry[] = [];
  for (const collection of settings.collections) {
    if (!collection.enabled) continue;
    const state = await deps.stateStore.load(sourceOf(collection));
    entries.push({ collection, state });
  }
  return entries;
}

/** Setzt im gespeicherten Rohtext der gesuchten Objekte die Platzhalter zurück (dieselbe Regel wie vor dem Senden an den Server). Bleibt einer unauflösbar (Plugin fehlt, gesperrt),
 *  wird nichts geliefert: eine Liste mit Platzhaltern oder mit Lücken sähe für den Aufrufer wie der Bestand aus. */
function revealStates(deps: SyncDeps, settings: PluginSettings, entries: CollectionStateEntry[], wants: (kind: "event" | "contact", uid: string, collectionId: string) => boolean): CollectionStateEntry[] | ApiError {
  const out: CollectionStateEntry[] = [];
  for (const entry of entries) {
    const kind = effectiveProfile(settings, entry.collection)?.kind;
    if (kind !== "event" && kind !== "contact") { out.push(entry); continue; }
    const objects = { ...entry.state.objects };
    for (const [hp, obj] of Object.entries(objects)) {
      if (!wants(kind, obj.uid, entry.collection.id)) continue;
      const released = revealRaw(deps, entry.collection, obj.raw);
      if (!released.ok) return { error: "placeholder-unresolved" };
      objects[hp] = { ...obj, raw: released.text };
    }
    out.push({ collection: entry.collection, state: { ...entry.state, objects } });
  }
  return out;
}

const isWithheld = ({ collection, state }: CollectionStateEntry, o: ObjectState): boolean =>
  (collection.pseudonymize ?? "off") !== "off" && (o.unprotected === true || readBefore(state, collection.pseudonymize ?? "off", o));

/** Wie viele Einträge die gespeicherte Form auslässt. Nur Zahlen: kein Name geht hinaus, und nach Namen lässt sich damit nicht suchen. */
export async function countWithheld(deps: SyncDeps, q: WithheldQuery): Promise<Withheld> {
  const settings = deps.settings();
  const states = (await loadStates(deps, settings)).filter((e) => q.source === undefined || sourceOf(e.collection) === q.source);
  const unseen = states.filter((e) => (e.collection.pseudonymize ?? "off") !== "off" && (q.collectionId === undefined || e.collection.id === q.collectionId) && (q.kind === undefined || effectiveProfile(settings, e.collection)?.kind === q.kind))
    .reduce((n, e) => n + (e.state.lastRun?.counts.unseen ?? 0), 0);
  const entries = states.map((e) => ({ ...e, state: { ...e.state, objects: Object.fromEntries(Object.entries(e.state.objects).filter(([, o]) => isWithheld(e, o) && (q.uid === undefined || o.uid === q.uid))) } }));
  const { uid: _u, source: _s, kind, ...rest } = q;
  return { unseen, known: (kind === "contact" ? 0 : collectEvents(settings, entries, rest).length) + (kind === "event" ? 0 : collectContacts(settings, entries, rest.collectionId === undefined ? {} : { collectionId: rest.collectionId }).length) };
}

/** Gespeicherte Form (Werkzeuge, CLI): in einer pseudonymisierenden Sammlung fehlt, was sich nicht schützen ließ (`unprotected`) und, bis zum ersten Abgleich nach einem Update, was eine frühere Fassung aufgenommen hat (`readBefore`).
 *  Trägt eine Notiz den Klarnamen noch im Dateinamen, kommt der Eintrag ohne ihren Pfad. */
function withoutUnprotected(settings: PluginSettings, entry: CollectionStateEntry): CollectionStateEntry {
  if ((entry.collection.pseudonymize ?? "off") === "off") return entry;
  const profile = effectiveProfile(settings, entry.collection);
  const objects = Object.fromEntries(Object.entries(entry.state.objects).filter(([, o]) => !isWithheld(entry, o))
    .map(([hp, o]) => [hp, Object.values(o.notes).some((n) => pathNames(n.path, o.raw, profile)) ? { ...o, notes: {} } : o]));
  return { collection: entry.collection, state: { ...entry.state, objects } };
}

/**
 * Baut die Plugin-API v1 (`app.plugins.plugins["calendar-notes"].api`, Task 7, Spec §5b)
 * nach dem Anbieter-Muster `vault-rag/src/plugin_api.ts`: duenner Adapter ueber vorhandene
 * `core/**`-Funktionen und die bereits verdrahteten Obsidian-Objekte (`deps`, `inviteRouter`,
 * `mailTransports`) — kein eigener Zustand, jeder Aufruf liest frisch. Die API oeffnet NIE
 * ein Modal (Bestaetigung liegt beim Aufrufer) und jede Methode faengt selbst: ein
 * Fremdplugin bekommt `{ error }` zurueck statt eines Wurfs mitten in seinem eigenen Lauf.
 */
export function createPluginApi(host: PluginApiHost): CalendarNotesApi {
  const { app, deps, inviteRouter, mailTransports } = host;
  // Fix-Runde 1, Punkt 0: defensiv HIER ebenfalls aufrufen (idempotent) — `main.ts` ruft es
  // schon vor `createPluginApi(...)` auf, aber die API soll auch funktionieren, wenn sie
  // (z. B. in einem Test) ohne diesen Aufruf konstruiert wird. Kein Risiko fuer bereits von
  // main.ts oder einem Test registrierte Deskriptoren — `ensureDefaultCommands()` ergaenzt
  // nur, was unter derselben id noch fehlt.
  ensureDefaultCommands();

  async function accountFor(collectionSource: string): Promise<{ account: Account; settings: PluginSettings } | undefined> {
    const settings = deps.settings();
    const collection = settings.collections.find((c) => sourceOf(c) === collectionSource);
    if (!collection) return undefined;
    const account = settings.accounts.find((a) => a.id === collection.accountId);
    return account ? { account, settings } : undefined;
  }

  async function resolveCreateTarget(collectionId: string, source?: string): Promise<{ ctx: CommandContext } | ApiError> {
    const settings = deps.settings();
    const collection = settings.collections.find((c) => c.id === collectionId && (source === undefined || sourceOf(c) === source));
    if (!collection) return { error: "collection-not-found" };
    // Fix M8 (Review-Runde 3): eine deaktivierte Sammlung ist fuer Schreibvorgaenge kein
    // gueltiges Ziel — s. `loadStates()` oben (Lesen) und `docs/API.md`.
    if (!collection.enabled) return { error: "collection-disabled" };
    const profile = effectiveProfile(settings, collection);
    const account = settings.accounts.find((a) => a.id === collection.accountId);
    if (!profile || !account) return { error: "profile-not-found" };
    // Aufgaben sind in M6a kein Kommando-Ziel (Spec § 11: keine Auslieferung ueber API v1).
    // `ApiError` ist `{ error: string }` und damit offen — ein neuer Code bricht keinen Vertrag,
    // waehrend ein vorhandener ("profile-not-found") eine Falschaussage waere, die ein Konsument
    // nicht debuggen kann.
    if (profile.kind === "todo") return { error: "unsupported-kind" };
    const target: CommandTarget = { kind: profile.kind, source: sourceOf(collection), new: true };
    const ctx = buildCommandContext({ app, deps, settings, now: deps.now(), profile, collection, account, target });
    return { ctx };
  }

  async function resolveExistingTarget(uid: string, source: string): Promise<{ ctx: CommandContext } | ApiError> {
    const settings = deps.settings();
    const collection = settings.collections.find((c) => sourceOf(c) === source);
    if (!collection) return { error: "collection-not-found" };
    if (!collection.enabled) return { error: "collection-disabled" };
    const profile = effectiveProfile(settings, collection);
    const account = settings.accounts.find((a) => a.id === collection.accountId);
    if (!profile || !account) return { error: "profile-not-found" };
    // Aufgaben sind in M6a kein Kommando-Ziel (Spec § 11: keine Auslieferung ueber API v1).
    // `ApiError` ist `{ error: string }` und damit offen — ein neuer Code bricht keinen Vertrag,
    // waehrend ein vorhandener ("profile-not-found") eine Falschaussage waere, die ein Konsument
    // nicht debuggen kann.
    if (profile.kind === "todo") return { error: "unsupported-kind" };
    const state = await deps.stateStore.load(source);
    const entry = Object.entries(state.objects).find(([, o]) => o.uid === uid);
    if (!entry) return { error: "target-not-found" };
    const [hp, obj] = entry;
    const href = resolveHref(collection.href, hp);
    const target: CommandTarget = { kind: profile.kind, source, href, uid: obj.uid };
    const ctx = buildCommandContext({ app, deps, settings, now: deps.now(), profile, collection, account, target, raw: obj.raw, etag: obj.etag, history: obj.history });
    return { ctx };
  }

  /** Liefert, was mit einer Einladung geschah — NIE ueber `InviteRouter.deliver` (das
   *  oeffnet bei mehreren Absender-Identitaeten ein Auswahl-Modal bzw. beim `ics`-Weg das
   *  Text-Modal). Beim Transport-Weg wird die erste verfuegbare Absender-Identitaet
   *  genommen (kein Mensch da, der waehlen koennte); ohne Identitaet oder ohne
   *  registrierten Transport faellt die API auf den `ics`-Weg zurueck (fertiger Text statt
   *  eines Modals). */
  async function deliverInvite(stored: CommandPlan, account: Account): Promise<ApiExecuteResult["invite"]> {
    if (!stored.invite) return undefined;
    // M3 (Review-Runde 3): den von route() TATSAECHLICH gewaehlten Transport nutzen statt
    // `mailTransports.list()[0]` — bei mehreren registrierten Transporten waere das ein
    // anderer, falls der erste keine Identitaeten hat (den haette route() gar nicht gewaehlt).
    const { route, transport } = await inviteRouter.route(account, stored);
    const now = deps.now();
    if (route === "server") return { route };
    const collection = deps.settings().collections.find((c) => sourceOf(c) === stored.target.source);
    const plan = releaseInvite(deps, collection, stored);
    if (!plan?.invite) return { route, delivered: false };
    if (route === "transport") {
      if (transport) {
        const identities = await transport.accounts();
        const sender = identities[0];
        if (sender) {
          const msg = buildImip(plan, plan.invite.method, sender.id, { now, labels: imipLabels() });
          const res = await transport.send(msg);
          return { route, delivered: res.ok };
        }
      }
      const msg = buildImip(plan, plan.invite.method, account.id, { now, labels: imipLabels() });
      return { route: "ics", ics: msg.ics };
    }
    const msg = buildImip(plan, plan.invite.method, account.id, { now, labels: imipLabels() });
    return { route: "ics", ics: msg.ics };
  }

  /** Eine EINZELNE Implementierung fuer beide `CalendarNotesApi.on`-Ueberladungen
   *  (`synced`/`changed` haben unterschiedliche, unverwandte Payload-Typen) — TS prueft
   *  Funktions-EXPRESSIONS gegen ueberladene Ziel-Call-Signaturen strikt kontravariant je
   *  Signatur (anders als methoden-syntaktische Interface-Glieder untereinander), das
   *  scheitert hier zwangslaeufig. Der Cast am Rueckgabe-Ort ist deshalb der akkurate Weg,
   *  keine `any`-Flucht: die Fallunterscheidung selbst bleibt vollstaendig typgeprueft. */
  function on(event: "synced" | "changed", cb: (e: SyncEvents["synced"] | SyncEvents["changed"]) => void): () => void {
    if (!deps.events) return () => {};
    if (event === "synced") return deps.events.on("synced", cb);
    return deps.events.on("changed", cb);
  }

  /** Obergrenze der Vault-Pfade, die ein Plan beim Ausfuehren beschreibt (der Resync nach dem PUT schreibt
   *  die Notiz): bestehendes Objekt = alle Notizen aus dem State; neues Objekt = der Pfad, den der Resync
   *  mit demselben Namensverfahren waehlt (`freePath`) — gegen den Vault von JETZT. Ein Konflikt zwischen
   *  Vorschau und Ausfuehren ist nur bei einer gleichzeitig angelegten Notiz gleichen Namens denkbar. */
  async function previewPaths(plan: ApiPlan, targetRef: ApiTargetRef): Promise<string[]> {
    const settings = deps.settings();
    if (!("new" in targetRef)) {
      const state = await deps.stateStore.load(targetRef.source);
      const obj = Object.values(state.objects).find((o) => o.uid === targetRef.uid);
      return obj ? Object.values(obj.notes).map((n) => n.path) : [];
    }
    // An eine vorhandene Notiz gebunden: der Resync schreibt genau diese, nicht den Namen, den er sonst wuerde.
    if (plan.claimsNote) return [plan.claimsNote.path];
    const collection = settings.collections.find((c) => c.id === targetRef.collectionId && (targetRef.source === undefined || sourceOf(c) === targetRef.source));
    const profile = collection ? effectiveProfile(settings, collection) : undefined;
    if (!profile) return [];
    const data = profile.kind === "contact" ? parseContact(plan.newRaw) : profile.kind === "event" ? primaryEvent(parseEvents(plan.newRaw)) : undefined;
    if (!data) return [];
    const base = noteBasename(profile, data);
    // Derselbe Ordner, den der Resync wählt (Platzhalter, Status).
    const values = profile.kind === "event" ? eventValues(data as EventData) : contactValues(data as ContactData);
    const target = { ...profile, folder: noteFolder(profile, data, values) };
    for (let n = 1; n < 100; n++) {
      const path = notePath(target, base, n === 1 ? undefined : n);
      // `getAbstractFileByPath`: Belegungsprobe, auch ein Ordner belegt den Namen (`getFileByPath` sähe ihn nicht).
      if (!app.vault.getAbstractFileByPath(path)) return [path];
    }
    return [notePath(target, base)];
  }

  // Der Werkzeug-Vertrag sitzt AUF den Methoden dieser API (events/contacts/get/plan/execute) — er wird
  // nach dem Objekt gebaut und von `tools`/`executeTool` nur durchgereicht.
  let provider!: ReturnType<typeof createToolProvider>;

  // Die öffentliche API liefert Klartext (`reveal`); die Werkzeuge für ein Modell (`executeTool`) bekommen die gespeicherte Form mit Platzhaltern, sonst
  // ginge der Klartext an das Modell, vor dem die Sammlung schützt.
  async function readWith<T>(reveal: boolean, wants: (kind: "event" | "contact", uid: string, collectionId: string) => boolean, collect: (s: PluginSettings, e: CollectionStateEntry[]) => T): Promise<T | ApiError> {
    try {
      const settings = deps.settings();
      const entries = await loadStates(deps, settings);
      const shown = reveal ? revealStates(deps, settings, entries, wants) : entries.map((entry) => withoutUnprotected(settings, entry));
      return "error" in shown ? shown : collect(settings, shown);
    } catch (e) {
      return { error: toErrorMessage(e) };
    }
  }
  const readEvents = (q: EventsQuery | undefined, reveal: boolean): Promise<ApiEvent[] | ApiError> =>
    readWith(reveal, (kind, _uid, id) => kind === "event" && (!q?.collectionId || q.collectionId === id), (s, e) => collectEvents(s, e, q));
  const readContacts = (q: ContactsQuery | undefined, reveal: boolean): Promise<ApiContact[] | ApiError> =>
    readWith(reveal, (kind, _uid, id) => kind === "contact" && (!q?.collectionId || q.collectionId === id), (s, e) => collectContacts(s, e, q));
  const readOne = (ref: { uid: string; source?: string }, reveal: boolean): Promise<ApiEvent | ApiContact | null | ApiError> =>
    readWith(reveal, (_kind, uid) => uid === ref.uid, (s, e) => findByUid(s, e, ref));

  const api: CalendarNotesApi = {
    version: TOOL_PROVIDER_API_VERSION,
    apiVersion: CALENDAR_NOTES_API_VERSION,

    events: (q?: EventsQuery) => readEvents(q, !host.stored),
    contacts: (q?: ContactsQuery) => readContacts(q, !host.stored),
    get: (ref: { uid: string; source?: string }) => readOne(ref, !host.stored),

    collections() {
      const settings = deps.settings();
      return settings.collections
        .filter((c) => c.enabled && effectiveProfile(settings, c)?.kind === "contact")
        .map((c) => ({ collectionId: c.id, source: sourceOf(c), displayName: c.displayName, pseudonymize: c.pseudonymize ?? "off" }));
    },

    commands() {
      // title/description UEBERSETZT (aktuelle UI-Sprache); titleKey/descriptionKey daneben
      // fuer Konsumenten, die Stabilitaet statt Sprache brauchen. `schema` bleibt UNuebersetzt
      // (Key + englischer Fallback je Feld) — s. Kommentar bei `ApiCommandDescriptor`,
      // `src/core/api/types.ts`.
      return commandRegistry().map((c) => {
        const { title, description } = tr(c);
        return { id: c.id, kind: c.kind, title, titleKey: c.titleKey, description, descriptionKey: c.descriptionKey, schema: c.schema };
      });
    },

    tools: (opts) => provider.tools(opts),
    executeTool: (name, args, opts) => provider.executeTool(name, args, opts),

    commandTools() {
      // Anders als commands(): description UND jede Schema-Feld-description UEBERSETZT
      // (aktuelle UI-Sprache) — Tool-Definitionen gehen direkt an ein LLM, kein Konsument, der
      // selbst nachuebersetzen koennte. Name/Aufbau bleiben wie `toolDefinitions()`
      // (`src/core/commands/registry.ts`), nur mit uebersetztem title/description/schema.
      return commandRegistry().map((c) => {
        const { title, description } = tr(c);
        return { name: c.id.replace(/\./g, "_"), description: `${title} — ${description}`, parameters: trSchema(c.schema) };
      });
    },

    async plan(commandId: string, input: Record<string, unknown>, targetRef: ApiTargetRef): Promise<ApiPlan | ApiError> {
      try {
        const descriptor = findCommand(commandId);
        if (!descriptor) return { error: "command-not-found" };
        // Fix-Runde 1, Punkt 5: Eingabe VOR der Zielaufloesung gegen das Kommando-Schema
        // pruefen — ein Fremdplugin/LLM-Tool-Call bekommt eine praezise Fehlermeldung statt
        // eines Wurfs mitten in `descriptor.plan()` oder eines stillschweigend falsch
        // interpretierten Feldes.
        const validation = validateInput(descriptor.schema, input);
        if (!validation.ok) return { error: `validation: ${validation.errors.join("; ")}` };
        const isCreate = "new" in targetRef;
        const resolved = isCreate ? await resolveCreateTarget(targetRef.collectionId, targetRef.source) : await resolveExistingTarget(targetRef.uid, targetRef.source);
        if ("error" in resolved) return resolved;
        const { ctx } = resolved;
        if (!descriptor.appliesTo(ctx)) return { error: "command-not-applicable" };
        let plan: CommandPlan;
        try {
          plan = descriptor.plan(input, ctx);
        } catch (e) {
          return { error: toErrorMessage(e) };
        }
        const inviteRoute = plan.invite ? (await inviteRouter.route(ctx.account, plan)).route : undefined;
        // summary UEBERSETZT (aktuelle UI-Sprache) — s. `CommandPlan.summaryKey` Kommentar,
        // `src/core/commands/types.ts`.
        // Pseudonymisierende Sammlung: die Feldliste nennt das gespeicherte Geburtsdatum nicht (`newRaw` trägt es weiter, sonst löschte `execute` es beim Anbieter).
        const hidden = (deps.settings().collections.find((c) => sourceOf(c) === plan.target.source)?.pseudonymize ?? "off") !== "off";
        const diff = hidden ? plan.diff.filter((d) => d.field !== "bday") : plan.diff;
        return { ...plan, diff, summary: trPlan(plan), ...(inviteRoute ? { inviteRoute } : {}) };
      } catch (e) {
        return { error: toErrorMessage(e) };
      }
    },

    async execute(plan: ApiPlan): Promise<ApiExecuteResult | ApiError> {
      try {
        const settings = deps.settings();
        const result = await executeCommandPlan(deps, settings, plan);
        if (result.ok && plan.invite) {
          const resolved = await accountFor(plan.target.source);
          const invite = resolved ? await deliverInvite(plan, resolved.account) : undefined;
          if (invite) return { ...result, invite };
        }
        return result;
      } catch (e) {
        return { error: toErrorMessage(e) };
      }
    },

    registerMailTransport(t) {
      if (!isMailTransport(t)) return { error: "invalid-mail-transport" };
      mailTransports.register(t);
      return { ok: true };
    },

    unregisterMailTransport(id: string): void {
      mailTransports.unregister(id);
    },

    on: on as CalendarNotesApi["on"],
  };
  provider = createToolProvider({
    events: (q) => readEvents(q, false),
    contacts: (q) => readContacts(q, false),
    get: (ref) => readOne(ref, false),
    withheld: (q) => countWithheld(deps, q),
    plan: (id, input, target) => api.plan(id, input, target),
    execute: (plan) => api.execute(plan),
    previewPaths,
  });
  return api;
}
