import Link from "next/link";

export function Spark({ className = "size-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path
        d="M12 2.4c.7 5.1 3.4 7.9 8.6 8.6-5.2.7-7.9 3.5-8.6 8.6-.7-5.1-3.4-7.9-8.6-8.6 5.2-.7 7.9-3.5 8.6-8.6Z"
        fill="currentColor"
      />
      <path d="M19.4 16.4c.3 2 1.3 3 3.3 3.3-2 .3-3 1.3-3.3 3.3-.3-2-1.3-3-3.3-3.3 2-.3 3-1.3 3.3-3.3Z" fill="currentColor" opacity=".55" />
    </svg>
  );
}

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link href="/" className="inline-flex items-center gap-2.5 text-ink" aria-label="Twiggy Genie home">
      <span className="grid size-8 shrink-0 place-items-center rounded-full border-[1.5px] border-ink bg-marigold">
        <Spark className="size-[18px]" />
      </span>
      <span className="font-display text-[22px] font-semibold leading-none tracking-tight">
        twiggy<span className="ml-1 italic text-ink-soft">genie</span>
      </span>
      {!compact ? <span className="sr-only">Twiggy Genie</span> : null}
    </Link>
  );
}
