"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { OverrideAction } from "@/lib/moderation";
import { changeOverride, type OverrideChange } from "./actions";

const LABELS: Record<OverrideChange, string> = {
  show: "Show anyway",
  hide: "Hide",
  clear: "Follow labels",
};

const QUESTIONS: Record<OverrideChange, (label: string) => string> = {
  show: (l) => `Show ${l} on foto-log despite its labels?`,
  hide: (l) => `Hide ${l} from foto-log?`,
  clear: (l) => `Go back to following Bluesky's labels for ${l}?`,
};

/** The buttons for one labeled subject on /admin/moderation, each asking before it acts. */
export default function OverrideActions({
  subject,
  label,
  current,
  labeled,
}: {
  subject: string;
  label: string;
  current: OverrideAction | null;
  /** Whether it has active labels; without any, Show anyway does nothing. */
  labeled: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const changes: OverrideChange[] = current
    ? ["clear", current === "show" ? "hide" : "show"]
    : labeled
      ? ["show", "hide"]
      : ["hide"];

  const run = (change: OverrideChange) => {
    if (!window.confirm(QUESTIONS[change](label))) return;
    const note = change === "clear" ? "" : (window.prompt("A note for other admins (optional):") ?? "");
    setError(null);
    start(async () => {
      const r = await changeOverride(subject, change, note);
      if (!r.ok) setError(r.message);
      else router.refresh();
    });
  };

  return (
    <span className="admin-actions">
      {changes.map((c) => (
        <button key={c} type="button" disabled={pending} onClick={() => run(c)}>
          {LABELS[c]}
        </button>
      ))}
      {error && (
        <span className="field-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}
