/**
 * Deleting a pds.foto-log.com account itself (issue #121): the answers the
 * PDS can give, as something to tell the person.
 */

/** Why deleting the account on pds.foto-log.com didn't happen. Also used in /goodbye's URL. */
export type PdsDeleteFailure = "password" | "two-factor" | "code" | "expired" | "busy" | "other";

export const PDS_DELETE_FAILURES: readonly PdsDeleteFailure[] = ["password", "two-factor", "code", "expired", "busy", "other"];

/** An error answer from the PDS: its HTTP status and XRPC error name. */
export type PdsErrorAnswer = { status: number; error: string | null };

/** Which failure a PDS error answer to createSession, requestAccountDelete or deleteAccount is. */
export function pdsDeleteFailure({ status, error }: PdsErrorAnswer): PdsDeleteFailure {
  if (error === "AuthFactorTokenRequired") return "two-factor";
  if (error === "ExpiredToken") return "expired";
  if (error === "InvalidToken") return "code";
  if (status === 429) return "busy";
  // createSession answers 401 AuthenticationRequired, deleteAccount 401 AuthRequired, for a wrong password.
  if (status === 401) return "password";
  return "other";
}

/** What to tell the person about `failure`. */
export function pdsDeleteFailureMessage(failure: PdsDeleteFailure): string {
  switch (failure) {
    case "password":
      return "That password isn't right.";
    case "two-factor":
      return "Your account asks for a code by email each time you sign in, which this page can't do. Turn that off in the Bluesky app (Settings → Privacy and security → Two-factor authentication), then try again.";
    case "code":
      return "That code isn't right. Use the code from the newest email, or ask for a new one.";
    case "expired":
      return "That code has expired. Ask for a new one.";
    case "busy":
      return "Too many tries. Please wait a few minutes and try again.";
    case "other":
      return "pds.foto-log.com couldn't do that just now. Please try again in a minute.";
  }
}

/** `value` as a PdsDeleteFailure, if it is one. */
export function asPdsDeleteFailure(value: unknown): PdsDeleteFailure | null {
  return PDS_DELETE_FAILURES.find((f) => f === value) ?? null;
}
