import type { Metadata } from "next";
import { ConsentForm } from "@/features/chatgpt-access";
import { requireUser } from "@/lib/server/session";

export const metadata: Metadata = { title: "Allow ChatGPT" };

/**
 * Where the OAuth flow asks you to allow or deny ChatGPT, once you're signed in. Its request
 * arrives signed in this page's query, and the form sends it back with your answer.
 */
export default async function ConsentPage({ searchParams }: PageProps<"/oauth/consent">) {
  const user = await requireUser();
  const params = await searchParams;
  const request =
    typeof params.client_id === "string" && typeof params.sig === "string"
      ? {
          stayConnected:
            typeof params.scope === "string" && params.scope.split(" ").includes("offline_access"),
        }
      : null;
  return <ConsentForm email={user.email} request={request} />;
}
