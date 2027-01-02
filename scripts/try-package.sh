#!/usr/bin/env bash
# Installs a packed melian for the whole machine, as its README says to, and runs it: the tests run the CLI from source, so
# nothing else builds dist/, packs it, or runs the shim's packed branch. Usage: scripts/try-package.sh <tarball>
set -euo pipefail
package=$(realpath "$1")
npmrc=$(realpath "$(dirname "$0")/../.npmrc")
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
fail() { echo "$1"; exit 1; }

listing=$(tar tzf "$package")
grep -qx package/bin/melian.js <<<"$listing"
grep -qx package/dist/bin.js <<<"$listing"
if grep -qE '^package/(dist/node_modules/@melian-agent/[^/]+/)?src/' <<<"$listing"; then fail "the package ships src/"; fi

mkdir "$scratch/project"
cp "$npmrc" "$scratch/project/"
cd "$scratch/project"
npm init -y > /dev/null
npm install --ignore-scripts "$package"
# npm applies our overrides to our own install alone, so only an install like this one shows what a user gets.
npm audit --audit-level=high
# npm nests what a global package needs inside it, and lays nothing out as it does in an empty project.
npm install --global --prefix "$scratch/global" --ignore-scripts "$package"
melian=$scratch/global/bin/melian

# An empty stderr proves the built CLI writes nothing there.
"$melian" --help > "$scratch/help.out" 2> "$scratch/help.err" || fail "$(cat "$scratch/help.err")"
grep -q '^Usage: melian ' "$scratch/help.out"
if [ -s "$scratch/help.err" ]; then cat "$scratch/help.err"; fail "melian --help wrote to stderr"; fi

# A change whose one fault a stand-in for the model reports, so that a whole review runs and costs nothing. Melian
# records a finding only once it has read each line it cites, here one of the head and one of the base, and keeps the
# head's, which the stand-in never names.
mkdir "$scratch/config" "$scratch/pi" "$scratch/repository"
export XDG_CONFIG_HOME="$scratch/config" PI_CODING_AGENT_DIR="$scratch/pi" MELIAN_STATE_DIR="$scratch/state"
cd "$scratch/repository"
git init -q -b main
commit() { git add -A && git -c user.name=melian -c user.email=melian@example.invalid commit -q -m "$1"; }
printf 'tiers:\n  full: [static.biome, static.tsc, guardrails, lens.correctness]\n' > melian.yaml
echo '{}' > biome.json
echo '{ "files": ["half.ts"], "compilerOptions": { "strict": true, "noEmit": true } }' > tsconfig.json
echo 'export const half = (value: number): number => value / 2;' > half.ts
commit base
git checkout -q -b feature
echo 'export const half = (value: number): number => value / 3;' > half.ts
commit feature
cat > "$scratch/script.json" <<'JSON'
{
  "correctness": [
    {
      "calls": [
        {
          "name": "report_finding",
          "arguments": {
            "file": "half.ts",
            "line": 1,
            "rule": "wrong-result",
            "severity": "P1",
            "explanation": { "what": "half divides by 3.", "why": "Half is a division by 2.", "fix": "Divide by 2." },
            "failureScenario": "half(6) returns 2, and half of 6 is 3.",
            "evidence": [
              { "file": "half.ts", "line": 1, "role": "cause" },
              { "file": "half.ts", "line": 1, "role": "context", "revision": "base" }
            ]
          }
        }
      ]
    },
    { "text": "Reported 1 finding." }
  ]
}
JSON

"$melian" tools > "$scratch/tools.out"
grep -q '^enola@.*not yet fetched' "$scratch/tools.out"
"$melian" doctor > "$scratch/doctor.out"
grep -q 'tool enola.*not yet fetched' "$scratch/doctor.out"
# Doctor runs a real probe, here under the copy of sandbox-runtime the package carries.
grep -qE '^ok +probes +run under sandbox-runtime, git included$' "$scratch/doctor.out"

export MELIAN_TEST_SCRIPT="$scratch/script.json"
for run in first second; do
	status=0
	"$melian" review main...feature > "$scratch/review.out" 2> "$scratch/review.err" || status=$?
	if [ "$status" != 1 ] || ! grep -q 'half divides by 3' "$scratch/review.out"; then
		cat "$scratch/review.out" "$scratch/review.err"
		fail "the $run review exited $status, where the stand-in's finding blocks and exits 1"
	fi
done
"$melian" findings main...feature --json > "$scratch/findings.json"
grep -q 'value / 3' "$scratch/findings.json" || fail "the finding does not hold the line of code it is about"
# Melian keys a saved result by its own install and the code that made it. A package it cannot key would reuse nothing.
grep -q 'static.tsc [0-9]*ms (reused)' "$scratch/review.err" || fail "the second review reused nothing from the first"
version=$(node -p 'require(process.argv[1]).version' "$scratch/global/lib/node_modules/melian/package.json")
echo "melian $version installs, and reviews a change"
