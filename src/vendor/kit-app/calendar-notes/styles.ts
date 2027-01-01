// vendored from obsidian-kit@0.178.0, src/apps/calendar-notes/styles.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Das CSS der App. Das Plugin erzeugt daraus seine `styles.css`; kein Backtick in den Kommentaren.
// Die Kit-Bausteine bringen ihr CSS selbst mit, das Plugin nimmt es mit auf: FIELD_DIFF_CSS (Vorschau, Aufgaben-Abgleich), PLAN_CARD_CSS (Lauf-Vorschau), ACTION_NOTICE_CSS (Meldung mit Knopf),
// PROMPT_TEXT_CSS (Profil-JSON), SHOW_TEXT_CSS (Einladungs-ics).

export const CALENDAR_NOTES_CSS = `
.calendar-notes-adopt-table {
  width: 100%;
  border-collapse: collapse;
  margin-block: var(--size-4-2);
}

.calendar-notes-adopt-table th,
.calendar-notes-adopt-table td {
  border-bottom: 1px solid var(--background-modifier-border);
  padding: var(--size-2-2) var(--size-4-2);
  text-align: left;
  vertical-align: middle;
}

.calendar-notes-adopt-table th {
  color: var(--text-muted);
  font-weight: var(--font-medium);
}

.calendar-notes-invite-hint {
  color: var(--text-muted);
}

.calendar-notes-form-errors {
  color: var(--text-error);
}

.calendar-notes-skipped-hint {
  color: var(--text-muted);
  font-size: var(--font-ui-smaller);
}

/* Offene Entscheidungen: vier Spalten, darum feste Anteile statt der 40 Prozent der Diff-Tabelle. */
.calendar-notes-decide .okit-diff-table {
  table-layout: fixed;
}

.calendar-notes-decide .okit-diff-table th:first-child {
  width: 18%;
}

.calendar-notes-decide .okit-diff-table th:not(:first-child) {
  width: auto;
}

.calendar-notes-decide .okit-diff-table select {
  max-width: 100%;
}

.calendar-notes-decide-value {
  max-height: calc(var(--line-height-normal) * 8em);
  overflow-y: auto;
  white-space: pre-wrap;
}

/* Am Telefon tragen vier Spalten nicht: jede Zeile wird ein Block, der Spaltenname steht vor dem Wert. */
.is-phone .calendar-notes-decide .okit-diff-table thead {
  display: none;
}

.is-phone .calendar-notes-decide .okit-diff-table tr {
  display: block;
  padding-block: var(--size-4-2);
  border-bottom: 1px solid var(--background-modifier-border);
}

.is-phone .calendar-notes-decide .okit-diff-table td {
  display: block;
  border-bottom: none;
}

.is-phone .calendar-notes-decide .okit-diff-table td::before {
  content: attr(data-label);
  display: block;
  color: var(--text-muted);
  font-size: var(--font-ui-smaller);
}

.is-phone .calendar-notes-decide .okit-diff-table select {
  width: 100%;
}
`;
