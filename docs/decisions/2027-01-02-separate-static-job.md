# Run static tools on a separate machine

Status: the [maintainer ruled on issue #1041](https://github.com/melian-agent/melian/issues/1041#issuecomment-8297422112) that the tools and model logins belong on separate machines. The transfer format and retry behaviour are implementation choices.

Amends: [the shared record decision](2026-11-13-shared-record-behind-a-store-port.md), rule 6 for static checks on a writer's pull request.

## Decision

For an approved pair of commits, run Biome, tsc and Enola on a machine without model logins. A tool can quote its surroundings in a diagnostic. Running it away from the logins keeps those logins out of reach. A tier that runs the head's tests needs a separate arrangement. Refuse it here.

The review runs guardrails itself. It accepts one ordinary record for each static check under the request it computes itself. Missing or refused records fail their checks. Caller data is advisory. Losing it costs the review that context, while the static results stand or fail on their own.

The review machine checks the default branch again before using model logins. If the branch moved during the static job, start a new round. Local reviews still run their checks in place.
