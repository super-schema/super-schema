// The producer-side half of header value sources (design §3, §7 Phase 5). ZenWave fills a payload-pointer header only when absent,
// but a `$supplier` expression overwrites the caller's value, and it ignores `default`, `const` and `required` (Phase 0 spike). So
// the Code generator (a) hides every `x-runtime-expression` from ZenWave's messaging step (`withoutRuntimeExpressions`), leaving
// ZenWave's own header code with nothing to overwrite, and (b) ships one Spring ChannelInterceptor per message that does the whole
// job: keep a caller's value, else fill from the source, else fail a send missing a required header. Pure; no I/O.
import { parse, stringify } from "yaml";
import { sourceFromExpression } from "@/lib/event-specs/effective-headers";
import { javaClassName } from "./document";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const RUNTIME_EXPRESSION = "x-runtime-expression";

/** How an absent header gets its value. `none`: only the caller can supply it. */
export type Fill =
  | { kind: "uuid" } | { kind: "time" }
  | { kind: "payload"; parts: string[] }
  | { kind: "supplier"; name: string }
  | { kind: "value"; java: string; constant: boolean }
  | { kind: "none" };
export interface HeaderRule { name: string; required: boolean; fill: Fill }
export interface MessageRule { message: string; operations: string[]; headers: HeaderRule[] }

/** A JSON scalar as a Java expression; structured values travel as their JSON text. */
function javaLiteral(v: unknown): string {
  if (typeof v === "boolean") return String(v);
  if (typeof v === "number" && Number.isFinite(v)) return Number.isInteger(v) ? `${v}L` : `${v}d`;
  return javaString(typeof v === "string" ? v : JSON.stringify(v));
}
function javaString(s: string): string {
  return `"${s.replace(/[\\"]/g, "\\$&").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;
}
const pointerParts = (pointer: string) => pointer.slice(1).split("/").map((t) => t.replace(/~1/g, "/").replace(/~0/g, "~"));

function resolveRef(doc: Obj, node: unknown, depth = 0): unknown {
  if (!isObj(node) || typeof node.$ref !== "string" || depth > 8 || !node.$ref.startsWith("#/")) return node;
  let cur: unknown = doc;
  for (const t of node.$ref.slice(2).split("/")) {
    if (!isObj(cur)) return undefined;
    cur = cur[decodeURIComponent(t).replace(/~1/g, "/").replace(/~0/g, "~")];
  }
  return resolveRef(doc, cur, depth + 1);
}

/** The Fill for one header property: expression, then `const`, then `default`. */
function fillFor(property: Obj): Fill {
  const expr = property[RUNTIME_EXPRESSION];
  const source = typeof expr === "string" ? sourceFromExpression(expr) : undefined;
  if (source?.kind === "cloudevents" && source.attribute === "id") return { kind: "uuid" };
  if (source?.kind === "cloudevents" && source.attribute === "time") return { kind: "time" };
  if (source?.kind === "payload") return { kind: "payload", parts: pointerParts(source.pointer) };
  if (source?.kind === "supplier") return { kind: "supplier", name: source.name };
  if ("const" in property) return { kind: "value", java: javaLiteral(property.const), constant: true };
  if ("default" in property) return { kind: "value", java: javaLiteral(property.default), constant: false };
  return { kind: "none" };
}

/**
 * Per message that is sent by an operation and has at least one header with a source: its headers, the fill for each and the
 * required ones. A message with no source anywhere is left to ZenWave (nothing to fill; the feature is not in play).
 */
export function headerRules(asyncapiYaml: string): MessageRule[] {
  let doc: unknown;
  try { doc = parse(asyncapiYaml); } catch { return []; }
  if (!isObj(doc) || !isObj(doc.operations) || !isObj(doc.components) || !isObj(doc.components.messages)) return [];
  const byMessage = new Map<string, MessageRule>();
  for (const [operationId, operation] of Object.entries(doc.operations)) {
    if (!isObj(operation) || operation.action !== "send" || !Array.isArray(operation.messages)) continue;
    for (const ref of operation.messages) {
      // `#/channels/<c>/messages/<m>` names a channel message that points at the component; the component's key is what we call the message.
      const channelMessage = isObj(ref) && typeof ref.$ref === "string" ? ref.$ref : "";
      const channelEntry = resolveRef(doc, ref);
      const component = isObj(channelEntry) ? channelEntry : undefined;
      const key = Object.entries(doc.components.messages).find(([, v]) => v === component)?.[0] ?? decodeURIComponent(channelMessage.split("/").pop() ?? "");
      if (!component || !key) continue;
      let rule = byMessage.get(key);
      if (!rule) {
        const headers = resolveRef(doc, component.headers);
        const props = isObj(headers) && isObj(headers.properties) ? headers.properties : {};
        const required = isObj(headers) && Array.isArray(headers.required) ? headers.required.filter((r): r is string => typeof r === "string") : [];
        const rows: HeaderRule[] = Object.entries(props).filter(([, p]) => isObj(p)).map(([name, p]) => ({ name, required: required.includes(name), fill: fillFor(p as Obj) }));
        for (const name of required) if (!(name in props)) rows.push({ name, required: true, fill: { kind: "none" } });
        if (!rows.some((r) => r.fill.kind !== "none")) continue;
        rule = { message: key, operations: [], headers: rows };
        byMessage.set(key, rule);
      }
      if (!rule.operations.includes(operationId)) rule.operations.push(operationId);
    }
  }
  return [...byMessage.values()];
}

/**
 * The document for ZenWave's messaging step: header `x-runtime-expression`s removed, so ZenWave's supplier code (which overwrites a
 * caller's value) and its payload getter code (which throws on a missing bean property) never run. Null when there is none.
 */
export function withoutRuntimeExpressions(asyncapiYaml: string): string | null {
  let doc: unknown;
  try { doc = parse(asyncapiYaml); } catch { return null; }
  if (!isObj(doc) || !isObj(doc.components)) return null;
  let changed = false;
  for (const group of [doc.components.messages, doc.components.messageTraits]) {
    if (!isObj(group)) continue;
    for (const item of Object.values(group)) {
      const props = isObj(item) && isObj(item.headers) && isObj(item.headers.properties) ? item.headers.properties : {};
      for (const p of Object.values(props)) if (isObj(p) && RUNTIME_EXPRESSION in p) { delete p[RUNTIME_EXPRESSION]; changed = true; }
    }
  }
  return changed ? stringify(doc) : null;
}

/** ZenWave's binding name for a send operation when its generated producer cannot be read: `publishOrderPlaced` -> `publish-order-placed-out-0`. */
const bindingFallback = (operationId: string) => `${operationId.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[^A-Za-z0-9]+/g, "-").toLowerCase()}-out-0`;

function fillCode(h: HeaderRule): string {
  const name = javaString(h.name);
  switch (h.fill.kind) {
    case "none": return "";
    case "uuid": return `fillAbsent(builder, headers, ${name}, () -> java.util.UUID.randomUUID().toString());`;
    case "time": return `fillAbsent(builder, headers, ${name}, () -> java.time.OffsetDateTime.now(java.time.ZoneOffset.UTC).format(java.time.format.DateTimeFormatter.ISO_OFFSET_DATE_TIME));`;
    case "payload": return `fillAbsent(builder, headers, ${name}, () -> fromPayload(message.getPayload(), ${h.fill.parts.map(javaString).join(", ")}));`;
    case "supplier": return `fillAbsent(builder, headers, ${name}, () -> fromSupplier(${javaString(h.fill.name)}));`;
    case "value": {
      const check = h.fill.constant ? `\n\t\tif (headers.get(${name}) != null && !java.util.Objects.equals(headers.get(${name}), ${h.fill.java})) {\n\t\t\tthrow new IllegalStateException("Header " + ${name} + " must be " + ${h.fill.java});\n\t\t}` : "";
      return `${check ? check.trimStart() + "\n\t\t" : ""}fillAbsent(builder, headers, ${name}, () -> ${h.fill.java});`;
    }
  }
}

/** One Spring ChannelInterceptor for a message: keeps a caller's header, fills an absent one from its source, rejects a send missing a required header. */
export function renderInterceptor(input: { pkg: string; rule: MessageRule; bindings: string[] }): { className: string; source: string } {
  const className = `${javaClassName(input.rule.message)}HeaderSourcesInterceptor`;
  const patterns = input.bindings.map(javaString).join(", ");
  const fills = input.rule.headers.map(fillCode).filter(Boolean).map((l) => `\t\t${l}`).join("\n");
  const required = input.rule.headers.filter((h) => h.required).map((h) => javaString(h.name)).join(", ");
  const source = `${input.pkg ? `package ${input.pkg};\n\n` : ""}import java.util.function.Supplier;

import org.springframework.context.ApplicationContext;
import org.springframework.integration.config.GlobalChannelInterceptor;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageChannel;
import org.springframework.messaging.MessageHeaders;
import org.springframework.messaging.support.ChannelInterceptor;
import org.springframework.messaging.support.MessageBuilder;
import org.springframework.stereotype.Component;

/**
 * Header value sources of ${input.rule.message.replace(/\*\//g, "* /")}, generated from the contract's effective headers.
 * A header the caller supplied is never changed; an absent one is filled from its source; a send still missing a required header fails.
 */
@Component
@GlobalChannelInterceptor(patterns = { ${patterns} })
@jakarta.annotation.Generated(value = "dev.superschema.codegen.header-sources")
public class ${className} implements ChannelInterceptor {

\tprivate static final String[] REQUIRED = { ${required} };

\tprivate final ApplicationContext applicationContext;

\tpublic ${className}(ApplicationContext applicationContext) {
\t\tthis.applicationContext = applicationContext;
\t}

\t@Override
\tpublic Message<?> preSend(Message<?> message, MessageChannel channel) {
\t\tMessageHeaders headers = message.getHeaders();
\t\tMessageBuilder<?> builder = MessageBuilder.fromMessage(message);
${fills}
\t\tMessage<?> result = builder.build();
\t\tfor (String name : REQUIRED) {
\t\t\tif (result.getHeaders().get(name) == null) {
\t\t\t\tthrow new IllegalStateException("Missing required header " + name);
\t\t\t}
\t\t}
\t\treturn result;
\t}

\tprivate static void fillAbsent(MessageBuilder<?> builder, MessageHeaders headers, String name, Supplier<Object> source) {
\t\tif (headers.get(name) != null) {
\t\t\treturn;
\t\t}
\t\tObject value = source.get();
\t\tif (value != null) {
\t\t\tbuilder.setHeader(name, value);
\t\t}
\t}

\tprivate Object fromSupplier(String beanName) {
\t\tif (!applicationContext.containsBean(beanName)) {
\t\t\treturn null;
\t\t}
\t\tObject bean = applicationContext.getBean(beanName);
\t\treturn bean instanceof Supplier<?> supplier ? supplier.get() : null;
\t}

\t/** Walks the payload by field name: Map entries, then getters, then fields. Absent anywhere on the path: null. */
\tprivate static Object fromPayload(Object payload, String... path) {
\t\tObject value = payload;
\t\tfor (String part : path) {
\t\t\tif (value == null) {
\t\t\t\treturn null;
\t\t\t}
\t\t\tvalue = member(value, part);
\t\t}
\t\treturn value;
\t}

\tprivate static Object member(Object target, String name) {
\t\tif (target instanceof java.util.Map<?, ?> map) {
\t\t\treturn map.get(name);
\t\t}
\t\tString suffix = Character.toUpperCase(name.charAt(0)) + name.substring(1);
\t\tfor (String prefix : new String[] { "get", "is" }) {
\t\t\ttry {
\t\t\t\treturn target.getClass().getMethod(prefix + suffix).invoke(target);
\t\t\t}
\t\t\tcatch (ReflectiveOperationException e) {
\t\t\t\t// try the next accessor
\t\t\t}
\t\t}
\t\ttry {
\t\t\tjava.lang.reflect.Field field = target.getClass().getDeclaredField(name);
\t\t\tfield.setAccessible(true);
\t\t\treturn field.get(target);
\t\t}
\t\tcatch (ReflectiveOperationException | RuntimeException e) {
\t\t\treturn null;
\t\t}
\t}

}
`;
  return { className, source };
}

/**
 * The interceptor files to add next to the generated producers (`pkg` = the API package). `generated`: the messaging step's output,
 * read for each operation's binding name (`public String <operationId>BindingName = "…"`), so the interceptor is attached to the
 * channel ZenWave really sends on.
 */
export function headerHelperFiles(input: { asyncapiYaml: string; pkg: string; generated: { path: string; content: string }[] }): { path: string; content: string }[] {
  const bindings = new Map<string, string>();
  for (const f of input.generated) {
    if (!f.path.startsWith("src/main/") || !f.path.endsWith("Producer.java")) continue;
    for (const m of f.content.matchAll(/public String (\w+)BindingName = "([^"]+)";/g)) bindings.set(m[1], m[2]);
  }
  const dir = `src/main/java/${input.pkg.split(".").filter(Boolean).join("/")}`.replace(/\/$/, "");
  return headerRules(input.asyncapiYaml).map((rule) => {
    const names = rule.operations.map((op) => bindings.get(op) ?? bindings.get(op.charAt(0).toLowerCase() + op.slice(1)) ?? bindingFallback(op));
    const { className, source } = renderInterceptor({ pkg: input.pkg, rule, bindings: [...new Set(names)] });
    return { path: `${dir}/${className}.java`, content: source };
  });
}
