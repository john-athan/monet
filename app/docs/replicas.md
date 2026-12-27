# Backups and recovery

This is a pilot. Keep the existing server database backup and an independent offline copy. Start with a small folder and actually restore it. The server coordinates new transfers. Recovery from a complete device copy works without a network or a Monet login.

## Choose a source and destination

On a new Android installation the pairing screen shows **Kamera** on and **Screenshots** off. Check both choices before pairing. The selected photos go to the household library. You can turn both off and still use private backups. Existing installations retain their switches. Re-pairing starts with both off.

Turning off a folder stops further uploads, including queued files. Data already sent can remain on the server. An enabled folder stays visible after removing the last photo so you can still turn it off. Disabled folders are excluded from **Platz freigeben**. The switch describes future backups and says nothing about whether an earlier copy still exists.

1. Pair the Mac and phone in **Geräte und Sicherung**. Open **Zusätzliche Kopien**. Use **Auf einem Gerät behalten** on a photo, album, folder or file to start with that selection. A paired device gets no new selections by default.
2. Select the destination. Pick a file, album, folder with descendants, or **Ganze Mediathek**. The estimate counts unique bytes and discounts recently confirmed objects on that device. A private selection shows an upper bound. Allow extra space for indices, history, damaged copies, staging and eventual restore. The estimate does not probe a disconnected disk. Press **Kopie anlegen**. The library keeps normal household visibility.
3. On the Mac select a destination folder in the menu bar panel. Existing media archives continue to scan every original. For a new destination the checkbox adds the plain year/month photo archive alongside the selections. Run a check now or leave the Mac awake for the nightly check. A replacement disk must be chosen again. A right click on the backup section offers **Anderen Ordner wählen**.
4. A copy created on the phone itself, on this page in the Monet app, switches **Private Ordner und zusätzliche Kopien** on there. Otherwise long press the app icon, choose **Sicherung**, expand **Dateien sichern und wiederherstellen** and switch it on. There you also choose a limit (2 GiB initially) and can start a run with **Sicherungen prüfen**. The six-hour worker follows the photo network and charging switches. The quota applies to downloaded replicas. Leave 512 MiB free. Uninstalling or clearing app data removes these copies.
5. Local files and folders are under **Private Ordner**. On the phone **Ordner hinzufügen** allows it to send them and opens Android's system picker. For a Mac switch it on there, then pick **Privat sichern** from the Mac's right-click menu. Start a backup. The server now has a private copy. Create a copy of **Einen privaten Ordner** on each desired receiver, including the source device if it needs its own history. Check all three separately. Revoking a grant stops future transfers. It cannot recall downloaded data.
6. To recover a previous private backup on a new device, choose the source, then select the date and digest under **Welcher Stand?**. Pick a specific version to limit this grant to that version. Choose **Immer der neueste** to follow the source. Check for other grants before assuming that access is restricted.

The estimate lists current file contents verified by each paired device. It counts multiple rules on one pairing once. A pairing can refer to the same hardware as another pairing. **Vollständig mit Verzeichnis** means the device also confirmed this exact selection and index. Other rules can cover the same bytes. For private data only the exact complete version counts. Server checks are shown separately. A failure during an update leaves the earlier version's date visible. A failed check of that same version withdraws the confirmation.

Before a download both native clients check the missing data and index against free space, including partial transfers and a 512 MiB reserve. Android also checks the selected storage limit. An oversized selection can fail while a smaller one succeeds. The devices retain previous complete versions. Monitor usage as history grows.

A private source has one working copy. A restore always creates new files. The server operator can read the stored contents. The household, other pairings, search, preview workers and Babelfisch have no implicit access. Use encrypted disks and a screen lock. The app asks for [local authentication on macOS](https://developer.apple.com/documentation/localauthentication/lapolicy/deviceownerauthentication) or the [device credential or biometrics on Android](https://developer.android.com/identity/sign-in/biometric-auth). Files in the Mac archive are accessible to the OS user. There is no separate encryption key in this protocol.

Ordinary hidden files and empty directories are included. Access errors, symlinks, special files, detectable cloud placeholders and a source overlapping its own archive stop the Mac snapshot. Choose a stable local folder. Android can only read what the selected provider exposes. This is a content backup. It does not preserve permissions, extended attributes or live database consistency. Android restores the timestamp in the sidecar, while the provider controls the file's date.

For private exports Monet replaces characters such as `:` and `*` with `_`, removes trailing dots and spaces and numbers conflicting names. If a folder contains `Fahrt*` and `Fahrt_`, the first exports as `Fahrt_ (2)` and the second keeps its name. The complete JSON index records the original relative name in `key` and the export location in `path`. Keep it with the export. If the Android provider makes another change to a name, Monet stops and reports an incomplete restore.

Both apps show the private source and server before the first transfer. Review the file, folder and hidden-entry counts. On Android some providers omit sizes. The total is then a lower bound. Cancel the review to leave the selection out. Removing a source stops future publication and leaves earlier snapshots available. A request already delivered to the server cannot be recalled.

## Check the phone before freeing space

The upload queue tracks files Monet already knows. It includes photos in the server trash so a deliberate deletion stays deleted. Use **Platz freigeben** only after testing recovery. The Android app checks up to 1,000 candidates or 1 GiB per review, with a large video checked on its own. It reads the unredacted files again and requests fresh checks of the active owner's live originals. Missing, unreadable, trashed and mismatched originals stay out. A server without this check requires an update.

By default the review selects only files also verified on a paired Mac in the last 30 days. Android receipts still count for backup coverage. They cannot trigger automatic selection here because an earlier pairing could refer to the very same phone. **Auch diese auswählen** includes matching originals with no recent second confirmation. That can leave just the server copy. The review expires after 90 seconds or on leaving the app. Monet checks the chosen files again before Android asks for permission. If the selection has changed or a required confirmation is lost, review it again. The final system dialog is the last opportunity to cancel.

## Recover before relying on a device

* Right-click the Mac menu icon and choose **Sicherung wiederherstellen**. Choose the original archive folder, unlock, pick a date and search for the file or folder. Choose **Nur prüfen** to check bytes in place. To restore, choose a parent directory. Monet uses a staging directory and refuses to replace a destination.
* Long press the Android app icon and choose **Wiederherstellen**, or expand **Dateien sichern und wiederherstellen** on the pairing or backup screen. This works without granting photo access. Tap a date, unlock and use **Datei oder Ordner auswählen** for a subset. Choose **Nur prüfen** or choose a writable destination. If the provider fails, a partial new folder can remain. Wait for the success message after read-back.
* Only a complete export of the selected snapshot includes the JSON manifest. Extracting a single file or subtree keeps its relative path and leaves out the manifest so sibling names and locations stay private. A warning about unreadable indices means some points cannot be listed. Keep other copies and recheck before discarding anything.
* Compare filenames, album membership, a recording, an empty directory, the previous version of an edited file and a note. Keep the resulting JSON sidecar. A note may link to content outside a partial selection. Only a full library can rebuild the database. The legacy Mac photo tree alone has no library index.

The command-line equivalents read plain files, independent of the original pairing. Run them under the account that owns the archive.

```sh
monet snapshots --dir "$archive"
monet entries --dir "$archive" --point "$digest"
monet verify --dir "$archive" --point "$digest"
monet verify --dir "$archive" --point "$digest" --only "$relative_path"
monet restore --dir "$archive" --point "$digest" --only "$relative_path" --to "$new_subset_directory"
monet restore --dir "$archive" --point "$digest" --to "$new_directory"
```

Copy the exact relative path from `entries`. `verify` reads and checks each selected file without exporting it. It reports the number of failures and up to eight affected names. A failed verification exits nonzero. Use separate, new destinations for each extraction. A complete raw export is required for the server commands below.

### Change server or account

Recover the files you need first. On the Mac choose **Gerät trennen**. In Android backup settings choose **Dieses Telefon trennen** and confirm. Disconnecting works offline and retains downloaded archives. On Android keep the app installed and its data intact. Once the old server is reachable, remove the old pairing under **Geräte** and sign out of any remaining browser session. Pair with a new code, including after a rebuild at the same address. Upload receipts and sources start afresh. Choose the Photos library, photo folders, private sources, archive disk and receiving grants again. On the phone even the Camera and Screenshots folders are off after re-pairing.

### Rebuild or repair a server

Start with a trusted restore folder and the 64-character digest from a trusted copy. A checksum detects corruption, it cannot authenticate an untrusted archive. Use the same or a newer compatible Monet schema. For a full rebuild set up a fresh Monet server and owner first. Stop Monet. Back up the current database and originals before changing anything. Set `MONET_DB` and `MONET_ORIGINALS` to the intended target's absolute paths. Run from `app/` on the server with the restore folder locally accessible. Supply that new owner's numeric ID.

```sh
bun tools/restore-replica.ts --from "$new_directory" --point "$digest" --owner "$owner"
bun tools/restore-replica.ts --from "$new_directory" --point "$digest" --owner "$owner" --apply
```

The first command verifies the index, readable paths and every original, without writing. The second stages and rereads the originals before inserting into empty library tables in one transaction. IDs stay stable for notes and album links. Credentials, service configuration, household accounts, other owners, private selections and derived models are outside the library backup. Restart Monet to rebuild thumbnails, note links and indexes. Re-pair devices and grant new selections.

For a **repair** use both commands with `--repair`. This mode accepts a partial library as well. It only supplies missing or damaged bytes for matching hashes and lengths already in this owner's database. It preserves damaged files with a `.damaged` suffix. Each file is replaced independently. If interrupted, repeat the check.

For private data, `--repair` requires an existing point in this owner's database and a matching raw restore. It repairs individual blocks and the index. It leaves the latest version, source device and grants intact. If the database is gone, recover the files to a new folder and create a new private selection instead.

## Protocol and limits

* `/api/replicas/grants`, `options`, `preview`, `history` and `health` use the browser owner's session. A selection is `library`, `item:N`, `doc:N`, `album:N`, `folder:N`, `private:UUID` or `saved:DIGEST`. History lists 100 private points per page. A saved grant is bound to the exact private digest. `publish` only authorises a source to send its own private selections. Removing a library row permanently clears its individual grant.
* A native token requests `plans`, posts `prepare` with the selection, fetches `index/DIGEST`, downloads `data/DIGEST/SHA` with ranges and posts `verified` with the exact selection, digest and result. The only readable snapshots are the pending and confirmed snapshots on a current grant. A newer selection or a failure never silently promotes partial bytes. Receipts are reports by trusted devices, not proof against a dishonest client. The Mac media receipt is separately tied to the item ID, hash, device, last check and local storage identity. Checks expire after 30 days.
* Private senders ask `need`, PUT up to 8 MiB per `block/SHA` and `publish` a tree with ordered chunks. The server verifies each block and reassembles the file hash before advancing the head. Repeated blocks occupy one file per sending device. The client can retry by rescanning the source. Limits per private tree include 100,000 entries, 256 components and a 16 MiB publish request. A drop to less than half the previous file count pauses publication. Inspect the source before choosing it again as a new selection.
* [The v1 index](../shared/replicas.ts) uses exact UTF-8 JSON bytes named by SHA-256. Entry keys identify records. Paths are component arrays. Case or Unicode collisions get numbered suffixes. A private entry's `key` records its exact original relative name. Times are Unix milliseconds. The optional block list is ordered. `meta` carries original library fields. Albums carry ordered item IDs. Full exports include `.monet-DIGEST.json` on Mac and `Monet-DIGEST.json` on Android. Mac vaults store `.monet/indices/TIME-DIGEST.json` and `.monet/objects/XX/SHA`. The server stores private blocks, indices and pinned library hard links under `MONET_ORIGINALS/.replicas`. A hard link does not add a failure-independent copy.
* `POST /api/replicas/recoverable` accepts a paired Android token and up to 64 hashes. It streams live originals with a 128 MiB batch limit, allowing one larger original by itself. `verified` lists exact byte matches and `secondary` lists those also recently confirmed by an active Mac pairing. Transfers require the configured origin. Native clients reject HTTP redirects.
* Each minute the server checks up to 400 current originals, retained document versions, distinct private blocks and private indices, including old versions. The batch stops after the file that takes it over 128 MiB. Successful checks become due after 30 days, failures after an hour. This is separate from the receiver's verification. Keep the database snapshot and the entire originals volume together for service recovery.
* The pilot retains completed history and does no automatic eviction. Monitor free space. Metadata fits in memory and Android caps an index at 48 MiB. Choose smaller selections for large libraries. If the server is offline, newly edited files transfer at the next successful check. An unobserved intermediate edit cannot be recovered.

Run `tools/validate.sh app mac` from the repository root. With Bun and libvips on macOS, the Mac suite builds a temporary CLI and generates eight [test photos](../../mac/tools/sample-gallery.swift), including a HEIC with a date and location. It exercises the optional gallery test, interrupted upload, OCR, archive checks and restore against disposable servers. It needs no personal photos or installed Monet app. Leave `MONET_TESTDATA` unset to keep your own gallery out of the app tests.

The optional slow check `MONET_TEST_LARGE=1 bash mac/Tests/replicas.sh` interrupts and resumes a sparse source just above 8 GiB. Run Android validation and exercise the picker, lock screen and offline restore on a test device.
