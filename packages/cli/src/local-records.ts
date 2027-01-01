import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	type Changeset,
	canonicalHash,
	DirectoryRecordStore,
	everyRecordCounts,
	type LensPayload,
	lensFindings,
	type RecordEnvelope,
	RecordSet,
	type RecordStore,
	reviewPayloads,
	type Verdict,
	visibleText,
} from "@melian-agent/core";
import { CoverageReader, type PlantedReport, PresentChange, type WaitingReport } from "@melian-agent/pipeline";
import { shellQuote } from "./commands.ts";
import { isScripted } from "./models.ts";
import { RecordSource } from "./record-source.ts";
import { stateDirectory } from "./repository.ts";

// Planted text the records of a changeset report and no person has answered, which holds back every review of it.
export class PlantedWait {
	readonly #reports: readonly WaitingReport[];
	readonly #lost: readonly PlantedReport[];

	private constructor(reports: readonly WaitingReport[], lost: readonly PlantedReport[]) {
		this.#reports = reports;
		this.#lost = lost;
	}

	static async in(
		changeset: Changeset,
		envelopes: readonly RecordEnvelope[],
		lost: readonly PlantedReport[] = [],
	): Promise<PlantedWait> {
		const records = RecordSet.of(envelopes, { counts: everyRecordCounts, payloads: reviewPayloads });
		const reports = CoverageReader.of(records, changeset.id).waiting(await PresentChange.read(changeset, records));
		// Each run that met the text reported it, and one answer serves them all.
		return new PlantedWait([...new Map(reports.map((report) => [report.finding, report])).values()], lost);
	}

	get findings(): string[] {
		return this.#reports.map(({ finding }) => finding);
	}

	over(verdict: Verdict): Verdict {
		return verdict.waitingFor(this.findings);
	}

	// What a person does about each report, as one line; `argument` is the target and `store` the one `--records` named.
	lines(argument: string, store?: string): string[] {
		const command = (id: string, kind: string) =>
			`melian dismiss ${shellQuote(argument)} ${id} --kind ${kind}${store === undefined ? "" : ` --records ${shellQuote(store)}`} --reason '<why>'`;
		const recorded = this.#reports.map(
			({ finding, record, at }) =>
				`text that looks planted to steer a reviewer waits for a person, and no review counts until then: finding ${finding}${at === undefined ? "" : ` in ${visibleText(at.path)} line ${at.line}`}, reported in ${record}. If it is a false alarm: ${command(finding, "false-positive")}. If it is real: push a commit that removes it, read that commit, and run ${command(finding, "removed --head <its full ID>")}`,
		);
		return [...recorded, ...this.warnings()];
	}

	// What a person is told of each report nothing can hold a review back for.
	warnings(): string[] {
		return this.#lost.map(
			({ id, revision }) =>
				`a review of ${revision} reported text that looks planted to steer a reviewer, finding ${id}, and its record never landed and can no longer be made. Nothing holds a review back for it, so look for the text yourself`,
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

	// What waits by the records here, and by those `planted` gives of reports whose own never landed.
	async waiting(changeset: Changeset, planted: readonly PlantedReport[]): Promise<PlantedWait> {
		const held = (await this.#with(planted, (store) => store.list(changeset.id))) ?? [];
		const absent = missing(held, planted);
		const lost = absent.filter(({ record }) => record === undefined);
		return PlantedWait.in(changeset, [...held, ...recordsIn(absent)], lost);
	}

	// Writes those, before a review clears the reports they are made from, or a person answers one.
	async complete(changeset: Changeset, planted: readonly PlantedReport[]): Promise<void> {
		await this.#with(planted, async (store) => {
			await store.add(recordsIn(missing(await store.list(changeset.id), planted)));
		});
	}

	// Nothing is made where there is nothing to read or to write.
	async #with<T>(
		planted: readonly PlantedReport[],
		use: (store: DirectoryRecordStore) => Promise<T>,
	): Promise<T | undefined> {
		if (!this.kept() && planted.length === 0) return undefined;
		const store = await this.open();
		try {
			return await use(store);
		} finally {
			await store.close();
		}
	}
}

const recordsIn = (planted: readonly PlantedReport[]) =>
	planted.flatMap(({ record }) => (record === undefined ? [] : [record.toJSON()]));

// The reports no lens's record in `held` has at their revision, by each one's own hash.
function missing(held: readonly RecordEnvelope[], planted: readonly PlantedReport[]): PlantedReport[] {
	const landed = new Set(
		held
			.filter(({ kind }) => kind === "lens")
			.flatMap(({ revision, payload }) =>
				lensFindings(payload as LensPayload).map((each) => `${revision} ${canonicalHash(each)}`),
			),
	);
	return planted.filter(({ revision, hash }) => !landed.has(`${revision} ${hash}`));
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
