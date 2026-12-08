// Сводная таблица по JSON, который собрал fsc-check.mjs (FSC_JSON=...).
// CLI: node fsc-summary.mjs <файл.json> > <лог>.summary.md

import fs from 'node:fs'

export default function render( data ) {

	const keys = Object.keys( data )
	const col = key => {
		const d = data[ key ]
		const drv = d.driver ?? d.fs ?? key
		if( !d.tag || d.tag === drv ) return d.tag ?? drv
		return `${ d.tag } (${ drv })`
	}

	const cell = v => String( v ?? '' ).replace( /\|/g, '/' )
	const table = ( head, rows ) => {
		const out = [ `| ${ head.join( ' | ' ) } |`, `|${ head.map( () => '---' ).join( '|' )}|` ]
		for( const r of rows ) out.push( `| ${ r.map( cell ).join( ' | ' ) } |` )
		return out.join( '\n' )
	}

	// порядок строк = порядок первого появления у любой ФС
	const union = pick => {
		const seen = []
		for( const key of keys ) for( const title of Object.keys( pick( data[ key ] ) ) ) if( ! seen.includes( title ) ) seen.push( title )
		return seen
	}

	const fmt = ( v, d = 4 ) => v === null || v === undefined ? '—' : ( Number.isInteger( v ) ? String( v ) : v.toFixed( d ) )
	const btime = ( d, who ) => {
		const b = d.btime?.[ who ]
		if( !b ) return '—'
		if( b.zero ) return 'btime = 0 (нет)'
		return `повторов ${ b.repeats }/39, уник ${ b.uniq }/40, minΔ ${ fmt( b.minDelta ) } ms`
	}
	const tun = d => {
		const t = d.tunneling
		if( !t ) return '—'
		if( t.zero ) return 'btime = 0'
		return t.steps.map( s => `${ s.gap }${ s.sameBtime ? '=' : '≠' }` ).join( ' ' )
	}
	const remount = d => {
		const r = d.remount
		if( !r ) return '—'
		const ch = new Set()
		for( const v of Object.values( r ) ) for( const c of v.changed ) ch.add( c )
		return ch.size ? `Δ ${ [ ...ch ].join( ', ' ) }` : 'ничего'
	}
	const ctime = d => {
		const r = d.remount
		if( !r ) return '—'
		return Object.values( r ).every( v => v.ctimeEqMtime ) ? '== mtime (синтез)' : '!= mtime (поле)'
	}
	const hard = d => {
		const h = d.hardlink
		if( !h ) return '—'
		if( h.err ) return h.err
		return `ino ${ h.sameIno ? 'SAME' : 'DIFF' }, nlink ${ h.nlink.join( '->' ) }`
	}

	const out = [ `# fsc-check: сводка`, '' ]
	out.push( table( [ 'ФС', ...keys.map( col ) ], [
		[ 'fs', ...keys.map( k => data[ k ].fs ?? '' ) ],
		[ 'node', ...keys.map( k => data[ k ].platform ?? '' ) ],
	] ) )

	const statRows = union( d => d.sections ?? {} )
	if( statRows.length ) {
		out.push( '', `## stat: какие поля двигаются`, '' )
		out.push( table( [ 'операция', ...keys.map( col ) ], statRows.map( t => [
			t, ...keys.map( k => {
				const v = data[ k ].sections?.[ t ]
				return v === undefined ? '—' : v.length ? `+${ v.join( ' +' ) }` : 'ничего'
			} ),
		] ) ) )
	}

	const verRows = union( d => d.version ?? {} )
	if( verRows.length ) {
		out.push( '', `## version-кандидаты`, '' )
		out.push( table( [ 'операция', ...keys.map( col ) ], verRows.map( t => [
			t, ...keys.map( k => {
				const v = data[ k ].version?.[ t ]
				return v === undefined ? '—' : v.length ? `Δ ${ v.join( ', ' ) }` : '·'
			} ),
		] ) ) )
	}

	out.push( '', `## параметры`, '' )
	out.push( table( [ 'параметр', ...keys.map( col ) ], [
		[ 'mtime сетка', ...keys.map( k => {
			const m = data[ k ].mtime
			if( !m ) return '—'
			return ( m.grid ? `${ m.grid } ms` : 'по дельтам' ) + ( m.ints ? ', целые' : ', дробь ' + fmt( m.fraction, 6 ) )
		} ) ],
		[ 'mtime мин. дельта', ...keys.map( k => {
			const d = data[ k ].mtime?.minDelta
			return d === null || d === undefined ? '—' : fmt( d ) + ' ms'
		} ) ],
		[ 'mtime уник/12', ...keys.map( k => data[ k ].mtime?.uniq ?? '—' ) ],
		[ 'btime папка', ...keys.map( k => btime( data[ k ], 'folder' ) ) ],
		[ 'btime файл', ...keys.map( k => btime( data[ k ], 'file' ) ) ],
		[ 'btime на пересоздание (пауза ms)', ...keys.map( k => tun( data[ k ] ) ) ],
		[ 'ctime', ...keys.map( k => ctime( data[ k ] ) ) ],
		[ 'после remount', ...keys.map( k => remount( data[ k ] ) ) ],
		[ 'hardlink', ...keys.map( k => hard( data[ k ] ) ) ],
		[ 'пустой name (событий)', ...keys.map( k => data[ k ].watch_empty ?? '—' ) ],
	] ) )

	const watchRows = union( d => d.watch ?? {} )
	if( watchRows.length ) {
		out.push( '', `## fs.watch`, '',
			'Вотчер стоит на самом проверяемом каталоге (`fsc_check`), `recursive: false`: видит только собственные',
			'записи, вложенное (`mkdir a/a`, правка внука) ему не видно. Строки `[имена]` — те же операции,',
			'но с именем из события; последняя строка — эталонный вотчер на одном файле, для сравнения.', '' )
		out.push( table( [ 'операция', ...keys.map( col ) ], watchRows.map( t => [
			t, ...keys.map( k => data[ k ].watch?.[ t ]?.join( ', ' ) || '·' ),
		] ) ) )
	}

	return out.join( '\n' )
}

if( process.argv[ 1 ]?.endsWith( 'fsc-summary.mjs' ) ) {
	const file = process.argv[ 2 ]
	console.log( render( JSON.parse( fs.readFileSync( file, 'utf8' ) ) ) )
}
