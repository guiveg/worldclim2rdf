// programa para convertir a RDF un ráster
import { access, readFile, stat } from 'node:fs/promises';
import { resolve, isAbsolute } from 'node:path';
import minimist from 'minimist';
import mustache from 'mustache';
//import { fromArrayBuffer } from 'geotiff';
import gdal from 'gdal-async';
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';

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

// Extraigo fichero de configuración en cobj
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
	//console.log('Fichero de configuración:', cobj);
} catch (err) {
	if (err.code === 'ENOENT')
		console.error(`No se encontró el fichero: ${configPath}`);
	else if (err.name === 'SyntaxError')
		console.error(`El contenido no es JSON válido en: ${configPath}\n${err.message}`);
	else
		console.error('Error leyendo el fichero:', err);
	
	process.exit(1);
}



// preparo el stream para la escritura de los metadatos
const stream = createWriteStream(cobj.outMetadataFile, { encoding: 'utf8' });
let hadError = false;

stream.on('error', (err) => {
	hadError = true;
	console.error('❌ Error escribiendo el archivo de metadatos:', err);
});

stream.on('finish', () => {
	if (!hadError) {
		console.log(`✅ Archivo de metadatos '${cobj.outMetadataFile}' creado.`);
  }
});

// ESCRITURA FICHERO

await writeSafe(stream, `@prefix : <http://climate.gsic.uva.es/data/> .
@prefix raso: <http://raster.gsic.uva.es/ontology/> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix dc: <http://purl.org/dc/terms/> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> .
@prefix dcat: <http://www.w3.org/ns/dcat#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

`);

// creo periodos de tiempo para rasters climáticos
for (const cr of cobj.climateRasters) {
	const ptiri = `:PeriodOfTime_${cr.startYear}-${cr.endYear}`;
	await writeSafe(stream, `${ptiri} a dc:PeriodOfTime ;
  dcat:startDate "${cr.startYear}"^^xsd:gYear ;
  dcat:endDate "${cr.endYear}"^^xsd:gYear .

`);
}
// creo periodos de tiempo para rasters metereológicos
for (const wr of cobj.weatherRasters) {
	for (let year=wr.startYear; year<=wr.endYear; year++) {
		const ptiri = `:PeriodOfTime_${year}`;
		await writeSafe(stream, `${ptiri} a dc:PeriodOfTime ;
  dcat:startDate "${year}-01-01"^^xsd:date ;
  dcat:endDate "${year}-12-31"^^xsd:date .

`);
	}
}

// creo organizaciones
for (const cr of cobj.climateRasters) {
	const orgiri = `:Organization_${cr.creator}`;
	await writeSafe(stream, `${orgiri} a foaf:Organization ;
  rdfs:label "${cr.creator}" .

`);
}
for (const wr of cobj.weatherRasters) {
	const orgiri = `:Organization_${wr.creator}`;
	await writeSafe(stream, `${orgiri} a foaf:Organization ;
  rdfs:label "${wr.creator}" .

`);
}

// creo variables
for (const variable of cobj.vars) {
	const vconf = cobj.varConfigs[variable];
	const viri = `:Variable_${variable}`;
	await writeSafe(stream, `${viri} a raso:Variable ;
  rdfs:label "${variable}" ;`);
	if (vconf.unit)
		await writeSafe(stream, `\n  raso:hasUnit "${vconf.unit}" ;`);
	await writeSafe(stream, `\n  rdfs:comment "${vconf.descEN}"@en ;
  rdfs:comment "${vconf.descES}"@es .

`);
}

// creo rasters y bandas climáticos
for (const cr of cobj.climateRasters) {
	const ptiri = `:PeriodOfTime_${cr.startYear}-${cr.endYear}`;
	const orgiri = `:Organization_${cr.creator}`;
	const liri = `:Location_${cr.location}`;
	for (const grid of cobj[cr.grids]) {
		const giri = `:Grid_${grid}`;
		for (const variable of cobj[cr.vars]) {
			const viri = `:Variable_${variable}`;
			const vconf = cobj.varConfigs[variable];
			const mobj = { "grid" : grid, "variable" : variable, "varConfig" : vconf };
			// preparo datos del raster con mustache
			const rlab = mustache.render(cr.label, mobj);
			const riri = ':' + rlab;
			const rcen = mustache.render(cr.commentEN, mobj);
			const rces = mustache.render(cr.commentES, mobj);
			// extraigo de la variable la resolución temporal
			const rtr = vconf.yearVar? '"P1Y"^^xsd:duration' : '"P1M"^^xsd:duration';
			// creo el raster
			await writeSafe(stream, `${riri} a raso:RasterDataset, raso:ClimateRaster ;
  dc:title "${rlab}" ;
  rdfs:label "${rlab}" ;
  raso:hasGrid ${giri} ;
  dc:spatial ${liri} ;
  dc:temporal ${ptiri} ;
  dcat:temporalResolution ${rtr} ;
  rdfs:comment "${rcen}"@en ;
  rdfs:comment "${rces}"@es ;
  dc:creator ${orgiri} ;
  dcat:version "${cr.version}"^^xsd:decimal ;
  raso:hasVariable ${viri} .

`);
		
			// creo bandas (mensuales o anuales)
			const nbands = vconf.yearVar? 1 : 12;			
			const biriaux = `:Band_${grid}_${variable}`;
			for (let i = 0; i < nbands; i++) {
				const mes = (i+1).toString().padStart(2, '0'); // Añade el 0 delante si es necesario
				let biri = vconf.yearVar? biriaux : `${biriaux}_${mes}` ;
				biri += `_c${cr.startYear}-${cr.endYear}`;
				const triplames = vconf.yearVar? '' : `\n  raso:hasMonth "--${mes}"^^xsd:gMonth ;` ;
				await writeSafe(stream, `${biri} a raso:Band ;
  dc:temporal ${ptiri} ;
  dcat:temporalResolution ${rtr} ;${triplames}
  raso:hasIndex ${i} ;
  raso:hasVariable ${viri} .
${riri} raso:hasBand ${biri} .

`);
			}
		}
	}
}

// creo rasters y bandas metereológicos
for (const wr of cobj.weatherRasters) {
	const orgiri = `:Organization_${wr.creator}`;
	const liri = `:Location_${wr.location}`;
	for (let year=wr.startYear; year<=wr.endYear; year++) {
		const ptiri = `:PeriodOfTime_${year}`;
		for (const grid of cobj[wr.grids]) {
			const giri = `:Grid_${grid}`;
			for (const variable of cobj[wr.vars]) {
				const viri = `:Variable_${variable}`;
				const vconf = cobj.varConfigs[variable];
				const mobj = { "grid" : grid, "variable" : variable, "varConfig" : vconf, "year" : year };
				// preparo datos del raster con mustache
				const rlab = mustache.render(wr.label, mobj);
				const riri = ':' + rlab;
				const rcen = mustache.render(wr.commentEN, mobj);
				const rces = mustache.render(wr.commentES, mobj);
				// extraigo de la variable la resolución temporal
				const rtr = vconf.yearVar? '"P1Y"^^xsd:duration' : '"P1M"^^xsd:duration';
				// creo el raster
				await writeSafe(stream, `${riri} a raso:RasterDataset, raso:WeatherRaster ;
  dc:title "${rlab}" ;
  rdfs:label "${rlab}" ;
  raso:hasGrid ${giri} ;
  dc:spatial ${liri} ;
  dc:temporal ${ptiri} ;
  dcat:temporalResolution ${rtr} ;
  rdfs:comment "${rcen}"@en ;
  rdfs:comment "${rces}"@es ;
  dc:creator ${orgiri} ;
  dcat:version "${wr.version}"^^xsd:decimal ;
  raso:hasVariable ${viri} .

`);

				// creo bandas (mensuales o anuales)
				const nbands = vconf.yearVar? 1 : 12;			
				const biriaux = `:Band_${grid}_${variable}`;
				for (let i = 0; i < nbands; i++) {
					const mes = (i+1).toString().padStart(2, '0'); // Añade el 0 delante si es necesario
					let biri = vconf.yearVar? biriaux : `${biriaux}_${mes}` ;
					biri += `_w${year}`;
					const triplames = vconf.yearVar? '' : `\n  raso:hasMonth "--${mes}"^^xsd:gMonth ;` ;
					await writeSafe(stream, `${biri} a raso:Band ;
  dc:temporal ${ptiri} ;
  dcat:temporalResolution ${rtr} ;${triplames}
  raso:hasIndex ${i} ;
  raso:hasVariable ${viri} .
${riri} raso:hasBand ${biri} .

`);				
				}
			}
		}	
	}
}

// finalizamos
stream.end();


// pixelación rasters climáticos
for (const cr of cobj.climateRasters) {
	for (const pel of cr.pixelize) {
		const giri = `:Grid_${pel.grid}`;
		for (const variable of pel.vars) {
			const viri = `:Variable_${variable}`;
			const biriaux = `:Band_${pel.grid}_${variable}`;
			const vconf = cobj.varConfigs[variable];
			const mobj = { "grid" : pel.grid, "variable" : variable, "varConfig" : vconf };
			const riri = ':' + mustache.render(cr.label, mobj);
			const pathRasterOut = mustache.render(cr.pathTemplateOut, mobj);
			
			// cargo los ficheros raster
			const rasters = [];
			const nodata = [];
			let r = 0;
			let c = 0;
			const numr = vconf.yearVar? 1 : 12; // 12 o 1 anual
			for (let i = 0; i < numr; i++) {
				mobj.month = (i+1).toString().padStart(2, '0'); // Añade el 0 delante si es necesario
				const pathRasterIn = mustache.render(cr.pathTemplateIn, mobj);
				if (await existeFich(pathRasterIn)) {
					console.log('Cargando el ráster: ' + pathRasterIn);
					
					// abro fichero
					const ds = await gdal.openAsync(pathRasterIn);	
					// extraigo banda y valor de nodata
					const band = await ds.bands.getAsync(1);
					nodata[i] = band.noDataValue;
					// extraigo tamaños
					const rasterSize = await ds.rasterSizeAsync;
					// leo raster
					rasters[i] = await band.pixels.readAsync(0, 0, rasterSize.x, rasterSize.y);
					// guardo columnas y filas
					c = rasterSize.x;
					r = rasterSize.y;
				}
				else
					console.log('NO existe el ráster: ' + pathRasterIn);
			}
			console.log( { columns: c, rows: r } );
			
			// preparo el stream para la escritura del raster
			const cstream = createWriteStream(pathRasterOut, { encoding: 'utf8' });
			let chadError = false;
			cstream.on('error', (err) => {
				chadError = true;
				console.error('❌ Error escribiendo el raster climático:', err);
			});
			cstream.on('finish', () => {
				if (!chadError) {
					console.log(`✅ Archivo '${pathRasterOut}' creado.`);
			  }
			});
			
			// escritura prefijos
			await writeSafe(cstream, `@prefix : <http://climate.gsic.uva.es/data/> .
@prefix raso: <http://raster.gsic.uva.es/ontology/> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

`);

			// píxeles y medidas (tengo en cuenta si hay un bbox)
			const rini = pel.bbox? pel.bbox.north : 0;
			const rfin = pel.bbox? pel.bbox.south + 1 : r;
			const cini = pel.bbox? pel.bbox.west : 0;
			const cfin = pel.bbox? pel.bbox.east + 1 : c;
			for (let i = rini; i < rfin; i++) { // filas (r)
				for (let j = cini; j < cfin; j++) { // columnas (c)
					// inicializo pixel
					const piri = `:Pixel_${pel.grid}_r${i}c${j}_${variable}_c${cr.startYear}-${cr.endYear}`;
					let pixel = `${piri} a raso:Pixel ;`;
					// inicializo medidas
					let medidas = "";
					// bandas
					let hayDatos = false;
					for (let b = 0; b < numr; b++) { // mensuales o anuales
						const val = rasters[b][i * c + j];
						
						//console.log(`val: ${val}   nodata: ${nodata[b]}`);	
						//console.log(`Number.isNaN(val): ${Number.isNaN(val)}`);
						//console.log(`Number.isNaN(nodata[b]) : ${Number.isNaN(nodata[b])}`);
						//console.log(`Math.fround(val) !== Math.fround(nodata[b]) : ${Math.fround(val) !== Math.fround(nodata[b])}`);
						//console.log(`hayDatos: ${Number.isNaN(nodata) ? !Number.isNaN(val) : Math.fround(val) !== Math.fround(nodata[b])}`);
						
						// comparación de nodata con flotantes
						//if (val && Math.fround(val) !== Math.fround(nodata[b])) {	
						if (Number.isNaN(nodata[b]) ? !Number.isNaN(val) : Math.fround(val) !== Math.fround(nodata[b])) {
							hayDatos = true;
							let miri = `:Measurement_${pel.grid}_r${i}c${j}_${variable}`;
							const mes = (b+1).toString().padStart(2, '0'); // Añade el 0 delante si es necesario
							if (!vconf.yearVar) // ajuste miri si es por mes
								miri = `${miri}_${mes}`;
							// incluimos la cola
							miri = `${miri}_c${cr.startYear}-${cr.endYear}`;
							// preparamos banda
							let biri = vconf.yearVar? biriaux : `${biriaux}_${mes}` ;
							biri += `_c${cr.startYear}-${cr.endYear}`;
							// valor
							const valor = `"${val}"^^xsd:decimal`;
							// actualizo pixel y medidas
							medidas += `${miri} a raso:Measurement ;
  raso:belongsToBand ${biri} ;
  raso:hasValue ${valor} .

`;
							pixel += `\n  raso:hasMeasurement ${miri} ;`;
							// pongo atajo para dato anual o mensual
							if (vconf.yearVar)
								pixel += `\n  raso:hasValueYear ${valor} ;`;
							else
								pixel += `\n  raso:hasValueMonth${mes} ${valor} ;`;
						}
					}
					// cierro el píxel
					pixel += `\n  raso:hasLocation :Cell_${pel.grid}_r${i}c${j} .
${riri} raso:containsPixel ${piri} .

`;
					// guardo si hay datos
					if (hayDatos) {
						await writeSafe(cstream, pixel);
						await writeSafe(cstream, medidas);
					}
				}
			}
			// cerramos el stream
			cstream.end();
		}
	}
}


// pixelación rasters metereológicos
for (const wr of cobj.weatherRasters) {
	for (const pel of wr.pixelize) {
		const giri = `:Grid_${pel.grid}`;
		for (const variable of pel.vars) {
			const viri = `:Variable_${variable}`;
			const biriaux = `:Band_${pel.grid}_${variable}`;
			const vconf = cobj.varConfigs[variable];
			for (const dec of pel.decades) {	
				for (const year of dec.years) {
					const mobj = { "grid" : pel.grid, "variable" : variable, "varConfig" : vconf, "decade" : dec, "year": year };
					const riri = ':' + mustache.render(wr.label, mobj);					
					const pathRasterOut = mustache.render(wr.pathTemplateOut, mobj);
					
					// cargo los ficheros raster
					const rasters = [];
					const nodata = [];
					let r = 0;
					let c = 0;
					const numr = vconf.yearVar? 1 : 12; // 12 o 1 anual
					for (let i = 0; i < numr; i++) {
						mobj.month = (i+1).toString().padStart(2, '0'); // Añade el 0 delante si es necesario
						const pathRasterIn = mustache.render(wr.pathTemplateIn, mobj);
						if (await existeFich(pathRasterIn)) {
							console.log('Cargando el ráster: ' + pathRasterIn);
							
							// abro fichero
							const ds = await gdal.openAsync(pathRasterIn);	
							// extraigo banda y valor de nodata
							const band = await ds.bands.getAsync(1);
							nodata[i] = band.noDataValue;
							// extraigo tamaños
							const rasterSize = await ds.rasterSizeAsync;
							// leo raster
							rasters[i] = await band.pixels.readAsync(0, 0, rasterSize.x, rasterSize.y);
							// guardo columnas y filas
							c = rasterSize.x;
							r = rasterSize.y;
						}
						else
							console.log('NO existe el ráster: ' + pathRasterIn);
					}
					console.log( { columns: c, rows: r } );			
					
					// preparo el stream para la escritura del raster
					const wstream = createWriteStream(pathRasterOut, { encoding: 'utf8' });
					let whadError = false;
					wstream.on('error', (err) => {
						whadError = true;
						console.error('❌ Error escribiendo el raster metereológico:', err);
					});
					wstream.on('finish', () => {
						if (!whadError) {
							console.log(`✅ Archivo '${pathRasterOut}' creado.`);
					  }
					});
					
					// escritura prefijos
					await writeSafe(wstream, `@prefix : <http://climate.gsic.uva.es/data/> .
@prefix raso: <http://raster.gsic.uva.es/ontology/> .
@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .

`);

					// píxeles y medidas (tengo en cuenta si hay un bbox)
					const rini = pel.bbox? pel.bbox.north : 0;
					const rfin = pel.bbox? pel.bbox.south + 1 : r;
					const cini = pel.bbox? pel.bbox.west : 0;
					const cfin = pel.bbox? pel.bbox.east + 1 : c;
					for (let i = rini; i < rfin; i++) { // filas (r)
						for (let j = cini; j < cfin; j++) { // columnas (c)
							// inicializo pixel
							const piri = `:Pixel_${pel.grid}_r${i}c${j}_${variable}_w${year}`;
							let pixel = `${piri} a raso:Pixel ;`;
							// inicializo medidas
							let medidas = "";
							// bandas
							let hayDatos = false;
							for (let b = 0; b < numr; b++) { // mensuales o anuales
								const val = rasters[b][i * c + j];			
								//console.log(`no data: ${Math.fround(val) === Math.fround(nodata[b])}`);
								
								//console.log(`val: ${val}   nodata: ${nodata[b]}`);	
								//console.log(`Number.isNaN(val): ${Number.isNaN(val)}`);
								//console.log(`Number.isNaN(nodata[b]) : ${Number.isNaN(nodata[b])}`);
								//console.log(`Math.fround(val) !== Math.fround(nodata[b]) : ${Math.fround(val) !== Math.fround(nodata[b])}`);
								//console.log(`hayDatos: ${Number.isNaN(nodata[b]) ? !Number.isNaN(val) : Math.fround(val) !== Math.fround(nodata[b])}`);
											
								// comparación de nodata con flotantes
								//if (val && Math.fround(val) !== Math.fround(nodata[b])) {
								if (Number.isNaN(nodata[b]) ? !Number.isNaN(val) : Math.fround(val) !== Math.fround(nodata[b])) {
									hayDatos = true;
									let miri = `:Measurement_${pel.grid}_r${i}c${j}_${variable}`;
									const mes = (b+1).toString().padStart(2, '0'); // Añade el 0 delante si es necesario
									if (!vconf.yearVar) // ajuste miri si es por mes
										miri = `${miri}_${mes}`;
									// incluimos la cola
									miri = `${miri}_w${year}`;
									// preparamos banda
									let biri = vconf.yearVar? biriaux : `${biriaux}_${mes}` ;
									biri += `_w${year}`;
									// valor
									const valor = `"${val}"^^xsd:decimal`;
									// actualizo pixel y medidas
									medidas += `${miri} a raso:Measurement ;
  raso:belongsToBand ${biri} ;
  raso:hasValue ${valor} .

`;
									pixel += `\n  raso:hasMeasurement ${miri} ;`;
									// pongo atajo para dato anual o mensual
									if (vconf.yearVar)
										pixel += `\n  raso:hasValueYear ${valor} ;`;
									else
										pixel += `\n  raso:hasValueMonth${mes} ${valor} ;`;
								}
							}
							// cierro el píxel
							pixel += `\n  raso:hasLocation :Cell_${pel.grid}_r${i}c${j} .
${riri} raso:containsPixel ${piri} .

`;
							// guardo si hay datos
							if (hayDatos) {
								await writeSafe(wstream, pixel);
								await writeSafe(wstream, medidas);
							}
						}
					}
					// cerramos el stream
					wstream.end();		
				}			
			}		
		}
	}
}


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

// Helper para escribir respetando backpressure
async function writeSafe(st, data) {
  if (!st.write(data)) {
    await once(st, 'drain');
  }
}

function fail(msg) {
  console.error(`\n${msg}\n`);
  printUsageAndExit();
}

function printUsageAndExit() {
  console.error(
    `Uso:
  node raster_rdfizer.js --config <file.json>
  node raster_rdfizer.js  -c  <file.json>

Ejemplo:
  node raster_rdfizer.js -c config/worldClim_rasterConfig.json
  `);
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

