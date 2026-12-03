import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The history starts at one baseline, `0000_baseline`, which creates the whole schema in an empty
// database. Every migration after it is generated from the schema files.
//
// Drizzle applies a migration only when its journal time is later than the last one the database
// applied. A migration regenerated under one stacked after it (so with a later time) would be
// skipped on every database that already has the earlier one, while a fresh database, which
// every integration test uses, applies both. So the journal's times must only grow, and each
// snapshot must follow the one before it.

const MIGRATIONS = join(import.meta.dirname, "..", "drizzle");
/** What drizzle-kit gives the first snapshot as the one before it. */
const NO_SNAPSHOT = "00000000-0000-0000-0000-000000000000";

type Journal = { entries: { idx: number; when: number; tag: string }[] };
type Snapshot = { id: string; prevId: string };

const journal = JSON.parse(
  readFileSync(join(MIGRATIONS, "meta", "_journal.json"), "utf8"),
) as Journal;
const number = (idx: number) => String(idx).padStart(4, "0");
const snapshot = (idx: number) =>
  JSON.parse(
    readFileSync(join(MIGRATIONS, "meta", `${number(idx)}_snapshot.json`), "utf8"),
  ) as Snapshot;

describe("the migration journal", () => {
  it("starts at the baseline", () => {
    expect(journal.entries[0]?.tag).toBe("0000_baseline");
  });

  it("lists migrations in order, each later than the one before", () => {
    journal.entries.forEach((entry, index) => {
      expect(entry.idx).toBe(index);
      expect(entry.tag.startsWith(`${number(index)}_`), `${entry.tag} is number ${index}`).toBe(
        true,
      );
      if (index === 0) return;
      const previous = journal.entries[index - 1]!;
      expect(entry.when, `${entry.tag} must be later than ${previous.tag}`).toBeGreaterThan(
        previous.when,
      );
    });
  });

  it("has one SQL file and one snapshot for each migration, and no others", () => {
    expect(readdirSync(MIGRATIONS).sort()).toEqual(
      [...journal.entries.map((entry) => `${entry.tag}.sql`), "meta"].sort(),
    );
    expect(readdirSync(join(MIGRATIONS, "meta")).sort()).toEqual(
      [
        ...journal.entries.map((entry) => `${number(entry.idx)}_snapshot.json`),
        "_journal.json",
      ].sort(),
    );
  });

  it("chains each migration's snapshot to the one before it", () => {
    journal.entries.forEach((entry, index) => {
      expect(snapshot(entry.idx).prevId, `the snapshot before ${entry.tag}`).toBe(
        index === 0 ? NO_SNAPSHOT : snapshot(index - 1).id,
      );
    });
  });
});
