import "server-only";
import type { McpServer } from "@modelcontextprotocol/server";
import type { z } from "zod";
import { ownerTimeZone } from "@open-bot/db";
import { BASE_URL } from "@/lib/server/auth-config";
import { db } from "@/lib/server/db";
import type { Speech } from "./speech";

/**
 * One tool on open-bot's MCP server, as ChatGPT sees it. Every tool answers in words to say
 * (`text`) and in structured content matching `output`; a refusal is a `ToolRefusal`, which
 * ChatGPT gets as an error result with its words.
 */
export interface OpenBotTool<Input extends z.ZodObject, Output extends z.ZodObject> {
  name: string;
  title: string;
  /** When to use it, in plain words: ChatGPT picks tools by this. */
  description: string;
  input?: Input;
  output: Output;
  /** Only reads: safe to call any time, and again. */
  readOnly: boolean;
  /** Changes something that can't be undone. */
  destructive?: boolean;
  /** The same call twice has the effect of one. */
  idempotent?: boolean;
  /**
   * Reaches past open-bot, where other people see it (an email sent, a payment made), not only
   * into the owner's own open-bot.
   */
  openWorld?: boolean;
  run(
    input: z.infer<Input>,
    speech: Speech,
  ): Promise<{ text: string; structured: z.infer<Output> }>;
}

/** Identity for `OpenBotTool`, so each tool's types follow from its schemas. */
export function defineTool<Input extends z.ZodObject, Output extends z.ZodObject>(
  tool: OpenBotTool<Input, Output>,
): OpenBotTool<Input, Output> {
  return tool;
}

/** A call open-bot can't answer as asked, like an unknown teammate: told to ChatGPT, not thrown. */
export class ToolRefusal extends Error {}

const FAILED =
  "open-bot couldn't answer just now. Try again in a minute, and tell the owner if it keeps failing.";

/** The owner's clock and open-bot's address, read once per call. */
async function speech(): Promise<Speech> {
  return {
    now: new Date(),
    timeZone: await ownerTimeZone(db),
    appUrl: BASE_URL.replace(/\/+$/, ""),
  };
}

function errorResult(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

/** Adds each tool to the server, with its annotations, and its refusals as error results. */
export function registerTools(
  mcp: McpServer,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each tool keeps its own schemas.
  tools: readonly OpenBotTool<any, any>[],
): void {
  for (const tool of tools) {
    const annotations = {
      title: tool.title,
      readOnlyHint: tool.readOnly,
      destructiveHint: tool.destructive ?? false,
      idempotentHint: tool.idempotent ?? tool.readOnly,
      openWorldHint: tool.openWorld ?? false,
    };
    const call = async (input: unknown) => {
      try {
        const { text, structured } = await tool.run(input ?? {}, await speech());
        return { content: [{ type: "text" as const, text }], structuredContent: structured };
      } catch (error) {
        if (error instanceof ToolRefusal) return errorResult(error.message);
        console.error(`[mcp] ${tool.name} failed`, error);
        return errorResult(FAILED);
      }
    };
    const config = {
      title: tool.title,
      description: tool.description,
      outputSchema: tool.output,
      annotations,
    };
    if (tool.input)
      mcp.registerTool(tool.name, { ...config, inputSchema: tool.input }, (input: unknown) =>
        call(input),
      );
    else mcp.registerTool(tool.name, config, () => call({}));
  }
}
