import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import FriendsList from "@/app/components/friends/FriendsList";
import { MemberFrame } from "@/app/components/MemberPage";
import { getCurrentUser } from "@/lib/auth";
import { type FriendSort, parseFriendSort } from "@/lib/friends";
import { friendOf } from "@/lib/friends-server";
import { type Member, resolveMemberPage } from "@/lib/member-resolve-server";
import { getMemberImages } from "@/lib/member-profile-server";
import { memberPageLook } from "@/lib/member-settings";
import { getMemberSettings } from "@/lib/member-settings-server";
import { displayName } from "@/lib/photos/urls";

type Props = {
  params: Promise<{ actor: string }>;
  searchParams: Promise<{ sort?: string | string[] }>;
};

/** The page's owner; a redirect to their primary URL keeps the chosen sort. */
async function loadOwner({ params, searchParams }: Props) {
  const [{ actor }, query] = await Promise.all([params, searchParams]);
  const sort = parseFriendSort(query.sort);
  return resolveMemberPage(
    actor,
    sort === "recent" ? "/friend-of?sort=recent" : "/friend-of",
  );
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const owner = await loadOwner(props);
  if (!owner) return { title: "Member not found · foto-log" };
  return {
    title: `Who has ${displayName(owner)} on their Friends/Favorites · foto-log`,
  };
}

/** Everyone who has a member on their Friends/Favorites, sorted by name or by newest photo. */
export default async function FriendOfPage(props: Props) {
  const { searchParams } = props;
  const owner = await loadOwner(props);
  if (!owner) notFound();
  const sort = parseFriendSort((await searchParams).sort);
  const [settings, images, user] = await Promise.all([
    getMemberSettings(owner.did),
    getMemberImages(owner),
    getCurrentUser(),
  ]);
  const isOwner = user?.did === owner.did;
  return (
    <MemberFrame
      owner={owner}
      look={memberPageLook(settings, owner)}
      images={images}
      signedIn={user !== null}
    >
      <Suspense
        key={sort}
        fallback={<p className="friends-page rail-empty">Loading…</p>}
      >
        <LoadedFriendOf owner={owner} sort={sort} isOwner={isOwner} />
      </Suspense>
    </MemberFrame>
  );
}

async function LoadedFriendOf({
  owner,
  sort,
  isOwner,
}: {
  owner: Member;
  sort: FriendSort;
  isOwner: boolean;
}) {
  const rows = await friendOf(owner);
  // A server component renders once per request, so reading the clock here is fine.
  // eslint-disable-next-line react-hooks/purity
  const now = Date.now();
  return (
    <FriendsList
      owner={owner}
      rows={rows}
      sort={sort}
      isOwner={isOwner}
      now={now}
      kind="friend-of"
    />
  );
}
