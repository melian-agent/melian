# Releasing Melian

Melian is one npm package, `melian`, with two channels. [The decision](decisions/2027-01-02-releases-by-channel.md) says why. The workflow [`release.yml`](../.github/workflows/release.yml) publishes both. Nobody publishes from their own machine.

| Channel | Who gets it | When it moves |
| --- | --- | --- |
| `next` | People who run `npm install --global melian@next` | Once a day by itself, when `main` has changed and its checks passed |
| `latest` | People who run `npm install --global melian` | When a person starts a promotion |

Until the first promotion, `latest` names `0.0.0`, an empty placeholder. So tell people to install `melian@next` until then.

## See what the daily run did

Open [the workflow's runs](https://github.com/melian-agent/melian/actions/workflows/release.yml). Each run's summary says which version it published and from which commit, or why it published nothing. A run that failed is red.

## Give everyone a version

1. Choose a version of `next` that people have used: `npm view melian versions`.
2. Choose its number for everyone. It must be above every number released before, and have no `-` in it.
3. Start the workflow on `main`, from [its page](https://github.com/melian-agent/melian/actions/workflows/release.yml) or with:

```bash
gh workflow run release.yml -f from=0.1.0-next.20270103.1 -f to=0.1.0
```

It fetches that version from npm, changes its number and nothing else, tries it, and publishes it as `latest`.

An agent does this only when the maintainer has said so for that version, as [AGENTS.md](../AGENTS.md#releases) says.

## Take a version back

A version on npm cannot be replaced. Point its channel at an earlier one, then warn whoever has it:

```bash
npm dist-tag add melian@<the earlier version> latest
```

```bash
npm deprecate melian@<the bad version> "Do not use this version; install melian again"
```

Both need the maintainer's own npm login. The fix then goes out as the next number up. For a bad `next`, name `next` in the first command. The next daily run publishes `main` again, so merge the fix before it.

## When a run fails

| It says | What to do |
| --- | --- |
| The npm Environment must deploy from the default branch alone | In GitHub's Settings, Environments, give `npm` one deployment branch, `main`. |
| npm refuses to publish | Check `npm trust list melian`. It must name this repository, `release.yml` and the Environment `npm`. |
| npm gives another version for the channel | It was published, and npm was slow to hand it out. Run `npm view melian dist-tags` after a while. |
| Anything else | Nothing was published. The next daily run tries again; start a promotion again once the cause is fixed. |

## The maintainer's one-time steps

1. Done: the GitHub Environment `npm` takes `main` alone. The workflow reads that before each release.
2. Done on 2 January 2027: npm trusts the workflow. `npm trust list melian` shows it. npm drops a trust that is not used within two days, so if the first release comes later and npm refuses it, give the trust again, with npm 11.15 or later:

```bash
npm trust github melian --file release.yml --repo melian-agent/melian --env npm --allow-publish --yes
```

3. Once a release has worked: set the package on npmjs.com to "Require two-factor authentication and disallow tokens". The workflow stores no token, so nothing else can then publish.
