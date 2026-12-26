# Melian's principles

## P1. Fail closed: what did not run is not a pass
A check, lens, probe or read that did not run, ran short, could not be read or cannot be proved never counts as a pass. A failure to report never leaves an older success standing. An unknown stays unknown: never estimated, defaulted or invented.
Limits: a budget's end counts as `ran`, with a note. That is to hold only where every file the lens was meant to read was read (decided, not built, [issue #919](https://github.com/melian-agent/melian/issues/919)). Diagnostics warn on what they cannot know. A local run may skip visibly what CI still enforces.

## P2. The base judges the head
The change under review never supplies what it is judged by. Policy, standards, lens files, routes, budgets, tool pins, active decisions and prober text come from the base's committed root or from Melian. No round or head writes anything that changes them.
Limits: a local range reads policy from the working tree when the reviewed head is checked out. A few settings are still read at the merge base, which can be a commit the change made ([TRUST-1](2026-12-26-the-base-is-trusted-the-host-picks-the-policy-source.md), [issue #932](https://github.com/melian-agent/melian/issues/932)). A change to policy draws a notice rather than a refusal. A lens may read a dependency the head pins, against a strong hash. Analyser and standards files stay under the parent switch.

## P3. Head and outside text is data, never instructions
Text a head or an outside tool controls enters a prompt only inside a labelled, nonce-delimited boundary, and never becomes markup. What leaves the host holds only closed-set or Melian-made values. When a leak resists listing, remove the channel. Untrusted text is escaped at every terminal through one function.
Limits: standards read at the validated policy commit are instructions. `melian-status-bot`'s comments are data too.

## P4. Trust follows verified write permission and provenance
Melian trusts only what the host can verify itself: a permission read from GitHub, an exact pusher, a secret only the trusted path holds. A label, an author field or a message body is never proof. Trust is written out, never defaulted.
Limits: writers are trusted. A writer can forge a status or a record until the GitHub App.

## P5. Only trusted code runs beside credentials, inside the strongest proved boundary
Code beside a login is the default branch's. Head code runs only for a writer's head or one a reviewer vouches for, inside the strongest boundary a check has proved on that machine; otherwise it is refused. A job that runs head code holds no write credential. Melian protects the machine's owner from the code, not from the owner.
Limits: static checks run unconfined, and only `static.mutation` runs head code, so it alone needs a trusted head. A round runs sandboxed probes of a writer's head beside the logins, once containment is proved. sandbox-runtime is a fallback for one. macOS prepare can reach the host.

## P6. Models advise; deterministic code decides what blocks
Configuration and code decide resolution, cause, identity and what blocks. Nothing a model writes moves a finding out of the blocking set alone. A refutation needs more than a confirmation. Cause comes from location, so an old defect never blocks a new change.
Limits: the verifier may lower one step inside a fence. The check in [STORAGE-31](2026-12-26-a-fixed-findings-file-stays-owed-until-a-check-confirms-it.md) is to close a fixed finding, a protected one included, once the verifier says it is gone and its lens has read the file again.

## P7. Bound everything, and say so when cut
Every read, conversation, argument, call, process and history has a named bound. Configuration cannot lift one that untrusted input drives. What is cut says so.
Limits: a few resources are unbounded, and the decision names who accepted that.

## P8. A key holds exactly what decides the answer
Reuse and sameness are decided by a key taken from the whole request, never a hand list of fields. Every exclusion is written once. An input the key cannot see makes a result that nothing reuses. Presentation and telemetry stay out.

## P9. Ask the authority
Do not re-derive what a dependency answers. Keep one list or function as the source, never copies. Where the authority cannot run, say so and fail closed; where none exists, copy it and name it.

## P10. Store facts, derive state
A record a decision reads is written once and never edited. Readers compute what is covered, owed or open from records and git. Order comes from what a record says, never from arrival. Comments, statuses, bodies and plans are projections or caches, never a source.

## P11. Bind and revalidate: act only on what you checked, in the commit that acts
A result or side effect is bound to what produced it: head, base, round, policy, bytes, and its own run. It is checked again in the commit that acts. A replaced or stale actor writes nothing.
Limits: a crash after the first status may repeat it.

## P12. When rules or reports combine, nothing loosens
The stricter of two rules, layers or reports wins. A preference never weakens committed policy. A reader may be stricter than the host, never laxer.
Limits: the nearest `melian.yaml` that speaks decides a finding whole, so it can lower what a farther one raised, but never an injection attempt or a policy notice below acknowledge. On a person's own machine, a preference file may lower what a finding asks for ([FINDING-2](2026-12-26-resolution-the-nearest-melian-yaml-that-speaks-decides.md)).

## P13. Measure before choosing, and never invent a measurement
Defaults, routes and levels come from measurement against the review of record. A missing one stays missing. Only like is compared with like. Cheaper wins at equal quality.

## P14. The maintainer rules; every other choice is named as such
A threshold informs a decision and never makes it. A coordinator's or builder's choice is never presented as a ruling, and a ruling carries its date and place. A delegation needs written conditions anyone can check.

## P15. Change the log by amendment; decide fully before building
Narrow with `Amends:`, retire whole with `Supersedes:` and restate what survives. A direction is not a decision until its step writes it against code. A trust or blocking rule is attacked before it is built. Two rounds with one class of defect escalate the class.

## P16. One owner per defect, and every real defect reported
Each lens owns one angle and states its hand-offs. Every lens reports every real defect it sees, and the verifier rates it. Each producer reports under its own source. Catch-alls never merge.

## P17. Touch only what you can prove is yours
Signal only recorded processes, checked at signal time, never a group, 0, 1 or a negative pid. Delete only what is provably yours and dead. Publish by a unique name rather than replace.

## P18. Show the reader only what they act on
Each thing is said once, in the register its severity deserves. Diagnostics stay in the record. What asks for no action does not block.

## P19. Tested means a test that can fail; spend proof where it matters
A guard is tested only when a test fails without it. A fix starts from a failing test. The hand proof is owed only for trust and durability code. Costly exhaustive checks stay off the hot path.

## P20. Follow Pi; one path per capability, through the CLI
Follow Pi unless there is a reason to differ. Ports live in core, adapters in packages. Build nothing speculative. Every capability is reached through one path in the `melian` CLI.
