import "server-only";
import { ApiError } from "@/lib/server/api/errors";
import { os } from "@/lib/server/api/rpc";
import {
  arrangeTeammates,
  createArea,
  removeArea,
  reorderAreas,
  setTeammateArea,
  updateArea,
} from "./areas";
import { listAreas, listTeammates } from "./queries";
import {
  acceptProposal,
  archiveTeammate,
  createTeammate,
  dismissProposal,
  duplicateTeammate,
  getSpending,
  getTeammateProfile,
  importTeammate,
  listLessons,
  pendingProposalFor,
  setBudget,
  setLead,
  updateTeammate,
} from "./service";

/**
 * Teammates, the areas of life they're grouped under, and the instructions they suggest for
 * themselves, as the browser and the phone ask (`contract.teammates`, `contract.areas` and
 * `contract.proposals`).
 */
export function teammateRoutes() {
  return {
    teammates: {
      list: os.teammates.list.handler(() => listTeammates()),
      profile: os.teammates.profile.handler(({ input }) => getTeammateProfile(input.teammateId)),
      lessons: os.teammates.lessons.handler(({ input }) => listLessons(input.teammateId)),
      spending: os.teammates.spending.handler(async ({ input }) => {
        const spending = await getSpending(input.teammateId);
        if (!spending) throw new ApiError("NOT_FOUND", "No such teammate.");
        return spending;
      }),
      create: os.teammates.create.handler(({ input }) => createTeammate(input)),
      update: os.teammates.update.handler(({ input }) => updateTeammate(input)),
      duplicate: os.teammates.duplicate.handler(({ input }) => duplicateTeammate(input)),
      import: os.teammates.import.handler(({ input }) => importTeammate(input)),
      setLead: os.teammates.setLead.handler(({ input }) => setLead(input)),
      archive: os.teammates.archive.handler(({ input }) => archiveTeammate(input)),
      setBudget: os.teammates.setBudget.handler(({ input }) => setBudget(input)),
      setArea: os.teammates.setArea.handler(({ input }) => setTeammateArea(input)),
      arrange: os.teammates.arrange.handler(({ input }) => arrangeTeammates(input)),
    },
    areas: {
      list: os.areas.list.handler(() => listAreas()),
      create: os.areas.create.handler(({ input }) => createArea(input)),
      update: os.areas.update.handler(({ input }) => updateArea(input)),
      reorder: os.areas.reorder.handler(({ input }) => reorderAreas(input)),
      remove: os.areas.remove.handler(({ input }) => removeArea(input)),
    },
    proposals: {
      pending: os.proposals.pending.handler(({ input }) => pendingProposalFor(input.teammateId)),
      accept: os.proposals.accept.handler(({ input }) => acceptProposal(input)),
      dismiss: os.proposals.dismiss.handler(({ input }) => dismissProposal(input)),
    },
  };
}
