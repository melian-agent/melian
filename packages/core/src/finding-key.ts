import { canonicalHash, canonicalJson } from "./record.ts";

/**
 * Which report a judgement is about: the lens record that holds a finding and the hash of the finding as that record
 * holds it. Every claim, check and doubt names a report by this key, so a change to how a report is named changes them all.
 */
export class FindingKey {
	readonly record: string;
	readonly finding: string;
	/** The key as canonical JSON, for a set or a map. */
	readonly text: string;

	private constructor(record: string, finding: string) {
		this.record = record;
		this.finding = finding;
		this.text = canonicalJson([record, finding]);
	}

	/** The key of the finding `stored`, exactly as the lens record `record` holds it. */
	static of(record: string, stored: unknown): FindingKey {
		return new FindingKey(record, canonicalHash(stored));
	}

	/** The key a stored pair names, such as a claim's `from` entry or a handed entry, as a record wrote it. */
	static from(pair: { readonly record: string; readonly finding: string }): FindingKey {
		return new FindingKey(pair.record, pair.finding);
	}

	/** Whether a stored pair, such as a claim's `from` entry, names this report. */
	names(pair: { readonly record: string; readonly finding: string }): boolean {
		return pair.record === this.record && pair.finding === this.finding;
	}

	equals(other: FindingKey): boolean {
		return other.text === this.text;
	}
}
