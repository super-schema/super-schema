---
title: "Imported references link to the batch's own entities by id; a domain model can never be a reference target"
author: Jsenjaliya
date: 2026-11-26
branch: main
cost: { minutes: 1, tokens: 1900 }
id: l-1bcf1d4e
scope: repo
status: active
src: agent
touches:
  - src/services/imported-links.ts
  - src/services/imported-entities.ts
  - src/lib/importers/typespec.importer.ts
  - src/lib/codegen/document.ts
---

## Decided
- A multi-model import (TypeSpec, and any importer that writes `referencedEntityName` only) links each name-only reference after the batch is created: to the entity of that name created in the same batch, else the import product's, else the only one in the domain. It is stored by id and qualified name. A name nothing in the domain answers to stays bare.
- A model referenced (directly or transitively) by a recommended entity is recommended as an entity too. Domain "models" (ModelDefinition) take no part in generation, so an entity field that points at a model-only data type resolves to nothing of the import.

## Tried and ruled out
- Changing the closure's legacy bare-name resolution (`resolveTarget`) to prefer the nearest place. Ruled out because legacy rows across domains rely on the tenant-wide match; the fix links at import time instead.

## Watch out
- Before this fix, `Customer.shippingAddress: Address` resolved tenant-wide. With exactly one other `Address` (identity/Common), it silently pointed there and publishing asked to "Publish Address first" for the wrong entity.
- Published event payloads carry rebased refs (`#/components/messages/<m>/payload/schema/$defs/X`). Code-generation input preparation must rewrite those as well as `#/$defs/X`, or jsonschema2pojo types every nested property as `Object`.
- `EventSpecVersion.resolvedSpec` is jsonb, so JSON Schema property order is lost (KD-049).

In the code: src/services/imported-links.ts (linkBatchReferences), src/services/imported-entities.ts, src/lib/importers/typespec.importer.ts (recommendReferencedModels), src/lib/codegen/document.ts (DEFINITION_REF).
