"use client";

import { usePathname } from "next/navigation";
import { TabsNav, TabsNavLink } from "@/components/ui/tabs";

/** Platform-wide runtime configuration: which target schema generators (emitters) and code generators this server offers to every tenant. */
export const EMITTER_SECTIONS = [
  { href: "/admin/emitters", label: "Target Schema generator" },
  { href: "/admin/emitters/codegen", label: "Code generators" },
] as const;

/** Section tabs (L2) of Admin › Code Generation; each section is its own URL so it can be linked and bookmarked. */
export function EmittersNav() {
  const pathname = usePathname();
  return (
    <TabsNav variant="line" aria-label="Code generation settings">
      {EMITTER_SECTIONS.map(({ href, label }) => (
        <TabsNavLink key={href} href={href} active={pathname === href}>{label}</TabsNavLink>
      ))}
    </TabsNav>
  );
}
