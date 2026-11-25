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
const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

const JAVA_KEYWORDS = new Set([
  "abstract", "assert", "boolean", "break", "byte", "case", "catch", "char", "class", "const", "continue", "default", "do", "double", "else",
  "enum", "extends", "final", "finally", "float", "for", "goto", "if", "implements", "import", "instanceof", "int", "interface", "long",
  "native", "new", "package", "private", "protected", "public", "return", "short", "static", "strictfp", "super", "switch", "synchronized",
  "this", "throw", "throws", "transient", "try", "void", "volatile", "while", "true", "false", "null", "_",
]);
const JAVA_NAME = /^[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*$/;
/** A dotted Java name (class or package) whose every segment is an identifier and none a keyword: safe to place in generated source. */
const isJavaName = (name: string) => JAVA_NAME.test(name) && name.split(".").every((seg) => !JAVA_KEYWORDS.has(seg));

/** How an absent header gets its value. `none`: only the caller can supply it. */
export type Fill =
  | { kind: "uuid" } | { kind: "time" }
  | { kind: "payload"; parts: string[] }
  | { kind: "supplier"; name: string }
  | { kind: "value"; java: string; constant: boolean }
  | { kind: "none" };
export interface HeaderRule { name: string; required: boolean; fill: Fill }
export interface MessageRule { message: string; operations: string[]; headers: HeaderRule[]; payloadClass?: string }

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
    const key = decodeURIComponent(t).replace(/~1/g, "/").replace(/~0/g, "~");
    cur = hasOwn(cur, key) ? cur[key] : undefined;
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

/** The objects a message's headers come from, in merge order: each trait's `headers`, then the message's own; `$ref`s followed. */
function headerSchemas(doc: Obj, message: Obj): Obj[] {
  const traits = Array.isArray(message.traits) ? message.traits.map((t) => resolveRef(doc, t)) : [];
  return [...traits.map((t) => (isObj(t) ? t.headers : undefined)), message.headers].map((h) => resolveRef(doc, h)).filter(isObj);
}

/** A message's effective header properties and required names: the one resolution shared by the rules and the stripper's reach. */
function effectiveHeaders(doc: Obj, message: Obj): { props: Record<string, Obj>; required: string[] } {
  // Null prototype: a header named `__proto__` is an ordinary entry, not the prototype.
  const props: Record<string, Obj> = Object.create(null);
  const required: string[] = [];
  for (const schema of headerSchemas(doc, message)) {
    if (isObj(schema.properties)) for (const [n, p] of Object.entries(schema.properties)) if (isObj(p)) Object.defineProperty(props, n, { value: p, enumerable: true, writable: true, configurable: true });
    if (Array.isArray(schema.required)) for (const r of schema.required) if (typeof r === "string" && !required.includes(r)) required.push(r);
  }
  return { props, required };
}

/** The Java class a message's payload is generated as (`javaType`, else the model package + class), when the payload is a named schema. */
function payloadClassOf(doc: Obj, message: Obj, modelPackage: string): string | undefined {
  const payload = isObj(message.payload) ? message.payload : undefined;
  const m = typeof payload?.$ref === "string" ? /^#\/components\/schemas\/([^/]+)$/.exec(payload.$ref) : null;
  if (!m) return undefined;
  const name = decodeURIComponent(m[1]).replace(/~1/g, "/").replace(/~0/g, "~");
  const schemas = isObj(doc.components) && isObj(doc.components.schemas) ? doc.components.schemas : {};
  const schema = hasOwn(schemas, name) ? schemas[name] : undefined;
  // `javaType` is contract data that ends up inside `instanceof …`: anything but a plain dotted class name is treated as unknown.
  if (isObj(schema) && typeof schema.javaType === "string" && schema.javaType) return isJavaName(schema.javaType) ? schema.javaType : undefined;
  return `${modelPackage ? `${modelPackage}.` : ""}${javaClassName(name)}`;
}

/**
 * The messages sent by an operation, with their headers, each header's fill and the required ones, for an event in which any send
 * message has a header source (otherwise none: the feature is not in play and ZenWave is left alone). Within such an event every send
 * message with a source or a required header gets a rule, so a required caller header is enforced everywhere.
 * `payloadClass`: the generated payload class (fully qualified) that scopes the interceptor; unset when unknown.
 */
export function headerRules(asyncapiYaml: string, opts: { modelPackage?: string } = {}): MessageRule[] {
  const all = sendMessageRules(asyncapiYaml, opts);
  if (!all.some((r) => r.headers.some((h) => h.fill.kind !== "none"))) return [];
  return all.filter((r) => r.headers.some((h) => h.required || h.fill.kind !== "none"));
}

/** Every send message with its headers, whether or not it has anything to fill or check. */
function sendMessageRules(asyncapiYaml: string, opts: { modelPackage?: string }): MessageRule[] {
  let doc: unknown;
  try { doc = parse(asyncapiYaml); } catch { return []; }
  if (!isObj(doc) || !isObj(doc.operations)) return [];
  const messages = isObj(doc.components) && isObj(doc.components.messages) ? doc.components.messages : {};
  const byMessage = new Map<string, MessageRule>();
  for (const [operationId, operation] of Object.entries(doc.operations)) {
    if (!isObj(operation) || operation.action !== "send" || !Array.isArray(operation.messages)) continue;
    for (const ref of operation.messages) {
      // `#/channels/<c>/messages/<m>` names a channel message that points at the component; the component's key is what we call the message.
      const channelMessage = isObj(ref) && typeof ref.$ref === "string" ? ref.$ref : "";
      const resolved = resolveRef(doc, ref);
      const component = isObj(resolved) ? resolved : undefined;
      const key = Object.entries(messages).find(([, v]) => v === component)?.[0] ?? decodeURIComponent(channelMessage.split("/").pop() ?? "");
      if (!component || !key) continue;
      let rule = byMessage.get(key);
      if (!rule) {
        const { props, required } = effectiveHeaders(doc, component);
        const rows: HeaderRule[] = Object.entries(props).map(([name, p]) => ({ name, required: required.includes(name), fill: fillFor(p) }));
        for (const name of required) if (!hasOwn(props, name)) rows.push({ name, required: true, fill: { kind: "none" } });
        rule = { message: key, operations: [], headers: rows, payloadClass: payloadClassOf(doc, component, opts.modelPackage ?? "") };
        byMessage.set(key, rule);
      }
      if (!rule.operations.includes(operationId)) rule.operations.push(operationId);
    }
  }
  return [...byMessage.values()];
}

/**
 * The document for ZenWave's messaging step: header `x-runtime-expression`s removed, so ZenWave's supplier code (which overwrites a
 * caller's value) and its payload getter code (which throws on a missing bean property) never run. Reaches the same header schemas
 * as `headerRules` (component and channel messages, their traits, `$ref`s followed) plus every message trait. Null when there is none.
 */
export function withoutRuntimeExpressions(asyncapiYaml: string): string | null {
  let doc: unknown;
  try { doc = parse(asyncapiYaml); } catch { return null; }
  if (!isObj(doc)) return null;
  const components = isObj(doc.components) ? doc.components : {};
  const channelMessages = isObj(doc.channels) ? Object.values(doc.channels).flatMap((c) => (isObj(c) && isObj(c.messages) ? Object.values(c.messages) : [])) : [];
  const messages = [...(isObj(components.messages) ? Object.values(components.messages) : []), ...channelMessages].map((m) => resolveRef(doc, m)).filter(isObj);
  const traits = isObj(components.messageTraits) ? Object.values(components.messageTraits).filter(isObj) : [];
  let changed = false;
  for (const schema of new Set([...messages.flatMap((m) => headerSchemas(doc, m)), ...traits.flatMap((t) => headerSchemas(doc, { headers: t.headers }))])) {
    if (!isObj(schema.properties)) continue;
    for (const p of Object.values(schema.properties)) if (isObj(p) && RUNTIME_EXPRESSION in p) { delete p[RUNTIME_EXPRESSION]; changed = true; }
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
    case "supplier": return `fillAbsent(builder, headers, ${name}, () -> fromSupplier(${javaString(h.fill.name)}, ${name}, ${h.required}));`;
    case "value": {
      const check = h.fill.constant ? `\n\t\tif (headers.get(${name}) != null && !java.util.Objects.equals(headers.get(${name}), ${h.fill.java})) {\n\t\t\tthrow new IllegalStateException("Header " + ${name} + " must be " + ${h.fill.java});\n\t\t}` : "";
      return `${check ? check.trimStart() + "\n\t\t" : ""}fillAbsent(builder, headers, ${name}, () -> ${h.fill.java});`;
    }
  }
}

/** Text for a Javadoc comment: no comment terminator, unicode escape (processed before lexing) or line break can end or reshape it. */
const javadocSafe = (text: string) => text.replace(/\\/g, "/").replace(/\*\//g, "* /").replace(/[\r\n\u2028\u2029]+/g, " ");

/** One Spring ChannelInterceptor for a message: keeps a caller's header, fills an absent one from its source, rejects a send missing a required header. */
export function renderInterceptor(input: { pkg: string; rule: MessageRule; bindings: string[] }): { className: string; source: string } {
  const className = `${javaClassName(input.rule.message)}HeaderSourcesInterceptor`;
  const patterns = input.bindings.map(javaString).join(", ");
  const fills = input.rule.headers.map(fillCode).filter(Boolean).map((l) => `\t\t${l}`).join("\n");
  const required = input.rule.headers.filter((h) => h.required).map((h) => javaString(h.name)).join(", ");
  // Messages sent on one channel share a binding, so each interceptor acts only on its own payload class.
  const scope = input.rule.payloadClass ? `\t\tif (!(message.getPayload() instanceof ${input.rule.payloadClass})) {\n\t\t\treturn message;\n\t\t}\n` : "";
  const source = `${input.pkg ? `package ${input.pkg};\n\n` : ""}import java.util.function.Supplier;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationContext;
import org.springframework.integration.config.GlobalChannelInterceptor;
import org.springframework.messaging.Message;
import org.springframework.messaging.MessageChannel;
import org.springframework.messaging.MessageHeaders;
import org.springframework.messaging.support.ChannelInterceptor;
import org.springframework.messaging.support.MessageBuilder;
import org.springframework.stereotype.Component;

/**
 * Header value sources of ${javadocSafe(input.rule.message)}, generated from the contract's effective headers.
 * A header the caller supplied is never changed; an absent one is filled from its source; a send still missing a required header fails.
 */
@Component
@GlobalChannelInterceptor(patterns = { ${patterns} })
@jakarta.annotation.Generated(value = "dev.superschema.codegen.header-sources")
public class ${className} implements ChannelInterceptor {

\tprivate static final Logger LOG = LoggerFactory.getLogger(${className}.class);

\tprivate static final String[] REQUIRED = { ${required} };

\tprivate final ApplicationContext applicationContext;

\tpublic ${className}(ApplicationContext applicationContext) {
\t\tthis.applicationContext = applicationContext;
\t}

\t@Override
\tpublic Message<?> preSend(Message<?> message, MessageChannel channel) {
${scope}\t\tMessageHeaders headers = message.getHeaders();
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

\tprivate Object fromSupplier(String beanName, String header, boolean required) {
\t\tObject bean = applicationContext.containsBean(beanName) ? applicationContext.getBean(beanName) : null;
\t\tif (bean instanceof Supplier<?> supplier) {
\t\t\treturn supplier.get();
\t\t}
\t\tString problem = "no Supplier bean named " + beanName + (bean == null ? "" : " (found " + bean.getClass().getName() + ")");
\t\tif (required) {
\t\t\tthrow new IllegalStateException("Missing required header " + header + ": " + problem);
\t\t}
\t\tLOG.warn("Header {} not filled: {}", header, problem);
\t\treturn null;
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
export function headerHelperFiles(input: { asyncapiYaml: string; pkg: string; modelPackage?: string; generated: { path: string; content: string }[] }): { files: { path: string; content: string }[]; notes: string[] } {
  // Both end up in `package …;` / `instanceof …` of generated source: anything but a plain dotted name is refused.
  for (const [label, value] of [["API package", input.pkg], ["model package", input.modelPackage ?? ""]] as const) {
    if (value && !isJavaName(value)) return { files: [], notes: [`Header sources not generated: the ${label} "${value.slice(0, 80)}" is not a valid Java package name`] };
  }
  const bindings = new Map<string, string>();
  for (const f of input.generated) {
    if (!f.path.startsWith("src/main/") || !f.path.endsWith("Producer.java")) continue;
    for (const m of f.content.matchAll(/public String (\w+)BindingName = "([^"]+)";/g)) bindings.set(m[1], m[2]);
  }
  const dir = `src/main/java/${input.pkg.split(".").filter(Boolean).join("/")}`.replace(/\/$/, "");
  const bindingsOf = (rule: MessageRule) => [...new Set(rule.operations.map((op) => bindings.get(op) ?? bindings.get(op.charAt(0).toLowerCase() + op.slice(1)) ?? bindingFallback(op)))];
  const all = sendMessageRules(input.asyncapiYaml, { modelPackage: input.modelPackage }).map((rule) => {
    // The payload class is used only when the generated models really contain it; otherwise it is unknown.
    const simple = rule.payloadClass?.split(".").pop();
    return simple && !input.generated.some((f) => f.path.endsWith(`/${simple}.java`)) ? { ...rule, payloadClass: undefined } : rule;
  });
  // Every send message on a binding is affected by an interceptor on it, whether or not it has headers of its own.
  const sharing = new Map<string, MessageRule[]>();
  for (const rule of all) for (const b of bindingsOf(rule)) sharing.set(b, [...(sharing.get(b) ?? []), rule]);
  const wanted = new Set(headerRules(input.asyncapiYaml).map((r) => r.message));
  const files: { path: string; content: string }[] = [], notes: string[] = [];
  for (const rule of all.filter((r) => wanted.has(r.message))) {
    const names = bindingsOf(rule);
    const others = names.flatMap((b) => sharing.get(b)!).filter((r) => r.message !== rule.message);
    if (!rule.payloadClass && others.length) {
      notes.push(`Header sources not applied to ${rule.message}: its payload class could not be determined and its channel carries other messages`);
      continue;
    }
    const twin = rule.payloadClass ? others.find((r) => r.payloadClass === rule.payloadClass) : undefined;
    if (twin && rule.message < twin.message) notes.push(`Header sources of ${rule.message} and ${twin.message} cannot be told apart: they share a channel and a payload class`);
    const { className, source } = renderInterceptor({ pkg: input.pkg, rule, bindings: names });
    files.push({ path: `${dir}/${className}.java`, content: source });
  }
  return { files, notes };
}
