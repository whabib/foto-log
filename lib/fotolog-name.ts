/**
 * Fotolog names: a member's own one-word name on foto-log, e.g. "warren",
 * shown in place of their Bluesky handle and used in their URLs (/@warren).
 * Bluesky handles always contain a dot and names never do, so the two can't
 * be confused, and a name can't look like a domain someone else owns.
 */

export const NAME_MIN = 3;
export const NAME_MAX = 32;

const NAME_RE = new RegExp(`^[a-z0-9][a-z0-9_]{${NAME_MIN - 1},${NAME_MAX - 1}}$`);

/** Names that would clash with foto-log's own pages, or that sound official. */
const RESERVED = new Set([
  "about",
  "account",
  "admin",
  "administrator",
  "api",
  "app",
  "blog",
  "bluesky",
  "bsky",
  "contact",
  "did",
  "faq",
  "foto_log",
  "fotolog",
  "fotologs",
  "friends",
  "goodbye",
  "group",
  "groups",
  "health",
  "help",
  "home",
  "login",
  "member",
  "members",
  "logout",
  "mod",
  "moderator",
  "news",
  "oauth",
  "official",
  "post",
  "privacy",
  "profile",
  "root",
  "security",
  "settings",
  "signin",
  "signout",
  "signup",
  "staff",
  "support",
  "system",
  "team",
  "terms",
  "welcome",
  "www",
  // Host names under foto-log.com that a pds.foto-log.com handle would clash with.
  "abuse",
  "acme",
  "cdn",
  "mail",
  "noreply",
  "pds",
  "smtp",
  "static",
  "status",
]);

/** The name as stored and shown: trimmed, without a leading @, lowercase. */
export function normalizeName(input: string): string {
  return input.trim().replace(/^@/, "").toLowerCase();
}

/** Whether `value` (already normalized) has the shape of a Fotolog name. */
export function looksLikeName(value: string): boolean {
  return NAME_RE.test(value);
}

/** Why `name` (already normalized) can't be used, or null if it can. Doesn't check whether it's taken. */
export function nameProblem(name: string): string | null {
  if (name.length < NAME_MIN || name.length > NAME_MAX) {
    return `Use ${NAME_MIN} to ${NAME_MAX} characters.`;
  }
  if (name.startsWith("_")) return "It can't start with an underscore.";
  if (!looksLikeName(name)) return "Use only letters, numbers and underscores.";
  if (RESERVED.has(name) || RESERVED.has(name.replace(/_/g, ""))) return "That name is reserved.";
  return null;
}

/**
 * Accounts on foto-log's own PDS (pds.foto-log.com) get handles like
 * `name.foto-log.com`. Handles and Fotolog names share one namespace: the
 * account with handle `name.foto-log.com` gets the Fotolog name `name`, and
 * nobody else can.
 */
export const PDS_HANDLE_SUFFIX = ".foto-log.com";

/** The PDS's limits on the first label of a `.foto-log.com` handle. */
export const HANDLE_LABEL_MIN = 3;
export const HANDLE_LABEL_MAX = 18;

const HANDLE_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/** The `name` in a `name.foto-log.com` handle, or null for any other handle. */
export function pdsHandleLabel(handle: string | null | undefined): string | null {
  if (!handle) return null;
  const lower = handle.toLowerCase();
  if (!lower.endsWith(PDS_HANDLE_SUFFIX)) return null;
  const label = lower.slice(0, -PDS_HANDLE_SUFFIX.length);
  return label && !label.includes(".") ? label : null;
}

/**
 * Why `label` can't be a `label.foto-log.com` handle, or null if it can:
 * letters, digits and hyphens (not at either end), 3 to 18 characters, and
 * not a reserved word. Doesn't check whether it's taken.
 */
export function handleLabelProblem(label: string): string | null {
  if (label.length < HANDLE_LABEL_MIN || label.length > HANDLE_LABEL_MAX) {
    return `Use ${HANDLE_LABEL_MIN} to ${HANDLE_LABEL_MAX} characters.`;
  }
  if (!HANDLE_LABEL_RE.test(label)) return "Use only letters, numbers and hyphens, not starting or ending with a hyphen.";
  if (RESERVED.has(label) || RESERVED.has(label.replace(/-/g, ""))) return "That name is reserved.";
  return null;
}

/**
 * The Fotolog name that goes with handle label `label`: the label itself,
 * when it's also a valid Fotolog name (no hyphens). Null when it isn't, and
 * such an account just goes by its handle.
 */
export function nameForHandleLabel(label: string): string | null {
  return nameProblem(label) === null ? label : null;
}

/**
 * The `name.foto-log.com` handle label that the Fotolog name `name` would
 * clash with, or null when it can't be one (underscores, or too long).
 * Labels are compared exactly.
 */
export function handleLabelForName(name: string): string | null {
  return name.length <= HANDLE_LABEL_MAX && HANDLE_LABEL_RE.test(name) ? name : null;
}
