import { describe, expect, it } from "vitest";
import { DEFAULT_PACKAGE_PATTERN, PACKAGE_LANGUAGES, packageFor, renderPackagePattern, validatePackagePattern } from "@/lib/codegen/packages";

const ctx = { tenant: "acme", domain: "identity", product: "accounts", schema: "account-changed" };

describe("package naming", () => {
  it("renders Java packages from lower-case identifier segments", () => {
    expect(renderPackagePattern("java", "com.{tenant}.{domain}.{product}.{schema}", ctx)).toBe("com.acme.identity.accounts.accountchanged");
    expect(renderPackagePattern("java", "com.{tenant}.{schema}", { ...ctx, schema: "2fa-enabled" })).toBe("com.acme._2faenabled");
    expect(renderPackagePattern("java", "com.{tenant}.{schema}", { ...ctx, schema: "class" })).toBe("com.acme.class_");
  });

  it("renders PascalCase namespaces for C# and PHP", () => {
    expect(renderPackagePattern("csharp", "{tenant}.{domain}.{product}.{schema}", ctx)).toBe("Acme.Identity.Accounts.AccountChanged");
    expect(renderPackagePattern("php", "{tenant}.{schema}", ctx)).toBe("Acme.AccountChanged");
    expect(renderPackagePattern("csharp", "com.{tenant}.{schema}", ctx)).toBe("Com.Acme.AccountChanged");
  });

  it("renders a single lower-case identifier for Go from the pattern's last segment", () => {
    expect(renderPackagePattern("go", "{schema}", ctx)).toBe("accountchanged");
    expect(renderPackagePattern("go", DEFAULT_PACKAGE_PATTERN, ctx)).toBe("accountchanged");
  });

  it("has one valid default pattern shared by every language with a package concept", () => {
    expect([...PACKAGE_LANGUAGES].sort()).toEqual(["csharp", "go", "java", "kotlin", "php"]);
    expect(validatePackagePattern(DEFAULT_PACKAGE_PATTERN)).toBeNull();
  });

  it("refuses patterns with unknown placeholders or invalid characters", () => {
    expect(validatePackagePattern("com.{team}.{schema}")).toBe("Unknown placeholder {team}; use {tenant}, {domain}, {product} or {schema}");
    expect(validatePackagePattern("com.acme/{schema}")).toBe("Use letters, digits, '_', '.' and placeholders only");
    expect(validatePackagePattern("")).toBe("Enter a pattern");
  });

  it("prefers a per-schema override, then the tenant pattern, then the default", () => {
    expect(packageFor("java", ctx, {})).toBe("com.acme.identity.accounts.accountchanged");
    expect(packageFor("java", ctx, { pattern: "org.{product}" })).toBe("org.accounts");
    expect(packageFor("csharp", ctx, { pattern: "org.{product}" })).toBe("Org.Accounts");
    expect(packageFor("java", ctx, { pattern: "org.{product}", override: "com.legacy.accounts" })).toBe("com.legacy.accounts");
  });
});
