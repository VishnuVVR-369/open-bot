import "server-only";
import type { ApiInputs } from "@open-bot/api";
import { worker } from "@/lib/server/worker";

type Inputs = ApiInputs["areas"];

/**
 * Areas of life that group your teammates. The worker writes them, so a teammate is never put in
 * an area deleted at the same moment.
 */
export function createArea(input: Inputs["create"]): Promise<{ areaId: string }> {
  return worker.areas.create(input);
}

export function updateArea(input: Inputs["update"]): Promise<{ ok: true }> {
  return worker.areas.update(input);
}

export function reorderAreas(input: Inputs["reorder"]): Promise<{ ok: true }> {
  return worker.areas.reorder(input);
}

export function removeArea(input: Inputs["remove"]): Promise<{ ok: true }> {
  return worker.areas.remove(input);
}

/** Put a teammate in an area, or in none. */
export function setTeammateArea(input: ApiInputs["teammates"]["setArea"]): Promise<{ ok: true }> {
  return worker.teammates.setArea(input);
}

/** Put teammates in an area, or in none, in an order: one list, as you dragged it. */
export function arrangeTeammates(input: ApiInputs["teammates"]["arrange"]): Promise<{ ok: true }> {
  return worker.teammates.arrange(input);
}
