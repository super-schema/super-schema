---
title: Rename identity and Avro field aliases
author: Jsenjaliya
date: 2026-11-21
branch: worktree-agent-aa7596b6950f1179b
cost: { minutes: 40, tokens: 673127 }
id: l-d1af20f8
scope: repo
status: active
src: agent
touches:
  - src/lib/diff/field-diff.ts
  - src/lib/field-renames.ts
  - src/lib/typespec-official/closure-emit.ts
---

Fields pair by row id before name, so a rename is a modified field with a name change. The Avro emitter (fork) writes record aliases only, so a renamed field's old name is added as an Avro field alias by a post-pass in closure-emit (every plan). Field.aliases is overloaded: on an enum field it holds the enum symbols, so no rename rule or Avro alias reads it there. The test fixtures' default makeField id is the same for every field, so tests that rename by id must give explicit ids.
