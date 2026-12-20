#!/usr/bin/env node
// Writes public/examples/index.json from workspace/ so the static site (GitHub Pages)
// can open every example without a server. Run before deploying:
//   node scripts/build-examples.mjs
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { buildCatalogue } = require('../lib/examples.js');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalogue = buildCatalogue(root);
const outDir = path.join(root, 'public', 'examples');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify(catalogue));
const bytes = fs.statSync(path.join(outDir, 'index.json')).size;
console.log(`examples/index.json: ${catalogue.length} folders, ${catalogue.reduce((n, e) => n + e.files.length, 0)} files, ${bytes} bytes`);
