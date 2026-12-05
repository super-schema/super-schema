import Link from "next/link";
import { AiBench } from "@/components/custom/admin/AiBench";

/**
 * Admin Panel — AI benchmark.
 * Try phrases against the on-device editing engine and score strategies against the golden set. Guarded by the admin layout like /admin/ai.
 */
export default function AdminAiBenchPage() {
  return (
    <div className="space-y-space-4">
      <div>
        <h2 className="text-heading-3 text-foreground">AI benchmark</h2>
        <p className="text-body-small text-muted-foreground">
          Needs desktop Chrome with on-device AI. Nothing typed here leaves the browser. <Link href="/admin/ai" className="text-foreground underline">Back to AI settings</Link>
        </p>
      </div>
      <AiBench />
    </div>
  );
}
