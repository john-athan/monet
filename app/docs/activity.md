# What you did on a day

Monet can tell a program of yours what you did in it on one day: photos and files that came, went or changed, what you
opened, and how long Monet was in front of you. A personal journal, a daily mail or a home dashboard can read it. Nothing
is sent anywhere: a program has to ask, with a token you gave it.

```
monet connect activity "My journal" --account Ada     # on the server; prints the token once
curl -H "Authorization: Bearer $TOKEN" "https://monet.example.com/api/activity?day=2026-12-25"
```

The token reads this one address and nothing else, only for the person it belongs to. It is listed under Geräte, where
removing it ends it.

## The answer

```json
{
  "app": "monet",
  "day": "2026-12-25",
  "minutes": 12,
  "lines": [
    { "text": "Photos added", "n": 26, "items": ["23 from 25 Dec 2026", "3 from 24 Dec 2026"] },
    { "text": "Documents deleted", "n": 1, "items": ["Old lease"] }
  ],
  "alerts": []
}
```

| Field | Meaning |
| --- | --- |
| `day` | A day in Europe/Berlin. Without the parameter: yesterday. |
| `minutes` | Time a page of Monet was visible and in use, or playing something. `null` when nothing was counted. |
| `lines` | One line per kind and action that happened, `n` distinct things each, with at most five examples. |
| `alerts` | What may be a mistake: 20 or more deletions on that day, and the same number in the trash three days before it is erased for good. |

Kinds: photos, videos, recordings, notes, documents, spreadsheets, presentations, books, audio files, other files, albums,
folders, people. Actions: added, deleted, restored, erased for good, changed, renamed, moved, created, put into or taken out
of albums, marked as favourite, named, merged, corrected, opened. The texts are English whatever the language of the pages.

## How it is kept

- Triggers on the tables write `activity` (`server/activity.ts`), so a new route cannot forget to. They are written anew at
  every start. What is added is counted from the photos and files themselves.
- `via` says where a change came from: a browser or the name of a paired device. A row without it is Monet's own work, such
  as a title read out of a file, and is left out.
- The log is kept for 400 days. The page reports its time once a minute (`client/lib/usage.ts`).
- `gone` keeps the hash of everything erased for good after its 30 days in the trash. A device that still holds such a file
  is told Monet has it, so the next backup does not bring it back. Choosing the file in the browser does.
