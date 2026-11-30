package dev.openbot.downloads

import android.content.ContentResolver
import android.content.ContentValues
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import java.io.File
import java.io.IOException

/**
 * Saves files into the phone's shared Downloads folder through the media store, which needs no
 * permission on Android 10 (the app's minSdk) and later. The entry stays pending, hidden from
 * other apps, until all of it is written; a copy that fails is removed, so nothing half-written
 * is ever left behind.
 */
class Downloads(private val resolver: ContentResolver, private val collection: Uri = DOWNLOADS) {
  /** Copies [source] into Downloads as [name], and answers the name Android gave it. */
  fun save(source: File, name: String): String {
    val mime = mimeTypeOf(name)
    if (!source.isFile) throw IOException("The file to save isn't on the phone anymore.")
    val pending = ContentValues().apply {
      put(MediaStore.MediaColumns.DISPLAY_NAME, name)
      put(MediaStore.MediaColumns.MIME_TYPE, mime)
      put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
      put(MediaStore.MediaColumns.IS_PENDING, 1)
    }
    val entry = resolver.insert(collection, pending)
      ?: throw IOException("Android didn't make a file in Downloads.")
    try {
      val output = resolver.openOutputStream(entry, "w")
        ?: throw IOException("Android didn't open the file in Downloads.")
      output.use { out -> source.inputStream().use { it.copyTo(out) } }
      val done = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
      resolver.update(entry, done, null, null)
    } catch (error: Exception) {
      runCatching { resolver.delete(entry, null, null) }
      throw error
    }
    return savedName(entry) ?: name
  }

  private fun savedName(entry: Uri): String? =
    resolver.query(entry, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)?.use {
      if (it.moveToFirst()) it.getString(0) else null
    }

  companion object {
    val DOWNLOADS: Uri = MediaStore.Downloads.EXTERNAL_CONTENT_URI

    /**
     * The type Android itself gives [name]'s extension. The media store adds an extension to a
     * name whose own doesn't match the type it's given ("data.json" as text/plain is saved as
     * "data.json.txt"), so the type comes from the name, and a name Android has no type for is
     * saved as plain bytes, which keeps it as it is.
     */
    fun mimeTypeOf(name: String): String {
      val extension = name.substringAfterLast('.', "").lowercase()
      return MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension)
        ?: "application/octet-stream"
    }
  }
}
