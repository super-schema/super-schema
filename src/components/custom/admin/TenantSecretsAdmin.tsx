"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { deleteTenantSecretAction, setTenantSecretAction } from "@/app/(dashboard)/admin/tenant/secrets/actions";

type Row = { name: string; updatedAt: string; usedBy: string[] };
const NAME = /^[a-z0-9][a-z0-9-]{0,99}$/;

/** The tenant's secrets: name, what uses it, when it changed. Values are write-only: there is no way to read one back. */
export function TenantSecretsAdmin({ secrets }: { secrets: Row[] }) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  // `name` is null while the dialog is closed; "" while adding a new secret.
  const [name, setName] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const close = () => { setName(null); setValue(""); setError(null); };
  const open = (next: string, isNew: boolean) => { setName(next); setAdding(isNew); setValue(""); setError(null); };

  async function run(action: () => Promise<{ error?: string } | { success: true }>, done: string) {
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      if ("error" in result) { setError(result.error ?? "Could not change the secret. Try again."); return false; }
      toast.success(done);
      router.refresh();
      return true;
    } catch {
      setError("Could not change the secret. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (name === null) return;
    if (await run(() => setTenantSecretAction(name, value), "Secret saved")) close();
  }

  async function remove(row: Row) {
    const used = row.usedBy.length ? ` It is used by ${row.usedBy.join(", ")}, which will fail until a secret with this name is set again.` : "";
    if (!(await confirm({ title: `Delete the secret "${row.name}"?`, description: `This cannot be undone.${used}`, confirmLabel: "Delete", destructive: true }))) return;
    await run(() => deleteTenantSecretAction(row.name), "Secret deleted");
  }

  return (
    <section className="flex flex-col gap-6" aria-labelledby="tenant-secrets-heading" data-testid="tenant-secrets">
      <header className="flex items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="tenant-secrets-heading" className="text-heading-3 text-foreground">Secrets</h2>
          <p className="text-body-small text-muted-foreground">
            Connections and webhooks in Git configuration refer to a secret by name. The value is stored encrypted here, never in Git, and cannot be read back.
          </p>
        </div>
        <Button onClick={() => open("", true)}>Add secret</Button>
      </header>
      {secrets.length === 0 ? (
        <p className="text-body-small text-muted-foreground">No secrets yet.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Used by</TableHead>
              <TableHead>Updated</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {secrets.map((row) => (
              <TableRow key={row.name}>
                <TableCell className="font-mono">{row.name}</TableCell>
                <TableCell>{row.usedBy.length ? row.usedBy.join(", ") : "Nothing"}</TableCell>
                <TableCell>{new Date(row.updatedAt).toLocaleString()}</TableCell>
                <TableCell className="text-right">
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => open(row.name, false)}>Set value</Button>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => void remove(row)}>Delete</Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <Dialog open={name !== null} onOpenChange={(next) => { if (!next && !busy) close(); }}>
        <DialogContent className="sm:max-w-md" data-testid="tenant-secret-dialog">
          <DialogHeader>
            <DialogTitle>{adding ? "Add secret" : `Set value for "${name}"`}</DialogTitle>
            <DialogDescription>The value replaces any earlier one and is not shown again.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-4">
            {adding && (
              <Field>
                <FieldLabel htmlFor="secret-name">Name</FieldLabel>
                <Input id="secret-name" value={name ?? ""} maxLength={100} disabled={busy} className="font-mono" onChange={(e) => setName(e.currentTarget.value)} />
                <FieldDescription>Lowercase letters, digits and hyphens, such as github-token.</FieldDescription>
              </Field>
            )}
            <Field>
              <FieldLabel htmlFor="secret-value">Value</FieldLabel>
              <Input id="secret-value" type="password" autoComplete="off" value={value} disabled={busy} onChange={(e) => setValue(e.currentTarget.value)} />
              <FieldDescription>For a connection, the credentials JSON, for example {`{"authType":"bearer","token":"…"}`}. For a webhook, the signing secret.</FieldDescription>
            </Field>
            {error && <FieldError>{error}</FieldError>}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={close}>Cancel</Button>
            <Button disabled={busy || value === "" || (adding && !NAME.test(name ?? ""))} onClick={() => void save()}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </section>
  );
}
