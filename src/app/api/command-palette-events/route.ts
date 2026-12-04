import { prisma } from "@/lib/db";
import { eventTitle } from "@/lib/events/identifier";
import { NextResponse } from "next/server";
import { APP_ERRORS, withApiAuth } from "@/lib/access/api";

/**
 * The events the command palette offers: every event of the tenant being viewed that the caller's roles let them read (`event.read`: a
 * tenant-wide role reads them all, a domain- or product-scoped role only the events under its domains and products, in the query). An event
 * page lives under its product (`<domain>/<product>/events/<slug>`), so an event with no product has no page to open and is left out.
 *
 * Not capped: the explorer tree only counts events, so this list is the palette's only way to find one by name.
 * A session only, like the other palette routes. A user with no role in the tenant is told 404, one whose roles reach no event 403.
 */
export const GET = withApiAuth(
  "event.read",
  async (_request, api) => {
    try {
      const tenantId = api.tenantId as string; // content action: `withApiAuth` always resolves it
      const scopes = api.scopes;
      const readable = !scopes || scopes.all ? {} : { OR: [{ domainId: { in: scopes.domainIds } }, { productId: { in: scopes.productIds } }] };
      const events = await prisma.eventSpec.findMany({
        where: { tenantId, productId: { not: null }, ...readable },
        select: {
          id: true,
          name: true,
          slug: true,
          status: true,
          domain: { select: { name: true, slug: true } },
          product: { select: { slug: true } },
        },
        orderBy: { name: "asc" },
      });

      // The title people read is the document's `info.title`: read alone in SQL, not with the whole document of every event.
      const ids = events.map((e) => e.id);
      const titled = ids.length === 0 ? [] : await prisma.$queryRaw<{ id: string; title: string | null }[]>`
        SELECT "id", "document" #>> '{info,title}' AS "title" FROM "event_specs" WHERE "id" = ANY(${ids})`;
      const titleOf = new Map(titled.map((t) => [t.id, t.title]));
      return NextResponse.json(
        events.flatMap((e) =>
          e.domain && e.product
            ? [{ id: e.id, name: e.name, title: eventTitle(titleOf.get(e.id), e.name), slug: e.slug, status: e.status, domainName: e.domain.name, domainSlug: e.domain.slug, productSlug: e.product.slug }]
            : []
        )
      );
    } catch {
      return NextResponse.json({ error: "Failed to fetch events" }, { status: 500 });
    }
  },
  { respond: APP_ERRORS, allowApiKey: false }
);
