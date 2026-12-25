import type { Metadata } from "next";
import { notFound } from "next/navigation";
import MemberPage, { formatDay } from "@/app/components/MemberPage";
import RemovedFotolog from "@/app/components/RemovedFotolog";
import { loadMemberPage } from "@/lib/member-page-data";
import { ogImageUrl } from "@/lib/og-image-server";

type Props = { params: Promise<{ actor: string; date: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { actor, date } = await params;
  const data = await loadMemberPage(actor, date);
  if (data?.removed) return { title: "Fotolog not available · foto-log", robots: { index: false } };
  if (!data?.photo) return { title: "Photo not found · foto-log" };
  const { owner, look, photo } = data;
  if (data.photoModeration.action !== "none") {
    // No preview image for a labeled photo, where links are shared.
    return { title: `${look.title} · ${formatDay(photo.record.displayDate)} · foto-log`, robots: { index: false } };
  }
  return {
    title: `${look.title} · ${formatDay(photo.record.displayDate)} · foto-log`,
    description: photo.record.caption,
    openGraph: { images: [await ogImageUrl(owner.did, photo.record.image.ref.toString())] },
  };
}

/** One day's photo, in the member page layout. */
export default async function PhotoPage({ params }: Props) {
  const { actor, date } = await params;
  const data = await loadMemberPage(actor, date);
  if (data?.removed) return <RemovedFotolog owner={data.owner} />;
  if (!data?.photo) notFound();
  return <MemberPage {...data} />;
}
