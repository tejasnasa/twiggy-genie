import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getWebSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { listGroupsForUser } from "@/lib/commerce/groups";
import { GroupsHome } from "./GroupsHome";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Group orders" };

export default async function GroupPage() {
  const session = await getWebSession();
  if (!session) redirect("/login?next=/group");
  const { db } = await getDb();
  const groups = await listGroupsForUser(db, session.userId, 10);
  return <GroupsHome initialGroups={groups} />;
}
