import { EmittersNav } from "@/components/custom/admin/EmittersNav";

/** Admin › Emitters: platform-wide runtime configuration — the emitter targets and the code generators every tenant may use. */
export default function EmittersLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-space-4">
      <header className="flex flex-col gap-space-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-heading-3 text-foreground">Emitters</h2>
          <p className="text-body-small text-muted-foreground">
            Platform-wide runtime configuration: which emitter targets and code generators this server offers to every tenant.
          </p>
        </div>
        <EmittersNav />
      </header>
      <div className="min-w-0">{children}</div>
    </div>
  );
}
