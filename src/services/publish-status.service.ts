// src/services/publish-status.service.ts
// The header's publish state (spec docs/superpowers/specs/2026-11-26-publish-is-deploy-design.md §Header): the default workflow, the
// next label, what each environment has, and a Git delivery still waiting for its PR. Never compiles: it runs on every load and save.
import { prisma } from "@/lib/db";
import { formatVersionLabel } from "@/lib/entity-versioning/version-math";
import { EnvironmentDetailsSchema, type DeliveryReceipt } from "@/lib/deployments/contracts";
import { isProductionEnvironment } from "@/lib/deployments/environments";
import { assetHref } from "@/lib/navigation/asset-href";
import { displayLabel, type EnvironmentVersion, type PendingDelivery, type PublishStatus, type PublishSubject } from "@/lib/publish/status";

import { resolveDefaultWorkflow } from "./deployments/default-workflow";
import { deliveredIsCurrent } from "./deployments/environment-deployments";
import { refreshSubjectPullRequests } from "./deployments/pr-confirmation";
import { planEventPublishLabel } from "./events/event-publish.service";

type VersionRow = { major: number; minor: number; patch: number; stage: "RELEASED" | "SNAPSHOT"; sequence: number; updatedAt: Date; releasedAt: Date | null };
const label = (v: VersionRow) => displayLabel(formatVersionLabel(v, v.stage));
const VERSION = { select: { major: true, minor: true, patch: true, stage: true, sequence: true, updatedAt: true, releasedAt: true } } as const;
/** The PR of a Git delivery receipt (`DeliveryReceipt`: `prNumber` and the PR's `url`). */
const prOf = (receipt: unknown) => {
  const r = (receipt ?? {}) as Pick<DeliveryReceipt, "prNumber" | "url">;
  return { prNumber: typeof r.prNumber === "number" ? r.prNumber : null, prUrl: typeof r.url === "string" ? r.url : null };
};

async function setupHrefFor(subject: PublishSubject): Promise<string> {
  const productId = subject.kind === "event" ? subject.productId : (await prisma.entity.findUnique({ where: { id: subject.id }, select: { productId: true } }))?.productId;
  if (!productId) return "/admin/tenant/workflows/default";
  const product = await prisma.product.findUnique({ where: { id: productId }, select: { slug: true, domain: { select: { slug: true } } } });
  return product ? assetHref({ kind: "product", domainSlug: product.domain.slug, productSlug: product.slug }, { query: { tab: "workflows" } }) : "/admin/tenant/workflows/default";
}

export async function getPublishStatus(subject: PublishSubject): Promise<PublishStatus> {
  const bySubject = subject.kind === "event" ? { eventSpecId: subject.id } : { entityId: subject.id };
  // A merge while no worker runs (local setups) shows on the next load.
  if (await prisma.deploymentRun.count({ where: { ...bySubject, method: "git", status: "SUCCEEDED", prState: { in: ["open", "abandoned"] } } })) await refreshSubjectPullRequests(subject);

  const [workflow, setupHref, owner] = await Promise.all([
    resolveDefaultWorkflow(prisma, subject), setupHrefFor(subject),
    subject.kind === "event"
      ? prisma.eventSpec.findUnique({ where: { id: subject.id }, select: { tenant: { select: { deploymentEnvironmentDetails: true } } } })
      : prisma.entity.findUnique({ where: { id: subject.id }, select: { tenant: { select: { deploymentEnvironmentDetails: true } } } }),
  ]);
  const details = EnvironmentDetailsSchema.safeParse(owner?.tenant.deploymentEnvironmentDetails ?? {});
  const planned = subject.kind === "event" ? await planEventPublishLabel(prisma, subject.id) : null;
  const latest: VersionRow | null = subject.kind === "event"
    ? await prisma.eventSpecVersion.findFirst({ where: { eventSpecId: subject.id }, orderBy: { sequence: "desc" }, ...VERSION })
    : await prisma.entityVersion.findFirst({ where: { entityId: subject.id }, orderBy: { sequence: "desc" }, ...VERSION });
  // The pending run is read BEFORE the environments: a delivery that commits between the two reads then shows as still pending (the
  // header keeps asking and sees it land), never as "nothing pending, not on the first environment", which would stop the header asking.
  let pending: PendingDelivery | null = null;
  if (workflow) {
    // The same runs Publish waits for (event-publish-deploy `inFlight`): queued or running, or a Git PR not merged yet.
    const open = await prisma.deploymentRun.findFirst({
      where: { ...bySubject, environment: workflow.environment, OR: [{ status: { in: ["QUEUED", "RUNNING"] } }, { method: "git", status: "SUCCEEDED", prState: "open" }] },
      orderBy: { createdAt: "desc" },
    });
    if (open) {
      const stage = open.status === "QUEUED" ? "queued" as const : open.status === "RUNNING" ? "running" as const : "pr" as const;
      pending = { runId: open.id, stage, label: displayLabel(open.artifactVersionLabel ?? String(open.artifactVersion)), ...prOf(open.receipt), checkedAt: open.prCheckedAt?.toISOString() ?? null, checkError: open.prCheckError };
    }
  }

  const rows = await prisma.environmentDeployment.findMany({
    where: bySubject,
    // Newest version first: `rowOf` takes the first row, the version at the head of the environment.
    orderBy: subject.kind === "event" ? { eventSpecVersion: { sequence: "desc" } } : { entityVersion: { sequence: "desc" } },
    select: { environment: true, source: true, recordedAt: true, eventSpecVersion: VERSION, entityVersion: VERSION, run: { select: { method: true, receipt: true, createdAt: true } } },
  });
  const rowOf = (env: string) => rows.find((r) => r.environment === env);
  const versionOf = (row: (typeof rows)[number]) => row.eventSpecVersion ?? row.entityVersion;
  const first = workflow ? rowOf(workflow.environment) : undefined;
  const firstVersion = first ? versionOf(first) : null;

  const environments: EnvironmentVersion[] = (workflow?.environments ?? []).map((environment) => {
    const row = rowOf(environment);
    const version = row ? versionOf(row) : null;
    const source = row ? (row.source === "MANUAL" ? "MANUAL" : "RUN") : null;
    return {
      environment, label: version ? label(version) : null, source,
      via: !row ? null : source === "MANUAL" ? "recorded" : row.run?.method === "git" ? "pr" : "registry",
      prNumber: row?.run?.method === "git" ? prOf(row.run.receipt).prNumber : null,
      at: row ? row.recordedAt.toISOString() : null, first: environment === workflow?.environment,
      production: isProductionEnvironment(environment, details.success ? details.data : undefined),
    };
  });

  const hasChanges = planned?.success ? planned.data.hasChanges : false;
  // A snapshot rewritten (or released) after its delivery is not on the first environment any more: Publish delivers it again.
  const latestOnFirst = !!latest && !!firstVersion && !!first && firstVersion.sequence === latest.sequence && deliveredIsCurrent(latest, first);
  // Re-delivering the latest version (no changes, not on the first environment) publishes that version's label.
  const nextLabel = planned?.success ? displayLabel(hasChanges || !latest ? planned.data.label : label(latest)) : latest ? label(latest) : null;
  return {
    workflow: workflow ? {
      id: workflow.id, name: workflow.name, environment: workflow.environment, method: workflow.method,
      ...(workflow.skippedProductDefault ? { note: `The product's default workflow “${workflow.skippedProductDefault}” does not deliver AsyncAPI, so the tenant default is used` } : {}),
    } : null,
    setupHref, nextLabel, hasChanges, latestOnFirst, firstLabel: firstVersion ? label(firstVersion) : null, environments, pending,
  };
}
