"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { confirmsDelete } from "@/lib/account-delete";
import { normalizeConfirmationCode } from "@/lib/signup";
import { deleteAccountAction, type DeleteState, requestPdsDeleteCodeAction } from "./actions";
import PdsAccountFields from "./PdsAccountFields";

/**
 * Delete Account's form: whether to delete the repository records too, and
 * typing the handle to confirm. For an account on pds.foto-log.com, also
 * whether to delete the account itself, with its password and an emailed code.
 */
export default function DeleteAccountForm({
  handle,
  did,
  onFotoLogPds,
}: {
  handle: string | null;
  did: string;
  onFotoLogPds: boolean;
}) {
  const [state, formAction, pending] = useActionState<DeleteState, FormData>(deleteAccountAction, { status: "idle" });
  const [typed, setTyped] = useState("");
  const [deleteAccount, setDeleteAccount] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const expected = handle ? `@${handle}` : did;
  const ready =
    confirmsDelete(typed, handle, did) && (!deleteAccount || (password !== "" && normalizeConfirmationCode(code) !== null));

  return (
    <form className="settings-form" action={formAction}>
      <fieldset className="settings-fields" disabled={pending}>
        {deleteAccount ? (
          <p className="muted">Your Fotolog-specific information goes with your account.</p>
        ) : (
          <label className="check-row">
            <input type="checkbox" name="deleteRecords" defaultChecked />
            Also delete my Fotolog-specific information from my repository on Bluesky (or wherever my account is hosted)
          </label>
        )}
        {onFotoLogPds && (
          <div className="pds-delete">
            <label className="check-row">
              <input
                type="checkbox"
                name="deletePdsAccount"
                checked={deleteAccount}
                onChange={(e) => setDeleteAccount(e.target.checked)}
              />
              <span>
                Also delete my foto-log.com account{handle ? ` (${handle})` : ""} and everything in it
              </span>
            </label>
            <p className="muted">
              Want to keep your photos? Move your account to another server first (see{" "}
              <Link href="/faq#move-account">Can I move my account?</Link>), then delete just your Fotolog.
            </p>
            {deleteAccount && (
              <>
                <p>
                  <strong>This can&apos;t be undone.</strong> Your account is deleted from foto-log.com&apos;s server,
                  with all your photos, images and posts, so it&apos;s gone from Bluesky and every other app too.{" "}
                  {handle ? `@${handle}` : "Your handle"} stops working and you can&apos;t sign in with it anywhere.
                  Your Fotolog name isn&apos;t held for you.
                </p>
                <p className="muted">
                  To make sure it&apos;s you, foto-log.com emails a code to your account&apos;s email address. Enter your
                  password to get it.
                </p>
                <PdsAccountFields
                  requestCode={requestPdsDeleteCodeAction}
                  password={password}
                  onPassword={setPassword}
                  code={code}
                  onCode={setCode}
                />
              </>
            )}
          </div>
        )}
        <div className="field">
          <label htmlFor="confirm">
            To confirm, type <strong>{expected}</strong>
          </label>
          <input
            id="confirm"
            name="confirm"
            type="text"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </div>
        {state.status === "error" && (
          <p className="error" role="alert">
            {state.message}
          </p>
        )}
        <button type="submit" className="danger-button" disabled={!ready || pending}>
          {pending ? "Deleting…" : deleteAccount ? "Delete my Fotolog and my foto-log.com account" : "Delete my Fotolog"}
        </button>
      </fieldset>
    </form>
  );
}
