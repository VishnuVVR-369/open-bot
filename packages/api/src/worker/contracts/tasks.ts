import { base, id, ok } from "../base";
import { z } from "zod";
import { taskChangesSchema, taskInputSchema, taskMoveSchema, taskStartSchema } from "../../tasks";

export const tasksContract = {
  create: base
    .route({ method: "POST", path: "/internal/tasks" })
    .input(taskInputSchema)
    .output(z.object({ id: z.string() })),
  update: base
    .route({ method: "POST", path: "/internal/tasks/{taskId}" })
    .input(taskChangesSchema.extend({ taskId: id }))
    .output(ok),
  move: base
    .route({ method: "POST", path: "/internal/tasks/{taskId}/move" })
    .input(taskMoveSchema)
    .output(ok),
  remove: base
    .route({ method: "POST", path: "/internal/tasks/{taskId}/delete" })
    .input(z.object({ taskId: id }))
    .output(ok),
  /** Hand the task to its teammate in a new chat. */
  start: base
    .route({ method: "POST", path: "/internal/tasks/{taskId}/start" })
    .input(taskStartSchema)
    .output(z.object({ chatId: z.string().nullable() })),
};
