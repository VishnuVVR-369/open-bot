import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.join(import.meta.dirname, "../../..");

function files(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return files(file);
    return /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) ? [file] : [];
  });
}

/** Who may call `chats.send` itself: the outbox's sender, and a notification's Reply. */
const ALLOWED = ["features/chat/outbox/use-outbox.ts", "push/notifications.ts"];

describe("sending messages", () => {
  it("goes through the outbox, so no message overtakes one written before it", () => {
    const callers = files(root)
      .filter((file) => /\bchats\.send\(/.test(readFileSync(file, "utf8")))
      .map((file) => path.relative(root, file).split(path.sep).join("/"));
    expect(callers.sort()).toEqual([...ALLOWED].sort());
  });
});
