# Troubleshooting

Each entry starts with what you see — the wording is the plugin's own English text (a German Obsidian shows the German equivalents) — then the cause and what to do. If yours is not here, see [Getting help](#getting-help).

## Connection test failed

> Connection test failed: …

The text after the colon says what the server answered. Common cases:

**Access denied (401)** (or **(403)**) — the server rejected the credentials.

**Cause:** wrong user name or password, or your provider requires an **app password** with calendar permission instead of your account password. A password without that permission is usually rejected with a bare "unauthorised" that does not name the reason.

**Fix:** create an app password at your provider, enter it under **Password** of the account, and press **Test connection and find calendars** again. The user name is usually your full email address.

**PROPFIND … → 404** — the server does not know that address.

**Cause:** the **Server address** is wrong or points below the DAV root.

**Fix:** use the base address of the server, for example `https://dav.mailbox.org/` or the address of your Nextcloud; the plugin finds the calendars underneath by itself.

## No keychain entry linked

> No keychain entry is linked to this account.

> No password stored on this device for this account.

**Cause:** the password is not in the plugin settings but in Obsidian's keychain, per device. On a new device, or after the entry was deleted, the account has none.

**Fix:** open *Settings* → *Calendar and Contact Notes* → **Connection**, enter the password in the **Password** field of the account, then test the connection again.

## The password was not sent

> The password was not sent unencrypted to …

**Cause:** the server address starts with `http://` and the server is not this computer. By default the password does not go out unencrypted.

**Fix:** use `https://` if the server offers it. If it is a server in your own home network without HTTPS, turn on **Allow unencrypted on the home network** in the account's settings; anyone on that network can then read the password.

> The password was not sent to …: this server is not yet part of the account.

**Cause:** your provider named a server that was not there when you set up the account. The plugin does not send the password to it on its own.

**Fix:** if the server belongs to your provider, press **Test connection and find calendars** in the account's settings. Otherwise turn the collection off.

## Two different passwords are stored

> Account …: two different passwords are stored for it. Nothing was overwritten; enter the password again in the settings.

**Fix:** open **Connection** in the settings and enter the password of this account once more.

## The plugin has not started because its settings file cannot be read

> Calendar and Contact Notes has not started, because its settings file cannot be read (…).

**Cause:** the file `data.json` in the plugin folder is damaged, empty or only half written, for example after a full disk or an interrupted sync. The plugin leaves the file as it is, and nothing is synced in the meantime.

**Fix:** restore the file from a backup or from the version history of Obsidian Sync; the plugin then starts by itself. Or press **Start over with default settings**: the damaged file is kept under another name in the plugin folder, and accounts, collections and profiles have to be set up again, on your synced devices too. The damaged file can contain passwords or tokens, so delete it when you no longer need it. The command **Check settings file** shows the notice again.

> Calendar and Contact Notes: The damaged settings file could not be renamed, so nothing was changed (…).

**Fix:** check whether the plugin folder is write-protected or another program holds the file, then try again.

> Calendar and Contact Notes did not start completely.

**Fix:** turn the plugin off and on again under *Settings* → *Community plugins*.

## Settings are not saved

> Calendar and Contact Notes: The settings could not be saved (…). Your latest change is lost when Obsidian closes.

**Fix:** check the free disk space and whether `data.json` in the plugin folder is write-protected, then make the change again.

> Calendar and Contact Notes: The settings file has been locked for a minute (…), so it is unclear whether your latest change was saved.

**Fix:** find out which program holds the file, for example a backup or sync tool, and check the setting afterwards.

> Calendar and Contact Notes: Settings have arrived from another device and replaced your latest change on this device.

**Fix:** make the change once more.

## No collections are enabled yet

> No collections are enabled yet — turn one on in the plugin settings first.

**Cause:** a sync or a new-event or new-contact command was started, but no calendar or address book has **Mirror as notes** switched on.

**Fix:** open **Calendars & address books** in the settings and switch on the ones you want. If the list is empty, press **Test connection and find calendars** on the account first.

## A collection is skipped

> This collection holds …, which does not match the selected mapping profile. Pick a matching profile — otherwise the sync skips it.

**Cause:** a calendar with events was given a contacts profile, or the other way round.

**Fix:** choose the matching **Profile** in that collection's row.

## This note is not a mirrored event or contact

> This note is not a mirrored event or contact.

> No synced version of this note was found — sync the collection first.

**Cause:** **Change event/contact…** and its siblings only work on notes the plugin created or adopted; they carry `dav_uid` and `dav_source` in the frontmatter. The second message means the note is known but no synced state exists yet.

**Fix:** open a mirrored note, or run **Sync all collections** first. Notes that already existed before the plugin can be linked with **Match existing notes…**.

## No command applies / no active note

> No active note — open one first.

> No command applies to this note.

**Cause:** no note is open, or the open note offers no command — for example a task note asked for an event command.

**Fix:** open the mirrored event or contact and run the command again.

## The object changed on the server in the meantime

> The object changed on the server in the meantime.

> … could not be written because they changed on the server in the meantime.

**Cause:** someone or something — another device, the provider's web interface — changed the same entry after the plugin last read it. The plugin sends every write with the version it saw and never overwrites a newer one.

**Fix:** run **Sync all collections** to fetch the fresh version, then repeat the change. With **Sync tasks with the server**, rows that changed on both sides stay untouched until you choose per row which side wins.

## Saved on the server, but the local note could not be updated

> Saved on the server, but the local note could not be updated: …

**Cause:** the change reached the server, but rewriting the note in your vault failed.

**Fix:** run **Sync all collections**; the next sync brings the note in line with the server.

## Hand edits do not reach the server

> No hand edits to write to the server.

> No supported field changed — skipped: …

> Not written to the server: ….

**Cause:** editing the frontmatter of a mirrored note never writes to the server by itself, and a value you changed is replaced when the entry changes on the server. **Write hand edits to the server** sends only supported fields with a value the server accepts, and names the others in one of these messages. **Sync tasks with the server** does the same.

**Fix:** run **Write hand edits to the server**, review the diff and confirm. For anything else use the change commands.

## Nothing to undo

> No earlier version to undo to.

**Cause:** **Undo last change** reverts the last change made through a command and recorded in the object's history; there is none for this note.

**Fix:** none — changes made in another client are not in this history.

## Profile problems

> Profile invalid: …

> Not valid JSON.

> This profile is still used by a collection — remove that link first.

**Cause:** a mapping profile edited as JSON does not follow the profile schema, or you tried to delete a profile that a collection still uses.

**Fix:** fix the JSON as the message says, or first pick another **Profile** in the collection row, then delete.

## TaskNotes was not found

> TaskNotes was not found, or it does not allow reading its settings.

**Cause:** **New profile from TaskNotes** reads the status names from the TaskNotes plugin of this vault, which is not installed, not enabled, or too old.

**Fix:** install and enable TaskNotes, then press the button again.

## Nothing is written although the calendar changed (Pseudonymize)

> Entries waiting for the pseudonymizer: …. They are not up to date yet. Unlock it, start a sync yourself and answer its questions.

**Cause:** with **Required** the collection waits until the pseudonymizer plugin is installed, set up and unlocked. With **If available** it waits when that plugin (version 0.8.0 or later) cannot read its own settings. In both, a name the pseudonymizer does not know yet waits for your answer, and it only asks during a sync you start yourself. After an update from version 0.18.0 or earlier, stored entries wait too until they have been read again: with **Required** all of them, with **If available** those that already carry a placeholder.

**Fix:** unlock the pseudonymizer, run **Sync all collections** and answer its questions. The entries stay on the server until then. If you no longer use the pseudonymizer, set the collection to **Off**, then run **Rebuild a collection from the server…** if you want the plain text back.

## The server did not deliver entries

> entries the server lists but did not deliver: …. Their notes stay as they are

> entries missing from the server's list, with no clear answer whether they were deleted: …. Their notes stay as they are

These lines are English in a German Obsidian too.

**Cause:** the server names an entry but does not send its content, or does not say whether it was deleted.

**Fix:** usually nothing; the next sync asks again. If the message stays, open the entry in your provider's web interface. An entry the server refuses is not named; the plugin asks for it again with every sync.

## Nothing was sent: the text still contains a placeholder

`Nothing was sent: the text still contains a placeholder that the pseudonymizer cannot resolve (locked, not set up, or unknown).` Unlock or set up the pseudonymizer plugin, then run the command again. A placeholder from another vault or a forgotten entry cannot be resolved; replace it in the note with the real value.

## Getting help

Still stuck? [Open an issue](https://github.com/johannes-kaindl/calendar-notes/issues) with your Obsidian version, the plugin version (*Settings* → *Community plugins*), the kind of server (mailbox.org, Nextcloud, …) and what you expected to happen. Never include your password.
