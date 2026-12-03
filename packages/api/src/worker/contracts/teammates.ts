import { base, computer, id, ok } from "../base";
import {
  areaInputSchema,
  teammateProfileChangesSchema,
  teammateProfileSchema,
  createTeammateSchema,
  createdTeammateSchema,
  type TeammateBundle,
  teammateBundleSchema,
  updatedTeammateSchema,
} from "@open-bot/domain";
import { z } from "zod";
import { budgetInputSchema, proposalAcceptSchema } from "../../teammates";

export const teammatesContract = {
  /** The same service that creates a teammate when another teammate asks to. */
  create: base
    .route({ method: "POST", path: "/internal/teammates" })
    .input(createTeammateSchema)
    .output(createdTeammateSchema),
  /** Refused with 409 when `expected_revision` is not the teammate's revision now. */
  update: base
    .route({ method: "POST", path: "/internal/teammates/{teammateId}" })
    .input(
      z.object({
        teammateId: id,
        changes: teammateProfileChangesSchema,
        expected_revision: z.string().min(1).max(128),
      }),
    )
    .output(updatedTeammateSchema),
  /** The teammate as a file (`teammateBundleSchema`), and its slug for the file name. */
  export: base
    .route({ method: "GET", path: "/internal/teammates/{teammateId}/export" })
    .input(z.object({ teammateId: id }))
    // Everything the teammate has, as it is: a file can hold more than one may import.
    .output(
      z.object({
        slug: z.string(),
        bundle: z.custom<TeammateBundle>((value) => typeof value === "object" && value !== null),
      }),
    ),
  /**
   * A new teammate set up like another; its routines, watches and reminders start paused.
   * Memory and lessons come along with `copyMemory`. The copy is made under `copyId`, so the same
   * ask sent again answers with that copy instead of making another; an id another teammate has,
   * or a copy of someone else, is refused with 409.
   */
  duplicate: base
    .route({ method: "POST", path: "/internal/teammates/{teammateId}/duplicate" })
    .input(
      z.object({
        teammateId: id,
        name: teammateProfileSchema.shape.name,
        copyMemory: z.boolean(),
        copyId: id,
      }),
    )
    .output(z.object({ teammateId: z.string(), chatId: z.string(), memoryCopied: z.boolean() })),
  /** A new teammate from an exported file; its routines and page watches start paused. */
  import: base
    .route({ method: "POST", path: "/internal/teammates/import" })
    .input(z.object({ bundle: teammateBundleSchema }))
    .output(
      z.object({
        teammateId: z.string(),
        chatId: z.string(),
        name: z.string(),
        paused: z.number().int().nonnegative(),
      }),
    ),
  /** Put a teammate in an area, or in none with null; a deleted area is refused with 404. */
  setArea: base
    .route({ method: "POST", path: "/internal/teammates/{teammateId}/area" })
    .input(z.object({ teammateId: id, areaId: id.nullable() }))
    .output(ok),
  /**
   * These teammates in this area (none with null), in this order; the area's others follow. A
   * deleted area is refused with 404.
   */
  arrange: base
    .route({ method: "POST", path: "/internal/teammates/order" })
    .input(z.object({ areaId: id.nullable(), teammateIds: z.array(id).max(500) }))
    .output(ok),
  /** Make this teammate the lead. */
  setLead: base
    .route({ method: "POST", path: "/internal/teammates/{teammateId}/lead" })
    .input(z.object({ teammateId: id }))
    .output(ok),
  /**
   * Archive a teammate and stop its work. Never wakes the computer to answer; its screen is
   * forgotten on the way, waking the computer for that only.
   */
  archive: base
    .route({ method: "POST", path: "/internal/teammates/{teammateId}/archive" })
    .input(z.object({ teammateId: id }))
    .output(ok),
  setBudget: base
    .route({ method: "POST", path: "/internal/teammates/{teammateId}/budget" })
    .input(budgetInputSchema)
    .output(ok),
  /** Write the teammate's workspace (AGENTS.md, skills) on the computer now. */
  sync: computer
    .route({ method: "POST", path: "/internal/teammates/{teammateId}/sync" })
    .input(z.object({ teammateId: id }))
    .output(ok),
};

/** Areas of life that group your teammates; a name you already have is refused with 409. */
export const areasContract = {
  create: base
    .route({ method: "POST", path: "/internal/areas" })
    .input(areaInputSchema)
    .output(z.object({ areaId: z.string() })),
  update: base
    .route({ method: "POST", path: "/internal/areas/{areaId}" })
    .input(areaInputSchema.extend({ areaId: id }))
    .output(ok),
  /** The areas in this order; ones left out keep their order after these. */
  reorder: base
    .route({ method: "POST", path: "/internal/areas/order" })
    .input(z.object({ areaIds: z.array(id).max(100) }))
    .output(ok),
  /** Its teammates stay, in no area. */
  remove: base
    .route({ method: "POST", path: "/internal/areas/{areaId}/remove" })
    .input(z.object({ areaId: id }))
    .output(ok),
};

export const proposalsContract = {
  /**
   * Take suggested instructions; the same decision again succeeds, the other is a 409, as is one
   * whose instructions aren't `expectedInstructions` any more or whose teammate was archived.
   */
  accept: base
    .route({ method: "POST", path: "/internal/proposals/{proposalId}/accept" })
    .input(proposalAcceptSchema)
    .output(ok),
  dismiss: base
    .route({ method: "POST", path: "/internal/proposals/{proposalId}/dismiss" })
    .input(z.object({ proposalId: id }))
    .output(ok),
};
