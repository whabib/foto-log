"use client";

import { useState, useTransition } from "react";
import type { SignupChange } from "@/lib/signup";
import { EXTRA_STEP } from "@/lib/signup";
import { changeSignup } from "./actions";

/** The admin's sign-up switches: more today, the daily limit, and sign-up itself. */
export default function SignupControls({ enabled, limited }: { enabled: boolean; limited: boolean }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (change: SignupChange) =>
    startTransition(async () => {
      const r = await changeSignup(change);
      setError(r.ok ? null : r.message);
    });
  return (
    <div className="admin-signup-controls">
      {limited && (
        <button type="button" disabled={pending} onClick={() => run("add-extra")}>
          Allow {EXTRA_STEP} more today
        </button>
      )}
      <button type="button" disabled={pending} onClick={() => run(limited ? "unlimit" : "limit")}>
        {limited ? "Remove the daily limit" : "Restore the daily limit"}
      </button>
      <button type="button" disabled={pending} onClick={() => run(enabled ? "disable" : "enable")}>
        {enabled ? "Turn sign-up off" : "Turn sign-up on"}
      </button>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
