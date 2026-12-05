"""Add persistent phone-library arrival dates and a small sort selector."""
from pathlib import Path
import shutil

root = Path(__file__).resolve().parents[2] / 'private_music_player'
src = root / 'app/src/main/java/com/prote/localmusic'
backup = root / '_backup_recently_added_20261024'
backup.mkdir(exist_ok=True)

def edit(name, replacements):
    path = src / name
    if not (backup / name).exists():
        shutil.copy2(path, backup / name)
    text = path.read_text(encoding='utf-8')
    for old, new in replacements:
        if old not in text:
            raise RuntimeError('Missing anchor in ' + name + ': ' + old[:70])
        text = text.replace(old, new, 1)
    path.write_text(text, encoding='utf-8')

edit('LibraryDatabase.kt', [
    ('val sizeBytes: Long = -1,', 'val sizeBytes: Long = -1,\n    @androidx.room.ColumnInfo(defaultValue = "0") val addedAt: Long = 0,'),
    ('version = 6,', 'version = 7,'),
    ('        fun get(context: Context): LibraryDatabase', '''        val MIGRATION_6_7 = object : Migration(6, 7) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL("ALTER TABLE tracks ADD COLUMN addedAt INTEGER NOT NULL DEFAULT 0")
                // Historical arrival dates were not recorded. Use available file dates once.
                db.execSQL("UPDATE tracks SET addedAt = CASE WHEN modifiedAt > 0 THEN modifiedAt ELSE 0 END")
            }
        }

        fun get(context: Context): LibraryDatabase'''),
    ('MIGRATION_4_5, MIGRATION_5_6).build()', 'MIGRATION_4_5, MIGRATION_5_6, MIGRATION_6_7).build()'),
])
edit('LibraryController.kt', [
    ('                    val oldSelected = db.artistSelection().getAll()', '''                    val datedFound = retainLibraryAddedDates(db.tracks().getAll(), found, System.currentTimeMillis())
                    val oldSelected = db.artistSelection().getAll()'''),
    ('db.tracks().insertAll(found)', 'db.tracks().insertAll(datedFound)'),
])
(src / 'LibrarySort.kt').write_text('''package com.prote.localmusic

enum class LibrarySort(val label: String) {
    Title("Title A–Z"), RecentlyAdded("Recently added")
}

fun sortLibraryTracks(tracks: List<TrackEntity>, sort: LibrarySort): List<TrackEntity> {
    val titleOrder = compareBy<TrackEntity> { it.title.lowercase() }.thenBy { it.uri }
    return if (sort == LibrarySort.RecentlyAdded)
        tracks.sortedWith(compareByDescending<TrackEntity> { it.addedAt }.then(titleOrder))
    else tracks.sortedWith(titleOrder)
}

/** First discovery is stable even when a tag update changes the file modification date. */
fun retainLibraryAddedDates(previous: List<TrackEntity>, scanned: List<TrackEntity>, now: Long): List<TrackEntity> {
    val old = previous.associateBy { it.uri }
    return scanned.map { track ->
        val existing = old[track.uri]
        track.copy(addedAt = when {
            existing == null -> now
            existing.addedAt > 0 -> existing.addedAt
            existing.modifiedAt > 0 -> existing.modifiedAt
            else -> 0L
        })
    }
}
''', encoding='utf-8')
edit('LibraryScreen.kt', [
    ('    var tabName by rememberSaveable', '''    val libraryPrefs = LocalContext.current.getSharedPreferences("library", android.content.Context.MODE_PRIVATE)
    var sortName by rememberSaveable { mutableStateOf(libraryPrefs.getString("song_sort", LibrarySort.Title.name)
        ?.takeIf { saved -> LibrarySort.entries.any { it.name == saved } } ?: LibrarySort.Title.name) }
    var showSortMenu by remember { mutableStateOf(false) }
    var tabName by rememberSaveable'''),
    ('    val displayPool = if (tab == BrowseTab.Favorites) pool.filter { it.uri in favoriteUris } else pool',
     '    val displayPool = sortLibraryTracks(if (tab == BrowseTab.Favorites) pool.filter { it.uri in favoriteUris } else pool, LibrarySort.valueOf(sortName))'),
    ('                if (tab != BrowseTab.Queue) Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {\n                    Text("${displayPool.size} songs",',
     '''                if (tab != BrowseTab.Queue) Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                    Text("${displayPool.size} songs",'''),
    ('                        color = LocalMusicColors.muted)\n                }\n\n                Box(modifier = Modifier.weight(1f))', '''                        color = LocalMusicColors.muted)
                    if (!showCutList && (tab == BrowseTab.Songs || tab == BrowseTab.Favorites || groupKey != null)) {
                        Box {
                            TextButton(onClick = { showSortMenu = true }) {
                                Text("Sort: ${LibrarySort.valueOf(sortName).label} ▾", fontSize = 12.sp)
                            }
                            DropdownMenu(expanded = showSortMenu, onDismissRequest = { showSortMenu = false }) {
                                LibrarySort.entries.forEach { choice ->
                                    DropdownMenuItem(text = { Text((if (sortName == choice.name) "✓ " else "") + choice.label) }, onClick = {
                                        sortName = choice.name
                                        libraryPrefs.edit().putString("song_sort", choice.name).apply()
                                        showSortMenu = false
                                    })
                                }
                            }
                        }
                    }
                }

                LaunchedEffect(sortName) {
                    songsListState.scrollToItem(0)
                    favoritesListState.scrollToItem(0)
                }
                Box(modifier = Modifier.weight(1f))'''),
])
test = root / 'app/src/test/java/com/prote/localmusic/LibrarySortTest.kt'
test.write_text('''package com.prote.localmusic

import org.junit.Assert.*
import org.junit.Test

class LibrarySortTest {
    private fun track(uri: String, title: String, added: Long, modified: Long = 1) =
        TrackEntity(uri, title, "SP", "Album", "Music", 1000, "audio/wav", modified, addedAt = added)

    @Test fun newestFirstWithStableAlphabeticTies() {
        val tracks = listOf(track("a", "Zulu", 10), track("b", "Bravo", 30), track("c", "Alpha", 30))
        assertEquals(listOf("c", "b", "a"), sortLibraryTracks(tracks, LibrarySort.RecentlyAdded).map { it.uri })
        assertEquals(listOf("c", "b", "a"), sortLibraryTracks(tracks.reversed(), LibrarySort.RecentlyAdded).map { it.uri })
    }

    @Test fun titleSortIsAlphabeticRegardlessOfArrival() {
        assertEquals(listOf("b", "a"), sortLibraryTracks(listOf(track("a", "Zulu", 30), track("b", "Alpha", 10)), LibrarySort.Title).map { it.uri })
    }

    @Test fun titleUpdatesAndRescansKeepOriginalArrivalDate() {
        val old = track("a", "Old title", 50, 20)
        val scanned = old.copy(title = "New title", modifiedAt = 999, addedAt = 0)
        val result = retainLibraryAddedDates(listOf(old), listOf(scanned), 1000).single()
        assertEquals(50L, result.addedAt)
        assertEquals("New title", result.title)
        assertEquals(999L, result.modifiedAt)
    }

    @Test fun genuinelyNewSongUsesDiscoveryTimeEvenWithOldFileDate() {
        val song = track("new", "New", 0, 2)
        assertEquals(1000L, retainLibraryAddedDates(emptyList(), listOf(song), 1000).single().addedAt)
    }

    @Test fun oldUndatedSongUsesPreviousFileDateBeforeTheUpdatedOne() {
        val old = track("a", "Song", 0, 50)
        assertEquals(50L, retainLibraryAddedDates(listOf(old), listOf(old.copy(modifiedAt = 999)), 1000).single().addedAt)
    }
}
''', encoding='utf-8')
device_test = root / 'app/src/androidTest/java/com/prote/localmusic/LoudnessDeviceTest.kt'
text = device_test.read_text(encoding='utf-8').replace('LibraryDatabase.MIGRATION_4_5, LibraryDatabase.MIGRATION_5_6).build()', 'LibraryDatabase.MIGRATION_4_5, LibraryDatabase.MIGRATION_5_6, LibraryDatabase.MIGRATION_6_7).build()')
text = text.replace('assertEquals(-1L, migrated.tracks().getAll().single().sizeBytes)', 'assertEquals(-1L, migrated.tracks().getAll().single().sizeBytes)\n            assertEquals(456L, migrated.tracks().getAll().single().addedAt)')
device_test.write_text(text, encoding='utf-8')
build = root / 'app/build.gradle.kts'
text = build.read_text(encoding='utf-8').replace('versionCode = 23', 'versionCode = 24').replace('versionName = "0.2.20"', 'versionName = "0.2.21"')
build.write_text(text, encoding='utf-8')
print('Added phone library sort and stable dates; version 0.2.21. Source backup:', backup)
