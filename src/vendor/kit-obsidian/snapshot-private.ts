// vendored from obsidian-kit@0.161.4, src/obsidian/snapshot-private.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Klartext, der nicht in Obsidians Fenster-Abzug geraten darf (Welle 48). Obsidian schreibt beim Fokusverlust und beim Beenden das sichtbare Fenster unverschlüsselt nach `<Profil>/snapshots/`,
// außerhalb des Vaults. Am Text kopiert es nur das Licht-DOM: Elemente samt Attributen, Textknoten, bei `input` (und ab 1.16 bei `textarea`) den Wert. **Nicht kopiert** werden Shadow Roots
// (gemessen 1.15.1 und 1.16.1 in Zweitinstanzen mit Gegenprobe; 1.16.1 ersetzt Elemente mit Shadow Root durch einen leeren Platzhalter).
// Deshalb steht hier der Klartext im Shadow Root, und im Licht-DOM bleibt die Ersatzfassung (Platzhalter oder nichts). Kein `ipcRenderer`, kein Zuhörer, keine Reihenfolgefrage.
//
// Folgen für Aufrufer: Ein Exporter, der das DOM serialisiert (`outerHTML`), sieht die Ersatzfassung, nie den Klartext. Der Text im Shadow Root erbt Schrift und Farbe vom Element; Selektoren
// von außen (auch Theme-CSS) erreichen ihn nicht. `attachShadow` geht nur an Elementen wie `span` und `div`, nicht an `button`, `li` oder `a`: dort ein `span` hineinlegen.
//
// Nicht im Barrel: direkt importieren.

/** Zeigt `shown`; im Licht-DOM steht `light`. Sind beide gleich und war nie Klartext da, bleibt es ein gewöhnlicher Text ohne Shadow Root. */
export function setPrivateText(el: HTMLElement, shown: string, light: string): void {
  if (el.textContent !== light) el.textContent = light;
  let root = el.shadowRoot;
  if (root === null || root === undefined) {
    if (shown === light) return;
    root = el.attachShadow({ mode: "open" });
  }
  root.textContent = shown;
}

/** Ein `span` in `parent`, dessen Text nur im Shadow Root steht. */
export function createPrivateText(parent: HTMLElement, text: string, cls?: string): HTMLElement {
  const el = parent.createSpan(cls === undefined ? {} : { cls });
  setPrivateText(el, text, "");
  return el;
}

export interface PrivateFieldOptions {
  cls?: string;
  placeholder: string;
  /** Der zugängliche Name. */
  label: string;
  value: string;
  onInput: (value: string) => void;
}

/** Ein einzeiliges Eingabefeld, dessen Inhalt nicht im Abzug steht: ein `input` im Shadow Root eines leeren `div`. Ein Feld im Licht-DOM genügt nicht: den Wert eines `input` kopiert jede Version,
 *  den eines `textarea` ab 1.16. Gestaltet wird es von außen über `::part(field)` (`SNAPSHOT_PRIVATE_CSS`). */
export function createPrivateField(parent: HTMLElement, o: PrivateFieldOptions): HTMLInputElement {
  const host = parent.createDiv({ cls: o.cls === undefined ? "okit-private-field" : `okit-private-field ${o.cls}` });
  const field = host.attachShadow({ mode: "open" }).createEl("input", {
    attr: { type: "text", part: "field", placeholder: o.placeholder, "aria-label": o.label, spellcheck: "false" },
  });
  field.value = o.value;
  field.addEventListener("input", () => { o.onInput(field.value); });
  return field;
}

export const SNAPSHOT_PRIVATE_CSS = `
.okit-private-field::part(field) { box-sizing: border-box; width: 100%; height: var(--input-height); margin: 0; padding: var(--size-4-1) var(--size-4-2); font-family: inherit; font-size: var(--font-ui-small); color: var(--text-normal); background: var(--background-modifier-form-field); border: var(--input-border-width) solid var(--background-modifier-border); border-radius: var(--input-radius); }
.okit-private-field::part(field):focus-visible { outline: none; box-shadow: 0 0 0 2px var(--background-modifier-border-focus); }
`;
