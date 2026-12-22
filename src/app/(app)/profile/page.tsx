import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getWebSession, getUserContext } from "@/lib/auth/session";
import { ProfileForm } from "./ProfileForm";
import { McpCard } from "./McpCard";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Profile" };

export default async function ProfilePage() {
  const session = await getWebSession();
  if (!session) redirect("/login?next=/profile");
  const ctx = await getUserContext(session.userId);
  if (!ctx) redirect("/login?next=/profile");

  return (
    <div className="mx-auto w-full max-w-4xl px-4 py-7 sm:px-6">
      <p className="text-sm text-ink-soft">Your table</p>
      <h1 className="font-display text-4xl font-semibold tracking-tight">Profile</h1>
      <p className="mt-1 max-w-2xl text-sm text-ink-soft">
        Diet, allergies and city are not suggestions to the model — every tool re-checks them before a dish reaches your
        cart or an order is placed.
      </p>

      <div className="mt-6 grid gap-5 lg:grid-cols-[1fr_340px]">
        <section className="slip p-5 sm:p-6">
          <div className="flex flex-wrap items-center gap-2 border-b border-ink/15 pb-4">
            <div>
              <p className="font-display text-xl font-semibold">{ctx.user.name ?? "Your account"}</p>
              <p className="text-sm text-ink-soft">{ctx.user.email}</p>
            </div>
            <span className="chip-pista ml-auto">{ctx.user.isTestUser ? "Demo / API user" : "Twiggy account"}</span>
          </div>
          <ProfileForm
            initial={{
              diet: ctx.profile.diet,
              allergens: ctx.profile.allergens,
              city: ctx.profile.city,
              budget: Math.round(ctx.profile.budgetPaise / 100),
            }}
          />
        </section>

        <div className="space-y-5">
          <section className="slip-soft p-5">
            <h2 className="font-display text-xl font-semibold">Default address</h2>
            {ctx.address ? (
              <address className="mt-2 text-sm not-italic leading-relaxed text-ink-soft">
                {ctx.address.label}
                <br />
                {ctx.address.line1}
                {ctx.address.area ? (
                  <>
                    <br />
                    {ctx.address.area}
                  </>
                ) : null}
                <br />
                {ctx.address.city}
                {ctx.address.pincode ? ` ${ctx.address.pincode}` : ""}
              </address>
            ) : (
              <p className="mt-2 text-sm text-ink-soft">No address on file.</p>
            )}
            <p className="mt-3 text-xs leading-relaxed text-ink-soft">
              Changing your city moves the default address to that city centre. Orders use the address on file at placement
              time.
            </p>
          </section>
          <McpCard />
        </div>
      </div>
    </div>
  );
}
