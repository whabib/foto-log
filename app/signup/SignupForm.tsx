"use client";

import Link from "next/link";
import { useActionState, useEffect, useState } from "react";
import { HANDLE_LABEL_MAX, PDS_HANDLE_SUFFIX } from "@/lib/fotolog-name";
import { PASSWORD_MIN } from "@/lib/signup";
import { checkHandle, signUp, type SignUpState } from "./actions";

type Check = { input: string; ok: boolean; message: string } | null;

/** The sign-up form: handle (checked as it's typed), email, and password twice. */
export default function SignupForm() {
  const [state, action, pending] = useActionState<SignUpState, FormData>(signUp, { status: "idle" });
  const errors = state.status === "error" ? state.errors : {};
  const [handle, setHandle] = useState(state.status === "error" ? state.values.handle : "");
  const [check, setCheck] = useState<Check>(null);

  useEffect(() => {
    const input = handle.trim();
    if (!input) return;
    let live = true;
    const timer = setTimeout(async () => {
      const r = await checkHandle(input).catch(() => null);
      if (!live || !r) return;
      setCheck(r.ok ? { input, ok: true, message: `${r.handle} is available.` } : { input, ok: false, message: r.message });
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [handle]);

  const shownCheck = check && check.input === handle.trim() ? check : null;
  const handleError = errors.handle ?? (shownCheck && !shownCheck.ok ? shownCheck.message : undefined);

  return (
    <form action={action} className="login-form signup-form" noValidate>
      {state.status === "error" && state.message && (
        <p className="error" role="alert">
          {state.message}
        </p>
      )}

      <label htmlFor="handle">Your name</label>
      <div className="handle-input">
        <input
          id="handle"
          name="handle"
          type="text"
          value={handle}
          onChange={(e) => setHandle(e.target.value)}
          maxLength={HANDLE_LABEL_MAX + PDS_HANDLE_SUFFIX.length}
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          aria-describedby="handle-hint"
          aria-invalid={handleError ? true : undefined}
        />
        <span className="handle-suffix">{PDS_HANDLE_SUFFIX}</span>
      </div>
      <p id="handle-hint" className={handleError ? "error" : "hint"} aria-live="polite">
        {handleError ??
          (shownCheck?.ok
            ? shownCheck.message
            : "3 to 18 letters, numbers or hyphens. It's your handle and your page: foto-log.com/@name.")}
      </p>

      <label htmlFor="email">Email</label>
      <input
        id="email"
        name="email"
        type="email"
        defaultValue={state.status === "error" ? state.values.email : ""}
        autoComplete="email"
        required
        aria-invalid={errors.email ? true : undefined}
      />
      {errors.email && <p className="error">{errors.email}</p>}

      <label htmlFor="password">Password</label>
      <input id="password" name="password" type="password" autoComplete="new-password" minLength={PASSWORD_MIN} required />
      {errors.password && <p className="error">{errors.password}</p>}

      <label htmlFor="confirm">Password again</label>
      <input id="confirm" name="confirm" type="password" autoComplete="new-password" required />
      {errors.confirm && <p className="error">{errors.confirm}</p>}

      <p className="hint">
        By creating an account you agree to the <Link href="/terms">Terms of Service</Link> and{" "}
        <Link href="/privacy">Privacy Policy</Link>.
      </p>

      <button type="submit" disabled={pending}>
        {pending ? "Creating your account…" : "Create your foto-log account"}
      </button>
    </form>
  );
}
