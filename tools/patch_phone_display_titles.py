"""Hide trailing Suno UUIDs in phone display titles; preserve all file identities."""
from pathlib import Path
import shutil

root = Path(__file__).resolve().parents[2] / 'private_music_player'
src = root / 'app/src/main/java/com/prote/localmusic'
backup = root / '_backup_display_titles_20261025'
backup.mkdir(exist_ok=True)

def edit(name, replacements):
    path = src / name
    if not (backup / name).exists():
        shutil.copy2(path, backup / name)
    text = path.read_text(encoding='utf-8')
    for old, new in replacements:
        if old not in text:
            raise RuntimeError('Missing anchor: ' + name + ' ' + old[:60])
        text = text.replace(old, new)
    path.write_text(text, encoding='utf-8')

edit('LibraryOperations.kt', [
    ('/** Carry a filter across a rescan', '''private val sunoIdSuffix = Regex("""\\s*\\[[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\\]\\s*$""", RegexOption.IGNORE_CASE)

/** A display-only name. The original filename/URI remains the sync identity. */
fun displaySongTitle(title: String): String {
    val withoutArtist = titleWithoutArtistPrefix(title)
    return sunoIdSuffix.replace(withoutArtist, "").trimEnd().ifBlank { withoutArtist }
}

/** Carry a filter across a rescan'''),
])
edit('LibraryScanner.kt', [('title = titleWithoutArtistPrefix(', 'title = displaySongTitle(')])
edit('LibraryController.kt', [
    ('import kotlinx.coroutines.flow.StateFlow', 'import kotlinx.coroutines.flow.StateFlow\nimport kotlinx.coroutines.flow.map'),
    ('val tracks = db.tracks().observeAll()', 'val tracks = db.tracks().observeAll().map { rows -> rows.map { it.copy(title = displaySongTitle(it.title)) } }'),
])
edit('PlaybackController.kt', [
    ('import kotlinx.coroutines.flow.StateFlow', 'import kotlinx.coroutines.flow.StateFlow\nimport kotlinx.coroutines.flow.map'),
    ('val queue = database.playback().observeQueue()', 'val queue = database.playback().observeQueue().map { rows -> rows.map { it.copy(title = displaySongTitle(it.title)) } }'),
    ('title = item.mediaMetadata.title?.toString() ?: "Unknown title",', 'title = displaySongTitle(item.mediaMetadata.title?.toString() ?: "Unknown title"),'),
    ('title = player.currentMediaItem?.mediaMetadata?.title?.toString(),', 'title = player.currentMediaItem?.mediaMetadata?.title?.toString()?.let(::displaySongTitle),'),
    ('.setTitle(title)', '.setTitle(displaySongTitle(title))'),
])
edit('PlaybackService.kt', [('.setTitle(title)', '.setTitle(displaySongTitle(title))')])
test = root / 'app/src/test/java/com/prote/localmusic/DisplaySongTitleTest.kt'
test.write_text('''package com.prote.localmusic

import org.junit.Assert.*
import org.junit.Test

class DisplaySongTitleTest {
    private val id = "5a6e82be-c946-460e-b118-2bd39a404562"

    @Test fun hidesSunoIdAndLegacyArtistPrefix() {
        assertEquals("Velvet Trigger", displaySongTitle("PV_ Velvet Trigger [$id]"))
        assertEquals("Velvet Trigger", displaySongTitle("PV - Velvet Trigger [${id.uppercase()}]"))
        assertEquals("Velvet Trigger", displaySongTitle("Velvet Trigger [$id]"))
    }

    @Test fun keepsTakeAndVersionLabels() {
        assertEquals("Now It Multiplies (Take 2)", displaySongTitle("PV_ Now It Multiplies (Take 2) [$id]"))
        assertEquals("Song [Live]", displaySongTitle("SP - Song [Live]"))
        assertEquals("Song (2)", displaySongTitle("Song (2)"))
        assertEquals("Song v5.5", displaySongTitle("Song v5.5 [$id]"))
    }

    @Test fun doesNotStripArbitraryNumbersOrInternalBrackets() {
        assertEquals("Song 123abc", displaySongTitle("Song 123abc"))
        assertEquals("Song [not-a-suno-id]", displaySongTitle("Song [not-a-suno-id]"))
        assertEquals("Song [$id] reprise", displaySongTitle("Song [$id] reprise"))
    }

    @Test fun isIdempotentAndNeverErasesTheWholeName() {
        val title = "PV_ Song (Take 1) [$id]"
        assertEquals(displaySongTitle(title), displaySongTitle(displaySongTitle(title)))
        assertEquals("[$id]", displaySongTitle("[$id]"))
    }

    @Test fun displayCopiesKeepIdentityArtistAndAddedDate() {
        val track = TrackEntity("original-file-uri", "PV_ Song [$id]", "PV", "Album", "Music", 1000,
            "audio/flac", 50, sizeBytes = 100, addedAt = 25)
        val displayed = track.copy(title = displaySongTitle(track.title))
        assertEquals("Song", displayed.title)
        assertEquals(track, displayed.copy(title = track.title))
    }
}
''', encoding='utf-8')
path = root / 'app/build.gradle.kts'
text = path.read_text(encoding='utf-8').replace('versionCode = 25', 'versionCode = 26').replace('versionName = "0.2.22"', 'versionName = "0.2.23"')
path.write_text(text, encoding='utf-8')
print('Phone display title cleanup added; version 0.2.23. Original file identifiers preserved.')
