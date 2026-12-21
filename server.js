// HDL EDA Studio server.
//
// Two modes:
//   local  (default)      Serves the IDE on 127.0.0.1 and lets it open, save and simulate
//                         folders on this machine, and launch GTKWave.
//   public (PUBLIC_MODE=1) A simulation service for the hosted site: only /api/health and
//                         /api/simulate. No disk paths are read or written outside a
//                         per-request temporary folder, and requests are rate limited.
//
// Tools are run with execFile and argument arrays, never through a shell.

const express = require('express');
const cors = require('cors');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { buildCatalogue, readFolder, HDL_FILE, DATA_FILE, MAX_FILE_BYTES } = require('./lib/examples');

const PUBLIC_MODE = process.env.PUBLIC_MODE === '1';
const PORT = Number(process.env.PORT) || 4500;
const HOST = process.env.HOST || (PUBLIC_MODE ? '0.0.0.0' : '127.0.0.1');
const COMPILE_TIMEOUT_MS = 15000;
const RUN_TIMEOUT_MS = 10000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const MAX_FILES = 32;

// Local installs of GHDL live in ~/.local/ghdl/bin.
const HOME_DIR = process.env.HOME || process.env.USERPROFILE || '';
if (HOME_DIR) {
  process.env.PATH = [path.join(HOME_DIR, '.local/ghdl/bin'), path.join(HOME_DIR, '.local/bin'), process.env.PATH || ''].join(path.delimiter);
}

const app = express();
app.disable('x-powered-by');

// CORS: the hosted site calls a public server from another origin (GitHub Pages).
// ALLOWED_ORIGINS="https://punitr2007.github.io,http://localhost:4500"
const allowed = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
app.use(cors({
  origin(origin, cb) {
    if (!origin) return cb(null, true); // same-origin and non-browser clients
    if (allowed.includes(origin)) return cb(null, true);
    if (!PUBLIC_MODE && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return cb(null, true);
    return cb(null, false);
  }
}));
app.use(express.json({ limit: '1mb' }));

// ---------------------------------------------------------------------------
// Helpers

const run = (bin, args, opts) => new Promise((resolve) => {
  execFile(bin, args, { maxBuffer: MAX_OUTPUT_BYTES, ...opts }, (err, stdout, stderr) => {
    resolve({
      code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
      killed: Boolean(err && err.killed),
      missing: Boolean(err && err.code === 'ENOENT'),
      stdout: String(stdout || ''),
      stderr: String(stderr || '')
    });
  });
});

const SAFE_NAME = /^[A-Za-z0-9_.-]{1,96}$/;
const SAFE_ENTITY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const SAFE_TIME = /^\d{1,7}(fs|ps|ns|us|ms)$/;

function cleanFiles(list) {
  if (!Array.isArray(list)) throw new Error('files must be a list');
  if (list.length > MAX_FILES) throw new Error(`At most ${MAX_FILES} files per run`);
  return list.map((f) => {
    const name = path.basename(String(f && f.name || ''));
    if (!SAFE_NAME.test(name) || name.startsWith('.')) throw new Error(`Bad file name: ${name || '(empty)'}`);
    if (!HDL_FILE.test(name) && !DATA_FILE.test(name)) throw new Error(`Not an HDL or data file: ${name}`);
    const content = String(f.content ?? '');
    if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new Error(`${name} is larger than ${MAX_FILE_BYTES / 1024} KB`);
    return { name, content };
  });
}

function dumpFileOf(text) {
  const m = String(text).match(/\$dumpfile\s*\(\s*"([^"]+)"\s*\)/);
  return m ? path.basename(m[1]) : 'dump.vcd';
}

function readVcd(dir, preferred) {
  const p = path.join(dir, preferred);
  if (fs.existsSync(p)) return { name: preferred, content: fs.readFileSync(p, 'utf8') };
  const any = fs.readdirSync(dir).find((n) => n.endsWith('.vcd'));
  return any ? { name: any, content: fs.readFileSync(path.join(dir, any), 'utf8') } : null;
}

// Display a path relative to this project when it is inside it.
function displayPath(p) {
  const rel = path.relative(__dirname, p);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : p;
}

function resolveLocalDir(p) {
  const raw = String(p || '').trim() || 'workspace/01_basic_gates';
  return path.isAbsolute(raw) ? raw : path.resolve(__dirname, raw);
}

// Small fixed-window rate limiter per client IP (public mode only).
const hits = new Map();
function rateLimit(req, res, next) {
  if (!PUBLIC_MODE) return next();
  const now = Date.now();
  // Behind Fly's proxy req.ip is the proxy; Fly sets this header itself, so clients cannot forge it there.
  const key = (process.env.FLY_APP_NAME && req.get('Fly-Client-IP')) || req.ip;
  const entry = hits.get(key) || { start: now, n: 0 };
  if (now - entry.start > 60000) { entry.start = now; entry.n = 0; }
  entry.n += 1;
  hits.set(key, entry);
  if (entry.n > 30) return res.status(429).json({ success: false, stage: 'rate-limit', stderr: 'Too many runs. Wait a minute and try again.' });
  next();
}
setInterval(() => { const t = Date.now(); for (const [k, v] of hits) if (t - v.start > 120000) hits.delete(k); }, 60000).unref();

function localOnly(req, res, next) {
  if (PUBLIC_MODE) return res.status(403).json({ success: false, error: 'Not available on the public server.' });
  next();
}

// ---------------------------------------------------------------------------
// Simulation

async function simulateVerilog(dir, compile) {
  const t0 = Date.now();
  const c = await run('iverilog', ['-g2012', '-I', dir, '-o', path.join(dir, 'simv'), ...compile.map((n) => path.join(dir, n))], { cwd: dir, timeout: COMPILE_TIMEOUT_MS });
  if (c.missing) return { success: false, stage: 'setup', stdout: '', stderr: 'iverilog is not installed on this server.' };
  if (c.code !== 0) return { success: false, stage: 'compile', stdout: c.stdout, stderr: c.stderr || 'Compilation failed.', compileMs: Date.now() - t0 };
  const s = await run('vvp', ['-n', 'simv'], { cwd: dir, timeout: RUN_TIMEOUT_MS });
  const stderr = [c.stderr, s.stderr, s.killed ? `Stopped after ${RUN_TIMEOUT_MS / 1000} s: the simulation did not reach $finish.` : ''].filter(Boolean).join('\n');
  return { success: s.code === 0 && !s.killed, stage: s.killed ? 'timeout' : 'simulation', stdout: s.stdout, stderr };
}

async function simulateVhdl(dir, compile, testbench, stopTime) {
  const tb = fs.readFileSync(path.join(dir, testbench), 'utf8');
  const m = tb.match(/\bentity\s+([A-Za-z][A-Za-z0-9_]*)\s+is\b/i);
  const top = m ? m[1] : 'testbench';
  if (!SAFE_ENTITY.test(top)) return { success: false, stage: 'setup', stdout: '', stderr: `Unusable top entity name: ${top}` };
  const std = '--std=08';
  const work = `--workdir=${dir}`;
  const a = await run('ghdl', ['-a', std, work, ...compile.map((n) => path.join(dir, n))], { cwd: dir, timeout: COMPILE_TIMEOUT_MS });
  if (a.missing) return { success: false, stage: 'setup', stdout: '', stderr: 'GHDL is not installed on this server.' };
  if (a.code !== 0) return { success: false, stage: 'compile', stdout: a.stdout, stderr: a.stderr || 'Analysis failed.' };
  const e = await run('ghdl', ['-e', std, work, top], { cwd: dir, timeout: COMPILE_TIMEOUT_MS });
  if (e.code !== 0) return { success: false, stage: 'elaborate', stdout: e.stdout, stderr: e.stderr || 'Elaboration failed.' };
  const r = await run('ghdl', ['-r', std, work, top, `--vcd=${path.join(dir, 'dump.vcd')}`, `--stop-time=${stopTime}`], { cwd: dir, timeout: RUN_TIMEOUT_MS });
  const stderr = [a.stderr, e.stderr, r.stderr, r.killed ? `Stopped after ${RUN_TIMEOUT_MS / 1000} s.` : ''].filter(Boolean).join('\n');
  // GHDL exits non-zero when --stop-time ends a run that still has events; the VCD is still valid.
  const vcdWritten = fs.existsSync(path.join(dir, 'dump.vcd'));
  return { success: !r.killed && (r.code === 0 || vcdWritten), stage: r.killed ? 'timeout' : 'simulation', stdout: r.stdout, stderr, vcdName: 'dump.vcd' };
}

app.post('/api/simulate', rateLimit, async (req, res) => {
  const t0 = Date.now();
  let tmp = null;
  try {
    const body = req.body || {};
    const lang = body.lang === 'vhdl' ? 'vhdl' : 'verilog';
    const files = cleanFiles(body.files || [
      { name: body.designFileName || (lang === 'vhdl' ? 'design.vhd' : 'design.sv'), content: body.design },
      { name: body.testbenchFileName || (lang === 'vhdl' ? 'testbench.vhd' : 'testbench.sv'), content: body.testbench }
    ]);
    const design = path.basename(String(body.designFileName || ''));
    const testbench = path.basename(String(body.testbenchFileName || ''));
    if (!files.some((f) => f.name === design) || !files.some((f) => f.name === testbench)) {
      return res.status(400).json({ success: false, stage: 'request', stderr: 'designFileName and testbenchFileName must name files in the request.' });
    }
    // Files to compile, dependencies first. Only names from this request (already checked) are used.
    const compile = Array.isArray(body.compile) ? body.compile : [design, testbench];
    if (!compile.length || !compile.every((n) => files.some((f) => f.name === n))) {
      return res.status(400).json({ success: false, stage: 'request', stderr: 'compile must name files in the request.' });
    }
    const stopTime = SAFE_TIME.test(String(body.stopTime || '')) ? body.stopTime : '1000ns';

    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hdl-run-'));
    for (const f of files) fs.writeFileSync(path.join(tmp, f.name), f.content, 'utf8');

    const result = lang === 'vhdl'
      ? await simulateVhdl(tmp, compile, testbench, stopTime)
      : await simulateVerilog(tmp, compile);

    const tbText = files.find((f) => f.name === testbench).content;
    const vcd = result.stage === 'compile' || result.stage === 'setup' ? null : readVcd(tmp, result.vcdName || dumpFileOf(tbText));

    // Local mode: keep a copy of the waveform next to the sources, for GTKWave.
    if (!PUBLIC_MODE && vcd && body.targetDir) {
      const target = resolveLocalDir(body.targetDir);
      if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
        try { fs.writeFileSync(path.join(target, vcd.name), vcd.content); } catch (_) { /* read-only folder: skip */ }
      }
    }

    // Tools print the temporary folder in their messages; show file names only.
    const strip = (t) => String(t || '').split(tmp + path.sep).join('');
    res.json({
      success: result.success,
      stage: result.stage,
      stdout: strip(result.stdout),
      stderr: strip(result.stderr),
      vcdContent: vcd ? vcd.content : null,
      vcdFile: vcd ? vcd.name : null,
      hasVcd: Boolean(vcd),
      executionTimeMs: Date.now() - t0
    });
  } catch (err) {
    res.status(400).json({ success: false, stage: 'request', stdout: '', stderr: err.message, executionTimeMs: Date.now() - t0 });
  } finally {
    if (tmp) fs.rm(tmp, { recursive: true, force: true }, () => {});
  }
});

// ---------------------------------------------------------------------------
// Health: which tools this server has

let toolCache = null;
async function toolVersions() {
  if (toolCache) return toolCache;
  const iv = await run('iverilog', ['-V'], { timeout: 5000 });
  const gh = await run('ghdl', ['--version'], { timeout: 5000 });
  const first = (s) => s.split('\n')[0].trim();
  toolCache = {
    iverilog: iv.missing ? null : (first(iv.stdout + iv.stderr).match(/version\s+([^\s]+)/i) || [, 'unknown'])[1],
    ghdl: gh.missing ? null : (first(gh.stdout).match(/GHDL\s+([^\s]+)/i) || [, 'unknown'])[1]
  };
  return toolCache;
}

app.get('/api/health', async (req, res) => {
  res.json({ ok: true, mode: PUBLIC_MODE ? 'public' : 'local', tools: await toolVersions() });
});

// ---------------------------------------------------------------------------
// Local-only: examples, folders on disk, GTKWave

app.get('/examples/index.json', localOnly, (req, res) => {
  res.json(buildCatalogue(__dirname));
});

app.get('/api/project/load', localOnly, (req, res) => {
  const dir = resolveLocalDir(req.query.path);
  try {
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      return res.status(404).json({ success: false, error: `Folder not found: ${displayPath(dir)}` });
    }
    const files = readFolder(dir);
    res.json({ success: true, dirPath: displayPath(dir), files });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/project/save', localOnly, (req, res) => {
  try {
    const dir = resolveLocalDir(req.body && req.body.dirPath);
    const files = cleanFiles(req.body && req.body.files);
    fs.mkdirSync(dir, { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(dir, f.name), f.content, 'utf8');
    res.json({ success: true, message: `Saved ${files.map((f) => f.name).join(', ')} to ${displayPath(dir)}` });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

app.post('/api/open-gtkwave', localOnly, (req, res) => {
  const dir = resolveLocalDir(req.body && req.body.targetDir);
  const name = path.basename(String((req.body && req.body.vcdFile) || 'dump.vcd'));
  const vcd = path.join(dir, name);
  if (!fs.existsSync(vcd)) return res.status(404).json({ success: false, error: `No ${name} in ${displayPath(dir)}. Run the simulation first.` });
  const tryLaunch = (bins) => {
    if (!bins.length) return res.status(500).json({ success: false, error: 'GTKWave is not installed.' });
    const child = spawn(bins[0], [vcd], { detached: true, stdio: 'ignore' });
    child.on('error', () => tryLaunch(bins.slice(1)));
    child.on('spawn', () => { child.unref(); res.json({ success: true, message: `GTKWave opened ${name}` }); });
  };
  tryLaunch(['gtkwave', 'gtkwave_light']);
});

// ---------------------------------------------------------------------------

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

if (require.main === module) {
  app.listen(PORT, HOST, () => {
    console.log(`HDL EDA Studio (${PUBLIC_MODE ? 'public' : 'local'} mode) on http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
  });
}

module.exports = app;
