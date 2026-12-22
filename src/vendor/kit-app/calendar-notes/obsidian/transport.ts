// vendored from obsidian-kit@0.160.0, src/apps/calendar-notes/obsidian/transport.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { requestUrl, RequestUrlParam } from "obsidian";
import type { DavRequest, DavResponse, Transport } from "../core/dav/types";
import { errorMessage } from "../../../code-kit/error-message";
import { requestWithTimeout } from "../../../kit-obsidian/request";
import { DavError, withBasicAuth } from "../../../code-kit/dav";
import { isHttpsOrLoopbackUrl } from "../../../code-kit/loopback";
import type { Account } from "../core/settings";
import { describeError } from "./error-i18n";

/** Transport ueber das Kit (`requestWithTimeout`: `throw: false`, Frist, Fehler als Wert). `noCache`, weil der Server die
 *  Wahrheit ist: `requestUrl` laeuft ueber den Netzwerk-Stack des Wirts (Chromium), und Radicale liefert `Last-Modified` ohne
 *  `Cache-Control` — ein GET kurz nach einem PUT derselben Adresse kam so mit dem alten Etag zurueck (Mikrotest GET-PUT-GET,
 *  Obsidian 1.12.4: 15 von 600 veraltet, mit `no-cache` 0 von 600; der P11/P12-Flake). Statuscodes (404/207/…) wertet der
 *  Aufrufer selbst aus; Zeitueberschreitung und Netzfehler kommen als `DavResponse` mit status 0, nicht als Exception — der
 *  Aufrufer (dav/*) kennt nur den Vertrag Promise<DavResponse>. */
export function obsidianTransport(opts: { timeoutMs: number; request?: typeof requestUrl }): Transport {
  return async (req: DavRequest): Promise<DavResponse> => {
    const param: RequestUrlParam = { url: req.url, method: req.method, headers: req.headers ?? {} };
    if (req.body !== undefined) param.body = req.body;
    try {
      const res = await requestWithTimeout(param, { timeoutMs: opts.timeoutMs, noCache: true, ...(opts.request ? { request: opts.request } : {}) });
      if (res.ok || res.kind === "http") return { status: res.status, headers: res.headers, text: res.text };
      return { status: 0, headers: {}, text: res.kind === "timeout" ? "timeout" : res.message };
    } catch (err) {
      // Nur noch ein Wurf aus dem Lesen der Antwort selbst (`text` ist ein Getter).
      return { status: 0, headers: {}, text: errorMessage(err) };
    }
  };
}

/** Der Transport eines Kontos: Basic-Auth aus dem Kit, das das Passwort nur über https, an den eigenen Rechner oder mit
 *  dem Schalter des Kontos über http schickt, und nur an den Server der Kontoadresse und an `account.hosts`; `learnHost`
 *  setzt allein die Erkennung. Die Ablehnung bekommt hier ihren übersetzten Text, weil der Abgleich nur
 *  `message` weiterreicht. */
export function accountTransport(account: Account, password: string, opts: { timeoutMs: number; learnHost?: (host: string) => void }): Transport {
  const auth = { allowInsecureHttp: account.allowInsecureHttp === true, hosts: account.hosts ?? [] };
  const http = obsidianTransport(opts);
  const pinned = withBasicAuth(http, account.username, password, account.baseUrl, auth);
  // Gelernt wird nur über https oder am eigenen Rechner: eine Antwort im Klartext darf keinen neuen Server bestimmen.
  const learning = opts.learnHost ? withBasicAuth(http, account.username, password, account.baseUrl, { ...auth, learnHost: opts.learnHost }) : pinned;
  return async (req) => {
    try {
      return await (isHttpsOrLoopbackUrl(req.url) ? learning : pinned)(req);
    } catch (err) {
      if (err instanceof DavError) err.message = describeError(err);
      throw err;
    }
  };
}
