"use client";

import { useActionState, useState } from "react";
import { normalizeConfirmationCode } from "@/lib/signup";
import { type DeleteState, retryPdsDeleteAction, retryPdsDeleteCodeAction } from "../settings/delete/actions";
import PdsAccountFields from "../settings/delete/PdsAccountFields";

/** /goodbye's second try at deleting a pds.foto-log.com account, after its foto-log was deleted. */
export default function RetryPdsDeleteForm() {
  const [state, formAction, pending] = useActionState<DeleteState, FormData>(retryPdsDeleteAction, { status: "idle" });
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const ready = password !== "" && normalizeConfirmationCode(code) !== null;

  return (
    <form className="settings-form" action={formAction}>
      <fieldset className="settings-fields" disabled={pending}>
        <PdsAccountFields
          requestCode={retryPdsDeleteCodeAction}
          password={password}
          onPassword={setPassword}
          code={code}
          onCode={setCode}
        />
        {state.status === "error" && (
          <p className="error" role="alert">
            {state.message}
          </p>
        )}
        <button type="submit" className="danger-button" disabled={!ready || pending}>
          {pending ? "Deleting…" : "Delete my foto-log.com account"}
        </button>
      </fieldset>
    </form>
  );
}
