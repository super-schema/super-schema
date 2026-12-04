import { prisma } from "@/lib/db";
import { builtinsAnd, tenantFirst } from "@/lib/taxonomy-scope";
import { withAudit } from "@/lib/audit";
import { ok, err } from "@/types/result";
import type { Result } from "@/types/result";
import type { Product, ProductTier } from "@/generated/prisma/client";
import type { ServiceContext } from "@/types/service-context";
import { generateSlug, isReservedProductRouteSlug } from "@/lib/slug";
import { combineBlockers, EVENTS_ASSET_COUNT_SELECT, productDeleteBlocker } from "@/lib/product-deletion";
import { eventsInUseError, findCrossProductEventRefs, type EventReferrer } from "@/services/events/event-guards";
import { guardRead } from "@/services/events/service-guards";
import { normalizeProductContacts } from "@/lib/product-contacts";
import type { ProductContactsInput } from "@/lib/product-contacts";
import type { CompatibilityMode } from "@/lib/compatibility/types";
import { compatibilityModeInput } from "@/services/compatibility-policy.service";
import { normalizeRoles } from "@/lib/gitops/product-access";
import { GitOpsError } from "@/lib/gitops/contracts";
import { GITOPS_AUTHORING_MESSAGE, isTenantGitWriteError } from "@/lib/gitops/tenant-mode";

export interface ProductListItem {
  id: string;
  name: string;
  slug: string;
  description: string;
  ownerTeam: string | null;
  isSystem: boolean;
  tier: {
    id: string;
    name: string;
    displayColor: string;
    bgColor: string;
    textColor: string;
  } | null;
  entityCount: number;
  updatedAt: Date;
}

/**
 * `engineeringLead` / `manager` / `teamEmails` are mailbox text (`jane@acme.com` or `Jane Doe <jane@acme.com>`); the service
 * validates them (VALIDATION_ERROR with `details.fieldErrors`) and saves the canonical form. See `@/lib/product-contacts`.
 */
export interface CreateProductInput extends ProductContactsInput {
  domainId: string;
  name: string;
  description?: string;
  tierId?: string | null;
  ownerTeam?: string | null;
}

export interface UpdateProductInput extends ProductContactsInput {
  name?: string;
  description?: string;
  tierId?: string | null;
  ownerTeam?: string | null;
  /** The product's schema compatibility mode; `null` inherits from the domain. Left out, the stored mode is kept. */
  compatibilityMode?: CompatibilityMode | null;
  /** IAM roles the organization's PR check requires for changes to the product; `[]` removes the restriction. */
  requiredRoles?: string[];
}

export async function getProductTiers(
  ctx: ServiceContext
): Promise<Result<ProductTier[]>> {
  // Built-ins plus this tenant's own tiers (Git governance), the tenant's winning by name.
  const tiers = await ctx.prisma.productTier.findMany({
    where: builtinsAnd(ctx.tenantId),
    orderBy: { sortOrder: "asc" },
  });
  return ok(tenantFirst(tiers));
}

export async function getProductsByDomain(
  domainId: string,
  ctx: ServiceContext
): Promise<Result<ProductListItem[]>> {
  const products = await ctx.prisma.product.findMany({
    where: { domainId },
    orderBy: [{ isSystem: "desc" }, { name: "asc" }],
    include: {
      tier: true,
      _count: { select: { entities: true } },
    },
  });

  return ok(products.map(toListItem));
}

function toListItem(p: {
  id: string;
  name: string;
  slug: string;
  description: string;
  ownerTeam: string | null;
  isSystem: boolean;
  updatedAt: Date;
  tier: ProductTier | null;
  _count: { entities: number };
}): ProductListItem {
  return {
    id: p.id,
    name: p.name,
    slug: p.slug,
    description: p.description,
    ownerTeam: p.ownerTeam,
    isSystem: p.isSystem,
    tier: p.tier
      ? {
          id: p.tier.id,
          name: p.tier.name,
          displayColor: p.tier.displayColor,
          bgColor: p.tier.bgColor,
          textColor: p.tier.textColor,
        }
      : null,
    entityCount: p._count.entities,
    updatedAt: p.updatedAt,
  };
}

export async function createProduct(
  input: CreateProductInput,
  ctx: ServiceContext
): Promise<Result<Product>> {
  const name = input.name?.trim();
  if (!name) {
    return err({
      code: "VALIDATION_ERROR",
      message: "Product name is required",
      suggestedFix: "Enter a product name.",
    });
  }
  if (name.length > 64) {
    return err({
      code: "VALIDATION_ERROR",
      message: "Product name must be 64 characters or less",
    });
  }

  const slug = generateSlug(name);
  if (slug === "") {
    return err({
      code: "VALIDATION_ERROR",
      message: "Product name must contain at least one letter or digit",
      suggestedFix: "Use a name with letters or digits.",
    });
  }
  if (isReservedProductRouteSlug(slug)) {
    return err({
      code: "VALIDATION_ERROR",
      message: `"${slug}" is reserved for a domain-level utility page.`,
      suggestedFix: "Choose a different product name.",
    });
  }

  const contacts = normalizeProductContacts(input);
  if (!contacts.success) return contacts;

  try {
    const product = await withAudit({
      action: "CREATE",
      entityType: "Product",
      entityId: "pending",
      userId: ctx.userId,
      fn: async () =>
        prisma.product.create({
          data: {
            domainId: input.domainId,
            name,
            slug,
            description: input.description ?? "",
            tierId: input.tierId ?? null,
            ownerTeam: input.ownerTeam ?? null,
            engineeringLead: contacts.data.engineeringLead ?? null,
            manager: contacts.data.manager ?? null,
            teamEmails: contacts.data.teamEmails ?? [],
          },
        }),
    });
    return ok(product);
  } catch (e: unknown) {
    if (e instanceof Error && e.message.includes("Unique constraint")) {
      return err({
        code: "DUPLICATE",
        message: `A product named "${name}" already exists in this domain`,
        suggestedFix: "Choose a different product name.",
      });
    }
    throw e;
  }
}

export async function updateProduct(
  id: string,
  input: UpdateProductInput,
  ctx: ServiceContext
): Promise<Result<Product>> {
  const existing = await ctx.prisma.product.findUnique({ where: { id } });
  if (!existing) {
    return err({ code: "NOT_FOUND", message: `Product "${id}" not found` });
  }

  const data: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) {
      return err({ code: "VALIDATION_ERROR", message: "Product name is required" });
    }
    // The URL name follows a rename only: a stored slug is not re-derived from the same name (the slug rules may have changed since it was made).
    if (name !== existing.name) {
      const slug = generateSlug(name);
      if (slug === "") {
        return err({
          code: "VALIDATION_ERROR",
          message: "Product name must contain at least one letter or digit",
          suggestedFix: "Use a name with letters or digits.",
        });
      }
      if (isReservedProductRouteSlug(slug)) {
        return err({
          code: "VALIDATION_ERROR",
          message: `"${slug}" is reserved for a domain-level utility page.`,
          suggestedFix: "Choose a different product name.",
        });
      }
      data.slug = slug;
    }
    data.name = name;
  }
  if (input.description !== undefined) data.description = input.description;
  if (input.tierId !== undefined) data.tierId = input.tierId;
  if (input.ownerTeam !== undefined) data.ownerTeam = input.ownerTeam;

  const contacts = normalizeProductContacts(input);
  if (!contacts.success) return contacts;
  Object.assign(data, contacts.data);

  if (input.compatibilityMode !== undefined) {
    const mode = compatibilityModeInput(input.compatibilityMode);
    if (!mode.success) return mode;
    data.compatibilityMode = mode.data;
  }

  if (input.requiredRoles !== undefined) {
    try {
      data.requiredRoles = normalizeRoles(input.requiredRoles);
    } catch (e) {
      if (e instanceof GitOpsError) return err({ code: "VALIDATION_ERROR", message: e.message });
      throw e;
    }
  }

  try {
    const product = await withAudit({
      action: "UPDATE",
      entityType: "Product",
      entityId: id,
      userId: ctx.userId,
      fn: async () => prisma.product.update({ where: { id }, data }),
    });
    return ok(product);
  } catch (e: unknown) {
    if (e instanceof Error && e.message.includes("Unique constraint")) {
      return err({
        code: "DUPLICATE",
        message: "A product with that name already exists in this domain",
      });
    }
    // A Git-stored tenant keeps products in Git: the write is refused and the user is told where to go instead.
    if (isTenantGitWriteError(e)) return err({ code: "GITOPS_AUTHORING_REQUIRED", message: GITOPS_AUTHORING_MESSAGE });
    throw e;
  }
}

export async function deleteProduct(
  id: string,
  ctx: ServiceContext
): Promise<Result<{ id: string }>> {
  const existing = await ctx.prisma.product.findUnique({
    where: { id },
    include: {
      domain: { select: { tenantId: true } },
      _count: {
        select: {
          entities: true,
          sharedEnums: true,
          customScalars: true,
          unionTypes: true,
          services: true,
          ...EVENTS_ASSET_COUNT_SELECT,
        },
      },
    },
  });
  if (!existing) {
    return err({ code: "NOT_FOUND", message: `Product "${id}" not found` });
  }
  if (existing.isSystem) {
    return err({
      code: "VALIDATION_ERROR",
      message: "System products cannot be deleted",
    });
  }
  // Entities, product-level Data Types / APIs and events all cascade with the product (FK ON DELETE CASCADE), so any of
  // them blocks the delete. Events of OTHER products that reference a published version of one of this product's events
  // (edges, no FK; the published versions are immutable) are reported in the same message. A product that owns no event
  // has no version to reference, so the lookup is skipped; a failing read is a DB_ERROR Result.
  const eventRefs =
    existing._count.eventSpecs === 0
      ? ok<EventReferrer[]>([])
      : await guardRead(async () => ok(await findCrossProductEventRefs(ctx.prisma, { kind: "product", productId: id, tenantId: existing.domain.tenantId })));
  if (!eventRefs.success) return eventRefs;
  const eventsBlocked = eventsInUseError("Product", existing.name, eventRefs.data);
  const contentBlocker = combineBlockers([productDeleteBlocker(existing._count)]);
  const blocker = combineBlockers([contentBlocker, eventsBlocked?.message]);
  if (blocker) {
    return err({
      // The long-standing blockers keep their code. Event references can only exist when the product owns events, and events are
      // content the delete would cascade, so `contentBlocker` is always set then and the answer is VALIDATION_ERROR; the IN_USE arm
      // is a safety net for a reference list that arrives without any content (it names the events through `details.events`).
      code: contentBlocker ? "VALIDATION_ERROR" : "IN_USE",
      message: blocker,
      ...(eventsBlocked && { details: { events: eventsBlocked.details } }),
      suggestedFix: "Remove or move the product's entities, Data Types, APIs and events, then delete the product.",
    });
  }

  await withAudit({
    action: "DELETE",
    entityType: "Product",
    entityId: id,
    userId: ctx.userId,
    fn: async () => prisma.product.delete({ where: { id } }),
  });
  return ok({ id });
}
