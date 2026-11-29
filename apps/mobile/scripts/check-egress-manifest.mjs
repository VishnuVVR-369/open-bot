#!/usr/bin/env node
// Checks the merged Android manifest for what the phone connection needs (modules/egress), and
// run progress's receiver (modules/run-progress).
// CI runs it after building each variant:
//
//   node scripts/check-egress-manifest.mjs <merged AndroidManifest.xml> [--firebase] [--development]
//
// `scripts/check/egress-manifest.test.mjs` tests it (`pnpm test:scripts`).
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** What's wrong with a merged manifest, in words, for the variant the flags name. */
export function manifestProblems(xml, { firebase = false, development = false } = {}) {
  const failures = [];
  const check = (ok, message) => ok || failures.push(message);

  /** The element for a component, with its children, or null. */
  function component(tag, name) {
    const pattern = new RegExp(
      `<${tag}\\b[^>]*android:name="${name.replaceAll(".", "\\.")}"[^>]*?(?:/>|>[\\s\\S]*?</${tag}>)`,
    );
    return xml.match(pattern)?.[0] ?? null;
  }
  const has = (element, text) => element !== null && element.includes(text);

  for (const permission of [
    "INTERNET",
    "ACCESS_NETWORK_STATE",
    "WAKE_LOCK",
    "FOREGROUND_SERVICE",
    "FOREGROUND_SERVICE_SPECIAL_USE",
    "RECEIVE_BOOT_COMPLETED",
    "POST_NOTIFICATIONS",
  ])
    check(asksFor(xml, permission), `missing permission ${permission}`);

  // Blocked in app.config.ts: no library may bring them back. SYSTEM_ALERT_WINDOW is blocked too,
  // but a debug build's own manifest adds it back for React Native's dev overlay. Nor may anything
  // ask to be told of screenshots (DETECT_SCREEN_CAPTURE): the vault only hides itself from them
  // (modules/secure-screen). expo-screen-capture's listener, which needs it, crashed the app on
  // Android 14 once it was blocked.
  for (const permission of [
    "READ_EXTERNAL_STORAGE",
    "WRITE_EXTERNAL_STORAGE",
    "READ_MEDIA_IMAGES",
    "READ_MEDIA_VIDEO",
    "READ_MEDIA_AUDIO",
    "READ_MEDIA_VISUAL_USER_SELECTED",
    "DETECT_SCREEN_CAPTURE",
  ])
    check(!asksFor(xml, permission), `blocked permission ${permission} is in the manifest`);

  const service = component("service", "dev.openbot.egress.EgressService");
  check(
    has(service, 'android:foregroundServiceType="specialUse"'),
    "EgressService is not a specialUse service",
  );
  check(has(service, 'android:exported="false"'), "EgressService is exported");
  check(
    has(service, "android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"),
    "EgressService has no special use subtype",
  );
  check(
    has(component("receiver", "dev.openbot.egress.BootReceiver"), "BOOT_COMPLETED"),
    "no boot receiver",
  );

  check(
    xml.includes('android:fullBackupContent="@xml/openbot_backup_rules"') &&
      xml.includes('android:dataExtractionRules="@xml/openbot_data_extraction_rules"'),
    "the app doesn't use the phone connection's backup rules",
  );

  const messaging = component("service", "dev.openbot.egress.EgressMessagingService");
  const receiver = component("receiver", "dev.openbot.egress.EgressMessagingReceiver");
  const rnService = component(
    "service",
    "io.invertase.firebase.messaging.ReactNativeFirebaseMessagingService",
  );
  const rnReceiver = component(
    "receiver",
    "io.invertase.firebase.messaging.ReactNativeFirebaseMessagingReceiver",
  );
  if (firebase) {
    check(
      has(messaging, "com.google.firebase.MESSAGING_EVENT"),
      "EgressMessagingService doesn't get FCM messages",
    );
    check(
      has(receiver, "com.google.android.c2dm.intent.RECEIVE") &&
        has(receiver, 'android:permission="com.google.android.c2dm.permission.SEND"'),
      "EgressMessagingReceiver doesn't replace React Native Firebase's receiver",
    );
    check(rnService === null, "React Native Firebase's messaging service is still there");
    check(
      rnReceiver === null,
      "React Native Firebase's receiver is still there (it would start JavaScript)",
    );
  } else {
    check(
      messaging === null && receiver === null,
      "egress messaging components in a build without Firebase",
    );
  }

  // Run progress (modules/run-progress): only the app's own delete intents may reach it.
  check(
    has(
      component("receiver", "dev.openbot.runprogress.RunProgressDismissReceiver"),
      'android:exported="false"',
    ),
    "the run progress dismiss receiver is missing or exported",
  );

  const debug = component("receiver", "dev.openbot.egress.DebugWakeReceiver");
  if (development)
    check(
      has(debug, 'android:permission="android.permission.DUMP"'),
      "no DUMP-protected debug wake receiver",
    );
  else check(debug === null, "the debug wake receiver is in a non-development build");

  return failures;
}

/**
 * Whether the manifest asks for an Android permission, with `<uses-permission>` or with
 * `<uses-permission-sdk-23>` (asked for on Android 6 and later only, which is every phone the app
 * runs on), whatever the attributes' order.
 */
function asksFor(xml, permission) {
  const name = `android:name="android.permission.${permission}"`;
  return [...xml.matchAll(/<uses-permission(?:-sdk-23)?\b[^>]*>/g)].some(([tag]) =>
    tag.includes(name),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [path, ...flags] = process.argv.slice(2);
  if (!path) {
    console.error(
      "Usage: check-egress-manifest.mjs <AndroidManifest.xml> [--firebase] [--development]",
    );
    process.exit(2);
  }
  const firebase = flags.includes("--firebase");
  const development = flags.includes("--development");
  const failures = manifestProblems(readFileSync(path, "utf8"), { firebase, development });
  if (failures.length) {
    console.error(`${path}:\n${failures.map((failure) => `  - ${failure}`).join("\n")}`);
    process.exit(1);
  }
  console.log(
    `Manifest OK (${[firebase && "firebase", development && "development"].filter(Boolean).join(", ") || "normal, no firebase"})`,
  );
}
