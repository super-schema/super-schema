"use client";

// The IAM roles the organization's PR check requires for changes to this product. Super Schema stores them and writes them to
// `.config/access.yaml` on every deployment PR; it never enforces them itself.
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { GENERIC_ACTION_ERROR } from "@/types/action-result";
import { updateProductAction } from "../product-actions";

export const NO_RESTRICTION_TEXT =
  "No restriction. Add IAM roles to require them on every pull request that changes this product. Your organization's PR check enforces them.";
export const GIT_MODE_TEXT = "In a Git-mode tenant, edit .config/access.yaml in the repository by pull request. Super Schema does not show it here yet.";

export function ProductAccessSection({ productId, roles: stored, gitMode }: { productId: string; roles: string[]; gitMode: boolean }) {
  const router = useRouter();
  const [roles, setRoles] = useState<string[]>(stored);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const dirty = roles.length !== stored.length || roles.some((r, i) => r !== stored[i]);

  function add() {
    const role = draft.trim();
    if (!role) return;
    if (roles.includes(role)) {
      setProblem("Already listed");
      return;
    }
    setRoles([...roles, role].sort());
    setDraft("");
    setProblem(null);
  }

  async function save() {
    setSaving(true);
    try {
      const result = await updateProductAction(productId, { requiredRoles: roles });
      if ("error" in result && result.error) {
        setProblem(result.error);
        toast.error(result.error);
        return;
      }
      toast.success("Required roles saved");
      router.refresh();
    } catch {
      setProblem(GENERIC_ACTION_ERROR);
      toast.error(GENERIC_ACTION_ERROR);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section data-testid="product-access" aria-labelledby="product-access-heading" className="space-y-space-3">
      <h2 id="product-access-heading" className="text-heading-small font-semibold">Required roles</h2>
      {roles.length === 0 ? (
        <p data-testid="product-access-empty" className="text-body-small text-muted-foreground">{NO_RESTRICTION_TEXT}</p>
      ) : (
        <ul className="flex flex-wrap gap-space-2">
          {roles.map((role) => (
            <li key={role} data-testid="product-access-chip" className="inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-body-small">
              {role}
              {!gitMode && (
                <button type="button" aria-label={`Remove ${role}`} onClick={() => setRoles(roles.filter((r) => r !== role))}>
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {gitMode ? (
        <p data-testid="product-access-git-note" className="text-body-small text-muted-foreground">{GIT_MODE_TEXT}</p>
      ) : (
        <>
          <div className="flex items-start gap-space-2">
            <Input
              data-testid="product-access-input"
              aria-label="IAM role"
              aria-invalid={problem ? true : undefined}
              placeholder="roles/payments.writer"
              value={draft}
              onChange={(e) => { setDraft(e.target.value); setProblem(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
            />
            <Button type="button" variant="outline" data-testid="product-access-add" onClick={add}>Add</Button>
          </div>
          {problem && <p role="alert" data-testid="product-access-problem" className="text-body-small text-destructive">{problem}</p>}
          <Button type="button" data-testid="product-access-save" disabled={!dirty || saving} onClick={save}>Save</Button>
        </>
      )}
    </section>
  );
}
