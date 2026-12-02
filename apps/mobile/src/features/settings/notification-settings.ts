import { CHANNELS, type ChannelId } from "../../push/payload";

/**
 * Notifications on this phone, as Settings shows them: Android's permission for the app, and each
 * of the app's channels, which the owner turns on or off in Android's settings. Platform-free, so
 * it's tested in Node.
 */

export interface NotificationAccess {
  /** Android lets the app show notifications at all. */
  permission: boolean;
  /** The channels the owner turned off; a channel Android doesn't list counts as on. */
  off: ReadonlySet<ChannelId>;
}

/** Channels whose notifications a teammate waits on: off, the teammate waits without you knowing. */
const NEEDS_YOU: ReadonlySet<ChannelId> = new Set(["approvals", "asking"]);

/** What Android said about the app's channels (Notifee's `getChannels()`), as `off`. */
export function offChannels(channels: { id: string; blocked: boolean }[]): Set<ChannelId> {
  const ours = new Set<string>(CHANNELS.map((channel) => channel.id));
  return new Set(
    channels
      .filter((channel) => channel.blocked && ours.has(channel.id))
      .map((channel) => channel.id as ChannelId),
  );
}

export interface NotificationSummary {
  label: string;
  /** Something a teammate may wait on doesn't reach this phone. */
  attention: boolean;
}

/** Settings' one line about notifications on this phone. */
export function notificationSummary(access: NotificationAccess): NotificationSummary {
  if (!access.permission)
    return {
      label: "Off for open-bot, so approvals and replies don't reach this phone",
      attention: true,
    };
  const off = CHANNELS.filter((channel) => access.off.has(channel.id));
  if (off.length === 0) return { label: "All on", attention: false };
  const attention = off.some((channel) => NEEDS_YOU.has(channel.id));
  if (off.length === CHANNELS.length) return { label: "All turned off", attention };
  if (off.length > 2) return { label: `${off.length} of ${CHANNELS.length} turned off`, attention };
  const names = off.map((channel, index) => (index === 0 ? channel.name : lower(channel.name)));
  return { label: `${names.join(" and ")} turned off`, attention };
}

/** Whether a channel that's off should be shown in amber: a teammate may wait on it. */
export const needsYou = (id: ChannelId): boolean => NEEDS_YOU.has(id);

const lower = (name: string) => name[0]!.toLowerCase() + name.slice(1);

/** What reading notification access needs from Android (Notifee), so it's tested in Node. */
export interface NotificationReads {
  /** Makes the app's channels; a channel Android hasn't been told about would read as missing. */
  ensureChannels: () => Promise<void>;
  /** Android lets the app notify at all. */
  permitted: () => Promise<boolean>;
  channels: () => Promise<{ id: string; blocked: boolean }[]>;
}

/** Whether Android lets the app notify, and which of its channels are off. */
export async function readNotificationAccess(
  reads: NotificationReads,
): Promise<NotificationAccess> {
  await reads.ensureChannels();
  const [permission, channels] = await Promise.all([reads.permitted(), reads.channels()]);
  return { permission, off: offChannels(channels) };
}

/**
 * What asking Android for the permission said (`PermissionsAndroid.request`): `denied` is the owner
 * refusing just now; `never_ask_again` is Android not asking at all (from Android 13 it stops after
 * two refusals, and before it the switch is only in its settings).
 */
export type PermissionAnswer = "granted" | "denied" | "never_ask_again";

/**
 * Turning notifications on for the app: Android asks when it still may. Its settings page opens
 * only when Android wouldn't ask, never right after the owner said no. Answers whether they're on
 * now.
 */
export async function turnOnNotifications(steps: {
  request: () => Promise<PermissionAnswer>;
  permitted: () => Promise<boolean>;
  openSettings: () => Promise<void>;
}): Promise<boolean> {
  const answer = await steps.request();
  if (await steps.permitted()) return true;
  if (answer !== "denied") await steps.openSettings();
  return false;
}

/**
 * Reads that may finish out of order, where only the latest counts: `start()` before one, then
 * `isLatest(read)` when it's back. `stop()` makes every read still running stale.
 */
export function latestReads() {
  let latest = 0;
  return {
    start: () => ++latest,
    isLatest: (read: number) => read === latest,
    stop: () => void (latest += 1),
  };
}
