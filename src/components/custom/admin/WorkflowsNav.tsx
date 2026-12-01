"use client";

import { usePathname } from "next/navigation";
import GitBranch from "lucide-react/icons/git-branch";
import Layers from "lucide-react/icons/layers";
import Plug from "lucide-react/icons/plug";
import Route from "lucide-react/icons/route";
import Rocket from "lucide-react/icons/rocket";
import { TabsNav, TabsNavLink } from "@/components/ui/tabs";

export const WORKFLOW_SECTIONS = [
  { href: "/admin/tenant/workflows/environments", label: "Environments", description: "Promotion order, descriptions and Git branches", icon: Layers },
  { href: "/admin/tenant/workflows/connections", label: "Connections", description: "Git repositories, APIs and schema registries", icon: Plug },
  { href: "/admin/tenant/workflows/default", label: "Default workflow", description: "Where publishing delivers enterprise schemas and products without a default", icon: Rocket },
  { href: "/admin/tenant/workflows/targets", label: "Target routing", description: "Which delivery methods each target may use", icon: Route },
  { href: "/admin/tenant/workflows/gitops", label: "GitOps", description: "Git-backed storage and product promotion", icon: GitBranch },
] as const;

/** Admin › Tenant › Workflows sub-pages (L3, the vertical rail); each is its own URL so it can be linked and bookmarked. */
export function WorkflowsNav() {
  const pathname = usePathname();
  return (
    <TabsNav variant="rail" aria-label="Workflow settings">
      {WORKFLOW_SECTIONS.map((s) => {
        const Icon = s.icon;
        return (
          <TabsNavLink key={s.href} href={s.href} active={pathname.startsWith(s.href)} title={s.description}
            data-testid={`workflows-nav-${s.href.split("/").pop()}`}>
            <Icon aria-hidden="true" />
            {s.label}
          </TabsNavLink>
        );
      })}
    </TabsNav>
  );
}
