import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getWebSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { trackOrder } from "@/lib/commerce/orders";
import { AppError } from "@/lib/errors";
import { OrderTracker } from "@/components/OrderTracker";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Track order" };

export default async function OrderDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const session = await getWebSession();
  const { id } = await params;
  if (!session) redirect(`/login?next=${encodeURIComponent(`/orders/${id}`)}`);
  const { db } = await getDb();
  let order;
  try {
    order = await trackOrder(db, session.userId, id);
  } catch (err) {
    if (err instanceof AppError && err.status === 404) notFound();
    throw err;
  }

  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-7 sm:px-6">
      <Link href="/orders" className="text-sm font-medium text-ink-soft hover:text-ink">
        ← All orders
      </Link>
      <div className="mt-3">
        <OrderTracker initial={order} />
      </div>
    </div>
  );
}
