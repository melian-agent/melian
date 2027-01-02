import type { ModelFallback, PlannedRoute, StoredDecision, StoredPlan } from "@melian-agent/core";
import { failoverCause } from "./harness.ts";
import type { Stage } from "./telemetry.ts";

function missingCause(route: PlannedRoute) {
	if (
		route.by !== undefined ||
		route.status !== "routed" ||
		!route.wanted ||
		route.models.some((m) => m.model === route.wanted) ||
		(route.acceptOverridden === false && !route.accept?.includes(route.wanted))
	)
		return;
	return route.unknown?.some((m) => m.model === route.wanted)
		? ("not in the catalogue" as const)
		: ("no login" as const);
}

// Only the first failed submission explains why the route moved. Later requests can be tool turns on the same model.
export function fallback(
	stage: Stage,
	plan: StoredPlan | undefined,
	{ failure, decision }: { failure?: string | undefined; decision?: StoredDecision | undefined } = {},
): ModelFallback | undefined {
	if (stage.outcome !== "completed" && stage.outcome !== "ended") return;
	const requests = stage.usage?.requests;
	const refused = decision?.refused?.[0];
	const first = refused?.model.split(" ")[0] ?? requests?.[0]?.model;
	const finished = decision?.model?.split(" ")[0] ?? requests?.at(-1)?.model;
	if (!first || !finished) return;
	let role: ModelFallback["role"];
	let check: string;
	let route: PlannedRoute | undefined;
	switch (stage.name) {
		case "melian.verification.candidate":
			// Verification puts the finder's model last deliberately.
			role = check = "verifier";
			break;
		case "melian.triage": {
			role = check = "triage";
			route = ["light", "medium", "heavy"]
				.map((name) => plan?.tiers.find((t) => t.tier === name))
				.find((t) => t?.status === "routed" && t.models.length);
			break;
		}
		case "melian.walkthrough":
			role = check = "walkthrough";
			route = plan?.tiers.find((t) => t.tier === "light");
			break;
		case "melian.lens": {
			const [name, , level] = stage.subject.split("@");
			const scope = stage.coverage?.scope ?? "";
			const lens = plan?.lenses.find((l) => l.name === name && (l.scope ?? "") === scope);
			const at = lens?.levels.find((l) => l.level === level);
			role = stage.role ?? "lens";
			check = `lens.${name}`;
			// A prober can have a route of its own. The plan only identifies the planner's.
			if (role === "prober") break;
			route = at?.route
				? plan?.lensRoutes?.find((l) => l.lens === name && l.scope === scope)
				: plan?.tiers.find((t) => t.tier === at?.tier);
			break;
		}
		default:
			return;
	}
	const cause = route && missingCause(route);
	if (cause && route?.wanted && route.wanted !== finished && route.models[0]?.model === first)
		return { check, role, wanted: route.wanted, finished, cause };
	const detail = refused?.reason ?? failure;
	if (first === finished || detail === undefined) return;
	return { check, role, wanted: first, finished, cause: failoverCause(detail) ?? "unknown" };
}
