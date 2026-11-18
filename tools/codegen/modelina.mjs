#!/usr/bin/env node
// Super Schema's Modelina runner: payload models from an AsyncAPI document, one file per model.
// Usage: modelina.mjs --language <lang> --input <asyncapi.yaml> --out <dir> [--packageName <name>]
import { readFile, mkdir } from "node:fs/promises";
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
  java: () => [new modelina.JavaFileGenerator({
    collectionType: args.collectionType || "List",
    presets: presets([on("jackson", true), modelina.JAVA_JACKSON_PRESET], [on("constraints", true), modelina.JAVA_CONSTRAINTS_PRESET], [on("commonMethods", true), modelina.JAVA_COMMON_PRESET]),
  }), { packageName: packageName || "com.example.events.model" }],
  python: () => [new modelina.PythonFileGenerator(), {}],
  go: () => [new modelina.GoFileGenerator(), { packageName: packageName || "events" }],
  csharp: () => [new modelina.CSharpFileGenerator({ collectionType: args.collectionType || "Array", autoImplementedProperties: on("autoImplementedProperties", true) }), { namespace: packageName || "Example.Events" }],
  kotlin: () => [new modelina.KotlinFileGenerator({ collectionType: args.collectionType || "List" }), { packageName: packageName || "com.example.events.model" }],
  rust: () => [new modelina.RustFileGenerator(), {}],
  php: () => [new modelina.PhpFileGenerator(), { namespace: (packageName || "Example.Events").replace(/\./g, "\\") }],
};
const make = GENERATORS[language];
if (!make) { console.error(`Unsupported Modelina language: ${language}`); process.exit(2); }

const document = await readFile(input, "utf8");
await mkdir(out, { recursive: true });
const [generator, options] = make();
const models = await generator.generateToFiles(document, out, options, true);
if (!models.length) { console.error("Modelina produced no models: the contract has no message payload schemas"); process.exit(1); }
