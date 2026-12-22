import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getWebSession } from "@/lib/auth/session";
import { AuthLayout } from "@/components/AuthLayout";
import { LoginForm } from "./LoginForm";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Log in" };

function safeNext(value: string | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/chat";
  return value;
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const session = await getWebSession();
  const { next } = await searchParams;
  const target = safeNext(next);
  if (session) redirect(target);
  return (
    <AuthLayout
      title="Welcome back"
      subtitle="Log in to pick up your slip where you left it."
      footer={
        <p>
          New here?{" "}
          <a href={`/signup?next=${encodeURIComponent(target)}`} className="font-semibold text-ink underline underline-offset-2">
            Create an account
          </a>
          . Or use the demo login on the form.
        </p>
      }
    >
      <LoginForm next={target} />
    </AuthLayout>
  );
}
