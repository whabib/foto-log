"use client";

import { useActionState } from "react";
import { checkInvite } from "../actions";

/** Checks a handle for an invite and, if it's free, shows the command that mints the code. */
export default function InviteForm() {
  const [result, action, pending] = useActionState(checkInvite, null);
  return (
    <>
      <form action={action} className="login-form">
        <label htmlFor="handle">Handle they want</label>
        <input id="handle" name="handle" type="text" placeholder="name" autoCapitalize="none" autoCorrect="off" spellCheck={false} required />
        <p className="hint">Just the name; it becomes name.foto-log.com.</p>
        <button type="submit" disabled={pending}>
          {pending ? "Checking…" : "Check"}
        </button>
      </form>
      {result && !result.ok && (
        <p className="error" role="alert">
          {result.message}
        </p>
      )}
      {result?.ok && (
        <div role="status">
          <p>
            <strong>OK to invite</strong> as {result.handle}
            {result.name ? (
              <>, Fotolog name {result.name} (/@{result.name})</>
            ) : (
              <>. Hyphenated handles don&rsquo;t get a Fotolog name; they go by their handle.</>
            )}
            .
          </p>
          <p>Create a single-use invite code from your Mac with:</p>
          <pre>
            <code>{result.command}</code>
          </pre>
          <p className="muted">
            Send them the code and ask them to pick {result.handle} at foto-log.com/signup. The PDS doesn&rsquo;t
            reserve the handle for the code, so check again if they take a while.
          </p>
        </div>
      )}
    </>
  );
}
