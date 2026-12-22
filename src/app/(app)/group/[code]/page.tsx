import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getWebSession, getUserContext } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getGroup, type GroupView } from "@/lib/commerce/groups";
import { AppError } from "@/lib/errors";
import { GroupRoom } from "./GroupRoom";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Group order" };

export default async function GroupRoomPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const session = await getWebSession();
  if (!session) redirect(`/login?next=${encodeURIComponent(`/group/${code}`)}`);

  const { db } = await getDb();
  let view: GroupView | null = null;
  let missing = false;
  try {
    view = await getGroup(db, code, session.userId);
  } catch (err) {
    if (err instanceof AppError && (err.code === "GROUP_NOT_FOUND" || err.status === 404)) {
      missing = true;
    } else {
      throw err;
    }
  }

  if (missing || !view) {
    return (
      <div className="mx-auto w-full max-w-xl px-4 py-14 sm:px-6">
        <div className="slip p-6 text-center">
          <span className="grid size-12 place-items-center rounded-full border-[1.5px] border-dashed border-ink/40 text-2xl" aria-hidden="true">
            ✦
          </span>
          <h1 className="mt-3 font-display text-3xl font-semibold">Group not found</h1>
          <p className="mt-1 text-sm text-ink-soft">
            That share code doesn&apos;t match an active group order. Check the link with your host, or start a fresh one.
          </p>
          <Link href="/group" className="btn-primary mt-4">
            Group orders
          </Link>
        </div>
      </div>
    );
  }

  const ctx = await getUserContext(session.userId);
  return <GroupRoom initial={view} me={{ name: ctx?.user.name ?? null }} />;
}
