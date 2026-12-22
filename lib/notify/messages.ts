import type { EventType } from "./kinds";

/** Who the notification is about, and where it links. Names are members' shown names. */
export type MessageInput =
  | { type: "friend_photo"; actorName: string; photoUrl: string }
  | { type: "group_photo"; actorName: string; groupName: string; photoUrl: string }
  | { type: "photo_comment"; actorName: string; photoUrl: string; text: string }
  | { type: "comment_reply"; actorName: string; photoUrl: string; text: string };

export type EmailMessage = { subject: string; text: string; html: string };

/** The brand at the start of every text, so the recipient knows who it's from. */
export const SMS_PREFIX = "Foto-log:";

/** The longest comment quoted in a text; more is cut with an ellipsis. */
export const SMS_COMMENT_MAX = 120;

/** The longest name shown, so a long handle can't crowd out the message. */
const NAME_MAX = 64;

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** `s` cut to at most `max` characters (whole code points), with "…" if it was cut. */
export function cut(s: string, max: number): string {
  const chars = Array.from(s.replace(/\s+/g, " ").trim());
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

/** The one-line headline, shared by email subjects and texts. */
export function headline(input: MessageInput): string {
  const name = cut(input.actorName, NAME_MAX);
  switch (input.type) {
    case "friend_photo":
      return `Your friend ${name} uploaded a photo`;
    case "group_photo":
      return `${name} posted a photo to ${cut(input.groupName, NAME_MAX)}`;
    case "photo_comment":
      return `${name} commented on your photo`;
    case "comment_reply":
      return `${name} replied to your comment`;
  }
}

/** The text message for `input`. */
export function formatSms(input: MessageInput): string {
  if (input.type === "photo_comment" || input.type === "comment_reply") {
    return `${SMS_PREFIX} ${headline(input)}: "${cut(input.text, SMS_COMMENT_MAX)}" ${input.photoUrl}`;
  }
  return `${SMS_PREFIX} ${headline(input)} ${input.photoUrl}`;
}

/** The logo (the "FOTO-LOG" wordmark) at 2x, opaque white so it stays visible in dark-mode mail clients. */
export const EMAIL_LOGO_PATH = "/email-logo.png";

/** Opens an email body: the logo, linked to the home page, as in the site header. */
function emailStart(siteUrl: string): string {
  const home = escapeHtml(siteUrl);
  return `<!DOCTYPE html>
<html><body style="font-family: Verdana, Arial, sans-serif; font-size: 14px; font-weight: normal; color: #222;">
<div style="padding: 0 0 12px; margin: 0 0 16px; border-bottom: 1px solid #ddd;"><a href="${home}/" style="text-decoration: none;"><img src="${home}${EMAIL_LOGO_PATH}" width="135" height="28" alt="Foto-log" style="display: block; border: 0;"></a></div>
`;
}

/** The email for `input`, with links to change settings and to unsubscribe from this kind of email. */
export function formatEmail(input: MessageInput, links: { siteUrl: string; settingsUrl: string; unsubscribeUrl: string }): EmailMessage {
  const subject = headline(input);
  const comment = input.type === "photo_comment" || input.type === "comment_reply" ? input.text.trim() : null;
  const footerText =
    `You're getting this because you turned on this notification on Foto-log.\n` +
    `Change notifications: ${links.settingsUrl}\n` +
    `Unsubscribe from these emails: ${links.unsubscribeUrl}\n`;
  const lines = [`${subject}.`, ""];
  if (comment) lines.push(`"${comment}"`, "");
  lines.push(`See the photo: ${input.photoUrl}`, "", "--", footerText);
  const text = lines.join("\n");
  const html = `${emailStart(links.siteUrl)}<p>${escapeHtml(subject)}.</p>
${comment ? `<blockquote style="margin: 0 0 1em; padding-left: 0.8em; border-left: 3px solid #ccc; white-space: pre-wrap;">${escapeHtml(comment)}</blockquote>\n` : ""}<p><a href="${escapeHtml(input.photoUrl)}">See the photo</a></p>
<hr style="border: 0; border-top: 1px solid #ddd;">
<p style="font-size: 12px; color: #666;">You're getting this because you turned on this notification on Foto-log.<br>
<a href="${escapeHtml(links.settingsUrl)}">Change notifications</a> · <a href="${escapeHtml(links.unsubscribeUrl)}">Unsubscribe from these emails</a></p>
</body></html>`;
  return { subject, text, html };
}

/** The confirmation-code email. */
export function codeEmail(code: string, siteUrl: string): EmailMessage {
  const subject = `Your Foto-log code is ${code}`;
  const text =
    `Your Foto-log confirmation code is ${code}.\n\n` +
    `Enter it on the Notifications page to get notifications at this address. It works for 10 minutes.\n\n` +
    `If you didn't ask for this, you can ignore this email.\n`;
  const html = `${emailStart(siteUrl)}<p>Your Foto-log confirmation code is</p>
<p style="font-size: 24px; letter-spacing: 4px;"><strong>${escapeHtml(code)}</strong></p>
<p>Enter it on the Notifications page to get notifications at this address. It works for 10 minutes.</p>
<p style="font-size: 12px; color: #666;">If you didn't ask for this, you can ignore this email.</p>
</body></html>`;
  return { subject, text, html };
}

/** The confirmation-code text, which also says how to opt out. */
export function codeSms(code: string): string {
  return `${SMS_PREFIX} Your code is ${code}. It works for 10 minutes. Msg & data rates may apply. Reply HELP for help, STOP to opt out.`;
}

/** Which events an unsubscribe link names, as words for the page. */
export const UNSUBSCRIBE_LABELS: Record<EventType, string> = {
  friend_photo: "emails when a friend uploads a photo",
  group_photo: "emails when a group you're a member of gets a new photo",
  photo_comment: "emails when someone comments on your photo",
  comment_reply: "emails when someone replies to a comment of yours",
};
