import { describe, expect, it } from "vitest";
import { compileTypeSpecDocument } from "@/lib/compiler/typespec-compiler";
import { mapDocumentToImportResult } from "@/lib/importers/typespec.importer";

// A field typed with a model the same text declares is a reference to that model's entity, by name (as the JSON Schema importer keeps a
// reference to a definition of the same file). It is never stored under the model's name as its type, which is no type of the app.

const importOf = async (text: string) => mapDocumentToImportResult(await compileTypeSpecDocument(text), text);

describe("a TypeSpec import keeps a field typed with a model of the text as a reference to that model", () => {
  it("a property typed with a model is a reference, an array of one an array of references, both by the model's name", async () => {
    const result = await importOf(
      "model Pet { id: string; owner: Owner; tags: Tag[]; }\nmodel Owner { email: string; }\nmodel Tag { label: string; }\n",
    );
    const pet = result.models.find((m) => m.name === "Pet");
    expect(pet?.fields.find((f) => f.name === "owner")).toMatchObject({ type: "reference", referencedEntityName: "Owner" });
    expect(pet?.fields.find((f) => f.name === "tags")).toMatchObject({ type: "array", arrayElementType: "reference", referencedEntityName: "Tag" });
    expect(pet?.fields.find((f) => f.name === "owner")?.danglingRef).toBeUndefined();
  });

  it("a property typed with a declared enum is still an enum field, and a plain scalar keeps its type", async () => {
    const result = await importOf("enum Species { Dog, Cat }\nmodel Pet { species: Species; name: string; }\n");
    const pet = result.models.find((m) => m.name === "Pet");
    expect(pet?.fields.find((f) => f.name === "species")).toMatchObject({ type: "enum", enumName: "Species" });
    expect(pet?.fields.find((f) => f.name === "name")).toMatchObject({ type: "string" });
  });

  it("recommends every model a recommended entity uses (directly or through another) as an entity, so its references have a target", async () => {
    const result = await importOf(
      [
        "model Address { city: string; }",
        "model Customer { @key customerId: string; shippingAddress: Address; }",
        "model OrderLine { sku: string; }",
        "model Order { @key orderId: string; customer: Customer; lines: OrderLine[]; }",
        "model Unused { note: string; }",
      ].join("\n") + "\n",
    );
    const recommended = (name: string) => result.models.find((m) => m.name === name)?.recommendedAsEntity;
    expect(recommended("Order")).toBe(true);
    expect(recommended("Customer")).toBe(true);
    expect(recommended("OrderLine")).toBe(true);
    expect(recommended("Address")).toBe(true);
    // A model no entity uses stays a model.
    expect(recommended("Unused")).toBe(false);
  });

  it("takes a model's and a field's /** doc comment */ as their description, @doc winning when both are written", async () => {
    const result = await importOf('/** A postal address. */\nmodel Address { /** City name. */ city: string; }\n/** comment */\n@doc("decorator")\nmodel B { x: string; }\n');
    const address = result.models.find((m) => m.name === "Address");
    expect(address?.description).toBe("A postal address.");
    expect(address?.fields.find((f) => f.name === "city")?.description).toBe("City name.");
    expect(result.models.find((m) => m.name === "B")?.description).toBe("decorator");
  });
});

