# Event deployment

Open **Events → event → Deployments**, or use the **Deployments** link on an event card or row. In **Versions**, **Deploy this version…** keeps the selected released version when opening deployment.

1. Configure tenant environments and connections in **Deployment settings**.
2. Under the product's **Workflows** tab, create a workflow supporting **AsyncAPI (Events)**. Use a generic Git PR or API endpoint connection.
3. Publish an event version (snapshot or release). The working draft cannot be deployed.
4. Select the event version, workflow and environment. **Validate and preview** freezes the published AsyncAPI and shows the exact destination and files. A Git PR writes the event's inputs — each message's payload schema, `<event>.metadata.yaml` (CloudEvents extensions) and one example per message — beside `generated/<event>.event.yaml` on the [repository layout](repository-layout.md), with the event's source document under `.superschema/` and any level configuration file the repository lacks. Code generation is on by default: every tenant-enabled generator is preselected, and you can untick any for this PR. A Git event needs one channel at most and Avro or JSON Schema 2020-12 payloads; versions published before document v2 must be republished.
5. For a Git workflow, optionally pick **Generated code** (Java via ZenWave, Node, Python, Go, .NET, TypeScript, docs and more). Generated code is added to the same PR under the version's `generated/<language>/` folder and listed with the schema files in the review. Tenant admins choose the available generators in **Admin › Workflows › Code generation**; see [code-generation.md](code-generation.md).
6. Review the preview, then explicitly create the Git PR or send to the API. Delivery history records the result and can refresh Git PR status.

The same delivery engine handles entities and events: encrypted tenant connections, product workflow ownership, pinned plans, idempotent execution, permission checks at execution, bounded retries and receipts. Git deployments use the workflow repository and environment branch mapping. An event's schema directory is the kebab-case form of its name (`AccountChanged` → `account-changed`). The default destination version matches the event's released semantic version.

AsyncAPI contracts support Git PR and API endpoint delivery. The Confluent-compatible registry adapter accepts Avro, JSON Schema and Protobuf rather than whole AsyncAPI documents. A Git workflow can also validate the PR files with the destination's Event Schema Central toolkit, for events and entities alike.

**Recorded deployment state** is a manual assertion of the published version (release or snapshot) running in an environment. Expand **Record an environment deployment** to add, replace or remove a record. The matrix compares the recorded version with the latest release. A PR, merge or successful API receipt does not automatically mark an environment deployed; this screen does not query brokers or provision channels.

The generated artifact always comes from the frozen release, with the current internal metadata filtering applied on read. Editing the draft after preview does not replace the reviewed bytes. An unavailable version is never silently replaced with the latest one. A changed workflow, connection, permission, product ownership or pinned plan prevents stale execution.

Database changes are in `20261117160000_event_deployments`: delivery runs have exactly one entity or event subject, and event environment records are stored separately. Event deletion cascades its runs and records. For PGlite, stop the development server before running `npm run db:deploy`, then restart it; the in-process database must have one owner.
