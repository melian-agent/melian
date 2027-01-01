import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	type Changeset,
	DirectoryRecordStore,
	everyRecordCounts,
	type Finding,
	type LensPayload,
	lensFindings,
	type RecordEnvelope,
	RecordSet,
	type RecordStore,
	reviewPayloads,
	SharedRecord,
	type Verdict,
	visibleText,
} from "@melian-agent/core";
import { CoverageReader, PresentChange, type WaitingReport } from "@melian-agent/pipeline";
import { shellQuote } from "./commands.ts";
import { isScripted } from "./models.ts";
import { RecordSource } from "./record-source.ts";
import { stateDirectory } from "./repository.ts";

// Planted text the records of a changeset report and no person has answered, which holds back every review of it.
export class PlantedWait {
	readonly #reports: readonly WaitingReport[];
	// The findings of planted text the decided verdict holds and no record does, since the writing of them was cut off.
	readonly #unrecorded: readonly string[];

	private constructor(reports: readonly WaitingReport[], unrecorded: readonly string[]) {
		this.#reports = reports;
		this.#unrecorded = unrecorded;
	}

	// `verdict` is this machine's own, when it holds one.
	static async in(
		changeset: Changeset,
		envelopes: readonly RecordEnvelope[],
		verdict?: Verdict,
	): Promise<PlantedWait> {
		const records = RecordSet.of(envelopes, { counts: everyRecordCounts, payloads: reviewPayloads });
		const reports = CoverageReader.of(records, changeset.id).waiting(await PresentChange.read(changeset, records));
		const held = new Set(
			records
				.records()
				.filter(({ kind }) => kind === "lens")
				.flatMap(({ payload }) => lensFindings(payload as LensPayload) as Finding[])
				.map(({ properties }) => properties.id),
		);
		const unrecorded = (verdict?.planted() ?? []).filter((id) => !held.has(id));
		// Each run that met the text reported it, and one answer serves them all.
		return new PlantedWait(
			[...new Map(reports.map((report) => [report.finding, report])).values()],
			[...new Set(unrecorded)],
		);
	}

	get findings(): string[] {
		return [...this.#reports.map(({ finding }) => finding), ...this.#unrecorded];
	}

	over(verdict: Verdict): Verdict {
		return verdict.waitingFor(this.findings);
	}

	// What a person does about each report, as one line; `argument` is the target and `store` the one `--records` named.
	lines(argument: string, store?: string): string[] {
		const command = (id: string, kind: string) =>
			`melian dismiss ${shellQuote(argument)} ${id} --kind ${kind}${store === undefined ? "" : ` --records ${shellQuote(store)}`} --reason '<why>'`;
		const unrecorded = this.#unrecorded.map(
			(finding) =>
				`text that looks planted to steer a reviewer waits for a person, and no review counts until then: finding ${finding}, which this machine's records lack, since a review was cut off before it wrote them. To answer it, run melian review ${shellQuote(argument)} again first, which writes them`,
		);
		const recorded = this.#reports.map(
			({ finding, record, at }) =>
				`text that looks planted to steer a reviewer waits for a person, and no review counts until then: finding ${finding}${at === undefined ? "" : ` in ${visibleText(at.path)} line ${at.line}`}, reported in ${record}. If it is a false alarm: ${command(finding, "false-positive")}. If it is real: push a commit that removes it, read that commit, and run ${command(finding, "removed --head <its full ID>")}`,
		);
		return [...recorded, ...unrecorded];
	}
}

// `envelopes` without each lens's record that no round names. A review writes one as each lens ends and its round last,
// so one cut off leaves reports that no dismissal can name, and after a push nothing could end the wait for them.
function finished(envelopes: readonly RecordEnvelope[]): RecordEnvelope[] {
	const records = envelopes.map((each) => SharedRecord.parseEnvelope(each));
	const named = new Set(records.flatMap((record) => record.manifest()?.read.map(({ id }) => id) ?? []));
	return envelopes.filter((_, index) => records[index]!.kind !== "lens" || named.has(records[index]!.id));
}

// The records every review and dismissal on this machine writes, in Melian's own folder in the clone.
export class LocalRecords {
	readonly #path: string;

	private constructor(path: string) {
		this.#path = path;
	}

	static async of(repoRoot: string, env: NodeJS.ProcessEnv): Promise<LocalRecords> {
		const root = await stateDirectory(repoRoot, env);
		return new LocalRecords(join(root, ...(isScripted(env) ? ["scripted"] : []), "records"));
	}

	// Whether this machine keeps any: a clone last reviewed before Melian kept these has none.
	kept(): boolean {
		return existsSync(this.#path);
	}

	source(repoRoot: string): Promise<RecordSource> {
		return RecordSource.resolve(`dir:${this.#path}`, repoRoot, repoRoot);
	}

	open(): Promise<DirectoryRecordStore> {
		return DirectoryRecordStore.open(this.#path, reviewPayloads);
	}

	// `verdict` is the one this machine holds of the changeset's revision, if any.
	async waiting(changeset: Changeset, verdict?: Verdict): Promise<PlantedWait> {
		if (!this.kept()) return PlantedWait.in(changeset, [], verdict);
		const store = await this.open();
		try {
			return await PlantedWait.in(changeset, finished(await store.list(changeset.id)), verdict);
		} finally {
			await store.close();
		}
	}
}

// The store a review named, and this machine's copy of it. A round names records it read, so what is read is copied
// too, or the copy would hold a record that names one it lacks.
export class CopiedRecords implements Pick<RecordStore, "add" | "list"> {
	readonly #named: RecordStore;
	readonly #local: RecordStore;

	constructor(named: RecordStore, local: RecordStore) {
		this.#named = named;
		this.#local = local;
	}

	async add(records: RecordEnvelope[]): Promise<void> {
		// Here first: a store that fails must not cost this machine what it must wait for.
		await this.#local.add(records);
		await this.#named.add(records);
	}

	async list(changeset: string): Promise<RecordEnvelope[]> {
		const records = await this.#named.list(changeset);
		await this.#local.add(records);
		return records;
	}
}
