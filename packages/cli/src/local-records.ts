import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	type Changeset,
	DirectoryRecordStore,
	everyRecordCounts,
	type Finding,
	type RecordEnvelope,
	RecordSet,
	type RecordStore,
	reviewPayloads,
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
	// The other findings of planted text this machine's verdict holds unanswered, such as one whose records never landed.
	readonly #own: readonly string[];

	private constructor(reports: readonly WaitingReport[], own: readonly string[]) {
		this.#reports = reports;
		this.#own = own;
	}

	// `verdict` is this machine's own, when it holds one.
	static async in(
		changeset: Changeset,
		envelopes: readonly RecordEnvelope[],
		verdict?: Verdict,
	): Promise<PlantedWait> {
		const records = RecordSet.of(envelopes, { counts: everyRecordCounts, payloads: reviewPayloads });
		const reader = CoverageReader.of(records, changeset.id);
		const present = await PresentChange.read(changeset, records);
		const reports = reader.waiting(present);
		// Each run that met the text reported it, and one answer serves them all.
		const recorded = new Map(reports.map((report) => [report.finding, report]));
		// The verdict says what a person answered here, and the records what a colleague did, by the lines each report cites.
		// Whatever else it holds waits, whether or not a record lacks it.
		const closing = reader.naming(present);
		// An answer that calls the text real leaves its record waiting above.
		const answered = (finding: Finding | undefined) => finding !== undefined && closing(finding).length > 0;
		const own = new Set(
			(verdict?.planted() ?? [])
				.filter(({ id, finding }) => !recorded.has(id) && !answered(finding))
				.map(({ id }) => id),
		);
		return new PlantedWait([...recorded.values()], [...own]);
	}

	get findings(): string[] {
		return [...this.#reports.map(({ finding }) => finding), ...this.#own];
	}

	over(verdict: Verdict): Verdict {
		return verdict.waitingFor(this.findings);
	}

	// What a person does about each report, as one line; `argument` is the target and `store` the one `--records` named.
	lines(argument: string, store?: string): string[] {
		const command = (id: string, kind: string) =>
			`melian dismiss ${shellQuote(argument)} ${id} --kind ${kind}${store === undefined ? "" : ` --records ${shellQuote(store)}`} --reason '<why>'`;
		const own = this.#own.map(
			(finding) =>
				`text that looks planted to steer a reviewer waits for a person, and no review counts until then: finding ${finding}, in this machine's last review. Run melian review ${shellQuote(argument)} again first, which writes any record it lacks, and then answer it with melian dismiss`,
		);
		const recorded = this.#reports.map(
			({ finding, record, at }) =>
				`text that looks planted to steer a reviewer waits for a person, and no review counts until then: finding ${finding}${at === undefined ? "" : ` in ${visibleText(at.path)} line ${at.line}`}, reported in ${record}. If it is a false alarm: ${command(finding, "false-positive")}. If it is real: push a commit that removes it, read that commit, and run ${command(finding, "removed --head <its full ID>")}`,
		);
		return [...recorded, ...own];
	}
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
			return await PlantedWait.in(changeset, await store.list(changeset.id), verdict);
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
