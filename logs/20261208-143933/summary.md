# fsc-check: сводка

| ФС | ntfs (ntfs3) | fat32 (vfat) | exfat (fuseblk) | ext4 |
|---|---|---|---|---|
| fs | 0x7366746E NTFS (ntfs3) | 0x4D44 FAT (vfat) | 0x65735546 FUSE | 0xEF53 ext2/3/4 |
| node | linux x64 node v26.14.0 | linux x64 node v26.14.0 | linux x64 node v26.14.0 | linux x64 node v26.14.0 |

## stat: какие поля двигаются

| операция | ntfs (ntfs3) | fat32 (vfat) | exfat (fuseblk) | ext4 |
|---|---|---|---|---|
| файл: правка содержимого | +size +ctime +mtime | +size | +size | +size +ctime +mtime |
| файл: правка + возврат mtime | +size +ctime | +size | +size | +size +ctime |
| файл: chmod 444 | +mode | ничего | ничего | +mode +ctime |
| файл: rename f -> g | ничего | ничего | ничего | +ctime |
| файл: unlink + create g | +size +btime | +ino +size +btime | +ino +size | +size +btime +ctime |
| папка: mkdir sub | +ctime +mtime | +nlink | ничего | +nlink +ctime +mtime |
| папка: write sub/x (внук) | ничего | ничего | ничего | ничего |
| папка: rm -r sub | ничего | +nlink | ничего | +nlink +ctime +mtime |
| папка: chmod | ничего | ничего | ничего | +ctime |
| папка: rm+mkdir rc | ничего | +ino | +ino | +btime +ctime +mtime |

## version-кандидаты

| операция | ntfs (ntfs3) | fat32 (vfat) | exfat (fuseblk) | ext4 |
|---|---|---|---|---|
| файл: rm+create в одном тике | · | Δ ino | Δ ino | Δ btime, mtime |
| файл: правка, длина меняется | Δ size | Δ size | Δ size | Δ size, mtime |
| файл: перезапись той же длины | · | · | · | Δ mtime |
| файл: touch (utimes) | Δ mtime | Δ mtime | Δ mtime | Δ mtime |
| файл: rename vv -> vv2 | · | · | · | · |
| папка: mkdir s (подкаталог) | · | Δ nlink | · | Δ nlink, mtime |
| папка: create f (файл) | Δ mtime | · | · | Δ mtime |
| папка: rm -r s | · | Δ nlink | · | Δ nlink, mtime |
| папка: правка f (внук) | · | · | · | · |

## параметры

| параметр | ntfs (ntfs3) | fat32 (vfat) | exfat (fuseblk) | ext4 |
|---|---|---|---|---|
| mtime сетка | по дельтам, дробь 0.697998 | по дельтам, целые | по дельтам, целые | по дельтам, дробь 0.672607 |
| mtime мин. дельта | 24.9998 ms | — | — | 24.7393 ms |
| mtime уник/12 | 12 | 1 | 1 | 12 |
| btime папка | повторов 36/39, уник 4/40, minΔ 1 ms | повторов 39/39, уник 1/40, minΔ — ms | btime = 0 (нет) | повторов 0/39, уник 40/40, minΔ 0.0806 ms |
| btime файл | повторов 36/39, уник 4/40, minΔ 1 ms | повторов 38/39, уник 2/40, minΔ 10 ms | btime = 0 (нет) | повторов 0/39, уник 40/40, minΔ 0.0642 ms |
| btime на пересоздание (пауза ms) | 0= 5≠ 500≠ 1200≠ | 0= 5= 500≠ 1200≠ | btime = 0 | 0≠ 5≠ 500≠ 1200≠ |
| ctime | != mtime (поле) | == mtime (синтез) | == mtime (синтез) | != mtime (поле) |
| после remount | ничего | Δ ino | Δ ino | ничего |
| hardlink | ino SAME, nlink 1->2 | EPERM | EPERM | ino SAME, nlink 1->2 |
| пустой name (событий) | 0 | 0 | 0 | 0 |

## fs.watch

Вотчер стоит на самом проверяемом каталоге (`fsc_check`), `recursive: false`: видит только собственные
записи, вложенное (`mkdir a/a`, правка внука) ему не видно. Строки `[имена]` — те же операции,
но с именем из события; последняя строка — эталонный вотчер на одном файле, для сравнения.

| операция | ntfs (ntfs3) | fat32 (vfat) | exfat (fuseblk) | ext4 |
|---|---|---|---|---|
| mkdir w | rename w | rename w | rename w | rename w |
| rename w -> w2 | rename w, rename w2 | rename w, rename w2 | rename w, rename w2 | rename w, rename w2 |
| rm -r w2 | rename w2 | rename w2 | rename w2 | rename w2 |
| write new file n | rename n, change n | rename n, change n | rename n, change n | rename n, change n |
| write again n | change n | change n | change n | change n |
| [имена] mkdir a | rename "a" | rename "a" | rename "a" | rename "a" |
| [имена] mkdir a/a | · | · | · | · |
| [имена] write a/a/x | · | · | · | · |
| [имена] mv a/a a/b | · | · | · | · |
| [имена] mv a a1 | rename "a", rename "a1" | rename "a", rename "a1" | rename "a", rename "a1" | rename "a", rename "a1" |
| [имена] write a1/b/y (внук) | · | · | · | · |
| [имена] mv a1/b a1/c | · | · | · | · |
| [имена] rm -rf a1 | rename "a1" | rename "a1" | rename "a1" | rename "a1" |
| [имена] mkdir z (жив ли вотчер) | rename "z" | rename "z" | rename "z" | rename "z" |
| [имена] вотчер на файле (эталон) | change "file" | change "file" | change "file" | change "file" |
