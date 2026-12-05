"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useId, useState } from "react";
import { signGuestbookAction, type SignState } from "./actions";

const MAX = 300;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const length = (s: string) => Array.from(segmenter.segment(s.trim())).length;

/**
 * The form for signing a guestbook, or, with `parentUri`, for a threaded
 * reply to one of its entries.
 */
export default function SignForm({
  ownerDid,
  rkey,
  parentUri,
  onSigned,
}: {
  ownerDid: string;
  rkey: string;
  parentUri?: string;
  /** Called once the entry is posted. */
  onSigned?: () => void;
}) {
  const router = useRouter();
  const id = useId();
  const [text, setText] = useState("");
  const [state, action, pending] = useActionState<SignState, FormData>(
    async (prev, form) => {
      const result = await signGuestbookAction(ownerDid, rkey, prev, form);
      if (result.status === "signed") {
        setText("");
        // Show the new entry.
        router.refresh();
        onSigned?.();
      }
      return result;
    },
    { status: "idle" },
  );
  const used = length(text);
  return (
    <form action={action} className={parentUri ? "guestbook-form reply-form" : "guestbook-form"}>
      {parentUri && <input type="hidden" name="parent" value={parentUri} />}
      <label htmlFor={id} className={parentUri ? "sr-only" : undefined}>
        {parentUri ? "Your reply" : "Sign the guestbook"}
      </label>
      <textarea
        id={id}
        name="text"
        rows={parentUri ? 2 : 3}
        autoFocus={!!parentUri}
        value={text}
        onChange={(e) => setText(e.target.value)}
        required
      />
      <div className="guestbook-form-row">
        <span className={used > MAX ? "counter over" : "counter"}>
          {used}/{MAX}
        </span>
        <button type="submit" disabled={pending || used === 0 || used > MAX}>
          {parentUri ? (pending ? "Replying…" : "Reply") : pending ? "Signing…" : "Sign"}
        </button>
      </div>
      {!parentUri && (
        <p className="hint">
          Your entry is posted as a reply from your Bluesky account (or wherever your account is hosted).
        </p>
      )}
      {state.status === "error" && (
        <p className="error" role="alert">
          {state.message} {state.login && <Link href="/login">Sign in</Link>}
        </p>
      )}
      {state.status === "signed" && !parentUri && (
        <p className="notice-inline" role="status">
          Thanks for signing!
        </p>
      )}
    </form>
  );
}
