import { backgroundContext, defineDoc, type Harness, ROOT_CONVERSATION_ID, type Storage } from "./harness.ts";

type OwedReadState = { reads: Record<string, string> };

// Working state: the `melian/state` commit the first attempt of a review with `--owed-from git:` and no plan read, by
// `Revision.key`, so a resume after a crash reads the store as that attempt did. Nothing a decision reads comes from it
// but that commit, and the answer it rebuilds keys the review's lens runs by its hash, so a resume that read other
// records starts afresh.
const OwedReadDocument = defineDoc<OwedReadState>({
	kind: "melian.owed-read",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "current",
	initial: () => ({ reads: {} }),
});

/** The store commit one revision's review with `--owed-from` read first, kept until that review decides. */
export class OwedRead {
	readonly #harness: Harness;
	readonly #revision: string;

	private constructor(harness: Harness, revision: string) {
		this.#harness = harness;
		this.#revision = revision;
	}

	/** The record for `revision`, a `Revision.key`, on `harness`'s root conversation. */
	static of(harness: Harness, revision: string): OwedRead {
		return new OwedRead(harness, revision);
	}

	/**
	 * The commit an earlier attempt of `revision`'s review read, or `undefined` when none is kept, read from `storage`
	 * without opening a harness, so a review reads it before it opens one. The caller owns storage.
	 */
	static async kept(storage: Storage, revision: string): Promise<string | undefined> {
		const { definition } = OwedReadDocument;
		const scope = { kind: "conversation", conversationId: ROOT_CONVERSATION_ID } as const;
		const record = await storage.findDocument({ kind: definition.kind, scope }, "current", backgroundContext);
		if (record === undefined) return undefined;
		const document = await storage.document(record.id, "current", backgroundContext);
		if (document === undefined) return undefined;
		if (document.version !== definition.version)
			throw new Error(`${definition.kind} has version ${document.version}, which this Melian cannot read`);
		return (document.value as OwedReadState).reads[revision];
	}

	/** Keeps `commit` as the one this revision's review read; a resume keeps the commit it read, the first attempt's. */
	async record(commit: string): Promise<void> {
		const root = await this.#harness.root(backgroundContext);
		await root.commit(async (tx) => {
			const document = await tx.doc(OwedReadDocument, root.id);
			document.reads = { ...document.reads, [this.#revision]: commit };
		}, backgroundContext);
	}

	/** Drops the kept commit, once the review decided, so the next review reads the store afresh. */
	async clear(): Promise<void> {
		const root = await this.#harness.root(backgroundContext);
		await root.commit(async (tx) => {
			const document = await tx.doc(OwedReadDocument, root.id);
			const { [this.#revision]: _, ...rest } = document.reads;
			document.reads = rest;
		}, backgroundContext);
	}
}
