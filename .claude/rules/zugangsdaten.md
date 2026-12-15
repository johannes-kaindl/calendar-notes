---
paths:
  - "src/vendor/kit-app/calendar-notes/core/settings.ts"
  - "src/vendor/kit-app/calendar-notes/obsidian/settings-tab.ts"
  - "src/vendor/kit-obsidian/secrets.ts"
  - "src/vendor/code-kit/secrets.ts"
---

> Der Code liegt in obsidian-kit (`src/apps/calendar-notes/`), hier vendort nach `src/vendor/kit-app/calendar-notes/`; nie im Vendor-Ordner editieren. Pfade ohne Wurzel (`core/…`, `obsidian/…`) sind relativ zum App-Ordner, die Fachtests liegen im Kit unter `tests/apps/calendar-notes/`.

# Zugangsdaten — die Passwort-Zeile und die Kennung im Schlüsselbund

- **Die Passwort-Zeile ist die Geheimnis-Zeile des Kits** (`secretSettingDefinition`): ein maskiertes Feld, geschrieben wird immer unter der eigenen Kennung des Kontos (`accountSecretId`, `obsidian/account-secrets.ts`).
- **Die Kennung trägt das Vault-Salz** (`vaultSalt` in den Einstellungen): am Telefon teilen sich alle Vaults einen Schlüsselbund. `adoptAccountSecrets` übernimmt beim Laden den bisherigen Eintrag unter diese Kennung und löscht oder überschreibt nichts; bei zwei verschiedenen Werten meldet ein Hinweis den Konflikt, und das Konto bleibt beim verknüpften Eintrag, bis neu getippt wird.
- **Bis 0.1.4 lag die Kennung statt des Passworts im Schlüsselbund** (jeder Server antwortete 401); `repairSecretLinks()` (`core/settings.ts`) räumt das beim Start auf.
- **Der GUI-Smoke deckt den Pfad ab:** Radicale läuft mit `htpasswd` (`fixtures/radicale/config`); P2a (falsches Passwort → 401), P2b (Konto über die Oberfläche, Passwort in das Feld, Discovery antwortet) und P2c (Neuladen mit dem Stand von 0.13.0, Passwort wird weiter gelesen).
