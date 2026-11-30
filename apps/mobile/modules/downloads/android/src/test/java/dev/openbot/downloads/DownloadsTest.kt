package dev.openbot.downloads

import android.content.ContentProvider
import android.content.ContentUris
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.webkit.MimeTypeMap
import androidx.test.core.app.ApplicationProvider
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.OutputStream
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A stand-in for Android's media store, as `Downloads` uses it: an insert gets the next id and
 * numbers a name that's taken, as the real one does.
 */
class StandInMediaStore : ContentProvider() {
  val rows = linkedMapOf<Long, ContentValues>()
  private var next = 1L

  override fun onCreate() = true

  override fun insert(uri: Uri, values: ContentValues?): Uri {
    val row = ContentValues(values)
    val name = row.getAsString(MediaStore.MediaColumns.DISPLAY_NAME)
    val taken = rows.values.map { it.getAsString(MediaStore.MediaColumns.DISPLAY_NAME) }.toSet()
    if (name in taken) row.put(MediaStore.MediaColumns.DISPLAY_NAME, "${name.substringBeforeLast('.')} (1).${name.substringAfterLast('.')}")
    val id = next++
    rows[id] = row
    return ContentUris.withAppendedId(uri, id)
  }

  override fun update(uri: Uri, values: ContentValues?, selection: String?, args: Array<out String>?): Int {
    val row = rows[ContentUris.parseId(uri)] ?: return 0
    row.putAll(values)
    return 1
  }

  override fun delete(uri: Uri, selection: String?, args: Array<out String>?): Int =
    if (rows.remove(ContentUris.parseId(uri)) != null) 1 else 0

  override fun query(
    uri: Uri,
    projection: Array<out String>?,
    selection: String?,
    args: Array<out String>?,
    sortOrder: String?,
  ): Cursor {
    val columns = projection ?: arrayOf(MediaStore.MediaColumns.DISPLAY_NAME)
    val cursor = MatrixCursor(columns)
    rows[ContentUris.parseId(uri)]?.let { row -> cursor.addRow(columns.map { row.get(it) }) }
    return cursor
  }

  override fun getType(uri: Uri): String? = null
}

/** Saving into Downloads on the oldest Android the app runs on (minSdk 29), and on Android 14. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29, 34])
class DownloadsTest {
  private val context = ApplicationProvider.getApplicationContext<android.app.Application>()
  private val collection = Uri.parse("content://$AUTHORITY/downloads")
  private lateinit var store: StandInMediaStore
  private val written = mutableMapOf<Long, ByteArrayOutputStream>()

  @Before fun setUp() {
    store = Robolectric.setupContentProvider(StandInMediaStore::class.java, AUTHORITY)
    // The types Android gives these extensions, whichever of them Robolectric already knows.
    shadowOf(MimeTypeMap.getSingleton()).apply {
      addExtensionMimeTypeMapping("pdf", "application/pdf")
      addExtensionMimeTypeMapping("json", "application/json")
      addExtensionMimeTypeMapping("md", "text/markdown")
      addExtensionMimeTypeMapping("zip", "application/zip")
    }
  }

  /** What `Downloads` writes into entry [id] lands in [written]; `failing` breaks halfway. */
  private fun streamFor(id: Long, failing: Boolean = false) {
    val stream = ByteArrayOutputStream().also { written[id] = it }
    val output: OutputStream =
      if (!failing) stream
      else object : OutputStream() {
        override fun write(b: Int) = throw IOException("No space left on device")
      }
    shadowOf(context.contentResolver)
      .registerOutputStream(ContentUris.withAppendedId(collection, id), output)
  }

  private fun source(name: String, text: String): File =
    File(context.cacheDir, name).apply { writeText(text) }

  @Test fun copiesTheFileIntoDownloadsAndShowsItWhenItsWhole() {
    streamFor(1)
    val name = Downloads(context.contentResolver, collection)
      .save(source("report.pdf", "%PDF-1.7"), "report.pdf")
    assertEquals("report.pdf", name)
    assertArrayEquals("%PDF-1.7".toByteArray(), written[1]!!.toByteArray())
    val row = store.rows[1]!!
    assertEquals("application/pdf", row.getAsString(MediaStore.MediaColumns.MIME_TYPE))
    assertEquals(Environment.DIRECTORY_DOWNLOADS, row.getAsString(MediaStore.MediaColumns.RELATIVE_PATH))
    // Pending (hidden from other apps) while it was written, then shown.
    assertEquals(0, row.getAsInteger(MediaStore.MediaColumns.IS_PENDING))
  }

  @Test fun givesEachFileTheTypeOfItsOwnExtensionSoAndroidKeepsItsName() {
    streamFor(1)
    streamFor(2)
    streamFor(3)
    val downloads = Downloads(context.contentResolver, collection)
    downloads.save(source("data.json", "{}"), "data.json")
    downloads.save(source("NOTES.MD", "# hi"), "NOTES.MD")
    downloads.save(source("trip.itinerary", "day 1"), "trip.itinerary")
    val types = store.rows.values.map { it.getAsString(MediaStore.MediaColumns.MIME_TYPE) }
    assertEquals(listOf("application/json", "text/markdown", "application/octet-stream"), types)
  }

  @Test fun answersTheNameAndroidGaveWhenTheNameIsTaken() {
    streamFor(1)
    streamFor(2)
    val downloads = Downloads(context.contentResolver, collection)
    downloads.save(source("notes.md", "one"), "notes.md")
    assertEquals("notes (1).md", downloads.save(source("notes.md", "two"), "notes.md"))
  }

  @Test fun leavesNothingBehindWhenTheCopyFails() {
    streamFor(1, failing = true)
    assertThrows(IOException::class.java) {
      Downloads(context.contentResolver, collection)
        .save(source("big.zip", "zip"), "big.zip")
    }
    assertTrue(store.rows.isEmpty())
  }

  @Test fun refusesAFileThatIsntThereAnymore() {
    assertThrows(IOException::class.java) {
      Downloads(context.contentResolver, collection)
        .save(File(context.cacheDir, "gone.txt"), "gone.txt")
    }
    assertTrue(store.rows.isEmpty())
  }

  private companion object {
    const val AUTHORITY = "dev.openbot.downloads.test"
  }
}
