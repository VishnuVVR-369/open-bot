/** The statuses a request the worker refuses can answer with. */
export type RefusalStatus = 400 | 403 | 404 | 409 | 413 | 429 | 503;

/**
 * A request the worker can't do as asked, with a message for whoever asked: the owner, through
 * a procedure, gets `status` and the message; a teammate, through a tool, gets the message as the
 * tool's failed reply. Every service's own error extends this, so both map it in one place
 * (`rpc/errors.ts`, `tools/handlers.ts`). Anything else is a fault, logged and answered as one.
 */
export class WorkerError extends Error {
  constructor(
    readonly status: RefusalStatus,
    message: string,
  ) {
    super(message);
  }
}

/**
 * The computer didn't wake, or Codex on it couldn't be reached: a request that needs it can't
 * run now, and trying again later can work. The owner's apps say the computer is away.
 */
export class ComputerUnreachable extends WorkerError {
  constructor(message: string, cause: unknown) {
    super(503, message);
    this.cause = cause;
  }
}
