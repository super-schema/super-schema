"use client";

import { useState } from "react";
import { LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { GitProfileFields, StorageChoice, TextField } from "@/components/custom/tenant-storage/TenantStorageSettings";
import type { TenantGitProfile } from "@/lib/gitops/tenant-storage-contracts";
import type { NewTenantOptions } from "@/services/tenant-storage.service";
import { createTenantStorageAction } from "@/app/(dashboard)/admin/settings/storage/actions";

type Mode = "database" | "git";

/**
 * Create a tenant (a platform administrator's task): its name, description, content backend and first domain and product. The creator
 * becomes the new tenant's administrator and it becomes the active tenant (`onboardTenant`).
 */
export function NewTenantDialog({
  options,
  open,
  onOpenChange,
  onCreated,
}: {
  options: NewTenantOptions;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The tenant was created and is now the active tenant. */
  onCreated: (tenantId: string) => void | Promise<void>;
}) {
  const [name, setName] = useState(""),
    [description, setDescription] = useState(""),
    [mode, setMode] = useState<Mode>("database");
  const [domainName, setDomainName] = useState("General"),
    [productName, setProductName] = useState("Workspace");
  const [profile, setProfile] = useState<TenantGitProfile>({
    binding: {
      repositoryUrl: "",
      installationId: "",
      branch: options.defaults.branch,
      basePath: options.defaults.basePath,
      enabled: true,
    },
    owners: [],
    stages: options.defaults.stages,
  });
  const [rootEdited, setRootEdited] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string>();
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!busy) onOpenChange(value);
      }}
    >
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl"
        showCloseButton={!busy}
      >
        <DialogHeader>
          <DialogTitle>New tenant</DialogTitle>
          <DialogDescription>
            Give this workspace its own content backend and access boundary.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setError(undefined);
            try {
              const result = await createTenantStorageAction({
                name,
                description,
                storage: mode,
                domainName,
                productName,
                ...(mode === "git" ? { git: profile } : {}),
              });
              if (result.error || !result.data) {
                setError(result.error ?? "Could not create the tenant. Retry tenant setup.");
                return;
              }
              if (result.data.notice) toast.message(result.data.notice);
              else toast.success("Tenant created");
              await onCreated(result.data!.tenantId);
              onOpenChange(false);
            } catch {
              setError("Could not reach the server. Retry tenant setup.");
            } finally {
              setBusy(false);
            }
          }}
        >
          <fieldset disabled={busy} className="flex min-w-0 flex-col gap-5">
            <TextField
              label="Tenant name"
              value={name}
              required
              maxLength={100}
              placeholder="Schema workspace"
              onChange={(e) => {
                setName(e.target.value);
                if (!rootEdited) {
                  const slug = e.target.value
                    .toLowerCase()
                    .replace(/[^a-z0-9]+/g, "-")
                    .replace(/^-|-$/g, "");
                  setProfile((old) => ({
                    ...old,
                    binding: {
                      ...old.binding,
                      basePath: `superschema${slug ? `/${slug}` : ""}`,
                    },
                  }));
                }
              }}
            />
            <TextField
              label="Description"
              value={description}
              maxLength={2000}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What belongs in this tenant?"
            />
            <StorageChoice
              value={mode}
              onChange={setMode}
              database={options.database}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <TextField
                label="Initial domain"
                value={domainName}
                onChange={(e) => setDomainName(e.target.value)}
                required
              />
              <TextField
                label="Initial product"
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
                required
              />
            </div>
            {mode === "git" && (
              <div className="flex min-w-0 flex-col gap-4 border-t pt-4">
                {!options.appConfigured && (
                  <p className="rounded-lg bg-muted p-3 text-sm">
                    Configure the shared GitHub App on the Storage page before
                    creating a Git-backed tenant.
                  </p>
                )}
                <GitProfileFields
                  value={profile}
                  onChange={(next) => {
                    if (next.binding.basePath !== profile.binding.basePath)
                      setRootEdited(true);
                    setProfile(next);
                  }}
                />
                <p className="text-xs leading-5 text-muted-foreground">
                  We verify repository access before creating the tenant. You
                  can then connect your GitHub account, review the initial
                  import PR and index the merged contracts.
                </p>
              </div>
            )}
          </fieldset>
          {error && <FieldError className="my-4">{error}</FieldError>}
          <DialogFooter className="mt-5">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={busy || (mode === "git" && !options.appConfigured)}
            >
              {busy && (
                <LoaderCircle
                  className="animate-spin"
                  data-icon="inline-start"
                />
              )}
              Create tenant
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
