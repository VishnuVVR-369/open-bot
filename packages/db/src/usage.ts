import { sql } from "drizzle-orm";
import type { Queryable } from "./queryable";

/**
 * Usage is counted from the model logs: every request the model proxy forwards is saved in
 * `model_requests` with its tokens and its cost, and the API key cost of requests whose logs were
 * lost is kept in `model_log_gaps.api_cost_micros`. The cap (worker), Settings (web) and each
 * reply's footer (web) all read usage this way.
 *
 * The memory AI's requests are left out: they use their own key (`MEMORY_AI_API_KEY`), not yours,
 * and never counted toward the cap.
 */

/**
 * What the API key spent since `since` (the start of a month), in millionths of a dollar: API key
 * requests that started since, and the API key cost of lost ones in gaps since (a gap with API key
 * requests stays within one month).
 */
export async function apiKeySpendMicros(db: Queryable, since: Date): Promise<number> {
  const at = since.toISOString();
  const result = await db.execute<{ spend: string | number }>(sql`
    select
      (select coalesce(sum(m.cost_micros), 0) from model_requests m
        where m.route = 'api' and m.started_at >= ${at}::timestamptz)
      + (select coalesce(sum(g.api_cost_micros), 0) from model_log_gaps g
        where g.api_requests > 0 and g.first_at >= ${at}::timestamptz)
      as spend`);
  return Number(result.rows[0]?.spend ?? 0);
}
