import type { ApiClient } from "@open-bot/api";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { apiHarness, apiTestUrl } from "@/test/api/harness";

describe.skipIf(!apiTestUrl)("the computer's API, end to end", () => {
  const harness = apiHarness();
  const { answers } = harness;
  let api: ApiClient;
  beforeAll(() => {
    api = harness.api;
  });

  it("says whether dismissing a teammate's request dismissed it, also behind an older worker", async () => {
    const takeoverId = randomUUID();
    const path = `/internal/takeover/${takeoverId}/dismiss`;
    answers.set(path, { status: 200, body: { ok: true, dismissed: false } });
    await expect(api.takeovers.dismiss({ takeoverId })).resolves.toEqual({
      ok: true,
      dismissed: false,
    });
    answers.set(path, { status: 200, body: { ok: true, dismissed: true } });
    await expect(api.takeovers.dismiss({ takeoverId })).resolves.toEqual({
      ok: true,
      dismissed: true,
    });
    // A worker from before `dismissed` answers only `ok`: the request was dismissed.
    answers.set(path, { status: 200, body: { ok: true } });
    await expect(api.takeovers.dismiss({ takeoverId })).resolves.toEqual({
      ok: true,
      dismissed: true,
    });
  });
});
