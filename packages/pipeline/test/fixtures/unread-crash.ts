// Reviews in its own process. The lens ends its turn on `first` with a file unread, the reminder moves to `second`, and
// parks there, so the parent can SIGKILL it inside the reminder.
import { openSqliteStorage } from "../../src/harness.ts";
import { isolatedGitEnv } from "./repo.ts";
import { record } from "./spike.ts";
import { done, limited, reads, unreadReview } from "./unread-scenario.ts";

const [repo, database, log] = process.argv.slice(2) as [string, string, string];
Object.assign(process.env, isolatedGitEnv);
const { review } = await unreadReview(repo, await openSqliteStorage(database), {
	first: [reads("src/a.ts"), done(), limited()],
	second: [
		() => {
			record(log, { event: "reminded" });
			return new Promise(() => setInterval(() => {}, 60_000));
		},
	],
});
await review();
