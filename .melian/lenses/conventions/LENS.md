---
name: conventions
extends: conventions
levels:
  quick: { budget: { tokens: 1m, tools: 30 } }
  deep: { budget: { tokens: 3m, tools: 90 } }
budget: { findings: 50, tokens: 3m, tools: 90 }
# What this lens looks up instead of carrying. Delete `standards` to have it carry every standard again
# (docs/decisions/2026-12-28-a-lens-names-standards-it-looks-up.md).
standards:
  name:
    - docs/guidelines/*.md
    - "AGENTS.md#Agents and the working tree"
    - "AGENTS.md#Working in a cloud session"
    - "AGENTS.md#Delegation and the review loop"
    - "AGENTS.md#Learnings"
---
