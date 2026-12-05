# Review listening room — implementation, 2026-10-27

The approved four-artist preview is integrated into the real Review renderer.

- Saved artist controls scenery and accents: Stillwater Pace, Protest V, Amias Voss, or Neutral. Unknown/unassigned artists use Neutral. Staging an artist or changing a filter never substitutes for the saved assignment.
- Left navigation contains Queue / All songs and the existing artist-colored, scrollable history. On desktop it fills the same remaining viewport height as the song card. On song changes, the list starts with up to three recent decisions, then the current song and upcoming songs filling the available space. Older decisions remain accessible by scrolling upward, and redraws preserve manual browsing.
- The count, review sets, artist filters, totals, and Needs review context are in a compact panel inside the song card, beside the title and above playback. Totals use a two-by-two layout. Lyrics / List sits at the top right of the artwork/title area. Player and lyrics span the wider card beneath both header panels. Narrow windows stack the compact panel below the title and above playback; long header content scrolls within its allotted area.
- The desktop card fills the remaining viewport. Lyrics fill the center using serif liner-note typography and their existing internal scrolling. Style is a collapsed strip with a bounded scrolling expansion and an icon-only copy action. Title and lyrics copying remain intact.
- Decision colors remain consistent across themes. The existing handlers own decisions, undo, artist confirmation, release locks, history, and playback. No backend, database, release metadata, or audio files were changed.
- Narrow screens stack the header controls inside the card; history follows beneath. The page scrolls there. Desktop action visibility was checked down to 1100×700, with Style open and closed.

## Owners

- `static/js/review.js`: markup arrangement and saved-artist theme selection.
- `static/iris/review-themes.css`: workspace-scoped theme and responsive layout.
- `templates/index.html`: loads the theme stylesheet after shared header styles.
- `static/iris/review-backgrounds/`: four full-resolution WebP encodings, quality 85, under 690 KB combined.

## Selected artwork provenance

Originals remain in the approved preview's `artist-backgrounds` directory (local visualization folder, not in this repository).

| App asset | Approved source |
| --- | --- |
| sp.webp | sp-blue-current.png |
| pv.webp | pv-selected-cloud-background.png |
| av.webp | av-cloud-city.png |
| neutral.webp | neutral-orbits.png |

PV now uses the subsequently approved charcoal/red cloud image, preserved byte-for-byte as `pv-selected-cloud-background.png`. Original SHA-256: `1c54a577d7252140e824ce9adef762ad8319fb046b66a21c6de7217685ca4ab8`. The app's 1672×941 WebP is 146,182 bytes, encoded at quality 85 without cropping or recoloring. Its URL has a new cache version.

The earlier geometric image (`pv-selected-user-background.png`, SHA-256 `f5835a7c7c219ce5d3fc4812e4f1d0e9fbd2fc10f3b16904e0e6a8ed11303d37`) is retained as a superseded original. The rejected `pv-volcanic.png` is not used.

PV panels are graphite (`25,26,32`); accents are muted burgundy (`#aa7188`). Review-specific PV history marks, filter dots, artist choices and artwork borders follow the softer accent. The shared artist palette remains owned by other workspaces. The selected history title uses light text for readability. Decision colors stay consistent across artists. Before/after archive: `backups/pv-graphite-burgundy-20261027-185842.zip`.

After this palette change, the existing theme fixture passed image decoding, playback/copy controls, artist staging safety, responsive layout through 320px, desktop decision-button visibility and workspace isolation. The 181-song history fixture passed after the Review-specific mark change. Screenshots are in `.iris-test-tmp/pv-graphite-burgundy/`; live acceptance requires reopening Iris.

## Verification

Isolated full-template Edge fixtures use sample records and synthetic audio; they do not contact or modify the real library. `tools/test_library_editorial.cjs` passed with each of these flags set individually:

- `IRIS_REVIEW_THEME_ONLY=1`: all four scenes and unknown-artist fallback; images decode; copy title/style/lyrics; playback, seek and volume; staged choice safety; 1920–320px layouts; Style expansion; desktop action visibility; long title; release lock; list/empty states; scenery removed on workspace exit.
- `IRIS_NEARBY_ONLY=1`: exact-song undo across filters/list mode, history navigation, preserved decisions/counts, archive restore, and empty queue history.
- `IRIS_NEARBY_DENSITY_ONLY=1`: 181 rows, compact artist colors, three recent decisions above current with remaining space for upcoming songs, desktop sidebar to viewport bottom at 2560×1400 / 1440×1000 / 1100×720, narrow layouts through 400px, mouse/keyboard scrolling and preserved browsing position.
- `IRIS_REVIEW_ARTIST_ONLY=1`: confirmed artist saves, unconfirmed artist remains unsaved, Keep and Fire remain independent.
- `IRIS_REVIEW_COPY_FIT_ONLY=1`, `IRIS_REVIEW_LYRICS_ONLY=1`: targeted copy/lyrics regressions passed during theme integration.
- `IRIS_REVIEW_SIDE_ONLY=1`: updated and rerun after moving the right sidebar into the song header; count, filters and totals remain above playback, beside the title on desktop, with Lyrics / List in the title area's top right. Checks cover 1920–400px, totals navigation, the moved Review Sets menu and Needs review details. The theme, history density, and undo/history branches also passed again after this move. Latest screenshots are in `.iris-test-tmp/header-iris_review_theme_only/` and `.iris-test-tmp/header-iris_review_side_only/`.

JavaScript syntax checks passed. Incremental source comparison against the checkpoint confirms the template only gains its stylesheet link, with a narrow Review renderer patch. A pre-existing trailing-space line in the template is unchanged. This is fixture/UI evidence, not a live-library playback or packaged-build claim.

Screenshots: `.iris-test-tmp/review-artist-themes/`. Theme-fixture mascot speech is disabled only in that browser's local storage for clean captures; production mascot settings are unchanged.

## Recovery and next step

Verified pre-change checkpoint: `backups/CHECKPOINT-20261027-173558-before-review-artist-themes`. It contains the current dirty source, approved artwork, and consistent database snapshots. Follow its RESTORE.md; retain newer live databases when rolling back only UI code.

Live desktop check completed on 2026-10-27 after the running app was reopened: PV, SP, AV and Neutral scenery and accents displayed with actual catalog songs. The native window was approximately 2560×1400. The center card reached the bottom and all four decision buttons stayed visible with Style expanded. Artist filters switched the current song and theme; the check used navigation and Style expansion only, without submitting song decisions or artist assignments. The app was returned to the PV review filter. Real audio playback, live undo mutations, and packaged-build acceptance were not exercised in this visual check.

The subsequent header-panel adjustment was verified with isolated browser fixtures; reopen Iris to load that latest markup and stylesheet. A targeted pre-change snapshot is saved as `backups/review-header-panel-20261027-182428.zip`.

Next: use the new Review layout and collect any visual adjustments. Use GPT-6.1 Sol with High reasoning for focused changes; use Astra for any substantial design rework. No further image generation is needed.
