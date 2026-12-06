import { NextResponse, type NextRequest } from "next/server";
import { endAllSessions, lookupHandle, signInOnBrowser } from "@/lib/auth";
import { isBanned } from "@/lib/bans-server";
import { baseUrl } from "@/lib/config";
import { primaryName } from "@/lib/fotolog-name-server";
import { welcomeNewMember } from "@/lib/friends-server";
import { reopenAccount } from "@/lib/account-delete-server";
import { backfillOnSignIn, rememberHandle } from "@/lib/photo-index-server";
import { memberPath } from "@/lib/photos/urls";
import { claimPdsHandleName, isOnFotoLogPds, pdsHandleClash } from "@/lib/pds-handles-server";
import { needsEmailConfirmation, rememberPendingSignup } from "@/lib/signup-confirm-server";
import {
  callbackErrorDetails,
  getOAuthClient,
  parseSignInState,
  retryAfterCallbackError,
  startSignIn,
} from "@/lib/oauth/client";
import { log } from "@/lib/log";

export const dynamic = "force-dynamic";

function redirectTo(path: string) {
  return NextResponse.redirect(new URL(path, baseUrl), 303);
}

/** Where the user's authorization server sends them back after sign-in. */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const client = await getOAuthClient();
  try {
    const { session } = await client.callback(params);
    if (await isBanned(session.did)) {
      // Drop the tokens just issued; a banned member can't sign in.
      await endAllSessions(session.did);
      return redirectTo("/login?error=banned");
    }
    // A foto-log.com sign-up can't sign in until its email is confirmed:
    // it goes back to the code page instead (issue #123).
    if (await needsEmailConfirmation(session.did)) {
      await endAllSessions(session.did);
      await rememberPendingSignup(session.did);
      return redirectTo("/signup/confirm");
    }
    const handle = await lookupHandle(session);
    // Accounts on pds.foto-log.com need a verified handle, so the namespace
    // check below can't be skipped by a failed lookup.
    if (!handle && (await isOnFotoLogPds(session))) {
      log.warn("No verified handle for a pds.foto-log.com account at sign-in", { did: session.did });
      await endAllSessions(session.did);
      return redirectTo("/login?error=failed");
    }
    // A name.foto-log.com account whose name is another member's Fotolog name
    // can't sign in until it changes its handle.
    const clash = await pdsHandleClash(session.did, handle);
    if (clash) {
      await endAllSessions(session.did);
      return redirectTo(`/signup/taken?name=${encodeURIComponent(clash)}`);
    }
    const signedIn = await signInOnBrowser(session.did, handle);
    if (!signedIn.ok) return redirectTo(signedIn.reason === "full" ? "/accounts?error=full" : "/login?error=failed");
    const isNew = await welcomeNewMember({ did: session.did, handle });
    // Back after deleting their foto-log: their pages show again, and their name if it's still held.
    // Until this runs they count as signed out, so a failure fails the sign-in, to be tried again.
    await reopenAccount(session.did);
    // name.foto-log.com accounts go by the Fotolog name `name`.
    await claimPdsHandleName(session.did, handle).catch((err) => log.warn("Couldn't claim a handle's name", { err }));
    await rememberHandle(session.did, handle).catch((err) => log.warn("Couldn't record handle", { err }));
    await backfillOnSignIn(session.did);
    // New members get a word about customizing first.
    if (isNew) return redirectTo("/welcome");
    // Members land on their own fotolog.
    const name = await primaryName(session.did).catch(() => null);
    return redirectTo(memberPath({ did: session.did, handle, name }));
  } catch (err) {
    const details = callbackErrorDetails(err);
    if (details) {
      const { error } = details;
      const state = parseSignInState(details.state);
      const retry = retryAfterCallbackError(error, state);
      if (retry) {
        const url = await startSignIn(retry.input, retry.tier, { selectAccount: retry.selectAccount, create: retry.create }).catch(
          () => null,
        );
        if (url) return NextResponse.redirect(url, 303);
      }
      if (error === "access_denied") return redirectTo("/login?error=denied");
    }
    log.error("OAuth callback failed", { err });
    return redirectTo("/login?error=failed");
  }
}
