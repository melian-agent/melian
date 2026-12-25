# Builders never schedule a session to wait

The maintainer reported on 2026-12-12, in the coordinator's session, that builders kept queuing scheduled sessions that could not run: a scheduled run starts without the logins, the checkout and the state of the session that scheduled it, so each one failed when it fired.

`AGENTS.md`, under "Working in a cloud session", now says a builder never schedules a session to do its waiting, and how to wait instead. The coordinator told each active builder the same day and asked each to remove what it had scheduled.

No code changes, so no file here guards trust or durability and no mutation inventory is owed.
