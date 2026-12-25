// vendored from obsidian-kit@0.171.1, src/apps/calendar-notes/obsidian/invite.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { Notice, type App } from "obsidian";
import { buildImip, type ImipLabels } from "../core/commands/imip";
import type { MailTransport } from "../core/api/types";
import type { CommandPlan } from "../core/commands/types";
import type { Account } from "../core/settings";
import { t } from "../strings";
import { firstFreeName } from "../../../code-kit/filename-policy";
import { joinVaultPath, vaultDirname } from "../../../kit/vault-path";
import { pickItem } from "../../../kit-obsidian/pick-note";
import { showText } from "../../../kit-obsidian/show-text";
import { describeError } from "./error-i18n";
import { createExclusive } from "../../../kit-obsidian/path-reservation";

/** Fix-Runde 1, Punkt 4: EINE Deklaration statt zweier — vorher trug `invite.ts` eine
 *  eigenstaendige Kopie neben `src/core/api/types.ts` (dort aus `check:pure`-Gruenden noetig,
 *  hier war sie es nicht: `src/obsidian/**` darf Obsidian UND core importieren, nur core darf
 *  nicht obsidian importieren). Re-Export, damit bestehende `from "./invite"`-Importe
 *  (`command-flow.ts`, `plugin-host.ts`, Tests) unveraendert bleiben. */
export type { MailTransport };

export type InviteRoute = "server" | "transport" | "ics";

/** Rueckgabe von `InviteRouter.route()` — traegt bei `route: "transport"` den TATSAECHLICH
 *  gewaehlten Transport mit (Fix M3, Review-Runde 3): vorher gaben Aufrufer (`deliver()`,
 *  `api.ts`) die Route-Entscheidung nur als String zurueck und griffen dann selbst wieder auf
 *  `transports()[0]` zu — bei mehreren registrierten Transporten, von denen der erste KEINE
 *  Identitaeten hat, waere das ein ANDERER Transport gewesen als der, den `route()` tatsaechlich
 *  fuer identitaetsfaehig befunden hat. */
export interface RouteResult {
  route: InviteRoute;
  transport?: MailTransport;
}

/** Uebersetzte Labels fuer `buildImip` (core bleibt i18n-frei, s. `imip.ts`). Exportiert,
 *  weil `src/obsidian/api.ts` (Task 7) denselben iMIP-Bau fuer den `ics`-Rueckgabe-Fall
 *  braucht, ohne das `.ics`-Modal zu oeffnen. */
export function imipLabels(): ImipLabels {
  return {
    invitation: t("invite.label.invitation"),
    cancellation: t("invite.label.cancellation"),
    title: t("invite.label.title"),
    time: t("invite.label.time"),
    location: t("invite.label.location"),
    description: t("invite.label.description"),
  };
}

interface SenderIdentity {
  id: string;
  address: string;
  label: string;
}

/** Letzter Weg, wenn weder der Server (RFC 6638 schedule-outbox) noch ein registrierter
 *  Mail-Transport verfuegbar ist: die fertige iMIP-`.ics` zum manuellen Verschicken (Kit `showText`). */
function showInviteIcs(app: App, ics: string, uid: string, notePath: string | undefined, noVaultFile: boolean): void {
  void showText(app, {
    title: t("invite.icsTitle"),
    text: ics,
    rows: 16,
    copyLabel: t("invite.copy"),
    copiedMessage: t("notice.copied"),
    closeLabel: t("preview.close"),
    // Eine pseudonymisierende Sammlung legt keine Klartext-Datei im Vault ab: der Text bleibt zum Kopieren.
    actions: noVaultFile ? [] : [{ label: t("invite.saveToVault"), cta: true, onClick: () => saveInvite(app, ics, uid, notePath) }],
  });
}

/** `false` haelt den Dialog offen (Schreiben gescheitert, der Text bleibt zum Kopieren stehen). */
async function saveInvite(app: App, ics: string, uid: string, notePath: string | undefined): Promise<boolean> {
  const folder = notePath ? vaultDirname(notePath) : "";
  const path = firstFreeName(
    joinVaultPath(folder, `${t("invite.filePrefix")}-${uid}.ics`), "file",
    // `getAbstractFileByPath`: Belegungsprobe, auch ein Ordner belegt den Namen (`getFileByPath` sähe ihn nicht).
    (candidate) => Boolean(app.vault.getAbstractFileByPath(candidate)), { style: "dash" },
  );
  try {
    // `createExclusive`: ein zweiter Klick waehlt sonst denselben freien Namen und ueberschreibt still.
    if (!(await createExclusive(app, path, ics))) throw new Error(`${path} already exists`);
    new Notice(t("invite.saved", path));
    return true;
  } catch (e) {
    new Notice(t("notice.unexpected", t("op.saveInvite"), describeError(e)));
    return false;
  }
}

export interface DeliverOpts {
  now: Date;
  /** Pfad der Zielnotiz — bestimmt den Ordner der `.ics`-Datei im `ics`-Fallback (sonst Vault-Root). */
  notePath?: string;
  /** Pseudonymisierende Sammlung: im `ics`-Fallback keine Datei im Vault anbieten (sie trüge den Klartext). */
  noVaultFile?: boolean;
}

/**
 * Waehlt den Einladungs-Weg (RFC 6638-Server → registrierter Mail-Transport → manuelle
 * `.ics`) und fuehrt ihn aus. `transports` ist eine Closure statt einer festen Liste, damit
 * immer der aktuelle Registrierungsstand gesehen wird (mailstone kann sich jederzeit
 * an-/abmelden, s. `plugin-host.ts`).
 */
export class InviteRouter {
  constructor(private readonly transports: () => MailTransport[], private readonly app: App) {}

  /** Async (Fix-Runde 1, Punkt 2): "transport" gilt nur, wenn IRGENDEIN registrierter
   *  Transport mindestens eine Absender-Identitaet hat (`accounts()`) — vorher genuegte
   *  ein Transport OHNE eine einzige Identitaet, `deliver()` fiel dann live auf
   *  `noSenderAccounts` zurueck, obwohl `plan.inviteRoute` schon "transport" versprochen
   *  hatte. Ein werfender `accounts()`-Aufruf blockiert die Routen-Wahl nicht — naechster
   *  Transport bzw. Fallback `ics`. */
  async route(account: Account, _plan: CommandPlan): Promise<RouteResult> {
    if (account.scheduling?.outbox) return { route: "server" };
    for (const transport of this.transports()) {
      try {
        const identities = await transport.accounts();
        if (identities.length > 0) return { route: "transport", transport };
      } catch {
        // ein kaputter Transport darf die Routen-Wahl nicht abbrechen
      }
    }
    return { route: "ics" };
  }

  async deliver(account: Account, plan: CommandPlan, opts: DeliverOpts): Promise<void> {
    if (!plan.invite) return;
    const { route: routeKind, transport } = await this.route(account, plan);

    if (routeKind === "server") return; // Server verschickt selbst — nichts zu tun.

    if (routeKind === "transport") {
      if (!transport) return; // sollte durch route() ausgeschlossen sein
      const identities = await transport.accounts();
      const send = async (sender: SenderIdentity): Promise<void> => {
        const msg = buildImip(plan, plan.invite!.method, sender.id, { now: opts.now, labels: imipLabels() });
        const res = await transport.send(msg);
        if (res.ok) new Notice(t("invite.sent", transport.label));
        else new Notice(t("invite.sendFailed", res.error));
      };
      const only = identities[0];
      if (identities.length <= 1) {
        if (only) await send(only);
        else new Notice(t("invite.noSenderAccounts", transport.label));
        return;
      }
      void pickItem(this.app, { items: identities, itemText: (a) => `${a.label} <${a.address}>`, placeholder: t("invite.sender.placeholder") })
        .then((a) => { if (a) void send(a); });
      return;
    }

    const uid = "uid" in plan.target ? plan.target.uid : plan.commandId;
    const msg = buildImip(plan, plan.invite.method, account.id, { now: opts.now, labels: imipLabels() });
    showInviteIcs(this.app, msg.ics, uid, opts.notePath, opts.noVaultFile === true);
  }
}
