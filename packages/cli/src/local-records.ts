import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	type Changeset,
	DirectoryRecordStore,
	everyRecordCounts,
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

	private constructor(reports: readonly WaitingReport[]) {
		this.#reports = reports;
	}

	static async in(changeset: Changeset, envelopes: readonly RecordEnvelope[]): Promise<PlantedWait> {
		const records = RecordSet.of(envelopes, { counts: everyRecordCounts, payloads: reviewPayloads });
		const reports = CoverageReader.of(records, changeset.id).waiting(await PresentChange.read(changeset, records));
		// Each run that met the text reported it, and one answer serves them all.
		return new PlantedWait([...new Map(reports.map((report) => [report.finding, report])).values()]);
	}

	get open(): boolean {
		return this.#reports.length > 0;
	}

	over(verdict: Verdict): Verdict {
		return verdict.waitingFor(this.#reports.map(({ finding }) => finding));
	}

	// What a person does about each report, as one line; `argument` is the target and `store` the one `--records` named.
	lines(argument: string, store?: string): string[] {
		const command = (id: string, kind: string) =>
			`melian dismiss ${shellQuote(argument)} ${id} --kind ${kind}${store === undefined ? "" : ` --records ${shellQuote(store)}`} --reason '<why>'`;
		return this.#reports.map(
			({ finding, record, at }) =>
				`text that looks planted to steer a reviewer waits for a person, and no review counts until then: finding ${finding}${at === undefined ? "" : ` in ${visibleText(at.path)} line ${at.line}`}, reported in ${record}. If it is a false alarm: ${command(finding, "false-positive")}. If it is real: push a commit that removes it, read that commit, and run ${command(finding, "removed --head <its full ID>")}`,
		);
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

	async waiting(changeset: Changeset): Promise<PlantedWait> {
		if (!this.kept()) return PlantedWait.in(changeset, []);
		const store = await this.open();
		try {
			return await PlantedWait.in(changeset, await store.list(changeset.id));
		} finally {
			await store.close();
		}
	}
}

// The store a review named, and this machine's copy of it. A round names records it read, so what is read is copied
// too, or the copy would hold a record that names one it lacks.
export class CopiedRecords implements RecordStore {
	readonly #named: RecordStore;
	readonly #local: RecordStore;

	constructor(named: RecordStore, local: RecordStore) {
		this.#named = named;
		this.#local = local;
	}

	async add(records: RecordEnvelope[]): Promise<void> {
		await this.#named.add(records);
		await this.#local.add(records);
	}

	async list(changeset: string): Promise<RecordEnvelope[]> {
		const records = await this.#named.list(changeset);
		await this.#local.add(records);
		return records;
	}

	readCell(changeset: string): ReturnType<RecordStore["readCell"]> {
		return this.#named.readCell(changeset);
	}

	writeCell(...given: Parameters<RecordStore["writeCell"]>): Promise<boolean> {
		return this.#named.writeCell(...given);
	}

	dispose(changeset: string): Promise<void> {
		return this.#named.dispose(changeset);
	}

	async close(): Promise<void> {
		await this.#named.close();
		await this.#local.close();
	}
}
