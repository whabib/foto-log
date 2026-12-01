"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { NAME_MAX, NAME_MIN, nameProblem, normalizeName, PDS_HANDLE_SUFFIX } from "@/lib/fotolog-name";
import { checkFotologName, claimFotologName } from "./actions";

type Props = {
  /** The member's Fotolog name, once set. */
  name: string | null;
  handle: string | null;
  /** What to call the handle, from where the account is hosted: "Bluesky handle", "foto-log handle" or "handle". */
  handleKind: string;
  /** Which name the member is shown by; part of the settings form's Save. */
  primary: "fotolog" | "bluesky";
  onPrimaryChange: (p: "fotolog" | "bluesky") => void;
  disabled?: boolean;
};

type Check = { name: string; message: string; ok: boolean } | null;

/**
 * The member's Fotolog name. Before it's set: a box with a live check and a
 * Set button, which saves it at once since it can only be done once. After:
 * the choice of showing it or the handle, saved with the form.
 */
export default function FotologNameField({ name, handle, handleKind, primary, onPrimaryChange, disabled }: Props) {
  // A name.foto-log.com account's Fotolog name is its handle's name: there's
  // nothing to choose between, so just say so.
  if (name && handle === `${name}${PDS_HANDLE_SUFFIX}`) {
    return (
      <fieldset className="field">
        <legend>Fotolog name</legend>
        <p className="fotolog-name">{name}</p>
        <input type="hidden" name="primaryName" value="fotolog" />
        <p className="hint">
          It matches your {handleKind}, <strong>@{handle}</strong>, and can&rsquo;t be changed. Your page is
          foto-log.com/@{name}.
        </p>
      </fieldset>
    );
  }
  if (name) {
    return (
      <fieldset className="field">
        <legend>Fotolog name</legend>
        <p className="fotolog-name">{name}</p>
        <p className="hint">Your Fotolog name can&rsquo;t be changed. Choose which name people see:</p>
        <label className="radio">
          <input
            type="radio"
            name="primaryName"
            value="fotolog"
            checked={primary === "fotolog"}
            onChange={() => onPrimaryChange("fotolog")}
          />
          {name} <span className="optional">(Fotolog name)</span>
        </label>
        <label className="radio">
          <input
            type="radio"
            name="primaryName"
            value="bluesky"
            checked={primary === "bluesky"}
            onChange={() => onPrimaryChange("bluesky")}
          />
          {handle ? `@${handle}` : `Your ${handleKind}`} <span className="optional">({handleKind})</span>
        </label>
        <p className="hint">Links to either name keep working and lead to the one you choose.</p>
      </fieldset>
    );
  }
  return <NameClaim handle={handle} handleKind={handleKind} disabled={disabled} />;
}

function NameClaim({ handle, handleKind, disabled }: { handle: string | null; handleKind: string; disabled?: boolean }) {
  const router = useRouter();
  const [input, setInput] = useState("");
  const [check, setCheck] = useState<Check>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  const normalized = normalizeName(input);
  const problem = normalized ? nameProblem(normalized) : null;

  // Ask the server whether a well-formed name is free, once typing pauses.
  useEffect(() => {
    if (!normalized || problem) return;
    let stale = false;
    const timer = setTimeout(async () => {
      const result = await checkFotologName(normalized).catch(() => null);
      if (stale || !result) return;
      setCheck(result.ok ? { name: normalized, ok: true, message: "Available." } : { name: normalized, ok: false, message: result.message });
    }, 400);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [normalized, problem]);

  const checked = check?.name === normalized ? check : null;
  const message = error ?? problem ?? checked?.message ?? null;
  // A failed attempt shows its error but can be tried again as is.
  const ok = !problem && checked?.ok === true;

  const claim = () => {
    if (!ok) return;
    const warning =
      `Set your Fotolog name to "${normalized}"?\n\n` +
      "You can only set it once, and it can never be changed or given up. " +
      "It becomes your address on foto-log (foto-log.com/@" + normalized + ") and is shown instead of your " + handleKind + ". " +
      "You can switch back to showing your " + handleKind + " at any time.";
    if (!confirm(warning)) return;
    setError(null);
    startSaving(async () => {
      const result = await claimFotologName(normalized);
      if (result.ok) router.refresh();
      else setError(result.message);
    });
  };

  return (
    <div className="field">
      <label htmlFor="fotologName">Fotolog name</label>
      <p className="hint">
        You can optionally pick a one-word name to use on foto-log instead of{" "}
        {handle ? <strong>@{handle}</strong> : `your ${handleKind}`}. Use{" "}
        {NAME_MIN} to {NAME_MAX} letters, numbers and underscores. You can only set it once.
      </p>
      <div className="name-row">
        {/* No name attribute: it's set with its own button, not with the form's Save. */}
        <input
          id="fotologName"
          type="text"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          maxLength={NAME_MAX + 1}
          value={input}
          disabled={disabled || saving}
          onChange={(e) => {
            setInput(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            // Enter here shouldn't submit the rest of the settings.
            if (e.key === "Enter") {
              e.preventDefault();
              claim();
            }
          }}
          aria-invalid={Boolean(error || problem || (checked && !checked.ok))}
          aria-describedby="fotologName-status"
        />
        <button type="button" onClick={claim} disabled={disabled || saving || !ok}>
          {saving ? "Setting…" : "Set name"}
        </button>
      </div>
      <p id="fotologName-status" className={ok && !error ? "notice-inline" : "field-error"} role="status">
        {message}
      </p>
    </div>
  );
}
