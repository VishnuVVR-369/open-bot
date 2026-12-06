import { describe, expect, it } from "vitest";
import { isUuid } from "@/lib/utils";
import { describeDecided, describeSent, describeStopped, requestClientId } from "./delegation";

describe("requestClientId", () => {
  it("is the same message id for the same request to the same tool, and a UUID", () => {
    const id = requestClientId("delegate", "req-1");
    expect(isUuid(id)).toBe(true);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(requestClientId("delegate", " req-1 ")).toBe(id);
    expect(requestClientId("delegate", "req-2")).not.toBe(id);
    // The same id from another tool is another message.
    expect(requestClientId("reply_to_teammate", "req-1")).not.toBe(id);
  });
});

const sent = {
  runId: "run-1",
  joinedRun: false,
  teammate: { id: "t1", name: "Iris" },
  routedByLead: false,
  chat: { id: "c1", name: "their main chat" },
  url: "https://openbot.test/chats/c1",
};

describe("what the write tools say", () => {
  it("says where work went and the run doing it", () => {
    expect(describeSent(sent, "work")).toBe("Sent to Iris. Run id run-1.");
    expect(describeSent({ ...sent, routedByLead: true }, "work")).toBe(
      "Sent to Iris, the lead, to do or hand to the teammate who fits. Run id run-1.",
    );
    expect(describeSent({ ...sent, joinedRun: true }, "work")).toBe(
      "Sent to Iris. Iris was already working in that chat and took it into that run, run id run-1.",
    );
    expect(describeSent({ ...sent, runId: null }, "work")).toBe(
      "Sent to Iris. It starts in a moment; teammate_status for Iris shows its run.",
    );
    expect(describeSent({ ...sent, chat: { id: "c2", name: "Trip planning" } }, "answer")).toBe(
      "Sent your answer to Iris in Trip planning. Run id run-1.",
    );
  });

  it("says what was stopped and decided", () => {
    expect(
      describeStopped({ runId: "run-1", teammate: sent.teammate, asked: "find flights" }),
    ).toBe("Stopped Iris's run run-1: Find flights. What it did so far stays in the chat.");
    const decided = {
      approvalId: "a1",
      decision: "approved" as const,
      teammate: sent.teammate,
      what: "Send the newsletter",
      already: false,
      noteSent: false,
      noteProblem: null,
    };
    expect(describeDecided(decided)).toBe(
      "Approved for Iris: Send the newsletter. Iris goes ahead now.",
    );
    expect(describeDecided({ ...decided, decision: "denied", noteSent: true })).toBe(
      "Denied for Iris: Send the newsletter. Iris won't do it. Your note went to Iris too.",
    );
    expect(describeDecided({ ...decided, already: true })).toBe(
      "This was already approved: Send the newsletter.",
    );
    expect(
      describeDecided({ ...decided, noteProblem: "The chat it was asked in is archived." }),
    ).toBe(
      "Approved for Iris: Send the newsletter. Iris goes ahead now. Your note didn't go to Iris: The chat it was asked in is archived.",
    );
  });
});
