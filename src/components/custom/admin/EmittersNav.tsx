"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

/** Platform-wide runtime configuration: which emitters and which code generators this server offers to every tenant. */
export const EMITTER_SECTIONS = [
  { href: "/admin/emitters", label: "Emitters" },
  { href: "/admin/emitters/codegen", label: "Code generation" },
] as const;

/** Section tabs of Admin › Emitters; each section is its own URL so it can be linked and bookmarked. */
export function EmittersNav() {
  const pathname = usePathname();
  return (
    <nav aria-label="Emitter settings" className="flex flex-wrap gap-space-1 border-b border-border pb-space-2">
      {EMITTER_SECTIONS.map(({ href, label }) => {
        const active = pathname === href;
        return (
          <Link key={href} href={href} aria-current={active ? "page" : undefined}
            className={cn("rounded-md px-space-3 py-space-2 text-body-small transition-colors focus-visible:outline-2 focus-visible:outline-ring", active ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground")}>
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
