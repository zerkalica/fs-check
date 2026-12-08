#!/usr/bin/env bash
# NTFS/FAT32/exFAT/ext4 в RAM-образе + tmpfs: mkfs -> mount -> fsc-check.mjs -> umount -> mount -> cmp.
# Нужен root (или sudo) для loop-mount. Все проверки — в fsc-check.mjs, здесь только ФС.
#   ./fsc-check-linux-multiple.sh [ntfs|fat32|exfat|ext4|tmpfs ...]   (по умолчанию все, по очереди)
#   SIZE=64 (МБ), KEEP=1, NODE_BIN=node
#   OUT=папка для артефактов (по умолчанию logs/<штамп>, в ней run.log, run.json, summary.md,
#        образы при KEEP=1)

set -u

HERE=$(cd -- "$(dirname -- "$0")" && pwd)
SIZE=${SIZE:-64}
OUT=${OUT:-$HERE/logs/$(date +%Y%m%d-%H%M%S)}
mkdir -p "$OUT" || { printf 'не создать %s\n' "$OUT" >&2; exit 1; }
OUT=$(cd -- "$OUT" && pwd)
LOG=${LOG:-$OUT/run.log}
export FSC_JSON=$OUT/run.json FSC_SUMMARY=$OUT/summary.md
rm -f "$FSC_JSON" "$FSC_SUMMARY"

exec 3>&1
exec > >(tee "$LOG") 2>&1

[ -f "$HERE/fsc-check.mjs" ] && [ -f "$HERE/fsc-summary.mjs" ] || {
	printf 'рядом должны лежать fsc-check.mjs и fsc-summary.mjs (%s)\n' "$HERE" >&2; exit 1; }

WANT=${*:-ntfs fat32 exfat ext4 tmpfs}
NODE=${NODE_BIN:-node}
[ "$(id -u)" = 0 ] && SUDO= || SUDO=sudo
ERR=$(mktemp "${TMPDIR:-/tmp}/fsc-check.XXXXXX")
IMG= MNT= DONE= SKIPPED=

cleanup() {
	trap - EXIT
	[ -n "$MNT" ] && grep -qs " $MNT " /proc/mounts && $SUDO umount "$MNT"
	[ -n "$IMG" ] && [ "${KEEP:-}" != 1 ] && $SUDO rm -f "$IMG"
	[ -n "$MNT" ] && rmdir "$MNT" 2>/dev/null
	rm -f "$ERR"
	printf '\nпрогнано:%s\nпропущено:%s\n' "${DONE:- нет}" "${SKIPPED:- нет}" >&3
	# колонка в сводке появляется только если mjs успел записать JSON: молча пропавшую ФС назовём вслух
	if [ -f "$FSC_JSON" ]; then
		for fs in $DONE; do
			grep -q "\"$fs (" "$FSC_JSON" || printf 'нет данных в сводке: %s (смотрите лог)\n' "$fs" >&3
		done
	fi
	printf 'артефакты: %s\n' "$OUT" >&3
	[ -f "$LOG" ] && printf '  лог: %s\n' "$LOG" >&3
	[ -f "$FSC_SUMMARY" ] && printf '  сводка: %s\n' "$FSC_SUMMARY" >&3
}
trap cleanup EXIT INT TERM

# /dev/loopN не создан udev'ом (контейнер) — правится mknod
loop_node() {
	local d
	d=$($SUDO losetup -f 2>/dev/null) || return 0
	[ -n "$d" ] || return 0
	[ -e "$d" ] && return 0
	$SUDO mknod "$d" b 7 "${d#/dev/loop}" 2>/dev/null && printf 'создан узел %s\n' "$d"
}

do_mount() {   # <тип> <опции> <источник>
	loop_node
	$SUDO mount -t "$1" -o "$2" "$3" "$MNT" 2>"$ERR" || return 1
	# ext4 (и tmpfs без uid=) монтируются с корнем, принадлежащим root: mjs пишет от юзера
	$SUDO chown "$(id -u):$(id -g)" "$MNT" 2>/dev/null
	return 0
}

do_umount() {
	[ -n "$MNT" ] && grep -qs " $MNT " /proc/mounts && $SUDO umount "$MNT"
	return 0
}

cleanup_fs() {
	do_umount
	if [ -n "$IMG" ]; then
		if [ "${KEEP:-}" = 1 ]; then
			if $SUDO mv -f "$IMG" "$OUT/" 2>/dev/null; then
				IMG=$OUT/${IMG##*/}
				$SUDO chown "$(id -u):$(id -g)" "$IMG" 2>/dev/null
				printf 'сохранён образ: %s\n' "$IMG"
			else
				printf 'образ остался: %s\n' "$IMG"
			fi
		else
			$SUDO rm -f "$IMG"
		fi
	fi
	IMG=
	[ -n "$MNT" ] && rmdir "$MNT" 2>/dev/null
	MNT=
	return 0
}

bail() { cleanup_fs; return 1; }

run_fs() {
	local fs=$1 mkfs opts drv fuse pkg mopt src mos
	local mnt_opts="uid=$(id -u),gid=$(id -g),umask=000"
	case $fs in
		ntfs)  mkfs=$(command -v mkfs.ntfs || command -v mkntfs || true); opts="-F -Q -L NTFS";  drv=ntfs3; fuse=ntfs-3g; pkg=ntfs-3g;   mopt=$mnt_opts ;;
		fat32) mkfs=$(command -v mkfs.vfat || command -v mkfs.fat || true); opts="-F 32 -n FAT32"; drv=vfat;  fuse=;         pkg=dosfstools; mopt=$mnt_opts ;;
		exfat) mkfs=$(command -v mkfs.exfat || true);                      opts="-L EXFAT";     drv=exfat; fuse=exfat;    pkg=exfatprogs; mopt=$mnt_opts ;;
		ext4)  mkfs=$(command -v mkfs.ext4 || command -v mke2fs || true);  opts="-q -F -L EXT4"; drv=ext4; fuse=;         pkg=e2fsprogs;  mopt= ;;
		tmpfs) mkfs=:;                                                     opts=;               drv=tmpfs; fuse=;        pkg=;           mopt="size=${SIZE}M,uid=$(id -u),umask=000" ;;
		*) printf 'неизвестная ФС: %s (ntfs|fat32|exfat|ext4|tmpfs)\n' "$fs"; return 1 ;;
	esac
	if [ -z "$mkfs" ]; then
		printf 'пропуск %s: нет mkfs (apt install %s)\n' "$fs" "$pkg"
		return 1
	fi

	IMG=
	if [ "$fs" = tmpfs ]; then
		src=tmpfs                      # tmpfs живёт в памяти, образ не нужен
		mos="rw,$mopt"
	else
		if [ -w /dev/shm ]; then IMG=/dev/shm/fsc-check-$fs-$$.img; else IMG=${TMPDIR:-/tmp}/fsc-check-$fs-$$.img; fi
		src=$IMG
		mos="loop,rw"
		[ -n "$mopt" ] && mos="$mos,$mopt"
	fi
	MNT=$(mktemp -d "${TMPDIR:-/tmp}/fsc-check-$fs.XXXXXX")
	export FSC_TAG=$fs FSC_DRV=$drv

	printf '\n=== %s ===\n' "$fs"
	[ -n "$IMG" ] && printf 'образ: %s (%s МБ)\n' "$IMG" "$SIZE"
	printf 'точка: %s, драйвер: %s%s\n' "$MNT" "$drv" "${fuse:+ (или $fuse)}"
	[ "$fs" = fat32 ] && [ "$SIZE" -lt 33 ] && printf 'внимание: FAT32 требует ≥33 МБ, иначе получится FAT16\n'
	[ "$fs" = tmpfs ] && printf 'tmpfs: образ не нужен, размер %s МБ, umount стирает содержимое\n' "$SIZE"

	if [ -n "$IMG" ]; then
		if ! $SUDO dd if=/dev/zero of="$IMG" bs=1M count="$SIZE" status=none; then
			printf 'dd не удался\n'; bail
		fi
		if ! $SUDO "$mkfs" $opts "$IMG" 2>"$ERR"; then
			printf 'mkfs %s не сработал, повтор без опций:\n' "$opts"; sed 's/^/  /' "$ERR"
			$SUDO "$mkfs" "$IMG" 2>"$ERR" || { sed 's/^/  /' "$ERR"; printf 'mkfs не удался\n'; bail; }
		fi
	fi

	if ! do_mount "$drv" "$mos" "$src"; then
		sed 's/^/  /' "$ERR"
		if [ -n "$fuse" ]; then
			printf 'пробую драйвер %s\n' "$fuse"
			do_mount "$fuse" "$mos" "$src" || { sed 's/^/  /' "$ERR"; printf 'не смонтировалось\n'; bail; }
		else
			printf 'не смонтировалось\n'; bail
		fi
	fi

	"$NODE" "$HERE/fsc-check.mjs" "$MNT" || printf 'прогон завершился с ошибкой\n'

	do_umount
	if [ "$fs" = tmpfs ]; then
		printf 'remount: tmpfs стирает содержимое при umount — сравнение пропущено\n'
		cleanup_fs
		return 0
	fi
	if do_mount "$drv" "$mos" "$src" || { [ -n "$fuse" ] && do_mount "$fuse" "$mos" "$src"; }; then
		"$NODE" "$HERE/fsc-check.mjs" "$MNT" cmp || printf 'cmp завершился с ошибкой\n'
	else
		printf 'remount не удался — сравнение пропущено\n'
	fi
	cleanup_fs
	return 0
}

for fs in $WANT; do
	if run_fs "$fs"; then DONE="$DONE $fs"; else SKIPPED="$SKIPPED $fs"; fi
done
