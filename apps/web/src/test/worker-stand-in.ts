import http from "node:http";
import type { AddressInfo } from "node:net";
import { toMessageView } from "@open-bot/api";
import * as s from "@open-bot/db";
import type { TestDatabase } from "@open-bot/db/testing";
import { and, eq, isNull } from "drizzle-orm";

/**
 * The worker, as a stand-in for the web app's tests of ChatGPT's write tools. It saves what it is
 * sent in the suite's database as the real one does, keeping the rules the tools depend on: one
 * message per id, refused for any other message (chat, words, mentions, files or source), and one
 * main chat per teammate however many ask at once. Those rules themselves, the hourly limit and
 * recording the source are tested in the worker's suites. `anyone` gets a message to a chat with
 * no teammate of its own and no mention.
 */
export function workerStandIn(database: TestDatabase, anyone: string) {
  /** What the web app asked the worker, newest last. */
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  /** A refusal the stand-in gives instead of its answer, by path prefix. */
  const refusals = new Map<string, { status: number; error: string; code: string }>();
  /** Requests to these paths wait until the test lets them go. */
  let held: { paths: string[]; release: Promise<void> } | null = null;

  /** A teammate's open main chat, made under its lock as the worker does. */
  async function mainChatOf(teammateId: string, create: "if-none" | "always") {
    return database.db.transaction(async (tx) => {
      await s.lockUntilCommit(tx, s.LOCKS.mainChat(teammateId));
      const [open] = await tx
        .select({ id: s.chats.id })
        .from(s.chats)
        .where(
          and(
            eq(s.chats.teammateId, teammateId),
            eq(s.chats.main, true),
            isNull(s.chats.archivedAt),
          ),
        );
      if (open && create === "if-none") return open.id;
      const [chat] = await tx
        .insert(s.chats)
        .values({ kind: "direct", title: "Direct", main: !open, teammateId })
        .returning();
      return chat!.id;
    });
  }

  /** The worker's answers: what it would save and say. */
  async function answer(path: string, body: Record<string, unknown>): Promise<unknown> {
    const db = database.db;
    const send = path.match(/^\/internal\/chats\/([^/]+)\/messages$/);
    if (send) {
      const values = {
        chatId: send[1]!,
        role: "user" as const,
        text: body.text as string,
        attachments: body.attachments as [],
        mentions: body.mentions as string[],
        clientId: body.clientId as string,
        via: body.via as "chatgpt",
        dispatchStatus: "dispatched" as const,
      };
      // The worker's rule: the same id is the same message, or it is refused.
      const same = (row: typeof s.messages.$inferSelect) =>
        row.chatId === values.chatId &&
        row.via === values.via &&
        row.text === values.text &&
        s.sameJson(row.attachments, values.attachments) &&
        s.sameJson(row.mentions, values.mentions);
      // One transaction, as the worker's send: a retry arriving at once waits on the first one's
      // insert and finds its message with the run it started, never before the run exists.
      return database.db.transaction(async (tx) => {
        const [message] = await tx
          .insert(s.messages)
          .values(values)
          .onConflictDoNothing({ target: s.messages.clientId })
          .returning();
        if (!message) {
          const [saved] = await tx
            .select()
            .from(s.messages)
            .where(eq(s.messages.clientId, values.clientId));
          if (!same(saved!))
            return { status: 409, error: "That message id was already used.", code: "CONFLICT" };
          return toMessageView(saved!);
        }
        const [chat] = await tx.select().from(s.chats).where(eq(s.chats.id, send[1]!));
        const teammateId = values.mentions[0] ?? chat!.teammateId ?? anyone;
        const [run] = await tx
          .insert(s.runs)
          .values({
            chatId: send[1]!,
            teammateId,
            trigger: "user",
            prompt: values.text,
            messageId: message.id,
          })
          .returning();
        await tx.insert(s.messageDispatches).values({
          messageId: message.id,
          teammateId,
          kind: "run",
          status: "done",
          runId: run!.id,
        });
        return toMessageView(message);
      });
    }
    // A new direct chat every time, as the worker's `newDirect` does.
    if (path === "/internal/chats/direct")
      return { chatId: await mainChatOf(body.teammateId as string, "always") };
    if (path === "/internal/chats/main")
      return { chatId: await mainChatOf(body.teammateId as string, "if-none") };
    const stop = path.match(/^\/internal\/runs\/([^/]+)\/stop$/);
    if (stop) {
      await db.update(s.runs).set({ cancelRequestedAt: new Date() }).where(eq(s.runs.id, stop[1]!));
      return { ok: true };
    }
    const decide = path.match(/^\/internal\/approvals\/([^/]+)\/decide$/);
    if (decide) {
      const [decided] = await db
        .update(s.approvals)
        .set({
          status: body.decision as "approved",
          decidedAt: new Date(),
          decidedVia: body.via as "chatgpt",
        })
        .where(and(eq(s.approvals.id, decide[1]!), eq(s.approvals.status, "pending")))
        .returning();
      const [row] = await db.select().from(s.approvals).where(eq(s.approvals.id, decide[1]!));
      return { decided: Boolean(decided), status: row!.status };
    }
    return { status: 404, error: "No such route.", code: "NOT_FOUND" };
  }

  const server = http.createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://worker").pathname;
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    sent.push({ path, body });
    response.setHeader("content-type", "application/json");
    if (held?.paths.includes(path)) await held.release;
    const refusal = [...refusals].find(([prefix]) => path.startsWith(prefix))?.[1];
    const result = refusal ?? (await answer(path, body));
    if (typeof result === "object" && result && "error" in result) {
      const { status, error, code } = result as { status: number; error: string; code: string };
      response.statusCode = status;
      response.end(JSON.stringify({ error, code }));
      return;
    }
    response.end(JSON.stringify(result));
  });

  return {
    sent,
    refusals,
    mainChatOf,
    /** Hold requests to these paths until the returned function is called. */
    hold(paths: string[]): () => void {
      let release = () => {};
      held = { paths, release: new Promise<void>((resolve) => (release = resolve)) };
      return release;
    },
    /** Whether a request to one of these paths is held. */
    isHeld: (path: string) => Boolean(held?.paths.includes(path)),
    reset() {
      sent.length = 0;
      refusals.clear();
      held = null;
    },
    /** Listen, and answer with the worker's URL. */
    async start(): Promise<string> {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    },
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}
