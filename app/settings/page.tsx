import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { memberName } from "@/lib/fotolog-name-server";
import { countryOptions } from "@/lib/geo";
import { getMemberSettings } from "@/lib/member-settings-server";
import { handleKind } from "@/lib/handle-host";
import { resolveActor } from "@/lib/identity";
import { currentIdentity } from "@/lib/photos/server";
import { isWelcomeVisit, WELCOME_NEXT_PATH } from "@/lib/welcome";
import ProfileForm from "./ProfileForm";

export const metadata: Metadata = { title: "Profile · Settings · foto-log" };

/** Settings' Profile page: the member's name and location. */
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
        // Reached from /welcome after signing up: saving goes on to post a photo.
        next={isWelcomeVisit(welcome) ? WELCOME_NEXT_PATH : undefined}
      />
    </section>
  );
}
