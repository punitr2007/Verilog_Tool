#!/usr/bin/env node
// Checks how a bus is split into bits. Usage: node scripts/test-waveform.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const window = {};
vm.runInNewContext(fs.readFileSync(new URL('../public/waveform.js', import.meta.url), 'utf8'), { window });
const { WaveformEngine } = window;
const bits = (shortName, width, changes) => WaveformEngine.bitSignals({ shortName, width, scope: 'tb.uut', changes: changes.map(([time, val]) => ({ time, val })) })
  .map((b) => `${b.name}=${b.changes.map((c) => c.time + c.val).join(',')}`).join(' ');

assert.equal(bits('b [1:0]', 2, [[0, '0'], [10, '1'], [20, '10'], [30, '11']]), 'tb.uut.b[1]=00,201 tb.uut.b[0]=00,101,200,301', 'leading zeros return and repeats are dropped');
assert.equal(bits('q[0:2]', 3, [[0, '100']]), 'tb.uut.q[0]=01 tb.uut.q[1]=00 tb.uut.q[2]=00', 'ascending range, written without a space');
assert.equal(bits('h [7:4]', 4, [[0, '1000']]).split(' ')[0], 'tb.uut.h[7]=01', 'a range that does not end at 0');
assert.equal(bits('s [3:0]', 4, [[0, 'x'], [5, 'x01'], [9, 'z1']]), 'tb.uut.s[3]=0x,9z tb.uut.s[2]=0x,9z tb.uut.s[1]=0x,50,9z tb.uut.s[0]=0x,51', 'x and z extend as themselves');
console.log('waveform: 4 passed');
