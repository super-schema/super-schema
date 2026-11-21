"use server";

import { revalidatePath } from "next/cache";
import { contextOf, failureOf, guardSubject, unexpectedFailure } from "@/lib/action-context";
import { compareEntityVersions, listEntityVersions, previewPublish, promoteEntityVersion, publishEntity } from "@/services/entity-version.service";
import { setVersionDeprecation } from "@/services/version-lifecycle.service";
import { needsReferenceOf, type PublishAnalysis, type PublishBlocker, type PublishNeedsReference } from "@/lib/entity-versioning/publish-plan";
import { isBumpKind, MAX_CHANGE_SUMMARY, type EntityVersionComparison, type EntityVersionSummary, type PublishInput } from "@/lib/entity-versioning/types";
import { runAfterResponse } from "@/lib/after-response";
import { notifyReleaseApprovalRequested, notifyVersionReleased } from "@/services/notification.triggers";

/**
 * Every action here addresses an entity by a bare id from the client and the services trust it, so the guard comes first
 * (`guardSubject`): the entity must be in the caller's ACTIVE tenant and the caller's role must cover it for the action (`entity.read` to
 * list and preview, `entity.publish` to publish), else the same NOT_FOUND as a missing entity or a generic FORBIDDEN, before anything is read,
 * previewed or published. An unexpected throw is logged and answered generically; a service failure with an opaque code (`DB_ERROR` /
 * `INTERNAL_ERROR`) loses its raw text (`failureOf`).
 */
export async function getPublishPreviewAction(
  entityId: string
): Promise<{ success: true; preview: PublishAnalysis } | { error: string; code?: string }> {
  try {
    const access = await guardSubject("entity.read", { kind: "entity", id: entityId }, { label: "Entity" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    const res = await previewPublish(entityId, contextOf(access.principal));
    if (!res.success) return { ...failureOf(res.error, "getPublishPreviewAction") };
    return { success: true, preview: res.data };
  } catch (e: unknown) {
    return { ...unexpectedFailure("getPublishPreviewAction", e) };
  }
}

export async function publishEntityAction(
  entityId: string,
  input: PublishInput
): Promise<{ success: true; version: EntityVersionSummary } | { error: string; code?: string; needsReference?: PublishNeedsReference }> {
  const raw: Partial<PublishInput> = typeof input === "object" && input !== null ? input : {};
  if (raw.bump !== undefined && !isBumpKind(raw.bump)) {
    return { error: "bump must be MAJOR, MINOR or PATCH", code: "VALIDATION_ERROR" };
  }
  if (
    raw.changeSummary !== undefined &&
    (typeof raw.changeSummary !== "string" || raw.changeSummary.length > MAX_CHANGE_SUMMARY)
  ) {
    return { error: `Change summary must be at most ${MAX_CHANGE_SUMMARY} characters`, code: "VALIDATION_ERROR" };
  }

  try {
    const access = await guardSubject("entity.publish", { kind: "entity", id: entityId }, { label: "Entity" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    const res = await publishEntity(entityId, { bump: raw.bump, changeSummary: raw.changeSummary }, contextOf(access.principal));
    if (!res.success) {
      // A publish blocked by an ambiguous bare-name reference also answers WHICH pick it needs (`needsReference`, the shape
      // `generateSchemaAction` answers), so the UI can open the pick dialog instead of showing a sentence.
      const blockers = (res.error.details as { blockers?: PublishBlocker[] } | undefined)?.blockers;
      const needsReference = Array.isArray(blockers) ? needsReferenceOf(blockers) : undefined;
      return { ...failureOf(res.error, "publishEntityAction"), ...(needsReference ? { needsReference } : {}) };
    }
    revalidatePath("/schemas");
    return { success: true, version: res.data };
  } catch (e: unknown) {
    return { ...unexpectedFailure("publishEntityAction", e) };
  }
}

/**
 * Releases the open snapshot (promote). A MAJOR release on a policy that requires approval answers GOVERNANCE_REQUIRED with the request's id
 * (`requestId`): the request is opened by this call when none existed (the stewards are told after the answer), and the release happens once it is
 * approved. A rejected one answers GOVERNANCE_REJECTED. A released version tells the owner and the pinned dependents (after the answer).
 */
export async function promoteEntityVersionAction(
  entityId: string
): Promise<{ success: true; version: EntityVersionSummary } | { error: string; code?: string; requestId?: string }> {
  try {
    const access = await guardSubject("entity.publish", { kind: "entity", id: entityId }, { label: "Entity" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    const ctx = contextOf(access.principal);
    const res = await promoteEntityVersion(entityId, ctx);
    if (!res.success) {
      const details = res.error.details as { requestId?: string | null; created?: boolean } | undefined;
      const requestId = details?.requestId ?? undefined;
      if (requestId && details?.created) runAfterResponse("Release approval request notification", () => notifyReleaseApprovalRequested(requestId, ctx));
      return { ...failureOf(res.error, "promoteEntityVersionAction"), ...(requestId ? { requestId } : {}) };
    }
    revalidatePath("/schemas");
    runAfterResponse("Version released notification", () => notifyVersionReleased("ENTITY", res.data.id, ctx));
    return { success: true, version: res.data };
  } catch (e: unknown) {
    return { ...unexpectedFailure("promoteEntityVersionAction", e) };
  }
}

export async function listEntityVersionsAction(
  entityId: string
): Promise<{ success: true; versions: EntityVersionSummary[] } | { error: string; code?: string }> {
  try {
    const access = await guardSubject("entity.read", { kind: "entity", id: entityId }, { label: "Entity" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    const res = await listEntityVersions(entityId, contextOf(access.principal));
    if (!res.success) return { ...failureOf(res.error, "listEntityVersionsAction") };
    return { success: true, versions: res.data };
  } catch (e: unknown) {
    return { ...unexpectedFailure("listEntityVersionsAction", e) };
  }
}

/** Two stored versions of the entity compared field by field (`from` → `to`), with the bump the change carries. */
export async function compareEntityVersionsAction(
  entityId: string,
  from: string,
  to: string
): Promise<{ success: true; comparison: EntityVersionComparison } | { error: string; code?: string }> {
  if (typeof from !== "string" || typeof to !== "string" || !from.trim() || !to.trim()) {
    return { error: "Choose two versions to compare", code: "VALIDATION_ERROR" };
  }
  try {
    const access = await guardSubject("entity.read", { kind: "entity", id: entityId }, { label: "Entity" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    const res = await compareEntityVersions(entityId, from, to, contextOf(access.principal));
    if (!res.success) return { ...failureOf(res.error, "compareEntityVersionsAction") };
    return { success: true, comparison: res.data };
  } catch (e: unknown) {
    return { ...unexpectedFailure("compareEntityVersionsAction", e) };
  }
}

/** Deprecates a released version (optional sunset date YYYY-MM-DD and reason), or withdraws its deprecation (`input` null). */
export async function deprecateEntityVersionAction(
  entityId: string,
  label: string,
  input: { sunset?: string; reason?: string } | null
): Promise<{ success: true } | { error: string; code?: string }> {
  if (typeof label !== "string" || !label.trim()) return { error: "A version is required", code: "VALIDATION_ERROR" };
  if (input !== null && (typeof input !== "object" || (input.sunset !== undefined && typeof input.sunset !== "string") || (input.reason !== undefined && typeof input.reason !== "string"))) {
    return { error: "Invalid deprecation", code: "VALIDATION_ERROR" };
  }
  try {
    // A lifecycle change, like deprecating the entity itself.
    const access = await guardSubject("entity.lifecycle", { kind: "entity", id: entityId }, { label: "Entity" });
    if (!access.allowed) return { error: access.refusal.error, code: access.refusal.code };
    const res = await setVersionDeprecation(entityId, label, input, contextOf(access.principal));
    if (!res.success) return { ...failureOf(res.error, "deprecateEntityVersionAction") };
    revalidatePath("/schemas");
    return { success: true };
  } catch (e: unknown) {
    return { ...unexpectedFailure("deprecateEntityVersionAction", e) };
  }
}
