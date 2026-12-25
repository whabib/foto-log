import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { isAdmin } from "@/lib/admin-server";
import { MODERATION_PAGE_SIZE, moderatedSubjects, type ModeratedSubject } from "@/lib/moderation-server";
import { moderationFor } from "@/lib/moderation";
import { pageParam } from "@/lib/page-param";
import { memberPath, photoKeyPath } from "@/lib/photos/urls";
import HideForm from "./HideForm";
import OverrideActions from "./OverrideActions";

export const metadata: Metadata = { title: "Moderation · Admin · foto-log" };

const dateTime = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/New_York",
});

function who(s: { did: string; handle: string | null }): string {
  return s.handle ? `@${s.handle}` : s.did;
}

/** What it is: a whole fotolog, one photo, or another post (a guestbook entry, say). */
function describe(s: ModeratedSubject): { kind: string; href: string | null; label: string } {
  const owner = { did: s.did, handle: s.handle, name: null };
  if (s.subject === s.did) return { kind: "Fotolog", href: memberPath(owner), label: `${who(s)}'s fotolog` };
  if (s.photoRkey) return { kind: "Photo", href: photoKeyPath(owner, s.photoRkey), label: `${who(s)}'s photo ${s.photoRkey}` };
  const bsky = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/.exec(s.subject);
  return {
    kind: "Post",
    href: bsky ? `https://bsky.app/profile/${bsky[1]}/post/${bsky[2]}` : null,
    label: `a post by ${who(s)}`,
  };
}

/** What foto-log does with it now, labels and override together. */
function effect(s: ModeratedSubject): string {
  const m = moderationFor(
    s.labels,
    new Map(s.override ? [[s.subject, s.override.action]] : []),
    new Map([[s.subject, s.currentCid]]),
  );
  if (m.action === "hide") return s.subject === s.did ? "Fotolog removed" : "Removed";
  if (m.action === "blur") return s.subject === s.did ? "Each photo covered" : "Covered";
  return "Shown";
}

/**
 * Admin moderation: everything foto-log has a moderation label for (from
 * Bluesky's moderators) or an admin override on, with what each does, and
 * buttons to show it anyway, hide it, or go back to following its labels.
 */
export default async function ModerationPage({ searchParams }: PageProps<"/admin/moderation">) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!(await isAdmin(user.did))) notFound();
  const { page: pageValue, q } = await searchParams;
  const page = pageParam(pageValue);
  const search = typeof q === "string" ? q.slice(0, 300) : "";
  const { subjects, total } = await moderatedSubjects(page, search);
  const pages = Math.max(1, Math.ceil(total / MODERATION_PAGE_SIZE));
  const pageHref = (n: number) => `/admin/moderation?${new URLSearchParams({ ...(search ? { q: search } : {}), page: String(n) })}`;

  return (
    <main className="admin-page">
      <p>
        <Link href="/admin">‹ Admin</Link>
      </p>
      <h1>Moderation</h1>
      <p>
        Labels from Bluesky&apos;s moderators on foto-log members&apos; accounts, photos and posts. Removal labels
        (!hide, !takedown) take content off foto-log; other labels cover a photo until the viewer chooses to see it, and
        keep it off the home page. Show anyway ignores a subject&apos;s labels; Hide removes it without one.
      </p>
      <form className="admin-search" action="/admin/moderation" method="get" role="search">
        <label htmlFor="moderation-q">Find a handle, DID or post</label>{" "}
        <input id="moderation-q" name="q" type="search" defaultValue={search} placeholder="@name.bsky.social or at://…" />{" "}
        <button type="submit">Search</button>
        {search && (
          <>
            {" "}
            <Link href="/admin/moderation">Clear</Link>
          </>
        )}
      </form>
      <HideForm />
      {subjects.length === 0 ? (
        <p className="muted">{search ? "Nothing labeled matches that." : "Nothing is labeled."}</p>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th scope="col">What</th>
                <th scope="col">Labels</th>
                <th scope="col">On foto-log</th>
                <th scope="col">Override</th>
                <th scope="col">Change</th>
              </tr>
            </thead>
            <tbody>
              {subjects.map((s) => {
                const d = describe(s);
                return (
                  <tr key={s.subject}>
                    <td>
                      {d.kind}:{" "}
                      {d.href ? d.href.startsWith("https://") ? <a href={d.href}>{d.label}</a> : <Link href={d.href}>{d.label}</Link> : d.label}
                      {s.newest && <div className="hint">Labeled {dateTime.format(s.newest)} ET</div>}
                    </td>
                    <td>{s.values.length > 0 ? s.values.join(", ") : <span className="muted">None</span>}</td>
                    <td>{effect(s)}</td>
                    <td>
                      {s.override ? (
                        <>
                          {s.override.action === "show" ? "Shown anyway" : "Hidden"} by{" "}
                          {s.override.byHandle ? `@${s.override.byHandle}` : s.override.by},{" "}
                          {dateTime.format(s.override.at)} ET
                          {s.override.note && <div className="hint">{s.override.note}</div>}
                        </>
                      ) : (
                        <span className="muted">None</span>
                      )}
                    </td>
                    <td>
                      <OverrideActions
                        subject={s.subject}
                        label={d.label}
                        current={s.override?.action ?? null}
                        labeled={s.values.length > 0}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {pages > 1 && (
        <nav className="admin-pages" aria-label="Pages">
          {page > 1 ? <Link href={pageHref(page - 1)}>Newer</Link> : <span />}
          <span className="muted">
            Page {page} of {pages} ({total.toLocaleString("en-US")})
          </span>
          {page < pages ? <Link href={pageHref(page + 1)}>Older</Link> : <span />}
        </nav>
      )}
    </main>
  );
}
