import type { Teammate } from "../../core/db-types";
import { os } from "../../core/rpc";
import type { AreaService } from "./areas";
import type { TeammateService } from "./service";

/** Writes a teammate's workspace on the computer: the run executor, which uses teammates itself. */
interface WorkspaceSync {
  syncWorkspace(teammate: Teammate): Promise<unknown>;
}

const ok = { ok: true } as const;

/**
 * Teammates and their suggested instructions, as the web app changes them
 * (`workerContract.teammates` and `workerContract.proposals`).
 */
export function teammateRoutes(
  teammates: TeammateService,
  areas: AreaService,
  executor: WorkspaceSync,
) {
  return {
    teammates: {
      create: os.teammates.create.handler(({ input }) => teammates.create(input)),
      update: os.teammates.update.handler(({ input }) =>
        teammates.update(input.teammateId, input.changes, input.expected_revision),
      ),
      export: os.teammates.export.handler(({ input }) => teammates.exportBundle(input.teammateId)),
      duplicate: os.teammates.duplicate.handler(({ input }) =>
        teammates.duplicate(input.teammateId, input.name, input.copyMemory, input.copyId),
      ),
      import: os.teammates.import.handler(({ input }) => teammates.importBundle(input.bundle)),
      setArea: os.teammates.setArea.handler(async ({ input }) => {
        await teammates.setArea(input.teammateId, input.areaId);
        return ok;
      }),
      arrange: os.teammates.arrange.handler(async ({ input }) => {
        await teammates.arrange(input.areaId, input.teammateIds);
        return ok;
      }),
      setLead: os.teammates.setLead.handler(async ({ input }) => {
        await teammates.setLead(input.teammateId);
        return ok;
      }),
      archive: os.teammates.archive.handler(async ({ input }) => {
        await teammates.archive(input.teammateId);
        return ok;
      }),
      setBudget: os.teammates.setBudget.handler(async ({ input }) => {
        await teammates.setBudget(
          input.teammateId,
          input.budget,
          input.autoApprove,
          input.expected,
        );
        return ok;
      }),
      sync: os.teammates.sync.handler(async ({ input }) => {
        await executor.syncWorkspace(await teammates.findTeammate(input.teammateId));
        return ok;
      }),
    },
    areas: {
      create: os.areas.create.handler(({ input }) => areas.create(input)),
      update: os.areas.update.handler(async ({ input: { areaId, ...area } }) => {
        await areas.update(areaId, area);
        return ok;
      }),
      reorder: os.areas.reorder.handler(async ({ input }) => {
        await areas.reorder(input.areaIds);
        return ok;
      }),
      remove: os.areas.remove.handler(async ({ input }) => {
        await areas.remove(input.areaId);
        return ok;
      }),
    },
    proposals: {
      accept: os.proposals.accept.handler(async ({ input }) => {
        await teammates.acceptProposal(input.proposalId, input.expectedInstructions);
        return ok;
      }),
      dismiss: os.proposals.dismiss.handler(async ({ input }) => {
        await teammates.dismissProposal(input.proposalId);
        return ok;
      }),
    },
  };
}
