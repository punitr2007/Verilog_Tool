// NVC (VHDL-2008) in WebAssembly: analyse, elaborate and run in one go.
// Used by the Web Worker (browser.worker.js) and by the Node test (scripts/parity-vhdl.mjs).
// The module and its libraries are vendored in public/vendor/nvc/ (GPL-3.0-or-later, see SOURCE.md).

/** A packed library file: u32 little-endian header length, JSON [[path, size]], then the bytes. */
export function unpackLibs(buf) {
  const head = new DataView(buf.buffer, buf.byteOffset, buf.byteLength).getUint32(0, true);
  let at = 4 + head;
  return JSON.parse(new TextDecoder().decode(buf.subarray(4, at))).map(([path, size]) => {
    const data = buf.subarray(at, at + size);
    at += size;
    return { path, data };
  });
}

/** Do these sources need the fixed and floating point packages (a separate download)? */
export const needsFixed = (files) => files.some((f) => /\b(fixed|float)_(generic_)?(pkg|types)\b|\bfixed_float_types\b/i.test(f.content));

/**
 * @param {object} p
 * @param {{name:string, content:string}[]} p.files   every file of the project
 * @param {string[]} p.compile                        names to analyse, dependencies first
 * @param {string} p.testbench                        the file whose first entity is run
 * @param {{factory:Function, module:WebAssembly.Module, libs:{path:string,data:Uint8Array}[]}} p.tools
 * @param {(stage:string)=>void} [p.onStage]
 */
export async function runNvc({ files, compile, testbench, tools, onStage = () => {} }) {
  const t0 = performance.now();
  onStage('simulate');
  const out = [];
  const err = [];
  // A run is one fresh instance: NVC's main cannot be called twice.
  const nvc = await tools.factory({
    noInitialRun: true,
    print: (s) => out.push(s),
    printErr: (s) => err.push(s),
    stdin: () => null,
    preRun: [(m) => Object.assign(m.ENV, { E7_DEPTH: '1000', NVC_COLORS: 'never', TERM: 'dumb' })], // call depth: fits the worker's stack
    instantiateWasm(imports, done) {
      WebAssembly.instantiate(tools.module, imports).then((instance) => done(instance, tools.module));
      return {};
    }
  });
  const { FS } = nvc;
  for (const { path, data } of tools.libs) {
    FS.mkdirTree(`/lib/${path.slice(0, path.lastIndexOf('/'))}`);
    FS.writeFile(`/lib/${path}`, data);
  }
  FS.mkdirTree('/src');
  for (const f of files) FS.writeFile(`/src/${f.name}`, f.content);
  FS.chdir('/src');

  const source = files.find((f) => f.name === testbench).content.replace(/--.*$/gm, '');
  const top = (source.match(/\bentity\s+([a-z]\w*)\s+is\b/i) || [, 'testbench'])[1];
  let code;
  try {
    // Same time limit as the server's GHDL run, for clocks that never stop.
    code = nvc.callMain(['--messages=compact', '--stderr=error', '-L', '/lib', '--std=2008', '--work=work:/work',
      '-a', ...compile, '-e', top, '-r', '--stop-time=1000ns', '--format=vcd', '--wave=/dump.vcd', top]);
  } catch (e) {
    if (typeof e.status === 'number') code = e.status;
    else { err.push(`The simulator stopped: ${e.message}`); code = 1; }
  }
  // A testbench without signals has no waveform; NVC reports that as a fatal error after a good run.
  const errors = err.filter((l) => !/fstReaderOpen failed/.test(l));
  if (errors.length < err.length && !errors.length) code = 0;
  const ran = FS.analyzePath('/dump.vcd').exists;
  const vcd = ran ? FS.readFile('/dump.vcd', { encoding: 'utf8' }) : null;
  return {
    success: code === 0,
    stage: ran || code === 0 ? 'simulation' : 'compile',
    stdout: out.join('\n'),
    stderr: errors.join('\n'),
    vcdContent: vcd,
    vcdFile: vcd ? 'dump.vcd' : null,
    hasVcd: Boolean(vcd),
    executionTimeMs: Math.round(performance.now() - t0)
  };
}
