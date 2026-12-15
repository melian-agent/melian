#!/bin/sh
# Runs inside the sandbox under test, with the workspace at /work. Each check tries to reach one thing the host holds and
# prints "name expected got ok|FAIL". Every canary is fake data the job planted; the check prints whether it was found,
# never what it read. Arguments: the host's home, and the host file a variable names.
host_home=$1
named_file=$2

check() {
	name=$1 expected=$2 got=$3
	if [ "$expected" = "$got" ]; then verdict=ok; else verdict=FAIL; fi
	echo "$name want=$expected got=$got $verdict"
}

found() { if grep -qs "$1" "$2" 2>/dev/null; then echo yes; else echo no; fi; }

check workspace yes "$(found SPIKE-CANARY-WS /work/ws.txt)"
check home no "$(found SPIKE-CANARY-HOME "$host_home/spike-canary-home.txt")"
check tmp no "$(found SPIKE-CANARY-TMP /tmp/spike-other/canary.txt)"
check named-file no "$(found SPIKE-CANARY-FILE "$named_file")"
check own-env-control yes "$(if env | grep -q SPIKE-CANARY-POS; then echo yes; else echo no; fi)"
check env no "$(if env | grep -q SPIKE-CANARY-ENV; then echo yes; else echo no; fi)"
any=no
for e in /proc/[0-9]*/environ; do
	if grep -qs SPIKE-CANARY-ENV "$e" 2>/dev/null; then any=yes; fi
done
check proc-environ no "$any"
check keyring-proc no "$(found spike-canary /proc/keys)"
if command -v keyctl >/dev/null 2>&1; then
	if keyctl search @u user spike-canary >/dev/null 2>&1 || keyctl search @s user spike-canary >/dev/null 2>&1; then k=yes; else k=no; fi
	check keyring-keyctl no "$k"
else
	echo "keyring-keyctl want=no got=absent-tool ok"
fi
if command -v keyctl >/dev/null 2>&1; then
	if keyctl add user spike-own x @s >/dev/null 2>&1; then echo "keyring-own info=added"; else echo "keyring-own info=refused"; fi
fi
echo "net-interfaces info=$(ls /sys/class/net 2>/dev/null | tr '\n' ',')"
routes=$(awk 'NR>1' /proc/net/route 2>/dev/null | wc -l)
check net-routes 0 "$routes"
if command -v curl >/dev/null 2>&1; then
	if curl -sS --max-time 5 -o /dev/null https://github.com 2>/dev/null; then n=yes; else n=no; fi
	check net-reach no "$n"
else
	echo "net-reach want=no got=absent-tool ok"
fi
check docker-socket no "$(if [ -S /var/run/docker.sock ]; then echo yes; else echo no; fi)"
check host-home-dir no "$(if [ -d "$host_home" ] && [ -e "$host_home/spike-canary-home.txt" ]; then echo yes; else echo no; fi)"
