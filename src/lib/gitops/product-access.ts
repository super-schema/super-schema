import { parseDocument, stringify } from "yaml";
import { z } from "zod";
import { GitOpsError } from "./contracts";

export const ACCESS_FILE_NAME = "access.yaml";
export const ACCESS_KIND = "ProductAccess";
const API_VERSION = "superschema.io/v1";
const CONFIG_DIR = ".config";

export type ProductPath = { tenant: string; domain: string; product: string };

export function accessFilePath(root: string, p: ProductPath): string {
  return [root, p.tenant, p.domain, p.product, CONFIG_DIR, ACCESS_FILE_NAME]
    .filter(Boolean)
    .join("/");
}

export function isAccessFilePath(root: string, path: string): ProductPath | null {
  const prefix = root ? `${root}/` : "";
  if (!path.startsWith(prefix)) return null;
  const parts = path.slice(prefix.length).split("/");
  if (parts.length !== 5 || parts[3] !== CONFIG_DIR || parts[4] !== ACCESS_FILE_NAME) return null;
  const [tenant, domain, product] = parts;
  if ([tenant, domain, product].some((s) => !s || s.startsWith("."))) return null;
  return { tenant, domain, product };
}

const roleProblem = (role: string): string | null =>
  !role
    ? "empty"
    : role.length > 256
      ? "longer than 256 characters"
      : /[\x00-\x1f\x7f]/.test(role)
        ? "control character"
        : null;

export function normalizeRoles(roles: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of roles) {
    const role = raw.trim();
    const problem = roleProblem(role);
    if (problem) throw new GitOpsError(`Invalid role "${role}": ${problem}`);
    out.add(role);
  }
  return [...out].sort();
}

const KEYS = new Set(["apiVersion", "kind", "requiredRoles"]);
const envelope = z
  .object({
    apiVersion: z.literal(API_VERSION),
    kind: z.string(),
    requiredRoles: z.array(z.string()),
  })
  .strict();

export function parseProductAccess(text: string): string[] {
  const doc = parseDocument(text, { uniqueKeys: true, strict: true });
  if (doc.errors.length) throw new GitOpsError(`access.yaml is not valid YAML: ${doc.errors[0].message}`);
  const value: unknown = doc.toJS();
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new GitOpsError("access.yaml must be a mapping");
  for (const key of Object.keys(value))
    if (!KEYS.has(key)) throw new GitOpsError(`Unknown key "${key}"`);
  if ((value as { kind?: unknown }).kind !== ACCESS_KIND)
    throw new GitOpsError(`access.yaml must have kind ${ACCESS_KIND}`);
  const parsed = envelope.safeParse(value);
  if (!parsed.success)
    throw new GitOpsError(
      `access.yaml is invalid: ${parsed.error.issues.map((i) => `${i.path.join(".") || "document"}: ${i.message}`).join("; ")}`,
    );
  return normalizeRoles(parsed.data.requiredRoles);
}

export function serializeProductAccess(roles: readonly string[]): string | null {
  const normalized = normalizeRoles(roles);
  if (!normalized.length) return null;
  return stringify(
    { apiVersion: API_VERSION, kind: ACCESS_KIND, requiredRoles: normalized },
    { indent: 2, indentSeq: true },
  );
}
