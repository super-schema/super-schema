// Regenerate samples/codegen/generated/ with the real runner: `CODEGEN_TOOLKIT=/opt/codegen npx tsx scripts/codegen-samples.ts`.
// Mirrors a deployment preview: packages derived from each schema's place in the hierarchy (tenant "acme"), shared entities in
// their owner's package, and ZenWave given the prepared document. Output is what a PR adds under <version>/generated/<id>/.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { getCodegenCatalog } from "../src/lib/codegen/catalog";
import { prepareCodegenDocument } from "../src/lib/codegen/document";
import { LocalGeneratorRunner } from "../src/lib/codegen/local-runner";
import { PACKAGE_LANGUAGES, packageFor, type PackageContext, type PackageLanguage } from "../src/lib/codegen/packages";
import { applyDerivedPackages } from "../src/lib/codegen/settings";

type Owner = { domain: string; product: string; schema: string };
/** Where each sample's event and the entities it uses live (as if imported into those products). */
const SAMPLES: Record<string, { event: Owner; payload: string; entities: Record<string, Owner> }> = {
  "account-changed": {
    event: { domain: "identity", product: "accounts", schema: "account-changed" },
    payload: "AccountChanged",
    entities: { AccountChanged: { domain: "identity", product: "accounts", schema: "account-changed" } },
  },
  "order-placed": {
    event: { domain: "commerce", product: "checkout", schema: "order-placed" },
    payload: "OrderPlaced",
    entities: {
      OrderPlaced: { domain: "commerce", product: "checkout", schema: "order-placed" },
      OrderItem: { domain: "commerce", product: "checkout", schema: "order-item" },
      // Shared: owned by Billing, so it is generated in Billing's package, not Checkout's.
      Money: { domain: "finance", product: "billing", schema: "money" },
    },
  },
};
const ctxOf = (o: Owner): PackageContext => ({ tenant: "acme", ...o });
const packagesOf = (o: Owner) => Object.fromEntries(PACKAGE_LANGUAGES.map((l) => [l, packageFor(l, ctxOf(o), {})])) as Record<PackageLanguage, string>;

async function main() {
  const root = path.join(process.cwd(), "samples/codegen");
  const runner = new LocalGeneratorRunner(process.env.CODEGEN_TOOLKIT);
  const availability = await runner.availability(getCodegenCatalog().map((e) => e.id));
  await rm(path.join(root, "generated"), { recursive: true, force: true });
  for (const [name, sample] of Object.entries(SAMPLES)) {
    const published = await readFile(path.join(root, `${name}.asyncapi.yaml`), "utf8");
    const javaPackages = Object.fromEntries(Object.entries(sample.entities).map(([schema, owner]) => [schema, packagesOf(owner).java]));
    const prepared = prepareCodegenDocument(published, { javaPackages }).yaml;
    const derived = { event: packagesOf(sample.event), payload: packagesOf(sample.entities[sample.payload]) };
    for (const entry of getCodegenCatalog()) {
      if (!availability[entry.id]?.available) { console.log(`skip ${entry.id}: ${availability[entry.id]?.reason}`); continue; }
      const { options } = applyDerivedPackages({ entry, options: entry.options.parse({}) }, derived);
      const out = await runner.run({ entry, options, asyncapiYaml: entry.engine === "zenwave" ? prepared : published, sourceDateEpoch: 1700000000, deadline: Date.now() + 300_000 });
      for (const file of out.files) {
        const target = path.join(root, "generated", name, entry.id, file.path);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, file.content);
      }
      console.log(`${name}: ${entry.id} → ${out.files.length} files`);
    }
  }
}

void main().catch((error) => { console.error(error); process.exit(1); });
