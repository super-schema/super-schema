import { describe, expect, it } from "vitest";
import { CATALOG_NAME_RULE, catalogNameProblem, eventNameGitAdvice, messageKeyGitAdvice } from "@/lib/events/name-rules";

describe("name rules", () => {
  it.each([["orders", null], ["Order_Placed.v2", null], ["  orders  ", null], ["", null], ["order placed", CATALOG_NAME_RULE], ["orders/v2", CATALOG_NAME_RULE], ["é", CATALOG_NAME_RULE], ["x".repeat(129), CATALOG_NAME_RULE]])(
    "catalog: %s", (name, expected) => expect(catalogNameProblem(name)).toBe(expected),
  );

  it("Git: refuses what cannot name a folder as written; never repeats the catalog's own rule", () => {
    expect(eventNameGitAdvice("Order_Placed")).toBeNull();
    expect(eventNameGitAdvice("AccountActivationDecisionEvent")).toBeNull();
    expect(eventNameGitAdvice(".hidden")).toMatch(/^Git delivery names the event's folder after it\. Use letters/);
    expect(eventNameGitAdvice("a".repeat(101))).toMatch(/up to 100 characters/);
    expect(eventNameGitAdvice("order placed")).toBeNull(); // the catalog's error says it
  });

  it("message keys: a key differing from another only in case, or one that cannot name a file", () => {
    expect(messageKeyGitAdvice("OrderPlaced", ["orderplaced"])).toBe("Git delivery would name this message's files like message orderplaced (names differing only in case clash). Rename one of them.");
    expect(messageKeyGitAdvice("OrderPlaced", ["Order_Placed"])).toBeNull();
    expect(messageKeyGitAdvice("OrderPlaced", ["OrderShipped"])).toBeNull();
    expect(messageKeyGitAdvice(".x", [])).toMatch(/^Git delivery names this message's files after its key\. Use letters/);
  });
});
