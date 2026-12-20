// Web Worker that runs Icarus Verilog (WebAssembly) off the main thread.
// Messages in:  { type: 'run', id, files, compile, generation }
// Messages out: { type: 'progress', loaded, total } while the modules download (first run only)
//               { type: 'stage', id, stage }
//               { type: 'result', id, result } | { type: 'error', id, message }
import { runIverilog } from './iverilog-pipeline.js';

const VENDOR = new URL('../vendor/iverilog/', import.meta.url);
const NAMES = ['ivlpp', 'ivl', 'vvp'];
let toolsPromise = null;

async function fetchWithProgress(urls) {
  // Sizes first, so the progress bar has a real total.
  const responses = await Promise.all(urls.map((u) => fetch(u)));
  for (const r of responses) if (!r.ok) throw new Error(`Could not download ${r.url} (${r.status})`);
  const total = responses.reduce((n, r) => n + Number(r.headers.get('content-length') || 0), 0);
  let loaded = 0;
  return Promise.all(responses.map(async (r) => {
    const reader = r.body.getReader();
    const chunks = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.length;
      postMessage({ type: 'progress', loaded, total });
    }
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  }));
}

function loadTools() {
  if (!toolsPromise) {
    toolsPromise = (async () => {
      const binaries = await fetchWithProgress(NAMES.map((n) => new URL(`${n}.wasm`, VENDOR).href));
      const tools = {};
      await Promise.all(NAMES.map(async (n, i) => {
        const [mod, factory] = await Promise.all([
          WebAssembly.compile(binaries[i]),
          import(new URL(`${n}.js`, VENDOR).href).then((m) => m.default)
        ]);
        tools[n] = { factory, module: mod };
      }));
      return tools;
    })();
    toolsPromise.catch(() => { toolsPromise = null; });
  }
  return toolsPromise;
}

self.onmessage = async (e) => {
  const msg = e.data || {};
  if (msg.type === 'warm') {
    loadTools().then(() => postMessage({ type: 'ready' }), (err) => postMessage({ type: 'error', id: null, message: err.message }));
    return;
  }
  if (msg.type !== 'run') return;
  try {
    const tools = await loadTools();
    const result = await runIverilog({
      files: msg.files,
      compile: msg.compile,
      tools,
      generation: msg.generation || '2012',
      onStage: (stage) => postMessage({ type: 'stage', id: msg.id, stage })
    });
    postMessage({ type: 'result', id: msg.id, result });
  } catch (err) {
    postMessage({ type: 'error', id: msg.id, message: String(err && err.message || err) });
  }
};
