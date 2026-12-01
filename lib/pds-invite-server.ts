import "server-only";
import { isNameHeld } from "@/lib/account-delete-server";
import { didForName } from "@/lib/fotolog-name-server";
import { handleLabelProblem, nameForHandleLabel, normalizeName, PDS_HANDLE_SUFFIX } from "@/lib/fotolog-name";
import { holderOfPdsHandle, pdsHandleRuleProblem } from "@/lib/pds-handles-server";

/** Mints one single-use invite code on the PDS, from an admin's Mac (see docs/pds.md). */
export const CREATE_INVITE_COMMAND =
  "gcloud compute ssh foto-log-pds --project=foto-log-app --zone=us-central1-a --tunnel-through-iap --command='sudo pdsadmin create-invite-code'";

export type InviteCheck =
  | { ok: true; handle: string; name: string | null; command: string }
  | { ok: false; message: string };

/**
 * Whether someone can be invited to sign up as `input`.foto-log.com: the
 * label is a valid handle, not reserved, not already a handle on the PDS,
 * and not another member's Fotolog name (or one held for a member who left).
 */
export async function checkInviteHandle(input: string): Promise<InviteCheck> {
  const typed = normalizeName(input);
  // "name" or "name.foto-log.com" both mean the label "name".
  const label = typed.endsWith(PDS_HANDLE_SUFFIX) ? typed.slice(0, -PDS_HANDLE_SUFFIX.length) : typed;
  const problem = handleLabelProblem(label);
  if (problem) return { ok: false, message: problem };
  const name = nameForHandleLabel(label);
  if (name && ((await didForName(name)) || (await isNameHeld(name)))) {
    return { ok: false, message: `${name} is already a member's Fotolog name.` };
  }
  let holder: string | null;
  let pdsProblem: string | null;
  try {
    holder = await holderOfPdsHandle(label);
    pdsProblem = holder ? null : await pdsHandleRuleProblem(label);
  } catch {
    return { ok: false, message: "Couldn't reach pds.foto-log.com to check. Try again." };
  }
  if (holder) return { ok: false, message: `${label}${PDS_HANDLE_SUFFIX} already exists.` };
  if (pdsProblem) return { ok: false, message: pdsProblem };
  return { ok: true, handle: `${label}${PDS_HANDLE_SUFFIX}`, name, command: CREATE_INVITE_COMMAND };
}
