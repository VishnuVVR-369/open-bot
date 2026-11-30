import { requireNativeModule } from "expo";

/**
 * The phone's Downloads folder, written through Android's media store (`Downloads.kt`): no
 * permission, and the file shows in the Files app and stays when open-bot is uninstalled.
 */
interface Downloads {
  /**
   * Copies a file the app holds (a `file://` URI in its cache) into Downloads as `name`, and
   * answers the name it got there: Android numbers a name that's taken, "notes (1).md".
   */
  save(source: string, name: string, mime: string): Promise<string>;
}
export default requireNativeModule<Downloads>("OpenBotDownloads");
