import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { manifestProblems } from "../../apps/mobile/scripts/check-egress-manifest.mjs";

const permission = (name, tag = "uses-permission") =>
  `<${tag} android:name="android.permission.${name}"/>`;

/** A merged manifest of a normal build (no Firebase) that passes, with `extra` in it. */
const manifest = (extra = "") => `<manifest>
  ${[
    "INTERNET",
    "ACCESS_NETWORK_STATE",
    "WAKE_LOCK",
    "FOREGROUND_SERVICE",
    "FOREGROUND_SERVICE_SPECIAL_USE",
    "RECEIVE_BOOT_COMPLETED",
    "POST_NOTIFICATIONS",
  ]
    .map((name) => permission(name))
    .join("\n  ")}
  ${extra}
  <application android:fullBackupContent="@xml/openbot_backup_rules" android:dataExtractionRules="@xml/openbot_data_extraction_rules">
    <service android:name="dev.openbot.egress.EgressService" android:foregroundServiceType="specialUse" android:exported="false">
      <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE" android:value="x"/>
    </service>
    <receiver android:name="dev.openbot.egress.BootReceiver"><intent-filter><action android:name="android.intent.action.BOOT_COMPLETED"/></intent-filter></receiver>
    <receiver android:name="dev.openbot.runprogress.RunProgressDismissReceiver" android:exported="false"/>
  </application>
</manifest>`;

describe("the merged manifest's guard", () => {
  it("passes a manifest with what the app needs and nothing it blocks", () => {
    assert.deepEqual(manifestProblems(manifest()), []);
  });

  // `<uses-permission-sdk-23>` asks for the permission on every phone the app runs on (Android 10
  // and later), but the guard only looked for `<uses-permission>`.
  it("finds a blocked permission however a library asks for it", () => {
    for (const extra of [
      permission("DETECT_SCREEN_CAPTURE"),
      permission("DETECT_SCREEN_CAPTURE", "uses-permission-sdk-23"),
      '<uses-permission android:maxSdkVersion="32" android:name="android.permission.READ_EXTERNAL_STORAGE"/>',
      '<uses-permission-sdk-23\n    android:name="android.permission.READ_MEDIA_IMAGES" />',
    ]) {
      const problems = manifestProblems(manifest(extra));
      assert.equal(problems.length, 1, extra);
      assert.match(problems[0], /^blocked permission \w+ is in the manifest$/);
    }
  });

  it("says what's missing", () => {
    const problems = manifestProblems(manifest().replace(permission("WAKE_LOCK"), ""));
    assert.deepEqual(problems, ["missing permission WAKE_LOCK"]);
  });
});
