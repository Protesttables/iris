"""Install the companion phone-side title refresh capability."""
from pathlib import Path

root = Path(__file__).resolve().parents[2] / 'private_music_player'
src = root / 'app/src/main/java/com/prote/localmusic'
provider = src / 'FavoritesSyncProvider.java'
text = provider.read_text(encoding='utf-8')
anchor = '    private String favoritesJson() {'
addition = '''    @Override
    public android.os.Bundle call(String method, String arg, android.os.Bundle extras) {
        int caller = Binder.getCallingUid();
        if (caller != SHELL_UID && caller != ROOT_UID && caller != Process.myUid()) {
            throw new SecurityException("Title sync is only available over USB (adb).");
        }
        if ("refresh_title".equals(method)) return PhoneTitleRefresh.refresh(getContext(), arg);
        return super.call(method, arg, extras);
    }

'''
if 'PhoneTitleRefresh.refresh' not in text:
    text = text.replace(anchor, addition + anchor)
    text = text.replace('result.put("version", 2);', 'result.put("version", 3);\n            result.put("title_refresh", true);')
    provider.write_text(text, encoding='utf-8')
dao = src / 'LibraryDatabase.kt'
text = dao.read_text(encoding='utf-8')
if 'suspend fun updateTitle' not in text:
    text = text.replace('interface TrackDao {', '''interface TrackDao {
    @Query("UPDATE tracks SET title = :title WHERE uri = :uri")
    suspend fun updateTitle(uri: String, title: String): Int
''')
    dao.write_text(text, encoding='utf-8')
(src / 'PhoneTitleRefresh.kt').write_text('''package com.prote.localmusic

import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.json.JSONObject

/** Desktop verifies tags before calling; preserve titles even for Android WAV readers. */
object PhoneTitleRefresh {
    @JvmStatic
    fun refresh(context: Context, encoded: String?): Bundle = runBlocking(Dispatchers.IO) {
        val result = Bundle()
        try {
            val request = JSONObject(String(Base64.decode(encoded ?: "", Base64.DEFAULT), Charsets.UTF_8))
            val name = request.getString("name")
            val expected = request.getString("title")
            require(name.isNotBlank() && !name.contains('/') && !name.contains('\\\\')) { "Invalid filename" }
            require(expected.isNotBlank()) { "Empty title" }
            val db = LibraryDatabase.get(context)
            val matches = db.tracks().getAll().filter { FavoritesSyncProvider.fileName(it.uri) == name }
            require(matches.size == 1) { "Recording is missing or ambiguous" }
            val track = matches.single()
            context.contentResolver.openFileDescriptor(Uri.parse(track.uri), "r").use {
                require(it != null) { "File is unavailable" }
            }
            require(context.getSharedPreferences("synced_titles", Context.MODE_PRIVATE)
                .edit().putString(track.uri, expected).commit()) { "Could not save title" }
            result.putInt("updated", db.tracks().updateTitle(track.uri, expected))
        } catch (e: Exception) {
            result.putString("error", e.message ?: "Title refresh failed")
        }
        result
    }
}
''', encoding='utf-8')
scanner = src / 'LibraryScanner.kt'
text = scanner.read_text(encoding='utf-8')
old = 'title = titleWithoutArtistPrefix(title ?: baseName),'
new = '''title = titleWithoutArtistPrefix(context.getSharedPreferences("synced_titles", Context.MODE_PRIVATE)
                .getString(uri.toString(), null) ?: title ?: baseName),'''
if old in text:
    scanner.write_text(text.replace(old, new), encoding='utf-8')
build = root / 'app/build.gradle.kts'
text = build.read_text(encoding='utf-8').replace('versionCode = 22', 'versionCode = 23').replace('versionName = "0.2.19"', 'versionName = "0.2.20"')
build.write_text(text, encoding='utf-8')
print('Phone title refresh sources updated; version 0.2.20')
