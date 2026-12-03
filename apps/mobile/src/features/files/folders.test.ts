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
  path: `/home/agent/shared/${name}`,
  isDirectory,
  modifiedAt: null,
});

describe("folders on the computer", () => {
  it("links to a folder, with the top as plain /files", () => {
    expect(folderHref("/home/agent")).toBe("/files");
    expect(folderHref("/home/agent/shared/my files")).toBe(
      "/files?path=%2Fhome%2Fagent%2Fshared%2Fmy%20files",
    );
    expect(workspaceHref("rex")).toBe("/files?path=%2Fhome%2Fagent%2Fteammates%2Frex");
  });

  it("reads a folder from a link, keeping it inside the home folder", () => {
    expect(folderFromParam(undefined)).toBe("/home/agent");
    expect(folderFromParam("/home/agent/shared/")).toBe("/home/agent/shared");
    expect(folderFromParam(["/home/agent/teammates/rex"])).toBe("/home/agent/teammates/rex");
    expect(folderFromParam("/etc")).toBe("/home/agent");
    expect(folderFromParam("/home/agentive")).toBe("/home/agent");
    expect(folderFromParam("/home/agent/shared/../../etc")).toBe("/home/agent");
  });

  it("names a teammate's workspace after them, and other folders by their name", () => {
    expect(folderLabel("/home/agent", team)).toBe("Computer");
    expect(folderLabel("/home/agent/teammates/rex", team)).toBe("Rex's workspace");
    expect(folderLabel("/home/agent/teammates/rex/notes", team)).toBe("notes");
    // An archived teammate's workspace is a plain folder.
    expect(folderLabel("/home/agent/teammates/gone", team)).toBe("gone");
  });

  it("lists the crumbs from the top down", () => {
    expect(crumbs("/home/agent", team)).toEqual([{ path: "/home/agent", label: "Computer" }]);
    expect(crumbs("/home/agent/teammates/ada/reports", team)).toEqual([
      { path: "/home/agent", label: "Computer" },
      { path: "/home/agent/teammates", label: "teammates" },
      { path: "/home/agent/teammates/ada", label: "Ada's workspace" },
      { path: "/home/agent/teammates/ada/reports", label: "reports" },
    ]);
    expect(parentFolder("/home/agent/teammates/ada")).toBe("/home/agent/teammates");
    expect(parentFolder("/home/agent/shared")).toBe("/home/agent");
    expect(parentFolder("/home/agent")).toBeNull();
  });

  it("uploads anywhere but the top, as the web does", () => {
    expect(canUploadTo("/home/agent")).toBe(false);
    expect(canUploadTo("/home/agent/shared")).toBe(true);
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
      "/home/agent/teammates",
      "/home/agent/shared",
      "/home/agent/shared/downloads",
      "/home/agent/shared/uploads",
    ])
      expect(cantDelete({ path }, team)).toBe("That folder is part of how the computer works.");
    expect(cantDelete({ path: "/home/agent/teammates/rex" }, team)).toBe(
      "That's a teammate's workspace. Archive them first.",
    );
    expect(cantDelete({ path: "/home/agent/teammates/gone" }, team)).toBeNull();
    expect(cantDelete({ path: "/home/agent/teammates/rex/notes.md" }, team)).toBeNull();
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
      folder("/home/agent/teammates"),
      folder("/home/agent/teammates/rex"),
    ];
    expect(stepsBackTo(stack, "/home/agent/teammates")).toBe(1);
    expect(stepsBackTo(stack, "/home/agent")).toBe(2);
    // Opened straight into a workspace from a profile: the folders above aren't behind it.
    const fromProfile = [{ name: "teammates/[teammateId]" }, folder("/home/agent/teammates/rex")];
    expect(stepsBackTo(fromProfile, "/home/agent/teammates")).toBeNull();
    // Never back past another screen, even to a folder further down the stack.
    const between = [folder(), { name: "file" }, folder("/home/agent/shared")];
    expect(stepsBackTo(between, "/home/agent")).toBeNull();
  });
});
