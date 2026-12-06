import http from "node:http";

/**
 * Stands in for the model a teammate's turn runs on: a Responses API that ends every turn at once
 * with one reply, so a run finishes in seconds without the owner's plan. Start the worker with:
 *
 *   OPEN_BOT_PLAN_BASE_URL=http://127.0.0.1:4798/model
 *
 * The worker's model proxy calls it from this machine.
 */

export const MODEL_STAND_IN_PORT = 4795;
/** What every turn answers. */
export const MODEL_STAND_IN_REPLY = "The stand-in model did the work.";

export class ModelStandIn {
  private server: http.Server | null = null;
  /** Model requests it answered. */
  requests = 0;

  async start() {
    this.server = http.createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        if (!req.url?.startsWith("/model")) {
          res.writeHead(404).end();
          return;
        }
        this.requests += 1;
        const id = `resp_stand_in_${this.requests}`;
        res.writeHead(200, { "content-type": "text/event-stream" });
        const send = (type: string, data: object) =>
          res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        send("response.created", { response: { id } });
        send("response.output_item.done", {
          output_index: 0,
          item: {
            type: "message",
            role: "assistant",
            id: `msg_${id}`,
            content: [{ type: "output_text", text: MODEL_STAND_IN_REPLY }],
          },
        });
        send("response.completed", {
          response: { id, usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110 } },
        });
        res.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once("error", reject);
      this.server!.listen(MODEL_STAND_IN_PORT, "0.0.0.0", resolve);
    });
  }

  async close() {
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve(),
    );
    this.server = null;
  }
}
