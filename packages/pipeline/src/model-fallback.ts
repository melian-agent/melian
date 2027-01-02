import type { ModelFallback, PlannedRoute, StoredDecision, StoredPlan } from "@melian-agent/core";
import { failoverCause } from "./harness.ts";
import type { Stage } from "./telemetry.ts";

// Only the first failed submission explains why the route moved. Later requests can be tool turns on the same model.
export function fallback(
	stage: Stage,
	plan: StoredPlan | undefined,
	failure?: string,
	decision?: StoredDecision,
): ModelFallback | undefined {
	if (stage.outcome !== "completed" && stage.outcome !== "ended") return;
	const requests = stage.usage?.requests;
	const refused = decision?.refused?.[0];
	const first = refused?.model.split(" ")[0] ?? requests?.[0]?.model;
	const finished = decision?.model?.split(" ")[0] ?? requests?.at(-1)?.model;
	if (!first || !finished) return;
	let role: ModelFallback["role"];
	let check: string;
	let tier: string;
	let route: PlannedRoute | undefined;
	switch (stage.name) {
		case "melian.verification.candidate":
			// Verification puts the finder's model last deliberately.
			role = check = tier = "verifier";
			break;
		case "melian.triage": {
			role = check = "triage";
			const chosen = ["light", "medium", "heavy"]
				.map((name) => plan?.tiers.find((t) => t.tier === name))
				.find((t) => t?.status === "routed" && t.models.length);
			tier = chosen?.tier ?? "triage";
			route = chosen;
			break;
		}
		case "melian.walkthrough":
			role = check = "walkthrough";
			tier = "light";
			route = plan?.tiers.find((t) => t.tier === tier);
			break;
		case "melian.lens": {
			const [name, , level] = stage.subject.split("@");
			const scope = stage.coverage?.scope ?? "";
			const lens = plan?.lenses.find((l) => l.name === name && (l.scope ?? "") === scope);
			const at = lens?.levels.find((l) => l.level === level);
			role = stage.role ?? "lens";
			check = `lens.${name}`;
			tier = at?.route ? "lens" : (at?.tier ?? "lens");
			route = at?.route
				? plan?.lensRoutes?.find((l) => l.lens === name && l.scope === scope)
				: plan?.tiers.find((t) => t.tier === tier);
			break;
		}
		default:
			return;
	}
	const wanted = route?.wanted;
	if (
		route &&
		wanted &&
		wanted !== finished &&
		route.status === "routed" &&
		!(route.acceptOverridden === false && !route.accept?.includes(wanted)) &&
		route.by === undefined &&
		route.models[0]?.model === first &&
		first !== wanted &&
		!route.models.some((m) => m.model === wanted)
	) {
		const cause = route.unknown?.some((m) => m.model === wanted) ? "not in the catalogue" : "no login";
		return { check, role, tier, wanted, finished, cause };
	}
	const detail = refused?.reason ?? failure;
	if (first === finished || detail === undefined) return;
	return { check, role, tier, wanted: first, finished, cause: failoverCause(detail) ?? "unknown" };
}
