// programa para generar los datos de un grid en un fichero turtle 
import { resolve, isAbsolute } from 'node:path';
import { access, stat, readFile } from 'node:fs/promises';
import { once } from 'node:events';
import fs from 'fs';
import minimist from 'minimist';
import gdal from 'gdal-async';

// Parsear los argumentos con minimist
const argv = minimist(process.argv.slice(2), {
  alias: { c: 'config' },
  string: ['config', 'c'],
  unknown: (arg) => {
    if (arg.startsWith('-')) {
      console.error(`Opción desconocida: ${arg}`);
      printUsageAndExit();
    }
    return true;
  }
});

const { config } = argv;

// Requisitos
requirePresent('config', config);

// Conversión y validación
const filePathProvided = toNonEmptyString('config', config);

// Extraigo el path
const configPath = isAbsolute(filePathProvided) ? filePathProvided : resolve(process.cwd(), filePathProvided);
console.log("Comprobando configPath: " + configPath);

// Extraigo cobj
let cobj;
try {
	// Comprobación opcional de existencia y que sea fichero
	const st = await stat(configPath);
	if (!st.isFile()) {
		console.error(`La ruta no es un fichero: ${configPath}`);
		process.exit(1);
	}

	const text = await readFile(configPath, 'utf8');
	cobj = JSON.parse(text);
	console.log('Fichero de configuración:', cobj);
	
	// Validación del fichero
	const res = await validateConfig(cobj);	
	if (!res.ok) {
		console.error('❌ Config inválida:');
		res.errors.forEach(e => console.error(' -', e));
		process.exit(1);
	} 
	else 
		console.log('✅ Config válida');
} catch (err) {
	if (err.code === 'ENOENT')
		console.error(`No se encontró el fichero: ${configPath}`);
	else if (err.name === 'SyntaxError')
		console.error(`El contenido no es JSON válido en: ${configPath}\n${err.message}`);
	else
		console.error('Error leyendo el fichero:', err);
	
	process.exit(1);
}

// Config válida, cargo fichero de elevaciones
let noDataValue; // extraigo píxel de elevación sin datos
const elevPath = buildFilePath(cobj.elevRaster, cobj);
let elevRaster = await existeFich(elevPath);
if (elevRaster) {
	console.log('Cargando ráster elevaciones: ' + elevPath);
	// abro fichero
	const ds = await gdal.openAsync(elevPath);	
	// extraigo banda y valor de nodata
    const band = await ds.bands.getAsync(1);
    noDataValue = band.noDataValue;
	// extraigo tamaños
    const rasterSize = await ds.rasterSizeAsync;
    // leo raster
    elevRaster = await band.pixels.readAsync(0, 0, rasterSize.x, rasterSize.y);
    if (elevRaster) {
    	console.log("columns", rasterSize.x, "rows", rasterSize.y);
		console.log("📈 Primeros valores de la banda 0:", elevRaster.slice(0, 10));
		console.log({ noDataValue: noDataValue});
	}
	else 
		console.log('❌ Falló la carga del ráster de elevaciones');
}
else
	console.log('❌ No existe el ráster de elevaciones');
	
// preparo el stream para la escritura
const fichPath = buildFilePath(cobj.outFile, cobj);
const stream = fs.createWriteStream(fichPath, { encoding: 'utf8' });
let hadError = false;

stream.on('error', (err) => {
	hadError = true;
	console.error('❌ Error escribiendo el archivo:', err);
});

stream.on('finish', () => {
	if (!hadError) {
		console.log(`✅ Archivo '${fichPath}' creado.`);
  }
});

// ESCRITURA FICHERO

// prefijos
await writeSafe(`@prefix : <http://climate.gsic.uva.es/data/> .
@prefix raso: <http://raster.gsic.uva.es/ontology/> .
@prefix geo: <http://www.opengis.net/ont/geosparql#> .
@prefix sf: <http://www.opengis.net/ont/sf#> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix dc: <http://purl.org/dc/terms/> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

`);

// creo la localización con su geometría
const liri = `:Location_${cobj.location}`;
const lpiri = `:Polygon_${cobj.location}`;
await writeSafe(`${liri} a dc:Location, geo:Feature ;
  rdfs:label "${cobj.location}" ;
  geo:hasGeometry ${lpiri} .
  
${lpiri} a sf:Polygon ;
  geo:asWKT "${cobj.wktLocation}"^^geo:wktLiteral .

`);

// creo el grid
const giri = `:Grid_${cobj.grid}`;
const cwidth = redondeo(360 / cobj.cols);
const cheight = redondeo(180 / cobj.rows);
// escribo
await writeSafe(`${giri} a raso:Grid ;
  dc:title "${cobj.grid}" ;
  rdfs:label "${cobj.grid}" ;
  rdfs:comment "${cobj.commentEN}"@en ;
  rdfs:comment "${cobj.commentES}"@es ;
  raso:CRS "WGS84" ;
  raso:columns ${cobj.cols} ;
  raso:rows ${cobj.rows} ;
  raso:cellWidth "${cwidth}"^^xsd:decimal ;
  raso:cellHeight "${cheight}"^^xsd:decimal ;
  dc:spatial ${liri} .

`);

// creo las celdas y geometrías (tengo en cuenta si hay un bbox)
const rini = cobj.bbox? cobj.bbox.north : 0;
const rfin = cobj.bbox? cobj.bbox.south + 1 : cobj.rows;
const cini = cobj.bbox? cobj.bbox.west : 0;
const cfin = cobj.bbox? cobj.bbox.east + 1 : cobj.cols;
for (let i = rini; i < rfin; i++) { // filas (r)
    for (let j = cini; j < cfin; j++) { // columnas (c)
    	const ciri = `:Cell_${cobj.grid}_r${i}c${j}`;
    	const poliri = `:Polygon_Cell_${cobj.grid}_r${i}c${j}`;
    	const centiri = `:Centroid_Cell_${cobj.grid}_r${i}c${j}`;
        await writeSafe(`${ciri} a raso:Cell ;
  raso:row ${i} ;
  raso:column ${j} ;
`);
		// elevación si la hay y es un valor válido
		if (elevRaster) { 
    		const elev = elevRaster[i * cobj.cols + j];
			//if (!Number.isNaN(elev) && (noDataValue != null || Number.isNaN(noDataValue) || elev !== noDataValue))    		
			if (Number.isNaN(noDataValue) ? !Number.isNaN(elev) : Math.fround(elev) !== Math.fround(noDataValue))    		
            	await writeSafe(`  raso:elevationInMeters "${elev}"^^xsd:integer ;\n`);
  		}
		await writeSafe(`  geo:hasGeometry ${poliri} ;
  geo:hasCentroid ${centiri} .
${giri} raso:containsCell ${ciri} .

`);
		// geometrías
		const north = redondeo(90 - i * cheight);
		const south = redondeo(90 - (i + 1) * cheight) < -90 ? -90 : redondeo(90 - (i + 1) * cheight);
		const west = redondeo(-180 + j * cwidth);
		const east = redondeo(-180 + (j + 1) * cwidth) > 180? 180 : redondeo(-180 + (j + 1) * cwidth);
		const centlat = redondeo(south + (north - south)/2);
		const centlng = redondeo(west + (east - west)/2);
		await writeSafe(`${poliri} a sf:Polygon ;
  geo:asWKT "POLYGON(( ${west} ${north}, ${east} ${north}, ${east} ${south}, ${west} ${south}, ${west} ${north} ))"^^geo:wktLiteral ;
  raso:north "${north}"^^xsd:decimal ;
  raso:south "${south}"^^xsd:decimal ;
  raso:west "${west}"^^xsd:decimal ;
  raso:east "${east}"^^xsd:decimal .
  
${centiri} a sf:Point ;
  geo:asWKT "POINT( ${centlng} ${centlat} )"^^geo:wktLiteral ;
  raso:lat "${centlat}"^^xsd:decimal ;
  raso:lng "${centlng}"^^xsd:decimal .

`);
    }
}

// finalizamos
stream.end();



/////////////////////
// Funciones de ayuda

async function existeFich(path) {
	try {
		await access(path);   // F_OK por defecto
		return true;
	} catch (err) {
		if (err && err.code === 'ENOENT') return false;
		throw err; // otros errores (permisos, etc.)
	}
}

// redondeo a 8 decimales
function redondeo(valor) {
	return Math.round(valor * 1e8) / 1e8;
}

async function leerGeoTIFF(ruta) {
	if (!fs.existsSync(ruta))
		return null;
    const buffer = fs.readFileSync(ruta);
    const tiff = await fromArrayBuffer(buffer.buffer);
    const image = await tiff.getImage();
    const raster = await image.readRasters();
    noDataValue = image.getGDALNoData()

    console.log("Leyendo el fichero de elevaciones...");
    console.log("📐 Dimensiones:", image.getWidth(), "x", image.getHeight());
    console.log("📊 Número de bandas:", raster.length);
    //console.log("📈 Primeros valores de la banda 0:", raster[0].slice(0, 10));
    return raster;
}

// Helper para escribir respetando backpressure
async function writeSafe(data) {
  if (!stream.write(data)) {
    await once(stream, 'drain');
  }
}

function fail(msg) {
  console.error(`\n${msg}\n`);
  printUsageAndExit();
}

function printUsageAndExit() {
  console.error(
    `Uso:
  node grid_generator.js --config <file.json>
  node grid_generator.js  -c  <file.json>

Ejemplos:
  node grid_generator.js -c config/config_grid_10m.json
  node grid_generator.js -c config/config_grid_2.5mEU.json
  node grid_generator.js -c config/config_grid_2.5m.json
  node grid_generator.js -c config/config_grid_30s.json
`
  );
  process.exit(1);
}

function requirePresent(name, value) {
  if (value === undefined || value === null) {
    fail(`Falta el argumento obligatorio --${name} (alias -${name[0]})`);
  }
}

function toNonEmptyString(name, value) {
  if (typeof value !== 'string' || value.trim() === '') {
    fail(`--${name}/-${name[0]} debe ser una cadena no vacía.`);
  }
  return value.trim();
}

/**
 * Sustituye placeholders en la plantilla.
 * Soporta: ${dataDirectory}, ${outDirectory}, ${grid}
 */
function buildFilePath(template, context) {	
	return template.replace(/\$\{(dataDirectory|outDirectory|grid)\}/g, (_, key) => {
		return String(context[key] ?? '');
	});
}

async function validateConfig(config) {
	const requiredKeys = [ 'grid', 'cols', 'rows', 'location', 'wktLocation', 'commentEN', 'commentES', 'outFile' ];
	
	const errors = [];

	if (typeof config !== 'object' || config === null)
		return { ok: false, errors: ['La configuración debe ser un objeto'] };

	// validación parámetro a parámetro
	for (const key of requiredKeys) {
		if (!(key in config)) {
			errors.push(`Falta la clave: "${key}"`);
			continue;
		}

		const value = config[key];

		// Validación ligera: cadenas y enteros
		if (['grid', 'location', 'wktLocation', 'commentEN', 'commentES', 'outFile'].includes(key)) {
			if (typeof value !== 'string' || value.trim() === '')
	    	    errors.push(`"${key}" debe ser una cadena no vacía`);
		}

		if (['cols', 'rows'].includes(key)) {
			const num = Number(value);
			if (!Number.isInteger(num) || num <= 0)
				errors.push(`"${key}" debe ser un entero > 0`);
		}
	}
	
	return errors.length ? { ok: false, errors } : { ok: true };
}
