// Simulation engines and how the IDE picks one.
//
//   desktop  Tauri app: native iverilog / GHDL on this computer
//   server   an HDL EDA Studio server (same origin when run with `npm start`, or a
//            public server set in Settings): native iverilog / GHDL
//   browser  Icarus Verilog compiled to WebAssembly, in a Web Worker (Verilog only)
//
// Every engine returns the same result shape:
//   { success, stage, stdout, stderr, vcdContent, vcdFile, hasVcd, diagnostics, executionTimeMs, engine }

import { parseIverilogDiagnostics } from './iverilog-pipeline.js';

const RUN_TIMEOUT_MS = 10000;
const SETTINGS_KEY = 'hdl-eda-studio.settings';

export function loadSettings() {
  try { return { serverUrl: '', engine: 'auto', ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; }
  catch (_) { return { serverUrl: '', engine: 'auto' }; }
}
export function saveSettings(s) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

export const isTauri = () => Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__);

// ---------------------------------------------------------------------------
// Diagnostics: iverilog "file:line: error: msg"; GHDL "file:line:col:error: msg"

export function parseDiagnostics(text) {
  const out = [];
  for (const raw of String(text || '').split('\n')) {
    const g = raw.match(/^(?:.*[\\/])?([^\\/:\s]+\.vhdl?):(\d+):(\d+):\s*(error|warning|note)?:?\s*(.*)$/i);
    if (g) {
      out.push({ file: g[1], line: Number(g[2]), column: Number(g[3]), severity: g[4] === 'warning' ? 'warning' : 'error', message: g[5].trim() });
      continue;
    }
    // iverilog: strip the server's temporary folder, keep "file:line: ..."
    out.push(...parseIverilogDiagnostics(raw.replace(/^(?:.*[\\/])([^\\/]+:\d+:)/, '$1')));
  }
  return out;
}

// Testbenches without $dumpfile get one, so there is always a waveform to show.
export function ensureDump(testbench, lang) {
  if (lang !== 'verilog' || /\$dumpfile\s*\(/.test(testbench)) return testbench;
  return `${testbench}\n\n// Added by HDL EDA Studio: this testbench had no $dumpfile.\nmodule __hdl_eda_studio_dump;\n  initial begin\n    $dumpfile("dump.vcd");\n    $dumpvars(0);\n  end\nendmodule\n`;
}

// ---------------------------------------------------------------------------
// Browser engine (WebAssembly)

class BrowserEngine {
  constructor() {
    this.id = 'browser';
    this.label = 'Browser';
    this.tool = 'Icarus Verilog 14 (WebAssembly)';
    this.langs = ['verilog'];
    this.worker = null;
    this.ready = false;
    this.seq = 0;
    this.onProgress = () => {};
  }
  async available(lang) { return lang === 'verilog' && typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined'; }
  spawn() {
    this.worker = new Worker(new URL('./wasm-iverilog.worker.js', import.meta.url), { type: 'module' });
    this.worker.addEventListener('message', (e) => {
      if (e.data.type === 'progress') this.onProgress(e.data.loaded, e.data.total);
      if (e.data.type === 'ready') this.ready = true;
    });
  }
  warm() {
    if (!this.worker) this.spawn();
    this.worker.postMessage({ type: 'warm' });
  }
  simulate({ files, compile, onStage = () => {} }) {
    if (!this.worker) this.spawn();
    const id = ++this.seq;
    const worker = this.worker;
    const t0 = performance.now();
    return new Promise((resolve) => {
      let watchdog = null;
      const done = (r) => {
        clearTimeout(watchdog);
        worker.removeEventListener('message', onMsg);
        resolve({ ...r, engine: this.id, executionTimeMs: r.executionTimeMs ?? Math.round(performance.now() - t0) });
      };
      const onMsg = (e) => {
        const m = e.data;
        if (m.id !== id) return;
        if (m.type === 'stage') {
          onStage(m.stage);
          // The download does not count against the run's time limit.
          if (m.stage === 'preprocess' && !watchdog) {
            watchdog = setTimeout(() => {
              worker.terminate();
              this.worker = null;
              this.ready = false;
              done({ success: false, stage: 'timeout', stdout: '', stderr: `Stopped after ${RUN_TIMEOUT_MS / 1000} s: the simulation did not reach $finish. Check for a missing $finish or a clock that never stops.`, hasVcd: false, vcdContent: null, diagnostics: [] });
            }, RUN_TIMEOUT_MS);
          }
        }
        if (m.type === 'result') { this.ready = true; done(m.result); }
        if (m.type === 'error') done({ success: false, stage: 'engine', stdout: '', stderr: m.message, hasVcd: false, vcdContent: null, diagnostics: [] });
      };
      worker.addEventListener('message', onMsg);
      worker.postMessage({ type: 'run', id, files, compile, generation: '2012' });
    });
  }
}

// ---------------------------------------------------------------------------
// Server engine (same origin or a configured public server)

class ServerEngine {
  constructor(baseUrl, label) {
    this.id = 'server';
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.label = label;
    this.langs = [];
    this.health = null;
    this.tool = '';
  }
  url(p) { return `${this.baseUrl}/${p}`; }
  async probe(timeoutMs = 2500) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeoutMs);
      const r = await fetch(this.url('api/health'), { signal: ctl.signal });
      clearTimeout(t);
      if (!r.ok) return false;
      const h = await r.json();
      if (!h || !h.ok) return false;
      this.health = h;
      this.langs = [h.tools.iverilog && 'verilog', h.tools.ghdl && 'vhdl'].filter(Boolean);
      this.tool = [h.tools.iverilog && `Icarus ${h.tools.iverilog}`, h.tools.ghdl && `GHDL ${h.tools.ghdl}`].filter(Boolean).join(', ');
      return true;
    } catch (_) { return false; }
  }
  async available(lang) {
    if (this.lazy && !this.health) {
      // A stopped cloud machine needs seconds to boot. A failure is retried on the next call.
      this.probing = this.probing || this.probe(20000).finally(() => { this.probing = null; });
      await this.probing;
    }
    return this.langs.includes(lang);
  }
  get local() { return this.health && this.health.mode === 'local'; }
  async simulate({ lang, files, design, testbench, compile, targetDir }) {
    const r = await fetch(this.url('api/simulate'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang, files, compile, designFileName: design, testbenchFileName: testbench, targetDir: this.local ? targetDir : undefined })
    });
    const j = await r.json().catch(() => ({ success: false, stage: 'server', stderr: `Server answered ${r.status}` }));
    return { ...j, diagnostics: parseDiagnostics(j.stderr), engine: this.id };
  }
  // Local-mode extras
  async loadFolder(dirPath) {
    const r = await fetch(this.url(`api/project/load?path=${encodeURIComponent(dirPath)}`));
    return r.json();
  }
  async saveFolder(dirPath, files) {
    const r = await fetch(this.url('api/project/save'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dirPath, files }) });
    return r.json();
  }
  async openGtkwave(targetDir, vcdFile) {
    const r = await fetch(this.url('api/open-gtkwave'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetDir, vcdFile }) });
    return r.json();
  }
}

// ---------------------------------------------------------------------------
// Desktop engine (Tauri)

class DesktopEngine {
  constructor() {
    this.id = 'desktop';
    this.label = 'Desktop';
    this.langs = [];
    this.tool = '';
  }
  invoke(cmd, args) { return window.__TAURI__.core.invoke(cmd, args); }
  async probe() {
    try {
      const s = await this.invoke('check_tools');
      this.langs = [s.iverilog_installed && s.vvp_installed && 'verilog', s.ghdl_installed && 'vhdl'].filter(Boolean);
      this.gtkwave = Boolean(s.gtkwave_installed);
      this.tool = [s.iverilog_installed && 'Icarus (native)', s.ghdl_installed && 'GHDL (native)'].filter(Boolean).join(', ');
      return true;
    } catch (_) { return false; }
  }
  async available(lang) { return this.langs.includes(lang); }
  async simulate({ lang, files, design, testbench, compile, targetDir }) {
    const byName = Object.fromEntries(files.map((f) => [f.name, f.content]));
    const r = await this.invoke('run_simulation', {
      design: byName[design], testbench: byName[testbench], targetDir, lang,
      designFileName: design, testbenchFileName: testbench,
      compile, helpers: files.filter((f) => f.name !== design && f.name !== testbench)
    });
    const stderr = r.stderr || r.error || '';
    return {
      success: r.success, stage: r.stage, stdout: r.stdout || '', stderr,
      vcdContent: r.vcd_content || r.vcdContent || null, hasVcd: Boolean(r.has_vcd || r.hasVcd),
      executionTimeMs: r.execution_time_ms || r.executionTimeMs || 0,
      diagnostics: parseDiagnostics(stderr), engine: this.id
    };
  }
  async loadFolder(dirPath) { return this.invoke('load_project', { dirPath, lang: 'verilog', designFile: null, testbenchFile: null }); }
  async selectFolder() { try { return await this.invoke('select_folder'); } catch (_) { return null; } }
  async openGtkwave(targetDir) {
    try { return { success: true, message: await this.invoke('launch_gtkwave', { targetDir }) }; }
    catch (err) { return { success: false, error: String(err) }; }
  }
}

// ---------------------------------------------------------------------------
// Registry

export class Engines {
  constructor() {
    this.browser = new BrowserEngine();
    this.desktop = null;
    this.server = null;
    this.settings = loadSettings();
  }

  async init() {
    if (isTauri()) {
      const d = new DesktopEngine();
      if (await d.probe()) this.desktop = d;
    }
    await this.connectServer();
  }

  // Same origin first (npm start), then the server set in Settings or ?server=.
  async connectServer() {
    this.server = null;
    const fromQuery = new URLSearchParams(location.search).get('server');
    // A server set in Settings wins; else the site's default (<meta name="hdl-default-server">).
    const meta = document.querySelector('meta[name="hdl-default-server"]');
    const configured = fromQuery || this.settings.serverUrl || (meta && meta.content) || '';
    if (!isTauri() && location.protocol.startsWith('http')) {
      const same = new ServerEngine(new URL('./', location.href).href, 'Local server');
      if (await same.probe()) { this.server = same; return; }
    }
    if (configured) {
      const remote = new ServerEngine(configured.endsWith('/') ? configured : `${configured}/`, 'Server');
      // Not contacted yet: available() does that, so Verilog-only visits never wake a sleeping server.
      remote.lazy = true;
      this.server = remote;
    }
  }

  /** The engine that will run `lang`, or null with a reason. */
  async pick(lang) {
    const pref = this.settings.engine;
    const order = pref === 'browser' ? [this.browser, this.desktop, this.server]
      : pref === 'server' ? [this.server, this.desktop, this.browser]
      // Automatic: native tools on this computer first, then the browser, and a remote
      // server only for what the browser cannot run (VHDL), so code stays local by default.
      : [this.desktop, this.server && this.server.local ? this.server : null, this.browser, this.server];
    for (const e of order) if (e && await e.available(lang)) return e;
    return null;
  }

  /** The engine that can read and write folders on disk, if any. */
  get disk() {
    if (this.desktop) return this.desktop;
    if (this.server && this.server.local) return this.server;
    return null;
  }
}
