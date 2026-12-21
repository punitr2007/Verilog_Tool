#!/usr/bin/env node
// Checks share links and file-name rules. Usage: node scripts/test-projects.mjs
import assert from 'node:assert/strict';
import { TEMPLATES, decodeShare, encodeShare, fileNameError } from '../public/projects.js';

const raw = async (value) => {
  const packed = await new Response(new Blob([value]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
  return Buffer.from(packed).toString('base64url');
};
const files = [...TEMPLATES.verilog, { name: 'data.hex', content: 'µ → ✓\n' }];
assert.deepEqual(await decodeShare(await encodeShare('Añadir', files)), { title: 'Añadir', files }, 'a project survives the round trip');
await assert.rejects(decodeShare('not a link!'));
await assert.rejects(decodeShare(await raw('{"files":[["../../x.v","a"]]}')), 'paths are refused');
await assert.rejects(decodeShare(await raw('{"files":[["a.html","a"]]}')), 'other file types are refused');
await assert.rejects(decodeShare(await raw('{"files":[["a.v",{"x":1}]]}')), 'content must be text');
await assert.rejects(decodeShare(await raw(`{"files":[["a.v","${'a'.repeat(3e6)}"]]}`)), /1 MB/, 'a compression bomb is stopped');

assert.equal(fileNameError('adder.sv', 'verilog', []), '');
assert.match(fileNameError('adder.vhd', 'verilog', []), /Verilog project/);
assert.match(fileNameError('Adder.v', 'verilog', ['adder.v']), /already exists/);
assert.match(fileNameError('../a.v', 'verilog', []), /letters/);
assert.match(fileNameError('a.exe', 'verilog', []), /End the name/);
console.log('projects: 11 passed');
