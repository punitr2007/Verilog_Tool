// Builds the example catalogue from workspace/: one entry per folder, with the HDL
// files inlined. Used by server.js (served live at /examples/index.json) and by
// scripts/build-examples.mjs (written to public/examples/index.json for GitHub Pages).
//
// Only folders tracked by git are listed when git is available, so private, untracked
// work in workspace/ (for example practice_exps/) is never published.

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const HDL_FILE = /\.(v|sv|vh|svh|vhd|vhdl)$/i;
const DATA_FILE = /\.(mem|hex|txt|dat)$/i;
const MAX_FILE_BYTES = 256 * 1024;

// Titles for the lab experiments (DCS lab, 2026) and the starter examples.
const TITLES = {
  exp01_adders: 'Half and full adder',
  exp02_subtractors: 'Half and full subtractor',
  exp03_comparator_2bit: '2-bit comparator',
  exp04_bin_to_gray: 'Binary to Gray code',
  exp05_gray_to_bin: 'Gray code to binary',
  exp06_decoder_2to4: '2-to-4 decoder',
  exp07_decoder_3to8: '3-to-8 decoder',
  exp08_mux_8to1: '8-to-1 multiplexer',
  exp09_jk_flipflop: 'J-K flip-flop',
  exp10_siso_shift_reg: '4-bit SISO shift register',
  exp11_counters_4bit_decimal: 'Binary and BCD counters',
  exp12_mod12_counter: 'MOD-12 up-counter',
  '01_basic_gates': 'Basic logic gates',
  '02_and_gate': 'AND gate',
  '03_half_adder': 'Half adder',
  '04_counter_4bit': '4-bit counter',
  '05_vhdl_logic_gates': 'Logic gates (VHDL)',
  '07_sv_svpwm': 'Space-vector PWM',
  '08_sv_deadtime_pwm': 'Dead-time PWM driver'
};

function trackedFolders(workspaceDir) {
  try {
    const out = execFileSync('git', ['ls-files', '--', '.'], { cwd: workspaceDir, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
    const dirs = new Set();
    for (const line of out.split('\n')) {
      const first = line.split('/')[0];
      if (line.includes('/') && first) dirs.add(first);
    }
    if (dirs.size) return [...dirs];
  } catch (_) { /* not a git checkout: fall back to every folder */ }
  return fs.readdirSync(workspaceDir).filter((d) => fs.statSync(path.join(workspaceDir, d)).isDirectory());
}

function langOf(names) {
  const vhdl = names.filter((n) => /\.(vhd|vhdl)$/i.test(n)).length;
  const verilog = names.filter((n) => /\.(v|sv)$/i.test(n)).length;
  if (vhdl && !verilog) return 'vhdl';
  if (verilog) return 'verilog';
  return null;
}

/** Read the HDL (and small data) files of one folder. */
function readFolder(abs) {
  const files = [];
  for (const name of fs.readdirSync(abs).sort()) {
    const p = path.join(abs, name);
    let st;
    try { st = fs.statSync(p); } catch (_) { continue; }
    if (!st.isFile() || st.size > MAX_FILE_BYTES) continue;
    if (!HDL_FILE.test(name) && !DATA_FILE.test(name)) continue;
    files.push({ name, content: fs.readFileSync(p, 'utf8') });
  }
  return files;
}

/** The catalogue: [{ id, title, group: 'lab' | 'starter', lang, path, files }] */
function buildCatalogue(rootDir) {
  const workspaceDir = path.join(rootDir, 'workspace');
  if (!fs.existsSync(workspaceDir)) return [];
  const out = [];
  for (const id of trackedFolders(workspaceDir).sort()) {
    const abs = path.join(workspaceDir, id);
    if (!fs.existsSync(abs)) continue;
    const files = readFolder(abs);
    const lang = langOf(files.map((f) => f.name));
    if (!lang) continue;
    out.push({
      id,
      title: TITLES[id] || id.replace(/^\d+_|^exp\d+_/, '').replace(/_/g, ' '),
      group: /^exp\d+/.test(id) ? 'lab' : 'starter',
      lang,
      path: `workspace/${id}`,
      files
    });
  }
  return out;
}

module.exports = { buildCatalogue, readFolder, HDL_FILE, DATA_FILE, MAX_FILE_BYTES };
