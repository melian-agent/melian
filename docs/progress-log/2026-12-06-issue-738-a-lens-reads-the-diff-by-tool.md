For [issue #738](https://github.com/melian-agent/melian/issues/738), a lens with tools no longer has the diff quoted in its prompt. The prompt lists each changed file with its status and its counts of added and removed lines, and the lens reads each diff with the new `read_diff` tool. A probing level's planner reads the same way; its prober reads the plan alone. A lens with no tools, and triage's decider, still get the diff quoted.

Each `read_diff` call records, in its own commit, the rows of the file's diff it delivered whole. A file counts as reached once every row was delivered, over any calls in any order, and never when a row was cut for its length. The stage telemetry carries the files read and the number of calls, and the miss-cause report and the parity loop count a file as reached when the prompt quoted it whole or the lens read it.

The record is an optional field on version 1 of the lens document. A store main wrote before the change, captured by main's own code in `packages/pipeline/test/fixtures/lens-v1/`, reopens with no field and with its files counted as its prompt showed them.

Every lens with tools is asked again once after this merges, since its prompt and its tools changed, and both are in the lens request's key.
