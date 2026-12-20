// Icarus Verilog in WebAssembly: preprocess -> compile -> simulate.
//
// The browser has no process spawning and no dlopen, so the three Icarus programs
// (ivlpp, ivl, vvp) are separate Emscripten modules and this file plays the part of
// the `iverilog` driver. It is shared by the Web Worker (wasm-iverilog.worker.js) and
// by the Node parity test (scripts/parity.mjs), so both run exactly the same steps.
//
// The modules are vendored in public/vendor/iverilog/ (GPL-2.0-or-later, see SOURCE.md).

// Mirrors the ivl.conf that native `iverilog -g2012` writes (captured from the native
// driver, Icarus 13.0). Only system.vpi exists in the WASM vvp, so the other VPI modules
// (v2009.vpi, v2005_math.vpi, va_math.vpi, vhdl_*.vpi) are not listed.
export function ivlConf(generation = '2012') {
  return [
    'basedir:/',
    'module:system.vpi',
    `generation:${generation}`,
    'generation:no-specify',
    'generation:no-interconnect',
    'generation:assertions',
    'generation:xtypes',
    'generation:io-range-error',
    'generation:no-strict-ca-eval',
    'generation:no-strict-expr-width',
    'generation:shared-loop-index',
    'generation:no-verilog-ams',
    'generation:icarus-misc',
    'ignore_missing_modules:false',
    'out:/out.vvp',
    'iwidth:32',
    'widthcap:65536',
    'functor:cprop',
    'functor:nodangle',
    'flag:DLL=vvp.tgt',
    ''
  ].join('\n');
}

// Lines the WASM build prints because it cannot dlopen; they are noise, not user errors.
const PORT_NOISE = /system\.vpi|dynamic linking not enabled|vhdl_sys|vhdl_textio|v2005_math|va_math|v2009\.vpi/;

const baseName = (n) => String(n).split(/[\\/]/).pop();

// Parse "file:line: error: message" (ivl) and "file:line: warning: ..." into diagnostics.
export function parseIverilogDiagnostics(text) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const m = raw.match(/^\/?([^:\s]+):(\d+):\s*(?:(error|warning|sorry)\s*:\s*)?(.*)$/i);
    if (!m) continue;
    const sev = (m[3] || 'error').toLowerCase();
    out.push({
      file: baseName(m[1]),
      line: Number(m[2]),
      severity: sev === 'warning' ? 'warning' : 'error',
      message: m[4].trim()
    });
  }
  return out;
}

// Find the VCD name the testbench asks for ($dumpfile("x.vcd")); default dump.vcd.
export function findDumpFile(sources) {
  for (const s of sources) {
    const m = String(s.content).match(/\$dumpfile\s*\(\s*"([^"]+)"\s*\)/);
    if (m) return baseName(m[1]);
  }
  return 'dump.vcd';
}

// Instantiate one Emscripten module with captured stdout/stderr. `tool.module` is a
// precompiled WebAssembly.Module, so repeated runs skip the download and compile.
async function boot(tool, out, err) {
  const opts = {
    print: (s) => out.push(s),
    printErr: (s) => err.push(s),
    noInitialRun: true,
    // No stdin: $stop and interactive prompts read EOF instead of blocking.
    stdin: () => null
  };
  if (tool.module) {
    opts.instantiateWasm = (imports, done) => {
      WebAssembly.instantiate(tool.module, imports).then((inst) => done(inst));
      return {};
    };
  }
  if (tool.locateFile) opts.locateFile = tool.locateFile;
  return tool.factory(opts);
}

function call(mod, args) {
  try {
    const rc = mod.callMain(args);
    return typeof rc === 'number' ? rc : 0;
  } catch (e) {
    // Emscripten throws ExitStatus on exit(n).
    if (e && typeof e.status === 'number') return e.status;
    throw e;
  }
}

/**
 * Run one simulation.
 * @param {object} p
 * @param {{name:string, content:string}[]} p.files     every file of the folder (for `include and $readmem)
 * @param {string[]} p.compile                         names to compile, in order (design first, then testbench)
 * @param {{ivlpp:object, ivl:object, vvp:object}} p.tools  {factory, module?, locateFile?} per program
 * @param {string} [p.generation]                      '2005' | '2009' | '2012'
 * @param {(stage:string)=>void} [p.onStage]
 */
export async function runIverilog({ files, compile, tools, generation = '2012', onStage = () => {} }) {
  const t0 = now();
  const byName = new Map(files.map((f) => [baseName(f.name), String(f.content)]));
  const sources = compile.map((n) => ({ name: baseName(n), content: byName.get(baseName(n)) ?? '' }));
  const timings = {};

  // 1. Preprocess every compiled source in one ivlpp pass, so `define crosses files.
  onStage('preprocess');
  let t = now();
  const ppOut = [], ppErr = [];
  const pp = await boot(tools.ivlpp, ppOut, ppErr);
  for (const [name, content] of byName) pp.FS.writeFile('/' + name, content.endsWith('\n') ? content : content + '\n');
  // Native iverilog passes include dirs and defines through a flags file (-F): I:dir, D:name=value.
  pp.FS.writeFile('/ivlpp.flags', 'I:/\nD:__ICARUS__=1\n');
  const ppRc = call(pp, ['-L', '-F/ivlpp.flags', ...sources.map((s) => '/' + s.name)]);
  timings.preprocess = now() - t;
  const ppErrText = ppErr.filter((l) => !PORT_NOISE.test(l)).join('\n');
  if (ppRc !== 0) {
    return result(false, 'preprocess', '', ppErrText, null, null, timings, t0);
  }

  // 2. Compile to a .vvp program.
  onStage('compile');
  t = now();
  const cOut = [], cErr = [];
  const ivl = await boot(tools.ivl, cOut, cErr);
  ivl.FS.writeFile('/ivl.conf', ivlConf(generation));
  ivl.FS.writeFile('/src.v', ppOut.join('\n') + '\n');
  const cRc = call(ivl, ['-C/ivl.conf', '--', '/src.v']);
  let vvpCode = null;
  try { vvpCode = ivl.FS.readFile('/out.vvp'); } catch (_) { /* compile failed */ }
  timings.compile = now() - t;
  const compileMsgs = [...cOut, ...cErr].filter((l) => !PORT_NOISE.test(l)).join('\n');
  if (cRc !== 0 || !vvpCode) {
    return result(false, 'compile', '', compileMsgs || 'Compilation failed.', null, null, timings, t0);
  }

  // 3. Simulate. -n: a $stop ends the run instead of opening the interactive prompt.
  onStage('simulate');
  t = now();
  const sOut = [], sErr = [];
  const vvp = await boot(tools.vvp, sOut, sErr);
  for (const [name, content] of byName) vvp.FS.writeFile('/' + name, content);
  vvp.FS.writeFile('/sim.vvp', vvpCode);
  const sRc = call(vvp, ['-n', '/sim.vvp']);
  timings.simulate = now() - t;

  const vcdName = findDumpFile(sources);
  let vcd = null;
  try { vcd = vvp.FS.readFile('/' + vcdName, { encoding: 'utf8' }); } catch (_) {
    // Fall back to any .vcd the run produced.
    const any = vvp.FS.readdir('/').find((n) => n.endsWith('.vcd'));
    if (any) vcd = vvp.FS.readFile('/' + any, { encoding: 'utf8' });
  }
  const simErr = sErr.filter((l) => !PORT_NOISE.test(l)).join('\n');
  const stderr = [compileMsgs, simErr].filter(Boolean).join('\n');
  return result(sRc === 0, 'simulation', sOut.join('\n'), stderr, vcd, vcdName, timings, t0);
}

function result(success, stage, stdout, stderr, vcd, vcdName, timings, t0) {
  return {
    success,
    stage,
    stdout,
    stderr,
    vcdContent: vcd,
    vcdFile: vcd ? vcdName : null,
    hasVcd: Boolean(vcd),
    diagnostics: parseIverilogDiagnostics(stderr),
    timings,
    executionTimeMs: Math.round(now() - t0)
  };
}

function now() {
  return (globalThis.performance && performance.now) ? performance.now() : Date.now();
}
