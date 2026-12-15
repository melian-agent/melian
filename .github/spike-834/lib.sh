# Sourced by the spike's steps. A cloud session cannot read job logs, so every result leaves as a notice annotation.
note() {
	title=$1
	shift
	msg=$(printf '%s' "$*" | head -c 3500)
	msg=${msg//'%'/'%25'}
	msg=${msg//$'\r'/'%0D'}
	msg=${msg//$'\n'/'%0A'}
	echo "::notice title=${RUNNER_LABEL}: ${title}::${msg}"
}

now() { date +%s%N; }
ms_since() { echo $((($(now) - $1) / 1000000)); }

D=docker
docker info >/dev/null 2>&1 || D="sudo docker"
IMAGE=spike834
SPIKE=$GITHUB_WORKSPACE/.github/spike-834
