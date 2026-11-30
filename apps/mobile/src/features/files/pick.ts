import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { pickedDocument, pickedPhoto, type PickSource } from "./picked-files";
import type { PickedFile } from "./uploads";

/** What picking files gave: the files, nothing (you backed out), or why it couldn't. */
export type PickResult = { files: PickedFile[] } | { problem: string } | null;

/**
 * Opens the phone's own picker for `source`: the camera, your photos (up to `limit` at once), or
 * your files. The camera asks for its permission first.
 */
export async function pickFiles(source: PickSource, limit: number): Promise<PickResult> {
  if (source === "files") {
    const result = await DocumentPicker.getDocumentAsync({
      multiple: true,
      copyToCacheDirectory: true,
    });
    if (result.canceled) return null;
    return { files: result.assets.map(pickedDocument) };
  }
  if (source === "camera") {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted)
      return { problem: "Allow open-bot to use the camera in Android's settings." };
  }
  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: ["images"],
    quality: 0.85,
    allowsMultipleSelection: source === "photos",
    selectionLimit: limit,
  };
  const result =
    source === "camera"
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync(options);
  if (result.canceled) return null;
  const now = Date.now();
  return {
    files: result.assets.map((asset, index) => pickedPhoto(asset, { source, index, now })),
  };
}
