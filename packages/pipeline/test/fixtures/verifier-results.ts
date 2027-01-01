import type { CheckRecord, SharedRecord } from "@melian-agent/core";
import type { ReviewRecords } from "../../src/review-records.ts";
import { verifierVersion } from "../../src/verification-instructions.ts";

export const verifierPassed: CheckRecord = { name: "verifier", status: "ran", version: verifierVersion };
export const verifierFailed: CheckRecord = { name: "verifier", status: "failed", reason: "no route" };

// One verification record for each check, which judged nothing. A round names its records in ID order, and an ID changes
// with the fixture's commit times, so of sixteen keys the first check takes the lowest ID and any second the highest.
export function verifierResults(records: ReviewRecords, ...checks: [CheckRecord, CheckRecord?]): SharedRecord[] {
	return checks.flatMap((check, index) => {
		if (check === undefined) return [];
		const made = [..."0123456789abcdef"].map((key) =>
			records.verification(key.repeat(64), { shown: [], claims: [], dismissals: [], outcomes: [], check }),
		);
		made.sort((a, b) => (a.id < b.id ? -1 : 1));
		return [made.at(index === 0 ? 0 : -1)!];
	});
}
