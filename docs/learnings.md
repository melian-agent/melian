# Learnings

What has gone wrong while building Melian, and what to do about it. Each entry names the symptom, the cause, and what to do. [AGENTS.md](../AGENTS.md#learnings) lists the symptoms alone: find yours there, then read the entry of that number here.

Add a new learning last, with the next number, and its symptom to that list. `scripts/learnings.test.mjs` fails when the two differ. Never renumber an entry.

## 1

`npm install` fails with `ETARGET ... No matching version found for <pkg>@<version> with a date before <date>`, or with `ERESOLVE ... Found: <pkg>@undefined`. Cause: `.npmrc` sets `min-release-age=2`, so npm hides releases younger than two days. Pick the newest release older than that, or wait. To take a fresh release anyway, pass `--min-release-age=0` to that one install, never in `.npmrc`, and check the lockfile for anything else younger than two days. `npm ci` installs from the lockfile and does not apply the check, so a lockfile generated with `--min-release-age=0` would pass CI unchanged. `scripts/check-release-age.mjs`, part of `npm run check`, enforces the window instead: it looks up the publish time of every registry entry in `package-lock.json` and fails on anything younger than the `.npmrc` setting, or that resolves outside the npm registry, where it cannot read a publish date. To take a fresh release, add it to `.release-age-exceptions.json` with a reason; an exception that has aged out is harmless. Only npm 11.10.0 or later reads `min-release-age`; npm 10, bundled with every Node 22 release, ignores it without a warning. The root `engines` field and `engine-strict=true` make older npm refuse to install, so on Node 22 run `npm install -g npm@11.19.0` first. CI runs Node 26, whose bundled npm reads it.

## 2

`npm ci` fails with `EBADENGINE ... Not compatible with your version of node/npm: <pkg>`. Cause: `engine-strict=true` applies every dependency's `engines` field, not only the root's, and some dependencies exclude odd-numbered Node releases (Vitest 5 rejects Node 25). CI runs Node 26 alone, the newest LTS line, by [the decision](decisions/2026-12-06-ci-runs-node-26-alone.md); use it where you can. Node 22 and 24 still install, but CI no longer tests them.

## 3

`npm run build`, or `npm pack` in a package, fails with `TS2307: Cannot find module '@melian-agent/<pkg>'` while `npm run check` passes. `dist` is a publish artefact: each package's `prepack` builds it and `postpack` deletes it. Type checking resolves workspace packages from source; the build compiles each package against the declarations of the packages it references. Either the importing package's `tsconfig.build.json` does not list the imported package in `references`, or a `dist` directory was deleted by hand and the package's build-info file in `.tsbuild/` told `tsc -b` that nothing needed rebuilding. Add the reference, or run `npm run clean`, which deletes both. Nothing in development reads `dist`: the shim, Vitest, tsc, and `npm run eval:live` resolve workspace imports to source through the `@melian-agent/source` condition. A `melian` from a clone, or a `node` child process, that runs code you have since changed skipped the condition and read a leftover `dist`; give it the condition, never a build step, and `npm run clean` deletes the leftover.

## 4

Vitest fails with `Cannot find module '.../node_modules/@earendil-works/chord/src/index.ts'` once a test imports a Pi package. Cause: Pi's packages publish a `source` export condition pointing at a `src/` directory they do not ship, and Vite applies a custom condition to every package it resolves, not only the workspace's. Melian's workspace packages use the condition `@melian-agent/source`, set in each `package.json`, `tsconfig.json`, and `vitest.config.ts`. Never name a custom condition something a dependency might also publish; namespace it with the npm scope.

## 5

A Pi Durable test ends early because a scripted tool call never runs. Cause: pi-ai's `fauxAssistantMessage()` defaults to `stopReason: "stop"`, and the harness runs tool calls only from a reply that stopped with `"toolUse"`. Pass `{ stopReason: "toolUse" }` to every fake reply that calls a tool.

## 6

A reviewer flags that a pull request changed a decision but left `docs/design.md` alone. Cause: a brief or plan told the work to propose design changes rather than make them, and that instruction overrode the rule at the top of AGENTS.md. A pull request that changes a decision edits `docs/design.md` in the same pull request, whatever the brief says; a report may explain the change, but it does not replace it.

## 7

On macOS, `tsc` fails with `TS1149 ... differs from already included file name ... only in casing` once one package imports another by name. Cause: the shell's working directory spells the checkout path in a different case from the disk, say `Dev/melian` for `dev/Melian`. `tsconfig.json`'s include globs use the shell's spelling, and the workspace symlink under `node_modules` resolves to the disk's, so tsc sees one file twice. Run `cd "$(pwd -P)"` first; it switches to the spelling on disk. Typing the right spelling is not enough: zsh keeps the old spelling when `cd` names the directory it is already in, so `cd ~/dev/Melian` from `~/Dev/melian` changes nothing.

## 8

A test that spawns `node some-fixture.ts` imports a stale build of another workspace package, or fails with `Cannot find module '.../dist/index.js'` on a clean checkout. Cause: plain Node does not apply the `@melian-agent/source` condition that Vitest and tsc use, so a workspace import resolves to `dist`. Spawn the child with `--conditions=@melian-agent/source`, as `packages/pipeline/test/durable-spike.test.ts` does.

## 9

`gh pr checks` says `no checks reported` after a push, and the pull request shows no runs. Cause: the check workflow runs on `pull_request`, and GitHub runs nothing for a pull request that conflicts with its base, because it cannot build the merge ref. `gh pr view --json mergeable` reads `CONFLICTING`. The merge queue only spares a stacked branch from merging `main` when there is no conflict; merge `main` in and resolve it, then push.

## 10

A lens tool's result arrives cut, with no closing boundary tag and no "read again" note. Cause: Pi Durable cuts every tool result at 50 KB or 2000 lines, keeping the head, unless the tool sets `outputLimits`. Bound what the tool returns below that yourself and set `outputLimits` above your bound, as the lens tools in `packages/pipeline/src/lens-tools.ts` do.

## 11

A `beforeTool` hook does not see a tool call replayed after a crash. Cause: Pi Durable runs `beforeTool` in the tool task's `call` phase only, and a crash after the intent commit resumes in the `execute` phase, which reruns a replay-safe tool directly. `afterTool` does run on that replay, and the model's own retry of the call passes through both. Keep a check that must hold on replay inside the tool's commit, as `report_finding`'s budget check is.

## 12

A model gets a schema error such as `evidence: must be object` and does not know how to fix its call. Cause: Pi Durable validates arguments against the schema before any hook. A tool's `prepareArguments` runs before validation; throw there with a message saying what the argument must be, as `report_finding` does for prose evidence.

## 13

`npm run check` fails in Biome with `Found a nested root configuration`, or `git add -A` warns about `adding embedded git repository`. Cause: another agent's git worktree sits inside the checkout, such as under `.claude/worktrees/`, with its own `biome.json`. Put worktrees in the worktrees folder, never inside the checkout, and unstage an embedded repository with `git rm --cached <path>`. `.gitignore` lists `.claude/worktrees/`, where Claude Code puts agent worktrees, so `git add -A` no longer stages them; Biome still finds their `biome.json` if one sits inside the checkout.

## 14

A gate run passes or fails for code you never touched, and its test count jumps. Cause: agents working in parallel worktrees can share one scratchpad directory, and a helper script with a common name, such as `gate.sh`, was overwritten by another agent and ran `npm run check` in that agent's worktree. Name scratch scripts and logs after your worktree, `cd` to an absolute path inside the script, and print the working directory with the result.

## 15

`tsc` fails with `Type '{ items: Record<string, X> }' does not satisfy the constraint 'JsonObject'` on a `defineDoc`. Cause: Pi Durable requires a document's value to be JSON, and TypeScript never gives an `interface` the implicit index signature that `JsonObject` needs. Declare the stored shapes with `type` aliases, and use mutable arrays, since a `readonly` array is not a `JsonValue[]`.

## 16

A `console.log` in a passing Vitest test prints nothing, so a quick reproduction looks silent. Run it with `npx vitest --run --silent=false <file>`.

## 17

A test or eval that runs lenses on the fake model fails at random, one lens answered with another's reply. Cause: pi-ai's faux provider holds one response queue for the whole collection, and the lens task runs its conversations in parallel, so whichever lens asks first takes the next reply. Script each conversation with `scriptConversations()` from `@melian-agent/pipeline/testing`, which picks the reply by text in the request's system prompt.

## 18

A test whose scripted reply is an error takes seconds and then fails with the wrong message. Cause: Pi Durable retries a failed model request with backoff by default. Open test harnesses with `settings: { retry: { enabled: false } }`.

## 19

`waitForTask()` never resolves for a task created in a commit. Cause: no installed extension defines that task, so the scheduler leaves it `blocked` and waits for a registry change that never comes. Check `harness.inspect()` for a `blocked` state after creating the task, as `reviewChangeset` does, and open review harnesses with `openReviewHarness` or install `lensExtension`.

## 20

A lens over `paths: ["**"]` misses `.github/workflows/ci.yml`. Cause: Node's `path.matchesGlob` does not let `**` or `*` match a name starting with a dot. Lens paths use `matchesGlobs` in `src/pattern.ts`, core's linear-time glob engine, where `**` matches dotfiles; do not swap in `matchesGlob`. Every wildcard matches a newline: git allows one in a file name, and a `.*` that stopped at one let a head name a file so that no lens reviewed it.

## 21

A Pi login that has expired, or a key Pi resolves at use, reads as absent to Melian. Pi's credential store is `auth.json` in Pi's agent directory: `$PI_CODING_AGENT_DIR/auth.json`, or `~/.pi/agent/auth.json`. It is plain JSON, one credential per provider, `{ "type": "api_key", "key" }` or `{ "type": "oauth", "access", "refresh", "expires" }`, written with mode 0600; pi-ai's README documents the shape and Pi's `packages/coding-agent/src/core/auth-storage.ts` is the reference reader. Melian reads it and never writes it. An OAuth login that has expired, or falls inside pi-ai's five-minute refresh window plus two minutes, therefore reads as absent rather than refreshing: providers such as Anthropic rotate the refresh token, and a refresh Melian did not write back would leave Pi holding a dead one. pi-ai's `checkAuth` ignores expiry, so the store has to. A key Pi resolves at use, `!command` or containing `$`, reads as absent, so the provider's environment variable applies.

## 22

A live eval run loaded from a `.env` file fails at once with `node: --env-file= is not allowed in NODE_OPTIONS`. Cause: Node refuses `--env-file` in `NODE_OPTIONS`, so `npm run eval:live` cannot take one. Run `node --conditions=@melian-agent/source --env-file=<file> packages/evals/src/live.ts` with `MELIAN_EVAL_LIVE=1`; the condition resolves the workspace imports to their source, as `npm run eval:live` does, so nothing is built first. The flag keeps the credential out of the shell, its history, and the command line.

## 23

`npx melian` asks the npm registry for a package named `melian`, or the shell says `permission denied`, after `npm ci`. Cause: npm links a workspace package's `bin` only if the file exists at install time, and `npm ci` runs before any build, so a `bin` pointing into `dist/` is never linked; `tsc` also writes files without the executable bit. `packages/cli/bin/melian.js` is a committed, executable shim: in a checkout it runs `src/bin.ts` with the `@melian-agent/source` condition, and in the published tarball, which ships no `src/`, it imports `../dist/bin.js`. Point any new `bin` at a committed shim, never at `dist/`.

## 24

Vitest or tsc fails with `Unterminated regular expression` on a line that looks whole, in a regex or string meant to match control characters. Cause: the file holds a literal U+2028 or U+2029, which JavaScript treats as a line break, because an editing tool wrote the character where the source said `\u2028`. Keep invisible and separator characters as `\uXXXX` escapes in source, and grep for them with `grep -nP '[\x{2028}\x{2029}\x{200b}]'` when a parse error makes no sense.

## 25

A crash fixture that parks on a promise that never settles exits with code 13 before the test can kill it. Cause: Node ends the process with code 13 when a top-level `await` is still pending and the event loop is empty. Keep a timer alive while parked, as `packages/pipeline/test/fixtures/static-crash.ts` does with `setInterval`.

## 26

`git checkout <branch>` fails with `fatal: '<branch>' is already used by worktree`, or `checkout -b` with `a branch named '<branch>' already exists`. Cause: another worktree, often the main checkout, has the branch checked out, and git lets one worktree hold a branch at a time. Work on a local branch started from `origin/<branch>` and push with `git push origin HEAD:<branch>`, a plain push that fails rather than overwrite if the remote moved.

## 27

A review or diff of a stacked pull request fails with `fatal: bad revision '<branch>...<head>'` after its parent merges. Cause: when the parent lands, GitHub retargets the child onto `main` and the parent's branch is deleted, so a command that names the old base by branch no longer resolves. Diff against `origin/main...<head>`, or read the current base with `gh pr view <number> --json baseRefName` first. The retarget also changes the diff with the head unchanged, which is why Melian keys a review by base and head together.

## 28

A test of an interrupted publication passes, but the stale publish task it meant to supersede ran during the next review instead. Cause: `reviewChangeset` calls `harness.resume()`, which resumes every pending task the registry defines, and the test's harness held the publish extension beside the review's. The CLI reviews in a harness without the publish extension and publishes in one with nothing else. A test of what a resumed publish does reviews through a review-only harness and publishes through `openPublishHarness`, as `packages/github/test/publish-crash.test.ts` does.

## 29

`gh pr checks <number> --watch` passes at once after a push, on runs that finished before it. Cause: GitHub can take minutes to move the pull request to the pushed head, longer after a push that first failed with `remote rejected (failure)` and succeeded on retry, and until then the checks are the old head's. Compare `gh pr view <number> --json headRefOid` with the commit you pushed before watching, and confirm the run with `gh run view <id> --json headSha`.

## 30

`.claude/skills/melian/SKILL.md` is a checked-in copy of `skills/claude-code/SKILL.md`, not a symlink, because git writes a symlink as a text file where symlinks are off; after editing the source, copy it over, or the drift test in `packages/cli/test/skills.test.ts` fails.

## 31

`packages/cli/test/skills.test.ts` fails with `expected [ 'N in N' ] to deeply equal []`, or `no in no model is configured ...`, for a skill edit that runs nothing new. Cause: the test reads every inline code span of several words, or of one bare word, as a command, so it can fail on any executable but `melian`. Write a placeholder, a parameter name, or a message Melian prints as prose or in quotes; keep code spans for commands, paths, options, numbers, quoted arguments, environment variable names, and the words `melian doctor` prints.

## 32

A test in `packages/cli/test/cli.test.ts` passes locally and fails on one CI Node version with `Test timed out in 5000ms`. Cause: Vitest's default timeout is five seconds, and a test that spawns `melian`, which loads configuration, lenses, and credentials and runs git and gh, takes longer on a slow runner. Give every `describe` that spawns the CLI `{ timeout: 60_000 }`, as the review suite has.

## 33

A static check fails at random with `git worktree add failed: fatal: failed to read .git/worktrees/tree/commondir`, so a review reads not reviewed. Cause: git reads every registered worktree's `commondir` while adding or listing one, and the static runs on base and head add four worktrees at once, so one can read another's admin directory before that file exists. `Run.worktreeCommand` in `packages/pipeline/src/static.ts` retries on that signature; send any new `git worktree` command through it.

## 34

A Biome plugin's `includes` in `biome.json` matches nothing, so the plugin never runs and the gate stays green. Cause: Biome 2.5 matches a plugin's `includes` against the file's full path, not the path relative to `biome.json` as `files.includes` does, so `packages/*/src/**` never matches. Start each plugin glob, negated ones too, with `**/`, as the `free-domain-function` entry does, and prove a new plugin fires on a scratch file before trusting a clean run.

## 35

`git status` in the main checkout fails with `this operation must be run in a work tree`, `.git/config` holds `core.bare = true`, and a branch such as `feature` holds commits named `base` or `policy` that nobody made. Cause: an agent gated every commit with `git rebase --exec "npm run check"`. Git sets `GIT_DIR` and `GIT_WORK_TREE` for an exec command, and every child inherits them, so every git command the test suite runs on its temporary repositories ran against the real repository instead, whatever directory it ran in. Never gate commits with `git rebase --exec`; check out each commit in a throwaway worktree and run the gate with `GIT_*` unset. Repair with `git config core.bare false` and delete the stray branch; linked worktrees keep working meanwhile.

## 36

CI fails in "Pack, install, and run the published CLI" with npm `E404` for an `@melian-agent/<pkg>` package, while `npm run check` passes. Cause: the published CLI now depends on a workspace package, here `@melian-agent/decisions`, that the step did not install from its tarball, so npm looked for it on the registry, where no `@melian-agent` package is published. The step now installs every tarball `npm run pack` writes, `"$RUNNER_TEMP"/tarballs/*.tgz`; never go back to naming packages there. To check the step locally, extract its `run:` block to a file and run it from the checkout with `RUNNER_TEMP` set to a scratch directory, under `bash --noprofile --norc -eo pipefail`.

## 37

A Codex task run through the Codex companion cannot `git add`, `commit`, or `fetch`, and fails with `index.lock: Operation not permitted`. Before a config change it also had no network. Cause: Codex's workspace-write sandbox denies every write under a `.git` directory, in a worktree and a clone alike, and only its full-access mode lifts that. Run Codex through `scripts/codex-sandboxed.sh <worktree> <model> <prompt-file> [log] [scratch]`, from a linked worktree in the worktrees folder; it exits 64 for the main checkout. It runs `codex exec` in full-access mode inside a seatbelt profile of our own. Writes reach the worktree, scratch, and a per-run temp directory. They reach `objects`, `refs`, and `logs` under `.git`, and the literal state files in the worktree's administrative directory. They reach Codex's session and cache directories too, under `$CODEX_HOME` when set. Hooks, `.git/config`, the administrative directory's `commondir` and `gitdir`, and `~/.codex/config.toml` stay denied. `~/.codex/auth.json` is writable, since Codex rewrites it when it refreshes a login. Each names a program that later runs outside the sandbox, or a git directory that could. Direct repository creation is denied in persistent writable subtrees. A task can rename a repository's parent out of exempt temp storage; [the residual-limits decision](decisions/2026-10-06-codex-sandbox-residual-limits.md) requires the host never run git inside a directory a task created. The per-run directory is exempt, because the script deletes it on exit. Every other subtree denies a `.git` component, in any letter case. It also denies a file named `HEAD` or `commondir`, since a directory holding `HEAD` and `commondir` is a repository too. Seatbelt's `vnode-type` filter limits that deny to files, so a directory named `head` is fine. Git's own `HEAD` writes under `refs` and `logs` are allowed after the deny. The last match wins, and the allow must name the same operations as the deny. The profile denies symlink creation in the worktree outside `node_modules`, and `chflags`. The wrapper kills the task's process group on exit, so a child cannot refill the deleted run directory. The worktree is still writable. Committed hooks and `package.json` scripts stay untrusted until reviewed, and so does a symlink a task wrote. `refs`, `logs`, and `objects` are writable too. The sandbox confines code execution, not repository integrity. A task cannot rebase: `rebase-merge` and `rebase-apply` hold `exec` lines the host would run later. `.git/config` is denied. Push without `-u`. Never set an upstream or add a remote from inside the task. ssh remotes and `~/.npmrc` registry tokens do not work there. Reads and IP networking are open. The profile names its Mach services, so a task cannot start a process through launchd. It allows no unix-domain socket but the DNS resolver's, so a task cannot reach the ssh agent or the Docker daemon. gh's configuration is readable. The keychain is reachable, since gh and git use its token. The sandbox therefore confines writes, not secrets. The task's environment is an allow-list (`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TERM`, `LANG`, `LC_*`, `TZ`, `EDITOR`, `CODEX_*`, `GIT_AUTHOR_*`, `GIT_COMMITTER_*`). The rest is dropped, including `SSH_AUTH_SOCK`. It is macOS only, since it uses `sandbox-exec`, the seatbelt Codex itself runs on. The profile does not limit pushes, so a Codex brief should still tell the task to push only its own branch.

## 38

A test over a long body takes seconds and times out under load, though it passes alone. Cause: a regex on model or finding text that starts with an unbounded class, such as `/([a-z][a-z0-9+.-]*):(?=\/\/)/`, rescans to the end of the text from every start, which is quadratic on a 100 KB run of letters. Anchor on the delimiter, as `/:(?=\/\/)/` does, and time a new `renderProse` rule on `"x".repeat(120_000)`.

## 39

`melian review` run with another branch's build fails with "Document N (melian.verdicts) has newer version X than Y". Cause: Melian shares storage across every worktree of a checkout under the git common directory. A build with an older document version cannot read a changeset a newer branch's build wrote. Review a branch with its own build, or set `MELIAN_STATE_DIR` to a directory of its own for the other build.

## 40

A completed check appears absent from `Harness.inspect`. Cause: inspect lists live tasks only. Assert completed check runs through the durable `ChecksDocument` task index.

## 41

A migrated version-2 lens task loses its valid scrutiny level. Cause: the version-1 migration removes levels to preserve the old producer identity. Branch migrations on `fromVersion`; preserve version-2 levels and checkpoints.

## 42

Targeted CLI storage tests fail under a host-provided state directory. Cause: `MELIAN_STATE_DIR` changes their storage location. Unset it for targeted tests as well as the full gate.

## 43

A remote base changes while a linked worktree's head stays put. Cause: linked worktrees share remote refs, so another fetch advances them. Record the starting SHA and check the base again before delivery.

## 44

`git push` to a queued branch fails with `GH006 ... Branches that are queued for merging cannot be updated`, and `gh pr merge --disable-auto` answers `already queued to merge`. Cause: the merge queue locks a branch once its pull request enters, and the CLI has no dequeue. Either let it land and open a follow-up, or dequeue with `gh api graphql -f query='mutation { dequeuePullRequest(input:{id:"<node id>"}) { mergeQueueEntry { state } } }'`, taking the node id from `gh pr view <number> --json id`. Run Melian's last round before `gh pr ready`, never after queueing.

## 45

A pull request queued and merged after a round that read `Verdict: not reviewed`. Cause: the round script's queue rule counted findings only, and five lenses had failed at a provider's usage limit, leaving none. A queue rule must read the verdict line and proceed only on `Verdict: passed` or `Verdict: findings`. It must also count every acknowledge finding as above advisory, a policy notice included, since each needs a recorded read. `not reviewed` with no findings is the dangerous case.

## 46

A verdict says `findings, blocking`, but every block is a policy notice. Cause: the queue rule treated the verdict label as a hard block. A recorded read can answer such a notice only as Ready and queued says; every other blocking finding still stops the queue.

## 47

A shell script misbehaves or ends oddly after you edited it. Cause: the shell reads a script as it runs, so an in-place edit of a running script moves its read position. Write the new version to a temporary file and `mv` it over the old one.

## 48

A docs-only gate takes fifteen minutes and fails dozens of tests across unrelated files, with timeouts and spawn errors. Cause: seven Codex tasks and their gates ran at once, load average reached 40 to 49, and every spawning test missed its deadline. Watch the load average before launching another lane. A gate that failed under load is rerun whole once the load drops, never validated by two single-file reruns.

## 49

A whole-branch mutation inventory ends at the two-hour task limit with commits unpushed and no report. Cause: the pass pushes once, at the end. Push after each file's commit and append the inventory file as the pass goes, so a cut leaves nothing unpushed and the report can be rebuilt from the file and the commits.

## 50

A coverage sweep fails for want of a provider. Cause: `@vitest/coverage-v8` is not a dependency. Run the sweep through c8 with `npx`, and do not add the provider for one pass.

## 51

A Vitest snapshot update reports fewer files than the command names. Cause: Vitest 5 can consume the first file argument after `-u`, leaving that test outside the run. Put explicit file paths before `--update`, and confirm the reported file count before accepting the update.

## 52

Stryker's initial run fails with `Child process ... exited unexpectedly with exit code null (SIGXFSZ)` and the check reads `toolFailed`. Cause: a file-size limit on the command, `ulimit -f`, applies to every test process Stryker starts, and this suite writes files of 128 MiB. A limit fit for a report ended them. `static.mutation` runs under 1 GiB, which only a runaway write reaches; do not lower it. To see the cause, wrap the checkout's `node_modules/.bin/stryker` in a script that tees its output to a file, run `melian review` with only `static.mutation` in `tiers.full` and `MELIAN_TEST_SCRIPT` set, and restore the link. `static.mutation` is off this repository's tiers from 2026-10-24; the Stryker learnings here still hold for anyone who opts in.

## 53

`static.mutation` reports hundreds of `Survived` mutants on well-tested code, and the report's `testsCompleted` is 0 for them. Cause: Stryker 10.0.0 selects a mutant's covering tests by a regular expression of their names joined with spaces, and Vitest 5 matches it against names joined with " > ", so a test inside a `describe` never ran. `vitest.stryker.config.ts` adds `strykerTestNames` from `scripts/stryker-test-names.mjs`, which lets a space match either separator. A repository on Vitest 5 needs the same, until a Stryker release supports it; to check a report, count mutants with `testsCompleted` of 0.

## 54

A test that needs U+2028 or U+2029 in a string keeps failing review with a literal separator in the source. Cause: `biome check --write` rewrites a `\u2028` escape in a string literal into the character itself, which JavaScript reads as a line break. Build the character with `String.fromCharCode(0x2028)`, and grep for it with the command above after a formatting pass.

## 55

`static.mutation` ends at its timeout with the Stryker process at 0% CPU and `Stryker ran past static.mutation.timeout`, and it looks stalled. Cause: Stryker's main process idles while its workers wait on the child processes the head's tests spawn (git, tsc, node), so CPU says nothing. The run is slow, not stuck: a kept scratch directory with `--reporters json,progress-append-only` showed 20 mutants a minute with two workers, and the dry run alone takes eight minutes. A branch that grows adds mutants until the hour is gone. Raise `concurrency` in `stryker.config.json` before you raise the timeout. A run past its timeout leaves the review not reviewed.

## 56

Three agent runs died of their own process-group test, and a fourth coincided with a user-wide SIGKILL that took down Finder and the session. Cause: code sent `process.kill(-group, "SIGKILL")`, and a group id of 1 makes that `kill(-1)`, every process the user owns. Melian's source and tests never signal a negative pid, 0, -1 or a process group. Terminate by recorded pid: each pid seen as a descendant of the command Melian started, kept with its start time against reuse, SIGTERM then SIGKILL. A watchdog terminates those recorded pids and nothing else. Never run a mutation over code that sends signals; prove its guards on a fake `kill`. The one exception, a file whose only signalling is a bare `ChildProcess.kill()`, is learning 142, which begins "`melian mutants list` lists no mutant". A real-process test spawns its own throwaway controller and kills that controller by its own pid.

## 57

A live measurement inside a Codex seatbelt task reports a missing `.env` file. Cause: the seatbelt hides `.env` from the task. Run live measurements from the coordinator or a Claude agent outside that sandbox.

## 58

A Codex pass passes its gate and Linux CI, then fails on the host with `sandbox-exec: syntax error: illegal token`, or with a path that differs by `/private`. Cause: the Codex seatbelt skips every test that needs `sandbox-exec`, `ps`, or a terminal, and Linux CI never loads the macOS profile, so such a test has never run when the pass reports a green gate. Both a stray closing parenthesis in the seatbelt profile and a temporary root spelt `/var` where the tool printed `/private/var` got through that way on the mutation branch, [pull request #98](https://github.com/melian-agent/melian/pull/98), before it merged. After every Codex pass, run the whole gate on the host, not only the tests the report names as skipped, and resolve temporary roots with `realpathSync` in tests. CI's `test (macos, 26)` job runs those tests too, and `check (macos, 26)` fails unless they passed; once it has run green for a week and the maintainer has made it required, a follow-up drops this host rerun.

## 59

A child process fails with `uv_os_homedir returned ENOENT` inside a sandbox and works outside it. Seen on the mutation branch, [pull request #98](https://github.com/melian-agent/melian/pull/98), while it ran its tests in a seatbelt sandbox. That sandbox is archived at the tag `archive/sandbox-boundary-r5` and no static check runs in one now; the lesson holds for Codex's seatbelt and for any sandbox an agent runs in. Cause: the test or caller built the child's environment by hand and left out `HOME`, so Node fell back to a passwd lookup, which the seatbelt denies. Give every child spawned with a hand-built environment a `HOME`, a scratch directory when the child must not see the real one.

## 60

`melian compare` or `melian findings` fails from inside a Codex task, or reads zero comparisons, with a store that exists. Cause: Melian keeps its store under the git common directory, and the wrapper's seatbelt denies writes there except `objects`, `refs`, and `logs`. Run `melian compare` on the host with the branch's own build, and give a Codex task its inputs as files in the worktree, such as exported findings, instead of the store.

## 61

A Melian round reads `not reviewed` because a lens failed with a refusal as a possible cybersecurity risk. Cause: Codex's content filter refuses a lens on a diff about sandboxes, process termination, or the like, and until [issue #609](https://github.com/melian-agent/melian/issues/609) a refusal failed the lens. Now the lens moves to the next model of its tier, as it does on a usage limit, and its record says which model refused the content and which answered, by [the decision](decisions/2026-11-20-content-filter-refusal-fails-over.md). A round still reads `not reviewed` when every model of the tier refused, and the record says each refused. For a range round, route the one lens to a model that does not refuse: in the throwaway worktree, put `lenses: { <name>: { route: { model: <provider/id> } } }` in an uncommitted `melian.local.yaml`. A preference route over a committed one is recorded as that file's, and a route on a lens the committed files leave unrouted is judged under its committed tiers, so a tier with `acceptOverridden: false` refuses a model outside its `accept`. Check the result with `melian doctor`, which prints each level as on the lens route, and remove the file before you commit anything. A round on a pull request reads routes from the base, so for one of those, add an accepted fallback to the tier on `main`; `melian doctor` warns of each preference key such a round ignores.

## 62

`gh pr view <number> --json autoMergeRequest` reads `null` for a pull request that is in the merge queue. Cause: the field describes auto-merge, which the queue replaces. Read `gh api graphql` with `pullRequest(number: N) { mergeQueueEntry { state position } }` instead.

## 63

A review of record by the Codex companion reads the code but cannot run the tests; Vitest fails with `EPERM` writing its Vite temporary files. Cause: the companion's review sandbox denies those writes. A review of record must run the gate, so it runs where the tests can: a builder's session or the host, never the companion. When Anthropic usage is constrained, `scripts/codex-sandboxed.sh` with a review-only brief is the fallback.

## 64

`melian findings` answers "Melian has no review of <sha>" for a head that was reviewed, and `melian compare stats` counts one pull request as eighteen comparisons. Cause: a range changeset's ID hashes its mode and the canonical names of base and head. A round run from a worktree on the branch stores every round as a revision of one changeset, and `findings` and `compare` reach only its latest revision. A round run from a detached worktree stores each round as its own changeset, keyed by the SHA, so each round addresses itself, but `compare adjudicate` searches only the changeset its range names and the statistics count each round and each recurring finding once. No command compares a past revision of a branch changeset. Rounds on the branch suit a record of the final head; detached rounds suit a record of every round, with one adjudication for each round and each ID it showed. [The readiness questions](readiness-check-questions.md) list the gap.

## 65

A change that fails closed on shallow or unreadable history passes locally and fails CI on every Node version. Cause: the check workflow's `actions/checkout` clones at depth one, so history, and `origin/main`, are absent. Either the workflow fetches what the check needs, as its `origin/main` fetch for the triage gate does, or the checkout step needs `fetch-depth: 0`. Test the fail-closed path on a shallow clone.

## 66

A static tool's log or report goes missing in the middle of a run: `Stryker exited 1: log missing`. Seen on the first form of the mutation branch, [pull request #98](https://github.com/melian-agent/melian/pull/98). Cause: two Melian reviews of one clone ran at once from builds that disagree about the registration format. Every static check starts by removing stale worktrees across the whole clone, and a build recognises a live run only by its own lock reason, `melian-static pid <pid>`, under a `melian-static-` owner directory. A build that locks a run differently looks, to the older build, like a crashed run, and the older build deletes its scratch. The mutation check now locks with that one form and keeps the `melian-static-` prefix, and `packages/pipeline/test/mutation-static.test.ts` runs main's cleanup, copied verbatim into `test/fixtures/stale-worktrees-v1.ts`, against a parked mutation run. The registration format is a stored shape shared by every build that reviews the clone. Never change the lock form or the owner-directory prefix without that test. A run that does lose its scratch now fails with `worktreeFailed`, names the files that are gone and says another process removed them.

## 67

A decision that says it supersedes another "only for X" silently drops the target's other clauses. Cause: the index retires a superseded decision whole. Use `Amends: <target link>, <scope>` for a narrow change. Both files stay active, and the amendment wins where they conflict. Existing partial `Supersedes:` declarations still retire whole decisions. A retired file can never be amended, so step 26's audit restated what they lost in new `2026-11-08-restore-*` decisions, except where another active decision already said it. They yield to every other active decision and declare no edge, because an amendment would win over the heads it restores and tie them together. A whole replacement uses `Supersedes:` and restates every surviving clause.

## 68

A test run you interrupted leaves a child process alive, found later by its parent id of 1 and still holding CPU or a lock. Cause: a test that parks a long-lived child, to prove a kill or a timeout, never stopped it when Vitest was cut off. A test that starts a long-lived child records its pid and stops it by that pid in `finally`, and its fixture exits on its own after a bounded time. Never reap it by name or pattern, or with a group signal.

## 69

A live eval scores a golden `unjudged`, or a clean golden draws a finding, and the score line says nothing more. Run it again with `MELIAN_EVAL_SHOW=1`, which prints the rendered review: the finding with the verifier's reason, or the checks that did not run. On [pull request #114](https://github.com/melian-agent/melian/pull/114) the unjudged verdicts were provider errors, and the clean golden's finding was right: its hand-written version check passed `>=022`, which `semver` refuses. Check a fixture that re-derives a dependency's answer against the dependency itself, over a grid of inputs, before calling it clean. npm bundles `semver` under its own `node_modules`, so no install is needed.

## 70

A finding ignores a nearer file's table, or keeps a farther file's ceiling. Cause: it was resolved under a merged configuration alone. `resolution` does not merge: the nearest file that speaks decides a finding whole. `finding.resolve` reads each file's own layer from `loadConfig`'s `resolutionLayers`; without layers, the table stands for one file that wrote all of it. Resolve through the pipeline's `configsFor`, which also reads each lens's declared default.

## 71

A guardrails test of a base `melian.yaml` that does not parse fails with `ConfigError` before any finding. Cause: a path's policy is read from the base, and an unreadable policy fails the whole check. To test "the base side does not parse" for the resolution notice, break a base `LENS.md`, which the guardrails do not load as policy.

## 72

A corpus-wide test in `packages/evals/test/goldens.test.ts` fails on a file under `goldens/resolution/`. Cause: those goldens run no lens, so their `LENS.golden.md` files declare scripted lenses and their policy sets no tiers. The tests skip them through `ofLensCorpus`; a new corpus rule must say which corpus it covers.

## 73

A golden snapshot written on its first run passes with whatever the code printed. Hold the outcome by hand beside it, as a resolution golden's `expect` and `doctor` do. Writing those first caught two `melian doctor` lines nobody had predicted.

## 74

A second Stryker starts after `static.mutation` passes its timeout, and writes into a scratch directory that was already torn down. Cause: the runner waited for Stryker with `spawnSync`, and Vitest's listing had installed a SIGTERM handler; a handled signal is held until a synchronous wait returns, so the runner outlived the Stryker the supervisor stopped, saw a failed run and started the whole-suite repeat, which no one had recorded. A process the supervisor must be able to end exits on SIGTERM itself and waits for its children without blocking. To see it, follow the log with `tail -f` and look for the repeat marker after the timeout.

## 75

`static.mutation` reads `skipped` with a reason that starts "the head is from a fork", and the review is not reviewed. Cause: the check runs the head's own tests unconfined, so the host decides whether it may: a head a writer pushed to the base repository, or one the reviewer vouches for with `--trust-head`. A fork's head waits for milestone 3's credential-free Actions job. In a test, pass `writer: { trusted: true, by: "reviewer" }` to `runChecks` or `headCode: "reviewer"` to `runStaticTool`.

## 76

`static.mutation` reads `skipped` on your own branch with "pass --trust-head if you have read this code". Cause: no git metadata says whose code a committed head is. An upstream, a branch fetched from `pull/N/head`, a branch that pulled a fork, and an author email can each carry a fork's commits; three review rounds on [pull request #98](https://github.com/melian-agent/melian/pull/98) found one each. Pass `--trust-head` for code you have read. Never infer trust from git configuration again.

## 77

`static.mutation` fails or skips with Stryker's "Initial test run timed out" well inside Melian's timeout. Cause: Stryker ends a dry run at its own `dryRunTimeoutMinutes`, and the related run on [pull request #98](https://github.com/melian-agent/melian/pull/98) hit the configuration's 20 minutes. The runner now sets it from `static.mutation.timeout`, in whole minutes rounded up; do not copy the configuration's value over it.

## 78

Each round finds a new instance of a defect the last fix pass closed, and the round count climbs. Cause: the code re-derives by hand what an authority answers, or keys a rule on something the head controls, so each fix covers one more shape. [Pull request #102](https://github.com/melian-agent/melian/pull/102) rebuilt Markdown lines by hand for eighteen rounds. [Pull request #98](https://github.com/melian-agent/melian/pull/98) hand-parsed Vitest's configuration for four rounds, and inferred whose code a head is from git metadata for four more. [Pull request #116](https://github.com/melian-agent/melian/pull/116) matched names in text to re-scope a finding for five reviews. [Pull request #112](https://github.com/melian-agent/melian/pull/112) spent three passes on an unconfined fallback. After two consecutive rounds with a new instance of one class, stop and raise the class as a design question, as Converging in AGENTS.md says.

## 79

A round's findings sit on lines the previous fix pass wrote. Cause: a fix pass adds code, and new code is what the next round reads hardest. On [pull request #114](https://github.com/melian-agent/melian/pull/114), every finding above advisory after round two was untested behaviour in runner code the last pass had added. On [pull request #112](https://github.com/melian-agent/melian/pull/112), round five's block and all four acknowledges were in code from the last two passes. Fix with the least new code, name the files and lines a pass may touch, and run the mutation check on the fix commits before pushing.

## 80

A fix pass implements a coordinator's ruling, and the next round blocks on the ruling itself. Cause: a ruling on trust or blocking behaviour went straight to a pass with nobody trying to break it. Four rulings each cost a round. "Biome and tsc only read the repository", so they could run unconfined: on [pull request #112](https://github.com/melian-agent/melian/pull/112) the review of record then had Biome follow a head `biome.json`'s `extends` to an absolute path and echo the reviewer's file into the stored error; [pull request #282](https://github.com/melian-agent/melian/pull/282) closed it for [issue #281](https://github.com/melian-agent/melian/issues/281), as learning 111 says. "Drop diagnostics naming an outside path": the next round showed an introduced tsc error that names a missing outside module turning into a clean review. "Acknowledge gates the merge": no `acknowledge` finding fails the published status, and [pull request #117](https://github.com/melian-agent/melian/pull/117) spent rounds on a gate that did not exist. "A branch with no upstream is the reviewer's own": round eight on [pull request #98](https://github.com/melian-agent/melian/pull/98) showed that `git fetch origin pull/N/head:pr-N` makes such a branch from a fork's commits. Give each such ruling a short attacking review before the pass.

## 81

Rounds take one to two hours, and reviewers read a sample of the change. Cause: the pull request is too large to review whole. [Pull request #98](https://github.com/melian-agent/melian/pull/98) reached 13,000 changed lines; its rounds took 2,500 to 8,466 seconds, and its reviewers sampled and hit their caller-query caps. Split from it at about 2,400 lines, [pull request #112](https://github.com/melian-agent/melian/pull/112) ran rounds of 247 to 717 seconds. Split any pull request over about 3,000 changed lines before its first round.

## 82

Rounds come back clean on a trust surface, and the review of record finds a P1. Cause: a lens reads and searches; it does not try the boundary. The Opus reviews of record found what rounds missed by running probes. On [pull request #112](https://github.com/melian-agent/melian/pull/112) a compiled probe read other processes' environments through `sysctl`. On [pull request #116](https://github.com/melian-agent/melian/pull/116) a captured first request showed the verifier was never given the severity it was asked to lower. On [pull request #117](https://github.com/melian-agent/melian/pull/117) precedence worked by hand through the real loader showed a merge lowering what blocks. A review of record on a trust surface attacks with probes and runs them.

## 83

A round finds a new defect in code no fix pass touched, after an earlier round passed it. Cause: lenses sample what they read, so each round reads a different part of unchanged code. On [pull request #116](https://github.com/melian-agent/melian/pull/116), the late rounds found untested paths one at a time in code that had not changed for several rounds. On [pull request #117](https://github.com/melian-agent/melian/pull/117), round three raised nothing on the superseding decision and round four raised it again. One clean round is not convergence. One more full round at the end was the net for that until 2026-12-24, when the maintainer gave it up for the cost, as [the decision of that day](decisions/2026-12-24-a-pull-request-merges-on-one-full-review-and-its-fixes.md) says.

## 84

A Melian round on a record-only branch read `Verdict: not reviewed`, with `lens.conventions ended at careful: its findings budget of 8 ran out`. Cause: hand-written comparison and run records carry many P3 writing-rule breaches, and the `conventions` lens spent its findings budget before it finished. Since [issue #656](https://github.com/melian-agent/melian/issues/656), every findings budget is 50, and a lens that reaches any budget counts as run with a `stopped short` note, by [the decision](decisions/2026-11-29-a-budget-end-counts-with-a-note.md). Read that note: the lens may have left a defect unreported in what it did not reach.

## 85

Lens precision moves after a Pi upgrade with no prompt change. Cause: before Pi Durable 1.1.0, Melian committed the user input before the system prompt rendered, so openai-codex received each lens brief as a trailing developer message, with "You are a helpful assistant." as its instructions. Every live measurement before [pull request #136](https://github.com/melian-agent/melian/pull/136) ran that way; from 1.1.0 the brief is the system instructions. Before and after any Pi upgrade, capture the request at the provider boundary and measure the lenses again.

## 86

A `mutation/untested-behaviour` finding comes back on a line a builder reported as killed. Cause: the finding's ID names a line, not a mutant, and a line can hold several. On [pull request #135](https://github.com/melian-agent/melian/pull/135), `telemetry.ts` lines 35 and 213 each held a killed mutant and a surviving one. Kill the exact mutation the finding names, by its mutator and replacement, and read the round's text, not the ID alone.

## 87

A builder's hand mutation inventory said every guard was killed, and the next full round found many survivors: 12 on [pull request #131](https://github.com/melian-agent/melian/pull/131) and 38 on [pull request #135](https://github.com/melian-agent/melian/pull/135). Cause: that inventory listed only the mutations its author thought of, and Stryker tried them all. `scripts/enumerate-mutants.mjs` now lists Stryker's own mutants, so the enumeration-first inventory covers what Stryker would try. Do not run `static.mutation` or Stryker before a round: a cold run takes half an hour to two hours and proves nothing the inventory's recorded runs do not. It stays an opt-in for a reviewer, as [the scope decision](decisions/2026-11-04-mutation-proof-scope.md) says.

## 88

A pull request leaves the merge queue on a conflict in a task or document definition's `version`. Cause: two parallel pull requests bumped the same definition to the same next version for different fields. `melian.adjudication` did, on [pull request #131](https://github.com/melian-agent/melian/pull/131) (`files`) and [pull request #135](https://github.com/melian-agent/melian/pull/135) (`legacyTiming`). The second to land takes the next version, migrates both earlier shapes, and adds a reopen test from a fixture the first's real code recorded.

## 89

A reopened untrusted publication reads as trusted. Cause: the publish task's version-3 migration ran version-2 input through the version-1 conversion and dropped `publishedBy`, on [pull request #135](https://github.com/melian-agent/melian/pull/135). It is the second instance of learning 41, on the lens task. A migration over more than one older version branches on `fromVersion` wherever the versions need different conversions. A conversion identical for every source version needs no branch. Either way, each version it accepts has a reopen test written from that version's own code.

## 90

Dismissals recorded on a round fail to re-decide the verdict. Cause: the verdict's policy fingerprint includes the round's overrides, so a dismissal made under different overrides does not match. Dismiss an equivalent mutant with a one-line reason, under the same overrides as its round. Then rerun the round under those overrides. The coordinator did this on [pull request #125](https://github.com/melian-agent/melian/pull/125), [pull request #131](https://github.com/melian-agent/melian/pull/131) and [pull request #135](https://github.com/melian-agent/melian/pull/135).

## 91

A Codex task stops part-way with "Selected model is at capacity". Cause: the provider ran out of capacity mid-run, so the worktree can hold a commit plus uncommitted work. Check the worktree with `git status` and `git log` before retrying. Retry once after a pause. On a second failure, hand the rest to another builder with the exact state: the commits made, the files left uncommitted, and the step the task reached.

## 92

A builder's report, or the equivalence reasons a dismissal needs, vanish when the coordinator removes the worktree. Cause: the report sat under the worktree's `tmp/`, and `git worktree remove` deletes the directory. Write such a report outside the worktree. A Codex task's sandbox allows writes only to its scratch directory, so name that as the report's path in the brief.

## 93

A dismissal recorded on a round from a detached worktree does not carry to the next head. Cause: a detached round stores each head as its own changeset, so a dismissal belongs to that head's changeset alone. Dismiss on the final head, after its final round, and rerun that round's verdict as the dismissal learning above says.

## 94

A script that lists a round's acknowledge and block findings misses a trust-floor finding. Cause: it matched severity lines with `P[0-2] `, and a finding the verifier lowered prints as `P3, lowered from P2`. Match every severity line, then filter on the resolution, not on the printed severity alone.

## 95

A live comparison reports a lens as meeting or missing the precision bar from the per-golden mean. Cause: the bar in [the evals guideline](guidelines/evals.md#scoring) is the corpus micro-average, which `scoreCorpus` computes by pooling counts across a lens's goldens, and a mean of per-golden precision weights a small golden as much as a large one. Recompute the corpus precision and recall from the counts, and never report a mean of per-golden scores as the pass score.

## 96

A live telemetry line shows a high opening effort for a model at every requested level. Cause: for an adapter that reports a managed-effort capability, the opening body's effort may not be the level used; the requested level can arrive later in the conversation. The provider-reported level is the authority. Read it, and treat the opening effort as a capture limit, not a measurement. The dated run record names the models and the payload shape.

## 97

Every queued pull request leaves the merge queue at once, with the merge-group audit step, `scripts/check-audit.mjs`, failing on code nobody changed. Cause: a new high-severity advisory on a dependency fails the audit in every merge-group run, whatever the pull request holds. Fix the dependency in its own pull request first, which [pull request #160](https://github.com/melian-agent/melian/pull/160) did for Vite, then requeue the others. When no fixed release exists, the last learning on the audit says what to do.

## 98

A Codex pass stops on a brief's "stop if an existing test must change" when the change is mechanical. Cause: a bump of a stored version changes the test that asserts that version number, and a rule that introduces a new input makes an old test supply it while its outcome stays the same; the pass read both as stops. Say in the brief that a version-number assertion the pass's own bump changes, and a test supplying a new input the rule introduces with its outcome unchanged, are not stops. Any other changed assertion still is.

## 99

`packages/decisions/test/decision-files.test.ts` fails during a loaded gate with `expected '[ACTIVE] docs/decisions/amendment.md …' to contain '[INACTIVE; superseded by …'`, and passes alone (184 of 184). Cause: the test before it timed out at 60 seconds and left its fixture, and the next test's assertion read that fixture. Rerun the gate whole once the load drops. A failure that follows a timeout in the same file is that timeout's, not its own.

## 100

A Melian round looks clean, yet survivors sit above the trailing findings. Cause: the round's last lines show only the trailing findings, and the rest go unread. On [pull request #167](https://github.com/melian-agent/melian/pull/167), two survivors at `publish.ts:380-382` were missed for a round because only the tail of the output was read. Read every finding line, for example `grep -nE '^\s+P[0-3]'` over the whole output, before deciding a round is clean.

## 101

`static.mutation` reports a `Survived` mutant on a module-level constant, such as a regular expression or an arrow passed at load to `defineDoc`, that a test kills by hand, and its test file is missing from the finding's list of test files Stryker ran. Cause: Stryker passes the mutated file to Vitest's `related` filter, which keeps only test files whose static imports or literal dynamic imports reach it. An `import type` is erased and `vi.importActual(...)` is a call, not an import, so a test that reaches the module only through those never runs, and the mutant survives on whichever unrelated tests reload it. On [pull request #165](https://github.com/melian-agent/melian/pull/165), `packages/pipeline/test/mutation-paths.test.ts` reloaded its module with `vi.importActual` inside each test, and its 16 mutants survived; [issue #169](https://github.com/melian-agent/melian/issues/169) has the evidence. Reload with `vi.resetModules()` and a literal `await import("../src/<module>.ts")` inside the test, as the Code section allows. Under `ignoreStatic: true`, a call in a `beforeAll` hook or a `describe` body counts as outside any test too; move it into the test. The interim rule of dismissing such a survivor on a hand-killed mutation is retired: every case this repository has met is reachable by one of those two moves.

## 102

The pull request that adds `.github/workflows/melian-review-group.yml` fails its own merge group with `Unknown option '--head'`. Cause: the job checks out `merge_group.base_sha` and runs the base's `melian`, which does not yet have `status merge-group`. It happens once, to the pull request that introduces the command, and nothing requires `melian/review` yet. Seen on [pull request #168](https://github.com/melian-agent/melian/pull/168).

## 103

`gh pr create --base <parent branch>` fails for a stacked branch after the parent merged. Cause: GitHub deletes a merged pull request's branch, so the base no longer exists. Check `git ls-remote --heads origin <parent branch>` first and open against `main`; the diff is the stacked work alone, because the parent's commits are already on `main`.

## 104

A round on a pull request still runs a check that `main` has dropped from its tiers. On [pull request #186](https://github.com/melian-agent/melian/pull/186), `static.mutation` ran after [pull request #187](https://github.com/melian-agent/melian/pull/187) removed it, and its Stryker dry run timed out and left the review not reviewed. Cause: Melian reads a pull request's policy from its base, the merge base with `main`, so a branch cut before a tier change keeps the old tiers. A local tier override cannot drop a base tier check. Merge `main` into the branch, never rebase, and push before the round.

## 105

A Biome Grit plugin that matches text never sees a comment, and `\p{Extended_Pictographic}` flags `©` and `™`. Cause: Grit matches syntax nodes, and comments are trivia that belong to none; the Extended_Pictographic property covers text symbols that render without colour. `biome/literal-emoji.grit` matches string, template, regex, member-name, type and JSX literals against `\p{Emoji_Presentation}` or a variation selector, `\u{FE0F}`. An emoji in a comment falls to the writing rules in AGENTS.md, not to the plugin.

## 106

`node scripts/enumerate-mutants.mjs` fails with `EAGAIN: resource temporarily unavailable, read` at `instrument-mutants.mjs:4`, and writes no inventory. Cause: the enumerator pipes every changed file to the instrumenter in one `execFileSync` input, and the instrumenter reads it with `readFileSync(0)`, which on macOS fails once the input outgrows the pipe's buffer, here about 130 KB across four files. Until the script is fixed, read standard input as a stream in a local, uncommitted copy of `instrument-mutants.mjs` (`for await (const chunk of process.stdin)`), and restore the file before committing.

## 107

A commit changes every `.melian/lenses/*/LENS.md` by one budget line that nobody wrote. Cause: a Melian round was running in that worktree, and the round's overrides rewrite each lens file's budget until the round restores them, so `git add -A` staged them. Never commit in a worktree while a round runs there; stage named paths, and read `git show --stat HEAD` before pushing.

## 108

`packages/pipeline/test/rounds.test.ts` fails with `expected 13 to be 9` after an edit to the verifier's instructions, and passes on `main`. Cause: a verdict's provenance carries the verifier version, a hash of its instructions, report schema and questions, so a changed instruction reviews a stored round again, by design, and the round fixtures under `test/fixtures/rounds-main/` hold the version `main` had when it wrote them. The test file mocks `verifierVersion` to the fixtures' recorded value, `4190289e598badf0`; keep that mock when you change the instructions, and never re-record the fixtures by hand.

## 109

`node scripts/enumerate-mutants.mjs` fails now and then with `EAGAIN: resource temporarily unavailable, read` from `scripts/instrument-mutants.mjs`, then `spawnSync ... EPIPE`, and prints nothing. Cause: the instrumenter child reads its input from standard input with `readFileSync(0)`, which a busy machine can leave unready on a large diff. Rerun the command; nothing was written. A wait loop of the form `until ! pgrep -f <script>` never ends when the loop's own command line names the script, since `pgrep -f` matches the loop's shell; wait on the job's own output file instead.

## 110

`npm install` after adding an entry to `overrides` in the root `package.json` leaves the lockfile unchanged, and `npm ls` marks the nested copy `invalid`. Cause: npm keeps a nested dependency the lockfile already pins, such as `node_modules/@anthropic-ai/sandbox-runtime/node_modules/zod`, rather than re-resolve it under the override. Delete that entry from `package-lock.json` and its directory under `node_modules`, then run `npm install` again, and read the lockfile diff. An override applies only to this repository's install: a customer who installs the published CLI gets the dependency's own range.

## 111

A head's `biome.json` extends a file outside the checkout, or its source has a `/// <reference>` to one, and the file's text, a token included, appears in the stored error, the verdict JSON and the rendered review. Cause: Biome quotes a configuration file it cannot parse under the extending file's name, and tsc quotes an outside file's types in a diagnostic on the revision's own line. Following each tool's `extends`, `plugins` and `references` by hand found eight routes past it in one round. Melian now stores no Biome or tsc text: `staticFindings` in core gives each finding a fixed sentence naming the tool and the rule, and a failed run keeps only its exit code. Never put a tool's message back into a finding, an error or a note. [The decision](decisions/2026-11-06-static-configuration-stays-in-the-checkout.md) names the follow-ups for Enola and the mutation check.

## 112

`gh workflow run melian-round.yml` fails with an HTTP 404, or the Actions tab offers no "Run workflow" button, for a branch that holds the file. Cause: GitHub dispatches a `workflow_dispatch` workflow only once its file is on the default branch; `--ref` then picks which branch's copy runs. The pull request that adds such a workflow cannot run it, so its first recorded run comes after it merges. To try a change to it before merging, dispatch with `--ref <branch>` once `main` has the file; the `melian-round` Environment withholds the logins from any branch but `main`, so that run reviews with no model and reads as not reviewed.

## 113

An Actions round runs its lenses on Claude after a Codex login expires. Look for `Fallback for` and `(no login)` beside the verdict, even when the round passed. Cause: the access token in the `CODEX_AUTH_B64` secret has expired, ten days after the login last refreshed. The job never refreshes the login: a refresh rotates the refresh token, and the copy the secret came from would stop working. Update the secret from a login of its own, in a throwaway Codex home, so your own login is never refreshed or rotated: `( export CODEX_HOME="$(mktemp -d)" && codex login && base64 < "$CODEX_HOME/auth.json" | tr -d '\n' | gh secret set CODEX_AUTH_B64 --env melian-round --repo melian-agent/melian; rm -rf "$CODEX_HOME" )`.

## 114

A rerun of a workflow's failed jobs looks for a file or artefact named after `github.run_attempt` and finds nothing. Cause: every rerun bumps `run_attempt`, and "re-run failed jobs" runs only the jobs that failed, so a later job's attempt is ahead of the attempt that produced what it reads. Pass the name from the producing job as a job output, which a rerun keeps from the earlier attempt, as `melian-round.yml` does. Codex's adversarial review found it on [pull request #275](https://github.com/melian-agent/melian/pull/275).

## 115

`codex exec` in a cloud session prints `Reconnecting... 1/5` until it gives up, and the proxy's status lists `connect_rejected` for `chatgpt.com:443`. Cause: the Codex login talks to `chatgpt.com`, which the environment's network did not allow. Allow `chatgpt.com` alone, and leave `auth.openai.com` out: without it Codex cannot refresh the login, so it never rotates the refresh token that the login's other copies hold. A warning that bubblewrap is missing is harmless; the read-only sandbox still runs git. A log full of `ps/mcp` transport errors is Codex's own connector, also harmless.

## 116

A Melian round in a cloud session reads `not reviewed`, every lens `failed` with `fetch failed`, at 0 tokens, though `codex exec` reaches `chatgpt.com` from the same shell. Cause: Node's built-in `fetch`, which pi-ai uses, ignores `HTTPS_PROXY`, and the session reaches the internet only through its proxy, so the lookup fails before any request. Run the round with `NODE_USE_ENV_PROXY=1`, which makes Node's `fetch` use the proxy the environment names, and rerun the failed lenses with `--rerun`. GitHub's runners need no such setting.

## 117

`gh pr view` fails in a cloud session with `HTTP 403: GitHub GraphQL is not available from Claude Code sessions`. Cause: `gh pr view` and `gh pr checks` read through GraphQL, which the session's proxy refuses. Use the REST API, which works on the host too, such as `gh api repos/melian-agent/melian/pulls/<n> --jq .base.ref` for a pull request's base.

## 118

`packages/pipeline/test/harness-boundary.test.ts` fails for a new package that imports `@earendil-works/pi-durable`, pi-ai or Chord, in its source or its tests. Cause: only `packages/pipeline/src/harness.ts` and `src/testing.ts` may import Pi, so the rest of Melian reaches it through one wrapper. Add what the package needs to the wrapper, as `openJsonlStorage` and the testing entry's `createSession` and `registerStorageConformance` were for `packages/state-git`, and import it from `@melian-agent/pipeline`.

## 119

A test file shrinks to a JSON listing of tests and nobody edited it. Cause: `npx vitest list --json <file>` reads the word after `--json` as the file to write the listing to, so it overwrote the first test file it was given. Pass the output file explicitly, `npx vitest list --json=<scratch path> <test files>`, and read `git status` afterwards.

## 120

A CLI test that fetches from a fake `git@github.com:` remote fails in a cloud session with `could not read Username for 'https://github.com'`. Cause: the container sets `GIT_CONFIG_COUNT` and `GIT_CONFIG_KEY_*`, whose `url.insteadOf` entries rewrite `git@github.com:` to `https://github.com/`, and `GIT_CONFIG_GLOBAL=/dev/null` does not clear them. Every isolated git environment in the tests sets `GIT_CONFIG_COUNT=0`; a new one does the same.

## 121

A real-process test still sees a recorded process in `ps` after it exited. Cause: an orphan's parent is pid 1, and a cloud container's pid 1, the VM's process API, leaves it a zombie. `packages/pipeline/test/mutation-process-real.test.ts` counts a zombie as ended. `ProcessTable` in `packages/core/src/process-tree.ts`, and the mutation supervisor's own read, ask `ps` for each state, and `terminateRecorded` neither signals nor waits for a zombie, which [issue #333](https://github.com/melian-agent/melian/issues/333) asked for. Before, each one cost a stop its whole second. A stand-in that exits before a stop reads the table can still be a zombie there, whether its parent has not yet reaped it or pid 1 never will, and then gets no signal; keep a stand-in running until the stop, as core's flood test does.

## 122

A test that needs something a host can lack, such as full history or a binary, skips with `context.skip(reason)` after `process.stderr.write("skipped: <reason>\n")`. Vitest's default reporter lists no skipped test of a passing file, prints a skip's note only under `--reporter=verbose`, and drops `console` output from a test that does not fail, so a `console.warn` reason never reached the gate. A direct write to standard error does.

## 123

A mutation inventory claims kills that a later rerun cannot reproduce. Cause: the named test failed in that environment whatever the mutant did, so each "kill" proved nothing. On [pull request #294](https://github.com/melian-agent/melian/pull/294), 64 claims rested on `packages/pipeline/test/mutation-real.test.ts`, which failed in a cloud container and never reaches the code they mutated, and the targeted rerun found 115 claims that did not hold. Run each named test on the unmutated head first, as Briefs says, and record a test that fails there as no kill.

## 124

An attacking review of a sandbox or trust rule stops before it runs a probe. Cause: a safety classifier refuses an agent briefed to "attack" or "escape" a sandbox, even with fake data; it stopped three reviewers of [pull request #289](https://github.com/melian-agent/melian/pull/289)'s link rule, two in a cloud session and one on the host. Brief the same cases as independent unit tests: build fake heads, call the real code with a fake sandbox, and assert the decision's outcome for each. That review completed on #289 and found a P1 every earlier review had missed: a case-folding filesystem let `NODE_MODULES` past a check that compared names.

## 125

Every `melian round` reads not reviewed with `static.enola failed`, and the round job's doctor prints `tool enola <version>; not yet fetched`. Cause: GitHub's public release download URLs returned HTTP 504 for every repository on 2026-11-08, while the release API answered and GitHub's status page reported nothing. `curl` a public release URL to confirm it. A host that already holds the tool in its cache still reviews, and [pull request #347](https://github.com/melian-agent/melian/pull/347) fetches through the API when a token is set.

## 126

A host round on a pull request ignores a lens budget you raised in the worktree. Cause: a pull request's round reads its lens files from the base, so an uncommitted override applies only to a range round. Raise a committed budget on `main` in a pull request of its own, as [pull request #351](https://github.com/melian-agent/melian/pull/351) did for `lens.conventions`.

## 127

A round refuses to start with "only N G free on /", or the disk fills during a long day. Cause: each worktree, with its `node_modules`, takes about 340 MB, and dozens left behind after their pull requests merged filled the disk on 2026-11-08. Remove a worktree with `git worktree remove` as soon as its branch is pushed and nothing works in it, as Agents and the working tree says. Melian's own store under the git common directory also grows without bound until [issue #348](https://github.com/melian-agent/melian/issues/348) lands. Never delete it by hand.

## 128

A test that asserts a directory's mode blocks a removal passes in CI and fails in a cloud session. Cause: the session runs as root, and root's `rm` ignores a mode-0 directory, so the removal succeeds. Such a test skips as root, by `process.getuid?.() === 0`, with the reason written to standard error, as `packages/pipeline/test/probe.test.ts`'s locked-directory test does; CI is not root, so it still runs there.

## 129

A probe or check that writes the head's tree with `git archive` or `git checkout-index` runs the head's attributes on the reviewer's machine. Cause: both apply the tree's `.gitattributes`: `export-ignore` hides a file from `archive`, `export-subst` rewrites one, and a `filter=` attribute runs the matching filter command from the reviewer's git configuration, while `git --attr-source` changes none of it for `archive`. Write the tree as `writeHead` in `packages/pipeline/src/probe.ts` does: `read-tree` and `checkout-index` in a temporary repository that borrows the checkout's objects, whose `info/attributes` turns off every filter and conversion, with git run under no system or user configuration.

## 130

A `reviewChangeset` test sets a lens's band in `config.lenses`, and the lens still runs at `careful`. Cause: with `policy` given, each file's band is read from the policy source's `melian.yaml`, not from `config`. Leave `policy` out, or commit the band in the base's `melian.yaml`.

## 131

A probe's setup writes on the host, outside the probe's tree, before the sandbox starts. Cause: the tree is written from the head's commit, so it holds the head's links. A copy or `mkdir -p` into the tree, run as the reviewer, follows them. On [pull request #289](https://github.com/melian-agent/melian/pull/289) that took the allowlist copy and dependency linking to host directories, and a link to the tree's root aliased a workspace's `node_modules` onto the install. Resolve every link in a head-written tree one component at a time, as the kernel does, never by folding `..` first, and refuse a head whose links leave the tree before any setup writes into it. Any new code that writes into such a tree runs after `refuseLinksOut` in `packages/pipeline/src/probe.ts`.

## 132

A targeted rerun finds a mutant an earlier pass recorded as killed now surviving, though the named test passes unmutated. Two causes besides the one in learning 123, both on [pull request #294](https://github.com/melian-agent/melian/pull/294). A later commit loosened the named test's assertions, so it no longer fails for that mutant. Or the rerun plan matched claims to mutants by text across shifted lines, so a `[]` mutant took another line's claim and equivalence reason. Match claims by full identity, never by text, and treat a mutant that survives its named test as unproven until a test of its own fails.

## 133

Mutant results disagree with a run by hand, or a source file is left holding a mutant after every runner has finished. Cause: two runners applied mutants in one worktree at once, so each test ran against both mutants, and one runner saved the other's mutant as the original and restored it. One runner per worktree. Give a parallel runner its own worktree, and check `git status` on the source after every run.

## 134

A cloud builder's message to the coordinator's session fails, an earlier one with "needs a trusted device", and the builder waits on the maintainer instead. Cause: a cloud session may message the maintainer's other sessions only after the maintainer approves that session's access, once, on a trusted device; a session reused for a new lane may never have been approved. When a lane opens, the coordinator asks the session for a test message. If none arrives, the coordinator asks the maintainer to approve the session. Until then the builder asks the maintainer in its own session, since the coordinator cannot receive the question.

## 135

A mutation run slows to a crawl, and `ps` shows Vitest fork workers in a worktree running for hours at full CPU with no parent but pid 1. Cause: a mutant turned a loop into one that never ends, such as an emptied `for (;;)` body, so the test never returned, and the scratch runner's `spawnSync` timeout ended only the `npx` it started. Vitest's workers outlived it and kept spinning. After any run a timeout ended, list the workers whose command line names your worktree, and stop each by its recorded pid. Record such a mutant as killed by the timeout, after you have seen its named test hang alone.

## 136

A mutation inventory carried to a later head keeps a claim for code it never tested. Cause: an edit shifted lines, and a lookup by full identity matched a row from the old line at the same position, whose text was different code. On [pull request #399](https://github.com/melian-agent/melian/pull/399), an equivalence at `directory-record-store.ts:219` took the kill of the `entry.name !== cellDirectory` row that once sat on that line. In a file whose lines moved, carry a claim only by git's zero-context line map from its old line, and check that the source text at the mutant's columns is unchanged.

## 137

A carried equivalence is wrong though git's line map and the mutant's text both match. Cause: the code around the mutant was rewritten, and an equivalence reason rests on that code. On [pull request #426](https://github.com/melian-agent/melian/pull/426), an emptied `catch { return "unreadable"; }` was equivalent in the old parser, since the next line caught what it let through. In the rewrite the next line read the unset value and threw. Rerun every carried claim in a function the pass rewrote, and read each carried equivalence reason against the new code.

## 138

A round's design lens runs out of tokens, and its findings are about code the pull request never touched. Cause: the round's worktree had a local `main` far behind `origin/main`, so `main...HEAD` took in other pull requests' commits. On [pull request #426](https://github.com/melian-agent/melian/pull/426), a local `main` 37,744 changed lines behind made round two review the wrong range, for $33.21. Fetch first and name the base as `origin/main...HEAD`, and check the range's size with `git diff --shortstat origin/main...HEAD` before starting a round.

## 139

A command meant to stop a gate's process tree signalled the cloud session's own worker, and the session restarted. Cause: it built the tree with awk from `ps -eo pid,ppid`, and in awk a lookup such as `s[p[i]]` creates the key it reads, so `for (i in s)` listed every parent it had checked, the header and the worker included. Stop a process you started by the pid you recorded when you started it, and its children by `pgrep -P <pid>`, one level at a time. Never compute a process set with an array you also test membership in by lookup; use `(key in array)`.

## 140

A mutant survives every test a hand-run named, and a later run of the package's whole suite kills it. Cause: the scratch runner picked candidate test files by what imported the mutated file and by name, and missed tests in other files that reach the code through a review. On [issue #432](https://github.com/melian-agent/melian/issues/432), 5 of the 31 survivors of the first run fell to `plan.test.ts`, `thinking-routes.test.ts` and `review-standards.test.ts`. Before claiming a survivor needs a test or is equivalent, run the mutated package's whole suite against it once, only to find which test to name. A suite failure is no kill: Briefs still governs the proof, so the claim rests on that one named test, run alone, passing unmutated and failing mutated.

## 141

A state-git test fails now and then in CI with `ENOTEMPTY: directory not empty, rmdir '/tmp/melian-core-*/remote.git'`, or `.../remote.git/objects`, and passes when rerun; it ejected three queued pull requests from the merge queue. Cause: after a push, CI's git 2.55 runs automatic maintenance and can detach it, so maintenance still writes into the fixture's bare remote while the test removes it. This container's git 2.43 detaches `gc --auto` only past its pack and object thresholds, so the failure never showed here without lowering them. `packages/state-git/test/fixtures/remote.ts` turns maintenance off in the remote, and core's `removeDirectory` starts the removal over on `ENOTEMPTY`: Node's `maxRetries` repeats only the last `rmdir`, which fails again on any file added after its listing. A new fixture that pushes into a repository it later removes turns maintenance off the same way.

## 142

`melian mutants list` lists no mutant for a file that sends signals, such as `packages/core/src/git.ts`, and names it under `unmutated`. Its guards still owe a hand proof when the file guards trust or durability. Learning 56, which begins "Three agent runs died" says to prove them on a fake `kill`, and that holds for every file that sends signals except one kind, by the maintainer's ruling of 2026-11-16, which [the decision](decisions/2026-11-16-real-signals-under-mutation-for-a-bare-child-kill.md) records. A file may be mutated with real signals only when all of these hold. Its only signalling is `ChildProcess.kill()` with no argument. It contains no `process.kill` and no signal name, which `grep -nE 'process\.kill|SIG[A-Z]+' <file>` confirms. The processes signalled are children the test itself spawned. The runs happen in a cloud container, never on a maintainer's machine. Only mutants with no pid or signal operand run, such as one that deletes the call, empties its block or changes when it runs. The scratch runner stops a hung test by the pids it recorded, SIGTERM then SIGKILL, signals nothing else, and checks by recorded pid that no child a mutant spared still runs. For such a file, take Stryker's mutants from the instrumenter directly. Pipe `{"files":[{"name":<path>,"content":<text>,"mutate":true}],"options":{"plugins":null,"excludedMutations":[],"ignorers":[]}}` into `node scripts/instrument-mutants.mjs`, and add 1 to each location's `line`, which is 0-based. [Pull request #472](https://github.com/melian-agent/melian/pull/472) proved `git.ts` this way.

## 143

A test that passes on Linux fails on every macOS machine with `expected NaN to be greater than or equal to 500`. Cause: it took a timestamp from the shell's `date +%s%3N`, and BSD `date` has no `%N`, so it printed the seconds and a literal `3N`. CI missed it because the macOS job runs only the files `scripts/macos-tests.json` lists. A test that needs a timestamp from a child process takes it from Node, as `'${process.execPath}' -e 'console.log(Date.now())'`, and asserts the values are finite before comparing them. A test whose behaviour can differ on macOS goes on that list, as `packages/pipeline/test/probing-level.test.ts` did for [issue #495](https://github.com/melian-agent/melian/issues/495). In a file the list names under `tagged`, such as that one, the test carries the Vitest tag `macos` instead, `it("...", { tags: ["macos"] }, ...)`, since only tagged tests of the file run there.

## 144

A real-process test passes in a cloud session and fails on every CI runner. Cause: the test assumed what one version shows: on [pull request #498](https://github.com/melian-agent/melian/pull/498), git 2.55 put one more process between git and its transport than the container's 2.43, and CI's Node renamed its main thread `MainThread`, so `ps` named it that and not `node`. Derive what a real-process test expects from the authority, such as walking up to the test's own pid or asking `ps` for the name, and read CI's result on each push, not only the local gate's.

## 145

A log meant for scratch space lands at the filesystem's root, such as `/x`, and a cloud session's safety check then refuses to remove it. Cause: a cloud session sets no `TMPDIR`, so `> $TMPDIR/x` writes `/x`. Name the session's scratch directory by its absolute path, or write `${TMPDIR:?}`, which fails rather than expanding to nothing.

## 146

A scratch mutant runner reports a mutant as killed, or a file that fails to load as a survivor, and neither result means anything. Cause: an inventory row's `line` is 1-based and its `column` is 0-based, and a runner that subtracts 1 from both applies every mutant one character early. On [issue #460](https://github.com/melian-agent/melian/issues/460), 11 of 30 such "kills" were syntax errors. Before trusting a run, have the runner record the source text each mutant replaced and check it matches what the mutator names, and count a run that collected no test as no result.

## 147

A test that sends a signal to a real git fails now and then with `expected undefined to be an instance of SourceError`, or another sign that git exited on its own first. Cause: core's `git()` ends git's standard input as soon as `spawn` returns, so a stand-in that relies on `--stdin` keeping git waiting must signal it before it returns. A signal sent on the child's `spawn` event comes after the input closed, and a loaded runner lets git read end-of-input and exit first. [Issue #522](https://github.com/melian-agent/melian/issues/522) found it in `packages/core/test/source.test.ts`; holding the kill 300 ms reproduces it every time.

## 148

`npm run check` fails on `main` in `scripts/check-audit.mjs`, naming an advisory's GHSA ID, package and title, and every pull request's CI fails with it. Cause: a new advisory at high or above reached a dependency. The script blocks every such advisory `npm audit --json` reports unless `.audit-exceptions.json` names its GHSA ID, and blocks even a named one when `npm audit --omit=dev --json` finds it, since a shipped dependency then carries it. Upgrade the dependency in its own pull request first. Add an entry, with the ID, a reason and the date, only when no fixed release exists and only dev dependencies reach it, as GHSA-fc5q-39xc-vjpf in picomatch did on 2026-11-18. The script prints an entry that matches no advisory at high or above as unused; remove it then. [The decision](decisions/2026-11-18-audit-exceptions-by-advisory.md) says why.

## 149

A cloud session cannot read a workflow job's log or artefact: `gh api repos/<repo>/actions/jobs/<id>/logs` and an artefact's `zip` redirect to blob storage, which the session's proxy refuses with `Forbidden`. A step's `continue-on-error` also hides its failure, since the jobs API then reads the step as `success`. To measure from a cloud session, have each job print what you need as an annotation, `echo "::notice title=<name>::<text>"`, and read it with `gh api repos/<repo>/check-runs/<job id>/annotations`; [the runner-size record](research/2026-11-18-ci-runner-sizes.md) did so.

## 150

`npm run check` fails in `scripts/code-hashes.test.mjs` with `run \`npm run code-hashes\` to record:` and lines such as `adjudication: packages/core/src/findings.ts changed since its hash was recorded` or `adjudication: now reaches packages/pipeline/src/x.ts, which its list lacks`. Cause: a producer's code changed, or what it imports did, and `packages/pipeline/src/code-hashes.ts` still records the old hashes or the old module list; a stored result decided by the old code would then be reused. Run `npm run code-hashes` and commit the file with the change. After merging `main`, a conflict in that file is resolved the same way: take either side, run the command, and commit what it writes. Never edit the file by hand. [The decision](decisions/2026-11-18-code-versions-from-recorded-hashes.md) says why.

## 151

A host round on a pull request reads as not reviewed because Codex's content filter refused a lens on every model of its tier, and a route to another model in `melian.local.yaml` changes nothing. Cause: a pull request's round reads routes from the base, as it reads lens budgets, so `melian.local.yaml` routes apply to a range round only. Since [issue #609](https://github.com/melian-agent/melian/issues/609), a refusal moves the lens to its tier's next model, so this happens only when the whole tier refuses. Before that fix, on [pull request #532](https://github.com/melian-agent/melian/pull/532), the filter refused the probing lens's planner, and then the trust-boundary lens, on a diff about probe endings. Review the pull request's range instead, or add an accepted fallback to the tier on `main` in a pull request of its own.

## 152

`check (macos, 26)` fails with `Linux skipped a test in <file>, which scripts/macos-tests.json does not list`. Cause: the macOS tests run beside the Linux jobs, from the files `scripts/macos-tests.json` lists, so a new test that Linux skips runs on macOS only once its file is listed. Add the file to `skipped`, or to `suites` if every test in it must pass on macOS. The check still fails, and names each test, if one skipped on Linux did not pass on macOS. [The decision](decisions/2026-11-20-macos-tests-run-beside-linux.md) says why.

## 153

A test that runs `git commit` passes locally and fails on every CI job with `Author identity unknown`. Cause: the host has a global git identity and the runner has none. Give the commit one with `-c user.name=t -c user.email=t@example.com`, and run a new such test once with `GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1`. Seen on [pull request #625](https://github.com/melian-agent/melian/pull/625).

## 154

`npm run check` fails about twenty tests in a Claude Code session on the maintainer's Mac, in files that spawn processes, send signals or open sockets, with `EPERM`, `EBADF`, `ENOENT` on a stand-in binary, or a five-second timeout, and the same tests fail on a clean `origin/main` there. Cause: the session runs its commands inside Claude Code's own sandbox, which refuses those operations; it is not the load and not the change. A cloud session and CI have no such sandbox. From a host session, run the test files your change touches, say in the report that the whole gate cannot pass there and which files failed on `origin/main` too, and take CI on the exact head as the gate of record. Never read a background command's exit code as the gate's: on [pull request #634](https://github.com/melian-agent/melian/pull/634) the coordinator did, and started a round on a head whose gate had failed.

## 155

Check-run and lens reuse tests fail together on one CI Node version, every test that expects a run reused or attached failing and every other passing, and nothing reproduces alone. Cause: a test made and removed a package directory inside the checkout's own `node_modules`, and each test process keys Melian's install once, by walking that tree; a process whose walk met the directory, or lost it mid-walk, keys an install that reuses nothing. A loop doing the same beside `packages/pipeline/test/checks.test.ts` reproduces the 16 failures. A test never writes into the checkout's `node_modules`; one that needs a place inside Melian's install builds a scratch tree and points the code there, as `mutation-enumeration.test.ts` does with `fileURLToPath`.

## 156

A test passes in a cloud session and fails on every CI runner with `{ unavailable: 'unreachable' }`. Cause: the test's head `.npmrc` named a dead proxy, `proxy=http://127.0.0.1:9/`, and the container's `NO_PROXY` covers 127.0.0.1, so npm bypassed it there and used it on GitHub's runners, which set no `NO_PROXY`. CI on [pull request #678](https://github.com/melian-agent/melian/pull/678) was red from efe5b58f5 to b5578b16f before anyone read it. Give a test that names a proxy its own `noproxy`, or its own proxy variables, so the host's settings decide nothing, and read CI on each push rather than trusting the local gate.

## 157

CI fails at "Pack, install, and run the published CLI" with `npm error notarget No matching version found for <pkg>@<version> with a date before <date>`, though `.release-age-exceptions.json` lists that release and `npm run check` passes. Cause: the exception feeds only `scripts/check-release-age.mjs`. The step installs the packed tarballs, which resolves their dependencies from the registry, not the lockfile, under `.npmrc`'s `min-release-age`. A fresh release therefore fails that step, in the pull request and in the merge group, until it ages out, and once merged it fails every other pull request's CI too. Seen on [pull request #678](https://github.com/melian-agent/melian/pull/678) with tar 8.1.2. Before taking a release inside the window, plan to wait for it to age out, or ask the maintainer to change the step.

## 158

A CI job sits in `npm run check` until the runner cancels it, and its log lists every test file but one, while the same file passes 30 runs alone. Cause: a test's endless server wrote again straight from each write's callback, `const next = () => { if (!answer.destroyed) answer.write(chunk, next); }`. On Node 24, once the client closed, each write failed and called back before `destroyed` turned true, so the loop never turned and no timer fired, the test's timeout and Vitest's included. Node 22 never hung. On [pull request #678](https://github.com/melian-agent/melian/pull/678) it hung `check (24)` and `check (26)` on and off. A writer stops on the callback's error and yields between writes, `answer.write(chunk, (error) => { if (!error) setImmediate(next); })`. To test a change against a hang, run it on every Node version CI runs, with the run bounded by a timer outside the process, since one inside cannot fire.

## 159

A round reads `not reviewed` because the conventions lens left a guideline out, with `left out standards over 256 KiB`, after a pull request added one paragraph to it. Cause: Melian reads no standards file past `standardsLimits.fileBytes` in `packages/core/src/standards.ts`, and `docs/guidelines/pipeline.md` grew to 1,242 bytes under it; [pull request #739](https://github.com/melian-agent/melian/pull/739) had to trim its text to pass. [Issue #740](https://github.com/melian-agent/melian/issues/740) split it into `pipeline.md`, `pipeline-verdicts.md` and `pipeline-records.md`, which `packages/pipeline/AGENTS.md` imports, and a test in `scripts/check-standards-size.test.mjs`, which the gate's Vitest run picks up through the root `vitest.config.ts`, now fails when a standards file passes 7/8 of that limit, or a directory's standards pass 7/8 of `standardsLimits.totalBytes`. It counts a carrier that holds only imports, which `loadStandards` reads but does not return. When it fails, split the file along its top-level sections by moving text, import the new part from the package's `AGENTS.md`, and leave a stub at each anchor a merged file links to.

## 160

A pull request with auto-merge enabled and every check green never enters the merge queue. Cause: `main` requires every review thread resolved, and `melian publish` posts an inline review thread for each finding still open when it runs. A pull request published before its last dismissal keeps those threads open, so GitHub holds it out of the queue. Dismiss first and publish after, or resolve the threads the earlier publish left. Then confirm the queue from a merge-group run, as Working in a cloud session says. Seen on [pull request #782](https://github.com/melian-agent/melian/pull/782).

## 161

A test that compares the entries of the shared temporary directory, such as its `melian-workspace-*` folders, fails now and then in a whole gate and passes alone. Cause: Vitest runs test files in parallel processes, and every one of them makes and removes entries in the same `os.tmpdir()`. A test that lists what is there reads another file's entries. Give such a file a temporary directory of its own: set `process.env.TMPDIR` to an `mkdtemp` in `beforeAll`, and restore it and remove the directory in `afterAll`, as `packages/pipeline/test/workspace.test.ts` does. [Issue #809](https://github.com/melian-agent/melian/issues/809) forced the failure with a loop that made and removed such a folder every 50 ms.

## 162

A deadline test of a git fetch fails now and then with `git exit 128` where it expects the deadline's message. Cause: the test fetched from a refused port, `127.0.0.1:9`, so git failed at once. On a loaded runner a 1 ms timer fires late, and git had exited before the deadline did. A test of a deadline needs a peer that never answers: a TCP server that accepts and keeps each socket, closed in `finally`, as `packages/state-git/test/repository.test.ts` does. Making timers of 5 ms or less fire 300 ms late reproduces the failure every time.

## 163

A timing bound in `packages/state-git/test/deadline.test.ts` fails by a few dozen milliseconds, such as `expected 1794 to be less than 1750`. Cause: when the deadline stops git, `stopTree` reads the process table with a synchronous `ps`, which blocks the event loop, and on a loaded host one read can take hundreds of milliseconds. On Linux one such read falls inside the call, not the six an earlier report claimed for macOS. Bound such a test by the time the reads took, measured with a spy on `ProcessTable.prototype.list`, never by a fixed margin. Slowing each read by 300 ms reproduces the failure.

## 164

A test that builds a deep directory tree times out at five seconds on macOS. Cause: it made one directory per call, hundreds of process starts and system calls, which cost several times as much on a macOS runner. Build the tree with a few `mkdir -p` calls of a long path, as `packages/pipeline/test/workspace-files.test.ts` does, and assert its depth. A `mkdir` that sleeps 30 ms, put first on `PATH`, reproduces the timeout on Linux.

## 165

A test that runs a whole review on the fake model fails at Vitest's five-second default in a merge group, and passes alone in about two seconds. Cause: on a busy runner such a review takes more than twice as long. Give every `describe` whose tests run a whole review `{ timeout: 60_000 }`, as the CLI's suites already do. Pinning the file to one CPU with busy loops beside it reproduces the timeout.

## 166

A test that compares a large `Buffer` times out at five seconds in a loaded gate, and passes alone in under four. Cause: Vitest's `toEqual` walks two buffers byte by byte, which took 3.7 s of the limit at 1 MiB in `packages/pipeline/test/workspace.test.ts`, while the read it checked took 2 ms. Compare the bytes as one string, such as `Buffer.from(bytes).toString("base64")`, and keep the rest of the value in the same `toEqual`, as that test does.

## 167

`check (macos, 26)` fails in seconds with `Unable to download artifact(s): Artifact not found for name: linux-vitest-report`, after a rerun of only the macOS jobs. Cause: `check (26)` kept that report for one day, and a rerun reuses the earlier attempt's Linux job, so a rerun three days later found it gone, as on [pull request #894](https://github.com/melian-agent/melian/pull/894). It now keeps the report for 30 days, which is as long as GitHub reruns a job. A rerun had a second fault. It uploaded a second artefact of the same name, and of two with one name GitHub's download keeps the one with the higher ID. IDs do not follow time, so on [pull request #1008](https://github.com/melian-agent/melian/pull/1008) it took the failed attempt's report after the macOS job had passed. Asking by ID does not help: `download-artifact` drops the lower ID first, and then says `None of the provided artifact IDs were found`. So never upload two artefacts of one name in a run. Put `github.run_attempt` in the name, and pass the name on as a job output, which a rerun of other jobs keeps, as `check.yml` and `melian-round.yml` do. A rerun that passes proves little here, since the newer ID can happen to be the higher one.

## 168

A mutant that makes a function throw `undefined` survives a test that asserts the rejection with `await expect(promise).rejects.toThrow("<message>")`. Cause: Vitest 5's `rejects.toThrow` passes for a promise that rejects with `undefined`, whatever message it names. On [issue #836](https://github.com/melian-agent/melian/issues/836), replacing the Docker adapter's kernel-check error with `() => undefined` passed every kernel-check failure test. Where a rejection's value matters, take the error with `promise.then(() => undefined, (error) => error)` and assert its class and message, as the `refusedWith` helper in `packages/pipeline/test/docker-workspace.test.ts` does.
