import { describe, expect, it } from "vitest";
import {
  applyNameCase, conventionChannelBindings, conventionServerBindings, DEFAULT_CHANNEL_NAMING, nameWords, renderChannelAddress, templateProblem,
} from "@/lib/events/channel-naming";
import { parseEventPlatform } from "@/types/schemas/event-platform";

const scope = { tenant: "paypal", domain: "compliance", product: "onescm", eventName: "ScmCaseClosed" };

describe("nameWords / applyNameCase", () => {
  it("splits PascalCase, acronyms and separators", () => {
    expect(nameWords("AccountActivationDecisionEvent")).toEqual(["account", "activation", "decision", "event"]);
    expect(nameWords("HTTPRequestSent")).toEqual(["http", "request", "sent"]);
    expect(nameWords("scm-case_closed.v2")).toEqual(["scm", "case", "closed", "v2"]);
  });

  it("writes each case", () => {
    expect(applyNameCase("ScmCaseClosed", "kebab")).toBe("scm-case-closed");
    expect(applyNameCase("scm-case-closed", "snake")).toBe("scm_case_closed");
    expect(applyNameCase("scm-case-closed", "camel")).toBe("scmCaseClosed");
    expect(applyNameCase("scm-case-closed", "pascal")).toBe("ScmCaseClosed");
    expect(applyNameCase("ScmCaseClosed", "as-written")).toBe("ScmCaseClosed");
  });
});

describe("templateProblem", () => {
  it("accepts the default", () => expect(templateProblem(DEFAULT_CHANNEL_NAMING.template)).toBeNull());
  it("refuses unknown placeholders, missing event name, open braces and odd characters", () => {
    expect(templateProblem("{domain}/{team}/{event_name}")).toMatch(/Unknown placeholder \{team\}/);
    expect(templateProblem("{domain}/{product}")).toMatch(/Include \{event_name\}/);
    expect(templateProblem("{domain}/{event_name")).toMatch(/brace/);
    expect(templateProblem("{domain} {event_name}")).toMatch(/letters, digits/);
    expect(templateProblem("  ")).toMatch(/Enter a template/);
  });
});

describe("renderChannelAddress", () => {
  it("renders the default convention per platform", () => {
    expect(renderChannelAddress(DEFAULT_CHANNEL_NAMING, scope, "pulsar")).toMatchObject({ ok: true, address: "persistent://compliance/onescm/scm-case-closed" });
    expect(renderChannelAddress(DEFAULT_CHANNEL_NAMING, scope, "kafka")).toMatchObject({ ok: true, address: "compliance.onescm.scm-case-closed" });
    expect(renderChannelAddress(DEFAULT_CHANNEL_NAMING, scope, "mqtt")).toMatchObject({ ok: true, address: "compliance/onescm/scm-case-closed" });
    expect(renderChannelAddress(DEFAULT_CHANNEL_NAMING, scope, "amqp")).toMatchObject({ ok: true, address: "compliance.onescm.scm-case-closed" });
  });

  it("applies the domain's platform settings only on that platform", () => {
    const kafka = parseEventPlatform({ type: "kafka", kafka: { separator: "_", prefix: "prod" } });
    expect(renderChannelAddress(DEFAULT_CHANNEL_NAMING, scope, "kafka", kafka)).toMatchObject({ address: "prod_compliance_onescm_scm-case-closed" });
    expect(renderChannelAddress(DEFAULT_CHANNEL_NAMING, scope, "pulsar", kafka)).toMatchObject({ address: "persistent://compliance/onescm/scm-case-closed" });
  });

  it("pulsar: overrides replace segments, fill in short templates, and the rest joins the topic", () => {
    const pulsar = parseEventPlatform({ type: "pulsar", pulsar: { persistence: "non-persistent", tenant: "cmp" } });
    expect(renderChannelAddress(DEFAULT_CHANNEL_NAMING, scope, "pulsar", pulsar)).toMatchObject({ address: "non-persistent://cmp/onescm/scm-case-closed" });
    const short = { template: "{product}/{event_name}", eventNameCase: "kebab" as const };
    expect(renderChannelAddress(short, scope, "pulsar")).toMatchObject({ ok: false, message: expect.stringMatching(/tenant and a namespace/) });
    expect(renderChannelAddress(short, scope, "pulsar", pulsar)).toMatchObject({ address: "non-persistent://cmp/onescm/scm-case-closed" });
    const long = { template: "{tenant}/{domain}/{product}/{event_name}", eventNameCase: "kebab" as const };
    expect(renderChannelAddress(long, scope, "pulsar")).toMatchObject({ address: "persistent://paypal/compliance/onescm-scm-case-closed" });
  });

  it("refuses names a platform cannot take, and unusable templates", () => {
    const asWritten = { template: "{domain}/{event_name}", eventNameCase: "as-written" as const };
    expect(renderChannelAddress(asWritten, { ...scope, eventName: "Scm Case" }, "kafka")).toMatchObject({ ok: false });
    expect(renderChannelAddress({ template: "{domain}", eventNameCase: "kebab" }, scope, "kafka")).toMatchObject({ ok: false, message: expect.stringMatching(/not usable/) });
  });
});

describe("convention bindings", () => {
  it("pulsar channel and server bindings come from the rendered address", () => {
    const pulsar = parseEventPlatform({ type: "pulsar" })!;
    const rendered = renderChannelAddress(DEFAULT_CHANNEL_NAMING, scope, "pulsar", pulsar);
    expect(conventionChannelBindings(rendered, "pulsar", pulsar)).toEqual({ pulsar: { namespace: "onescm", persistence: "persistent", bindingVersion: "0.1.0" } });
    expect(conventionServerBindings(rendered, pulsar)).toEqual({ pulsar: { tenant: "compliance", bindingVersion: "0.1.0" } });
  });

  it("kafka channel bindings only when partitions or replicas are set", () => {
    const plain = parseEventPlatform({ type: "kafka" });
    const sized = parseEventPlatform({ type: "kafka", kafka: { partitions: 12, replicas: 3 } });
    const rendered = renderChannelAddress(DEFAULT_CHANNEL_NAMING, scope, "kafka");
    expect(conventionChannelBindings(rendered, "kafka", plain)).toBeUndefined();
    expect(conventionChannelBindings(rendered, "kafka", sized)).toEqual({ kafka: { partitions: 12, replicas: 3, bindingVersion: "0.5.0" } });
  });
});

describe("parseEventPlatform", () => {
  it("drops malformed settings instead of throwing", () => {
    expect(parseEventPlatform({ type: "rabbit" })).toBeUndefined();
    expect(parseEventPlatform(null)).toBeUndefined();
    expect(parseEventPlatform({ type: "pulsar", pulsar: { tenant: "bad name" } })).toBeUndefined();
  });
});
