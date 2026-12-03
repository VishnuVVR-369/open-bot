import type { TeammateSummary } from "@open-bot/api";
import type { Area, AreaInput } from "@open-bot/domain";
import { safe } from "@orpc/client";
import { Alert } from "react-native";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { haptics } from "@/lib/haptics";
import { queryClient, queryKeys } from "@/lib/query";
import { arrangeOptimistically, setAreaOptimistically } from "./optimistic";

/** Puts a teammate in an area, saying why if it couldn't. */
export async function moveToArea(
  teammate: Pick<TeammateSummary, "id" | "name">,
  areaId: string | null,
) {
  haptics.tap();
  const error = await setAreaOptimistically(queryClient, teammate.id, areaId, () =>
    safe(api.teammates.setArea({ teammateId: teammate.id, areaId })),
  );
  void queryClient.invalidateQueries({ queryKey: queryKeys.teammates });
  if (error) {
    haptics.error();
    Alert.alert(`Couldn't move ${teammate.name}`, errorMessage(error));
  }
}

/** Puts teammates in an area (none with null) in this order, saying why if it couldn't. */
export async function arrangeTeammates(areaId: string | null, teammateIds: string[]) {
  const error = await arrangeOptimistically(queryClient, areaId, teammateIds, () =>
    safe(api.teammates.arrange({ areaId, teammateIds })),
  );
  if (error) {
    haptics.error();
    Alert.alert("Couldn't move the teammate", errorMessage(error));
  }
}

function refreshAreas() {
  void queryClient.invalidateQueries({ queryKey: queryKeys.areas });
  void queryClient.invalidateQueries({ queryKey: queryKeys.teammates });
}

/** Adds an area, or renames one; the error to show, or the area's id. */
export async function saveArea(
  input: AreaInput,
  areaId?: string,
): Promise<{ areaId: string } | { error: string }> {
  const { error, data } = areaId
    ? await safe(api.areas.update({ areaId, ...input }).then(() => ({ areaId })))
    : await safe(api.areas.create(input));
  refreshAreas();
  if (error) return { error: errorMessage(error) };
  return data;
}

/** Asks, then deletes an area; its teammates stay, in none. */
export function confirmRemoveArea(area: Area, members: number) {
  haptics.tap();
  Alert.alert(
    `Delete ${area.name}?`,
    members === 0
      ? "Nobody is in it."
      : `${members === 1 ? "Its teammate stays" : `Its ${members} teammates stay`} on your team, in no area.`,
    [
      { text: "Keep it", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const { error } = await safe(api.areas.remove({ areaId: area.id }));
          refreshAreas();
          if (error) {
            haptics.error();
            Alert.alert(`Couldn't delete ${area.name}`, errorMessage(error));
            return;
          }
          haptics.success();
        },
      },
    ],
  );
}
