#!/usr/bin/env node
// Super Schema's Modelina runner: payload models from an AsyncAPI document, one file per model.
// Usage: modelina.mjs --language <lang> --input <asyncapi.yaml> --out <dir> [--avro <dir>] [--asyncapi true|false] [--packageName <name>]
//   --avro: a folder of Avro payload schemas (one JSON file per message). Modelina reads Avro directly; its AsyncAPI input does not
//   read Avro payloads (it writes an empty model). --asyncapi false: the contract has no JSON Schema payloads, skip the AsyncAPI input.
import { readFile, readdir, mkdir } from "node:fs/promises";
import { join } from "node:path";
import * as modelina from "@asyncapi/modelina";

const args = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, i, all) => (i % 2 === 0 ? [...pairs, [value.replace(/^--/, ""), all[i + 1]]] : pairs), []));
const { language, input, out, packageName } = args;
if (!language || !input || !out) { console.error("Usage: modelina.mjs --language <lang> --input <file> --out <dir>"); process.exit(2); }
const on = (key, fallback) => (args[key] === undefined ? fallback : args[key] === "true");
const presets = (...entries) => entries.filter(([enabled]) => enabled).map(([, preset]) => preset);

// Options mirror src/lib/codegen/catalog.ts (modelina-* entries).
const GENERATORS = {
  typescript: () => [new modelina.TypeScriptFileGenerator({
    modelType: args.modelType || "class", enumType: args.enumType || "enum",
    presets: presets([on("marshalling", false), { preset: modelina.TS_COMMON_PRESET, options: { marshalling: true } }]),
  }), { exportType: args.exportType || "named" }],
  // Bean Validation comes from JSON Schema keywords; Avro has none, and the preset fails on Avro-sourced models (reads `pattern` of nothing).
  java: (avro) => [new modelina.JavaFileGenerator({
    collectionType: args.collectionType || "List",
    presets: presets([on("jackson", true), modelina.JAVA_JACKSON_PRESET], [on("constraints", true) && !avro, modelina.JAVA_CONSTRAINTS_PRESET], [on("commonMethods", true), modelina.JAVA_COMMON_PRESET]),
  }), { packageName: packageName || "com.example.events.model" }],
  python: () => [new modelina.PythonFileGenerator(), {}],
  go: () => [new modelina.GoFileGenerator(), { packageName: packageName || "events" }],
  kotlin: () => [new modelina.KotlinFileGenerator({ collectionType: args.collectionType || "List" }), { packageName: packageName || "com.example.events.model" }],
  rust: () => [new modelina.RustFileGenerator(), {}],
};
const make = GENERATORS[language];
if (!make) { console.error(`Unsupported Modelina language: ${language}`); process.exit(2); }

await mkdir(out, { recursive: true });
// Every input writes into the same folder; a type two payloads share is written once (same name, same content).
const inputs = [];
if (args.avro) for (const name of (await readdir(args.avro)).sort()) inputs.push({ avro: true, source: JSON.parse(await readFile(join(args.avro, name), "utf8")) });
if (args.asyncapi !== "false") inputs.push({ avro: false, source: await readFile(input, "utf8") });
let count = 0;
for (const { avro, source } of inputs) {
  const [generator, options] = make(avro);
  count += (await generator.generateToFiles(source, out, options, true)).length;
}
if (!count) { console.error("Modelina produced no models: the contract has no JSON Schema or Avro message payloads"); process.exit(1); }
