// vendored from obsidian-kit@0.171.1, src/apps/calendar-notes/obsidian/command-modal.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { Notice, type App } from "obsidian";
import { parseEvents, primaryEvent } from "../core/ical";
import type { ObjectSchema } from "../core/commands/schema";
import { emptyChoiceField, predeterminedInput } from "../core/commands/schema";
import type { CommandContext, CommandDescriptor } from "../core/commands/types";
import { parseContact } from "../core/ical";
import { fieldLabel } from "./field-labels";
import { tr } from "./command-i18n";
import { noteFields } from "./vault-notes";
import { describeIssue, trFieldDescription } from "../../../kit/schema-i18n";
import { t } from "../strings";
import { pickItem } from "../../../kit-obsidian/pick-note";
import { setPrivateText } from "../../../kit-obsidian/snapshot-private";
import { assertNever, nichtUnterstuetzt } from "../core/mirror/kind";
import type { SchemaFormOptions } from "../../../kit-obsidian/schema-form-modal";

/**
 * Vorbelegung eines Kommando-Formulars aus dem aktuellen Objektstand (`ctx.raw`) — nur fuer
 * Felder, die im Schema vorkommen UND deren Server-Datenmodell direkt einen passenden Wert
 * hat (Titel, Ort, Zeiten, Name, …). Felder wie „index"/„value"/„email" (Hinzufuegen/Entfernen
 * einzelner Eintraege) bleiben bewusst leer — es gibt keinen sinnvollen Ausgangswert dafuer.
 * Pure — kein Obsidian-Zugriff, damit sie ohne Modal getestet werden kann.
 */
export function initialValuesFor(descriptor: CommandDescriptor, ctx: CommandContext): Record<string, unknown> {
  const props = descriptor.schema.properties ?? {};
  const out: Record<string, unknown> = {};
  if (!("href" in ctx.target) || ctx.raw === undefined) return out;

  if (ctx.profile.kind === "event") {
    const ev = primaryEvent(parseEvents(ctx.raw));
    if (!ev) return out;
    if ("title" in props) out["title"] = ev.summary;
    if ("location" in props) out["location"] = ev.location ?? "";
    if ("url" in props) out["url"] = ev.url ?? "";
    if ("description" in props) out["description"] = ev.description ?? "";
    if ("start" in props) out["start"] = ev.start;
    if ("end" in props) out["end"] = ev.end ?? "";
    if ("allDay" in props) out["allDay"] = ev.allDay;
    if ("tzid" in props) out["tzid"] = ev.tzid ?? "";
  } else if (ctx.profile.kind === "contact") {
    const c = parseContact(ctx.raw);
    if ("fn" in props) out["fn"] = c.fn;
    if ("given" in props) out["given"] = c.n?.given ?? "";
    if ("family" in props) out["family"] = c.n?.family ?? "";
    if ("org" in props) out["org"] = (c.org ?? []).join("\n");
    if ("title" in props) out["title"] = c.title ?? "";
    if ("note" in props) out["note"] = c.note ?? "";
    if ("bday" in props) out["bday"] = c.bday ?? "";
  } else if (ctx.profile.kind === "todo") {
    nichtUnterstuetzt(ctx.profile.kind, "Kommando-Vorbelegung");
  } else {
    assertNever(ctx.profile.kind, "Kommando-Vorbelegung");
  }
  return out;
}

/** Was beim Oeffnen eines Kommandos mit dem Formular geschieht, nach den beiden Pruefungen des Kits (code-kit `validate-input`):
 *  ein Auswahlfeld OHNE Option macht das Formular unbedienbar (kein Eintrag im Dropdown, jedes Absenden scheitert an
 *  `must be one of []`) und oeffnet es deshalb nicht; steht die Eingabe schon fest (nur Auswahlfelder mit je genau einer Option, oder
 *  ein Schema ohne Felder), gibt es nichts zu fragen und das Formular bleibt zu. Bestaetigt wird weiter in der Vorschau, es geht keine
 *  Zustimmung verloren, nur ein Klick ohne Inhalt. Heute tragen alle Kommandos feste Schemas (hoechstens `partstat` mit drei Optionen),
 *  der Fall „keine Option“ tritt nur bei einem von aussen registrierten Kommando mit dynamischer Auswahl auf (`registerCommands`).
 *  Unterschied zu mailstone, begruendet: dort baut ein Kommando das Schema aus dem Kontext (Anhaenge), hier ist es fest. */
export type FormEntry = { kind: "form" } | { kind: "decided"; input: Record<string, unknown> } | { kind: "no-choices"; field: string };

export function formEntry(schema: ObjectSchema): FormEntry {
  const empty = emptyChoiceField(schema);
  if (empty !== null) return { kind: "no-choices", field: empty };
  const input = predeterminedInput(schema);
  return input === null ? { kind: "form" } : { kind: "decided", input };
}

interface ContactCandidate {
  /** Die echte Adresse; `undefined`, wenn in der Notiz ein Platzhalter steht, der sich nicht auflösen lässt. */
  email: string | undefined;
  /** Die Zeile mit echten Werten und dieselbe, wie sie in der Notiz steht. */
  shown: string;
  stored: string;
}

/** Best-effort Kontakt-Liste fuer den E-Mail-Suggester: alle Notizen mit einem Frontmatter-Feld
 *  „email" (Standard-Feldname des Standardprofils). Bewusst schlicht — ein vollstaendiger
 *  Profil-genauer Index existiert schon in `plugin-host.ts::buildAttendeeIndex` fuer die
 *  RUECK-Richtung (E-Mail → Notiz); hier geht es um die HIN-Richtung (Notiz durchsuchen).
 *  In einem pseudonymisierten Adressbuch tragen Name und Adresse der Notiz Platzhalter: gesucht und eingesetzt wird der echte Wert. */
function contactCandidates(app: App, ctx: CommandContext): ContactCandidate[] {
  const reveal = (text: string): string | undefined => (ctx.reveal ? ctx.reveal(text) : text);
  const out: ContactCandidate[] = [];
  for (const file of app.vault.getMarkdownFiles()) {
    const fm = noteFields(app, file);
    const raw: unknown = fm?.["email"];
    if (typeof raw !== "string" || raw === "") continue;
    const email = reveal(raw);
    out.push({ email, shown: `${reveal(file.basename) ?? file.basename} <${email ?? raw}>`, stored: `${file.basename} <${raw}>` });
  }
  return out;
}

/**
 * Die Optionen des Kommando-Formulars fuer den Kit-Dialog (`pickSchemaForm`, `src/obsidian/schema-form-modal.ts`): uebersetzte Namen
 * und Befunde, Vorbelegung aus dem Objektstand, Kontakt-Wahl an E-Mail-Feldern.
 */
export function commandFormOptions(app: App, descriptor: CommandDescriptor, ctx: CommandContext): SchemaFormOptions {
  const { title, description } = tr(descriptor);
  return {
    title,
    description,
    schema: descriptor.schema,
    initial: initialValuesFor(descriptor, ctx),
    cls: "calendar-notes",
    strings: { cancel: t("form.cancel"), submit: t("form.submit"), dateTimePlaceholder: t("form.placeholder.dateTime") },
    fieldName: fieldLabel,
    fieldDescription: trFieldDescription,
    describeIssue: (schema, issue) => describeIssue(schema, issue, t),
    onInvalid: () => { new Notice(t("notice.formInvalid")); },
    fieldExtra: (_key, field, setting, setValue) => {
      if (field.type !== "string" || field.format !== "email" || field.enum) return;
      setting.addButton((b) =>
        b.setButtonText(t("form.chooseContact")).onClick(() => {
          void pickItem(app, {
            items: contactCandidates(app, ctx),
            itemText: (c) => c.shown,
            // Der echte Name steht nur im Shadow Root: Obsidians Fenster-Abzug kopiert das Licht-DOM.
            renderItem: (c, el) => { setPrivateText(el.createSpan(), c.shown, c.stored); },
            placeholder: t("form.chooseContact.placeholder"),
          }).then((chosen) => {
            if (!chosen) return;
            if (chosen.email === undefined) new Notice(t("core.error.placeholderUnresolved"));
            else setValue(chosen.email);
          });
        }),
      );
    },
  };
}
