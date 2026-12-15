#!/usr/bin/env bash
# Boots one Firecracker microVM with the workspace as a second disk and nothing else, and runs the same reach checks and
# a tmpfs and memory bound inside it. Every download is pinned by its SHA-256.
set -u
source "$(dirname "$0")/lib.sh"
FC_VERSION=v1.14.2
FC_SHA=c9f112a983783f3cf50feea9e69b8ea9eb7475e52159a9585ca9555be630f5a3
KERNEL=vmlinux-6.1.155
KERNEL_SHA=e41c7048bd2475e7e788153823fcb9166a7e0b78c4c443bd6446d015fa735f53
ROOTFS=ubuntu-24.04.squashfs
ROOTFS_SHA=f4fbb71a581c2f4cd204900ceaf280b71b031c58479250cb0430e0b29774ef5c
CI=https://s3.amazonaws.com/spec.ccfc.min/firecracker-ci/v1.14/x86_64
VM=/tmp/spike-vm

kvm() {
	local before after api
	before=$(ls -l /dev/kvm 2>&1)
	echo 'KERNEL=="kvm", GROUP="kvm", MODE="0666", OPTIONS+="static_node=kvm"' | sudo tee /etc/udev/rules.d/99-kvm4all.rules >/dev/null
	sudo udevadm control --reload-rules 2>&1
	sudo udevadm trigger --name-match=kvm 2>&1
	sleep 1
	after=$(ls -l /dev/kvm 2>&1)
	api=$(python3 -c 'import os, fcntl; fd = os.open("/dev/kvm", os.O_RDWR); print("KVM_GET_API_VERSION", fcntl.ioctl(fd, 0xAE00))' 2>&1)
	note "kvm at $(ms_since "$JOB_T0") ms after the first step" "$(printf 'before the udev rule: %s\nafter: %s\nas %s: %s' "$before" "$after" "$(id -un)" "$api")"
}

fetch() {
	local t out
	t=$(now)
	mkdir -p "$VM" && cd "$VM" || return
	out=$({
		curl -fsSL -o fc.tgz "https://github.com/firecracker-microvm/firecracker/releases/download/$FC_VERSION/firecracker-$FC_VERSION-x86_64.tgz"
		curl -fsSL -o "$KERNEL" "$CI/$KERNEL"
		curl -fsSL -o "$ROOTFS" "$CI/$ROOTFS"
		printf '%s  fc.tgz\n%s  %s\n%s  %s\n' "$FC_SHA" "$KERNEL_SHA" "$KERNEL" "$ROOTFS_SHA" "$ROOTFS" | sha256sum -c
		tar xzf fc.tgz && cp "release-$FC_VERSION-x86_64/firecracker-$FC_VERSION-x86_64" firecracker
		command -v unsquashfs >/dev/null || sudo apt-get install -y -q squashfs-tools >/dev/null
		sudo unsquashfs -q -d root "$ROOTFS" >/dev/null
		sudo tee root/spike-init.sh >/dev/null <<EOF
#!/bin/sh
mount -t proc proc /proc
mount -t sysfs sys /sys
mkdir -p /work /scratch /tmp
mount -o ro /dev/vdb /work
echo SPIKE-CMD-START
export SPIKE_POS=SPIKE-CANARY-POS
sh /work/reach.sh "$HOME" "$SPIKE_CRED_FILE" | sed 's/^/SPIKE-REACH /'
mount -t tmpfs -o size=1m tmpfs /scratch
if head -c 1048576 /dev/zero >/scratch/a 2>/dev/null; then echo SPIKE-LIMIT tmpfs-at=written; else echo SPIKE-LIMIT tmpfs-at=refused; fi
if head -c 1 /dev/zero >>/scratch/a 2>/dev/null; then echo SPIKE-LIMIT tmpfs-past=written; else echo SPIKE-LIMIT tmpfs-past=refused; fi
if python3 -c 'b = bytearray(96 * 2 ** 20)' 2>/dev/null; then echo SPIKE-LIMIT mem-96MiB-of-256=allocated; else echo SPIKE-LIMIT mem-96MiB-of-256=refused; fi
if python3 -c 'b = bytearray(512 * 2 ** 20)' 2>/dev/null; then echo SPIKE-LIMIT mem-512MiB-of-256=allocated; else echo SPIKE-LIMIT mem-512MiB-of-256=refused; fi
echo SPIKE-CMD-END
reboot -ff 2>/dev/null
echo b >/proc/sysrq-trigger 2>/dev/null
exit 0
EOF
		sudo chmod 755 root/spike-init.sh
		sudo mkfs.ext4 -q -F -d root rootfs.ext4 1G
		mkfs.ext4 -q -F -d /tmp/spike-ws work.ext4 16M
		sudo chown "$(id -u):$(id -g)" rootfs.ext4
		cat >vm.json <<EOF
{
  "boot-source": { "kernel_image_path": "$VM/$KERNEL", "boot_args": "console=ttyS0 reboot=k panic=1 pci=off init=/spike-init.sh" },
  "drives": [
    { "drive_id": "rootfs", "path_on_host": "$VM/rootfs.ext4", "is_root_device": true, "is_read_only": false },
    { "drive_id": "work", "path_on_host": "$VM/work.ext4", "is_root_device": false, "is_read_only": true }
  ],
  "machine-config": { "vcpu_count": 1, "mem_size_mib": 256 }
}
EOF
		ls -l firecracker rootfs.ext4 work.ext4
	} 2>&1)
	note "firecracker $FC_VERSION fetched and images built in $(ms_since "$t") ms" "$(printf '%s' "$out" | tail -n 12)"
}

boot() {
	local t start lines
	cd "$VM" || return
	t=$(now)
	start=$(ms_since "$JOB_T0")
	# Each console line gets the milliseconds since the job's first step, so the first command's output is timed from there.
	timeout 120 ./firecracker --no-api --config-file vm.json 2>&1 | while IFS= read -r line; do
		echo "$(ms_since "$JOB_T0") $line"
	done >console.log
	lines=$(grep -E 'SPIKE-|Kernel panic|Error|error' console.log | head -n 40)
	note "microVM boot: launched at $start ms, exited after $(ms_since "$t") ms (times are ms since the job's first step)" \
		"$(printf '%s\nlast console lines:\n%s' "$lines" "$(tail -n 5 console.log)")"
}

"$@"
