import {
	type CheckPayload,
	canonicalHash,
	canonicalJson,
	type DismissalPayloadV3,
	type FileEntries,
	Finding,
	type FindingPair,
	injectionAttemptRuleId,
	type LensPayload,
	type LensPayloadV3,
	lensFindings,
	type RecordSet,
	recordsNamed,
	type SharedRecord,
	type StoredFinding,
} from "@melian-agent/core";
import { FindingCitation } from "./file-coverage.ts";
import { countedBy, ownAccount } from "./round-account.ts";

type Name = DismissalPayloadV3["sightings"][number];
// Whether a report a deeper run settled counts again, by the record that holds it and its hash there: planted text the
// deeper run could have met voids its word. No round counts one otherwise.
type Again = (report: FindingPair) => boolean;
const never: Again = () => false;

// A report a dismissal names, as the records it names hold it.
export type AnsweredReport = {
	// The lens or check record that holds it, and its hash there, as a coverage answer names a sighting.
	readonly record: string;
	// That record's key, which a lens run's early and final copies share.
	readonly run: string;
	readonly hash: string;
	readonly report: StoredFinding;
	readonly finding: Finding;
	// The revision of the round that made it.
	readonly revision: string;
	// The entries its lens record states of each file it cites; absent where its record states none.
	readonly cited?: readonly FileEntries[];
	// Its record, its round and that round's account.
	readonly relied: readonly string[];
};

// Why a dismissal answers no report, from a closed set, so no record's text is printed.
export type UnansweredReason =
	| "its round is not in the store"
	| "its round names a record the store does not hold"
	| "its round holds no such report"
	| "it is a report of another finding"
	| "no round is named, and only planted text can be named without one"
	| "its round does not count it";

// A dismissal that applies to nothing, since no report it names was found.
export type UnansweredDismissal = {
	readonly record: string;
	readonly finding: string;
	readonly reasons: readonly UnansweredReason[];
};

// A version 3 dismissal with each report it names that was found.
export type NamingDismissal = {
	readonly record: SharedRecord;
	readonly payload: DismissalPayloadV3;
	readonly reports: readonly AnsweredReport[];
};

// The version 3 dismissals of a changeset that no other replaces, each with the reports it answers, by the decision that
// a dismissal names the reports it answers. A record never changes, so a report is looked up in every record the reader
// was given, whichever of them the answer is computed from.
export class AnsweredReports {
	readonly standing: readonly NamingDismissal[];
	readonly unanswered: readonly UnansweredDismissal[];

	private constructor(standing: readonly NamingDismissal[], unanswered: readonly UnansweredDismissal[]) {
		this.standing = standing;
		this.unanswered = unanswered;
	}

	// `changeset`'s dismissals in `records`, their reports looked up in `store`, which holds `records` and more.
	static of(records: RecordSet, changeset: string, store: RecordSet = records, again: Again = never): AnsweredReports {
		const named = records.records().filter((record) => record.changeset === changeset && names(record));
		const byId = new Map(store.records().map((record) => [record.id, record]));
		const found = named
			.filter((record) => !named.some((other) => replaces(other, record)))
			.map((record) => {
				const payload = record.payload as unknown as DismissalPayloadV3;
				return {
					record,
					payload,
					looked: payload.sightings.map((name) => lookUp(store, byId, record, name, again)),
				};
			});
		const all = found.map(({ looked, ...dismissal }) => ({
			...dismissal,
			reports: looked.filter((each) => typeof each !== "string"),
		}));
		const unanswered = found
			.filter(({ looked }) => looked.every((each) => typeof each === "string"))
			.map(({ record, looked }) => ({
				record: record.id,
				finding: record.key,
				reasons: [...new Set(looked as UnansweredReason[])].sort(),
			}));
		return new AnsweredReports(all, unanswered);
	}

	// Whether a dismissal of finding `key` in `changeset` that names a report would find it in `store`.
	static finder(store: RecordSet, changeset: string, again: Again): (key: string, name: Name) => boolean {
		const byId = new Map(store.records().map((record) => [record.id, record]));
		return (key, name) => typeof lookUp(store, byId, { changeset, key }, name, again) !== "string";
	}

	// The standing dismissals of `finding` that call its report no false alarm, each with the false alarm that says it
	// replaces it, `undefined` for none. A person can correct the kind after a push, so where each was made does not matter.
	// One that answers no report the store holds takes nothing back.
	opposing(finding: string): { readonly taken: NamingDismissal; readonly alarm: NamingDismissal | undefined }[] {
		const made = this.standing.filter(({ record }) => record.key === finding);
		const alarms = made.filter(({ payload, reports }) => payload.kind === "false-positive" && reports.length > 0);
		return made
			.filter(({ payload }) => payload.kind !== "false-positive")
			.map((taken) => ({ taken, alarm: alarms.find(({ record }) => record.supersedes.includes(taken.record.id)) }));
	}

	// The standing dismissals by which a person vouched for one version of the change, none that a false alarm takes back.
	vouching(): NamingDismissal[] {
		return this.standing.filter(
			({ record, payload, reports }) =>
				payload.kind === "vouched" &&
				reports.length > 0 &&
				this.opposing(record.key).some(({ taken, alarm }) => taken.record.id === record.id && alarm === undefined),
		);
	}
}

// A dismissal that called planted text real, and the false alarm that takes it back, each with who made it.
export interface TakenBack {
	readonly finding: string;
	readonly record: string;
	readonly by: string;
	readonly alarm: string;
	readonly alarmBy: string;
}

// Whether `record` is a dismissal that names the reports it answers.
export const names = (record: SharedRecord) =>
	record.kind === "dismissal" && (record.payload as { v?: unknown }).v === 3;

// Whether `newer` replaces `older`: it says so, of one finding at one revision, and names every report `older` does, so
// nothing `older` closed is left open by accident.
function replaces(newer: SharedRecord, older: SharedRecord): boolean {
	if (newer.key !== older.key || !newer.supersedes.includes(older.id)) return false;
	const [now, was] = [newer, older].map(({ payload }) => payload as unknown as DismissalPayloadV3) as [
		DismissalPayloadV3,
		DismissalPayloadV3,
	];
	const held = new Set(now.sightings.map((each) => canonicalJson(each)));
	return now.revision === was.revision && was.sightings.every((each) => held.has(canonicalJson(each)));
}

function lookUp(
	store: RecordSet,
	byId: ReadonlyMap<string, SharedRecord>,
	dismissal: Pick<SharedRecord, "changeset" | "key">,
	name: Name,
	again: Again,
): AnsweredReport | UnansweredReason {
	if (name.round === name.record) return unfinished(byId, dismissal, name);
	const round = byId.get(name.round);
	if (round?.kind !== "round" || round.changeset !== dismissal.changeset) return "its round is not in the store";
	const { read } = round.manifest()!;
	const whole = [round, ...read.flatMap(({ id }) => byId.get(id) ?? [])].flatMap(recordsNamed);
	if (store.missing(round).length > 0 || !whole.every((id) => byId.has(id)))
		return "its round names a record the store does not hold";
	const record = read.some(({ id }) => id === name.record) ? byId.get(name.record) : undefined;
	// A round that names a record of another revision never made its reports, whatever it says.
	const report =
		record !== undefined && record.revision === round.revision
			? reportsOf(record).find((each) => canonicalHash(each) === name.finding)
			: undefined;
	if (record === undefined || report === undefined) return "its round holds no such report";
	if (report.properties.id !== dismissal.key) return "it is a report of another finding";
	const finding = Finding.parse(report);
	// An injection attempt voids each read that met it, though a deeper run settled it and no verdict counts it.
	if (!FindingCitation.from(finding).injection && !again(name) && !counted(store, round, record, report, read))
		return "its round does not count it";
	const cited = citedBy(record, name.finding);
	const accounts = read.filter(({ kind }) => kind === "account").map(({ id }) => id);
	return {
		record: record.id,
		run: record.key,
		hash: name.finding,
		report,
		finding,
		revision: round.revision!,
		...(cited === undefined ? {} : { cited }),
		relied: [record.id, round.id, ...accounts],
	};
}

// The report of planted text `name` gives by its record alone, in the round's place. A review cut off before its round
// leaves one, and it waits for a person as any other does. No other report counts without a round, so none is named so.
function unfinished(
	byId: ReadonlyMap<string, SharedRecord>,
	dismissal: Pick<SharedRecord, "changeset" | "key">,
	name: Name,
): AnsweredReport | UnansweredReason {
	const record = byId.get(name.record);
	if (record?.kind !== "lens" || record.changeset !== dismissal.changeset || record.revision === undefined)
		return "its round is not in the store";
	const { payload } = record;
	const sightings = citesEntries(payload as { v?: unknown }) ? (payload as LensPayload).sightings : [];
	const sighting = sightings.find(({ finding }) => canonicalHash(finding) === name.finding);
	if (sighting === undefined) return "its round is not in the store";
	const { finding: report, cited } = sighting as { finding: StoredFinding; cited: readonly FileEntries[] };
	if (report.properties.id !== dismissal.key) return "it is a report of another finding";
	if (report.ruleId !== injectionAttemptRuleId || report.properties.otherClaims !== undefined)
		return "no round is named, and only planted text can be named without one";
	const finding = Finding.parse(report);
	return {
		record: record.id,
		run: record.key,
		hash: name.finding,
		report,
		finding,
		revision: record.revision,
		cited,
		relied: [record.id],
	};
}

// The reports a lens or check record holds, as it holds them; none for another kind.
export function reportsOf({ kind, payload }: SharedRecord): readonly StoredFinding[] {
	if (kind === "lens") return lensFindings(payload as LensPayload | LensPayloadV3) as readonly StoredFinding[];
	return kind === "check" ? ((payload as CheckPayload).sightings as unknown as readonly StoredFinding[]) : [];
}

// The record holds the report, so the find has an answer.
const citedBy = ({ kind, payload }: SharedRecord, hash: string) =>
	kind === "lens" && citesEntries(payload as { v?: unknown })
		? (payload as LensPayload).sightings.find(({ finding }) => canonicalHash(finding) === hash)!.cited
		: undefined;

// Whether the coverage reader counts the report, which needs no account of a lens record, or the round's account does.
function counted(
	store: RecordSet,
	round: SharedRecord,
	record: SharedRecord,
	report: StoredFinding,
	read: readonly { readonly id: string }[],
): boolean {
	const account = ownAccount(store, round);
	if (account !== undefined && countedBy(account)(report)) return true;
	if (record.kind !== "lens" || !citesEntries(record.payload as { v?: unknown })) return false;
	const named = new Set(read.map(({ id }) => id));
	const runs = store.records().filter(({ id }) => named.has(id));
	return keptBy(record.payload as LensPayload, runs)(report.properties.id);
}

// Which findings of a lens run a reader counts, by ID, `beside` being the records named with its own. An escalated run
// restated, refuted or left standing each finding its quick run carried, and only those it left count, as the host's
// verdict counts them. Without the escalated run's record nothing shows that, so all count.
export function keptBy({ outcome }: LensPayload, beside: readonly SharedRecord[]): (id: string) => boolean {
	const escalation = outcome.status === "done" ? outcome.escalation : null;
	if (escalation === null) return () => true;
	const settled = beside.some(({ kind, payload }) => {
		const { name, version, level } = payload as LensPayload;
		return kind === "lens" && `${name}@${version}@${level}` === escalation.to;
	});
	return (id) => !settled || escalation.kept.includes(id);
}

// Whether a lens record's payload is of a version whose sightings state their cited entries.
export const citesEntries = (payload: { v?: unknown }) => payload.v === 4;
