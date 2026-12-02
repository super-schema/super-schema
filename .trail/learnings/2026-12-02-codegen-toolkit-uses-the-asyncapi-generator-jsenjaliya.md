---
title: "Codegen toolkit uses the AsyncAPI generator directly, not the AsyncAPI CLI"
author: Jsenjaliya
date: 2026-12-02
branch: feat/exact-event-names
cost: { minutes: 1, tokens: 1703 }
id: l-a1c35d46
scope: repo
status: active
src: agent
touches:
  - tsconfig.json
  - tools/codegen/package.json
  - src/lib/codegen/commands.ts
  - src/lib/codegen/local-runner.ts
---

## Decided
The Node codegen toolkit depends on @asyncapi/generator (bin `ag`) instead of @asyncapi/cli. The CLI was only used for `generate fromTemplate` but drags in AsyncAPI Studio, Next.js, Monaco and Express: ~1.1 GB of the 1.4 GB toolkit. Generator 1.x is what the CLI ran internally; markdown-template 1.6.6 needs generator >=1.15 <2.

## Watch out
- The generator registers ts-node at startup, and ts-node reads the nearest tsconfig.json. Run inside the repo it fails with TS6046 (`--moduleResolution` bundler). The runner works because it runs with cwd in a temp dir; keep it that way.
- A template that needs generator 2.x (e.g. the HTML template) cannot share this pin.

In the code: tools/codegen/package.json, src/lib/codegen/commands.ts (asyncapi-template case), src/lib/codegen/local-runner.ts (cwd: temp directory).
