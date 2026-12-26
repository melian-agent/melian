# CONFIG-6. Decision models advise, and the fast tier never waits on one

A decision model is a small, cheap model that answers fixed questions with probabilities. Its answers are advisory signals into deterministic policy, "never authority". Melian stores the distribution and applies thresholds in bands.

The fast tier is the short list of checks for quick use. Its decision checks are on by default. With no provider configured, they give way silently to guardrails and static checks, and each `decisions.*` check records an allowed skip.

Why: Such models are cheap, fast and calibrated. The fast tier must never wait on a large language model.

State: partly built. Built: `decisions.*` configuration, the allowed skip, and the `Decider` port with a language-model fallback for triage. Not built: fast-tier semantic checks and decision-model adapters (milestone 4).

Serves: [promise 14, 19](../promises.md).
