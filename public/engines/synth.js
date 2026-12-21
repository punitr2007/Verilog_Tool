// Real RTL schematic: Yosys synthesizes the design in a worker, netlistsvg draws the netlist.
// Both load from a CDN on first use (about 12 MB, then cached). Nothing is uploaded.

// elkjs must stay at 0.3.0: netlistsvg 1.0.2 was built for it, and newer versions (0.7.1 and
// 0.9.3 tested) connect wires to the wrong pins.
const ELK_URL = 'https://cdn.jsdelivr.net/npm/elkjs@0.3.0/lib/elk.bundled.js';
const NETLISTSVG_URL = 'https://cdn.jsdelivr.net/npm/netlistsvg@1.0.2/built/netlistsvg.bundle.js';
const SYNTH_TIMEOUT_MS = 30000;

// Evaluated as CommonJS: a plain <script> would register with Monaco's AMD loader instead.
async function loadCommonJs(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`Could not download ${url} (${r.status})`);
  const module = { exports: {} };
  new Function('module', 'exports', 'define', await r.text())(module, module.exports, undefined);
  return module.exports;
}

let renderer = null;
function loadRenderer() {
  renderer = renderer || (async () => {
    window.ELK = await loadCommonJs(ELK_URL); // netlistsvg looks for a global ELK while loading
    return loadCommonJs(NETLISTSVG_URL);
  })();
  renderer.catch(() => { renderer = null; });
  return renderer;
}

let worker = null;
let seq = 0;

function netlistOf(files, compile, onProgress) {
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
    w.postMessage({ id, files, compile });
  });
}

/** SVG text of the synthesized design. onProgress(percent) runs while Yosys downloads. */
export async function synthesize(files, compile, onProgress) {
  const [svg, netlist] = await Promise.all([loadRenderer(), netlistOf(files, compile, onProgress)]);
  return svg.render(svg.digitalSkin, netlist);
}
