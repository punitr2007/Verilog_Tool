#!/usr/bin/env node
// Compares NVC in WebAssembly (what the website runs) with native GHDL on VHDL examples: every
// signal must have the same value at every time. The two write different VCD headers and scopes,
// so signals are compared, not bytes.
//
// Usage: node scripts/parity-vhdl.mjs [folder ...]     default: workspace/ and scripts/fixtures/vhdl/
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { compileList, pairsForFolder } from '../public/engines/pairs.js';
import { needsFixed, runNvc, unpackLibs } from '../public/engines/nvc-pipeline.js';

process.env.PATH = `${os.homedir()}/.local/ghdl/bin${path.delimiter}${process.env.PATH}`; // as in server.js
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendor = (f) => path.join(root, 'public', 'vendor', 'nvc', f);
const { default: factory } = await import(vendor('nvc.mjs'));
const module = await WebAssembly.compile(fs.readFileSync(vendor('nvc.wasm')));
const core = unpackLibs(fs.readFileSync(vendor('nvc-libs-core.bin')));
const fixed = unpackLibs(fs.readFileSync(vendor('nvc-libs-fixed.bin')));

/** { 'scope.name': [[time in fs, value], ...] } without repeated values. Names are lower case. */
function signals(vcd) {
  const fs_ = { s: 1e15, ms: 1e12, us: 1e9, ns: 1e6, ps: 1e3, fs: 1 };
  const [, n, unit] = vcd.match(/\$timescale\s+(\d+)\s*(\w+)/);
  const byId = new Map();
  const scope = [];
  const out = {};
  let t = 0;
  for (const line of vcd.split('\n').map((l) => l.trim())) {
    const w = line.split(/\s+/);
    if (w[0] === '$scope') scope.push(w[2].toLowerCase());
    else if (w[0] === '$upscope') scope.pop();
    else if (w[0] === '$var') {
      const name = [...scope, w[4].replace(/\[.*/, '').toLowerCase()].join('.');
      out[name] = { width: Number(w[2]), changes: [] };
      byId.set(w[3], [...(byId.get(w[3]) || []), out[name]]);
    } else if (line[0] === '#') t = Number(line.slice(1)) * n * fs_[unit];
    else if (/^[bB01xzXZuUwWlLhH-]/.test(line) && !line.startsWith('$')) {
      const [value, id] = line[0].toLowerCase() === 'b' ? [w[0].slice(1), w[1]] : [line[0], line.slice(1)];
      for (const s of byId.get(id) || []) {
        const v = value.toLowerCase().padStart(s.width, /^[xzu]/i.test(value) ? value[0].toLowerCase() : '0').replace(/u|w|-/g, 'x');
        const last = s.changes[s.changes.length - 1];
        if (last && last[0] === t) last[1] = v; // the last delta cycle of an instant counts
        else s.changes.push([t, v]);
      }
    }
  }
  for (const k of Object.keys(out)) out[k] = JSON.stringify(out[k].changes.filter((c, i, a) => !i || c[1] !== a[i - 1][1]));
  return out;
}

const inside = (dir) => fs.readdirSync(dir).map((d) => path.join(dir, d)).filter((d) => fs.statSync(d).isDirectory());
const folders = process.argv.length > 2 ? process.argv.slice(2) : [path.join(root, 'workspace'), path.join(root, 'scripts', 'fixtures', 'vhdl')].flatMap(inside);
let pass = 0;
let fail = 0;
for (const dir of folders) {
  const names = fs.readdirSync(dir).filter((n) => /\.vhdl?$/i.test(n));
  const files = names.map((name) => ({ name, content: fs.readFileSync(path.join(dir, name), 'utf8') }));
  for (const [design, testbench] of pairsForFolder(names, 'vhdl')) {
    const compile = compileList(files, [design, testbench], 'vhdl');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vhdl-'));
    for (const f of files) fs.writeFileSync(path.join(tmp, f.name), f.content);
    const top = files.find((f) => f.name === testbench).content.replace(/--.*$/gm, '').match(/\bentity\s+(\w+)\s+is\b/i)[1];
    const ghdl = (...a) => spawnSync('ghdl', a, { cwd: tmp, encoding: 'utf8', timeout: 15000 });
    const steps = [ghdl('-a', '--std=08', '-fsynopsys', ...compile), ghdl('-e', '--std=08', '-fsynopsys', top), ghdl('-r', '--std=08', '-fsynopsys', top, '--vcd=dump.vcd', '--stop-time=1000ns')];
    const native = fs.existsSync(path.join(tmp, 'dump.vcd')) ? signals(fs.readFileSync(path.join(tmp, 'dump.vcd'), 'utf8')) : null;
    fs.rmSync(tmp, { recursive: true, force: true });

    const r = await runNvc({ files, compile, testbench, tools: { factory, module, libs: needsFixed(files) ? [...core, ...fixed] : core } });
    const browser = r.hasVcd ? signals(r.vcdContent) : null;
    let problem = '';
    if (Boolean(native) !== Boolean(browser)) problem = `GHDL ${native ? 'ran' : `failed: ${steps.map((s) => s.stderr).join(' ').trim().split('\n')[0]}`}; NVC ${browser ? 'ran' : `failed: ${r.stderr.split('\n')[0]}`}`;
    else if (native) {
      const strip = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k.split('.').slice(k.split('.').indexOf(top.toLowerCase())).join('.'), v]));
      const a = strip(native);
      const b = strip(browser);
      const shared = Object.keys(a).filter((k) => k in b);
      const different = shared.filter((k) => a[k] !== b[k]);
      if (!shared.length) problem = `no common signals: ${Object.keys(a).slice(0, 3)} / ${Object.keys(b).slice(0, 3)}`;
      else if (different.length) problem = `${different[0]}: GHDL ${a[different[0]].slice(0, 120)} NVC ${b[different[0]].slice(0, 120)}`;
      else console.log(`PASS  ${path.basename(dir)}/${testbench}  ${shared.length} signals (GHDL ${Object.keys(a).length}, NVC ${Object.keys(b).length}), ${r.executionTimeMs} ms`);
    } else console.log(`PASS  ${path.basename(dir)}/${testbench}  both refuse it: ${r.stderr.split('\n')[0]}`);
    if (problem) { fail++; console.log(`FAIL  ${path.basename(dir)}/${testbench}  ${problem}`); } else pass++;
  }
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail || !pass ? 1 : 0);
