import { base, id, ok } from "../base";
import { approvalStatusSchema, viaAppSchema } from "@open-bot/domain";
import { z } from "zod";
import { decideApprovalInputSchema } from "../../contracts/approvals";

export const approvalsContract = {
  /**
   * Says how the approval ended, also when it was decided elsewhere first or expired. `via` is the
   * app the owner decided it from, like ChatGPT, or null for open-bot's own.
   */
  decide: base
    .route({ method: "POST", path: "/internal/approvals/{approvalId}/decide" })
    .input(decideApprovalInputSchema.extend({ via: viaAppSchema.nullable() }))
    .output(z.object({ decided: z.boolean(), status: approvalStatusSchema })),
  removeRule: base
    .route({ method: "POST", path: "/internal/approval-rules/{ruleId}/delete" })
    .input(z.object({ ruleId: id }))
    .output(ok),
};
