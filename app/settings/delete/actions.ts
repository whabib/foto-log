"use server";

import { redirect } from "next/navigation";
import { confirmsDelete } from "@/lib/account-delete";
import {
  DeleteAccountError,
  deleteFotologRecords,
  forgetMember,
  forgetTokens,
  isClosed,
  releaseHeldName,
} from "@/lib/account-delete-server";
import { isBuiltInAdminStrict } from "@/lib/admin-server";
import { browserAccounts, endAllSessions, getCurrentUser, signOutOfBrowser, switchAccount } from "@/lib/auth";
import { resolveActor } from "@/lib/identity";
import { log } from "@/lib/log";
import { pdsDeleteFailureMessage } from "@/lib/pds-account-delete";
import {
  checkPdsPassword,
  deletePdsAccount,
  forgetPendingPdsDelete,
  isHostedOnFotoLogPds,
  pendingPdsDeleteDid,
  rememberPendingPdsDelete,
  requestPdsAccountDeleteCode,
} from "@/lib/pds-account-delete-server";
import { agentFor, PhotoError } from "@/lib/photos/server";
import { normalizeConfirmationCode } from "@/lib/signup";

export type DeleteState = { status: "idle" } | { status: "error"; message: string };

export type CodeState = { status: "idle" } | { status: "sent" } | { status: "error"; message: string };

const CODE_HELP = "Enter the code from the email, like ABCDE-12345.";

async function requestCodeFor(did: string, form: FormData): Promise<CodeState> {
  const result = await requestPdsAccountDeleteCode(did, String(form.get("password") ?? ""));
  return result.ok ? { status: "sent" } : { status: "error", message: pdsDeleteFailureMessage(result.failure) };
}

/** Has pds.foto-log.com email the signed-in member a code for deleting their account. Needs their password. */
export async function requestPdsDeleteCodeAction(_prev: CodeState, form: FormData): Promise<CodeState> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!(await isHostedOnFotoLogPds(user.did))) {
    return { status: "error", message: "Your account isn't on pds.foto-log.com, so foto-log can't delete it." };
  }
  return requestCodeFor(user.did, form);
}

/**
 * Deletes the signed-in member's foto-log: with `deleteRecords`, first their
 * foto-log records in their repository, then everything foto-log holds, then
 * every session and their tokens. With `deletePdsAccount`, for an account on
 * pds.foto-log.com, then the account itself, with its password and the
 * emailed code.
 */
export async function deleteAccountAction(_prev: DeleteState, form: FormData): Promise<DeleteState> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const actor = await resolveActor(user.did).catch(() => null);
  const handle = actor?.handle ?? user.handle;
  if (!confirmsDelete(String(form.get("confirm") ?? ""), handle, user.did)) {
    return { status: "error", message: `Type ${handle ? `@${handle}` : "your DID"} to confirm.` };
  }
  const deleteAccount = form.get("deletePdsAccount") === "on";
  const password = String(form.get("password") ?? "");
  const code = deleteAccount ? normalizeConfirmationCode(String(form.get("code") ?? "")) : null;
  if (deleteAccount) {
    if (!(await isHostedOnFotoLogPds(user.did))) {
      return { status: "error", message: "Your account isn't on pds.foto-log.com, so foto-log can't delete it." };
    }
    if (!password) return { status: "error", message: "Enter your password." };
    if (!code) return { status: "error", message: CODE_HELP };
  }
  // The whole account goes, so its foto-log records go too, even if the next step fails.
  const deleteRecords = deleteAccount || form.get("deleteRecords") === "on";
  try {
    if (await isBuiltInAdminStrict(user.did)) throw new DeleteAccountError("This account runs Fotolog and can't be deleted.");
    if (deleteAccount) {
      // The code can't be checked without using it up, but the password can: check it before deleting anything.
      const checked = await checkPdsPassword(user.did, password);
      if (!checked.ok) throw new DeleteAccountError(pdsDeleteFailureMessage(checked.failure));
    }
    if (deleteRecords) {
      // Before anything else, so a failure here leaves the foto-log as it was to try again.
      const agent = await agentFor(user.did);
      await deleteFotologRecords(agent, user.did);
    }
    await forgetMember(user.did);
  } catch (err) {
    if (err instanceof DeleteAccountError || err instanceof PhotoError) return { status: "error", message: err.message };
    log.error("Deleting an account failed", { did: user.did, err });
    return {
      status: "error",
      message: deleteRecords
        ? "We couldn't delete everything from your repository on Bluesky (or wherever your account is hosted). Nothing else was deleted. Please try again."
        : "Something went wrong. Nothing was deleted. Please try again.",
    };
  }
  // Every session is already gone with the foto-log, and getCurrentUser refuses a closed account.
  // Now the cookies: this browser moves to another account it holds, if any. Then the tokens.
  try {
    const [next] = await browserAccounts();
    if (next) await switchAccount(next.did);
    else await signOutOfBrowser();
  } catch (err) {
    log.warn("Switching accounts after delete failed", { err });
  }
  await endAllSessions(user.did).catch((err) => log.warn("Revoking tokens after delete failed", { err }));
  await forgetTokens(user.did).catch((err) => log.warn("Dropping tokens after delete failed", { err }));
  if (deleteAccount && code) {
    const deleted = await deletePdsAccount(user.did, password, code);
    if (deleted.ok) {
      await releaseHeldName(user.did).catch((err) => log.warn("Releasing a held name failed", { did: user.did, err }));
      redirect("/goodbye?account=deleted");
    }
    // The foto-log is gone; /goodbye says so and lets this browser try the account again.
    await rememberPendingPdsDelete(user.did);
    redirect(`/goodbye?account=failed&reason=${deleted.failure}`);
  }
  redirect(deleteRecords ? "/goodbye" : "/goodbye?kept=1");
}

/**
 * The account /goodbye may still delete: the one this browser deleted the
 * foto-log of, as long as that foto-log is still closed. Signing in again
 * reopens it (a new member row, sessions, maybe the Fotolog name back), so
 * deleting only the account then would leave all that behind: the member
 * has to go through Settings → Delete again.
 */
async function pendingRetryDid(): Promise<string | { message: string }> {
  const did = await pendingPdsDeleteDid();
  if (!did) return { message: "This page has expired. Sign in to Bluesky or another app to delete the account." };
  if (!(await isClosed(did))) {
    await forgetPendingPdsDelete();
    return { message: "You've signed in to Fotolog again since. To delete your account, go to Settings → Delete." };
  }
  return did;
}

/** /goodbye's "Email me a new code", after the foto-log was deleted but the account wasn't. */
export async function retryPdsDeleteCodeAction(_prev: CodeState, form: FormData): Promise<CodeState> {
  const did = await pendingRetryDid();
  if (typeof did !== "string") return { status: "error", message: did.message };
  return requestCodeFor(did, form);
}

/** /goodbye's second try at deleting the pds.foto-log.com account, for the browser that deleted its foto-log. */
export async function retryPdsDeleteAction(_prev: DeleteState, form: FormData): Promise<DeleteState> {
  const did = await pendingRetryDid();
  if (typeof did !== "string") return { status: "error", message: did.message };
  const password = String(form.get("password") ?? "");
  const code = normalizeConfirmationCode(String(form.get("code") ?? ""));
  if (!password) return { status: "error", message: "Enter your password." };
  if (!code) return { status: "error", message: CODE_HELP };
  const deleted = await deletePdsAccount(did, password, code);
  if (!deleted.ok) return { status: "error", message: pdsDeleteFailureMessage(deleted.failure) };
  await releaseHeldName(did).catch((err) => log.warn("Releasing a held name failed", { did, err }));
  await forgetPendingPdsDelete();
  redirect("/goodbye?account=deleted");
}
