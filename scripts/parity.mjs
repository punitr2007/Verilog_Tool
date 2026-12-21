#!/usr/bin/env node
// Parity test: runs every Verilog example in workspace/ through native Icarus
// (iverilog + vvp) and through the vendored WebAssembly build, then compares
// console output and VCD bodies. Header blocks ($date, $version) are ignored,
// because the two builds carry different version strings.
//
// Usage: node scripts/parity.mjs [folder-name-filter]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runIverilog } from '../public/engines/iverilog-pipeline.js';
import { compileList, pairsForFolder } from '../public/engines/pairs.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vendor = path.join(root, 'public', 'vendor', 'iverilog');
const filter = process.argv[2] || '';

async function loadTool(name) {
  const factory = (await import(pathToFileURL(path.join(vendor, `${name}.js`)).href)).default;
  const module = await WebAssembly.compile(fs.readFileSync(path.join(vendor, `${name}.wasm`)));
  return { factory, module };
}

const tools = { ivlpp: await loadTool('ivlpp'), ivl: await loadTool('ivl'), vvp: await loadTool('vvp') };

const normVcd = (s) => String(s || '')
  .replace(/\$date[\s\S]*?\$end/, '')
  .replace(/\$version[\s\S]*?\$end/, '')
  .replace(/\r/g, '')
  .trim();
// vvp prints "VCD info: dumpfile x opened for output." and "$finish called" lines with paths.
const normOut = (s) => String(s || '')
  .split('\n')
  .filter((l) => !/^VCD info:|^\S+:\d+: \$finish called/.test(l))
  .join('\n')
  .trim();

const ws = path.join(root, 'workspace');
const folders = fs.readdirSync(ws).filter((d) => fs.statSync(path.join(ws, d)).isDirectory() && d.includes(filter)).sort();

let pass = 0, fail = 0, skip = 0;
for (const dir of folders) {
  const abs = path.join(ws, dir);
  const names = fs.readdirSync(abs).filter((f) => fs.statSync(path.join(abs, f)).isFile());
  const files = names.map((n) => ({ name: n, content: fs.readFileSync(path.join(abs, n), 'utf8') }));
  const pairs = pairsForFolder(names);
  if (!pairs.length) { skip++; console.log(`SKIP  ${dir}  (no Verilog design/testbench pair)`); continue; }

  for (const [design, tb] of pairs) {
    const label = `${dir}/${design} + ${tb}`;
    // Native run in a throwaway directory.
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parity-'));
    for (const f of files) fs.writeFileSync(path.join(tmp, f.name), f.content);
    let nativeOut = '', nativeVcd = null, nativeOk = true;
    try {
      execFileSync('iverilog', ['-g2012', '-I', tmp, '-o', path.join(tmp, 'simv'), path.join(tmp, design), path.join(tmp, tb)], { stdio: 'pipe' });
      nativeOut = execFileSync('vvp', ['-n', 'simv'], { cwd: tmp, stdio: 'pipe', timeout: 15000 }).toString();
      const vcdName = (files.find((f) => f.name === tb).content.match(/\$dumpfile\s*\(\s*"([^"]+)"/) || [, 'dump.vcd'])[1];
      const p = path.join(tmp, path.basename(vcdName));
      nativeVcd = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
    } catch (e) {
      nativeOk = false;
      nativeOut = String(e.stderr || e.message);
    }
    fs.rmSync(tmp, { recursive: true, force: true });

    // The dependency search must not add anything to these self-contained pairs.
    const w = await runIverilog({ files, compile: compileList(files, [design, tb]), tools });

    const problems = [];
    if (nativeOk !== w.success) problems.push(`success native=${nativeOk} wasm=${w.success} (${w.stage}: ${w.stderr.split('\n')[0]})`);
    if (nativeOk && w.success) {
      if (normOut(nativeOut) !== normOut(w.stdout)) problems.push('console output differs');
      if (normVcd(nativeVcd) !== normVcd(w.vcdContent)) problems.push(`VCD differs (native ${nativeVcd ? nativeVcd.length : 0} B, wasm ${w.vcdContent ? w.vcdContent.length : 0} B)`);
    }
    if (problems.length) {
      fail++;
      console.log(`FAIL  ${label}  ${problems.join('; ')}`);
      if (process.env.VERBOSE) {
        console.log('--- native out\n' + normOut(nativeOut) + '\n--- wasm out\n' + normOut(w.stdout) + '\n--- wasm err\n' + w.stderr);
      }
    } else {
      pass++;
      console.log(`PASS  ${label}  ${w.executionTimeMs} ms wasm${w.hasVcd ? `, ${w.vcdFile}` : ', no VCD'}`);
    }
  }
}
console.log(`\n${pass} passed, ${fail} failed, ${skip} folders skipped`);
process.exit(fail ? 1 : 0);
