import "server-only";
import type { UsageView } from "@open-bot/api";
import type { RunUsage } from "@open-bot/domain";
import { sql } from "drizzle-orm";
import { db } from "@/lib/server/db";
import { requestOfTurn, unturnedTurnSql } from "./attribution";

/**
 * Usage outside the model logs' own tabs: each reply's footer and Settings' monthly usage. Both
 * count as the cap does (see `packages/db/src/usage.ts`): from the model requests the proxy
 * logged. The memory AI's requests are left out, as they always were: they aren't a teammate's run.
 */

type RunRow = {
  id: string;
  tokens: string | number | null;
  cost_micros: string | number | null;
  estimated: boolean | null;
};

/**
 * Tokens and API key cost per run, as each reply's footer shows them: its model requests, and
 * whether any of those is an estimate. A run's requests are found through its turns as everywhere
 * in the model logs (`requestOfTurn`), plus its last turn when that has no `run_turns` row. A run
 * with no request has no usage.
 */
export async function runUsageByRun(runIds: string[]): Promise<Map<string, RunUsage>> {
  if (runIds.length === 0) return new Map();
  const result = await db.execute<RunRow>(sql`
    with picked as (
      select r.id, r.codex_thread_id, r.codex_turn_id, r.started_at, r.created_at, r.completed_at
      from runs r
      where r.id in (${sql.join(
        runIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})
    ),
    turns as (
      select rt.run_id, rt.codex_thread_id, rt.codex_turn_id, rt.started_at, p.completed_at
      from run_turns rt join picked p on p.id = rt.run_id
      union
      select p.id, p.codex_thread_id, p.codex_turn_id, coalesce(p.started_at, p.created_at),
        p.completed_at
      from picked p
      where p.codex_turn_id is not null
        and not exists (select 1 from run_turns rt
          where rt.codex_thread_id = p.codex_thread_id and rt.codex_turn_id = p.codex_turn_id)
    )
    select t.run_id as id,
      sum(coalesce(m.input_tokens, 0) + coalesce(m.output_tokens, 0)) as tokens,
      sum(m.cost_micros) as cost_micros,
      bool_or(m.usage_estimated) as estimated
    from turns t join model_requests m on ${requestOfTurn("t", "t", "m")}
    group by t.run_id`);
  return new Map(
    result.rows.map((row) => [
      row.id,
      {
        tokens: Number(row.tokens ?? 0),
        costMicros: Number(row.cost_micros ?? 0),
        estimated: row.estimated === true,
      },
    ]),
  );
}

type TeammateRow = {
  teammate_id: string | null;
  runs: number;
  input_tokens: string | number;
  cached_input_tokens: string | number;
  output_tokens: string | number;
};

/**
 * Tokens per teammate since `since`, and how many runs used them, from the model requests. A
 * request's teammate is its run's, else the one the proxy recorded (a run deleted since). Runs are
 * counted once each, by id; a request whose run was deleted since it was logged can't name it any
 * more, and counts by its turn.
 */
export async function monthlyUsage(since: Date): Promise<UsageView[]> {
  const at = since.toISOString();
  const result = await db.execute<TeammateRow>(sql`
    with logged as (
      select coalesce(q.teammate_id, m.teammate_id) as teammate_id,
        coalesce(q.run_id::text, m.codex_thread_id || ':' || coalesce(m.codex_turn_id, q.turn))
          as run_key,
        coalesce(m.input_tokens, 0) as input_tokens,
        coalesce(m.cached_input_tokens, 0) as cached_input_tokens,
        coalesce(m.output_tokens, 0) as output_tokens
      from model_requests m
      left join lateral (
        select rt.run_id, r.teammate_id, rt.codex_turn_id as turn
        from run_turns rt join runs r on r.id = rt.run_id
        where rt.codex_thread_id = m.codex_thread_id
          and rt.codex_turn_id = coalesce(m.codex_turn_id, ${unturnedTurnSql("m")})
        limit 1
      ) q on true
      where m.source = 'codex' and m.started_at >= ${at}::timestamptz
    )
    select teammate_id, count(distinct run_key)::int as runs,
      sum(input_tokens) as input_tokens,
      sum(cached_input_tokens) as cached_input_tokens,
      sum(output_tokens) as output_tokens
    from logged
    group by teammate_id
    order by sum(input_tokens + output_tokens) desc, teammate_id`);
  return result.rows.map((row) => ({
    teammateId: row.teammate_id,
    runs: Number(row.runs),
    inputTokens: Number(row.input_tokens),
    cachedInputTokens: Number(row.cached_input_tokens),
    outputTokens: Number(row.output_tokens),
  }));
}
