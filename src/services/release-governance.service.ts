/**
 * The MAJOR release gate (gap report G8): when the owner's policy requires approval for MAJOR releases (`requireMajorApproval`, see
 * src/lib/compatibility/policy.ts), promoting a MAJOR snapshot of an entity or an event needs an APPROVED governance request for that snapshot.
 *
 * The request is about one snapshot row: `versionId` is its sequence, which a re-save keeps, and only requests created since the snapshot was last
 * saved count (`publishedAt`), so a save after an approval asks again: the approval covered the content it was given for.
 *
 * Inside the promote transaction, after everything else the promote checks, `releaseApproval` reads the gate under the row lock. An approval
 * counts and is recorded on the released row (`governanceRequestId`). When there is none, the transaction is rolled back before anything is
 * written, and `openReleaseRequestFor` (outside the transaction) opens the PENDING request, so a refused promote never leaves a request behind
 * for a snapshot that could not have been released anyway.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { entityPolicy, eventPolicy } from "@/services/compatibility-policy.service";
import { openReleaseRequest, type GovernanceSubject } from "@/services/governance.service";
import { findPinnedDependents, type PinnedDependent } from "@/services/schema-dependents.service";
import { formatVersionLabel } from "@/lib/entity-versioning/version-math";
import type { ImpactReport } from "@/types/schemas/governance";
import { err, type Result, type ServiceError } from "@/types/result";

type Db = PrismaClient | Prisma.TransactionClient;

/** The snapshot being released, as the gate reads it. `publishedAt` is when it was last saved. */
export interface ReleaseSnapshot {
  id: string;
  sequence: number;
  major: number;
  minor: number;
  patch: number;
  changeKind: string;
  publishedAt: Date;
}

/** What a promote needs to open a request for a snapshot that has none (read inside the promote transaction, used after it). */
export interface ReleaseCandidate {
  subject: GovernanceSubject;
  /** The entity's or event's name, for the request and its impact report. */
  name: string;
  tenantId: string;
  domainId: string | null;
  snapshot: ReleaseSnapshot;
  /** The bump reasons: why this is MAJOR. */
  reasons: string[];
  requestedBy: string;
}

export type ReleaseGate =
  | { state: "NOT_REQUIRED" }
  | { state: "APPROVED"; requestId: string }
  | { state: "PENDING"; requestId: string }
  | { state: "REJECTED"; requestId: string }
  | { state: "MISSING" };

/** Where the gate stands for this snapshot now. A read: it creates nothing. */
export async function releaseGate(db: Db, subject: GovernanceSubject, snapshot: ReleaseSnapshot): Promise<ReleaseGate> {
  if (snapshot.changeKind !== "MAJOR") return { state: "NOT_REQUIRED" };
  const policy = subject.kind === "EVENT" ? await eventPolicy(db, subject.id) : await entityPolicy(db, subject.id);
  if (!policy?.requireMajorApproval) return { state: "NOT_REQUIRED" };

  const rows = await db.governanceRequest.findMany({
    where: { subjectKind: subject.kind, entityId: subject.id, versionId: String(snapshot.sequence), createdAt: { gte: snapshot.publishedAt } },
    orderBy: { createdAt: "desc" },
    select: { id: true, status: true },
  });
  const approved = rows.find((r) => r.status === "APPROVED" || r.status === "AUTO_APPROVED");
  if (approved) return { state: "APPROVED", requestId: approved.id };
  const pending = rows.find((r) => r.status === "PENDING");
  if (pending) return { state: "PENDING", requestId: pending.id };
  const rejected = rows.find((r) => r.status === "REJECTED");
  if (rejected) return { state: "REJECTED", requestId: rejected.id };
  return { state: "MISSING" };
}

/** The verdict inside the promote transaction: the release may be written (with the approval it rests on), refused, or needs a request opened. */
export type ReleaseApproval =
  | { kind: "OK"; requestId: string | null }
  | { kind: "REFUSED"; error: ServiceError }
  | { kind: "NEEDS_REQUEST" };

export async function releaseApproval(db: Db, candidate: Pick<ReleaseCandidate, "subject" | "snapshot" | "name">): Promise<ReleaseApproval> {
  const gate = await releaseGate(db, candidate.subject, candidate.snapshot);
  if (gate.state === "NOT_REQUIRED") return { kind: "OK", requestId: null };
  if (gate.state === "APPROVED") return { kind: "OK", requestId: gate.requestId };
  if (gate.state === "MISSING") return { kind: "NEEDS_REQUEST" };
  return { kind: "REFUSED", error: refusal(gate.state, gate.requestId, labelOf(candidate), false) };
}

const labelOf = (candidate: Pick<ReleaseCandidate, "name" | "snapshot">): string =>
  `${candidate.name} v${formatVersionLabel(candidate.snapshot, "SNAPSHOT")}`;

/** What a refusal says. `created` says whether the request was opened by this promote (the caller then tells the stewards). */
function refusal(state: "PENDING" | "REJECTED", requestId: string, label: string, created: boolean): ServiceError {
  if (state === "REJECTED") {
    return {
      code: "GOVERNANCE_REJECTED",
      message: `The governance request ${requestId} for ${label} was rejected, so it cannot be released.`,
      details: { requestId, created: false },
      suggestedFix: "Change the snapshot and save it again to ask for a new approval.",
    };
  }
  return {
    code: "GOVERNANCE_REQUIRED",
    message: `${label} is a MAJOR release and needs an approved governance request (request ${requestId}, waiting for a steward).`,
    details: { requestId, created },
    suggestedFix: "Ask a steward to approve the request, then promote again.",
  };
}

/**
 * Outside the promote transaction, for a candidate the transaction found without a request: opens the PENDING request and refuses with it. When
 * the state moved meanwhile (an approval or a rejection landed) that verdict is answered instead, retryable where it is an approval.
 */
export async function openReleaseRequestFor(db: Db, candidate: ReleaseCandidate): Promise<Result<never>> {
  const gate = await releaseGate(db, candidate.subject, candidate.snapshot);
  if (gate.state === "APPROVED") {
    return err({ code: "CONFLICT", message: `The governance request for ${labelOf(candidate)} was just approved.`, suggestedFix: "Promote again." });
  }
  if (gate.state === "REJECTED" || gate.state === "PENDING") {
    return err(refusal(gate.state, gate.requestId, labelOf(candidate), false));
  }
  if (gate.state === "NOT_REQUIRED") {
    return err({ code: "CONFLICT", message: `The release of ${labelOf(candidate)} changed meanwhile.`, suggestedFix: "Promote again." });
  }

  const dependents = await findPinnedDependents(db, { kind: candidate.subject.kind, id: candidate.subject.id, tenantId: candidate.tenantId });
  const severity = dependents.length > 0 ? "critical" : "high";
  const request = await openReleaseRequest({
    subject: candidate.subject,
    subjectName: candidate.name,
    domainId: candidate.domainId,
    versionSequence: candidate.snapshot.sequence,
    severity,
    impactReport: await impactReportOf(db, candidate, severity, dependents),
    requestedBy: candidate.requestedBy,
  });
  return err(refusal("PENDING", request.id, labelOf(candidate), true));
}

/** The impact report a MAJOR request carries: the bump reasons and the pinned dependents (the owners' e-mail addresses are for the stewards only). */
async function impactReportOf(db: Db, candidate: ReleaseCandidate, severity: "high" | "critical", dependents: PinnedDependent[]): Promise<ImpactReport> {
  const reasons = candidate.reasons.length > 0 ? candidate.reasons : ["breaking change"];
  const version = formatVersionLabel(candidate.snapshot, "SNAPSHOT");
  const ownerIds = [...new Set(dependents.flatMap((d) => (d.ownerId ? [d.ownerId] : [])))];
  const owners = ownerIds.length > 0 ? await db.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, email: true } }) : [];
  const emailOf = new Map(owners.map((o) => [o.id, o.email]));
  return {
    summary: `MAJOR release of ${candidate.name} v${version}: ${reasons.join("; ")}`,
    changeClassification: { changeType: "breaking", severity, reasons, perTarget: [] },
    perTarget: [],
    affectedConsumers: dependents.map((d) => ({
      entityName: d.name,
      fieldName: "",
      relationship: `${d.role.toLowerCase()} pin on v${d.pinnedVersion}`,
      ownerEmail: (d.ownerId && emailOf.get(d.ownerId)) || "",
    })),
    migrationArtifactsSummary: { bigquery: "", avro: "", openapi: "" },
  };
}
