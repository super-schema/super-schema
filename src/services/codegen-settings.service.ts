/**
 * Platform-wide code generation settings (Admin › Code Generation › Code generators): which generators deployers may add to AsyncAPI Git PRs,
 * their default and enforced options, and the package naming pattern. One row (`codegen_config`, id "global") serves every tenant;
 * only a platform administrator (`emitter.manage`) reads the editor view or changes it. Delivery paths read it with `loadCodegenSettings`.
 */
import { z } from "zod";
import { CODEGEN_TOOLKIT_PARTS, getCodegenCatalog, type CodegenToolkitPart } from "@/lib/codegen/catalog";
import { installCodegenToolkit } from "@/lib/codegen/install";
import { getGeneratorRunner } from "@/lib/codegen/runner";
import { parseCodegenSettings, validateCodegenSettings, type CodeGeneratorSettings } from "@/lib/codegen/settings";
import { generatorViews, type CodegenGeneratorView } from "@/lib/codegen/view";
import { DeliveryError } from "@/lib/deployments/contracts";
import { ctxCan } from "@/lib/access/context";
import { withAudit } from "@/lib/audit";
import { prisma } from "@/lib/db";
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import type { ServiceContext } from "@/types/service-context";

type Db = PrismaClient | Prisma.TransactionClient;
const GLOBAL = "global";

function requirePlatformAdmin(ctx: ServiceContext) {
  if (!ctxCan(ctx, "emitter.manage")) throw new DeliveryError("Platform administrator access is required to configure code generation");
}

/** The platform's code generation settings, read leniently (no row yet: nothing enabled). */
export async function loadCodegenSettings(db: Db = prisma): Promise<CodeGeneratorSettings> {
  const row = await db.codegenConfig.findUnique({ where: { id: GLOBAL }, select: { settings: true } });
  return parseCodegenSettings(row?.settings ?? {});
}

/** The editor view: settings plus every catalogued generator with this server's availability. */
export async function getCodeGeneratorSettings(ctx: ServiceContext): Promise<{ settings: CodeGeneratorSettings; generators: CodegenGeneratorView[] }> {
  requirePlatformAdmin(ctx);
  const settings = await loadCodegenSettings();
  const availability = await getGeneratorRunner().availability(getCodegenCatalog().map((e) => e.id));
  return { settings, generators: generatorViews(settings, availability) };
}

const toolkitParts = z.array(z.enum(CODEGEN_TOOLKIT_PARTS as [CodegenToolkitPart, ...CodegenToolkitPart[]], { message: "Choose what to install" }), { message: "Choose what to install" }).min(1, "Choose what to install");

/** Install the chosen toolkit parts on this server (source checkouts; the Docker image ships them). Returns refreshed rows. */
export async function installCodeGenerators(rawParts: unknown, ctx: ServiceContext): Promise<{ settings: CodeGeneratorSettings; generators: CodegenGeneratorView[] }> {
  requirePlatformAdmin(ctx);
  const parts = toolkitParts.parse(rawParts);
  await withAudit({ action: "UPDATE", entityType: "CodegenToolkit", entityId: [...new Set(parts)].join(","), tenantId: null, userId: ctx.userId, fn: () => installCodegenToolkit(parts) });
  return getCodeGeneratorSettings(ctx);
}

export async function saveCodeGeneratorSettings(raw: unknown, ctx: ServiceContext): Promise<{ settings: CodeGeneratorSettings }> {
  requirePlatformAdmin(ctx);
  const settings = validateCodegenSettings(raw);
  const value = JSON.parse(JSON.stringify(settings)) as Prisma.InputJsonValue;
  return withAudit({ action: "UPDATE", entityType: "CodegenConfig", entityId: GLOBAL, tenantId: null, userId: ctx.userId, fn: async () => {
    await prisma.codegenConfig.upsert({ where: { id: GLOBAL }, update: { settings: value, updatedBy: ctx.userId }, create: { id: GLOBAL, settings: value, updatedBy: ctx.userId } });
    return { settings };
  } });
}
