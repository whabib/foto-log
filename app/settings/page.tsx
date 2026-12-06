import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { memberName } from "@/lib/fotolog-name-server";
import { countryOptions } from "@/lib/geo";
import { getMemberSettings } from "@/lib/member-settings-server";
import { handleKind } from "@/lib/handle-host";
import { resolveActor } from "@/lib/identity";
import { getMemberImages } from "@/lib/member-profile-server";
import { memberImageUrl } from "@/lib/photos/urls";
import { fallbackProfile } from "@/lib/shown-profile-server";
import { currentIdentity } from "@/lib/photos/server";
import { isWelcomeVisit, WELCOME_NEXT_PATH } from "@/lib/welcome";
import ProfileForm, { type ProfileExtras } from "./ProfileForm";

export const metadata: Metadata = { title: "Profile · Settings · foto-log" };

/** Settings' Profile page: the member's name, profile photo, About Me and location. */
export default async function ProfilePage({ searchParams }: PageProps<"/settings">) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const [identity, fotologName, saved, { welcome }, actor] = await Promise.all([
    currentIdentity(user),
    memberName(user.did),
    getMemberSettings(user.did),
    searchParams,
    resolveActor(user.did),
  ]);
  let extras: ProfileExtras | undefined;
  if (actor) {
    const [images, fallback] = await Promise.all([getMemberImages(actor, { fresh: true }), fallbackProfile(actor)]);
    const kind = handleKind(actor.pds);
    extras = {
      avatar: images.avatar ? memberImageUrl(user.did, images.avatar.cid) : null,
      about: {
        mode: images.aboutMe ? "custom" : images.hideBio ? "hidden" : "bio",
        text: images.aboutMe ?? "",
      },
      fallback: fallback
        ? { avatar: fallback.avatar, bio: fallback.description, name: kind === "Bluesky handle" ? "Bluesky" : "profile" }
        : null,
    };
  }

  return (
    <section className="settings-section" aria-labelledby="profile-heading">
      <h2 id="profile-heading">Profile</h2>
      <ProfileForm
        initial={{ country: saved?.country ?? "", region: saved?.region ?? "", locality: saved?.locality ?? "" }}
        countries={countryOptions()}
        identity={{
          name: fotologName.name,
          handle: identity.handle,
          handleKind: handleKind(actor?.pds),
          primary: fotologName.primary ? "fotolog" : "bluesky",
        }}
        extras={extras}
        // Reached from /welcome after signing up: saving goes on to post a photo.
        next={isWelcomeVisit(welcome) ? WELCOME_NEXT_PATH : undefined}
      />
    </section>
  );
}
