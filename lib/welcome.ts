/**
 * The first-sign-up path: /welcome sends a new member to Settings with
 * `?welcome=1`, and their first successful save there takes them on to
 * post a photo. Ordinary visits to Settings stay put after saving.
 */

/** Settings, as reached from /welcome after a member's first sign-in. */
export const WELCOME_SETTINGS_PATH = "/settings?welcome=1";

/** Where Settings sends a new member after they save. */
export const WELCOME_NEXT_PATH = "/post";

/** Whether Settings' `welcome` search param marks the first-sign-up visit. */
export function isWelcomeVisit(param: string | string[] | undefined): boolean {
  return param === "1";
}

/**
 * Where to go after a successful save: the post page when the form says it
 * came from /welcome (its hidden `next` field), otherwise nowhere. Only
 * this one path is accepted, so the field can't redirect elsewhere.
 */
export function nextAfterSave(next: FormDataEntryValue | null): string | null {
  return next === WELCOME_NEXT_PATH ? WELCOME_NEXT_PATH : null;
}
