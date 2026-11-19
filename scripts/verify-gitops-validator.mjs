import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
const directory = mkdtempSync(join(tmpdir(), "super-schema-validator-")),
  bundle = resolve(".github/actions/gitops-validate/validate.cjs");
const AVRO = "application/vnd.apache.avro+json;version=1.9.0";
const record = (name) => ({ type: "record", name, fields: [{ name: "id", type: "string" }] });
const kebab = (key) => key.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
/** One event version as a deployment PR writes it (payload inputs, metadata, generated AsyncAPI, manifest). */
function eventVersion(base, event, label, keys) {
  const dir = `${base}/${event}/${label}`;
  const many = keys.length > 1;
  const inputs = keys.map((key) => ({ key, message: key, segment: kebab(key), files: { payload: `${event}${many ? `.${kebab(key)}` : ""}.schema.avsc` } }));
  const yaml = ["asyncapi: 3.0.0", "info:", `  title: ${event}`, `  version: ${label}`, "components:", "  messages:",
    ...inputs.flatMap((m) => [`    ${m.key}:`, `      name: ${m.key}`, "      payload:", `        schemaFormat: ${AVRO}`, `        schema: ${JSON.stringify(record(m.key))}`, "      x-superschema-input:", `        payload: ${m.files.payload}`])];
  const metadata = many ? ["messages:", ...inputs.flatMap((m) => [`  ${m.segment}:`, `    message: ${m.message}`, `    payload: ${m.files.payload}`])].join("\n") + "\n" : "{}\n";
  return [
    [`${dir}/.superschema/asyncapi.manifest.json`, JSON.stringify({ eventId: "event", eventVersion: label, messages: inputs }, null, 2) + "\n"],
    [`${dir}/generated/${event}.event.yaml`, yaml.join("\n") + "\n"],
    [`${dir}/${event}.metadata.yaml`, metadata],
    ...inputs.map((m) => [`${dir}/${m.files.payload}`, JSON.stringify(record(m.key), null, 2) + "\n"]),
  ];
}
const results = [];
try {
  for (const root of ["", "contracts/catalog"]) {
    const repo = join(directory, root ? "folder" : "whole");
    mkdirSync(repo);
    const git = (...args) =>
      execFileSync("git", args, {
        cwd: repo,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    git("init", "-b", "main");
    git("config", "user.name", "GitOps validator fixture");
    git("config", "user.email", "gitops-validator@example.invalid");
    const scope = {
      tenantId: "tenant",
      tenantSlug: "tenant",
      domainId: "domain",
      domainSlug: "identity",
      productId: "product",
      productSlug: "accounts",
    };
    const doc = (kind, id, scope, record) => ({
      apiVersion: "superschema.io/v1",
      kind,
      id,
      scope,
      owners: [],
      references: [],
      spec: { record, children: {} },
    });
    const files = [
      [
        "tenant/.superschema/tenant.superschema.yaml",
        doc(
          "Tenant",
          "tenant",
          { tenantId: "tenant", tenantSlug: "tenant" },
          { id: "tenant", name: "Tenant", slug: "tenant" },
        ),
      ],
      [
        "tenant/identity/.superschema/identity.superschema.yaml",
        doc(
          "Domain",
          "domain",
          {
            tenantId: "tenant",
            tenantSlug: "tenant",
            domainId: "domain",
            domainSlug: "identity",
          },
          {
            id: "domain",
            tenantId: "tenant",
            name: "Identity",
            slug: "identity",
          },
        ),
      ],
      [
        "tenant/identity/accounts/.superschema/accounts.superschema.yaml",
        doc("Product", "product", scope, {
          id: "product",
          domainId: "domain",
          name: "Accounts",
          slug: "accounts",
        }),
      ],
      [
        "tenant/identity/accounts/account/1.0.0/.superschema/account.superschema.yaml",
        {
          ...doc("Entity", "account", scope, {
            id: "account",
            tenantId: "tenant",
            domainId: "domain",
            productId: "product",
            name: "Account",
            slug: "account",
          }),
          version: "1.0.0",
          stage: "RELEASED",
        },
      ],
    ];
    for (const [path, document] of files) {
      const absolute = join(repo, root, path);
      mkdirSync(dirname(absolute), { recursive: true });
      writeFileSync(absolute, JSON.stringify(document, null, 2) + "\n");
    }
    // Outside the root, and a physical level file inside it: neither is a canonical document.
    if (root) writeFileSync(join(repo, "entity.yaml"), "invalid: [");
    writeFileSync(join(repo, root, "tenant/tenant.tenant.yaml"), "version: 1.0.0\nkind: Tenant\nname: Tenant\n");
    // Event versions: 1 → 2 → 1 messages, matched by key (a removed message needs a major version, which 2.0.0 is).
    const events = "tenant/identity/accounts";
    const writeAll = (entries) => entries.forEach(([path, content]) => { const absolute = join(repo, root, path); mkdirSync(dirname(absolute), { recursive: true }); writeFileSync(absolute, content); });
    writeAll([
      ...eventVersion(events, "account-lifecycle", "1.0.0", ["AccountOpened"]),
      ...eventVersion(events, "account-lifecycle", "1.1.0", ["AccountOpened", "AccountClosed"]),
      ...eventVersion(events, "account-lifecycle", "2.0.0", ["AccountOpened"]),
    ]);
    const run = (extra = [], env = {}) =>
      spawnSync(
        process.execPath,
        [bundle, "--repo", repo, "--root", root, ...extra],
        { encoding: "utf8", env: { ...process.env, ...env } },
      );
    const valid = run();
    assert.equal(valid.status, 0, valid.stderr || valid.stdout);
    git("add", ".");
    git("commit", "-m", "Canonical baseline");
    const base = git("rev-parse", "HEAD");
    const [path, document] = files.at(-1);
    document.spec.record.description = "Illegal release mutation";
    writeFileSync(
      join(repo, root, path),
      JSON.stringify(document, null, 2) + "\n",
    );
    const rejected = run(["--base-ref", base]);
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, /Released content is immutable/);
    const event = join(
      directory,
      root ? "folder-event.json" : "whole-event.json",
    );
    writeFileSync(
      event,
      JSON.stringify({ pull_request: { base: { sha: base } } }),
    );
    assert.equal(run([], { GITHUB_EVENT_PATH: event }).status, 1);
    // Removing a message in a minor version, and a payload input that drifted from the generated document, are refused.
    writeAll(eventVersion(events, "account-lifecycle", "2.1.0", ["AccountClosed"]));
    const drifted = `${events}/account-lifecycle/1.1.0/account-lifecycle.account-closed.schema.avsc`;
    writeAll([[drifted, JSON.stringify(record("Other")) + "\n"]]);
    const events1 = run();
    assert.equal(events1.status, 1);
    assert.match(events1.stderr, /2\.1\.0\/\.superschema\/asyncapi\.manifest\.json: removes message AccountOpened from 2\.0\.0; removing a message is breaking/);
    assert.match(events1.stderr, /account-closed\.schema\.avsc: differs from the payload embedded in generated\/account-lifecycle\.event\.yaml for message AccountClosed/);
    results.push({
      root: root || "repository root",
      validTree: true,
      immutableReleaseRejected: true,
      eventBaseFallback: true,
      eventVersionsValidated: true,
      eventEvolutionRejected: true,
    });
  }
  console.log(JSON.stringify({ passed: true, scenarios: results }, null, 2));
} finally {
  rmSync(directory, { recursive: true, force: true });
}
