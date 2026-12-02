import { useQuery } from "@tanstack/react-query";
import type { Area } from "@open-bot/domain";
import { api } from "@/lib/api";
import { callAnswer } from "@/lib/errors";
import { queryKeys } from "@/lib/query";

export const useTeammates = () =>
  useQuery({ queryKey: queryKeys.teammates, queryFn: () => api.teammates.list() });

/**
 * The areas of life teammates are grouped under, in your order. A server from before areas has no
 * such procedure: that reads as no areas, so the lists show as they did.
 */
export const useAreas = () =>
  useQuery({
    queryKey: queryKeys.areas,
    queryFn: (): Promise<Area[]> =>
      api.areas.list().catch((error: unknown) => {
        if (callAnswer(error).code === "NOT_FOUND") return [];
        throw error;
      }),
  });

/** The instructions a teammate suggests for itself and you haven't decided, or null. */
export const usePendingProposal = (teammateId: string) =>
  useQuery({
    queryKey: queryKeys.proposal(teammateId),
    queryFn: () => api.proposals.pending({ teammateId }),
  });

/** A teammate's profile to edit, with the revision a save sends back. */
export const useTeammateProfile = (teammateId: string) =>
  useQuery({
    queryKey: queryKeys.teammateProfile(teammateId),
    queryFn: () => api.teammates.profile({ teammateId }),
  });
