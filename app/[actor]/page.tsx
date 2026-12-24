import type { Metadata } from "next";
import { notFound } from "next/navigation";
import MemberPage from "@/app/components/MemberPage";
import RemovedFotolog from "@/app/components/RemovedFotolog";
import { loadMemberPage } from "@/lib/member-page-data";
import { ogImageUrl } from "@/lib/og-image-server";

type Props = { params: Promise<{ actor: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { actor } = await params;
  const data = await loadMemberPage(actor);
  if (!data) return { title: "Member not found · foto-log" };
  if (data.removed) return { title: "Fotolog not available · foto-log", robots: { index: false } };
  const { owner, look, photo } = data;
  return {
    title: `${look.title} · foto-log`,
    description: photo && data.photoModeration.action === "none" ? photo.record.caption : undefined,
    openGraph: photo && data.photoModeration.action === "none" ? { images: [await ogImageUrl(owner.did, photo.record.image.ref.toString())] } : undefined,
  };
}

/** A member's member page: their newest photo, with their recent photos beside it. */
export default async function MemberHomePage({ params }: Props) {
  const { actor } = await params;
  const data = await loadMemberPage(actor);
  if (!data) notFound();
  if (data.removed) return <RemovedFotolog owner={data.owner} />;
  return <MemberPage {...data} />;
}
