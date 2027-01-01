// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/obsidian/plugin-host.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { Notice, type App } from "obsidian";
import type { Transport } from "../core/dav/types";
import type { NoteLookup } from "../core/mirror/apply";
import type { AttendeeResolver } from "../core/mirror/fields";
import { fmKeyFor, type MappingProfile } from "../core/mirror/profile";
import { effectiveProfile, sourceOf, type Account, type PluginSettings } from "../core/settings";
import { createBusyGuard } from "../../../code-kit/busy-guard";
import type { Notifier, SyncDeps } from "../core/sync/types";
import { t } from "../strings";
import type { MailTransport } from "../core/api/types";
import { isMailTransport } from "../../../kit/calendar-notes-source";

// Form-Diagnose fuer `registerMailTransport` (`api.ts`): die API oeffnet keine UI.
export { isMailTransport };
import { adapterStateStore } from "./state-store";
import { pseudonymizeFor, restoreFor } from "../../../kit-obsidian/pseudonymizer-call";
import { accountTransport } from "./transport";
import type { SecretStore } from "../../../code-kit/secrets";
import { noteFields, quietNotes, vaultPlanExecutor, VaultNoteLookup } from "./vault-notes";

/** Registry fuer Fremd-Plugin-Mail-Transporte (mailstone-Vertrag, s. `invite.ts`).
 *  mailstone meldet sich defensiv beim Laden an/ab (Registry-Muster „fremde Plugin-API
 *  konsumieren"), calendar-notes kennt keine feste Plugin-ID. `register` validiert die
 *  Form defensiv (fremder Aufrufer, kein TS-Vertrauen) und meldet ein ungueltiges Objekt
 *  per Notice statt es kommentarlos zu verwerfen. Wird ueber Task 7 (Plugin-API v1) auch
 *  nach aussen exportiert — hier schon vollstaendig, damit main.ts/InviteRouter sie
 *  ab Task 5 nutzen koennen. */
export interface MailTransportRegistry {
  register(transport: MailTransport): void;
  unregister(id: string): void;
  list(): MailTransport[];
}

export function createMailTransportRegistry(): MailTransportRegistry {
  const transports = new Map<string, MailTransport>();
  return {
    register(transport: MailTransport): void {
      if (!isMailTransport(transport)) {
        const id = transport && typeof transport === "object" && "id" in transport ? String((transport as Record<string, unknown>)["id"]) : "?";
        new Notice(t("notice.mailTransportInvalid", id));
        return;
      }
      transports.set(transport.id, transport);
    },
    unregister(id: string): void {
      transports.delete(id);
    },
    list(): MailTransport[] {
      return [...transports.values()];
    },
  };
}

/** So viele Notizen nennt die Meldung beim Namen, der Rest steht als Zahl. */
const HAND_EDITED_SHOWN = 3;

/** `Notice` als `Notifier`: `warn` bekommt keinen eigenen Obsidian-Kanal, zeigt sich also
 *  ebenfalls als Notice (mit "Warnung:"-Präfix, damit sie sich von `info` unterscheidet). */
function noticeNotifier(): Notifier {
  return {
    info(msg: string): void {
      new Notice(msg);
    },
    warn(msg: string): void {
      new Notice(`⚠ ${msg}`);
    },
    handEdited(places): void {
      new Notice(handEditedText(places), 10000);
    },
    handPlain(places): void {
      new Notice(handPlacesText("notice.handPlain", places), 10000);
    },
    waiting(count: number): void {
      new Notice(t("notice.waiting", count));
    },
  };
}

export const handEditedText = (places: { path: string; keys: string[] }[]): string => handPlacesText("notice.handEdited", places);

/** Die ersten Notizen mit Feldnamen, der Rest als Zahl; nie ein Wert. */
function handPlacesText(key: "notice.handEdited" | "notice.handPlain", places: { path: string; keys: string[] }[]): string {
  const shown = places.slice(0, HAND_EDITED_SHOWN).map((p) => t("preview.handEdited.item", p.path.split("/").pop()!.replace(/\.md$/, ""), p.keys.join(", ")));
  const more = places.length > shown.length ? ` ${t("preview.handEdited.more", places.length - shown.length)}` : "";
  return t(key, places.length, `${shown.join("; ")}${more}`);
}

/** Baut den E-Mail→Notiz-Index ueber ALLE Sammlungen, deren effektives Profil `kind: "contact"`
 *  ist: Frontmatter-Feld = `fmKeyFor(profile, "email")`, Wert (kleingeschrieben) → Pfad + Anzeige
 *  (Dateiname ohne Extension). Wird lazy je Lauf gebaut (`resolveAttendee` in `SyncDeps` ist
 *  selbst eine Funktion, die den Resolver erst bei Bedarf liefert). */
export function buildAttendeeIndex(app: App, settings: PluginSettings): AttendeeResolver | undefined {
  const contactProfiles = new Map<string, MappingProfile>();
  for (const c of settings.collections) {
    const p = settings.profiles.find((p) => p.id === c.profileId);
    if (p && p.kind === "contact") contactProfiles.set(p.id, c.folderOverride ? { ...p, folder: c.folderOverride } : p);
  }
  if (contactProfiles.size === 0) return undefined;

  const byEmail = new Map<string, { path: string; display: string }>();
  for (const profile of contactProfiles.values()) {
    const emailKey = fmKeyFor(profile, "email");
    if (!emailKey) continue;
    for (const file of app.vault.getMarkdownFiles()) {
      const fm = noteFields(app, file);
      const raw: unknown = fm?.[emailKey];
      const email = typeof raw === "string" ? raw : undefined;
      if (!email) continue;
      byEmail.set(email.toLowerCase(), { path: file.path, display: file.basename });
    }
  }
  if (byEmail.size === 0) return undefined;
  return (email: string) => byEmail.get(email.toLowerCase());
}

/** Sammelt die bereits bekannten Notiz-Pfade einer Sammlung aus ihrem gespeicherten Zustand —
 *  fuer `VaultNoteLookup.prime()`, damit auch handbearbeitete Notizen ohne (mehr) passendes
 *  Frontmatter geladen werden, statt beim Abgleich stillschweigend als fehlend zu gelten. */
async function statePathsFor(app: App, source: string, pluginDir: string): Promise<string[]> {
  const stateStore = adapterStateStore(app.vault.adapter, pluginDir);
  const state = await stateStore.load(source);
  const paths: string[] = [];
  for (const obj of Object.values(state.objects)) {
    for (const note of Object.values(obj.notes)) paths.push(note.path);
  }
  return paths;
}

/** Baut die konkreten `SyncDeps` fuer den `SyncService` aus `App` + Plugin-Zustand.
 *  `settings`/`saveSettings` sind Closures ueber den Plugin-Host, damit der Service immer
 *  den aktuellen Stand sieht (kein veraltetes Capture beim Konstruktor-Aufruf). */
export function buildSyncDeps(app: App, pluginDir: string, secrets: SecretStore, host: { settings(): PluginSettings; saveSettings(s: PluginSettings): Promise<void>; allowedHosts(account: Account): string[] }): SyncDeps {
  const stateStore = adapterStateStore(app.vault.adapter, pluginDir);
  const executor = vaultPlanExecutor(app);
  const notify = noticeNotifier();

  return {
    settings: () => host.settings(),
    saveSettings: (s) => host.saveSettings(s),
    secrets,
    stateStore,
    busy: createBusyGuard(),
    transportFor(account: Account, password: string): Transport {
      return accountTransport({ ...account, hosts: host.allowedHosts(account) }, password, { timeoutMs: host.settings().sync.requestTimeoutMs });
    },
    async lookupFor(profile, extraPaths): Promise<NoteLookup> {
      const lookup = new VaultNoteLookup(app, profile);
      const settings = host.settings();
      // Sammlungen, deren EFFEKTIVES Profil (inkl. Ordner-Override) genau dieses `profile` ist —
      // der SyncService uebergibt hier `effectiveProfile(settings, col)`, s. core/sync/service.ts.
      const cols = settings.collections.filter((c) => {
        const ep = effectiveProfile(settings, c);
        return ep?.id === profile.id && ep.folder === profile.folder;
      });
      const pathLists = await Promise.all(cols.map((c) => statePathsFor(app, sourceOf(c), pluginDir)));
      await lookup.prime([...pathLists.flat(), ...(extraPaths ?? [])]);
      return lookup;
    },
    executor,
    async quietNotes(profile) {
      const paths = await Promise.all(host.settings().collections.map((c) => statePathsFor(app, sourceOf(c), pluginDir)));
      return quietNotes(app, profile, paths.flat());
    },
    notify,
    now: () => new Date(),
    resolveAttendee: () => buildAttendeeIndex(app, host.settings()),
    // Der Schalter einer Sammlung entscheidet im Kit-Aufruf, was ohne bereites Plugin gilt (in „Verlangt“ nie Klartext).
    protectPort: (mode) => (req) => pseudonymizeFor(app, mode, req),
    restorePort: (mode) => (text) => {
      const r = restoreFor(app, mode, text, "calendar-notes");
      return r.kind === "release" ? { kind: "release", text: r.text } : { kind: "hold", reason: r.reason, unknown: r.unknown, message: r.message };
    },
  };
}
