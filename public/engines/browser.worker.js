// Web Worker that simulates off the main thread: Icarus for Verilog, NVC for VHDL, both WebAssembly.
// Messages in:  { id, lang, files, compile, testbench }
// Messages out: { type: 'progress', loaded, total } while a simulator downloads (first run of a language)
//               { type: 'stage', id, stage }
//               { type: 'result', id, result } | { type: 'error', id, message }
import { runIverilog } from './iverilog-pipeline.js';
import { needsFixed, runNvc, unpackLibs } from './nvc-pipeline.js';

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

const vendor = (path) => new URL(`../vendor/${path}`, import.meta.url).href;
const factoryOf = (path) => import(vendor(path)).then((m) => m.default);

async function loadIcarus() {
  const names = ['ivlpp', 'ivl', 'vvp'];
  const [binaries, factories] = await Promise.all([
    fetchWithProgress(names.map((n) => vendor(`iverilog/${n}.wasm`))),
    Promise.all(names.map((n) => factoryOf(`iverilog/${n}.js`)))
  ]);
  const modules = await Promise.all(binaries.map((b) => WebAssembly.compile(b)));
  return Object.fromEntries(names.map((n, i) => [n, { factory: factories[i], module: modules[i] }]));
}

async function loadNvc() {
  const [[binary, core], factory] = await Promise.all([
    fetchWithProgress([vendor('nvc/nvc.wasm'), vendor('nvc/nvc-libs-core.bin')]),
    factoryOf('nvc/nvc.mjs')
  ]);
  return { factory, module: await WebAssembly.compile(binary), libs: unpackLibs(core) };
}

const loadFixed = async () => unpackLibs((await fetchWithProgress([vendor('nvc/nvc-libs-fixed.bin')]))[0]);

/** Load once; a failed download is tried again on the next run. */
const loaded = new Map();
function once(load) {
  if (!loaded.has(load)) loaded.set(load, load().catch((err) => { loaded.delete(load); throw err; }));
  return loaded.get(load);
}

async function run(msg) {
  const onStage = (stage) => postMessage({ type: 'stage', id: msg.id, stage });
  if (msg.lang === 'vhdl') {
    const [nvc, fixed] = await Promise.all([once(loadNvc), needsFixed(msg.files) ? once(loadFixed) : []]);
    return runNvc({ ...msg, tools: { ...nvc, libs: [...nvc.libs, ...fixed] }, onStage });
  }
  return runIverilog({ files: msg.files, compile: msg.compile, tools: await once(loadIcarus), onStage });
}

self.onmessage = async ({ data: msg }) => {
  try {
    postMessage({ type: 'result', id: msg.id, result: await run(msg) });
  } catch (err) {
    postMessage({ type: 'error', id: msg.id, message: String(err && err.message || err) });
  }
};
