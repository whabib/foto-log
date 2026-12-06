"use client";

import { useActionState } from "react";
import type { CodeState } from "./actions";

/**
 * The password and emailed code that deleting a pds.foto-log.com account
 * takes, with a button that has the PDS email the code. Inside a form whose
 * own action does the delete.
 */
export default function PdsAccountFields({
  requestCode,
  password,
  onPassword,
  code,
  onCode,
}: {
  requestCode: (prev: CodeState, form: FormData) => Promise<CodeState>;
  password: string;
  onPassword: (value: string) => void;
  code: string;
  onCode: (value: string) => void;
}) {
  const [state, codeAction, pending] = useActionState<CodeState, FormData>(requestCode, { status: "idle" });

  return (
    <>
      <div className="field">
        <label htmlFor="pds-password">Your foto-log.com password</label>
        <input
          id="pds-password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => onPassword(e.target.value)}
        />
      </div>
      <div className="field">
        <button type="submit" formAction={codeAction} disabled={!password || pending}>
          {pending ? "Sending…" : state.status === "sent" ? "Email me a new code" : "Email me a code"}
        </button>
        {state.status === "sent" && (
          <p className="muted" role="status">
            We sent a code to your account&apos;s email address. It works for 15 minutes; only the newest one works.
          </p>
        )}
        {state.status === "error" && (
          <p className="error" role="alert">
            {state.message}
          </p>
        )}
      </div>
      <div className="field">
        <label htmlFor="pds-code">Code from the email</label>
        <input
          id="pds-code"
          name="code"
          type="text"
          autoComplete="one-time-code"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="ABCDE-12345"
          value={code}
          onChange={(e) => onCode(e.target.value)}
        />
      </div>
    </>
  );
}
