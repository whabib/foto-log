import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { pageParam } from "@/lib/page-param";
import { ADMIN_PAGE_SIZE, adminMembers, isAdmin } from "@/lib/admin-server";
import { memberPath } from "@/lib/photos/urls";
import MemberActions from "./MemberActions";
import ResendConfirmation from "./ResendConfirmation";
import SignupControls from "./SignupControls";
import { unconfirmedSignups } from "@/lib/signup-confirm-server";
import { canCreateAccounts, signupStatus } from "@/lib/signup-server";

export const metadata: Metadata = { title: "Admin · foto-log" };

const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const dateTimeFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

/** The admin tool: every member, for admins only. */
export default async function AdminPage({ searchParams }: PageProps<"/admin">) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  // Anyone else sees no admin page at all.
  if (!(await isAdmin(user.did))) notFound();

  const { page: pageValue } = await searchParams;
  const page = pageParam(pageValue);
  const [{ rows, total }, signup, unconfirmed] = await Promise.all([
    adminMembers(page),
    signupStatus(),
    unconfirmedSignups(),
  ]);
  const pages = Math.max(1, Math.ceil(total / ADMIN_PAGE_SIZE));

  return (
    <main className="admin-page">
      <h1>Admin</h1>
      <p>
        <Link href="/admin/reports">Reports</Link>: photo views by photo and by member.
      </p>
      <p>
        <Link href="/admin/moderation">Moderation</Link>: what Bluesky&apos;s moderators have labeled, and overrides.
      </p>
      <h2>Sign-up</h2>
      <p>
        New accounts on pds.foto-log.com, made at <Link href="/signup">foto-log.com/signup</Link>.{" "}
        {!signup.settings.enabled
          ? "Sign-up is off."
          : signup.cap === null
            ? `${signup.count} today (New York time), no daily limit.`
            : `${signup.count} of ${signup.cap} today (New York time)${signup.gate.open ? "" : ": full until midnight"}.`}
      </p>
      {!canCreateAccounts() && (
        <p className="error">
          This server doesn&rsquo;t have the invite service&rsquo;s key (PDS_INVITE_KEY), so sign-up can&rsquo;t
          create accounts.
        </p>
      )}
      <SignupControls enabled={signup.settings.enabled} limited={signup.settings.limited} />
      <p className="muted">
        Applies only to new foto-log.com accounts. People signing in with Bluesky or another PDS are never capped.
      </p>
      {signup.updatedAt && (
        <p className="muted">
          Last changed {dateTimeFormat.format(signup.updatedAt)} UTC{signup.updatedBy ? ` by ${signup.updatedBy}` : ""}.
        </p>
      )}
      <h3>Unconfirmed sign-ups</h3>
      {unconfirmed.length === 0 ? (
        <p className="muted">None: every new foto-log.com account has confirmed its email.</p>
      ) : (
        <>
          <p className="muted">
            New foto-log.com accounts whose email isn&rsquo;t confirmed yet. They can&rsquo;t sign in to foto-log
            until it is, and are deleted (freeing the name) a week after signing up.
          </p>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th scope="col">Account</th>
                  <th scope="col">Email</th>
                  <th scope="col">Signed up (UTC)</th>
                  <th scope="col">Deleted on (UTC)</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {unconfirmed.map((s) => (
                  <tr key={s.did}>
                    <td title={s.did}>@{s.handle}</td>
                    <td>{s.email ?? ""}</td>
                    <td>{dateTimeFormat.format(s.createdAt)}</td>
                    <td>{dateFormat.format(s.deadline)}</td>
                    <td>
                      <ResendConfirmation did={s.did} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <h2>Members</h2>
      <p className="muted">
        {total} {total === 1 ? "member" : "members"}, newest first. Dates and times are in UTC.
      </p>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th scope="col">Member</th>
              <th scope="col">Fotolog name</th>
              <th scope="col">Signed up</th>
              <th scope="col" className="num">
                Photos
              </th>
              <th scope="col" className="num">
                Following
              </th>
              <th scope="col">Group</th>
              <th scope="col" className="num">
                Group members
              </th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => {
              const name = m.showFotologName ? m.fotologName : null;
              const label = m.handle ? `@${m.handle}` : m.did;
              return (
                <tr key={m.did} className={m.banned ? "banned" : undefined}>
                  <td>
                    <Link href={memberPath({ did: m.did, handle: m.handle, name })}>
                      {label}
                    </Link>
                  </td>
                  <td>{m.fotologName ?? ""}</td>
                  <td>{dateFormat.format(m.joinedAt)}</td>
                  <td className="num">{m.photos}</td>
                  <td className="num">{m.following ?? "?"}</td>
                  <td>{m.groupMembers !== null ? "Yes" : ""}</td>
                  <td className="num">{m.groupMembers ?? ""}</td>
                  <td className="admin-status">
                    {m.banned && <span className="admin-banned">Banned</span>}
                    {m.ban && (
                      <span className="admin-ban-detail">
                        {dateTimeFormat.format(m.ban.at)} by {m.ban.byHandle ? `@${m.ban.byHandle}` : m.ban.by}
                        {m.ban.reason && <>: &ldquo;{m.ban.reason}&rdquo;</>}
                      </span>
                    )}
                    {m.admin && <span className="admin-role">{m.admin === "built-in" ? "Admin (built in)" : "Admin"}</span>}
                  </td>
                  <td>
                    {m.did !== user.did && (
                      <MemberActions did={m.did} label={label} banned={m.banned} admin={m.admin} />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <nav className="admin-pages" aria-label="Pages">
          {page > 1 ? <Link href={`/admin?page=${page - 1}`}>Newer</Link> : <span />}
          <span className="muted">
            Page {page} of {pages}
          </span>
          {page < pages ? <Link href={`/admin?page=${page + 1}`}>Older</Link> : <span />}
        </nav>
      )}
    </main>
  );
}
