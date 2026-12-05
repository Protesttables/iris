# Iris mascot change log

Code: `static/js/mascot.js`, styles in `static/iris/iris.css` (mascot rules plus the appended Phase 0 to 6 blocks), markup `#irisMascot` in `templates/index.html`, art in `static/iris/mascot/` (`poses/` holds 29 frames). Checkpoints: `backups/mascot-phase*-checkpoint-20261023/` (each holds the files as they were BEFORE that phase). The `v='m9'` query on the mascot.js and iris.css links in index.html is a cache-buster: bump it after future edits if the app shows stale behavior.

Settings and debug (right-click him or Ctrl+Alt+M): energy Off / Chill / Normal / Hype, speech bubbles on/off, "Play every reaction", "Reset his memory". Console: `IrisMascot.demo()`, `.mood()`, `.music()`, `.peek()`, `.react('event')`.

## Phase 0: foundation
Reaction registry and `IrisMascot.react()`, energy/voice settings (localStorage `iris.mascot.settings`), per-minute speech budget, demo mode, settings menu.

## Phase 1: voice and app awareness
Multi-line queued bubble that types out, flips away from edges, and stays inside the window. Shuffled-deck line bank (no repeats until every line is used). He watches the app's own non-GET `/api/` calls via a `window.fetch` wrapper: clip posted / all four platforms / ready / overdue, review keep / maybe / archive / undo / streak, queue empty / big, song deleted, scan and import finished, release export and tracking, phone sync, Studio aligned / export / new project, first launch of the day, late night, long quiet, same-song loops, track start. Read-only numbers from `/api/stats` and `/api/clips/attention`.

## Phase 2: mood and memory
Energy, boredom, affection (localStorage `iris.mascot.mood`), decay with time away. Moods: content, restless, sleepy, grumpy, smug, which bias idle moves and timing. Hold-to-pet, grumpy refusals, meltdown cooldown that grows per day and costs affection, session counters in wake-up lines.

## Phase 3: music
Dance style by artist (Stillwater Pace smooth, Protest V hard), tempo tiers from the tracked beat, drop and breakdown detection from analyser loudness, note and sparkle colors from the song's generated cover palette, tempo reset per track, Studio lyric peek.

## Phase 4: motion detail and new poses
Pose cross-fade, breathing, mood eyes and good-news/annoyed expressions. 13 new frames: wave, thumbsup, shrug, facepalm, sit, sleepcurl, run, carrybox, flinch, typing, reading, drumming, peek. They load only if the file exists. Reactions are mapped to them in `ACT_UPGRADES`. Not yet triggered anywhere: run, drumming, flinch (art is installed).

## Phase 5: UI-aware antics
Edge peeking (left or right, 150 s cooldown), sitting on quiet stretches, typing along when you type, long-job behavior (carry box on import, tap at 5 s, sit at 25 s).

## Phase 6: polish
Idle frame throttling (about 20 fps when standing still), hidden-window guards on every timer, bubble kept inside the window, menu focus returns to him on close, demo covers all new poses, cache-busting, this log.

## Phase 7: personality depth
About 90 new lines across existing events (shuffled decks, so no repeats until each is used). Running bits stored in localStorage `iris.mascot.bits`: day streaks and broken streaks, queue rivalry (daily queue snapshot compared to the last one), per-song play counts (a play counts after 30 s) with a "play number N" callout and a most-played callout, poke tally milestones, late nights per week, three undos in one session. At most one daily bit, fired about 15 s after launch. Poses: drumming on the rock dance and on drops, flinch on waking and on a sudden loud start from quiet, run when you come back after 8+ minutes away (he runs in from the right edge, with a welcome-back line).

## Phase 8: quiet mode, release days, drag pose
Quiet mode: while the Studio or Clip Calendar panel is open he stops ambient lines, fidgeting, wandering and peeking (events for studio, clips, jobs, errors, pokes and release days still get through; idle timing is 3x slower). Release days: reads `/api/releases/board` once a day, says something on release day (with the title) and the day before, and a dry line when no Friday is scheduled. Play counts are keyed by song id, so same-title songs stay separate. New `held` pose (arms up, legs dangling) shown while you drag him.

## Phase 9: throwing, and dragging in the Clip Calendar
Removed the CSS rule that made him unclickable while the Clip Calendar was open. Release while moving (over about 380 px/s) and he flies: gravity, wall and floor bounces with squash, sliding friction, tumbling spin. Distance follows release speed (capped at 3600 px/s). The player bar is a ledge he lands on. Throw lines and a "not a ball" line after 5 throws in a minute; 3 throws in a row leave him dizzy. He walks home about 4 s after he stops. Catching him mid-air works. Reduced motion skips the physics.

## Known gaps and ideas
- No hover reactions on specific buttons and no perching on panels or the player bar (needs per-screen layout anchors).
- Studio playback uses a separate audio element, so he does not dance during it.
- Scan and import lines are generic because the scan result shape was not inspected.
- Drop and breakdown thresholds were tuned on synthetic audio. Adjust `sectionTick` after real listening.

## Phase 10: page interaction
- Overlay-only effects (#mascotFx): glow ring, knock, sparkles, sticker on whitelisted Library/Review targets; hover glance at player title, review cards, song rows.
- Gated: Normal/Hype energy, idle, not Studio/Clip Calendar, not typing/playing/dialog. 40 s cooldown, 20% per idle move. Console: IrisMascot.touch().
- Cache-bust now v='m10'. Perching not built.
