"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Spinner } from "@codaq/ui";
import { GIT_INFO, integrationsApi, takeGitReturn, type GitHost } from "@/lib/integrations";

/**
 * Where GitHub/GitLab send the customer back after signing in (and, on GitHub, choosing
 * repositories). Finishes the connection on the server, then returns to where they started.
 */
export function GitCallback({ host }: { host: GitHost }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [toApp, setToApp] = useState<string | null>(null);
  const ran = useRef(false);
  useEffect(() => {
    if (ran.current) return;
    ran.current = true;
    const q = new URLSearchParams(location.search);
    const code = q.get("code");
    const state = q.get("state");
    // Started in the Codaq mobile app ("m." state, see services/api/src/lib/git-auth.ts): hand the
    // result back to the app, which finishes the connection with its own session.
    if (state?.startsWith("m.")) {
      const back = `codaq://oauth-return?${new URLSearchParams({ host, ...Object.fromEntries(q) })}`;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setToApp(back);
      location.replace(back);
      return;
    }
    const back = takeGitReturn();
    if (q.get("error")) {
      setError(q.get("error_description") ?? `${GIT_INFO[host].label} sign-in was cancelled.`);
      return;
    }
    // GitHub sends people back without a code after they only changed which repositories Codaq can use.
    if (!code || !state) return void router.replace(back);
    integrationsApi
      .finishGitSignIn(host, code, state)
      .then(() => router.replace(back))
      .catch((e) => setError((e as Error).message));
  }, [host, router]);

  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
      {toApp ? (
        <>
          <p className="max-w-sm text-sm text-slate">Returning to the Codaq app…</p>
          <a href={toApp} className="btn-primary">
            Open Codaq
          </a>
        </>
      ) : error ? (
        <>
          <p className="max-w-sm text-sm text-slate">{error}</p>
          <Link href="/import" className="btn-outline">
            Back to Import
          </Link>
        </>
      ) : (
        <>
          <Spinner className="size-7" />
          <p className="text-sm text-slate">Connecting {GIT_INFO[host].label}…</p>
        </>
      )}
    </div>
  );
}
