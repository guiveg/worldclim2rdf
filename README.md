# WorldClim to RDF

This repository contains a set of Node.js scripts for converting the [WorldClim dataset](https://www.worldclim.org/) into RDF. 

The conversion relies on the vocabulary defined ithe [RASter Ontology (RASO)](https://github.com/guiveg/raso) o represent raster grids, cells, pixels, and associated measurements in RDF.

Three main scripts are provided:
1. `grid_generator.js`
2. `raster_rdfizer.js`
3. `eval_worldclim.js`


Requirements
==========

> [!IMPORTANT]  
> * You must install [Node.js and npm](https://docs.npmjs.com/downloading-and-installing-node-js-and-npm).
> * You must have a working [GDAL](https://gdal.org/) installation available in your system path, as it is required to read and process WorldClim raster files.
> * You must download the corresponding raster data from the [WorldClim website](https://www.worldclim.org/) before running the conversion scripts.


Installation
==========

Install the project dependencies by running:

`npm install`


Grid Generator
==========

The grid generator creates RDF triples of spatial grids and grid cells using RASO. These grids can later be reused by the raster RDFizer to link raster pixels to spatial cells.


Configuration
----------

The program requires a JSON configuration file specifying:
* The target spatial resolution
* An optional bounding box (to limit the spatial extent)
* An optional elevation raster (available from WorldClim, see [WorldClim v2.1 data](https://www.worldclim.org/data/worldclim21.html))

This repository includes four sample configuration files:
1. `config_grid_10m.json`
2. `config_grid_2.5m.json`
3. `config_grid_2.5mEU.json`
4. `config_grid_30s.json`

Each configuration corresponds to a different spatial resolution and/or geographic extent.


Execution
----------

Run the grid generator as follows:

`node grid_generator.js --config <file.json>`



Raster RDFizer
==========

The raster RDFizer converts WorldClim raster datasets into RDF using RASO.


Functionality
----------

The program performs two main tasks:

1. RDF generation of raster metadata
Creates RDF triples for the configured climate and weather raster datasets, including variables, temporal coverage, spatial resolution, and provenance metadata.

2. RDF generation of pixels and measurements
Generates RDF triples of raster pixels and their associated measurements for a selected subset of rasters.

This step is controlled by the `pixelize` flag in the configuration file and requires the corresponding source raster files from WorldClim.


Configuration
----------

A JSON configuration file is required to define:
* Spatial resolutions
* Climate and weather variables
* Parameters describing climate and weather rasters
* Which rasters should be pixelized

This repository includes a sample configuration file:

* `worldClim_rasterConfig.json`


Execution
----------

Run the raster RDFizer with:


`node eval_worldclim.js --config <file.json>`

> **Note**: Ensure that all referenced WorldClim raster files are available locally and that their paths are correctly specified in the configuration file.



WorldClim API Evaluation
==========

The WorldClim API evaluation script is used to benchmark the performance of one or more WorldClim APIs.


Functionality
----------

* Submits a predefined set of operations to the configured APIs
* Executes multiple iterations (user-defined)
* Randomly shuffles the operation order in each iteration
* Measures and records the elapsed time for each operation and API

At the end of the execution, results are printed in CSV format, suitable for further analysis.


Configuration
----------

The program expects a configuration file located at:

`./config/worldClim_benchmark.json`


This file must define:

* API endpoints and access parameters
* The list of operations to execute


Execution
----------

Specify the number of iterations using the -i parameter:

`node eval_worldclim.js -i <iters>`



Notes and Recommendations
==========
* It is recommended to start by generating the grids before running the raster RDFizer.
* Pixel-level RDF generation may produce very large RDF files; adjust the pixelize options and bounding boxes carefully.
* You need working APIs to carry out the evaluation...


