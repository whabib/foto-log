"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { hideSubject } from "./actions";

/** Hides an account, photo or post that has no labels yet, so isn't in the list. */
export default function HideForm() {
  const router = useRouter();
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [pending, start] = useTransition();

  return (
    <form
      className="admin-search"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const data = new FormData(form);
        const subject = String(data.get("subject") ?? "").trim();
        if (!subject || !window.confirm(`Hide ${subject} from foto-log?`)) return;
        setResult(null);
        start(async () => {
          const r = await hideSubject(subject, String(data.get("note") ?? ""));
          setResult(r.ok ? { ok: true, message: "Hidden." } : r);
          if (r.ok) {
            form.reset();
            router.refresh();
          }
        });
      }}
    >
      <label htmlFor="hide-subject">Hide an account or a post that isn&apos;t listed</label>{" "}
      <input id="hide-subject" name="subject" required maxLength={1000} placeholder="@name.bsky.social, DID or at://…" />{" "}
      <input name="note" aria-label="A note for other admins (optional)" maxLength={300} placeholder="Note (optional)" />{" "}
      <button type="submit" disabled={pending}>
        Hide
      </button>
      {result && (
        <span className={result.ok ? "muted" : "field-error"} role={result.ok ? "status" : "alert"}>
          {" "}
          {result.message}
        </span>
      )}
    </form>
  );
}
