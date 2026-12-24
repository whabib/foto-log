import Link from "next/link";
import CdnImg from "@/app/components/CdnImg";
import Covered from "@/app/components/Covered";
import { RichText } from "@atproto/api";
import LocalTime from "@/app/components/LocalTime";
import {
  DEFAULT_GUESTBOOK_CAP,
  MAX_REPLY_DEPTH,
  type Guestbook as GuestbookData,
  type GuestbookEntry,
  WHO_CAN_SIGN_LABELS,
} from "@/lib/guestbook/entries";
import { displayName, memberPath } from "@/lib/photos/urls";
import HideButton from "./HideButton";
import ReplyButton from "./ReplyButton";
import SignForm from "./SignForm";
import CommentSettings from "./CommentSettings";

/** An entry's text with its links made clickable. Only http(s) links are linked. */
function EntryText({ entry }: { entry: GuestbookEntry }) {
  const rt = new RichText({ text: entry.text, facets: entry.facets as never });
  return (
    <p className="entry-text">
      {Array.from(rt.segments()).map((seg, i) => {
        const uri = seg.link?.uri;
        if (uri && /^https?:\/\//i.test(uri)) {
          return (
            <a key={i} href={uri} rel="nofollow ugc noopener" target="_blank">
              {seg.text}
            </a>
          );
        }
        return seg.text;
      })}
    </p>
  );
}

/** A list of entries, or of threaded replies to one, each with its own replies under it. */
function Entries({
  entries,
  depth,
  ownerDid,
  rkey,
  isOwner,
  canReply,
}: {
  entries: GuestbookEntry[];
  depth: number;
  ownerDid: string;
  rkey: string;
  isOwner: boolean;
  canReply: boolean;
}) {
  return (
    <ol className={depth === 1 ? "guestbook-entries" : "entry-replies"}>
      {entries.map((e) => (
        <li key={e.uri} className="entry">
          {/* No profile photo: no placeholder, so the entry's text starts at the left. */}
          {e.author.avatar && (
            <CdnImg className="entry-avatar" src={e.author.avatar} alt="" width={36} height={36} loading="lazy" />
          )}
          <div className="entry-body">
            <p className="byline">
              <Link href={memberPath(e.author)}>{displayName(e.author)}</Link>{" "}
              <span className="said">
                said on <LocalTime iso={e.createdAt} />
              </span>
              {isOwner && e.author.did !== ownerDid && (
                <>
                  {" "}
                  <HideButton ownerDid={ownerDid} rkey={rkey} entryUri={e.uri} />
                </>
              )}
            </p>
            {e.covered ? (
              <Covered kind="entry" reason="sensitive content">
                <EntryText entry={e} />
              </Covered>
            ) : (
              <EntryText entry={e} />
            )}
            {/* Replies below the deepest level we read wouldn't show here. */}
            {canReply && depth < MAX_REPLY_DEPTH && <ReplyButton ownerDid={ownerDid} rkey={rkey} entryUri={e.uri} />}
            {e.replies.length > 0 && (
              <Entries
                entries={e.replies}
                depth={depth + 1}
                ownerDid={ownerDid}
                rkey={rkey}
                isOwner={isOwner}
                canReply={canReply}
              />
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

export default function Guestbook({
  guestbook,
  ownerDid,
  rkey,
  bskyUrl,
  signedIn,
  isOwner = false,
  signBlocked = null,
}: {
  guestbook: GuestbookData;
  ownerDid: string;
  rkey: string;
  bskyUrl: string | null;
  signedIn: boolean;
  isOwner?: boolean;
  /** Why the signed-in viewer can't sign, if they can't. */
  signBlocked?: string | null;
}) {
  const { entries, closed, count } = guestbook;
  const full = count >= DEFAULT_GUESTBOOK_CAP;
  // Replies count toward the cap too. Below it, a closed thread takes
  // replies only from its owner, as on Bluesky.
  const canReply = signedIn && !signBlocked && !full && (isOwner || !closed);
  return (
    <section className="guestbook" aria-labelledby="guestbook-heading">
      <div className="guestbook-heading">
        <h3 id="guestbook-heading" className="rail-heading">
          Guestbook Comments ({count})
        </h3>
        <div className="who-can-comment">
          {full ? (
            "Guestbook full"
          ) : (
            <>
              Who can comment: {WHO_CAN_SIGN_LABELS[guestbook.who]}
              {isOwner && <CommentSettings ownerDid={ownerDid} rkey={rkey} who={guestbook.who} />}
            </>
          )}
        </div>
      </div>
      {entries.length === 0 && <p className="rail-empty">No entries yet. Be the first to sign!</p>}
      <Entries entries={entries} depth={1} ownerDid={ownerDid} rkey={rkey} isOwner={isOwner} canReply={canReply} />
      {full ? (
        <p className="rail-empty">This guestbook is full.</p>
      ) : closed && !isOwner ? (
        <p className="rail-empty">This guestbook is closed.</p>
      ) : signBlocked ? (
        <p className="rail-empty">
          {signBlocked}
          {bskyUrl && guestbook.who === "custom" && (
            <>
              {" "}
              <a href={bskyUrl}>Open on Bluesky</a>.
            </>
          )}
        </p>
      ) : signedIn ? (
        <SignForm ownerDid={ownerDid} rkey={rkey} />
      ) : (
        <p className="rail-empty">
          <Link href="/login">Sign in</Link> to sign the guestbook
          {bskyUrl && (
            <>
              , or <a href={bskyUrl}>reply on Bluesky</a>
            </>
          )}
          .
        </p>
      )}
    </section>
  );
}
