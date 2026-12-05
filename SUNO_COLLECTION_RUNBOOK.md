# Suno Collection Runbook

## Purpose

This is a cost-saving handoff document for future Suno library collection runs.

Use it when updating the Suno Song Library app from the local audio library and the user's liked Suno songs. The goal is to collect accurate Suno metadata with the fewest possible browser/API passes and the least guessing.

This document is an operational guide only. It does not override doctrine, artist identity rules, app output behavior, or database schema.

## Golden Rule

Use the cheapest high-confidence evidence first:

1. Existing app/database fields.
2. Local audio files and embedded WAV metadata.
3. Authenticated Suno clip IDs.
4. Authenticated liked-feed pull.
5. Manual review only for duplicate or uncertain matches.

Do not crawl broad unfiltered Suno feeds when the liked feed, embedded IDs, or exact normalized title matches can answer the question.

## Fastest Collection Order

1. Inspect the app/data model:
   - `app.py`
   - `sync_audio_library.py`
   - `library_clean.db`
   - latest files under `exports/`

2. Sync or confirm local audio-library files before Suno matching.

3. Build the local target set:
   - songs with `audio_file_present = 1`
   - songs missing `suno_id`, `suno_url`, `style_description`, or `lyrics`
   - newly added audio files
   - songs already carrying Suno match candidates

4. Scan unresolved local WAV files for embedded Suno metadata.

5. Fetch full Suno clip records for embedded IDs.

6. Pull the authenticated liked feed from Suno only after local/embedded matching.

7. Match by normalized title, then duration, then candidates.

8. Import only high-confidence matches automatically.

9. Store duplicate or uncertain matches as Suno candidates for user review.

## Known App Fields

The app may include these useful song fields:

- `title`
- `style_description`
- `lyrics`
- `version`
- `source_account`
- `assigned_artist`
- `reason`
- `suno_id`
- `suno_url`
- `suno_source_files`
- `suno_display_tags`
- `suno_import_batch`
- `audio_file_path`
- `audio_file_name`
- `audio_file_present`
- `audio_file_last_seen`

The app may also include a `suno_match_candidates` table for uncertain duplicate-title or multi-version matches.

Preserve candidate-review behavior. Do not overwrite a song with an uncertain Suno record.

## Suno Access Method

Preferred route:

1. Use the user's logged-in Vivaldi/Suno session when available.
2. Connect through Vivaldi remote debugging if it is running.
3. Capture authenticated request headers from a real Suno API request.
4. Reuse those headers for API calls.

Known useful endpoint patterns:

- `POST https://studio-api-prod.suno.com/api/feed/v3`
- `GET https://studio-api-prod.suno.com/api/clip/<suno_id>`

If browser access is unavailable, stop and report the blocker instead of guessing metadata.

## Liked Feed Pull

When pulling liked songs, force the liked filter.

Required behavior:

- Use `/api/feed/v3`.
- Set `filters.liked = "True"` in the request body.
- Paginate until `has_more = false`.
- Save the raw feed export under `exports/`.
- Record the export filename in any import batch or audit output.

Important warning:

Do not use an unfiltered `/api/feed/v3` crawl as the main source. An unfiltered feed can return a huge current-user feed, miss expected liked songs, waste time, and create false unresolved results.

## Audio Metadata Pull

Before broad Suno searching, scan unresolved WAV files for embedded metadata.

Look for RIFF/LIST INFO text containing values such as:

- `made with suno`
- `created=...`
- `id=<uuid>`

If a Suno ID is found:

1. Fetch `GET /api/clip/<id>` with authenticated Suno headers.
2. Save the full clip records under `exports/`.
3. Import title, style tags, lyrics prompt, model/version, duration, handle/display name/user ID when available.
4. Treat embedded-ID matches as high confidence unless the clip record contradicts the audio file.

Embedded WAV metadata may identify the Suno clip, but it does not reliably identify the account by itself. Use the clip API record for account/handle fields.

## Matching Rules

Normalize local and Suno titles before matching.

Title normalization should:

- Strip leading artist prefixes: `SP`, `PV`, `AV`, `BDZ`, `N`.
- Accept separators after prefixes such as `:`, `_`, `-`, `–`, and `—`.
- Strip trailing Suno date suffixes.
- Normalize punctuation and apostrophes.
- Ignore case and excess whitespace.

Recommended match order:

1. Exact Suno ID from embedded metadata.
2. Exact normalized title match.
3. Exact normalized title plus WAV duration match.
4. Candidate review for duplicate titles or uncertain versions.

Do not reject a likely song just because the filename prefix changed. Search by title without the beginning abbreviation.

## Duplicate Title / Candidate Rules

If multiple Suno clips share the same normalized title:

- Compare duration against the local audio file.
- Prefer matches within a very tight duration tolerance when available.
- If still uncertain, create Suno match candidates.
- Do not guess between multiple versions.

The app should preserve a review path where the user can:

- see all candidate versions for a song
- choose the correct Suno version
- delete wrong candidates

## Artist Assignment Rules

Do not trust filename prefixes as final artist assignment.

Use doctrine as reference for assignment:

- `SP` / Stillwater Pace
- `PV` / Protest V
- `AV` / Amias Voss
- `BDZ` / Bdozai
- `N` / Neutral/off-catalog

Mark uncertain artist labels instead of guessing.

BDZ must be supported as a real artist option. Do not collapse BDZ into Meme-First, SP, PV, AV, or Neutral.

## Not In Audio Folder Rules

Keep songs without a matching local audio file separate from songs present in the audio library.

Useful distinctions:

- In app and present in audio folder.
- In app but missing audio file.
- In Suno liked feed but not in audio folder.
- In audio folder but missing Suno info.
- Audio-folder song with multiple possible Suno matches.

Do not treat "not in audio folder" as the same problem as "missing Suno metadata."

## Validation Checklist

After a collection/import pass, verify:

- The app still runs.
- `BDZ` remains available in artist filters and assignment.
- The Missing Info section still works.
- Songs without local audio can still be separated from audio-present songs.
- High-confidence embedded-ID matches were imported.
- Duplicate/uncertain matches were stored as candidates, not guessed.
- The liked-feed export used `filters.liked = "True"`.
- Pagination continued until `has_more = false`.
- `style_description`, `lyrics`, `suno_id`, `suno_url`, and source metadata were filled when available.
- Audio-folder songs still missing Suno info are exported for follow-up.
- Source exports are saved under `exports/`.

## Things Not To Do

- Do not bulk crawl an unfiltered Suno feed as the primary data source.
- Do not match only on filenames with artist prefixes.
- Do not assume changed prefixes mean different songs.
- Do not overwrite a song when multiple Suno versions could match.
- Do not guess artist assignment when doctrine evidence is unclear.
- Do not mix "missing audio file" and "missing Suno info" into one undifferentiated bucket.
- Do not remove candidate-review data just to make counts look cleaner.
- Do not change doctrine files during a collection pass unless the user explicitly asks.
- Do not change app behavior while doing a metadata-only import unless required and approved by the task.
