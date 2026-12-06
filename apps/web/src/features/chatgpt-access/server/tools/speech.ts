import "server-only";

/**
 * Words for ChatGPT to say: plain sentences that read well aloud, in a text message and in Slack.
 * No tables, no markdown, no line that starts like a list item, and every list bounded.
 */

/** When and where the owner is: the clock tools answer against and links they give. */
export interface Speech {
  now: Date;
  /** The owner's time zone, for "today at 9:00 AM". */
  timeZone: string;
  /** Where open-bot is served, for links the owner can open signed in. */
  appUrl: string;
}

/** "1 teammate", "3 teammates". */
export function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Text as one sentence: on one line, capitalized, ending in one full stop (or its own ? or !). */
export function sentence(text: string): string {
  const flat = oneLine(text).replace(/[.\s]+$/, "");
  if (!flat) return "";
  const capital = `${flat.charAt(0).toUpperCase()}${flat.slice(1)}`;
  return /[?!…]$/.test(capital) ? capital : `${capital}.`;
}

/** A markdown link as you'd pass it on: "text (url)", or the bare url when the text is the url. */
function plainLink(_: string, label: string, url: string): string {
  const text = label.trim();
  return !text || text === url ? url : `${text} (${url})`;
}

/**
 * Text on one line, without the markup a voice would read out: each line of the original ends as
 * a sentence; heading and list markers, `**` bold, inline code ticks and table pipes go. Links keep
 * their address and code fences keep their contents, so the owner can still be given both.
 */
export function oneLine(text: string): string {
  return (
    text
      .replace(/^\s*```[^\n]*$/gm, "")
      .replace(/!?\[([^\]]*)\]\(([^)\s]+)\)/g, plainLink)
      .split(/\n+/)
      // Rules and table separators ("---", "|---|:--|") carry no words.
      .filter((line) => !/^[\s|:-]*-[\s|:-]*$/.test(line))
      .map((line) =>
        line
          .replace(/^\s*(?:#+|[-*+>]|\d+[.)])\s+/, "")
          .replace(/^\s*\|(.*?)\|?\s*$/, (_, row: string) => row.replace(/\s*\|\s*/g, ", "))
          .replace(/\*\*|`/g, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter(Boolean)
      .map((line, index, lines) =>
        index < lines.length - 1 && !/[.!?:;,…]$/.test(line) ? `${line}.` : line,
      )
      .join(" ")
  );
}

/** Text cut to about `max` characters at a word, with "…" when something was cut. */
export function clip(text: string, max: number): string {
  const flat = oneLine(text);
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, "")}…`;
}

/** "A", "A and B", "A, B and C". */
export function andList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** The first `max` items, and how many more there are. */
export function bounded<T>(items: readonly T[], max: number): { shown: T[]; more: number } {
  return { shown: items.slice(0, max), more: Math.max(0, items.length - max) };
}

/** "And 3 more." for a list cut short, or nothing. */
export function andMore(more: number, noun: string, many = `${noun}s`): string {
  return more > 0 ? `And ${more} more ${more === 1 ? noun : many}.` : "";
}

const DAY = 24 * 60 * 60 * 1000;

function parts(date: Date, timeZone: string) {
  const values = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "short",
      day: "numeric",
      weekday: "long",
      hour: "numeric",
      minute: "2-digit",
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return {
    day: `${values.year}-${values.month}-${values.day}`,
    year: values.year,
    weekday: values.weekday,
    date: `${values.month} ${values.day}`,
    time: `${values.hour}:${values.minute} ${values.dayPeriod}`,
  };
}

/**
 * When something happened or will, as you'd say it: "just now", "5 minutes ago", "in 20 minutes",
 * "today at 9:00 AM", "yesterday at 6:30 PM", "on Monday at 8:00 AM", "on Dec 8 at 9:00 AM".
 */
export function when(at: Date | string, speech: Pick<Speech, "now" | "timeZone">): string {
  const date = typeof at === "string" ? new Date(at) : at;
  const diff = date.getTime() - speech.now.getTime();
  const minutes = Math.round(Math.abs(diff) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60)
    return diff < 0 ? `${count(minutes, "minute")} ago` : `in ${count(minutes, "minute")}`;
  const then = parts(date, speech.timeZone);
  const today = parts(speech.now, speech.timeZone);
  const offset = (days: number) =>
    parts(new Date(speech.now.getTime() + days * DAY), speech.timeZone);
  if (then.day === today.day) return `today at ${then.time}`;
  if (then.day === offset(-1).day) return `yesterday at ${then.time}`;
  if (then.day === offset(1).day) return `tomorrow at ${then.time}`;
  if (Math.abs(diff) < 6 * DAY) return `on ${then.weekday} at ${then.time}`;
  const year = then.year === today.year ? "" : `, ${then.year}`;
  return `on ${then.date}${year} at ${then.time}`;
}

/** "4 minutes", "1 hour 5 minutes", "2 days": how long something took. */
export function duration(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return count(minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const rest = minutes % 60;
    return rest ? `${count(hours, "hour")} ${count(rest, "minute")}` : count(hours, "hour");
  }
  return count(Math.round(hours / 24), "day");
}

/** A link the owner opens in open-bot, signed in. */
export function link(speech: Pick<Speech, "appUrl">, path: string): string {
  return `${speech.appUrl}${path}`;
}
