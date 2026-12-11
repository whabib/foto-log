import Link from "next/link";
import { type FriendRow, type FriendSort, sortFriends, timeAgo } from "@/lib/friends";
import type { Member } from "@/lib/member-resolve-server";
import { displayName, friendOfPath, friendsPath, memberPath } from "@/lib/photos/urls";
import FriendButton from "./FriendButton";
import CdnImg from "@/app/components/CdnImg";

/**
 * A full list of members, one row each with their newest photo: the
 * owner's Friends/Favorites (`kind` "friends", with a Remove link for the
 * owner), or everyone who has the owner on theirs (`kind` "friend-of").
 */
export default function FriendsList({
  owner,
  rows,
  sort,
  isOwner,
  now,
  kind = "friends",
}: {
  owner: Member;
  rows: FriendRow[];
  sort: FriendSort;
  isOwner: boolean;
  now: number;
  kind?: "friends" | "friend-of";
}) {
  const reverse = kind === "friend-of";
  const base = reverse ? friendOfPath(owner) : friendsPath(owner);
  const empty = reverse
    ? isOwner
      ? "No one has added you to their Friends/Favorites yet."
      : `No one has added ${displayName(owner)} to their Friends/Favorites yet.`
    : isOwner
      ? "Your Friends/Favorites is empty. Add members from their pages with “Add to Friends/Favorites”."
      : "No Friends/Favorites yet.";
  return (
    <main className="friends-page">
      <div className="friends-page-head">
        <h2>
          {reverse ? "Friend/Favorite of" : "Friends/Favorites"}{" "}
          <span className="friends-count">({rows.length.toLocaleString("en-US")})</span>
        </h2>
        {rows.length > 1 && (
          <p className="friends-sort">
            Sort by:{" "}
            {sort === "handle" ? <strong>Name</strong> : <Link href={base}>Name</Link>}
            {" | "}
            {sort === "recent" ? <strong>Latest upload</strong> : <Link href={`${base}?sort=recent`}>Latest upload</Link>}
          </p>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="rail-empty">{empty}</p>
      ) : (
        <ul className="friends-list">
          {sortFriends(rows, sort).map((r) => {
            const name = displayName(r);
            const href = memberPath(r);
            return (
              <li key={r.did}>
                <Link href={href} className="friend-photo" aria-label={`${name}'s fotolog`}>
                  {r.latest ? (
                    <CdnImg src={r.latest.thumbnail} alt={r.latest.alt} loading="lazy" />
                  ) : (
                    <span className="friend-no-photo">No photos yet</span>
                  )}
                </Link>
                <Link href={href} className="friend-name">
                  {name}
                </Link>
                {r.latest && <span className="friend-when">{timeAgo(r.latest.createdAt, now)}</span>}
                {isOwner && !reverse && <FriendButton did={r.did} onList short />}
              </li>
            );
          })}
        </ul>
      )}
      <p className="rail-more">
        »{" "}
        {reverse ? (
          <Link href={friendsPath(owner)}>{displayName(owner)}&rsquo;s Friends/Favorites</Link>
        ) : (
          <Link href={friendOfPath(owner)}>Who has {displayName(owner)} on their Friends/Favorites</Link>
        )}
      </p>
      <p className="rail-more">
        » <Link href={memberPath(owner)}>Back to {displayName(owner)}&rsquo;s fotolog</Link>
      </p>
    </main>
  );
}
