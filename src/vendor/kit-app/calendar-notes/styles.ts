// vendored from obsidian-kit@0.160.0, src/apps/calendar-notes/styles.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Das CSS der App. Das Plugin erzeugt daraus seine `styles.css`; kein Backtick in den Kommentaren.
// Die Kit-Bausteine bringen ihr CSS selbst mit, das Plugin nimmt es mit auf: FIELD_DIFF_CSS (Vorschau, Aufgaben-Abgleich), PLAN_CARD_CSS (Lauf-Vorschau),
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
`;
