import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { isAdmin } from "@/lib/admin-server";
import InviteForm from "./InviteForm";

export const metadata: Metadata = { title: "Invite · Admin · foto-log" };

/** Admins check a handle before inviting someone to sign up on pds.foto-log.com. */
export default async function InvitePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!(await isAdmin(user.did))) notFound();
  return (
    <main className="admin-page">
      <p>
        <Link href="/admin">Admin</Link>
      </p>
      <h1>Invite someone</h1>
      <p className="muted">
        Sign-up on pds.foto-log.com is by invite. Check the handle they want first: it must be free on the
        PDS, not reserved, and not another member&rsquo;s Fotolog name, because handles and Fotolog names
        share one namespace.
      </p>
      <InviteForm />
    </main>
  );
}
