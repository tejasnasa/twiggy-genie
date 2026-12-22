import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getWebSession } from "@/lib/auth/session";
import { AuthLayout } from "@/components/AuthLayout";
import { SignupForm } from "./SignupForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Create account" };

function safeNext(value: string | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/chat";
  return value;
}

export default async function SignupPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const session = await getWebSession();
  const { next } = await searchParams;
  const target = safeNext(next);
  if (session) redirect(target);
  return (
    <AuthLayout
      title="Set your table"
      subtitle="A few details now save a hundred questions later."
      footer={
        <p>
          Already have an account?{" "}
          <a href={`/login?next=${encodeURIComponent(target)}`} className="font-semibold text-ink underline underline-offset-2">
            Log in
          </a>
          .
        </p>
      }
    >
      <SignupForm next={target} />
    </AuthLayout>
  );
}
