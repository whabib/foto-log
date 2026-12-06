"use client";

import { useActionState, useState } from "react";
import { changeEmail, confirmCode, type ConfirmFormState, resendCode } from "./actions";

const idle: ConfirmFormState = { status: "idle" };

function Message({ state }: { state: ConfirmFormState }) {
  if (state.status === "idle") return null;
  return (
    <p className={state.status === "error" ? "error" : "hint"} role={state.status === "error" ? "alert" : "status"}>
      {state.message}
    </p>
  );
}

/** The code box, plus sending the code again and fixing a mistyped address. */
export default function ConfirmForm({ email }: { email: string | null }) {
  const [codeState, codeAction, codePending] = useActionState(confirmCode, idle);
  const [resendState, resendAction, resendPending] = useActionState(resendCode, idle);
  const [emailState, emailAction, emailPending] = useActionState(changeEmail, idle);
  const [changing, setChanging] = useState(false);

  return (
    <>
      <form action={codeAction} className="login-form signup-form" noValidate>
        <Message state={codeState} />
        <label htmlFor="code">Confirmation code</label>
        <input
          id="code"
          name="code"
          type="text"
          inputMode="text"
          autoComplete="one-time-code"
          autoCapitalize="characters"
          autoCorrect="off"
          spellCheck={false}
          placeholder="ABCDE-12345"
          maxLength={20}
          required
          aria-describedby="code-hint"
        />
        <p id="code-hint" className="hint">
          Codes last 15 minutes. Only the newest one works.
        </p>
        <button type="submit" disabled={codePending}>
          {codePending ? "Confirming…" : "Confirm my email"}
        </button>
      </form>

      <div className="confirm-more">
        <form action={resendAction}>
          <Message state={resendState} />
          <button type="submit" className="link-button" disabled={resendPending}>
            {resendPending ? "Sending…" : "Send a new code"}
          </button>
        </form>
        {changing ? (
          <form action={emailAction} className="login-form signup-form" noValidate>
            <Message state={emailState} />
            <label htmlFor="email">Your email address</label>
            <input id="email" name="email" type="email" defaultValue={email ?? ""} autoComplete="email" required />
            <button type="submit" disabled={emailPending}>
              {emailPending ? "Sending…" : "Send the code to this address"}
            </button>
          </form>
        ) : (
          <button type="button" className="link-button" onClick={() => setChanging(true)}>
            Wrong email address? Change it
          </button>
        )}
      </div>
    </>
  );
}
