# Iris visual redesign plan

Status: All six implementation passes completed on 2026-10-17 after user authorization. Fixture-based rendered verification is complete; live-library and packaged-app acceptance remain separate.

Checkpoint before implementation: `e674755` — Checkpoint before Iris editorial redesign.

Pass 1 result: local Bodoni Moda display fonts and license; shared editorial tokens, controls, masthead, geometric artwork, and direct Studio/Clip Tracker entry points. Kept Releases / Out startup and existing Library state ownership. Adapted the player, narrow song-detail access, and mascot placement to the masthead layout.

Pass 1 verification: isolated headless Edge rendered the actual template/scripts at 1440, 960, 680, and 400px. Checked navigation, launch/restore, Library search, selected-song details, Studio/Clip/Videos entry points, local fonts, no external requests, and no mutation APIs. Existing Studio browser checks passed with the new stylesheet, including bounded preview playback, editor reopening, dirty-edit preservation, and narrow layout. Clip logic and clip-count refresh checks passed. Whitespace checks used Git's `cr-at-eol` option to respect the existing CRLF sources. This is fixture-based browser proof, not a packaged-app or live-library acceptance check.

Pass 2 result: editorial calendar framing, subtle Friday headers/columns, a docked day/video panel at wide desktop sizes, the existing drawer at narrower widths, a pinned selected-day/video heading, and keyboard/focus improvements. Retained the existing social logos and artist/planned/confirmed color states, first-click-open/second-click-toggle flow, platform fields, per-video autosave queue, notes, media preview, video controls, and file actions. Removed the obsolete padding-based docking rule so the calendar uses the full available space.

Pass 2 verification: isolated Edge checks passed at 1440, 1280, 1120, 960, 680, and 400px. Exercised Friday classification across month-start weekdays and leap-year dates, non-Friday plans, side-by-side bounds, social click and keyboard toggles, retained planned dates, title/description ownership during in-flight video switches, failed-save retry, synthetic media element/playback/volume continuity, attention warnings, pinned identity while scrolling, search preservation, and focus return. Existing tracker organizer, app-shell navigation/restore, clip logic, and clip-count refresh regressions passed. Test writes were restricted to fixture video records; no live library or platform data was accessed. Actual video-file compatibility and packaged-app acceptance remain separate from these fixture checks.

Pass 3 result: a dedicated Video Library, reached directly from the masthead or tracker tabs, with artist sections and expandable source-recording collections. Image-led cards expose every video version across a recording's sound clips, with names, durations, preferred status, posting state, and missing-file/thumbnail fallbacks. Added video-specific search, filters and sorting, retained collection collapse state during refresh, and linked calendar details to the complete song collection and individual videos back to their source sound clips. Reused existing video IDs, detail player, platform records, rename/preferred controls, and autosave ownership; no backend or data-store changes.

Pass 3 verification: isolated Edge checks passed at 1440, 1280, 1120, 960, 680, and 400px. Exercised same-title recording separation, cross-clip song collections, legacy videos, missing files, failed thumbnails and refresh, per-video platform filtering, exact-version preview and player continuity, rename/preferred changes, in-flight draft isolation, calendar/source links, focus restoration, and empty states. Calendar, organizer, full-template navigation, clip logic, and clip-count checks also passed. Reviewed rendered gallery and open detail screenshots. All browser mutations used synthetic fixtures; real video-file compatibility, upload/replace file dialogs, and packaged-app acceptance remain separate live checks.

Pass 4 result: compact ruled Library rows, understated filter tabs, a larger artwork/title inspector, editorial song sheets, a focused Review layout with lighter supporting panels, and coordinated shared player styling. Presentation lives in `static/iris/library-editorial.css`; current selection, decisions, audio element, seeking, volume, and lyric persistence owners remain in place. Added inspector/sheet focus return, including release-card rerenders after lyric saves. Narrow Library windows now scroll the entire panel so wrapped filters cannot trap the list behind the player. The pagination observer uses the common Library ancestor, rearms after completed loads, and has a nonzero sentinel.

Pass 4 verification: full-template isolated Edge checks passed at 1440, 1280, 960, 680, and 400px. Exercised combined search/artist/version/sort filters, separate same-title recordings, inspector artwork dimensions and focus, Review browse/Keep/artist-confirmation guard/Needs review, Library state retention, shared synthetic audio playback, fixed-window fine seeking and nudges, volume, lyric save/discard, focus after rerender, desktop/narrow pagination, and reduced motion. Inspected Library, Review and song-sheet renders at desktop and narrow widths. App-shell navigation, clip logic, clip-count refresh, JavaScript parsing and CRLF-aware whitespace checks passed. Browser writes targeted fixture songs only. Real-library media compatibility, backend file-moving review/archive flows, and packaged-app acceptance were not exercised in this pass.

Pass 5 result: editorial Out/Scheduled/Planned tabs, image-led latest drops, compact ruled date groups, lighter next-drop/calendar/held rails, and coordinated Ready to release and scheduling surfaces. Added a subtle gold Friday cue distinct from artist release rings, purple today, and cyan selected dates. Retained existing all-artist, slot, held-release, search, clip coverage, scheduling and removal owners. Scheduling calendars scroll horizontally in narrow windows; date/month interaction and sheet closure preserve focus, and saved releases restore focus after the board rerenders. No backend, database or social-toggle changes.

Pass 5 verification: full-template isolated Edge checks passed at 1440, 1280, 960, 680, and 400px. Exercised state counts/date groups, non-Friday date retention, selected-day state, song-sheet focus, search/no-clips filtering and refreshed clip counts, scheduling a new song, date changes, failed-save retry, Move to Planned, artist lock, AV held-slot transitions, Friday classification across month layouts and leap day, calendar focus, and removal confirmation/cancellation. Inspected release and scheduling renders, including long titles and narrow calendar scrolling; corrected narrow selected-date text shrinking. Shared-shell navigation, Library/Review/player/song-sheet interactions, clip logic/count refresh, JavaScript parsing and CRLF-aware whitespace checks passed. All writes were limited to explicit synthetic fixture records. Live DistroKid setup, managed-file artist renames, backend persistence, export and packaged-app behavior were not exercised.

Pass 6 result: compact editorial Studio header, song-first saved-clip browser, ruled clip rows and preview, coordinated cutting/precision controls, waveform framing, lyric setup/timing surfaces, and save/export feedback. Extended the identity to Scan, Add/Edit forms, archive selection, menus, startup/empty states, toasts and shared dialogs. Removed the obsolete inline dark-gray New Song heading. Presentation lives in `static/iris/studio-editorial.css`; cutting, timing, transport, project IDs, save/export formats, and backend owners are unchanged.

Pass 6 verification: isolated browser checks exercised saved-clip grouping/search/filter/sort, bounded synthetic playback, stale-source guards, dirty/discard behavior, new-clip identity, boundary locks, fixed-window fine adjustment, lyric selection/timing/edit undo, actual client-generated clip-relative LRC download, save failure/retry payloads, the existing save-to-Clip-Tracker return route, saved-project reopening, and audio-download requests. Inspected cutting/timing renders at 1440, 960, 680 and 400px. Full-template checks exercised Add/Edit title validation and field ownership, archive selection without file operations, Scan category expansion, scan failure/retry and health-error feedback, reduced motion, and wide/narrow layouts. Shared-shell, Library/Review/player/song sheets, Releases/scheduling, calendar/social toggles and Video Library regressions passed with the completed styles loaded. Studio logic and clip-count refresh suites, JavaScript parsing and CRLF-aware whitespace checks passed. All browser writes used synthetic fixtures. Actual LRCGen inference, backend WAV rendering/persistence, managed-file operations, real media compatibility and packaged-app behavior were not exercised.

Post-pass refinements requested by the user: reused the one live masthead (including existing listeners, counts and artwork) across Studio, Clip Tracker and Video Library, restoring it to the app grid on exit. Direct navigation respects Studio's unsaved-change confirmation. Video thumbnails/names now open a separate floating mini player with native video controls, independent close/Escape/focus handling, error feedback and an explicit Posting plan link; existing card Posting plan controls still open the per-video records. Reduced latest-drop artwork from large panels to compact 104px/76px covers and tightened titles. Removed Clip Tracker's explicit 18% mascot-opacity rule while retaining click-through behavior.

Refinement verification: full-template navigation checks passed with the same live masthead and matching bounds across workspaces at 1440, 960, 680 and 400px, including cancel/accept of dirty Studio navigation and full mascot opacity. Gallery checks passed with the actual masthead, clicked-version mini playback, same-player resume, close/Escape/focus, explicit posting details and queued draft isolation. Release, calendar/social toggles, Library/Review/player/song sheets, Studio logic and clip-count regressions passed. The mascot interaction/recovery check passed in Clip Tracker. These remain synthetic-fixture checks; real-library and packaged-app acceptance are separate.

Additional Video Library refinement: song collections now start collapsed on entry, preserve the user's open/closed choices through filtering/refresh, and expand when following an explicit song-collection link. Removed card staggering and varying thumbnail ratios in favor of an aligned grid with consistent preview dimensions. The mini player opens centered, moves by dragging its header, stays within the viewport, and clamps after resizing; new previews recenter. Pointer capture and resize observers are cleaned up on close. Fixture browser checks passed for default collapse, native expand/collapse and refresh, equal preview alignment, centered playback, real pointer dragging, edge clamping, resize, close/focus and existing per-video posting ownership at desktop and narrow widths. JavaScript parsing, clip logic/count checks and CRLF-aware whitespace checks passed.

Detail-panel correction requested by the user: the working order is Show video in Explorer, social posting sections, then video preview. The song-collection link follows the video/version area. Video versions is a native collapsible section that starts closed whenever details open, retains its expanded state while selecting a version, and contains the existing add/edit/preferred/replace controls. Calendar/gallery fixture checks passed for the order, initial collapse, version selection, media continuity and posting draft isolation; parsing and CRLF-aware whitespace checks passed. Preserve this working order in later styling changes.

Further detail-panel simplification requested by the user: video preview/versions, song clip navigation, the song video-collection link and notes now share one bottom section, “Videos, song clips & notes,” closed on normal detail entry. Existing explicit Watch actions reveal their video; collapsing the section pauses its media. Removed the Scheduled on and Post link inputs from social posting sections without clearing their saved values. Kept Planned for as the existing date-entry control for placing a new plan on the calendar. Calendar and gallery fixture regressions passed for collapsed grouping, version editing, posting ownership, playback and links; caption-edit checks preserve stored scheduled timestamps and post URLs.

Header-space refinement requested by the user: reduced masthead height and excess page-heading padding, centered main page titles with their page actions immediately underneath, and allowed the action rows to use the available width before wrapping. Kept working filters, tabs, detail headings and editor controls in their established positions. Full-template shell, Library, Releases and secondary-screen fixture checks passed, along with standalone calendar and Video Library regressions, across desktop and narrow widths down to 400px. Release calendar keyboard activation was exercised where the draggable mascot overlapped a date. CRLF-aware whitespace checks passed. Running-app and packaged acceptance remain separate.

Calendar sidebar correction: moved the Calendar/Video library/Songs tabs, search, artist filters and month navigation into a left control column on desktop. Replaced fixed-height, internally scrolling day cells with content-sized rows so release tiles and social controls remain fully visible. Available window height is now a minimum calendar height rather than a clipping boundary; crowded months may grow. Narrow windows retain the stacked controls and readable calendar. Full-template shell, calendar interaction and Video Library fixture checks passed; verified complete release tiles at 720/1000px heights, side-by-side details, existing social toggle/autosave ownership, navigation and narrow layouts. JavaScript parsing and CRLF-aware whitespace checks passed. Real-library and packaged-app acceptance remain separate.

2026-10-19 social progression fix: the details-panel Scheduled button now closes the completed platform and opens/focuses the next unscheduled platform, using the same progression helper as calendar social toggles. The helper reads current per-video drafts so rapid scheduling skips pending completed platforms; all sections close when every platform is scheduled. Calendar fixture regressions passed for panel progression, skipping completed platforms, final completion, video-owned writes, calendar toggles, date retention, media continuity and save retry. JavaScript parsing and CRLF-aware whitespace checks passed.

2026-10-19 player placement: moved only the selected video player out of the collapsed extras section, immediately below Platforms. Video versions, song clips, collection navigation and notes remain in their existing collapsed area; Watch no longer opens that area. Calendar and Video Library fixture checks passed for initial player visibility, independent playback while collapsing extras, version selection, save continuity, and existing social progression/ownership. JavaScript parsing and CRLF-aware whitespace checks passed.

2026-10-20 month navigation: replaced small arrow-only controls with labeled Previous/Next buttons and added a Jump to month picker beside the calendar, retaining Today. Fixture browser checks passed for direct month selection, December/January rollover in both directions, returning to the current month, calendar social interactions, drawer playback and narrow layouts. JavaScript parsing and CRLF-aware whitespace checks passed.

2026-10-20 busy-day compact tiles: days with three or more currently visible video entries show all entries as artist-colored time squares. Clicking or pressing Enter expands only that video into the existing title/social card; its collapse control returns it to a square. Expansion survives rerenders and never changes posting state. Artist/search filtering determines the threshold; one or two visible entries keep full cards. Calendar fixture checks passed for four-entry days, exact three/two thresholds, per-video expansion/collapse, keyboard access, filtered counts, existing social ownership/autosave and narrow-width bounds. JavaScript parsing and CRLF-aware whitespace checks passed.

2026-10-20 release schedule summary: added a prominent local release time and full weekday/date above Show this video in folder in the Clip Tracker details panel. Uses the selected video platform plans and selected calendar day; differing platform times are grouped and labeled, with no invented date for unplanned videos. Refreshes with date/state edits and autosave. Calendar fixture checks passed for placement, exact local day/time, differing social times, selected-day ownership, existing scheduling progression and playback. JavaScript parsing and CRLF-aware whitespace checks passed.

2026-10-20 release toolbar cleanup: removed Needs a clip and its obsolete filter handler/predicate. Renamed the release shortcut, shared navigation, workspace heading and Studio links from Clip Tracker to Clip Calendar while retaining existing routing and IDs. Release and full-template navigation fixture checks passed at desktop and narrow sizes; parsing and CRLF-aware whitespace checks passed.

2026-10-20 native video drag: added a primary Drag video to upload handle with a much smaller Explorer button on its right. Desktop pointer dragging passes the selected clip/video IDs to a pywebview bridge, resolves the owned existing video within the clips library, and creates a Windows FileDrop operation limited to Copy. Missing/unowned/outside-library files are rejected; cancellation and errors release the drag lock. Browser-only mode keeps native drag disabled with an explanatory tooltip. The desktop launcher exposes the bridge after restart. Fourteen isolated Python video-version/native-data tests passed, including real Windows file-drop data creation with an intercepted drop target; calendar pointer/bridge identity and Video Library fixture regressions passed. Python/JavaScript parsing and CRLF-aware whitespace checks passed. Actual cross-process drops onto social upload pages remain a live desktop acceptance check; no upload or live-file mutation was performed.

2026-10-20 compact social scheduling control: replaced the Not planned/Planned/Scheduled button strip with a Scheduled checkbox in a small action column directly above caption Copy. Checked saves Scheduled and advances to the next unscheduled social; unchecked saves Planned, preserves the existing date, and keeps that platform open. The action stack fits within the existing caption textarea height, removing the full-width state strip. Existing unplanned records remain intact until explicitly changed. Calendar and Video Library fixture checks passed for state transitions, date preservation, progression, draft/video ownership, copy-column bounds and playback; parsing and CRLF-aware whitespace checks passed.

2026-10-21 navigation attention: Clip Calendar is now the second workspace in DOM/keyboard/visual order. Added a notification badge for saved platform plans whose local due time has passed while still Planned. A lightweight database-only endpoint counts distinct overdue video entries, includes legacy clip-only plans and ignores obsolete legacy history once video versions own the posts. The shared badge polls every 30 seconds while visible, refreshes on focus and successful posting saves, preserves its last state on read failure, and times out stalled reads. It slowly pulses over 3.6 seconds; reduced-motion users receive a static badge. Backend overdue/confirmation/future/legacy tests and full-template navigation plus calendar fixture regressions passed; parsing and CRLF-aware whitespace checks passed. Restart Iris to load the new backend endpoint.

2026-10-21 overdue visibility correction: read the running local Iris attention endpoint without changing posts; it correctly reported one overdue video. The original pulse only appeared on the top navigation badge while calendar socials remained gold. Added an exclamation warning and slow outline pulse directly on overdue calendar cards, a pulse on their specific late social icons, and an overdue marker/pulse on compact time squares. Completed cards remove the warning; reduced motion keeps it static. Fixture regression reproduced unchecking Scheduled on a past-due video and verified card/icon animation, warning removal after all platforms are confirmed, date retention and existing ownership/playback behavior. Parsing and CRLF-aware whitespace checks passed; no live posting records were changed.

Design reference: the agreed editorial direction in `iris-whole-app.html`, with the user's later requirement to retain the existing calendar social controls. Mockups illustrate composition; they are not a replacement specification for existing functionality.

## Intended result

Give Iris a consistent visual identity across Library, Review, Releases, Studio, Clip Calendar, Video Library, and their detail panels. The identity should come from typography, composition, spacing, geometry, and imagery as well as color.

Use a deep black foundation, expressive serif display type, restrained sans-serif controls, fine geometric linework, cyan/magenta accents, and selective gold details. Keep working areas calm, text legible, and actions recognizable. Do not use the reference image's butterfly, cocoon, background words, or literal imagery. Avoid replacing the current rounded UI with another collection of interchangeable decorated boxes.

Use prominent editorial headings on browsing screens and compact headings in Studio and open-panel working states. Keep decorative artwork out of control hit areas. Use actual cover artwork and video thumbnails where available; the mockups' sample imagery, lyrics, counts, waveform, and dates do not become app content.

## Behavior and ownership boundaries

- Keep app launch behavior: Releases, Out tab. Calendar remains the clip tracker's landing view.
- Make the existing Videos entry a dedicated Video Library, with artist filtering and expandable song collections. Retain separate access to sound clips through the song/clip organization and Studio.
- Preserve calendar tile content, artist identity, four social icons, and the existing Planned/Scheduled toggle interaction. First click opens the corresponding video/day details; another click while that context is open toggles that social's state. Retain planned dates. Inactive socials remain visibly inactive.
- Preserve the distinction between a recorded plan and a confirmation that the user scheduled it on the platform. Do not turn this redesign into posting/upload automation.
- Keep existing save queues, error/retry indicators, draft flushing, planned titles, descriptions, links, notes, dates, preferred video handling, and per-video platform records.
- Preserve song IDs and recording/version identity, clip IDs, video IDs, file identity, asset paths, and existing API/data ownership. No database migration is expected; reassess separately if a real requirement emerges.
- Keep all current artists, filters, sort options, review decisions, archive behavior, release actions, player controls, precision seeking, lyric timing, and export actions. Mockup simplifications do not authorize feature removal.
- Keep actual dates on all weekdays. Friday styling is a visual cue for the usual release day; it does not move dates, block other days, or create automatic scheduling rules.

## Implementation passes

### Pass 1 — Shared visual system and app shell

Establish display and body typography, spacing, surfaces, dividers, buttons, inputs, focus states, and restrained accent rules. Bundle the chosen licensed display font locally, matching the existing local-font approach rather than depending on Google Fonts at runtime.

Introduce the editorial masthead and shared screen navigation while retaining the current screen owners and entry points. Keep Library filters in Library and clip controls in the clip tracker. Add static geometric linework as a reusable decorative element. Adapt navigation and headings to narrower windows and long titles.

Owners: `templates/index.html`, `static/iris/iris.css`, local font assets. Touch navigation code in `static/js/controls.js` and `static/js/workspace.js` only where needed to connect the new shell. Preserve launch behavior and workspace restoration.

Acceptance: every existing screen remains reachable; active navigation is correct; no screen/filter restoration or keyboard regressions; decorative elements cannot intercept input. Establish a baseline of existing check results before changing shared markup.

### Pass 2 — Clip calendar and open day/video details

Apply the new calendar framing around the existing tile/social controls. Preserve the internal behavior of `clipsChipClick`, video/day selection, and the autosave queue. Keep planned artist colors and confirmed green social states recognizable. Retain tooltips and add accessible button names if markup changes require them.

Add a subtle Friday column/header treatment, including empty Fridays and months starting on any weekday. Keep today's marker, selected day, artist identity, planned states, scheduled states, and warnings distinct.

Design the open detail state as part of the screen: keep the calendar usable beside the panel at supported desktop widths. At smaller widths, reflow or use an accessible overlay without squeezing tiles into unusable cells. Reduce decorative/header height when the panel is open. Keep close, Escape, focus restoration, and saved calendar/search context intact.

Retain selected-video identity, platform sections, Planned/Scheduled controls, date/time, title, description, link, notes, sibling videos/clips, preview, folder access, and secondary file actions. Video selection must always identify which video's records are being edited. Keep real save/error/retry feedback visible.

Owners: `static/js/clips.js`, `static/iris/clips.css`; targeted presentation changes in `static/js/clips-autosave.js` and `static/js/clips-video-versions.js` only if required.

Acceptance: inspect the calendar both closed and open; first/second social clicks behave exactly as before; toggling does not move a tile or change its date; switching days/videos does not cross-write drafts; Friday styling survives month navigation; warnings and save failures remain visible.

### Pass 3 — Dedicated Video Library

Use the existing Videos entry and clip/video data to create an image-led browsing screen organized by artist and expandable song collections. Group recordings by song ID and show recording/version identity so identical titles cannot merge unrelated recordings.

Expose all video versions across a song's sound clips. Each card shows a real thumbnail, version name, sound-clip identity, duration, and relevant plan state. Use a restrained staggered composition where space permits, with a regular readable layout at smaller widths or higher density. Do not make essential details hover-only.

Selecting a video opens a usable preview and its own platform records. Provide clear links between calendar entries, a song's complete video collection, the relevant sound clip, and Studio. Reuse existing upload, replace, rename, preferred version, and folder actions. Include search, artist filtering, missing-file states, no-video states, and thumbnail fallbacks.

Owners: `static/js/clips.js`, `static/js/clips-video-versions.js`, `static/iris/clips.css`, existing Videos navigation in `templates/index.html`. Split a presentation module only if it makes ownership clearer; do not introduce another video store.

Acceptance: every existing video is reachable; recordings remain distinct; correct media and platform records open; switching versions preserves playback/draft behavior; preferred status and rename identity remain correct; Calendar remains the tracker's primary view.

### Pass 4 — Library, song details, player, and Review

Carry the identity into the song list, artist filtering, selected-song inspector, full song sheet, and shared player. Use compact rows for scanning and more expressive typography/artwork for the selected recording. Keep long titles, version labels, metadata, lyrics, style, and action menus legible with the inspector open.

Make Review a focused listening/decision screen while retaining queue navigation, existing decision meanings, standout/favorite controls, keyboard behavior, and archive safeguards. Preserve Library state when entering and leaving Review. Keep player position/volume and fine-seek behavior governed by existing playback code.

Owners: `static/iris/iris.css`, `static/js/library.js`, `static/js/review.js`, `static/js/song-sheet.js`, `static/js/player.js`, and existing detail-rendering owners discovered during implementation.

Acceptance: filters and sorts still work together; recording selection and details agree; review decisions target the correct song; leaving sheets restores focus; playback, fine seek, and lyrics editing work with the new layout.

### Pass 5 — Releases and release/day sheets

Style release lists as editorial date groups with clear Out, Scheduled, and Planned views, next-release information, clip coverage, and current release actions. Retain all artists and current slot/held behavior.

Style the release mini-calendar, selected-day state, scheduling sheet, and song details as part of the same design. Carry a subtle Friday cue into song-release calendars where useful, distinguishing it from actual scheduled songs. Keep these song-release details separate from the clip calendar's per-video social plans.

Owners: `static/js/releases.js`, `static/js/release-calendar.js`, `static/js/schedule.js`, `static/js/song-sheet.js`, `static/iris/iris.css`.

Acceptance: date selection and schedule/change-date flows remain correct; Out/Scheduled/Planned counts and selected tabs agree; clip counts refresh from Studio; opening/closing details retains the user's view; release dates and artist assignments remain accurate.

### Pass 6 — Studio and complete-app consistency

Apply a compact version of the shared shell to Saved clips, cutting, and Lyrics & timing. Keep the editor's working area dominant. Style grouped saved projects, waveform, selected boundaries, transport, precision controls, clip naming, lyric rows, and save/export feedback without replacing the existing editing algorithms.

Retain waveform interaction, start/end locking, fine seeking, selection playback, lyric setup/editing, alignment status, undo, save/discard handling, audio export, timed lyric formats, and return links. Keep sound-clip creation separate from video-version management.

Finish secondary surfaces: Add/Edit song, Library Scan, filter menus, archive controls, startup/loading, empty/error states, toasts, confirmation dialogs, and file/missing-media states. They need the same typography and control system even when they do not need expressive hero layouts.

Owners: `static/js/studio.js`, `static/js/studio-browser.js`, `static/js/studio-timeline.js`, `static/js/studio-lyrics.js`, `static/iris/studio.css`, `static/iris/studio-browser.css`, and the existing owners of secondary surfaces.

Acceptance: saved clips reopen correctly; audio/lyric boundaries and exports remain intact; editor tools fit when panels are open; save/discard actions still work; other screens receive updated clip counts.

## Verification and pass boundaries

Before implementation, record current targeted test results and the working-tree baseline. Preserve unrelated untracked wheel files and user changes. Each pass ends with its relevant checks and a live rendered review before moving to the next authorized pass.

Use existing targeted suites: clips, clip organizer, social plans/autosave, video versions/UI, Studio/browser, review queue, releases, and clip-count refresh. Select only those relevant to the pass. Add meaningful regressions for changed navigation, Friday date classification, correct video ownership, or panel/toggle interactions; do not add tests merely asserting decorative CSS.

Visually exercise actual data at wide desktop and narrower window sizes, with long names, multiple artists, same-title recordings, multiple videos, empty results, missing files, and error states. Verify keyboard access, focus restoration, readable contrast, reduced motion, and usable controls with the details panel open. Validate fonts and imagery without a network connection.

Use test data or a fixture for mutations during validation. Do not change real release plans, review decisions, lyrics, or source files merely to prove UI behavior.

Final completion requires rendered screens and exercised interactions. Parsing, mockup simulations, or passing backend tests alone do not establish visual acceptance, actual media playback, or packaged-app behavior. Record any remaining live/device/package validation separately.

All six implementation passes are complete. Remaining acceptance is review in the running app with the real library and packaged environment; fixture checks do not establish those outcomes.
