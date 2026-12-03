import { describe, expect, it } from "vitest";
import {
  approvalRisk as sharedRisk,
  approveLabel as sharedLabel,
  commandParts,
} from "@open-bot/domain";
import { approvalFacts, detailRows, sendsEmail, shortenPaths, titleParts } from "./approval-text";

/** The shared helpers, read through the phone's adapter, as the screens call them. */
const approvalRisk = (approval: Parameters<typeof approvalFacts>[0]) =>
  sharedRisk(approvalFacts(approval));
const approveLabel = (approval: Parameters<typeof approvalFacts>[0]) =>
  sharedLabel(approvalFacts(approval));

describe("approval titles", () => {
  it("splits out code quoted in backticks", () => {
    expect(titleParts("Run `ls -la /tmp`")).toEqual([
      { text: "Run ", code: false },
      { text: "ls -la /tmp", code: true },
    ]);
    expect(titleParts("Buy a server")).toEqual([{ text: "Buy a server", code: false }]);
    expect(titleParts("Run `half")).toEqual([{ text: "Run `half", code: false }]);
  });

  it("keeps the end of long paths, where they differ", () => {
    expect(shortenPaths("Delete /home/agent/shared/old-notes.txt")).toBe(
      "Delete /home/agent/shared/old-notes.txt",
    );
    expect(
      shortenPaths(
        "Delete /home/agent/shared/projects/2026/reports/quarterly/old-report-final.txt",
      ),
    ).toBe("Delete /home/…/quarterly/old-report-final.txt");
    expect(
      shortenPaths("Run `rm -rf /tmp/openbot-approval-test/nested/deeper/folder/file.log`", 40),
    ).toBe("Run `rm -rf /tmp/…/folder/file.log`");
  });
});

describe("command details", () => {
  it("reads the reason, the command and where it runs", () => {
    expect(
      commandParts("Check the folder\n$ bash -lc 'ls -la /home/agent'\nin /home/agent/shared"),
    ).toEqual({
      reason: "Check the folder",
      command: "ls -la /home/agent",
      cwd: "/home/agent/shared",
    });
    expect(commandParts("$ pwd")).toEqual({ reason: null, command: "pwd", cwd: null });
    expect(commandParts("Just words")).toEqual({ reason: "Just words", command: null, cwd: null });
  });
});

describe("approval risk", () => {
  const command = (subject: string) => ({ kind: "command", title: "", detail: "", subject });

  it("flags commands that delete or overwrite", () => {
    for (const risky of [
      "rm -rf /tmp/x",
      "cd /tmp && rm old.txt",
      "sudo rm /etc/thing",
      "bash -lc 'rm -f a'",
      "find . -name '*.log' -delete",
      "git push --force origin main",
      "git reset --hard HEAD~1",
      "psql -c 'DROP TABLE users'",
      "dd if=/dev/zero of=/dev/sda",
    ])
      expect(approvalRisk(command(risky))?.tone, risky).toBe("destructive");
  });

  it("leaves everyday commands alone", () => {
    for (const fine of ["pwd", "ls -la /home/agent", "npm run format", "git push origin main"])
      expect(approvalRisk(command(fine)), fine).toBeNull();
  });

  it("flags deleting, spending and sending", () => {
    expect(
      approvalRisk({ kind: "file_change", title: "Delete old-report.txt", detail: "" })?.tone,
    ).toBe("destructive");
    expect(approvalRisk({ kind: "action", title: "Create a teammate", detail: "" })).toBeNull();
    expect(approvalRisk({ kind: "purchase", title: "Buy", detail: "" })?.tone).toBe("attention");
    expect(approvalRisk({ kind: "email", title: "Email a", detail: "" })?.tone).toBe("attention");
  });
});

describe("account approvals", () => {
  it("says when a teammate acts as you, and when that deletes something", () => {
    expect(
      approvalRisk({ kind: "account_outward", title: "Send “Notes” to Priya", detail: "" }),
    ).toMatchObject({ tone: "attention", label: "Acts as you" });
    expect(
      approvalRisk({ kind: "account_outward", title: "Delete “Design review”", detail: "" }),
    ).toMatchObject({ tone: "destructive" });
    expect(
      approvalRisk({
        kind: "account_write",
        title: "Add “Weekly review” to your calendar",
        detail: "",
      }),
    ).toBeNull();
  });
});

describe("approval details", () => {
  it("turns an itinerary into labeled rows", () => {
    expect(
      detailRows(
        "Round trip SFO to LIS, economy.\nOut: Mon Nov 30, 6:15 PM.\nBack: Sat Dec 5, 11:40 AM.\nCard: Travel Amex (•••• 1007)",
      ),
    ).toEqual({
      summary: "Round trip SFO to LIS, economy.",
      rows: [
        { label: "Out", value: "Mon Nov 30, 6:15 PM" },
        { label: "Back", value: "Sat Dec 5, 11:40 AM" },
        { label: "Card", value: "Travel Amex (•••• 1007)" },
      ],
    });
  });

  it("leaves prose and commands alone", () => {
    expect(detailRows("Just a sentence. Note: not a table.")).toBeNull();
    expect(detailRows("$ git push\nin /home/agent")).toBeNull();
    expect(detailRows("Out: Mon\nThen something else entirely\nBack: Sat")).toBeNull();
  });

  it("names the consequence on the approve button", () => {
    expect(approveLabel({ kind: "purchase", title: "Pay $842.30 to TAP Air Portugal" })).toBe(
      "Approve $842.30",
    );
    expect(approveLabel({ kind: "purchase", title: "Buy a server" })).toBe("Approve payment");
    expect(approveLabel({ kind: "account_outward", title: "Send an email to Priya Nair" })).toBe(
      "Approve and send",
    );
    expect(approveLabel({ kind: "command", title: "git push" })).toBe("Approve");
  });

  it("knows an email when it sees one", () => {
    expect(sendsEmail({ kind: "account_outward", title: "Send an email to Priya" })).toBe(true);
    expect(
      sendsEmail({ kind: "account_outward", title: "Create an event", preview: { type: "email" } }),
    ).toBe(true);
    expect(sendsEmail({ kind: "account_outward", title: "Create a Notion page" })).toBe(false);
  });
});

describe("approval risk for mail", () => {
  it("treats mail sent through an account as mail", () => {
    expect(
      approvalRisk({ kind: "account_outward", title: "Send an email to Priya Nair", detail: "" })
        ?.label,
    ).toBe("Sends an email");
  });
});
