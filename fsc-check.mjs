import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import render from './fsc-summary.mjs'

const root = process.argv[ 2 ]
const mode = process.argv[ 3 ] ?? 'run'

if( !root || !fs.existsSync( root ) ) {
	console.error( 'usage: node fsc-check.mjs <папка на тестируемой ФС> [cmp]' )
	process.exit( 1 )
}

const MAGIC = {
	'0xEF53' : 'ext2/3/4', '0x1021994' : 'tmpfs', '0x794C7630' : 'overlayfs',
	'0x4D44' : 'FAT (vfat)', '0x2011BAB0' : 'exFAT',
	'0x7366746E' : 'NTFS (ntfs3)', '0x5346544E' : 'NTFS',
	'0x6969' : 'NFS', '0x65735546' : 'FUSE', '0xFE534D42' : 'SMB2', '0xFF534D42' : 'CIFS',
	'0x517B' : 'SMB', '0x9FA0' : 'proc', '0x62656572' : 'sysfs', '0x01021997' : '9p',
}

function fs_type( p ) {
	try {
		const s = fs.statfsSync( p )
		const hex = '0x' + Number( s.type ).toString( 16 ).toUpperCase()
		return `${ hex } ${ MAGIC[ hex ] ?? '?' }`
	} catch( e ) {
		return `n/a (${ e.code })`  // macOS/Windows: числового типа нет
	}
}

function mount_info( p ) {
	if( os.platform() !== 'linux' ) return null
	try {
		let best = null
		for( const line of fs.readFileSync( '/proc/self/mountinfo', 'utf8' ).split( '\n' ) ) {
			const dash = line.indexOf( ' - ' )
			if( dash < 0 ) continue
			const left = line.slice( 0, dash ).split( ' ' )
			const right = line.slice( dash + 3 ).split( ' ' )
			const mp = left[ 4 ].replace( /\\040/g, ' ' )
			if( p !== mp && !p.startsWith( mp.replace( /\/$/, '' ) + '/' ) ) continue
			if( !best || mp.length > best.mp.length ) best = { mp, type : right[ 0 ], src : right[ 1 ], opts : left[ 5 ] }
		}
		return best
	} catch( e ) { return null }
}

function snap( p ) {
	try {
		const s = fs.statSync( p )
		return {
			ino : String( s.ino ), nlink : s.nlink, size : s.size, blocks : s.blocks,
			btime : s.birthtimeMs, ctime : s.ctimeMs, mtime : s.mtimeMs,
			mode : '0' + ( s.mode & 0o777 ).toString( 8 ),
		}
	} catch( e ) { return { err : e.code } }
}

const clock = ms => new Date( ms ).toISOString().slice( 11, 23 )
const field = { btime : 'birthtimeMs', ctime : 'ctimeMs', mtime : 'mtimeMs' }

// всё измеренное складывается сюда и (если задан FSC_JSON) уезжает в общий JSON,
// из которого fsc-summary.mjs рисует сводную таблицу рядом с логом
const JSON_OUT = process.env.FSC_JSON ?? ''
const R = { sections : {}, version : {}, watch : {} }

function merge_json() {
	if( ! JSON_OUT ) return
	let all = {}
	try { all = JSON.parse( fs.readFileSync( JSON_OUT, 'utf8' ) ) } catch( e ) {}
	const tag = process.env.FSC_TAG ?? ''
	const key = tag ? `${ tag } (${ R.fs ?? '?' })` : ( R.fs ?? 'unknown' )
	const prev = all[ key ] ?? {}
	for( const [ k, v ] of Object.entries( R ) ) {
		prev[ k ] = v && typeof v === 'object' && ! Array.isArray( v ) && prev[ k ] && typeof prev[ k ] === 'object'
			? { ... prev[ k ], ... v }
			: v
	}
	all[ key ] = prev
	try { fs.writeFileSync( JSON_OUT, JSON.stringify( all, null, 1 ) ) } catch( e ) { console.error( `FSC_JSON: ${ e.code }` ) }
	return all
}

// json + сводка рядом с логом; вызывается и в run, и в cmp (сводка дорисовывается)
function publish() {
	const all = merge_json()
	const out = process.env.FSC_SUMMARY
	if( !out || !all ) return
	try { fs.writeFileSync( out, render( all ) + '\n' ) } catch( e ) { console.error( `FSC_SUMMARY: ${ e.code }` ) }
}

function diff( title, a, b ) {
	if( a.err || b.err ) return console.log( `${ title.padEnd( 32 ) } ERR ${ a.err ?? b.err }` )
	const keys = [ 'ino', 'nlink', 'size', 'blocks', 'mode', ...Object.keys( field ) ]
	const changed = keys.filter( k => String( a[ k ] ) !== String( b[ k ] ) )
	R.sections[ title ] = changed
	console.log( `${ title.padEnd( 32 ) } ${ changed.length ? changed.join( ' ' ) : '(ничего)' }` )
	for( const k of Object.keys( field ) ) {
		if( !changed.includes( k ) ) continue
		const d = b[ k ] - a[ k ]
		const sign = d > 0 ? '+' : ''
		console.log( `${ ''.padEnd( 32 ) } ${ field[ k ] } ${ clock( a[ k ] ) } -> ${ clock( b[ k ] ) } (${ sign }${ d.toFixed( 4 ) } ms)` )
	}
	return changed
}

const gcd = ( a, b ) => b ? gcd( b, a % b ) : a
const try_ = cb => { try { cb() } catch( e ) { console.log( `  (пропущено: ${ e.code })` ) } }
const drop = p => fs.rmSync( p, { recursive : true, force : true } )
const sleep = ms => Atomics.wait( new Int32Array( new SharedArrayBuffer( 4 ) ), 0, 0, ms )
const wait = ms => new Promise( r => setTimeout( r, ms ) )

R.tag = process.env.FSC_TAG ?? null
R.fs = fs_type( root )
R.driver = mount_info( root )?.type ?? null
R.platform = `${ os.platform() } ${ os.arch() } node ${ process.version }`

const D = path.join( root, 'fsc_check' )
const F = name => path.join( D, name )
const SNAP = F( '.snap.json' )
const PAST = new Date( '2020-01-01T00:00:00Z' )

// --- cmp: что переживает umount (снимок пишет run) ---
if( mode === 'cmp' ) {

	if( ! fs.existsSync( SNAP ) ) {
		console.error( `нет снимка ${ SNAP } — сначала прогоните run` )
		process.exit( 1 )
	}
	const before = JSON.parse( fs.readFileSync( SNAP, 'utf8' ) )
	console.log( `fs: ${ fs_type( root ) }  (после remount)\n` )
	R.remount = {}
	for( const k of Object.keys( before ) ) {
		const s = snap( F( k ) )
		const changed = diff( `${ k }: до/после remount`, before[ k ], s )
		const eq = !s.err && !before[ k ].err && s.ctime === s.mtime
		R.remount[ k ] = { changed : changed ?? [], ctimeEqMtime : eq }
		if( !s.err && !before[ k ].err ) console.log( `  ${ k }: ctime ${ s.ctime === s.mtime ? '== mtime -> синтезируется из mtime' : '!= mtime -> отдельное поле' }` )
	}
	R.sections = {}
	console.log( '\nctime SAME после remount = ctime не теряется при umount; DIFF = живёт только в памяти' )
	publish()
	if( !process.env.KEEP ) fs.rmSync( D, { recursive : true, force : true } )
	process.exit( 0 )
}

// --- основной прогон ---

console.log( `platform : ${ os.platform() } ${ os.arch() } node ${ process.version }` )
console.log( `target   : ${ D }` )
console.log( `fs       : ${ fs_type( root ) }` )
const mi = mount_info( root )
if( mi ) console.log( `mount    : ${ mi.src } on ${ mi.mp } (${ mi.type }) ${ mi.opts }` )
console.log( `tz       : ${ Intl.DateTimeFormat().resolvedOptions().timeZone } offset ${ new Date().getTimezoneOffset() } min\n` )

const want = process.env.FSC_DRV ?? ''
if( want && mi && mi.type !== want ) console.log( `внимание: смонтирован ${ mi.type }, а не ${ want } (fuse) — stat/вотчер могут вести себя иначе\n` )

fs.rmSync( D, { recursive : true, force : true } )
fs.mkdirSync( D, { recursive : true } )

// 1. правка содержимого
fs.writeFileSync( F( 'f' ), 'a' )
const f_created = snap( F( 'f' ) )
sleep( 60 )
fs.writeFileSync( F( 'f' ), 'bb' )
diff( 'файл: правка содержимого', f_created, snap( F( 'f' ) ) )

// 2. ctime строго сильнее mtime? правка + возврат mtime
fs.utimesSync( F( 'f' ), PAST, PAST )
const f_before = snap( F( 'f' ) )
sleep( 60 )
fs.appendFileSync( F( 'f' ), 'ccc' )
fs.utimesSync( F( 'f' ), PAST, PAST )
diff( 'файл: правка + возврат mtime', f_before, snap( F( 'f' ) ) )

// 3. chmod
const f_mode = snap( F( 'f' ) )
try_( () => fs.chmodSync( F( 'f' ), 0o444 ) )
diff( 'файл: chmod 444', f_mode, snap( F( 'f' ) ) )
try_( () => fs.chmodSync( F( 'f' ), 0o644 ) )

// 4. rename внутри тома
const f_ren = snap( F( 'f' ) )
fs.renameSync( F( 'f' ), F( 'g' ) )
diff( 'файл: rename f -> g', f_ren, snap( F( 'g' ) ) )

// 5. unlink + мгновенное пересоздание того же имени (tunneling на NTFS)
const g_before = snap( F( 'g' ) )
fs.unlinkSync( F( 'g' ) )
fs.writeFileSync( F( 'g' ), 'a' )
fs.utimesSync( F( 'g' ), PAST, PAST )
diff( 'файл: unlink + create g', g_before, snap( F( 'g' ) ) )

// 6. copy вместо rename — новый inode?
fs.copyFileSync( F( 'g' ), F( 'h' ) )
const g2 = snap( F( 'g' ) ), h = snap( F( 'h' ) )
console.log( `${ 'файл: copy g -> h'.padEnd( 32 ) } ino ${ g2.ino === h.ino ? 'SAME' : 'DIFF' }, btime ${ g2.btime === h.btime ? 'SAME' : 'DIFF' }, ctime ${ g2.ctime === h.ctime ? 'SAME' : 'DIFF' }` )

// 7. папка: влияет ли содержимое на её собственные даты
const d0 = snap( D )
fs.mkdirSync( F( 'sub' ) )
diff( 'папка: mkdir sub', d0, snap( D ) )
const d1 = snap( D )
fs.writeFileSync( F( 'sub/x' ), 'x' )
diff( 'папка: write sub/x (внук)', d1, snap( D ) )
const d2 = snap( D )
fs.rmSync( F( 'sub' ), { recursive : true } )
diff( 'папка: rm -r sub', d2, snap( D ) )
const d3 = snap( D )
try_( () => fs.chmodSync( D, 0o755 ) )
diff( 'папка: chmod', d3, snap( D ) )

// папка: пересоздание в одном тике (худший случай для гейта по birthtime)
fs.mkdirSync( F( 'rc' ) )
const rc1 = snap( F( 'rc' ) )
fs.rmSync( F( 'rc' ), { recursive : true, force : true } )
fs.mkdirSync( F( 'rc' ) )
const rc2 = snap( F( 'rc' ) )
diff( 'папка: rm+mkdir rc', rc1, rc2 )
console.log( `${ ' '.repeat( 32 ) }btime ${ rc1.btime === rc2.btime ? 'SAME -> гейт по birthtime не отличит пересоздание' : 'DIFF -> отличит' }, ino ${ rc1.ino === rc2.ino ? 'SAME' : 'DIFF -> отличает пересоздание' }` )
fs.rmSync( F( 'rc' ), { recursive : true, force : true } )

// 8. разрешение mtime — сетка значений
{
	const vals = []
	for( let i = 0; i < 12; i++ ) {
		fs.writeFileSync( F( 'gran' ), 'x'.repeat( i + 1 ) )
		vals.push( snap( F( 'gran' ) ).mtime )
		sleep( 25 )
	}
	const uniq = [ ...new Set( vals ) ]
	const deltas = uniq.slice( 1 ).map( ( v, i ) => v - uniq[ i ] ).filter( d => d > 0 )
	console.log( `\nmtime resolution (12 записей, ${ uniq.length } уникальных)` )
	console.log( `  целые мс (без дроби)   ${ vals.every( v => v % 1 === 0 ) ? 'ДА' : 'нет' }   дробь: ${ vals[ 0 ] % 1 }` )
	console.log( `  минимальная дельта     ${ deltas.length ? Math.min( ...deltas ).toFixed( 4 ) + ' ms' : 'все одинаковые!' }` )
	const ints = deltas.length > 0 && deltas.every( d => Number.isInteger( d ) ) && vals.every( v => Number.isInteger( v ) )
	const grid = ints ? deltas.reduce( gcd ) : null
	const hint = { 2000 : 'FAT32 (2 c)', 1000 : '1 c', 10 : '10 мс', 1 : '1 мс', 100 : '100 мс' }
	console.log( `  сетка (НОД дельт)      ${ grid ? `${ grid } ms${ hint[ grid ] ? ' -> ' + hint[ grid ] : '' }` : 'по дельтам не определить' }` )
	R.mtime = { uniq : uniq.length, ints : vals.every( v => v % 1 === 0 ), fraction : vals[ 0 ] % 1, minDelta : deltas.length ? Math.min( ...deltas ) : null, grid }
}

// 8b. разрешение birthtime — окно, в котором пересоздание неотличимо
{
	const mk = ( label, create, remove ) => {
		const vals = []
		for( let i = 0; i < 40; i++ ) {
			remove()
			create()
			vals.push( snap( F( 'bt' ) ).btime )
		}
		remove()
		if( vals.every( v => v === 0 ) ) {
			R.btime ??= {}
			R.btime[ label.startsWith( 'mkdir' ) ? 'folder' : 'file' ] = { zero : true }
			return console.log( `birthtime ${ label.padEnd( 16 ) } btime = 0 (ФС не отдаёт время создания) — тест неприменим` )
		}
		const uniq = new Set( vals )
		let same = 0, min = Infinity
		for( let i = 1; i < vals.length; i++ ) {
			const d = vals[ i ] - vals[ i - 1 ]
			if( d === 0 ) same++
			else if( d < min ) min = d
		}
		console.log( `birthtime ${ label.padEnd( 16 ) } повторов ${ same }/39, min Δ ${ min === Infinity ? 'все одинаковые' : min.toFixed( 4 ) + ' ms' }, уникальных ${ uniq.size }/40` )
		R.btime ??= {}
		R.btime[ label.startsWith( 'mkdir' ) ? 'folder' : 'file' ] = { repeats : same, minDelta : min === Infinity ? null : min, uniq : uniq.size, zero : false }
	}
	mk( 'mkdir (папка)', () => fs.mkdirSync( F( 'bt' ) ), () => fs.rmSync( F( 'bt' ), { recursive : true, force : true } ) )
	mk( 'write (файл)', () => fs.writeFileSync( F( 'bt' ), 'x' ), () => fs.rmSync( F( 'bt' ), { recursive : true, force : true } ) )
}

// 8c. сетка birthtime: пауза между созданиями -> шаг birthtime
{
	const sleep_ms = ms => Atomics.wait( new Int32Array( new SharedArrayBuffer( 4 ) ), 0, 0, ms )
	const probe = ( label, create, remove ) => {
		const gaps = [ 0, 300, 900, 1500, 2100 ]
		const vals = []
		const rows = []
		for( const gap of gaps ) {
			remove()
			if( gap ) sleep_ms( gap )
			create()
			const b = snap( F( 'bt' ) ).btime
			vals.push( b )
			rows.push( `${ String( gap ).padStart( 4 ) } -> ${ clock( b ) }${ vals.length < 2 ? '' : `  (Δbtime ${ ( b - vals[ vals.length - 2 ] ).toFixed( 4 ) } ms)` }` )
		}
		remove()
		if( vals.every( v => v === 0 ) ) return console.log( `birthtime ${ label.padEnd( 8 ) } btime = 0 (ФС не отдаёт время создания) — тест неприменим` )
		console.log( `birthtime ${ label.padEnd( 8 ) } ` + rows.join( '\n' + ' '.repeat( 22 ) ) )
	}
	probe( 'папка', () => fs.mkdirSync( F( 'bt' ) ), () => fs.rmSync( F( 'bt' ), { recursive : true, force : true } ) )
	probe( 'файл', () => fs.writeFileSync( F( 'bt' ), 'x' ), () => fs.rmSync( F( 'bt' ), { recursive : true, force : true } ) )
}

// 9. вотчер на этой ФС
{
	console.log( '\nfs.watch: вотчер на самом каталоге fsc_check (recursive: false), вложенное ему не видно:' )
	const events = []
	const w = fs.watch( D )
	w.on( 'change', ( type, name ) => events.push( [ type, name ] ) )
	w.on( 'error', e => events.push( [ 'error', e.code ] ) )
	const step = async ( title, cb ) => {
		events.length = 0
		cb()
		await wait( 300 )
		R.watch[ title ] = events.map( e => e.join( ' ' ) )
		console.log( `  ${ title.padEnd( 26 ) } ${ JSON.stringify( events ) }` )
	}
	await step( 'mkdir w', () => fs.mkdirSync( F( 'w' ) ) )
	await step( 'rename w -> w2', () => fs.renameSync( F( 'w' ), F( 'w2' ) ) )
	await step( 'rm -r w2', () => fs.rmSync( F( 'w2' ), { recursive : true } ) )
	await step( 'write new file n', () => fs.writeFileSync( F( 'n' ), 'n' ) )
	await step( 'write again n', () => fs.writeFileSync( F( 'n' ), 'nn' ) )
	w.close()
}

// 9b. имена в событиях: вложенный одноимённый каталог (a/a), переименование вотчируемого
// каталога (mv a a1), переименование внутри (mv a1/a a1/b), и бывает ли name пустым
{
	const label = name => name === null ? 'null' : name === '' ? '""' : `"${ name }"`
	let empty = 0
	const events = []
	const w = fs.watch( D )
	const on = ( type, name ) => {
		if( !name ) empty++
		events.push( `${ type } ${ label( name ) }` )
	}
	w.on( 'change', on )

	const step = async ( title, cb ) => {
		events.length = 0
		cb()
		await wait( 300 )
		R.watch[ `[имена] ${ title }` ] = events.slice()
		console.log( `  ${ title.padEnd( 26 ) } ${ events.length ? events.join( ', ' ) : '(ничего)' }` )
	}
	console.log( '\nfs.watch, имена: тот же вотчер на каталоге fsc_check, смотрим что в name:' )
	await step( 'mkdir a', () => fs.mkdirSync( F( 'a' ) ) )
	await step( 'mkdir a/a', () => fs.mkdirSync( F( 'a/a' ) ) )
	await step( 'write a/a/x', () => fs.writeFileSync( F( 'a/a/x' ), 'x' ) )
	await step( 'mv a/a a/b', () => fs.renameSync( F( 'a/a' ), F( 'a/b' ) ) )
	await step( 'mv a a1', () => fs.renameSync( F( 'a' ), F( 'a1' ) ) )
	await step( 'write a1/b/y (внук)', () => fs.writeFileSync( F( 'a1/b/y' ), 'y' ) )
	await step( 'mv a1/b a1/c', () => fs.renameSync( F( 'a1/b' ), F( 'a1/c' ) ) )
	await step( 'rm -rf a1', () => fs.rmSync( F( 'a1' ), { recursive : true, force : true } ) )
	await step( 'mkdir z (жив ли вотчер)', () => fs.mkdirSync( F( 'z' ) ) )
	w.close()
	fs.rmSync( F( 'z' ), { recursive : true, force : true } )
	R.watch_empty = empty
	console.log( `  пустой name: ${ empty } событий${ empty ? '' : ' (Linux: inotify всегда отдаёт имя)' }` )

	// эталон: вотчер на одном файле — что вообще приходит в name
	fs.writeFileSync( F( 'file' ), 'x' )
	const fe = []
	const fw = fs.watch( F( 'file' ) )
	fw.on( 'change', ( type, name ) => fe.push( `${ type } ${ label( name ) }` ) )
	await wait( 100 )
	fs.appendFileSync( F( 'file' ), 'y' )
	await wait( 300 )
	fw.close()
	console.log( `  ${ 'вотчер на файле (эталон)'.padEnd( 26 ) } ${ fe.length ? fe.join( ', ' ) : '(ничего)' }` )
	R.watch[ '[имена] вотчер на файле (эталон)' ] = fe.slice()
	fs.rmSync( F( 'file' ), { force : true } )
}

// 10. mtime vs birthtime + что вообще годится в version
{
	const cols = [ 'ino', 'size', 'nlink', 'btime', 'mtime' ]
	const row = ( label, a, b ) => {
		const marks = cols.map( k => `${ k } ${ String( a[ k ] ) === String( b[ k ] ) ? '·' : 'Δ' }` ).join( '  ' )
		R.version[ label ] = cols.filter( k => String( a[ k ] ) !== String( b[ k ] ) )
		console.log( `  ${ label.padEnd( 30 ) } ${ marks }` )
	}
	console.log( '\nversion-кандидаты: Δ = поле изменилось, · = нет' )

	const P = F( 'vv' )
	drop( P )

	// пересоздание в одном тике, содержимое то же
	fs.writeFileSync( P, 'abc' )
	const c1 = snap( P )
	drop( P )
	fs.writeFileSync( P, 'abc' )
	row( 'файл: rm+create в одном тике', c1, snap( P ) )

	// правка содержимого с изменением длины
	const e1 = snap( P )
	fs.appendFileSync( P, 'de' )
	row( 'файл: правка, длина меняется', e1, snap( P ) )

	// перезапись той же длины — слепая зона без хеша
	const e2 = snap( P )
	fs.writeFileSync( P, 'xyzwv' )
	row( 'файл: перезапись той же длины', e2, snap( P ) )

	// юзер ставит mtime
	const t1 = snap( P )
	fs.utimesSync( P, PAST, PAST )
	row( 'файл: touch (utimes)', t1, snap( P ) )

	// rename внутри того же каталога
	const r1 = snap( P )
	fs.renameSync( P, F( 'vv2' ) )
	row( 'файл: rename vv -> vv2', r1, snap( F( 'vv2' ) ) )
	drop( F( 'vv2' ) )

	// насколько btime и mtime расходятся сразу после создания
	fs.writeFileSync( P, 'abc' )
	const s = snap( P )
	if( s.btime === 0 ) console.log( '  btime - mtime: btime отсутствует (0) — считать нечего' )
	else console.log( `  btime - mtime после создания = ${ ( s.btime - s.mtime ).toFixed( 4 ) } ms  (btime ${ clock( s.btime ) }, mtime ${ clock( s.mtime ) })` )
	drop( P )

	// папка: что двигает nlink, что mtime
	const DV = F( 'vd' )
	drop( DV )
	fs.mkdirSync( DV )
	const v1 = snap( DV )
	fs.mkdirSync( path.join( DV, 's' ) )
	row( 'папка: mkdir s (подкаталог)', v1, snap( DV ) )
	const v2 = snap( DV )
	fs.writeFileSync( path.join( DV, 'f' ), 'x' )
	row( 'папка: create f (файл)', v2, snap( DV ) )
	const v3 = snap( DV )
	drop( path.join( DV, 's' ) )
	row( 'папка: rm -r s', v3, snap( DV ) )
	const v4 = snap( DV )
	fs.appendFileSync( path.join( DV, 'f' ), 'y' )
	row( 'папка: правка f (внук)', v4, snap( DV ) )
	drop( DV )
}

// 11. tunneling: восстанавливается ли btime при быстром пересоздании того же имени
// (Windows NTFS — да, по ~15 c; linux-драйверы ntfs3/ntfs-3g — нет; FAT — только если
// пересоздание попало в одну сетку btime)
{
	const T = F( 'tun' )
	drop( T )
	fs.writeFileSync( T, 'x' )
	const base = snap( T )
	if( !base.btime ) {
		R.tunneling = { zero : true }
		console.log( '\ntunneling: btime = 0 (ФС не отдаёт время создания) — тест неприменим' )
	} else {
		R.tunneling = { zero : false, steps : [] }
		console.log( '\ntunneling (пауза между rm и create):' )
		for( const gap of [ 0, 5, 500, 1200 ] ) {
			drop( T )
			if( gap ) sleep( gap )
			fs.writeFileSync( T, 'x' )
			const s = snap( T )
			R.tunneling.steps.push( { gap, sameBtime : s.btime === base.btime, sameIno : s.ino === base.ino, dbtime : s.btime - base.btime } )
			console.log( `  ${ String( gap ).padStart( 4 ) } ms  btime ${ s.btime === base.btime ? 'SAME -> btime не сдвинулся (сетка либо tunneling)' : 'DIFF -> новый' }  (Δ ${ ( s.btime - base.btime ).toFixed( 4 ) } ms), ino ${ s.ino === base.ino ? 'SAME' : 'DIFF' }` )
		}
	}
	drop( T )
}

// 12. hardlink: один inode на два имени (FAT — ENOTSUP)
{
	const A = F( 'hl' ), B = F( 'hl2' )
	drop( A ); drop( B )
	fs.writeFileSync( A, 'x' )
	const a = snap( A )
	try {
		fs.linkSync( A, B )
		const b = snap( B )
		R.hardlink = { sameIno : a.ino === b.ino, nlink : [ a.nlink, b.nlink ] }
		console.log( `\nhardlink hl2: ino ${ a.ino === b.ino ? 'SAME (inode общий)' : 'DIFF' }, nlink ${ a.nlink } -> ${ b.nlink }` )
	} catch( e ) {
		R.hardlink = { err : e.code ?? e.message }
		console.log( `\nhardlink hl2: (пропущено: ${ e.code })` )
	}
	drop( A ); drop( B )
}

// снимок для cmp: переживают ли ctime/ino umount
{
	fs.writeFileSync( F( 'fresh' ), 'a' )
	fs.writeFileSync( F( 'old' ), 'a' )
	fs.utimesSync( F( 'old' ), PAST, PAST )
	fs.mkdirSync( F( 'dir' ) )
	fs.writeFileSync( F( '.snap.json' ), JSON.stringify( {
		fresh : snap( F( 'fresh' ) ), old : snap( F( 'old' ) ), dir : snap( F( 'dir' ) ),
	}, null, 1 ) )
}

publish()
console.log( `\nснимок для cmp: ${ F( '.snap.json' ) }` )
