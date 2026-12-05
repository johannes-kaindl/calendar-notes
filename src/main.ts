// Verdrahtung: der gesamte Code der App lebt im Kit (obsidian-kit `src/apps/calendar-notes/`, vendort nach `src/vendor/kit-app/calendar-notes/`).
import { Plugin } from "obsidian";
import { mountCalendarNotes } from "./vendor/kit-app/calendar-notes/index";

export default class CalendarNotesPlugin extends Plugin {
  async onload(): Promise<void> {
    await mountCalendarNotes(this);
  }
}
