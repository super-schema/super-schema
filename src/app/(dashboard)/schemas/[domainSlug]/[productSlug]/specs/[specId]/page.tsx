import { redirect } from "next/navigation";
import { assetHref } from "@/lib/navigation/asset-href";

/**
 * The old Event Spec URL. Events are addressed by their URL name now (`<product>/events/<slug>`), which an old spec id does not give, so it
 * lands on the product's Events list, like the old message and channel URLs.
 */
export default async function EventSpecRedirect({ params }: { params: Promise<{ domainSlug: string; productSlug: string; specId: string }> }) {
  const { domainSlug, productSlug } = await params;
  redirect(assetHref({ kind: "events", domainSlug, productSlug }));
}
