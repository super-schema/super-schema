import { describe, expect, it } from "vitest";
import { EVENT_IDENTIFIER_RULE, eventIdentifierProblem, eventTitle, identifierStyleOf, toIdentifier } from "@/lib/events/identifier";
import { normalizeEventIdentifier } from "@/lib/events/inputs";

describe("toIdentifier", () => {
  it("lowercases the title's words and joins them in the style asked (kebab-case by default)", () => {
    expect(toIdentifier("Account Activation Decision")).toBe("account-activation-decision");
    expect(toIdentifier("Account Activation Decision", "snake")).toBe("account_activation_decision");
    expect(toIdentifier("Account Activation Decision", "dot")).toBe("account.activation.decision");
  });

  it("splits camel and Pascal case, drops accents and punctuation", () => {
    expect(toIdentifier("AccountActivationDecisionEvent")).toBe("account-activation-decision-event");
    expect(toIdentifier("HTTPServerEvent")).toBe("http-server-event");
    expect(toIdentifier("  Café — order #2 ")).toBe("cafe-order-2");
    expect(toIdentifier("!!!")).toBe("");
  });

  it("cuts to 100 characters and steers clear of Windows device names", () => {
    expect(toIdentifier("a ".repeat(80)).length).toBeLessThanOrEqual(100);
    expect(toIdentifier("con")).toBe("con-event");
  });

  it("always gives an identifier the rule accepts", () => {
    for (const t of ["Order Created", "orderCreated", "x_Y.z", "Ünïcode Event 2"]) expect(eventIdentifierProblem(toIdentifier(t))).toBeNull();
  });
});

describe("eventIdentifierProblem", () => {
  it("accepts lowercase words joined by -, _ or .", () => {
    for (const ok of ["orders", "order-created", "order_created", "com.acme.order.created", "v2"]) expect(eventIdentifierProblem(ok)).toBeNull();
  });

  it("refuses capitals, spaces, doubled or edge separators, and device names", () => {
    for (const bad of ["OrderCreated", "order created", "order--created", "-order", "order.", "a".repeat(101)]) expect(eventIdentifierProblem(bad)).toBe(EVENT_IDENTIFIER_RULE);
    expect(eventIdentifierProblem("nul.events")).toMatch(/reserved device name/);
  });
});

describe("normalizeEventIdentifier", () => {
  it("trims a valid identifier and refuses an invalid one with the generated identifier as the fix", () => {
    expect(normalizeEventIdentifier("  orders ")).toEqual({ success: true, data: "orders" });
    const refused = normalizeEventIdentifier("OrderCreated");
    expect(refused.success).toBe(false);
    if (!refused.success) expect(refused.error).toMatchObject({ code: "VALIDATION_ERROR", suggestedFix: 'Use "order-created".' });
    expect(normalizeEventIdentifier(5).success).toBe(false);
    expect(normalizeEventIdentifier("  ").success).toBe(false);
  });
});

describe("identifierStyleOf / eventTitle", () => {
  it("reads the style from the first separator", () => {
    expect(identifierStyleOf("a-b")).toBe("kebab");
    expect(identifierStyleOf("a_b")).toBe("snake");
    expect(identifierStyleOf("a.b")).toBe("dot");
    expect(identifierStyleOf("ab")).toBe("kebab");
  });

  it("is the info title when set, else the identifier", () => {
    expect(eventTitle("  Orders  ", "orders")).toBe("Orders");
    expect(eventTitle("", "orders")).toBe("orders");
    expect(eventTitle(undefined, "orders")).toBe("orders");
  });
});
