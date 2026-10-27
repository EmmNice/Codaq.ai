"use client";

import { ROLE_DESCRIPTIONS, ROLE_LABELS } from "@codaq/core";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Loader2, Users } from "lucide-react";
import { Alert, Spinner } from "@codaq/ui";
import { useSession } from "@/components/app/session";
import { workspacesApi } from "@/lib/api";

/** /invite?token=… — join a workspace. Only the account with the invited email can accept. */
export default function InvitePage() {
  const token = useSearchParams().get("token") ?? "";
  const router = useRouter();
  const { me, refreshWorkspaces, refreshProjects, setWorkspaceId } = useSession();
  const [info, setInfo] = useState<Awaited<ReturnType<typeof workspacesApi.previewInvite>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    workspacesApi.previewInvite(token).then(setInfo).catch((e) => setError((e as Error).message));
  }, [token]);

  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      const { workspace } = await workspacesApi.acceptInvite(token);
      await Promise.all([refreshWorkspaces(), refreshProjects()]);
      setWorkspaceId(workspace.workspaceId);
      router.replace("/projects");
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-md px-5 pt-16 pb-16">
      <div className="card p-6 text-center">
        <Users className="mx-auto size-8 text-pink" />
        {!info && !error && <div className="mt-6 flex justify-center"><Spinner /></div>}
        {error && <div className="mt-4 text-left"><Alert>{error}</Alert></div>}
        {info && (
          <>
            <h1 className="mt-4 text-xl font-semibold text-white">Join {info.workspaceName}</h1>
            <p className="mt-2 text-sm text-slate">{info.ownerName} invited {info.email} to join as {info.role === "admin" ? "an" : "a"} <strong className="text-white">{ROLE_LABELS[info.role ?? "developer"]}</strong>.</p>
            <p className="mt-1 text-xs text-slate">{ROLE_DESCRIPTIONS[info.role ?? "developer"]}</p>
            {info.email.toLowerCase() !== me.email.toLowerCase() ? (
              <p className="mt-4 rounded-xl bg-warning/10 p-3 text-sm text-warning">You&apos;re signed in as {me.email}. Sign in with {info.email} to accept this invitation.</p>
            ) : (
              <button type="button" disabled={busy} onClick={() => void accept()} className="btn-primary mt-6 w-full py-3">
                {busy && <Loader2 className="size-4 animate-spin" />} Accept invitation
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
