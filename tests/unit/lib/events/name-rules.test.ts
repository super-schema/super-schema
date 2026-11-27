import { describe, expect, it } from "vitest";
import { CATALOG_NAME_RULE, catalogNameProblem, eventNameGitAdvice, messageKeyGitAdvice } from "@/lib/events/name-rules";

describe("name rules", () => {
  it.each([["orders", null], ["Order_Placed.v2", null], ["  orders  ", null], ["", null], ["order placed", CATALOG_NAME_RULE], ["orders/v2", CATALOG_NAME_RULE], ["é", CATALOG_NAME_RULE], ["x".repeat(129), CATALOG_NAME_RULE]])(
    "catalog: %s", (name, expected) => expect(catalogNameProblem(name)).toBe(expected),
  );

  it("Git: refuses what has no letter or digit, or is over 100 characters in kebab-case; never repeats the catalog's own rule", () => {
    expect(eventNameGitAdvice("Order_Placed")).toBeNull();
    expect(eventNameGitAdvice("___")).toBe("Git delivery needs at least one letter or digit in the name.");
    expect(eventNameGitAdvice("a".repeat(101))).toBe("Git delivery needs a name of at most 100 characters (written in kebab-case).");
    expect(eventNameGitAdvice("order placed")).toBeNull(); // the catalog's error says it
  });

  it("message keys: the same kebab-case file name as another message, or none at all", () => {
    expect(messageKeyGitAdvice("OrderPlaced", ["Order_Placed"])).toBe('Git delivery would name this message\'s files "order-placed", the same as message Order_Placed. Rename one of them.');
    expect(messageKeyGitAdvice("OrderPlaced", ["OrderShipped"])).toBeNull();
    expect(messageKeyGitAdvice("_", [])).toBe("Git delivery names this message's files after its key: use at least one letter or digit.");
  });
});
