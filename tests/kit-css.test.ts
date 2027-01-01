import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { findVendoredCss, missingKitCss } from "./vendor/kit/kit-css";

// Kit-Vertrag: vendort wird das Verhalten, die Darstellung (`*_CSS`) ist eine Kopie in styles.css.
// Vorlage: protocol-droid/tests/kit-css.test.ts.
describe("Kit-CSS in styles.css", () => {
  const vendorDir = "src/vendor/kit-obsidian";
  it("der Waechter findet gevendorte Konstanten (sonst bewacht er nichts)", () => {
    expect(findVendoredCss(vendorDir).map((c) => c.name).sort()).toEqual(["ACTION_NOTICE_CSS", "FIELD_DIFF_CSS", "LINE_LIST_CSS", "MODAL_TITLE_CSS", "PLAN_CARD_CSS", "PROMPT_TEXT_CSS", "SEGMENTED_CONTROL_CSS", "SETTINGS_OVERVIEW_CSS", "SETTING_BODY_HOST_CSS", "SETTING_STATUS_CSS", "SHOW_TEXT_CSS", "SNAPSHOT_PRIVATE_CSS", "STATUS_INDICATOR_CSS"]);
  });
  it("jede steht wortgleich in styles.css", () => {
    expect(missingKitCss(vendorDir, readFileSync("styles.css", "utf8"))).toEqual([]);
  });
  it("styles.css traegt keine Einsetzung `${...}` (Rohtext-Kopie einer Kit-Konstante mit Einsetzung: Store-Scorecard \"Caution\", Unknown word)", () => {
    expect(readFileSync("styles.css", "utf8")).not.toContain("${");
  });
});
