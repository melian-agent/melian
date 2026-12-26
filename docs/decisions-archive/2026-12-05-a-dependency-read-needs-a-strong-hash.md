# A dependency read needs a strong hash

Amends: [2026-11-29-a-lens-reads-a-dependency-the-head-pins.md](2026-11-29-a-lens-reads-a-dependency-the-head-pins.md), the ruling to serve a pin whose lockfile records no hash, the facts a read's heading states, and the registries in the lens and verification keys

Status: the maintainer ruled on 2026-12-05, in the coordinator's session, as [the coordinator's comment on pull request #678](https://github.com/melian-agent/melian/pull/678#issuecomment-7428002441) records. The wording and the way it is built are the builder's.

## Problem

A pin with no hash, or only a sha1 or md5 one, leaves the registry to decide what a lens reads. Melian then has to say which registry served it, and whether the head's configuration had a say, and keep each registry's answer apart. Round seven on [pull request #678](https://github.com/melian-agent/melian/pull/678) found six defects in that machinery. Example: a registry URL in the heading has no bound, so a head's `.npmrc` can fill the lens's tool result with it.

## The rule

The npm source refuses a pin whose lockfile records no sha256, sha384 or sha512 hash, as `noStrongHash`, before it reads any configuration or asks any registry. A strong hash fixes the bytes whatever registry serves them, so:

- A read's heading names the package and states that its bytes match the head's lockfile hash. It no longer names the registry, the hash's algorithm, or whether the head's configuration had a say.
- The store keys a package by name, version and hash alone.
- The lens and verification request keys no longer hold the registries the dependency sources read from, and the `DependencySource` port no longer names them.

`noStrongHash` follows from the head's lockfile, so a run that met it is reused as any run is.

## What it gives up

A lens can no longer read a package pinned without a strong hash. npm has written a sha512 hash for every registry package since npm 5, so this touches old lockfiles and hand-edited entries.
