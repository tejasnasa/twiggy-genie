import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getWebSession, getUserContext } from "@/lib/auth/session";
import { ChatApp } from "@/components/ChatApp";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Genie",
  description: "Chat with Genie to find dishes, build a cart and place a guarded order.",
};

export default async function ChatPage() {
  const session = await getWebSession();
  if (!session) redirect("/login?next=/chat");
  const ctx = await getUserContext(session.userId);
  if (!ctx) redirect("/login?next=/chat");
  return (
    <ChatApp
      user={{ name: ctx.user.name, email: ctx.user.email }}
      profile={{
        diet: ctx.profile.diet,
        allergens: ctx.profile.allergens,
        city: ctx.profile.city,
        budgetPaise: ctx.profile.budgetPaise,
      }}
    />
  );
}
