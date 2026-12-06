import { describe, expect, it } from "vitest";
import { assertTestOnlyUnset, envSchema } from "./env";

describe("the worker's provider overrides", () => {
  const read = (overrides: Record<string, string>) => envSchema.safeParse(overrides);

  it.each(["GOOGLE_BASE_URL", "NOTION_MCP_URL"])("treats %s unset or empty as unset", (name) => {
    expect(read({}).data?.[name as "GOOGLE_BASE_URL"]).toBeUndefined();
    const empty = read({ [name]: "" });
    expect(empty.success).toBe(true);
    expect(empty.data?.[name as "GOOGLE_BASE_URL"]).toBeUndefined();
  });

  it.each(["GOOGLE_BASE_URL", "NOTION_MCP_URL"])(
    "takes a URL for %s, and refuses anything else",
    (name) => {
      expect(read({ [name]: "http://127.0.0.1:4796" }).data?.[name as "GOOGLE_BASE_URL"]).toBe(
        "http://127.0.0.1:4796",
      );
      expect(read({ [name]: "not a url" }).success).toBe(false);
    },
  );
});

describe("the ChatGPT webhook stand-in", () => {
  const standIn = { CHATGPT_WEBHOOK_BASE_URL: "http://127.0.0.1:4798" };

  it("is refused in production", () => {
    expect(() => assertTestOnlyUnset(standIn, "production")).toThrow(
      /Unset CHATGPT_WEBHOOK_BASE_URL/,
    );
    expect(() => assertTestOnlyUnset({}, "production")).not.toThrow();
  });

  it("is allowed in development and tests", () => {
    expect(() => assertTestOnlyUnset(standIn, "development")).not.toThrow();
    expect(() => assertTestOnlyUnset(standIn, "test")).not.toThrow();
    expect(() => assertTestOnlyUnset(standIn, undefined)).not.toThrow();
  });
});
