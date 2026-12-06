import { describe, expect, it } from "vitest";
import { andList, clip, duration, oneLine, sentence, when } from "./speech";

// Saturday, December 6, 2026, 10:00 in Berlin.
const speech = { now: new Date("2026-12-06T09:00:00Z"), timeZone: "Europe/Berlin" };

describe("when", () => {
  it("says a time the way you'd say it, in the owner's time zone", () => {
    const at = (iso: string) => when(iso, speech);
    expect(at("2026-12-06T08:59:40Z")).toBe("just now");
    expect(at("2026-12-06T08:55:00Z")).toBe("5 minutes ago");
    expect(at("2026-12-06T08:59:00Z")).toBe("1 minute ago");
    expect(at("2026-12-06T09:20:00Z")).toBe("in 20 minutes");
    expect(at("2026-12-06T07:00:00Z")).toBe("today at 8:00 AM");
    expect(at("2026-12-06T21:30:00Z")).toBe("today at 10:30 PM");
    expect(at("2026-12-05T17:30:00Z")).toBe("yesterday at 6:30 PM");
    expect(at("2026-12-07T07:00:00Z")).toBe("tomorrow at 8:00 AM");
    expect(at("2026-12-03T11:00:00Z")).toBe("on Thursday at 12:00 PM");
    expect(at("2026-12-09T07:00:00Z")).toBe("on Wednesday at 8:00 AM");
    expect(at("2026-11-20T07:00:00Z")).toBe("on Nov 20 at 8:00 AM");
    expect(at("2027-01-20T07:00:00Z")).toBe("on Jan 20, 2027 at 8:00 AM");
  });

  it("uses the owner's day, not the server's", () => {
    // 23:30 UTC on the 5th is already the 6th in Berlin.
    expect(when("2026-12-05T23:30:00Z", speech)).toBe("today at 12:30 AM");
    expect(when("2026-12-05T23:30:00Z", { ...speech, timeZone: "America/New_York" })).toBe(
      "yesterday at 6:30 PM",
    );
  });
});

describe("words", () => {
  it("makes a sentence of any text", () => {
    expect(sentence("finds jobs")).toBe("Finds jobs.");
    expect(sentence("Keeps the house running...")).toBe("Keeps the house running.");
    expect(sentence("Ready?")).toBe("Ready?");
    expect(sentence("  ")).toBe("");
  });

  it("drops markup and line breaks a voice would read out", () => {
    expect(oneLine("## Done\n\n**Three** flights, see [the page](https://x.test).\n- `a`")).toBe(
      "Done. Three flights, see the page (https://x.test). a",
    );
  });

  it("keeps what the owner may need passed on: links, code, words with # and __", () => {
    expect(oneLine("Cheapest: [TAP 9:40](https://f.test/tap) or https://f.test/ryr")).toBe(
      "Cheapest: TAP 9:40 (https://f.test/tap) or https://f.test/ryr",
    );
    expect(oneLine("[https://f.test](https://f.test)")).toBe("https://f.test");
    expect(oneLine("```text\nHi Sam,\nSee you Monday.\n```")).toBe("Hi Sam, See you Monday.");
    expect(oneLine("Ported it to C# and fixed __init__ in issue #12.")).toBe(
      "Ported it to C# and fixed __init__ in issue #12.",
    );
    expect(oneLine("| Airline | Price |\n|---|--:|\n| TAP | 210 |\n\n---\nDone")).toBe(
      "Airline, Price. TAP, 210. Done",
    );
  });

  it("cuts long text at a word", () => {
    expect(clip("short", 10)).toBe("short");
    expect(clip("one two three four five six", 15)).toBe("one two three…");
    expect(clip("a".repeat(30), 10)).toBe(`${"a".repeat(10)}…`);
  });

  it("lists and times things in words", () => {
    expect(andList([])).toBe("");
    expect(andList(["A"])).toBe("A");
    expect(andList(["A", "B", "C"])).toBe("A, B and C");
    expect(duration(20_000)).toBe("under a minute");
    expect(duration(4 * 60_000)).toBe("4 minutes");
    expect(duration(65 * 60_000)).toBe("1 hour 5 minutes");
    expect(duration(3 * 24 * 60 * 60_000)).toBe("3 days");
  });
});
