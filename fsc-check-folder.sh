#!/usr/bin/env bash
# Проверки на уже готовой папке: ни mkfs, ни mount не нужны — годится для macOS, Windows (WSL/Git Bash),
# любой ФС (внешний диск, флешка, сетевой шарик, примонтированный образ).
#   ./fsc-check-folder.sh <папка> [cmp]
#     cmp — после ручного umount/mount сравнить, что пережило размонтирование (иначе колонки remount пустые)
#   OUT=папка для артефактов (по умолчанию logs/<штамп> рядом со скриптом), NODE_BIN=node
#   FSC_TAG=как назвать ФС в сводке

set -u

HERE=$(cd -- "$(dirname -- "$0")" && pwd)
DIR=${1:?usage: $(basename "$0") <папка> [cmp]}
MODE=${2:-run}
NODE=${NODE_BIN:-node}

[ -f "$HERE/fsc-check.mjs" ] && [ -f "$HERE/fsc-summary.mjs" ] || {
	printf 'рядом должны лежать fsc-check.mjs и fsc-summary.mjs (%s)\n' "$HERE" >&2; exit 1; }
[ -d "$DIR" ] || { printf 'нет папки: %s\n' "$DIR" >&2; exit 1; }

OUT=${OUT:-$HERE/logs/$(date +%Y%m%d-%H%M%S)}
mkdir -p "$OUT" || { printf 'не создать %s\n' "$OUT" >&2; exit 1; }
OUT=$(cd -- "$OUT" && pwd)
LOG=$OUT/${MODE}.log
export FSC_JSON=$OUT/run.json FSC_SUMMARY=$OUT/summary.md
export FSC_TAG=${FSC_TAG:-$(basename "$(cd -- "$DIR" && pwd)")}

exec 3>&1
exec > >(tee "$LOG") 2>&1

"$NODE" "$HERE/fsc-check.mjs" "$DIR" "$MODE"
STATUS=$?

printf '\nартефакты: %s\n' "$OUT" >&3
printf '  лог: %s\n' "$LOG" >&3
[ -f "$FSC_SUMMARY" ] && [ -f "$FSC_SUMMARY" ] && printf '  сводка: %s\n' "$FSC_SUMMARY" >&3
[ "$MODE" = run ] && printf 'дальше: размонтируйте/смонтируйте и запустите %s %s cmp\n' "$(basename "$0")" "$DIR" >&3
exit $STATUS
