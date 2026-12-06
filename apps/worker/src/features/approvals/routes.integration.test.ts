import { approvalRules, approvals, runEvents } from "@open-bot/db";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { rpcEnabled, rpcHarness, failure, ID } from "../../testing/rpc";

describe.skipIf(!rpcEnabled)("worker internal API, end to end", () => {
  const h = rpcHarness();
  const { db, worker, teammateWithRun } = h;

  it("approvals: decides once, and says how one decided elsewhere ended", async () => {
    const { created, run } = await teammateWithRun();
    const [approval] = await db
      .insert(approvals)
      .values({
        runId: run.id,
        teammateId: created.id,
        chatId: created.chatId,
        kind: "command",
        title: "Run ls",
        itemId: "item-1",
      })
      .returning();
    expect(
      await worker.approvals.decide({
        approvalId: approval!.id,
        decision: "approved",
        alwaysAllow: null,
        via: null,
      }),
    ).toEqual({ decided: true, status: "approved" });
    expect(
      await worker.approvals.decide({
        approvalId: approval!.id,
        decision: "denied",
        alwaysAllow: null,
        via: null,
      }),
    ).toEqual({ decided: false, status: "approved" });
    expect(
      await failure(
        worker.approvals.decide({
          approvalId: ID,
          decision: "denied",
          alwaysAllow: null,
          via: null,
        }),
      ),
    ).toEqual({
      status: 404,
      message: "That approval is gone.",
    });
    await worker.approvals.removeRule({ ruleId: ID });
  });

  it("approvals: keeps that a decision came from ChatGPT, which never sets always allow", async () => {
    const { created, run } = await teammateWithRun();
    const [approval] = await db
      .insert(approvals)
      .values({
        runId: run.id,
        teammateId: created.id,
        chatId: created.chatId,
        kind: "action",
        title: "Send the newsletter",
        itemId: "item-2",
      })
      .returning();
    const approvalId = approval!.id;
    expect(
      await failure(
        worker.approvals.decide({
          approvalId,
          decision: "approved",
          alwaysAllow: { pattern: "Send newsletters" },
          via: "chatgpt",
        }),
      ),
    ).toEqual({ status: 400, message: "Always allow is only set in open-bot." });
    expect(
      await worker.approvals.decide({
        approvalId,
        decision: "approved",
        alwaysAllow: null,
        via: "chatgpt",
      }),
    ).toEqual({ decided: true, status: "approved" });
    const [row] = await db.select().from(approvals).where(eq(approvals.id, approvalId));
    expect(row).toMatchObject({ status: "approved", decidedVia: "chatgpt" });
    const items = await db.select().from(runEvents).where(eq(runEvents.runId, run.id));
    expect(items.map((event) => event.payload)).toContainEqual({
      type: "item",
      item: expect.objectContaining({
        approvalId,
        decision: "approved",
        decidedVia: "chatgpt",
      }),
    });
    expect(await db.select().from(approvalRules)).toEqual([]);
  });
});
