import { entryLimit, listingLimit, tipLimit } from "./state-tree.ts";

const mib = (bytes: number) => (Math.round((bytes / (1024 * 1024)) * 10) / 10).toLocaleString("en-US");

/** How much a record branch's tip holds, against the most the store reads. */
export class TipSize {
	readonly entries: number;
	readonly bytes: number;
	readonly listing: number;

	constructor({
		entries,
		bytes,
		listing,
	}: {
		readonly entries: number;
		readonly bytes: number;
		readonly listing: number;
	}) {
		this.entries = entries;
		this.bytes = bytes;
		this.listing = listing;
	}

	/** What is past half its limit, by name, which the maintainer ruled a person is warned of. */
	pastHalf(): string[] {
		return [
			...(this.entries > entryLimit / 2 ? ["files"] : []),
			...(this.bytes > tipLimit / 2 ? ["bytes of records"] : []),
			...(this.listing > listingLimit / 2 ? ["bytes of listing"] : []),
		];
	}

	render(): string {
		const files = [this.entries, entryLimit].map((count) => count.toLocaleString("en-US"));
		return `${mib(this.bytes)} of ${mib(tipLimit)} MiB of records, ${files.join(" of ")} files and ${mib(this.listing)} of ${mib(listingLimit)} MiB of listing`;
	}
}
