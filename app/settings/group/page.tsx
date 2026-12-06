import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { getGroup, groupMembers } from "@/lib/groups-server";
import { GroupManagement, GroupToggle } from "../GroupSettings";

export const metadata: Metadata = { title: "Group Management · Settings · foto-log" };

/**
 * Settings' Group Management page: making the account a group (or not), and
 * for a group, who can join, requests waiting for you, and its members.
 */
export default async function GroupManagementPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const group = await getGroup(user.did).catch(() => undefined);
  const members = group ? await groupMembers(user.did) : [];
  return (
    <section className="settings-section" aria-labelledby="group-heading">
      <h2 id="group-heading">Group Management</h2>
      {group === undefined ? (
        <p className="field-error" role="alert">
          Group settings couldn&rsquo;t be loaded. Please try again.
        </p>
      ) : (
        <>
          {group && (
            <>
              <p className="muted">Who can join this group, requests waiting for you, and its members.</p>
              <GroupManagement
                joinPolicy={group.joinPolicy}
                members={members.map((m) => ({ did: m.did, handle: m.handle, name: m.name, status: m.status }))}
              />
            </>
          )}
          <GroupToggle isGroup={group !== null} />
        </>
      )}
    </section>
  );
}
