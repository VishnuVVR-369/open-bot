import { describe, expect, it } from "vitest";
import {
  canUploadTo,
  cantDelete,
  crumbs,
  deleteQuestion,
  downloadProblem,
  fileActionError,
  folderFromParam,
  folderHref,
  folderLabel,
  isComputerAway,
  parentFolder,
  sortEntries,
  stepsBackTo,
  workspaceHref,
} from "./folders";

const team = [
  { slug: "rex", name: "Rex" },
  { slug: "ada", name: "Ada" },
];

const entry = (name: string, isDirectory = false) => ({
  name,
  path: `/home/bot/shared/${name}`,
  isDirectory,
  modifiedAt: null,
});

describe("folders on the computer", () => {
  it("links to a folder, with the top as plain /files", () => {
    expect(folderHref("/home/bot")).toBe("/files");
    expect(folderHref("/home/bot/shared/my files")).toBe(
      "/files?path=%2Fhome%2Fbot%2Fshared%2Fmy%20files",
    );
    expect(workspaceHref("rex")).toBe("/files?path=%2Fhome%2Fbot%2Fteammates%2Frex");
  });

  it("reads a folder from a link, keeping it inside the home folder", () => {
    expect(folderFromParam(undefined)).toBe("/home/bot");
    expect(folderFromParam("/home/bot/shared/")).toBe("/home/bot/shared");
    expect(folderFromParam(["/home/bot/teammates/rex"])).toBe("/home/bot/teammates/rex");
    expect(folderFromParam("/etc")).toBe("/home/bot");
    expect(folderFromParam("/home/botany")).toBe("/home/bot");
    expect(folderFromParam("/home/bot/shared/../../etc")).toBe("/home/bot");
  });

  it("names a teammate's workspace after them, and other folders by their name", () => {
    expect(folderLabel("/home/bot", team)).toBe("Computer");
    expect(folderLabel("/home/bot/teammates/rex", team)).toBe("Rex's workspace");
    expect(folderLabel("/home/bot/teammates/rex/notes", team)).toBe("notes");
    // An archived teammate's workspace is a plain folder.
    expect(folderLabel("/home/bot/teammates/gone", team)).toBe("gone");
  });

  it("lists the crumbs from the top down", () => {
    expect(crumbs("/home/bot", team)).toEqual([{ path: "/home/bot", label: "Computer" }]);
    expect(crumbs("/home/bot/teammates/ada/reports", team)).toEqual([
      { path: "/home/bot", label: "Computer" },
      { path: "/home/bot/teammates", label: "teammates" },
      { path: "/home/bot/teammates/ada", label: "Ada's workspace" },
      { path: "/home/bot/teammates/ada/reports", label: "reports" },
    ]);
    expect(parentFolder("/home/bot/teammates/ada")).toBe("/home/bot/teammates");
    expect(parentFolder("/home/bot/shared")).toBe("/home/bot");
    expect(parentFolder("/home/bot")).toBeNull();
  });

  it("uploads anywhere but the top, as the web does", () => {
    expect(canUploadTo("/home/bot")).toBe(false);
    expect(canUploadTo("/home/bot/shared")).toBe(true);
  });

  it("lists folders first, then files, by name with numbers in order", () => {
    const sorted = sortEntries([
      entry("b.txt"),
      entry("photo-10.jpg"),
      entry("zeta", true),
      entry("photo-9.jpg"),
      entry("Alpha", true),
    ]);
    expect(sorted.map((item) => item.name)).toEqual([
      "Alpha",
      "zeta",
      "b.txt",
      "photo-9.jpg",
      "photo-10.jpg",
    ]);
  });

  it("keeps what the computer needs and active teammates' workspaces", () => {
    for (const path of [
      "/home/bot/teammates",
      "/home/bot/shared",
      "/home/bot/shared/downloads",
      "/home/bot/shared/uploads",
    ])
      expect(cantDelete({ path }, team)).toBe("That folder is part of how the computer works.");
    expect(cantDelete({ path: "/home/bot/teammates/rex" }, team)).toBe(
      "That's a teammate's workspace. Archive them first.",
    );
    expect(cantDelete({ path: "/home/bot/teammates/gone" }, team)).toBeNull();
    expect(cantDelete({ path: "/home/bot/teammates/rex/notes.md" }, team)).toBeNull();
  });

  it("asks before deleting, in the web's words", () => {
    expect(deleteQuestion({ isDirectory: true }, "Rex's workspace")).toEqual({
      title: "Delete Rex's workspace?",
      body: "The folder and everything in it are removed from the computer. This can't be undone.",
    });
    expect(deleteQuestion({ isDirectory: false }, "notes.md").body).toBe(
      "The file is removed from the computer. This can't be undone.",
    );
  });

  it("tells the computer being away from the server's refusals", () => {
    const away = { code: "SERVICE_UNAVAILABLE", status: 503, message: "timed out", defined: false };
    expect(isComputerAway(away)).toBe(true);
    expect(isComputerAway({ code: "BAD_GATEWAY", status: 502, defined: false })).toBe(true);
    const refused = {
      code: "FORBIDDEN",
      status: 403,
      message: "That folder is part of how the computer works.",
    };
    expect(isComputerAway(refused)).toBe(false);
    expect(fileActionError(away)).toBe("Couldn't reach the computer. Try again in a moment.");
    expect(fileActionError(refused)).toBe("That folder is part of how the computer works.");
  });

  it("says why a file didn't download, from the phone's download error", () => {
    const failed = (reason: string) => new Error(`Unable to download a file: ${reason}`);
    expect(downloadProblem(failed("HTTP 404"))).toBe("That file isn't there anymore.");
    expect(downloadProblem(failed("HTTP 401"))).toBe("Sign in again to get files.");
    expect(downloadProblem(failed("HTTP 503"))).toBe(
      "Couldn't reach the computer. Try again in a moment.",
    );
    expect(downloadProblem(failed("HTTP 500"))).toBe("The file couldn't be downloaded (500).");
    expect(downloadProblem(failed("timeout"))).toBe(
      "Couldn't download it. Check your connection and try again.",
    );
  });

  it("goes back to a folder above when it's open behind this one, and only then", () => {
    const folder = (path?: string) => ({ name: "files/index", params: path ? { path } : {} });
    const stack = [
      { name: "(tabs)" },
      folder(),
      folder("/home/bot/teammates"),
      folder("/home/bot/teammates/rex"),
    ];
    expect(stepsBackTo(stack, "/home/bot/teammates")).toBe(1);
    expect(stepsBackTo(stack, "/home/bot")).toBe(2);
    // Opened straight into a workspace from a profile: the folders above aren't behind it.
    const fromProfile = [{ name: "teammates/[teammateId]" }, folder("/home/bot/teammates/rex")];
    expect(stepsBackTo(fromProfile, "/home/bot/teammates")).toBeNull();
    // Never back past another screen, even to a folder further down the stack.
    const between = [folder(), { name: "file" }, folder("/home/bot/shared")];
    expect(stepsBackTo(between, "/home/bot")).toBeNull();
  });
});
