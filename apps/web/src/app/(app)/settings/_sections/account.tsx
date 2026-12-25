"use client";

import Link from "next/link";
import { LogOut } from "lucide-react";
import { PLANS } from "@codaq/core";
import { useSession } from "@/components/app/session";
import { account } from "@/lib/api";
import { Panel, Row, CopyButton } from "./ui";

export function AccountSection() {
  const { me, logout } = useSession();
  const planName = PLANS[me.plan]?.name ?? me.plan;
  return (
    <>
      <Panel title="Account details">
        <dl>
          <Row label="Email">
            {me.email}
            <p className="mt-0.5 text-xs text-slate">
              Your email is your sign-in. Each email can have only one Codaq
              account, so it can&apos;t be changed.
            </p>
          </Row>
          <Row label="Plan">
            {planName}{" "}
            <Link
              href="/billing"
              className="ml-2 text-xs text-pink hover:underline"
            >
              {me.plan === "FREE" ? "Upgrade" : "Manage"}
            </Link>
          </Row>
          {me.createdAt && (
            <Row label="Member since">
              {new Date(me.createdAt).toLocaleDateString(undefined, {
                year: "numeric",
                month: "long",
                day: "numeric",
              })}
            </Row>
          )}
          <Row label="Status">
            {me.status === "ACTIVE" ? "Active" : me.status.toLowerCase()}
          </Row>
          <Row label="Account ID">
            <span className="font-mono text-xs text-slate-2">{me.sub}</span>
            <CopyButton value={me.sub} />
          </Row>
        </dl>
      </Panel>
      <Panel
        title="Sign out"
        description="Sign out of Codaq in this browser."
        footer={
          <button
            type="button"
            className="btn-outline px-4 py-2"
            onClick={() => void logout()}
          >
            <LogOut className="size-4" /> Log out
          </button>
        }
      />
    </>
  );
}
