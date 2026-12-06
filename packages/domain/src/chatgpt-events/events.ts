/**
 * The events open-bot offers ChatGPT through MCP Events (the `io.modelcontextprotocol/events`
 * extension, SEP-3415), so the owner's ChatGPT hears when a teammate finishes, fails, needs an
 * approval, sends a message or asks for a screen takeover. Each event is one kind of
 * notification; `cap_reached` and `egress_unanswered` are not offered, so they always reach the
 * phone.
 */

/** The notification kinds an event can carry (the worker's `NotificationKind`s it offers). */
export type ChatgptEventKind =
  "run_finished" | "run_failed" | "approval" | "takeover_request" | "teammate_message";

export const CHATGPT_EVENT_NAMES = [
  "run_finished",
  "run_failed",
  "approval_requested",
  "teammate_message",
  "takeover_requested",
] as const;
export type ChatgptEventName = (typeof CHATGPT_EVENT_NAMES)[number];

/** Which event a notification of each kind is. */
export const CHATGPT_EVENT_FOR_KIND: Record<ChatgptEventKind, ChatgptEventName> = {
  run_finished: "run_finished",
  run_failed: "run_failed",
  approval: "approval_requested",
  takeover_request: "takeover_requested",
  teammate_message: "teammate_message",
};

export function chatgptEventFor(kind: string): ChatgptEventName | null {
  return Object.hasOwn(CHATGPT_EVENT_FOR_KIND, kind)
    ? CHATGPT_EVENT_FOR_KIND[kind as ChatgptEventKind]
    : null;
}

/**
 * What every event delivers, in `data`: plain text to pass on as it is, and the ids open-bot's
 * tools take, so ChatGPT can look closer or act.
 */
export interface ChatgptEventData {
  /** One or two plain sentences that say what happened, to pass on to the owner as they are. */
  text: string;
  title: string;
  /** More detail in plain text, possibly empty. */
  body: string;
  /** The notification this event is, the same id on every subscription it reaches. */
  notificationId: string;
  teammateId: string | null;
  teammateName: string | null;
  chatId: string | null;
  runId: string | null;
  /** Where the owner opens it in open-bot. */
  url: string;
  /** `approval_requested` only: the approval to decide. */
  approvalId?: string;
  /** `approval_requested` only: what kind of approval (some, like purchases, need more care). */
  approvalKind?: string;
  /** `takeover_requested` only: the takeover request. */
  takeoverId?: string;
  /** A page the teammate published for this. */
  pageId?: string;
}

const nullableString = (description: string) => ({
  type: ["string", "null"],
  description,
});

const COMMON_PAYLOAD = {
  text: {
    type: "string",
    description: "What happened, in plain sentences. Tell the owner this as it is.",
  },
  title: { type: "string" },
  body: { type: "string", description: "More detail in plain text; may be empty." },
  notificationId: { type: "string", description: "The same id on every subscription." },
  teammateId: nullableString("The teammate's id, for open-bot's tools."),
  teammateName: nullableString("The teammate's name."),
  chatId: nullableString("The chat the teammate worked in."),
  runId: nullableString("The run, for open-bot's tools."),
  url: { type: "string", description: "Where the owner opens this in open-bot." },
  pageId: { type: "string", description: "A page the teammate published for this." },
} as const;

const REQUIRED = [
  "text",
  "title",
  "body",
  "notificationId",
  "teammateId",
  "teammateName",
  "chatId",
  "runId",
  "url",
];

/** Subscription arguments every event takes: which teammates to hear about. */
export const CHATGPT_EVENT_INPUT_SCHEMA = {
  type: "object",
  properties: {
    teammates: {
      type: "array",
      items: { type: "string", minLength: 1, maxLength: 200 },
      minItems: 1,
      maxItems: 50,
      description:
        "Only these teammates, by id or name. Leave out to hear about every teammate and about open-bot itself.",
    },
  },
  additionalProperties: false,
} as const;

/** The subscription arguments, as the worker reads them. */
export interface ChatgptEventArguments {
  teammates?: string[];
}

interface EventDescriptor {
  name: ChatgptEventName;
  description: string;
  delivery: ["webhook"];
  inputSchema: typeof CHATGPT_EVENT_INPUT_SCHEMA;
  payloadSchema: Record<string, unknown>;
}

function payload(extra: Record<string, unknown> = {}, required: string[] = []) {
  return {
    type: "object",
    properties: { ...COMMON_PAYLOAD, ...extra },
    required: [...REQUIRED, ...required],
  };
}

/** `events/list`, as open-bot answers it. */
export const CHATGPT_EVENTS: readonly EventDescriptor[] = [
  {
    name: "run_finished",
    description:
      "A teammate finished a piece of work or replied. Tell the owner briefly; fetch more with open-bot's tools only if they ask.",
    delivery: ["webhook"],
    inputSchema: CHATGPT_EVENT_INPUT_SCHEMA,
    payloadSchema: payload(),
  },
  {
    name: "run_failed",
    description:
      "A teammate couldn't finish its work, or something it sent failed. Tell the owner.",
    delivery: ["webhook"],
    inputSchema: CHATGPT_EVENT_INPUT_SCHEMA,
    payloadSchema: payload(),
  },
  {
    name: "approval_requested",
    description:
      "A teammate needs the owner's approval before it acts. Ask the owner; never decide it yourself.",
    delivery: ["webhook"],
    inputSchema: CHATGPT_EVENT_INPUT_SCHEMA,
    payloadSchema: payload(
      {
        approvalId: { type: "string", description: "The approval to decide." },
        approvalKind: { type: "string", description: "What kind of approval it is." },
      },
      ["approvalId"],
    ),
  },
  {
    name: "teammate_message",
    description: "A teammate, or open-bot itself, has something to tell the owner. Pass it on.",
    delivery: ["webhook"],
    inputSchema: CHATGPT_EVENT_INPUT_SCHEMA,
    payloadSchema: payload(),
  },
  {
    name: "takeover_requested",
    description:
      "A teammate needs the owner to take over its screen on the computer (for example to sign in). Tell the owner; only they can do it, in open-bot.",
    delivery: ["webhook"],
    inputSchema: CHATGPT_EVENT_INPUT_SCHEMA,
    payloadSchema: payload({
      takeoverId: { type: "string", description: "The takeover request." },
    }),
  },
];

/** Where open-bot opens a notification, as a path of the web app. */
export function notificationPath(event: {
  kind: string;
  pageId?: string | null;
  chatId: string | null;
  runId: string | null;
}): string {
  if (event.kind === "approval") return "/approvals";
  if (event.pageId) return `/pages/${event.pageId}`;
  if (event.chatId) return `/chats/${event.chatId}${event.runId ? `#run-${event.runId}` : ""}`;
  return "/";
}
