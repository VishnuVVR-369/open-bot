import { DESKTOP_DEVICE_ID, type DesktopEgressToken } from "@open-bot/api/desktop";
import { issueToken } from "@open-bot/domain/server";
import { NextResponse } from "next/server";
import { serverEnv } from "@/lib/server/env";
import { authed } from "@/lib/server/route";

/**
 * The desktop app asks for this with its signed-in session, then opens the egress tunnel.
 * `?device=<id>&name=<name>` names the install.
 */
export const GET = authed(async (request: Request) => {
  const params = new URL(request.url).searchParams;
  const id = params.get("device")?.trim() ?? "";
  if (!DESKTOP_DEVICE_ID.test(id))
    return NextResponse.json({ error: "Name the install with ?device=<id>." }, { status: 400 });
  const name = params.get("name")?.trim().slice(0, 80) || "Mac";
  return NextResponse.json({
    url: `${serverEnv.workerWsUrl}/egress/agent`,
    token: issueToken("egress", serverEnv.workerSecret, 120, {
      agent: { kind: "desktop", id, name },
    }),
  } satisfies DesktopEgressToken);
});
