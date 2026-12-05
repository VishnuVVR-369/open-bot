import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getSession, ownerExists } from "@/lib/server/session";
import { NEXT_PARAM, safeNext, signInPath } from "@/lib/sign-in-return";
import { AuthForm } from "../auth-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const value = params[NEXT_PARAM];
  // ChatGPT asking for access sends you here first (its request rides along, signed).
  const forChatgpt = typeof params.client_id === "string" && typeof params.sig === "string";
  // ...and when it asks you to sign in again (`prompt=login`), you do, even with a session.
  const signInAgain =
    forChatgpt && typeof params.prompt === "string" && params.prompt.split(" ").includes("login");
  const next = safeNext(typeof value === "string" ? value : null);
  if (!signInAgain && (await getSession())) redirect(next);
  if (!(await ownerExists())) redirect(signInPath(next, "/setup"));
  return (
    <>
      <div className="flex flex-col gap-2">
        <h1 className="text-[28px] leading-tight font-semibold">Welcome back</h1>
        <p className="text-[14.5px] text-muted-foreground">
          {forChatgpt
            ? "Sign in to let ChatGPT work with your teammates."
            : "Your teammates kept working while you were away."}
        </p>
      </div>
      <AuthForm mode="login" next={next} />
    </>
  );
}
