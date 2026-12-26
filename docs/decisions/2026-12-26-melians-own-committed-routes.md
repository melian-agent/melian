# CONFIG-12. Melian's own committed routes

These are the routes in Melian's own root `melian.yaml`, each at `thinking: high` unless said:

- `light` and `medium`: `openai-codex/gpt-5.6-terra`, falling back to `anthropic/claude-sonnet-5-5`;
- `heavy`: `openai-codex/gpt-6.1-sol`, falling back to `anthropic/claude-opus-5-5` and `openai/gpt-5.5`;
- `verifier`: `anthropic/claude-sonnet-5-5`, level unset, falling back to Opus, and accepting also `openai/gpt-5.5` and `openai-codex/gpt-5.6-terra`;
- `lenses.design.route`: `openai-codex/gpt-5.6-sol`, falling back to Opus at `high`.

Each accepts its own models. The light route keeps triage and the walkthrough on. `--no-walkthrough` skips the walkthrough. Committed levels come from measurement against the review of record. They are measured again after a lens's prompt changes, and no check enforces that.

Why: Codex models cost less for the same jobs, and Opus behind them keeps one provider's limits from ending a review. At `low` recall was 24% at $4.04 a change; at `high`, 39% at $6.31.

Decided: `high` on all three tiers: maintainer 2026-11-27 (cs), "Agree to high reasoning", [issue #650](https://github.com/melian-agent/melian/issues/650). Keeping the walkthrough: maintainer, date and place not recorded, and again 2026-12-26 (cs) ([STORAGE-11](2026-12-26-the-walkthrough-runs-beside-the-lenses-two-attempts.md)). Design route: maintainer 2026-10-24 and 2026-10-25, place not recorded. Other values not recorded

Serves: [promise 12, 18](../promises.md).
