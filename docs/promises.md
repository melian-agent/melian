# What Melian promises

This page says what Melian must do for the people who use it. Everything else, the design, the decisions and the code, exists to keep these promises. Only the maintainer changes this page, and it never grows past two pages. Where a decision disagrees with it, the decision is wrong, or this page is changed first. Some promises are not kept yet; [the decision that added this page](decisions/2026-12-26-one-page-says-what-melian-promises.md) names them.

## To the person whose change is reviewed

1. **Every change is reviewed before it merges**, against the standards its own team wrote.
2. **Every finding explains itself.** It says what is wrong, why it matters here, and what to do, in plain words.
3. **Melian is quiet.** It raises what the change caused. A good change passes without ceremony. An old problem never blocks a new change, and is shown once.
4. **Nobody answers the same thing twice.** A finding that was dismissed stays dismissed until the code it is about changes.
5. **Answering a finding takes one command.** A writer names it and says why, from any machine. The status follows, with no second review.
6. **A fix is checked, not assumed.** A reviewer looks at the fix and says whether the problem is gone. Silence is not an answer. Undoing the change is enough by itself.

## To the person who pays for it

7. **Finished work is not repeated.** A new push costs a review of the files it changed, and of anything left unfinished.
8. **A writer's local review counts on GitHub.** On their own machine, people choose the settings. GitHub reuses work done on the same code under the base's settings, and reviews the rest.
9. **A review survives a crash.** It picks up where it stopped. It repeats no finished work and posts nothing twice.
10. **People bring their own models**, subscriptions and keys, and choose which model does what.
11. **You see what each review cost.**
12. **One provider's outage does not stop your team.** The next model takes over, and the review says so.

## To the person who relies on the answer

13. **A pass means it was reviewed.** A check that did not run is never counted as a pass. Nor is a file a reviewer was meant to read and did not. Melian says what it did not reach.
14. **People decide what blocks.** Models give opinions. The team's settings turn them into a verdict, the same way every time.
15. **A change never chooses how it is judged.** On GitHub, the branch it merges into sets the rules. On your own machine, you do.
16. **What a change says is never an instruction.** Text planted to steer a reviewer is reported. A review it could have steered does not count until a person has looked.
17. **Untrusted code never runs where it can reach the reviewer's machine or secrets.** Code is trusted when a writer pushed it to the repository itself, never a fork, or the machine's owner vouches for it. Owners may weaken their own machine.
18. **Melian finds what the best reviewers find.** That is measured against them on real changes, not claimed.
19. **It combines tools and agents.** Static analysis gives the same answer every time. Agents understand what the code means. One review uses both, and each covers what the other misses.

## To the team that runs it

20. **It is one Melian everywhere.** A laptop, a coding agent, a server and GitHub Actions run the same review. Everything it does can be reached from one command line.
21. **Its rules live in the repository**, as files the team reviews like code. Defaults are sensible, and the team can change them, for the whole repository or one folder.
22. **It remembers, and it asks first.** What it learns goes to the team's own files, by pull request.
23. **It never merges, never fixes unless asked, and touches nothing on your machine but its own.**
24. **It stays small enough to understand in full.** When a rule needs a growing list of cases, we look for the simpler rule, or change what we ask of it.
25. **It can review any language or tech stack.**

## How this page is used

- An issue that changes what Melian does names the promise it serves. If it serves none, it is not built.
- Before anything is built, someone who has read only this page and the plan asks three things. Which promise does this keep? Do we keep it already? Is there a simpler way? They ask again if the work reaches twice its estimate.
- A question for the maintainer names the promise at stake.
