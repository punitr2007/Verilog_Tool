// Real RTL schematic: Yosys synthesizes the design in a worker, netlistsvg draws the netlist.
// Both load from a CDN on first use (about 12 MB, then cached). Nothing is uploaded.

// elkjs must stay at 0.3.0: netlistsvg 1.0.2 was built for it, and newer versions (0.7.1 and
// 0.9.3 tested) connect wires to the wrong pins.
const ELK_URL = 'https://cdn.jsdelivr.net/npm/elkjs@0.3.0/lib/elk.bundled.js';
const NETLISTSVG_URL = 'https://cdn.jsdelivr.net/npm/netlistsvg@1.0.2/built/netlistsvg.bundle.js';
// netlistsvg 1.0.2 stops too early when a bundle of wires begins with another part's bundle: the rest of
// the wires are left out of the drawing. The added line goes on with them.
const BUNDLE_BUG = `        gather(inputs, [], query, 0, query.length, splits, joins);
        inputs.push(query);
`;
const BUNDLE_FIX = `${BUNDLE_BUG}        gather(inputs, outputs, toSolve, end - 1, toSolve.length, splits, joins);
`;
const SYNTH_TIMEOUT_MS = 30000;

// Evaluated as CommonJS: a plain <script> would register with Monaco's AMD loader instead.
async function loadCommonJs(url, repair = (code) => code) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Could not download ${url} (${r.status})`);
  const module = { exports: {} };
  new Function('module', 'exports', 'define', repair(await r.text()))(module, module.exports, undefined);
  return module.exports;
}

let renderer = null;
function loadRenderer() {
  renderer = renderer || (async () => {
    window.ELK = await loadCommonJs(ELK_URL); // netlistsvg looks for a global ELK while loading
    return loadCommonJs(NETLISTSVG_URL, (code) => {
      if (code.split(BUNDLE_BUG).length !== 2) throw new Error('The schematic renderer is not the version this app was made for.');
      return code.replace(BUNDLE_BUG, () => BUNDLE_FIX);
    });
  })();
  renderer.catch(() => { renderer = null; });
  return renderer;
}

let worker = null;
let seq = 0;

/** Yosys' netlist of the design. view: 'written', 'simplified', 'gates' or 'flat'. onProgress(percent) runs while Yosys downloads. */
export function synthesize(files, compile, view, onProgress) {
  loadRenderer().catch(() => {}); // in parallel; draw() reports a failure
  worker = worker || new Worker(new URL('./synth.worker.js', import.meta.url), { type: 'module' });
  const w = worker;
  const id = ++seq;
  return new Promise((resolve, reject) => {
    let timer = null;
    const finish = (fn, value) => {
      clearTimeout(timer);
      w.removeEventListener('message', onMessage);
      w.removeEventListener('error', onError);
      fn(value);
    };
    const drop = (message) => {
      w.terminate();
      if (worker === w) worker = null;
      finish(reject, new Error(message));
    };
    const onError = () => drop('Yosys could not start in this browser.');
    const onMessage = ({ data }) => {
      if (data.id !== id) return;
      if (data.percent !== undefined) onProgress(data.percent);
      if (data.started) timer = setTimeout(() => drop(`Synthesis took longer than ${SYNTH_TIMEOUT_MS / 1000} s.`), SYNTH_TIMEOUT_MS);
      if (data.netlist) finish(resolve, data.netlist);
      if (data.error) finish(reject, new Error(data.error));
    };
    w.addEventListener('message', onMessage);
    w.addEventListener('error', onError);
    w.postMessage({ id, files, compile, view });
  });
}

const MAX_CELLS = 600;

/** SVG text of one module of the netlist. */
export async function drawModule(netlist, key) {
  const module = netlist.modules[key];
  const cells = Object.keys(module.cells).length;
  // shortcut: layout runs on the page itself, so very large modules would freeze it. Move it to a worker if that is needed.
  if (cells > MAX_CELLS) throw new Error(`This module has ${cells} parts, too many to draw (the limit is ${MAX_CELLS}). Try the view "As written".`);
  const { render, digitalSkin } = await loadRenderer();
  // The renderer changes what it is given, so it gets a copy with this module as the top.
  return render(digitalSkin, { modules: { [key]: structuredClone({ ...module, attributes: { ...module.attributes, top: 1 } }) } });
}
