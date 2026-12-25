import { sql } from "drizzle-orm";
import { boolean, foreignKey, index, integer, pgTable, pgView, primaryKey, text, timestamp, unique } from "drizzle-orm/pg-core";
import { HIDE_VALUES, IGNORED_VALUES } from "@/lib/moderation";

/** In-progress OAuth authorizations. Values are encrypted; rows expire after an hour. */
export const oauthState = pgTable(
  "oauth_state",
  {
    key: text("key").primaryKey(),
    value: text("value").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("oauth_state_created_at_idx").on(t.createdAt)],
);

/** OAuth token sets (and DPoP keys), one per account DID. Values are encrypted. */
export const oauthSession = pgTable("oauth_session", {
  sub: text("sub").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A signed-in browser. The cookie holds a signed `id`. */
export const userSession = pgTable(
  "user_session",
  {
    id: text("id").primaryKey(),
    did: text("did").notNull(),
    handle: text("handle"),
    /** The browser this session was signed in on, so one browser can hold several accounts. */
    browserId: text("browser_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** When this account was last switched to in its browser; the most recent is next after a logout. */
    lastActiveAt: timestamp("last_active_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("user_session_did_idx").on(t.did), index("user_session_browser_idx").on(t.browserId)],
);

/** How a member's member page looks. Null columns mean the site default. */
export const memberSettings = pgTable("member_settings", {
  did: text("did").primaryKey(),
  title: text("title"),
  country: text("country"),
  region: text("region"),
  locality: text("locality"),
  backgroundColor: text("background_color"),
  textColor: text("text_color"),
  linkColor: text("link_color"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Everyone who has signed in to foto-log, from their first sign-in. Tells a
 * new member's first sign-in apart from later ones.
 */
export const member = pgTable("member", {
  did: text("did").primaryKey(),
  joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  /** When the member's existing photos were last copied into photo_index; null until then. */
  backfilledAt: timestamp("backfilled_at", { withTimezone: true }),
  /** The member's verified handle as last seen, or null if unknown or invalid. */
  handle: text("handle"),
  /** The member's Fotolog name, lowercase and unique; set once, released only when they delete their foto-log. */
  fotologName: text("fotolog_name").unique(),
  /** Whether the Fotolog name, rather than the Bluesky handle, is the member's primary name. */
  showFotologName: boolean("show_fotolog_name").notNull().default(true),
  /**
   * The blob CID of the profile photo in the member's com.foto-log.profile
   * record, as last seen, for lists of members. Null if they haven't set one.
   */
  avatarCid: text("avatar_cid"),
  /** When avatar_cid was true: the record's updatedAt, so an older read can't overwrite a newer one. */
  avatarAsOf: timestamp("avatar_as_of", { withTimezone: true }),
  /** When the member's Friends/Favorites list was last copied into friend_index; null until then. */
  friendsIndexedAt: timestamp("friends_indexed_at", { withTimezone: true }),
  /**
   * When the member's existing moderation labels were last looked up with
   * queryLabels (after their photos are indexed); null until then, or after
   * the label stream lost history and every member needs a fresh look.
   */
  labelsCheckedAt: timestamp("labels_checked_at", { withTimezone: true }),
  /** The last subject an unfinished label lookup finished (subjects are looked up in sorted order), where the next run resumes. */
  labelsLookupAfter: text("labels_lookup_after"),
  /** Whether their labels were ever looked up. Until then flagged_photo keeps their photos out of lists. Stays true when labels_checked_at is reset. */
  labelsLookedUp: boolean("labels_looked_up").notNull().default(false),
});

/**
 * Who is on whose Friends/Favorites list: one row per com.foto-log.friend
 * record, from foto-log's own writes, Jetstream and backfills. A copy for
 * the reverse lookup ("who has this member on their list?"); the record in
 * the owner's repo is the source of truth.
 */
export const friendIndex = pgTable(
  "friend_index",
  {
    /** Whose list it is: the repo holding the record. */
    ownerDid: text("owner_did").notNull(),
    /** Who is on it. */
    subjectDid: text("subject_did").notNull(),
    /** The record's createdAt: when they were added. */
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    indexedAt: timestamp("indexed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.ownerDid, t.subjectDid] }), index("friend_index_subject_did_idx").on(t.subjectDid)],
);

/**
 * Every valid com.foto-log.photo record foto-log knows of, from its own
 * writes, Jetstream and backfills. A copy for listing: the record in the
 * member's repo is the source of truth.
 */
export const photoIndex = pgTable(
  "photo_index",
  {
    did: text("did").notNull(),
    rkey: text("rkey").notNull(),
    cid: text("cid").notNull(),
    imageCid: text("image_cid").notNull(),
    alt: text("alt"),
    caption: text("caption"),
    uploadDate: text("upload_date").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    indexedAt: timestamp("indexed_at", { withTimezone: true }).notNull().defaultNow(),
    /** The rkey of the photo's Bluesky post in the same repo, so deleting the post can delete the photo. */
    postRkey: text("post_rkey"),
    /** That post's CID (the record's strong ref), so a moderation label on one version of the post isn't applied to another. */
    postCid: text("post_cid"),
  },
  (t) => [
    primaryKey({ columns: [t.did, t.rkey] }),
    index("photo_index_did_post_rkey_idx").on(t.did, t.postRkey),
    index("photo_index_created_at_idx").on(t.createdAt),
    index("photo_index_did_created_at_idx").on(t.did, t.createdAt),
  ],
);

/**
 * Bluesky posts members deleted, seen on Jetstream. A photo that shared one
 * is deleted (or, without the member's sign-in, kept out of the index),
 * whichever arrives first: the post delete or the photo.
 */
export const deletedPost = pgTable(
  "deleted_post",
  {
    did: text("did").notNull(),
    rkey: text("rkey").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.did, t.rkey] })],
);

/** Small bits of server state, such as the Jetstream cursor. */
export const appState = pgTable("app_state", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Accounts that have been made into groups. A group is its own Bluesky
 * account: members' photos are written to the group's repo with its stored
 * OAuth session, so a group's tokens are kept when it signs out.
 */
export const fotologGroup = pgTable("fotolog_group", {
  did: text("did").primaryKey(),
  /** "open": anyone can join. "approval": the group approves each request. */
  joinPolicy: text("join_policy").notNull().default("open"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Who belongs to which group, or has asked to. */
export const groupMember = pgTable(
  "group_member",
  {
    groupDid: text("group_did")
      .notNull()
      .references(() => fotologGroup.did, { onDelete: "cascade" }),
    memberDid: text("member_did").notNull(),
    /** "member", or "pending" while a request waits for approval. */
    status: text("status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupDid, t.memberDid] }), index("group_member_member_idx").on(t.memberDid)],
);

/**
 * A member's post to a group while it's being written to the group's repo.
 * Keeps two uploads from taking the same record key, and one member from
 * posting twice at once; the row goes once the write is done, since the
 * repo is the record of what was posted. Rows left by a crash expire.
 */
export const groupPostClaim = pgTable(
  "group_post_claim",
  {
    groupDid: text("group_did").notNull(),
    uploadDate: text("upload_date").notNull(),
    memberDid: text("member_did").notNull(),
    sequence: integer("sequence").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.groupDid, t.uploadDate, t.memberDid] }),
    unique("group_post_claim_sequence").on(t.groupDid, t.uploadDate, t.sequence),
  ],
);

/**
 * Photos members posted to a group through foto-log, and who posted each.
 * A photo's uploadedBy credit is shown only when it matches a row here, so
 * a record written to the group's repo some other way can't claim to be
 * by someone.
 */
export const groupPost = pgTable(
  "group_post",
  {
    groupDid: text("group_did").notNull(),
    rkey: text("rkey").notNull(),
    memberDid: text("member_did").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.groupDid, t.rkey] })],
);

/**
 * Members an admin has banned. They can't sign in, and foto-log hides their
 * page and photos. The photos stay in their own repo; lifting the ban shows
 * them again.
 */
export const bannedMember = pgTable("banned_member", {
  did: text("did").primaryKey(),
  /** The admin who banned them. */
  bannedBy: text("banned_by").notNull(),
  bannedAt: timestamp("banned_at", { withTimezone: true }).notNull().defaultNow(),
  /** Why, in the admin's words. Null only for bans from before reasons were asked for. */
  reason: text("reason"),
});

/** Members an admin has made admins, beside the built-in ones in lib/admin-server.ts. */
export const siteAdmin = pgTable("site_admin", {
  did: text("did").primaryKey(),
  /** The admin who made them one. */
  grantedBy: text("granted_by").notNull(),
  grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * Members who deleted their foto-log. Their pages stay hidden until they sign
 * in again, and their Fotolog name is held for them for a while so nobody
 * else can take it.
 */
export const closedMember = pgTable("closed_member", {
  did: text("did").primaryKey(),
  /** The Fotolog name they had, held for NAME_HOLD_DAYS; null if they had none. */
  fotologName: text("fotolog_name"),
  closedAt: timestamp("closed_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index("closed_member_name_idx").on(t.fotologName)]);

/**
 * How many times each photo was viewed, by the hour. One row per photo per
 * hour that had views; `member_did` is the photo's owner, and nothing about
 * the viewer is stored. Rows go with their photo_index row, so a photo
 * deleted and posted again under the same key starts from zero.
 */
export const photoView = pgTable(
  "photo_view",
  {
    memberDid: text("member_did").notNull(),
    photoRkey: text("photo_rkey").notNull(),
    /** The start of the UTC hour the views happened in. */
    viewHour: timestamp("view_hour", { withTimezone: true }).notNull(),
    impressions: integer("impressions").notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.memberDid, t.photoRkey, t.viewHour] }),
    foreignKey({
      name: "photo_view_photo_fk",
      columns: [t.memberDid, t.photoRkey],
      foreignColumns: [photoIndex.did, photoIndex.rkey],
    }).onDelete("cascade"),
    index("photo_view_view_hour_idx").on(t.viewHour),
    index("photo_view_member_view_hour_idx").on(t.memberDid, t.viewHour),
  ],
);

/**
 * View tokens that have been used, so each counts once across every server
 * instance. Rows past `expires_at` can't count anyway (the token is too old)
 * and are deleted by the index tick.
 */
export const viewToken = pgTable(
  "view_token",
  {
    nonce: text("nonce").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("view_token_expires_at_idx").on(t.expiresAt)],
);

/**
 * Sign-up on foto-log's own PDS (pds.foto-log.com): one row, id 1, with
 * the admin's switches. A missing row means the defaults: on, 20 a day.
 */
export const signupSettings = pgTable("signup_settings", {
  id: integer("id").primaryKey(),
  /** Whether people can sign up at all. */
  enabled: boolean("enabled").notNull().default(true),
  /** Whether the daily cap applies. */
  limited: boolean("limited").notNull().default(true),
  /** Sign-ups allowed per day (America/New_York) while limited. */
  dailyCap: integer("daily_cap").notNull().default(20),
  /** Extra sign-ups allowed on `extraDay` ("YYYY-MM-DD", New York time) only. */
  extraDay: text("extra_day"),
  extra: integer("extra").notNull().default(0),
  /** The admin who last changed these, and when. */
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Every account created through foto-log.com/signup, for the daily count. */
export const pdsSignup = pgTable(
  "pds_signup",
  {
    did: text("did").primaryKey(),
    handle: text("handle").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * When the PDS confirmed the account's email. Null until then; a
     * foto-log.com account can't sign in to foto-log until it's set, and is
     * deleted if it isn't set within a week (lib/signup-confirm-server.ts).
     */
    emailConfirmedAt: timestamp("email_confirmed_at", { withTimezone: true }),
    /** The address the confirmation code went to, kept only while unconfirmed (for the admin page). */
    email: text("email"),
    /**
     * The account's PDS refresh token, encrypted, kept only while
     * unconfirmed: sending a code, confirming and changing the email all need
     * the account's own session, not the admin password.
     */
    session: text("session"),
    /** When the last confirmation email was sent, to space out resends. */
    confirmationSentAt: timestamp("confirmation_sent_at", { withTimezone: true }),
  },
  (t) => [index("pds_signup_created_at_idx").on(t.createdAt)],
);

/**
 * Sign-up attempts by client, for the per-IP rate limit. `client` is a
 * keyed hash of the IP address, not the address itself. Rows older than a
 * day are deleted as new ones arrive.
 */
export const signupAttempt = pgTable(
  "signup_attempt",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    client: text("client").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("signup_attempt_client_at_idx").on(t.client, t.at)],
);

/**
 * Rate-limited actions (lib/rate-limit-server.ts): one row per sign-in,
 * upload or guestbook signing. `key` is a keyed hash of who did it (an IP
 * address or a DID), so no addresses are stored. The index tick deletes
 * rows older than a day.
 */
export const rateLimitHit = pgTable(
  "rate_limit_hit",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    bucket: text("bucket").notNull(),
    key: text("key").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("rate_limit_hit_bucket_key_at_idx").on(t.bucket, t.key, t.at), index("rate_limit_hit_at_idx").on(t.at)],
);

/**
 * Where a member gets notifications (issue #136): one email address and one
 * US mobile number at most. The address is encrypted (lib/crypto.ts, context
 * `notification_channel:<did>:<kind>`); `address_hash` is a keyed hash of it,
 * so a Twilio STOP or a Resend bounce can find the row without decrypting
 * every one. A channel is used only once `verified_at` is set and
 * `opted_out_at` and `disabled_reason` are null.
 */
export const notificationChannel = pgTable(
  "notification_channel",
  {
    did: text("did").notNull(),
    /** "email" or "sms". */
    kind: text("kind").notNull(),
    addressEnc: text("address_enc").notNull(),
    addressHash: text("address_hash").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    /** A keyed hash of the 6-digit code waiting to be entered; null once used. */
    codeHash: text("code_hash"),
    codeExpiresAt: timestamp("code_expires_at", { withTimezone: true }),
    /** Wrong codes entered for the current code. */
    codeAttempts: integer("code_attempts").notNull().default(0),
    /** When the member replied STOP (texts); cleared by START. */
    optedOutAt: timestamp("opted_out_at", { withTimezone: true }),
    /** Why sending stopped, such as "bounce" or "complaint" (email). */
    disabledReason: text("disabled_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.did, t.kind] }), index("notification_channel_address_hash_idx").on(t.addressHash)],
);

/**
 * Confirmation codes sent, for the rate limits: by member and channel, and
 * by address (its keyed hash, never the address). Kept apart from
 * notification_channel so removing and re-adding a channel can't reset the
 * limits. Rows over a day old are deleted by the index tick.
 */
export const notificationCodeSend = pgTable(
  "notification_code_send",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    did: text("did").notNull(),
    kind: text("kind").notNull(),
    addressHash: text("address_hash").notNull(),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("notification_code_send_did_idx").on(t.did, t.kind, t.sentAt),
    index("notification_code_send_address_idx").on(t.addressHash, t.sentAt),
  ],
);

/** Which notifications a member turned on, and where: a row means on. Everything is off by default. */
export const notificationPref = pgTable(
  "notification_pref",
  {
    did: text("did").notNull(),
    /** "friend_photo", "group_photo", "photo_comment" or "comment_reply". */
    event: text("event").notNull(),
    /** "email" or "sms". */
    channel: text("channel").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.did, t.event, t.channel] })],
);

/**
 * Notifications sent (or being sent), one per event, recipient and channel,
 * so an event seen twice (foto-log's own write and Jetstream, a Pub/Sub
 * redelivery) is sent once. Also counts each recipient's notifications for
 * the daily cap. Pruned after 30 days by the index tick.
 */
export const notificationSent = pgTable(
  "notification_sent",
  {
    eventKey: text("event_key").notNull(),
    recipientDid: text("recipient_did").notNull(),
    channel: text("channel").notNull(),
    /** "sending", "sent", "failed" or "dropped" (over the daily cap). */
    status: text("status").notNull(),
    providerId: text("provider_id"),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.eventKey, t.recipientDid, t.channel] }),
    index("notification_sent_recipient_idx").on(t.recipientDid, t.channel, t.sentAt),
    index("notification_sent_sent_at_idx").on(t.sentAt),
  ],
);

/**
 * Active moderation labels on members' accounts and records (issue #8),
 * from Bluesky's moderation service's label stream. `uri` is the subject:
 * a DID for the account, or an at:// URI; `subject_did`, `collection` and
 * `rkey` split it, so a photo's labels can be found from its post. A
 * negation is kept as a row with `neg` set, so an older label arriving
 * later (a replay or a lookup) can't bring it back: a row only changes for
 * a label with a newer `cts`. Expired and negated labels don't count.
 */
export const moderationLabel = pgTable(
  "moderation_label",
  {
    src: text("src").notNull(),
    uri: text("uri").notNull(),
    val: text("val").notNull(),
    neg: boolean("neg").notNull().default(false),
    /** The version of the record the label is about, when the labeler named one; null means every version. */
    cid: text("cid"),
    subjectDid: text("subject_did").notNull(),
    collection: text("collection"),
    rkey: text("rkey"),
    cts: timestamp("cts", { withTimezone: true }).notNull(),
    exp: timestamp("exp", { withTimezone: true }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // As in Bluesky's own labeler, labels on different versions are
    // separate, so lifting one from an old version leaves the others.
    // Labels on every version (no cid) count as one version here.
    unique("moderation_label_identity").on(t.src, t.uri, t.val, t.cid).nullsNotDistinct(),
    index("moderation_label_subject_idx").on(t.subjectDid, t.rkey),
  ],
);

/**
 * Images of photos that were removed (by a label or an admin), kept apart
 * from photo_index so the image proxy keeps refusing them after the photo
 * is unindexed. `subject` is what was removed; showing it again deletes
 * its rows.
 */
export const moderationRemovedImage = pgTable(
  "moderation_removed_image",
  {
    did: text("did").notNull(),
    cid: text("cid").notNull(),
    subject: text("subject").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.did, t.cid, t.subject] }), index("moderation_removed_image_subject_idx").on(t.subject)],
);

/**
 * An admin's decision on a label subject (a DID or at:// URI), from
 * /admin/moderation: "show" ignores its labels, "hide" hides it.
 */
export const moderationOverride = pgTable("moderation_override", {
  subject: text("subject").primaryKey(),
  action: text("action").notNull(),
  by: text("by").notNull(),
  note: text("note"),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
});

const valueList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", "));

/**
 * Accounts whose fotolog is gone from foto-log's pages and lists: banned by
 * an admin, or hidden by a moderation label on the account (unless an
 * admin chose to show it), or hidden by an admin.
 */
export const hiddenMember = pgView("hidden_member", { did: text("did").notNull() }).as(sql`
  SELECT did FROM banned_member
  UNION
  SELECT l.subject_did FROM moderation_label l
  WHERE l.collection IS NULL AND NOT l.neg AND l.val IN (${valueList(HIDE_VALUES)})
    AND (l.exp IS NULL OR l.exp > now())
    AND NOT EXISTS (SELECT 1 FROM moderation_override o WHERE o.subject = l.uri AND o.action = 'show')
  UNION
  SELECT subject FROM moderation_override WHERE action = 'hide' AND subject LIKE 'did:%'`);

/**
 * Accounts kept off lists (the directories, friend cards): hidden ones, and
 * members whose moderation labels have never been looked up. Their own
 * pages still work, asking for the labels live.
 */
export const unlistedMember = pgView("unlisted_member", { did: text("did").notNull() }).as(sql`
  SELECT did FROM hidden_member
  UNION
  SELECT did FROM member WHERE NOT labels_looked_up`);

/**
 * Indexed photos with a moderation label that covers or hides them, on the
 * photo's Bluesky post, the photo record, or the account. `hide` is true
 * when the photo is removed rather than covered. Kept out of the home page.
 */
export const flaggedPhoto = pgView("flagged_photo", {
  did: text("did").notNull(),
  rkey: text("rkey").notNull(),
  hide: boolean("hide").notNull(),
}).as(sql`
  SELECT p.did, p.rkey, bool_or(f.hide) AS hide
  FROM photo_index p
  JOIN (
    SELECT l.subject_did, l.collection, l.rkey, l.cid, l.val IN (${valueList(HIDE_VALUES)}) AS hide
    FROM moderation_label l
    WHERE NOT l.neg AND (l.exp IS NULL OR l.exp > now()) AND l.val NOT IN (${valueList(IGNORED_VALUES)})
      AND NOT EXISTS (SELECT 1 FROM moderation_override o WHERE o.subject = l.uri AND o.action = 'show')
    UNION ALL
    SELECT split_part(o.subject, '/', 3), split_part(o.subject, '/', 4), split_part(o.subject, '/', 5), NULL, true
    FROM moderation_override o WHERE o.action = 'hide' AND o.subject LIKE 'at://%'
    UNION ALL
    SELECT m.did, NULL, NULL, NULL, false FROM member m WHERE NOT m.labels_looked_up
  ) f ON f.subject_did = p.did AND (
    f.collection IS NULL
    OR (f.collection = 'app.bsky.feed.post' AND f.rkey = p.post_rkey
        AND (f.cid IS NULL OR p.post_cid IS NULL OR f.cid = p.post_cid))
    OR (f.collection = 'com.foto-log.photo' AND f.rkey = p.rkey AND (f.cid IS NULL OR f.cid = p.cid))
  )
  GROUP BY p.did, p.rkey`);
