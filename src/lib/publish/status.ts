// src/lib/publish/status.ts
// Publish is deploy (spec docs/superpowers/specs/2026-11-26-publish-is-deploy-design.md): the subject a Publish versions and delivers.
// Pure and client-safe.

/** An event (always owned by a product) or a schema (a product's, or the tenant's). */
export type PublishSubject = { kind: "event"; id: string; productId: string } | { kind: "entity"; id: string };
