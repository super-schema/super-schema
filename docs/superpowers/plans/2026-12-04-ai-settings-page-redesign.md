# Admin > AI Page Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Provider choice first (radio cards with a live on-device tag); each provider shows only what it needs.

**Architecture:** A `useNanoStatus` hook owns Chrome on-device probe/download state. `NanoStatusPanel` renders from it.
`AiSettingsForm` replaces the provider `<select>` with radio cards, reads the hook for the on-device tag, and renders one of
three sections: on-device, server provider, server environment. The page drops its top-level panel and bench link.

**Tech Stack:** Next.js 16 client components, React 19, Vitest + Testing Library (jsdom).

**Spec:** `docs/superpowers/specs/2026-12-04-ai-settings-page-redesign-design.md`

## Global Constraints

- No change to `ai-config.service.ts`, server actions, or stored data.
- Copy says "this browser" for download/status; download is never tenant-wide.
- Typed credentials are dropped on provider switch (keep).
- Existing copy kept verbatim: "Runs Gemini Nano on-device in each person's Chrome. Nothing is sent to a server." and the
  server-only note "Entity suggestions in the creation wizard and AI import still need a server provider (Ollama, vLLM or custom) for now."

## Review Focus

- Browser without the Prompt API: tag reads "Not supported in this browser", no Download button, Save still works.
- Probe rejects: tag hidden, panel shows the "could not check" message; form still usable.
- Saved provider is a server one but env says builtin (or the reverse): selected card follows the stored provider, summary line follows effective.
- Switching custom → on-device → custom: typed API key not carried back.
- Download fails mid-way: Retry possible (status back to downloadable, tag "Requires download").

---

### Task 1: `useNanoStatus` hook and presentational panel

**Files:**
- Modify: `src/components/custom/admin/NanoStatusPanel.tsx`
- Test: `tests/unit/components/nano-status-panel.test.tsx`

**Interfaces:**
- Produces: `useNanoStatus(): NanoState` where `NanoState = { status: NanoStatus | null; progress: number | null; error: string | null; download: () => Promise<void> }`;
  `nanoTag(status: NanoStatus | null): { label: string; variant: "success" | "warning" | "secondary" | "destructive" } | null`
  (available → "Ready in this browser"/success; downloadable|downloading → "Requires download"/warning;
  unsupported-browser → "Not supported in this browser"/secondary; device-ineligible → "This device can't run it"/secondary;
  error or null → null); `NanoStatusPanel({ nano }: { nano: NanoState })`.

- [ ] Step 1: Update tests: render via a wrapper `function Harness() { return <NanoStatusPanel nano={useNanoStatus()} />; }`; keep existing copy cases; add `nanoTag` table test for each state above.
- [ ] Step 2: Run `npx vitest run tests/unit/components/nano-status-panel.test.tsx` → FAIL (no export).
- [ ] Step 3: Move state/effect/download into `useNanoStatus`; panel takes `nano` prop; add `nanoTag`.
- [ ] Step 4: Re-run → PASS.

### Task 2: Provider cards and per-provider sections

**Files:**
- Modify: `src/components/custom/admin/AiSettingsForm.tsx`, `src/app/(dashboard)/admin/ai/page.tsx`
- Test: `tests/unit/components/ai-settings-form.test.tsx`

**Interfaces:**
- Consumes: `useNanoStatus`, `nanoTag`, `NanoStatusPanel` from Task 1.

- [ ] Step 1: Update tests: helper `pick(name)` clicks `getByRole("radio", { name })`. Card accessible names start with:
  "On-device (Gemini Nano)", "Ollama", "vLLM / OpenAI-compatible", "Custom provider", "Server environment".
  New tests: radios in that order; on-device shows `nano-status`, "Gemini Nano" model text, bench link `/admin/ai/bench`,
  no "Test connection", no Base URL/Model/API key; on-device card shows "Requires download" when probe is downloadable;
  "Server environment" shows no Base URL/Model inputs; summary `ai-settings-effective` still shows provider + source and
  the server-only note when effective is builtin. Mock `@/lib/ai/engine/nano` (probeNano resolves `{ state: "downloadable" }`).
- [ ] Step 2: Run `npx vitest run tests/unit/components/ai-settings-form.test.tsx` → FAIL.
- [ ] Step 3: Implement: `fieldset` legend "Provider" with native radios styled as cards (`has-[:checked]` border-primary);
  on-device card label "On-device (Gemini Nano)" + `Badge` from `nanoTag`; sections as spec; summary becomes one compact block
  above the cards. Page renders only header + `AiSettingsForm`.
- [ ] Step 4: Re-run both test files → PASS; `npx tsc --noEmit -p .` and `npx eslint` on changed files clean.
- [ ] Step 5: Commit spec, plan, code, tests.
