# Moving photos and files from Google

Start with two small test folders. Keep the unmodified exports, the Google originals and your existing backup until you have verified recovery on each chosen device. Leave collaborative documents and shared albums in place while other people depend on them.

## 1. Separate shared and private files

The Photos and Drive importers put files in **the household library**. Make a separate staging folder containing only material you want there. Keep banking records, credentials, personal mail and arbitrary folders in a [private selection](replicas.md). A private backup does not undo a separate camera upload or library import.

Use a fully downloaded local copy. Reading cloud placeholders can contact their provider. Unpack all parts of the Photos export into one consistent directory, keeping the folder structure and its JSON files. Review conflicting paths manually. [Export Google documents](https://support.google.com/drive/answer/9759608?hl=en-GB) as actual files such as DOCX, XLSX and PPTX. A Drive pointer alone cannot recover their contents.

The Mac menu's **Privat sichern** action checks file counts, hidden entries, total size and links first. The same inspection is available offline with the Mac executable. The last two options describe your intended backup disk and an existing shared photo source. Repeat `--folder` for additional sources.

```sh
monet inspect --private "$private_folder" --dir "$archive" --folder "$photo_folder"
```

Review `issues`, `examples` and `mediaOverlap`. Move files you need to keep private outside the photo source. A link or unreadable child stops that backup. A private tree preserves duplicate paths, empty files, empty folders, unknown formats and files over the shared library's 8 GiB limit. It does not convert Google documents.

On Android, use **Dateien sichern und wiederherstellen** and pick one local file or folder. Check the destination, hidden entries and lower bound if the provider omits any sizes. Monet only adds it after **Privat sichern**. A document provider can omit inaccessible paths. Compare its counts with an independent listing of important folders.

## 2. Make an offline inventory

Run these commands from `app/` with Bun. Set the input variables to the **local staged directories**, and `review` to a private, existing directory outside either source. Choose fresh output filenames each time.

```sh
umask 077
bun tools/import-takeout.ts "$photos" --plan "$review/photos.json"
bun tools/import-drive.ts "$drive" --plan "$review/drive.json"
```

The commands read and hash local files without contacting Monet. The reports contain relative names, SHA-256 values, sizes, folder and album mappings, duplicates and skips. Treat them as private. A candidate is selected by name and size. Decoding the file still has to succeed on import.

| Finding | What to check |
|---|---|
| `uniqueFiles` and `uniqueBytes` | Distinct contents per report. Budget for current files, the database, thumbnails, temporary writes, prior versions, device copies and free space. |
| `duplicateOf` | One original can belong to several albums. The library stores identical document bytes once, so duplicate Drive paths can collapse. Keep a private folder copy if all names matter. |
| `hasDate` and `hasLocation` | Usable hints from a Photos sidecar. A false value can still mean the photo carries its own metadata. The review records checksums of the sidecar time and position for comparison. Keep these private too. Inspect edited photos, video, scans and time zones separately. |
| `metadata`, `trash` | JSON can supply metadata. Trash stays out. Review important JSON or other non-media exports separately. |
| `export` | Convert the Google-native file and repeat the plan. |
| `excluded`, `hidden`, `not-media`, `unsupported`, `link`, `special`, `empty-folder` | Check each path. Drive treats `Pictures/<name>` as a photo album. Text and other files there stay out. |
| `empty`, `too-large` | Move these to a private selection before the library upload. The importer refuses to start when such eligible files remain. |

Review the files under `skipped` even after a successful rehearsal. A Drive exclusion list uses one exact relative path per line. Supply the same `--skip list.txt` argument in every step. Recreate the inventory after changing the staged inputs.

## 3. Compare, then import

Set `MONET_ORIGIN` to your HTTPS server and `MONET_SESSION` to a temporary browser session of the intended owner in a private shell. For photos from a Takeout, and for a Drive with `--keep-existing`, a device token in `MONET_TOKEN` does as well (`monet connect mac "Import"` on the server); it can only add. Avoid putting credentials in shell history or passing them as command arguments. Confirm the account and server before uploading. The next two calls only ask which hashes are missing. Previously deleted items can still be known to Monet.

Use `--reviewed` in both steps to require an exact match to the saved review before contacting the server. It checks the paths, selected file hashes, placements, skipped paths and relevant sidecar values. Leave the staging directory unchanged throughout the run. A mismatch calls for a new plan and another review. Without this option the importer uses the current directory contents.

```sh
bun tools/import-takeout.ts "$photos" --reviewed "$review/photos.json" --dry-run
bun tools/import-drive.ts "$drive" --reviewed "$review/drive.json" --dry-run
```

The following commands **write to your library**. Existing photos can gain album membership and missing metadata. Import Photos first. Use `--keep-existing` for Drive to keep a smaller Takeout photo alongside a different larger original. Omitting that flag enables the existing replacement logic, which can move the smaller copy to the trash. The optional log includes names.

```sh
bun tools/import-takeout.ts "$photos" --reviewed "$review/photos.json"
bun tools/import-drive.ts "$drive" --reviewed "$review/drive.json" --keep-existing --log "$review/drive.tsv"
unset MONET_SESSION MONET_TOKEN
```

Close the temporary session in Monet. Resolve failures before progressing. Check representative images and documents in the UI, including formulas, edited images, dates and locations. Use [Backups and recovery](replicas.md) to grant the Mac a complete library and the phone its selected copies. Wait for verification.

## 4. Prove you can recover

Disconnect the server. Run **Nur prüfen** on the complete restore point, then restore the complete library from a device into a new local directory. Keep the manifest and note the trusted point digest. An extraction of a single file or subfolder intentionally omits the manifest. Compare each saved plan with the full directory.

```sh
bun tools/verify-import.ts --plan "$review/photos.json" --from "$restored" --point "$digest"
bun tools/verify-import.ts --plan "$review/drive.json" --from "$restored" --point "$digest"
```

The checker reads the index and hashes actual live originals on disk. It reports missing or damaged files, missing album memberships, folder differences and metadata mismatches. It accepts both Mac and Android manifest names. Version 2 reviews compare the sidecar timestamp to the second and coordinates to six decimal places, when supplied. An EXIF or filename date can legitimately take priority. Inspect differences before changing anything. Older reviews only check presence.

Exit code 0 means every eligible path matched the checked properties. Code 1 lists discrepancies and code 2 means the check could not run. Review skips separately. The check cannot prove the export itself was complete, compare every original filename or assess editing fidelity.

Repeat the exercise with a new camera photo, a changed private file and an older version. Keep another encrypted copy offline. Switch one workflow only after its recovery drill succeeds. No step here disables Google services or deletes source data.
