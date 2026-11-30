// programa para evaluar el rendimiento de APIs de WorldClim
import config from './config/worldClim_benchmark.json' with { type: 'json' };
import minimist from 'minimist';
import _ from 'underscore';
import { performance } from 'node:perf_hooks';
import { mean, std } from 'mathjs';
import { writeFileSync } from 'node:fs';


// Parseo los argumentos con minimist
const args = minimist(process.argv.slice(2));
const verbose = args.v; // modo verboso o no
const iters = args.i == 0? null : args.i? parseInt(args.i, 10) : 10; // por defecto 10
if (isNaN(iters) || iters < 1) {
	console.error('El parámetro -i debe ser un número entero mayor que 0.');
	process.exit(1);
}

console.log("\n*** EVALUACIÓN RENDIMIENTO APIS WORLDCLIM ***");

// objeto de resultados
const results = {};

// bucle principal
for (let iter = 0; iter < iters; iter++) {
	// hago un shuffle de las requests para esta iteración
	const reqs = _.shuffle(config.requests);

	// itero por cada API
	for (const api of config.APIs) {	
		console.log(`\nAPI ${api.id} -- iter #${iter}`);
		
		// lo primero, limpio la caché de la API
		await cleanAPI(api);
		
		// inicializo objeto resultados
		if (!results[api.id])
			results[api.id] = {};
		
		// opciones de la petición web
		const options = {
			method: 'GET',
			headers: {
				'Content-Type': 'application/json',
				'Authorization': api.auth
			}
		};
		
		// voy petición a petición
		for (const req of reqs) {
			// inicializo resultado de la request (si no estaba)
			if (!results[api.id][req.id]) {
				results[api.id][req.id] = { 
					"millis" : []
				};
			}
			// cojo la referencia
			const resel = results[api.id][req.id];
			// extraigo URL
			const url = api.api + req.path;
			if (verbose) {
				console.log(req.id, req.desc);
			}
			// cojo timestamp
			const tsini = performance.now(); //Date.now();
			// hago llamada
			const response = await fetch(url, options);
			if (response.ok) { // if HTTP-status is 200-299
				// petición exitosa	
				// recupero los datos
				const datos = await response.json();
				// mido tiempo
				const tsfin = performance.now(); //Date.now();
				const etime = tsfin - tsini;
				// formateo cadena
				const cad = JSON.stringify(datos, null, 2);
				// guardo resultado
				resel.ok = true;
				resel.millis.push(etime);
				resel.bytes = cad.length;
				
				// las respuestas son deterministas: conservo solo la primera
				if (iter === 0)
					resel.sample = datos;
				
				if (verbose)
					console.log(" -> request OK", etime, "ms");
			} 
			else {
				// falló
				resel.ok = false;
				if (verbose)
					console.log(" -> request failed!");
			}
		}	
	}
}

console.log("\n*** FIN EVALUACIÓN ***");

validateResults();

console.log("\n*** CSV RESULTADOS ***\n");

// formateo los resultados como un CSV y devuelvo
let csv = "API, REQUEST, RESPONSE_OK, BYTES_RESPONSE, ELAPSED_TIMEavg, ELAPSED_TIMEstd\n";
for (const api in results) {
	// cojo en el orden original los ids de las requests
	const rids = config.requests.map( el => el.id);
	for (const rid of rids) {
		const resel = results[api][rid];
		const etmean = Math.round( mean(resel.millis) * 100 ) / 100;
		const etstd = Math.round( std(resel.millis) * 100 ) / 100;
		csv += `${api}, ${rid}, ${resel.ok}, ${resel.bytes}, ${etmean}, ${etstd}\n`;
	}
}
console.log(csv);

console.log("\n*** CSV MEDIDAS ***\n");

// devuelvo las medidas como CSV
csv = "API, REQUEST";
for (let i=0; i<iters; i++)
	csv += `, MEASURE_${i}`;
csv += "\n";
for (const api in results) {
	// cojo en el orden original los ids de las requests
	const rids = config.requests.map( el => el.id);
	for (const rid of rids) {
		const resel = results[api][rid];
		csv += `${api}, ${rid}`;
		for (const ms of resel.millis)
			csv += `, ${ms}`;
		csv += "\n";
	}
}
console.log(csv);


// limpieza caché de las APIs
async function cleanAPI(api) {
	const cleanOptions = {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'Authorization': 'Basic ' + Buffer.from(`${api.clean.user}:${api.clean.password}`, 'utf8').toString('base64')
		}
	};
	const cleanURL = api.api + api.clean.path;
	const response = await fetch(cleanURL, cleanOptions);
	if (response.ok) { // if HTTP-status is 200-299
		// petición exitosa	
		// recupero los datos
		const datos = await response.json();
		if (verbose)
			console.log(api.id, datos.message);
	}
	else {
		console.error(`${api.id} Falló el borrado de la caché de la API`, response);
		process.exit(1);
	}
}


// compara una vez los resultados de dos APIs sobre el mismo dataset
function validateResults() {
	const apis = config.APIs.map(api => api.id);
	if (!apis || apis.length !== 2)
		return;

	const [api1, api2] = apis;
	let matches = 0;
	let mismatches = 0;

	console.log(`\n*** VALIDACIÓN RESULTADOS: ${api1} VS ${api2} ***\n`);

	for (const req of config.requests) {
		const res1 = results[api1]?.[req.id];
		const res2 = results[api2]?.[req.id];

		if (!res1?.ok || !res2?.ok || res1.sample === undefined ||
				res2.sample === undefined) {
			console.log(`${req.id}: ERROR - respuesta no disponible`);
			mismatches++;
			continue;
		}

		const equal =
			JSON.stringify(normalize(res1.sample)) ===
			JSON.stringify(normalize(res2.sample));

		if (equal) {
			console.log(`${req.id}: OK`);
			matches++;
		}
		else {
			console.log(`${req.id}: DIFFERENT`);
			mismatches++;
			
			const norm1 = normalize(res1.sample);
			const norm2 = normalize(res2.sample);

			writeFileSync(
				`diff_${req.id}_${api1}.json`,
				JSON.stringify(norm1, null, 2)
			);
			writeFileSync(
				`diff_${req.id}_${api2}.json`,
				JSON.stringify(norm2, null, 2)
			);
		}
	}

	console.log(`\nCoincidentes: ${matches}`);
	console.log(`Diferentes: ${mismatches}`);

	if (mismatches > 0)
		process.exitCode = 1;
}


// normaliza objetos y arrays para ignorar diferencias de orden
function normalize(value) {
	if (Array.isArray(value)) {
		return value
			.map(normalize)
			.sort((a, b) =>
				JSON.stringify(a).localeCompare(JSON.stringify(b))
			);
	}

	if (value && typeof value === 'object') {
		return Object.fromEntries(
			Object.keys(value)
				.sort()
				.map(key => [key, normalize(value[key])])
		);
	}
	
	if (typeof value === 'string' && /^\s*(POINT|POLYGON|MULTIPOLYGON|LINESTRING)\s*\(/i.test(value))
		return value.replace(/\s*,\s*/g, ',').trim();

	if (typeof value === 'number')
		return Math.round(value * 1e9) / 1e9;

	return value;
}
