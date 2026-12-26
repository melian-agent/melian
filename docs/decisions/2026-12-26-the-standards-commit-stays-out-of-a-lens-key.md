# The commit standards were read from stays out of a lens run's key

Status: the coordinator's choice of 25 December 2026, on [issue #913](https://github.com/melian-agent/melian/issues/913#issuecomment-8074845774). It is not a ruling.

## Problem

A range that is not checked out reads its standards from the tip of the branch it names, and so does a pull request. A lens run's key held that commit. So any commit on the base branch, even to an unrelated file, made a repeat of the same review ask every lens again.

## Decision

The key leaves the commit out. It still holds the text of every standards section the lens reads, whether they came from a revision or a working tree, and whether they are trusted. A lens is asked again when any of those changes, and not when the branch merely moves.

## What it gives up

Nothing a lens reads: a test compares the whole request a lens is sent with its standards read from two commits, and finds them equal. A record of the review still names the commit its standards came from.
