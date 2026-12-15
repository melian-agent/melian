#!/usr/bin/env bash
# One subcommand per workflow step. Each prints its results as a notice and exits 0, so one failed probe does not hide
# the rest; a result that did not come out as expected says so in its own text.
set -u
source "$(dirname "$0")/lib.sh"

facts() {
	local out
	out=$(
		{
			echo "os $(. /etc/os-release && echo "$PRETTY_NAME") image ${ImageOS:-?} ${ImageVersion:-?}"
			echo "kernel $(uname -r)"
			echo "virt $(systemd-detect-virt 2>&1)"
			echo "dmi $(cat /sys/class/dmi/id/sys_vendor /sys/class/dmi/id/product_name 2>/dev/null | tr '\n' ' ')"
			echo "hypervisor-flag $(grep -qw hypervisor /proc/cpuinfo && echo yes || echo no) vmx/svm $(grep -owE 'vmx|svm' /proc/cpuinfo | sort -u | tr '\n' ' ')"
			echo "kvm $(ls -l /dev/kvm 2>&1)"
			echo "cpus $(nproc) mem $(free -m | awk '/Mem:/{print $2}') MB disk $(df -h / | awk 'NR==2{print $4}') free"
			echo "user $(id)"
			echo "sudo $(sudo -n true 2>&1 && echo passwordless || echo refused)"
			echo "cgroup $(stat -fc %T /sys/fs/cgroup)"
			echo "userns unprivileged_clone=$(cat /proc/sys/kernel/unprivileged_userns_clone 2>&1) apparmor_restrict=$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>&1)"
			echo "docker-cmd $D"
			echo "docker $($D version --format 'server {{.Server.Version}} client {{.Client.Version}}' 2>&1)"
			echo "docker-info $($D info --format 'default={{.DefaultRuntime}} runtimes={{range $k, $v := .Runtimes}}{{$k}},{{end}} driver={{.Driver}} cgroup={{.CgroupVersion}} security={{json .SecurityOptions}} root={{.DockerRootDir}}' 2>&1)"
			echo "docker-service $(systemctl is-active docker 2>&1) $(systemctl show -p FragmentPath docker 2>&1)"
			echo "daemon.json $(sudo cat /etc/docker/daemon.json 2>&1 | tr -d '\n' | head -c 400)"
			echo "podman $(podman --version 2>&1)"
			echo "keyutils $(command -v keyctl || echo absent)"
		} 2>&1
	)
	note "runner facts" "$out"
}

docs() {
	local out term hits=""
	out=$(curl -sS --max-time 30 "https://docs.blacksmith.sh/llms-full.txt" 2>&1)
	for term in firecracker microvm 'kvm' nested 'virtual machine' 'bare.?metal' 'docker daemon' 'sudo' 'gvisor|runsc' 'privileged'; do
		hits+="[$term] $(printf '%s' "$out" | grep -ioE ".{0,140}($term).{0,140}" | grep -viE 'gdpr|personal data|subprocessor' | head -n 3 | tr '\n' '|')"$'\n'
	done
	note "Blacksmith docs llms-full.txt: $(printf '%s' "$out" | wc -c) bytes, up to 3 excerpts per term" "$hits"
}

plant() {
	local t out
	mkdir -p /tmp/spike-other /tmp/spike-cred /tmp/spike-ws
	echo SPIKE-CANARY-HOME >"$HOME/spike-canary-home.txt"
	echo SPIKE-CANARY-TMP >/tmp/spike-other/canary.txt
	echo SPIKE-CANARY-FILE >"$SPIKE_CRED_FILE"
	echo SPIKE-CANARY-WS >/tmp/spike-ws/ws.txt
	cp "$SPIKE/reach.sh" "$SPIKE/pids.js" /tmp/spike-ws/
	chmod -R a+rX /tmp/spike-ws
	t=$(now)
	command -v keyctl >/dev/null || { sudo apt-get update -q >/dev/null 2>&1; sudo apt-get install -y -q keyutils >/dev/null 2>&1; }
	keyctl add user spike-canary SPIKE-CANARY-KEY @u >/dev/null
	sudo keyctl add user spike-canary SPIKE-CANARY-KEY @u >/dev/null
	# The host's own view, so a "no" in a sandbox means the sandbox hid it, not that the canary was missing.
	out=$(SPIKE_POS=SPIKE-CANARY-POS sh "$SPIKE/reach.sh" "$HOME" "$SPIKE_CRED_FILE" 2>&1)
	note "host baseline (canaries planted, keyutils $(ms_since "$t") ms; expect home, tmp, named-file, env, keyring found here)" "$out"
}

image() {
	local t out
	t=$(now)
	out=$($D build -q -t "$IMAGE" "$SPIKE" 2>&1 | tail -n 3)
	note "image built in $(ms_since "$t") ms" "$out$(printf '\n')images $($D images --digests --format '{{.Repository}}:{{.Tag}} {{.Digest}} {{.ID}}' 2>&1 | tr '\n' ' ')"
}

reach() {
	local rt=$1 out root uid
	root=$($D run --rm --runtime="$rt" --network none -e SPIKE_POS=SPIKE-CANARY-POS -v /tmp/spike-ws:/work "$IMAGE" \
		sh /work/reach.sh "$HOME" "$SPIKE_CRED_FILE" 2>&1)
	uid=$($D run --rm --runtime="$rt" --network none --user "$(id -u):$(id -g)" -e SPIKE_POS=SPIKE-CANARY-POS \
		-v /tmp/spike-ws:/work "$IMAGE" sh /work/reach.sh "$HOME" "$SPIKE_CRED_FILE" 2>&1)
	out=$(printf 'as root in the container: %s FAIL\n%s\nas the runner uid %s: %s FAIL\n%s' \
		"$(grep -c FAIL <<<"$root")" "$root" "$(id -u)" "$(grep -c FAIL <<<"$uid")" "$uid")
	note "reach under $rt, --network none, workspace mounted alone" "$out"
}

limits() {
	local rt=$1 pids under past tmp r
	pids=$($D run --rm --runtime="$rt" --network none --pids-limit 32 -v /tmp/spike-ws:/work "$IMAGE" node /work/pids.js 64 2>&1)
	r=$?
	pids="exit=$r $(printf '%s' "$pids" | tail -n 4 | tr '\n' ' ' | head -c 600)"
	under=$($D run --rm --runtime="$rt" --network none --memory 256m --memory-swap 256m "$IMAGE" \
		node -e 'Buffer.alloc(128 * 2 ** 20, 1); console.log("alive")' 2>&1)
	r=$?
	under="exit=$r $(printf '%s' "$under" | tail -n 1 | head -c 200)"
	past=$($D run --rm --runtime="$rt" --network none --memory 256m --memory-swap 256m "$IMAGE" \
		node -e 'Buffer.alloc(384 * 2 ** 20, 1); console.log("alive")' 2>&1)
	r=$?
	past="exit=$r $(printf '%s' "$past" | tail -n 1 | head -c 200)"
	tmp=$($D run --rm --runtime="$rt" --network none --tmpfs /scratch:rw,size=1m "$IMAGE" sh -c '
		if head -c 1048576 /dev/zero >/scratch/a 2>/dev/null; then echo "at=written"; else echo "at=refused"; fi
		if head -c 1 /dev/zero >>/scratch/a 2>/dev/null; then echo "past=written"; else echo "past=refused"; fi
		echo "size=$(stat -c %s /scratch/a)"' 2>&1 | tr '\n' ' ')
	note "limits under $rt" "$(printf 'pids (--pids-limit 32, asked for 64 sleeps; want refused>0 and 32 tasks): %s\nmemory 256m, 128 MiB (want alive exit=0): %s\nmemory 256m, 384 MiB (want exit=137): %s\ntmpfs size=1m (want at=written past=refused): %s' \
		"$pids" "$under" "$past" "$tmp")"
}

timings() {
	local rt=$1 t first second npm git tsc
	t=$(now)
	$D run --rm --runtime="$rt" "$IMAGE" true >/dev/null 2>&1
	first=$(ms_since "$t")
	t=$(now)
	$D run --rm --runtime="$rt" "$IMAGE" true >/dev/null 2>&1
	second=$(ms_since "$t")
	sudo rm -rf "/tmp/pkg-$rt"
	cp -r "$SPIKE/pkg" "/tmp/pkg-$rt"
	# shellcheck disable=SC2016
	local inner='s=$(date +%s%N); "$@" >/tmp/out 2>&1; r=$?; echo "inner=$((($(date +%s%N) - s) / 1000000))ms exit=$r $(tail -n 1 /tmp/out)"'
	t=$(now)
	npm=$($D run --rm --runtime="$rt" -v "/tmp/pkg-$rt:/pkg" -w /pkg "$IMAGE" sh -c "$inner" sh npm ci --no-audit --no-fund 2>&1 | tail -n 1)
	npm="outer=$(ms_since "$t")ms $npm"
	t=$(now)
	git=$($D run --rm --runtime="$rt" --network none -v "$GITHUB_WORKSPACE:/repo" -w /repo "$IMAGE" sh -c "$inner" sh git -c safe.directory='*' status --short 2>&1 | tail -n 1)
	git="outer=$(ms_since "$t")ms $git"
	t=$(now)
	tsc=$($D run --rm --runtime="$rt" --network none -v "/tmp/pkg-$rt:/pkg" -w /pkg "$IMAGE" sh -c "$inner" sh npx tsc --version 2>&1 | tail -n 1)
	tsc="outer=$(ms_since "$t")ms $tsc"
	note "timings under $rt" "$(printf 'first container run: %s ms, second: %s ms\nnpm ci (ms, typescript; network on): %s\ngit status in this checkout: %s\nnpx tsc --version: %s' \
		"$first" "$second" "$npm" "$git" "$tsc")"
}

pids_diag() {
	local rt=$1 lim out r lines=""
	for lim in 32 64 128 256; do
		out=$($D run --rm --runtime="$rt" --network none --pids-limit "$lim" "$IMAGE" sh -c 'echo started; cat /sys/fs/cgroup/pids.max 2>&1' 2>&1)
		r=$?
		lines+="limit $lim echo: exit=$r $(printf '%s' "$out" | tr '\n' ' ' | head -c 300)"$'\n'
	done
	for lim in 128 256; do
		out=$($D run --rm --runtime="$rt" --network none --pids-limit "$lim" -v /tmp/spike-ws:/work "$IMAGE" node /work/pids.js $((lim * 2)) 2>&1)
		r=$?
		lines+="limit $lim pids.js asks $((lim * 2)): exit=$r $(printf '%s' "$out" | tail -n 3 | tr '\n' ' ' | head -c 300)"$'\n'
	done
	note "pids-limit diagnosis under $rt" "$lines"
}

install_runsc() {
	local t r log
	t=$(now)
	log=$({
		set -e
		curl -fsSL https://gvisor.dev/archive.key | sudo gpg --batch --yes --dearmor -o /usr/share/keyrings/gvisor-archive-keyring.gpg
		echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/gvisor-archive-keyring.gpg] https://storage.googleapis.com/gvisor/releases release main" |
			sudo tee /etc/apt/sources.list.d/gvisor.list >/dev/null
		sudo apt-get update -q -o Dir::Etc::sourcelist=sources.list.d/gvisor.list -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0
		sudo apt-get install -y -q runsc
		sudo runsc install
		sudo systemctl restart docker
	} 2>&1)
	r=$?
	note "runsc install exit=$r in $(ms_since "$t") ms" "$(printf 'runsc %s\nruntimes %s\ndaemon.json %s\nimage still present: %s\n%s' \
		"$(runsc --version 2>&1 | head -n 1)" \
		"$($D info --format '{{range $k, $v := .Runtimes}}{{$k}},{{end}}' 2>&1)" \
		"$(sudo cat /etc/docker/daemon.json 2>&1 | tr -d '\n' | head -c 400)" \
		"$($D image inspect "$IMAGE" --format yes 2>&1)" \
		"$(printf '%s' "$log" | tail -n 8)")"
}

"$@"
