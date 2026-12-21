#!/usr/bin/env node
// Checks tracing and wire values on a small netlist. Usage: node scripts/test-netlist.mjs
import assert from 'node:assert/strict';
import { modelOf, moduleTitle, nameOfBits, sourceOf, topModule, trace, valueReader } from '../public/engines/netlist.js';

const gate = (type, A, B, Y, parameters = {}, extra = {}) => ({ type, parameters, attributes: {}, port_directions: { A: 'input', B: 'input', S: 'input', D: 'input', CLK: 'input', Y: 'output', Q: 'output' }, connections: Object.fromEntries(Object.entries({ A, B, Y, ...extra }).filter(([, b]) => b)) });
// d = (a ^ b) & en;  q <= d;  y = ~q
const module = {
  attributes: { top: 1 },
  ports: { a: { bits: [2] }, b: { bits: [3] }, en: { bits: [4] }, y: { bits: [8] } },
  cells: { x: gate('$xor', [2], [3], [5]), n: gate('$and', [5], [4], [6]), ff: gate('$dff', null, null, null, {}, { D: [6], CLK: [9], Q: [7] }), inv: gate('$not', [7], null, [8]) },
  netnames: { a: { bits: [2] }, b: { bits: [3] }, en: { bits: [4] }, y: { bits: [8] }, q: { bits: [7] }, bus: { bits: [2, 3, 4] }, $1: { hide_name: 1, bits: [5] } }
};
const m = modelOf(module);
const names = (t) => [...t.cells].sort().join(' ');
assert.equal(names(trace(m, [6], 'back')), 'n x');
assert.equal(names(trace(m, [8], 'back')), 'ff inv', 'tracing back stops at the register');
assert.equal(names(trace(m, [2], 'forward')), 'ff n x', 'and so does tracing forward');
assert.deepEqual([[2], [2, 3], [7], [5], [3, 2]].map((b) => nameOfBits(m, b)), ['a', '', 'q', '', ''], 'port names win, unnamed and mixed wires have none');
assert.equal(nameOfBits(modelOf({ ports: {}, cells: {}, netnames: { v: { bits: [2, 3, 4] } } }), [3, 4]), 'v[2:1]');
assert.equal(topModule({ modules: { sub: { attributes: {} }, top: { attributes: { top: 1 } } } }), 'top');
assert.equal(moduleTitle('$paramod\\counter\\N=s32\'101'), 'counter');
assert.deepEqual(sourceOf({ src: 'a.sv:12.5-12.20|b.sv:3.1' }), { file: 'a.sv', line: 12, column: 5 });

const at = (sim, bit) => valueReader(m, (b) => sim[b] ?? null)(bit);
assert.equal(at({ 2: '1', 3: '0', 4: '1' }, 6), '1');
assert.equal(at({ 2: 'x', 3: '0', 4: '0' }, 6), '0', '0 decides an AND even with an unknown input');
assert.equal(at({ 2: '1' }, 6), null, 'no value without all inputs');
assert.equal(at({ 2: '1', 3: '0', 4: '1' }, 8), null, 'a register is never guessed');

const run = (type, a, b, width, parameters, extra = {}) => {
  let id = 2;
  const sim = {};
  const wire = (text) => text && [...text].reverse().map((c) => { sim[id] = c; return id++; });
  const c = gate(type, wire(a), wire(b), null, parameters, Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, wire(v)])));
  c.connections.Y = Array.from({ length: width }, () => id++);
  const read = valueReader(modelOf({ ports: {}, cells: { c }, netnames: {} }), (bit) => sim[bit] ?? null);
  return [...c.connections.Y].reverse().map(read).join('');
};
const S = { A_SIGNED: 1, B_SIGNED: 1 };
assert.equal(run('$add', '0111', '0001', 5), '01000');
assert.equal(run('$sub', '0001', '0010', 4), '1111');
assert.equal(run('$lt', '1111', '0001', 1), '0');
assert.equal(run('$lt', '1111', '0001', 1, S), '1', 'signed compare');
assert.equal(run('$and', '11', '1111', 4, S), '1111', 'signed operands are extended');
assert.equal(run('$eq', '01', '0001', 1), '1');
assert.equal(run('$logic_not', '0010', null, 1), '0');
assert.equal(run('$mux', '01', '10', 2, {}, { S: '1' }), '10');
assert.equal(run('$pmux', '00', '1001', 2, {}, { S: '10' }), '10', 'the second choice');
assert.equal(run('$tribuf', '01', null, 2, {}, { EN: '0' }), 'zz');
assert.equal(run('$_NAND_', '1', '1', 1), '0');
assert.equal(run('$div', '10', '01', 2), '', 'an unknown kind has no value');
console.log('netlist: 24 passed');
