package dev.openbot.downloads

import androidx.core.net.toUri
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/** Saving to Downloads, for JavaScript. It runs off the main thread, as async functions do. */
class DownloadsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("OpenBotDownloads")
    AsyncFunction("save") { source: String, name: String, mime: String ->
      val context = appContext.reactContext
        ?: throw CodedException("ERR_NO_CONTEXT", "The app isn't ready to save files.", null)
      val path = source.toUri().path
        ?: throw CodedException("ERR_SOURCE", "The file to save isn't on the phone.", null)
      try {
        Downloads(context.contentResolver).save(File(path), name, mime)
      } catch (error: Exception) {
        throw CodedException("ERR_SAVE", "Couldn't save it to Downloads: ${error.message}", error)
      }
    }
  }
}
