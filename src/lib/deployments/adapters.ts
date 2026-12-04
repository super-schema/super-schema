import { createHmac } from "node:crypto";
import { requestExternal, WebhookTargetError } from "@/lib/webhook-transport";
import { DELIVERY_LIMITS, gitManifestPath, validateFiles } from "./artifact";
import { eventFileName, mergeLevelFile, renderSchemaLayout, type LevelFileKind } from "@/lib/repository-layout";
import { CODEGEN_DIR, CODEGEN_MANIFEST, codegenTotals, generateCodeFiles } from "@/lib/codegen/plan";
import type { GeneratorRunner } from "@/lib/codegen/runner";
import type { ResolvedCodegen } from "@/lib/codegen/settings";
import { branchDate, deliveryBranchName } from "./git-branch";
import { DeliveryError, type ArtifactBundle, type ConnectionConfig, type Credentials, type DeliveryReceipt, type DeploymentMethod, type PreparedPlan, type WorkflowSettings } from "./contracts";
import { authHeaders, retryDelay } from "./http";
import { GitHubClient } from "./github";
import { RegistryClient } from "./registry";
import { prepareEventContract } from "./event-contract";

import { generatedGitPrTitle } from "./pr-title";

/** Code generation for an event's Git PR: resolved, tenant-checked selection plus the runner that executes it. */
export type DeliveryCodegen = { selection: (ResolvedCodegen[number] & { asyncapiYaml?: string })[]; runner: GeneratorRunner; sourceDateEpoch: number };

/**
 * `fallbackBaseBranch`: used when `config.baseBranch` is only the guess named after the environment and the repository has no
 * such branch (the connection's own base branch, e.g. main). An explicit or configured branch never falls back.
 */
/**
 * `customBase`: the deployer's own base branch (`branch`) instead of the environment's (`from`). The plan says the PR is a dead end; a
 * branch the repository does not have yet is created from the environment's branch when the delivery runs.
 */
/** `appendTo`: an open PR of an earlier delivery to add a commit to; the plan is diffed against that PR's merge base, not the base branch's head. */
export async function prepareDelivery(input: { id: string; method: DeploymentMethod; bundle: ArtifactBundle; config: ConnectionConfig; settings: WorkflowSettings; revision: number; environment: string; codegen?: DeliveryCodegen; fallbackBaseBranch?: string; customBase?: { branch: string; from: string }; appendTo?: { prNumber: number; branch: string } }, credentials: Credentials): Promise<PreparedPlan> {
  const plan: PreparedPlan = { bundle: input.bundle, connectionConfig: input.config, settings: input.settings, workflowRevision: input.revision, environment: input.environment, validation: ["Published artifact and complete file manifest verified"] };
  if (input.method === "git") {
    plan.settings = { ...plan.settings, title: plan.settings.title.trim() || generatedGitPrTitle({ name: input.bundle.entity.name, version: plan.settings.contractVersion || String(input.bundle.versionLabel ?? input.bundle.version), environment: input.environment }) };
    const client = new GitHubClient(input.config.url, credentials);
    await client.verify();
    const fallback = input.fallbackBaseBranch?.trim();
    if (fallback && fallback !== input.config.baseBranch && !(await client.branchExists(input.config.baseBranch))) {
      plan.connectionConfig = { ...plan.connectionConfig, baseBranch: fallback };
      plan.validation.push(`The repository has no ${input.config.baseBranch} branch for ${input.environment}; the PR targets ${fallback}`);
    }
    if (input.customBase) {
      const { branch, from } = input.customBase;
      plan.customBaseBranch = branch;
      plan.validation.push(`Custom base branch ${branch}: a merge there does not put the version on ${input.environment}, and nothing is promoted from it`);
      if (!(await client.branchExists(branch))) {
        plan.createBaseBranch = { from };
        plan.baseSha = await client.base(from);
        plan.validation.push(`The repository has no ${branch} branch; the delivery creates it from ${from}`);
      }
    }
    if (input.appendTo) {
      const open = await client.openPullRequest({ prNumber: input.appendTo.prNumber, branch: input.appendTo.branch, baseBranch: plan.connectionConfig.baseBranch });
      plan.baseSha = open.mergeBase;
      plan.branch = input.appendTo.branch;
      plan.pullRequest = { number: input.appendTo.prNumber, headSha: open.headSha };
      plan.validation.push(`Adds a commit to the open PR #${input.appendTo.prNumber}; its files become this delivery's`);
    } else {
      // A custom base branch still to be created starts at the environment branch head read above.
      plan.baseSha = plan.createBaseBranch && plan.baseSha ? plan.baseSha : await client.base(plan.connectionConfig.baseBranch);
      plan.branch = await availableBranch(client, { schema: input.bundle.entity.schema, contractVersion: plan.settings.contractVersion, date: branchDate() });
    }
    const existing = await client.tree(plan.baseSha);
    let stale: string[] = [];
    // Event Schema Central catalogs live under `schemas/`; its gates validate the same layout-rendered files.
    if (input.settings.eventContract && (input.config.gitRoot ?? "schemas") !== "schemas") throw new DeliveryError("Event Schema Central validation requires the repository root schemas/");
    {
      const layout = renderSchemaLayout(input.bundle, input.settings.contractVersion, input.settings.eventContract ? "schemas" : input.config.gitRoot);
      validateFiles(layout.files);
      plan.files = layout.files;
      plan.validation.push(...layout.notes);
      const root = layout.versionRoot;
      // Generated code joins the same file set before the immutability, collision and diff checks below.
      // Generated code is an extra: a generator that fails (an error, a timeout, a limit, a missing package) is left out and the review says
      // why; the others' code is kept. When every one fails, the PR carries the contract without generated code. Code can be generated afterwards.
      if (input.codegen?.selection.length && input.bundle.subjectKind === "event") {
        try {
          const generated = await generateCodeFiles({ bundle: input.bundle, root, selection: input.codegen.selection, runner: input.codegen.runner, sourceDateEpoch: input.codegen.sourceDateEpoch });
          validateFiles(generated.files, codegenTotals());
          plan.files = [...plan.files, ...generated.files];
          plan.validation.push(...generated.validation);
          // Generators that failed are left out; the others' code is in the PR.
          if (generated.skipped.length) plan.codegenSkipped = `Skipped ${generated.skipped.join("; ")}; this PR carries the other generators' code`;
        } catch (e) {
          const reason = e instanceof DeliveryError ? e.message : "an unexpected generator error";
          if (!(e instanceof DeliveryError)) console.error("[codegen] generation failed", e);
          plan.codegenSkipped = `Code generation failed: ${reason}; this PR carries the contract without generated code`;
          plan.validation.push(plan.codegenSkipped);
        }
      }
      const blobs = new Set(existing.filter((f) => f.type === "blob").map((f) => f.path));
      // A destination version is immutable per target format: once this format's marker exists there (an entity format's manifest,
      // an event's generated document), only an identical version-directory file set may be re-delivered. Level files and
      // referenced contracts live outside it and are handled below.
      const versionFiles = plan.files.filter((f) => f.path.startsWith(`${root}/`));
      const versionPaths = new Set(versionFiles.map((f) => f.path));
      const marker = input.bundle.subjectKind === "event" ? `${root}/${eventFileName(input.bundle.entity.schema)}` : gitManifestPath(root, input.bundle.format);
      // An event snapshot changes in place until it is released, so its folder is replaced: files it no longer has are deleted.
      // (An entity version folder can hold several target formats, so it stays immutable.)
      const replaceable = input.bundle.subjectKind === "event" && plan.settings.contractVersion.endsWith("_snapshot");
      if (blobs.has(marker) && replaceable) {
        stale = [...blobs].filter((p) => p.startsWith(`${root}/`) && !versionPaths.has(p)).sort();
        plan.validation.push(`Replaces snapshot ${plan.settings.contractVersion}${stale.length ? `; removes ${stale.length} ${stale.length === 1 ? "file" : "files"} it no longer has` : ""}`);
      } else if (blobs.has(marker)) {
        const current = new Map((await client.readFiles(plan.baseSha, (p) => versionPaths.has(p))).map((f) => [f.path, f.content]));
        const differing = versionFiles.filter((f) => current.get(f.path) !== f.content).map((f) => f.path);
        if (differing.length) {
          // Generated code (and its manifest) differing alone means another generator selection or version, not another contract.
          const codegenOnly = differing.every((p) => p.endsWith(`/${CODEGEN_MANIFEST}`) || (p.startsWith(`${root}/${CODEGEN_DIR}/`) && !p.startsWith(`${root}/${CODEGEN_DIR}/asyncapi/`)));
          throw new DeliveryError(codegenOnly
            ? `Version ${plan.settings.contractVersion} is already in the repository with other generated code (different generators, options or generator versions); select the same code generators, or choose a new contract version`
            : "This destination version already contains different artifacts; choose a new contract version");
        }
      } else if (versionFiles.some((f) => blobs.has(f.path)) && !blobs.has(`${root}/.superschema/${input.bundle.format}.reference.json`)) {
        // A contract a referencing schema wrote on this schema's behalf (marker, no manifest) is superseded by its own deployment.
        // No manifest for this format, yet a planned file exists: e.g. bigquery and postgresql both write `<schema>.sql`.
        const current = await client.readFiles(plan.baseSha, (p) => versionPaths.has(p));
        if (current.some((f) => versionFiles.find((planned) => planned.path === f.path)?.content !== f.content)) throw new DeliveryError(`Another target already wrote a different file at ${root}; choose a new contract version`);
      }
      // A referenced contract is created, never updated: each of its files the destination already has is left as it is
      // (an existing contract is owned there; its schema file may carry settings this PR does not know).
      const dropped = new Set<string>();
      for (const ref of layout.references) {
        const exists = blobs.has(ref.payloadPath);
        ref.paths.filter((p) => exists || blobs.has(p)).forEach((p) => dropped.add(p));
        if (exists) plan.validation.push(`Referenced contract ${ref.versionRoot} already present; not rewritten`);
      }
      plan.files = plan.files.filter((f) => !dropped.has(f.path));
      // Level files merge into the destination's copy (unmanaged keys kept); an unchanged one is left out of the PR. One without
      // configuration is never created, but a copy the destination already has is kept in sync.
      const levelKinds = new Map<string, LevelFileKind>(layout.levelFiles.map((l) => [l.path, l.kind]));
      const levelExisting = [...levelKinds.keys()].filter((p) => blobs.has(p) && !dropped.has(p));
      if (levelExisting.length) {
        const current = new Map((await client.readFiles(plan.baseSha, (p) => levelExisting.includes(p))).map((f) => [f.path, f.content]));
        const synced = layout.levelFiles.filter((l) => !l.required && current.has(l.path) && !plan.files!.some((f) => f.path === l.path));
        plan.files = [...plan.files, ...synced.map((l) => ({ path: l.path, content: l.content }))].flatMap((f) => {
          const kind = levelKinds.get(f.path);
          const before = current.get(f.path);
          if (!kind || before === undefined) return [f];
          const merged = mergeLevelFile(before, f.content, kind, f.path);
          return merged === before ? [] : [{ ...f, content: merged }];
        });
      }
      // The access file is wholly Super Schema's: identical at the destination -> left out; no roles and the destination has it -> deleted.
      const access = layout.accessFile;
      if (!access) { /* roles unknown: neither write nor delete */ }
      else if (access.content !== null && blobs.has(access.path)) {
        const [dest] = await client.readFiles(plan.baseSha, (p) => p === access.path);
        if (dest?.content === access.content) plan.files = plan.files.filter((f) => f.path !== access.path);
      } else if (access.content === null && blobs.has(access.path)) {
        stale = [...stale, access.path].sort();
        plan.validation.push("Removes the product's access file: no roles are required anymore");
      }
      plan.validation.push("Tenant/domain/product/schema/version layout validated under the repository root");
      if (input.settings.eventContract) {
        const prepared = await prepareEventContract(client, plan);
        plan.files = [...plan.files.filter((f) => !prepared.files.some((p) => p.path === f.path)), ...prepared.files];
        plan.validation.push(...prepared.validation);
      }
    }
    // Schema files (≤ DELIVERY_LIMITS) and generated files (≤ codegenTotals) were each validated; the union may use both budgets.
    validateFiles(plan.files, input.codegen?.selection.length && input.bundle.subjectKind === "event" ? { maxFiles: DELIVERY_LIMITS.maxFiles + codegenTotals().maxFiles, maxBytes: DELIVERY_LIMITS.maxBytes + codegenTotals().maxBytes } : DELIVERY_LIMITS);
    assertNoTreeCollisions(plan.files, existing);
    const plannedPaths = new Set(plan.files.map((file) => file.path));
    const existingPaths = new Set(existing.filter((file) => file.type === "blob" && plannedPaths.has(file.path)).map((file) => file.path));
    const baseline = existingPaths.size ? await client.readFiles(plan.baseSha, (path) => existingPaths.has(path)) : [];
    const baselineByPath = new Map(baseline.map((old) => [old.path, old.content]));
    const changes: NonNullable<PreparedPlan["fileChanges"]> = plan.files.map((file) => {
      const before = baselineByPath.get(file.path);
      return { path: file.path, status: before === undefined ? "added" as const : before === file.content ? "unchanged" as const : "modified" as const, ...(before === undefined ? {} : { before }) };
    });
    plan.fileChanges = [...changes, ...stale.map((path) => ({ path, status: "deleted" as const }))];
    plan.validation.push("Remote base commit pinned; no repository writes performed during preview");
  } else if (input.method === "registry") plan.validation.push(...await new RegistryClient(input.config.url, credentials).preview(input.bundle, input.settings));
  else {
    const url = new URL(input.config.url);
    if (url.username || url.password || url.hash || (url.protocol !== "https:" && process.env.WEBHOOK_ALLOW_PRIVATE_TARGETS !== "true")) throw new DeliveryError("Use an HTTPS API endpoint without URL credentials");
    authHeaders(credentials);
    plan.validation.push("JSON deployment envelope prepared; the endpoint owns downstream processing");
  }
  return plan;
}

export async function deliverPrepared(id: string, method: DeploymentMethod, plan: PreparedPlan, credentials: Credentials, idempotencyKey: string, trailers?: string) {
  if (method === "git") {
    if (!plan.baseSha || !plan.branch || !plan.files) throw new DeliveryError("The Git preview is incomplete");
    if (plan.fileChanges?.every((file) => file.status === "unchanged")) throw new DeliveryError("The preview contains no file changes");
    const client = new GitHubClient(plan.connectionConfig.url, credentials);
    // A replaced event snapshot folder: files the new snapshot no longer has are deleted in the same commit.
    const deletions = plan.fileChanges?.filter((file) => file.status === "deleted").map((file) => file.path) ?? [];
    const message = {
      title: plan.settings.title || generatedGitPrTitle({ name: plan.bundle.entity.name, version: plan.settings.contractVersion || String(plan.bundle.versionLabel ?? plan.bundle.version), environment: plan.environment }),
      body: `Schema artifact ${plan.bundle.format} v${plan.bundle.versionLabel ?? plan.bundle.version}\n\nContract version: ${plan.settings.contractVersion}\n\nContent hash: ${plan.bundle.contentHash}\n\nEnvironment: ${plan.environment}\n\nValidation:\n${plan.validation.map((v) => `- ${v}`).join("\n")}\n\nSuper Schema run: ${id}`,
      marker: `SuperSchema-Delivery: ${id} ${plan.bundle.contentHash}`,
    };
    // A dead-end PR says so on its receipt, so the page can tell it from a delivery to the environment.
    const custom = (receipt: DeliveryReceipt): DeliveryReceipt => plan.customBaseBranch ? { ...receipt, customBaseBranch: plan.customBaseBranch } : receipt;
    if (plan.createBaseBranch) await client.ensureBranch(plan.connectionConfig.baseBranch, plan.baseSha);
    if (plan.pullRequest) {
      return custom(await client.appendToPullRequest({ prNumber: plan.pullRequest.number, branch: plan.branch, baseBranch: plan.connectionConfig.baseBranch, mergeBase: plan.baseSha, expectedHead: plan.pullRequest.headSha, files: plan.files, deletions, ...message, trailers }));
    }
    return custom(await client.deliver({ baseBranch: plan.connectionConfig.baseBranch, baseSha: plan.baseSha, branch: plan.branch, files: plan.files, deletions, ...message, trailers }));
  }
  if (method === "registry") return new RegistryClient(plan.connectionConfig.url, credentials).deliver(plan.bundle, plan.settings);
  const body = JSON.stringify({ payloadVersion: "1", event: "schema.deployment.requested", runId: id, idempotencyKey, ...(plan.bundle.subjectKind === "event" ? { subjectKind: "event", eventContract: plan.bundle.entity } : { entity: plan.bundle.entity }), environment: plan.environment,
    artifact: { format: plan.bundle.format, version: plan.bundle.version, ...(plan.bundle.versionLabel ? { versionLabel: plan.bundle.versionLabel } : {}), ...(plan.bundle.subjectKind === "event" ? {} : { sourceEntityVersion: plan.bundle.sourceEntityVersion }), contentHash: plan.bundle.contentHash, primaryFile: plan.bundle.primaryFile, files: plan.bundle.files.map(({ path, content }) => ({ path, content })) } });
  const headers: Record<string, string> = { ...authHeaders(credentials), "Content-Type": "application/json", "Idempotency-Key": idempotencyKey };
  if (credentials.signingSecret) headers["X-Webhook-Signature"] = `sha256=${createHmac("sha256", credentials.signingSecret).update(body).digest("hex")}`;
  let response: Awaited<ReturnType<typeof requestExternal>>;
  try { response = await requestExternal(plan.connectionConfig.url, { method: "POST", headers, body }); }
  catch (e) { if (e instanceof WebhookTargetError) throw new DeliveryError(e.message); throw new DeliveryError("API response interrupted; delivery may have been accepted", plan.connectionConfig.supportsIdempotency, true); }
  if (response.status < 200 || response.status >= 300) {
    throw new DeliveryError(`API endpoint returned HTTP ${response.status}`, response.status === 429 || response.status >= 500, response.status >= 500,
      retryDelay(response.headers));
  }
  // Do not retain arbitrary response bodies, which may echo credentials or sensitive content.
  return { outcome: response.status === 202 ? "accepted" as const : "delivered" as const, httpStatus: response.status };
}

/** First unused `<schema>-<version>-<date>[-n]` branch, so a second delivery the same day never reuses another run's branch. */
/**
 * A stored Git preview still matches the repository: the commit it was diffed against is still the base branch head, a branch it fell back
 * from (or the custom base it would create) is still missing, and its PR branch is still free. A PR append is never reused.
 */
export async function gitPreviewStillCurrent(plan: PreparedPlan, requestedBaseBranch: string, credentials: Credentials): Promise<boolean> {
  if (!plan.baseSha || !plan.branch || plan.pullRequest) return false;
  const client = new GitHubClient(plan.connectionConfig.url, credentials);
  if (plan.createBaseBranch) {
    if (!plan.customBaseBranch || await client.branchExists(plan.customBaseBranch)) return false;
    if (await client.base(plan.createBaseBranch.from) !== plan.baseSha) return false;
  } else {
    if (plan.connectionConfig.baseBranch !== requestedBaseBranch && await client.branchExists(requestedBaseBranch)) return false;
    if (await client.base(plan.connectionConfig.baseBranch) !== plan.baseSha) return false;
  }
  return !(await client.branchExists(plan.branch));
}

/** A planned file must not land on another case of an existing path, on a non-regular entry, or through a file or tree where the other kind is needed. */
export function assertNoTreeCollisions(files: readonly { path: string }[], existing: readonly { path: string; type: string; mode: string }[]): void {
  const lower = new Map(existing.map((f) => [f.path.toLowerCase(), f]));
  for (const f of files) {
    const old = lower.get(f.path.toLowerCase());
    if (old && (old.path !== f.path || old.type !== "blob" || old.mode !== "100644")) throw new DeliveryError("A planned path collides with an existing repository entry");
    const parts = f.path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const parent = parts.slice(0, i).join("/");
      const entry = lower.get(parent.toLowerCase());
      if (entry && (entry.path !== parent || entry.type !== "tree")) throw new DeliveryError("A planned directory collides with an existing repository entry");
    }
  }
}

export async function availableBranch(client: GitHubClient, input: { schema: string; contractVersion: string; date: string }): Promise<string> {
  for (let attempt = 1; attempt <= 50; attempt++) {
    const name = deliveryBranchName({ ...input, attempt });
    if (!await client.branchExists(name)) return name;
  }
  throw new DeliveryError("Too many delivery branches for this schema version today; merge or delete older ones");
}
