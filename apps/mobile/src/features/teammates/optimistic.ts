import type { TeammateSummary } from "@open-bot/api";
import { arrangeInArea } from "@open-bot/domain";
import type { QueryClient } from "@tanstack/react-query";
import { queryKeys } from "../../lib/query";

/**
 * Makes one teammate the lead, moving the badge to them at once, then writes it. A read of the
 * team already on its way is called off first, so an answer from before the tap can't move the
 * badge back; a write that fails puts the badge back where it was, and only the badge, so news
 * of the team that came in meanwhile (a rename, a new teammate) stays. Resolves with the write's
 * error, or null.
 */
export async function setLeadOptimistically<E>(
  client: QueryClient,
  teammateId: string,
  write: () => Promise<{ error: E | null }>,
): Promise<E | null> {
  const key = queryKeys.teammates;
  await client.cancelQueries({ queryKey: key, exact: true });
  const leads = new Map(
    client.getQueryData<readonly TeammateSummary[]>(key)?.map((entry) => [entry.id, entry.isLead]),
  );
  client.setQueryData<readonly TeammateSummary[]>(key, (team) =>
    team?.map((teammate) => ({ ...teammate, isLead: teammate.id === teammateId })),
  );
  const { error } = await write();
  if (error)
    client.setQueryData<readonly TeammateSummary[]>(key, (team) =>
      team?.map((teammate) => ({
        ...teammate,
        // One that joined meanwhile was never the lead here; it isn't made one now.
        isLead: leads.get(teammate.id) ?? false,
      })),
    );
  return error;
}

/**
 * Puts a teammate in an area (or none) in the list at once, then writes it. A read of the team on
 * its way is called off first, so an answer from before the tap can't move it back; a write that
 * fails puts back only that teammate's area. Resolves with the write's error, or null.
 */
export async function setAreaOptimistically<E>(
  client: QueryClient,
  teammateId: string,
  areaId: string | null,
  write: () => Promise<{ error: E | null }>,
): Promise<E | null> {
  const key = queryKeys.teammates;
  await client.cancelQueries({ queryKey: key, exact: true });
  const before = client
    .getQueryData<readonly TeammateSummary[]>(key)
    ?.find((entry) => entry.id === teammateId)?.areaId;
  const put = (value: string | null) =>
    client.setQueryData<readonly TeammateSummary[]>(key, (team) =>
      team?.map((teammate) =>
        teammate.id === teammateId ? { ...teammate, areaId: value } : teammate,
      ),
    );
  put(areaId);
  const { error } = await write();
  if (error && before !== undefined) put(before);
  return error;
}

/**
 * Puts teammates in an area (or none) in this order in the list at once, then writes it. A read of
 * the team on its way is called off first, so an answer from before the drop can't move them
 * back; a write that fails reads the team again, which puts back what the server kept. Resolves
 * with the write's error, or null.
 */
export async function arrangeOptimistically<E>(
  client: QueryClient,
  areaId: string | null,
  teammateIds: string[],
  write: () => Promise<{ error: E | null }>,
): Promise<E | null> {
  const key = queryKeys.teammates;
  await client.cancelQueries({ queryKey: key, exact: true });
  client.setQueryData<readonly TeammateSummary[]>(key, (team) =>
    team ? arrangeInArea(team, areaId, teammateIds) : team,
  );
  const { error } = await write();
  if (error) await client.invalidateQueries({ queryKey: key, exact: true });
  return error;
}
