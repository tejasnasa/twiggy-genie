import { redirect } from "next/navigation";
import { getWebSession } from "@/lib/auth/session";
import { getUserContext } from "@/lib/auth/session";
import { AppShell } from "@/components/AppShell";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const session = await getWebSession();
  if (!session) redirect("/login?next=/chat");
  const ctx = await getUserContext(session.userId);
  if (!ctx) redirect("/login?next=/chat");
  return (
    <AppShell user={{ name: ctx.user.name, email: ctx.user.email }}>
      {children}
    </AppShell>
  );
}
