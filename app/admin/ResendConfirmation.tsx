"use client";

import { useState, useTransition } from "react";
import { resendConfirmationEmail } from "./actions";

/** "Resend confirmation email" for one unconfirmed sign-up. */
export default function ResendConfirmation({ did }: { did: string }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  return (
    <>
      <button
        type="button"
        className="link-button"
        disabled={pending}
        onClick={() =>
          startTransition(async () => {
            const r = await resendConfirmationEmail(did);
            setResult(r.ok ? { ok: true, message: "Sent." } : { ok: false, message: r.message });
          })
        }
      >
        {pending ? "Sending…" : "Resend confirmation email"}
      </button>
      {result && (
        <span className={result.ok ? "muted" : "error"} role={result.ok ? "status" : "alert"}>
          {" "}
          {result.message}
        </span>
      )}
    </>
  );
}
