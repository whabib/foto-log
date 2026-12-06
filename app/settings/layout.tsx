import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import SettingsNav from "./SettingsNav";

/** Settings' pages, under one heading and a menu of them. */
export default async function SettingsLayout({ children }: LayoutProps<"/settings">) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return (
    <main className="settings-page">
      <h1>Settings</h1>
      <SettingsNav />
      {children}
    </main>
  );
}
