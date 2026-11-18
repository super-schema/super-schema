# Code generation samples

Two AsyncAPI 3.0 contracts and the code Super Schema's generators produce from them: exactly what a deployment PR adds
under `<version>/generated/<generator-id>/`.

| Contract | What it shows |
|----------|---------------|
| `account-changed.asyncapi.yaml` | One channel, one `send` operation, a payload with an enum and a timestamp. |
| `order-placed.asyncapi.yaml` | A Kafka server, message headers, and nested reusable schemas (`OrderItem`, `Money`). |

`generated/<contract>/<generator-id>/` holds the output of every generator installed when it was last regenerated
(currently ZenWave: `zenwave-spring-cloud-streams` and `zenwave-jsonschema-pojo`). Timestamps are normalized to the
publish time, so regenerating produces the same files.

Packages follow the default pattern `com.{tenant}.{domain}.{product}.{schema}` for tenant `acme`. In `order-placed`, the event
and `OrderPlaced`/`OrderItem` belong to *Commerce / Checkout*, while the shared `Money` belongs to *Finance / Billing*, so:

```
order-placed/zenwave-jsonschema-pojo/src/main/java/com/acme/commerce/checkout/orderplaced/OrderPlaced.java   (imports Money)
order-placed/zenwave-jsonschema-pojo/src/main/java/com/acme/commerce/checkout/orderitem/OrderItem.java
order-placed/zenwave-jsonschema-pojo/src/main/java/com/acme/finance/billing/money/Money.java              (owner's package)
```

## Try it in the app

1. **Admin › Workflows › Code generation**: enable e.g. *ZenWave · Spring Cloud Streams* and *ZenWave · JSON Schema POJOs*,
   open **Defaults** to set (and optionally enforce) options, and set your **Package naming** patterns. The server needs
   `CODEGEN_TOOLKIT` (see `docs/code-generation.md`).
2. Import a sample as an event in a product (**Events › Import**), then publish a version (snapshot or release).
3. Under the product's **Workflows**, create a Git workflow that supports **AsyncAPI (Events)**. Pick default generators.
4. On the event's **Deployments** tab, choose the version and workflow, adjust **Generated code** (each option shows where its
   value comes from) and check the **Packages** table (override one schema's package there if needed), then **Validate and
   preview**. The review lists the schema files and one group per generator.

## Regenerate

```bash
scripts/install-codegen-toolkit.sh /opt/codegen
CODEGEN_TOOLKIT=/opt/codegen npx tsx scripts/codegen-samples.ts
```
