import { discoveryDocument } from "@/lib/server/oauth-metadata";

export const dynamic = "force-dynamic";

/** OAuth discovery for ChatGPT, built by Better Auth (`discoveryDocument`). */
export const GET = discoveryDocument;
