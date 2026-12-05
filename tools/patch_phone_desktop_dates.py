"""Add USB-only desktop date updates to the companion app."""
from pathlib import Path

root = Path(__file__).resolve().parents[2] / 'private_music_player'
src = root / 'app/src/main/java/com/prote/localmusic'
path = src / 'LibraryDatabase.kt'
text = path.read_text(encoding='utf-8')
if 'suspend fun updateAddedAt' not in text:
    text = text.replace('interface TrackDao {', '''interface TrackDao {
    @Query("UPDATE tracks SET addedAt = :addedAt WHERE uri = :uri")
    suspend fun updateAddedAt(uri: String, addedAt: Long): Int
''')
    path.write_text(text, encoding='utf-8')
(src / 'PhoneLibraryDates.kt').write_text('''package com.prote.localmusic

import android.content.Context
import android.os.Bundle
import android.util.Base64
import androidx.room.withTransaction
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.json.JSONArray

/** Only called after the provider has verified the USB shell caller. */
object PhoneLibraryDates {
    @JvmStatic
    fun apply(context: Context, encoded: String?): Bundle = runBlocking(Dispatchers.IO) {
        val result = Bundle()
        try {
            require(encoded != null && encoded.length <= 64000) { "Invalid date batch" }
            val batch = JSONArray(String(Base64.decode(encoded, Base64.DEFAULT), Charsets.UTF_8))
            require(batch.length() in 1..75) { "Invalid date batch size" }
            val db = LibraryDatabase.get(context)
            val count = db.withTransaction {
                val byName = db.tracks().getAll().groupBy { FavoritesSyncProvider.fileName(it.uri) }
                val requests = (0 until batch.length()).map { index ->
                    val item = batch.getJSONObject(index)
                    val name = item.getString("name")
                    val date = item.getLong("addedAt")
                    require(name.isNotBlank() && !name.contains('/') && !name.contains('\\\\') && date > 0) { "Invalid song date" }
                    val track = byName[name]?.singleOrNull() ?: error("Recording missing or ambiguous: $name")
                    track.uri to date
                }
                require(requests.map { it.first }.distinct().size == requests.size) { "Repeated recording" }
                requests.sumOf { (uri, date) -> db.tracks().updateAddedAt(uri, date) }
            }
            result.putInt("updated", count)
        } catch (e: Exception) {
            result.putString("error", e.message ?: "Date sync failed")
        }
        result
    }
}
''', encoding='utf-8')
path = src / 'FavoritesSyncProvider.java'
text = path.read_text(encoding='utf-8')
if 'PhoneLibraryDates.apply' not in text:
    text = text.replace('        return super.call(method, arg, extras);', '        if ("sync_dates".equals(method)) return PhoneLibraryDates.apply(getContext(), arg);\n        return super.call(method, arg, extras);')
    text = text.replace('            result.put("title_refresh", true);', '            result.put("title_refresh", true);\n            result.put("date_sync", true);')
    text = text.replace('        JSONArray files = new JSONArray();', '        JSONArray files = new JSONArray();\n        JSONObject dates = new JSONObject();')
    text = text.replace('''                    try (Cursor c = db.rawQuery("SELECT uri FROM tracks", null)) {
                        while (c.moveToNext()) files.put(fileName(c.getString(0)));
                    }''', '''                    boolean hasDates = db.getVersion() >= 7;
                    try (Cursor c = db.rawQuery(hasDates ? "SELECT uri, addedAt FROM tracks" : "SELECT uri FROM tracks", null)) {
                        while (c.moveToNext()) {
                            String name = fileName(c.getString(0));
                            files.put(name);
                            if (hasDates) dates.put(name, c.getLong(1));
                        }
                    }''')
    text = text.replace('            result.put("files", files);', '            result.put("files", files);\n            result.put("added_dates", dates);')
    path.write_text(text, encoding='utf-8')
path = root / 'app/build.gradle.kts'
text = path.read_text(encoding='utf-8').replace('versionCode = 24', 'versionCode = 25').replace('versionName = "0.2.21"', 'versionName = "0.2.22"')
path.write_text(text, encoding='utf-8')
print('Phone desktop date sync added; version 0.2.22')
