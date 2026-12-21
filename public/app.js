// HDL EDA Studio: the IDE shell.
//
// A "project" is one folder: its files, which file is the design under test and which is
// the testbench. Projects come from the example catalogue (examples/index.json), from a
// folder on disk (local server or desktop app) or from files picked in the browser.
// Edits are kept per project in this browser until saved, so nothing is lost on reload.

import { Engines, ensureDump, isTauri, loadSettings, saveSettings } from './engines/engines.js';
import { classify, designFor, langOf, isTestbench } from './engines/pairs.js';

const $ = (id) => document.getElementById(id);
const MONACO_BASE = 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.45.0/min/';
const LAST_PROJECT_KEY = 'hdl-eda-studio.last';
const THEME_KEY = 'hdl-eda-studio.theme';
const DRAFT_PREFIX = 'hdl-eda-studio.draft.';
const DEFAULT_PROJECT = 'exp04_bin_to_gray';

const state = {
  catalogue: [],
  project: null,        // { id, title, source, diskPath, lang, files: Map(name -> {original, content}), design, testbench }
  result: null,         // last simulation result
  running: false,
  tab: 'waveform',
  logTimes: [],         // [{ el, t }] output lines with a simulation time, in display units
  editorsReady: null
};

const engines = new Engines();
let designEditor = null;
let testbenchEditor = null;
let waveform = null;
let schematic = null;

// ---------------------------------------------------------------------------
// Boot

document.addEventListener('DOMContentLoaded', async () => {
  waveform = new WaveformEngine($('waveform-viewport'), $('signal-list'), $('timeline-header'));
  waveform.onCursorChange = highlightLogAtCursor;
  schematic = new RTLSchematicEngine('schematic-container');
  forwardSignalListWheel();

  bindShell();
  bindResults();
  bindDialogs();
  bindKeys();
  syncThemeButton();

  state.editorsReady = initMonaco();
  setFinding('Checking which engines are available…', 'busy');

  const [catalogue] = await Promise.all([loadCatalogue(), engines.init()]);
  state.catalogue = catalogue;
  renderCatalogue();
  engines.browser.onProgress = onDownloadProgress;

  await state.editorsReady.catch(() => null);
  const last = safeGet(LAST_PROJECT_KEY);
  const start = state.catalogue.find((e) => e.id === last) || state.catalogue.find((e) => e.id === DEFAULT_PROJECT) || state.catalogue[0];
  if (start) openExample(start, { run: true });
  else setFinding('No examples found. Open a folder to start.', null);
});

function safeGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
function safeSet(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* storage full or blocked */ } }
function safeDel(k) { try { localStorage.removeItem(k); } catch (_) { /* ignore */ } }

async function loadCatalogue() {
  try {
    const r = await fetch('examples/index.json', { cache: 'no-cache' });
    if (!r.ok) throw new Error(String(r.status));
    return await r.json();
  } catch (_) {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Monaco

function initMonaco() {
  return new Promise((resolve, reject) => {
    if (typeof require === 'undefined') { reject(new Error('Monaco loader missing')); return; }
    window.MonacoEnvironment = {
      getWorkerUrl: () => `data:text/javascript;charset=utf-8,${encodeURIComponent(
        `self.MonacoEnvironment={baseUrl:'${MONACO_BASE}'};importScripts('${MONACO_BASE}vs/base/worker/workerMain.js');`)}`
    };
    require.config({ paths: { vs: `${MONACO_BASE}vs` } });
    require(['vs/editor/editor.main'], () => {
      registerVhdl();
      defineMonacoThemes();
      const options = {
        theme: monacoThemeName(),
        fontFamily: '"IBM Plex Mono", ui-monospace, Menlo, monospace',
        fontSize: 13,
        lineHeight: 20,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        automaticLayout: true,
        tabSize: 4,
        renderLineHighlight: 'line',
        padding: { top: 8, bottom: 8 },
        overviewRulerLanes: 1,
        scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10 }
      };
      designEditor = monaco.editor.create($('design-editor'), options);
      testbenchEditor = monaco.editor.create($('testbench-editor'), options);
      for (const ed of [designEditor, testbenchEditor]) {
        ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, runSimulation);
        ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, saveProject);
        ed.onDidChangeModelContent(() => onEdit(ed));
      }
      resolve();
    }, (err) => {
      setFinding('The code editor could not load (it comes from a CDN). Check the network connection and reload.', 'error');
      reject(err);
    });
  });
}

function registerVhdl() {
  if (monaco.languages.getLanguages().some((l) => l.id === 'vhdl')) return;
  monaco.languages.register({ id: 'vhdl', extensions: ['.vhd', '.vhdl'] });
  monaco.languages.setMonarchTokensProvider('vhdl', {
    ignoreCase: true,
    keywords: ['library', 'use', 'entity', 'is', 'port', 'generic', 'end', 'architecture', 'of', 'begin', 'signal', 'variable', 'constant',
      'process', 'if', 'then', 'else', 'elsif', 'case', 'when', 'others', 'for', 'loop', 'while', 'wait', 'until', 'on', 'map', 'component',
      'in', 'out', 'inout', 'buffer', 'type', 'subtype', 'array', 'range', 'to', 'downto', 'and', 'or', 'not', 'xor', 'nand', 'nor', 'xnor',
      'function', 'procedure', 'return', 'package', 'body', 'all', 'report', 'severity', 'assert', 'after', 'generate', 'rising_edge', 'falling_edge'],
    typeKeywords: ['std_logic', 'std_logic_vector', 'std_ulogic', 'integer', 'natural', 'positive', 'boolean', 'bit', 'bit_vector', 'unsigned', 'signed', 'time', 'real', 'string'],
    tokenizer: {
      root: [
        [/--.*$/, 'comment'],
        [/"[^"]*"/, 'string'],
        [/'[01XZUWLH-]'/, 'number'],
        [/\b\d+(\.\d+)?\b/, 'number'],
        [/[a-zA-Z_]\w*/, { cases: { '@typeKeywords': 'type', '@keywords': 'keyword', '@default': 'identifier' } }],
        [/[<>=:/*+&|-]+/, 'operator']
      ]
    }
  });
}

function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
const hex = (c) => c.replace('#', '');

function defineMonacoThemes() {
  // Built from the page tokens, so the editors sit on the sheet without a seam.
  const dark = document.documentElement.dataset.theme === 'dark';
  const name = monacoThemeName();
  const sheet = cssVar('--sheet');
  monaco.editor.defineTheme(name, {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: dark ? [
      { token: 'keyword', foreground: '8fb8ee' },
      { token: 'type', foreground: '8fb8ee' },
      { token: 'number', foreground: 'd9a441' },
      { token: 'string', foreground: 'a8d4b4' },
      { token: 'comment', foreground: '7d7f85', fontStyle: 'italic' },
      { token: 'operator', foreground: 'c9c9cc' }
    ] : [
      { token: 'keyword', foreground: '1d5fa8' },
      { token: 'type', foreground: '1d5fa8' },
      { token: 'number', foreground: '92400e' },
      { token: 'string', foreground: '1e7b4f' },
      { token: 'comment', foreground: '6b6e70', fontStyle: 'italic' },
      { token: 'operator', foreground: '3a3c3f' }
    ],
    colors: {
      'editor.background': sheet,
      'editor.foreground': cssVar('--text'),
      'editorLineNumber.foreground': cssVar('--faint'),
      'editorLineNumber.activeForeground': cssVar('--text'),
      'editor.lineHighlightBackground': cssVar('--raised'),
      'editor.lineHighlightBorder': '#00000000',
      'editorIndentGuide.background1': cssVar('--rule'),
      'editorGutter.background': sheet,
      'editorCursor.foreground': cssVar('--text'),
      'editor.selectionBackground': dark ? '#2e4a3c' : '#cfe7d9',
      'editorWidget.background': sheet,
      'editorWidget.border': cssVar('--border'),
      'scrollbarSlider.background': dark ? '#ffffff18' : '#13141618'
    }
  });
}
const monacoThemeName = () => `hdl-${document.documentElement.dataset.theme}`;

// ---------------------------------------------------------------------------
// Theme

function setTheme(mode) {
  // mode: 'light' | 'dark' | 'system'
  if (mode === 'system') safeDel(THEME_KEY); else safeSet(THEME_KEY, mode);
  const sys = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  document.documentElement.dataset.theme = mode === 'system' ? sys : mode;
  if (window.monaco) { defineMonacoThemes(); monaco.editor.setTheme(monacoThemeName()); }
  waveform.applyTheme();
  waveform.render();
  schematic.applyTheme();
  syncThemeButton();
}

function syncThemeButton() {
  const dark = document.documentElement.dataset.theme === 'dark';
  $('theme-label').textContent = dark ? 'Light theme' : 'Dark theme';
  $('btn-theme').querySelector('use').setAttribute('href', dark ? '#i-sun' : '#i-moon');
}

// ---------------------------------------------------------------------------
// Catalogue and projects

function renderCatalogue() {
  const lab = state.catalogue.filter((e) => e.group === 'lab');
  const starter = state.catalogue.filter((e) => e.group !== 'lab');
  fillList($('lab-list'), lab);
  fillList($('starter-list'), starter);
  $('lab-count').textContent = lab.length || '';
  $('starter-count').textContent = starter.length || '';
}

function fillList(ul, entries) {
  ul.innerHTML = '';
  if (!entries.length) {
    const li = document.createElement('li');
    li.className = 'folder-path';
    li.textContent = 'None in this build.';
    ul.appendChild(li);
    return;
  }
  for (const e of entries) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.className = 'nav-item';
    b.dataset.id = e.id;
    b.title = e.path;
    b.innerHTML = '<span class="nav-title"></span>';
    b.querySelector('.nav-title').textContent = e.title;
    if (e.lang === 'vhdl') {
      const tag = document.createElement('span');
      tag.className = 'nav-lang';
      tag.textContent = 'VHDL';
      b.appendChild(tag);
    }
    b.addEventListener('click', () => { openExample(e, { run: true }); closeExplorerOnPhone(); });
    li.appendChild(b);
    ul.appendChild(li);
  }
}

function markCurrentInCatalogue() {
  document.querySelectorAll('.nav-item').forEach((b) => {
    b.setAttribute('aria-current', state.project && b.dataset.id === state.project.id ? 'true' : 'false');
  });
}

function openExample(entry, opts) {
  openProject({
    id: entry.id,
    title: entry.title,
    sub: entry.path,
    source: 'example',
    diskPath: engines.disk ? entry.path : null,
    files: entry.files
  }, opts);
}

/** files: [{ name, content }] */
function openProject({ id, title, sub, source, diskPath, files }, { run = false, design = null, testbench = null } = {}) {
  const map = new Map();
  for (const f of files) map.set(f.name, { original: f.content, content: f.content });

  // Restore unsaved edits from this browser.
  const draft = readDraft(id);
  for (const [name, content] of Object.entries(draft)) if (map.has(name)) map.get(name).content = content;

  const names = [...map.keys()];
  const lang = langOf(names.find((n) => langOf(n)) || '') || 'verilog';
  const { designs, testbenches } = classify(names, lang);
  const tb = testbench || testbenches[0] || null;
  const d = design || (tb && designFor(tb, designs)) || designs[0] || null;

  state.project = { id, title, sub, source, diskPath, lang, files: map, design: d, testbench: tb };
  state.result = null;
  safeSet(LAST_PROJECT_KEY, id);

  $('screen-title').textContent = title;
  $('screen-sub').textContent = sub || '';
  document.title = `${title} · HDL EDA Studio`;
  $('folder-path').textContent = diskPath || sub || id;
  renderFileList();
  markCurrentInCatalogue();
  showActiveFiles();
  resetResults();
  const opened = state.project;
  updateEngineChip().then(() => {
    if (state.project !== opened) return;
    if (!d || !tb) {
      setFinding(!tb ? 'This folder has no testbench. Name one *_tb.v, tb_*.v or testbench.sv.' : 'No design file found for this testbench.', 'error');
      return;
    }
    if (run) runSimulation();
    else setFinding('Not run yet. Press Run or Ctrl+Enter.', null);
  });
}

function renderFileList() {
  const ul = $('file-list');
  ul.innerHTML = '';
  const p = state.project;
  if (!p) return;
  const names = [...p.files.keys()].sort((a, b) => Number(isTestbench(a)) - Number(isTestbench(b)) || a.localeCompare(b));
  for (const name of names) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.className = 'file-item' + (name === p.design || name === p.testbench ? ' active' : '');
    const role = name === p.design ? 'Design' : name === p.testbench ? 'Testbench' : (langOf(name) ? '' : 'Data');
    b.innerHTML = '<span class="file-name"></span><span class="file-role"></span>';
    b.querySelector('.file-name').textContent = name;
    b.querySelector('.file-role').textContent = role;
    const f = p.files.get(name);
    if (f.content !== f.original) {
      const dot = document.createElement('span');
      dot.className = 'file-dot';
      dot.title = 'Edited';
      b.insertBefore(dot, b.querySelector('.file-role'));
    }
    if (langOf(name)) b.addEventListener('click', () => selectFile(name));
    else b.disabled = true;
    li.appendChild(b);
    ul.appendChild(li);
  }
}

function selectFile(name) {
  const p = state.project;
  const { designs, testbenches } = classify([...p.files.keys()], p.lang);
  if (isTestbench(name)) {
    p.testbench = name;
    p.design = designFor(name, designs) || p.design;
  } else {
    p.design = name;
    p.testbench = testbenches.find((t) => designFor(t, designs) === name) || p.testbench;
  }
  renderFileList();
  showActiveFiles();
  closeExplorerOnPhone();
}

let settingModels = false;
function showActiveFiles() {
  const p = state.project;
  $('design-filename').textContent = p.design || '–';
  $('testbench-filename').textContent = p.testbench || '–';
  if (!window.monaco || !designEditor) return;
  settingModels = true;
  designEditor.setModel(modelFor(p.design));
  testbenchEditor.setModel(modelFor(p.testbench));
  settingModels = false;
  updateDirtyMarks();
}

const models = new Map();
function modelFor(name) {
  const p = state.project;
  if (!name || !p.files.has(name)) return monaco.editor.createModel('', 'plaintext');
  const key = `${p.id}/${name}`;
  let m = models.get(key);
  const content = p.files.get(name).content;
  if (!m || m.isDisposed()) {
    m = monaco.editor.createModel(content, p.lang === 'vhdl' ? 'vhdl' : 'systemverilog', monaco.Uri.parse(`file:///${encodeURIComponent(p.id)}/${encodeURIComponent(name)}`));
    models.set(key, m);
  } else if (m.getValue() !== content) {
    m.setValue(content);
  }
  return m;
}

let draftTimer = null;
function onEdit(editor) {
  if (settingModels || !state.project) return;
  const name = editor === designEditor ? state.project.design : state.project.testbench;
  const f = state.project.files.get(name);
  if (!f) return;
  f.content = editor.getValue();
  updateDirtyMarks();
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => { writeDraft(); renderFileList(); }, 400);
}

function updateDirtyMarks() {
  const p = state.project;
  const dirty = (n) => n && p.files.get(n) && p.files.get(n).content !== p.files.get(n).original;
  $('design-dirty').hidden = !dirty(p.design);
  $('testbench-dirty').hidden = !dirty(p.testbench);
}

function readDraft(id) {
  try { return JSON.parse(safeGet(DRAFT_PREFIX + id) || '{}'); } catch (_) { return {}; }
}
function writeDraft() {
  const p = state.project;
  const changed = {};
  for (const [name, f] of p.files) if (f.content !== f.original) changed[name] = f.content;
  if (Object.keys(changed).length) safeSet(DRAFT_PREFIX + p.id, JSON.stringify(changed));
  else safeDel(DRAFT_PREFIX + p.id);
}

function revertProject() {
  const p = state.project;
  if (!p) return;
  const edited = [...p.files.values()].some((f) => f.content !== f.original);
  if (!edited) { setFinding('Nothing to revert: the files are as they were opened.', null); return; }
  if (!confirm(`Discard your edits to ${p.title} and go back to the original files?`)) return;
  for (const f of p.files.values()) f.content = f.original;
  safeDel(DRAFT_PREFIX + p.id);
  for (const [key, m] of models) if (key.startsWith(`${p.id}/`)) m.dispose();
  renderFileList();
  showActiveFiles();
  setFinding('Reverted to the original files.', null);
}

// ---------------------------------------------------------------------------
// Engines

async function updateEngineChip() {
  const p = state.project;
  const chip = $('engine-chip');
  const label = $('engine-label');
  if (!p) return null;
  if (p.lang === 'vhdl' && engines.server && engines.server.lazy && !engines.server.health) {
    setFinding('Connecting to the simulation server…', 'busy');
  }
  const engine = await engines.pick(p.lang);
  if (state.project !== p) return null; // another folder was opened while waiting
  const langName = p.lang === 'vhdl' ? 'VHDL' : 'Verilog';
  chip.classList.toggle('ok', Boolean(engine));
  chip.classList.toggle('none', !engine);
  if (!engine) {
    label.textContent = `${langName} · no engine`;
    chip.title = p.lang === 'vhdl'
      ? 'VHDL needs GHDL. Connect a simulation server in Settings, run the project locally with npm start, or use the desktop app.'
      : 'No engine can run Verilog here.';
  } else {
    const where = engine.id === 'browser' ? 'in browser' : engine.id === 'desktop' ? 'desktop' : (engine.local ? 'local server' : 'server');
    label.textContent = `${langName} · ${where}`;
    chip.title = engine.id === 'browser'
      ? `${engine.tool}. Runs on this computer; your code is not uploaded.`
      : `${engine.tool}${engine.id === 'server' && !engine.local ? `. Your files are sent to ${engine.baseUrl}.` : ''}`;
  }
  $('m-gtkwave').disabled = !(engines.disk && p.diskPath);
  return engine;
}

function onDownloadProgress(loaded, total) {
  if (!state.running) return;
  const mb = (n) => (n / 1048576).toFixed(1);
  const pct = total && loaded <= total ? loaded / total : null;
  setFinding(
    `Downloading Icarus Verilog for the browser, once: <b>${mb(loaded)}${pct !== null ? ` of ${mb(total)}` : ''} MB</b>` +
    (pct !== null ? `<span class="progress" aria-hidden="true"><span style="transform:scaleX(${pct.toFixed(3)})"></span></span>` : ''),
    'busy', true);
}

// ---------------------------------------------------------------------------
// Run

async function runSimulation() {
  const p = state.project;
  if (!p || state.running) return;
  if (!p.design || !p.testbench) { setFinding('Pick a design and a testbench in the explorer first.', 'error'); return; }

  const engine = await updateEngineChip();
  if (state.project !== p || state.running) return;
  if (!engine) {
    setFinding(
      p.lang === 'vhdl'
        ? engines.server && engines.server.lazy && !engines.server.health
          ? 'The simulation server that runs VHDL did not answer. Press Run to try again.'
          : 'VHDL needs GHDL, which does not run in the browser. Connect a simulation server, run this project locally with npm start, or use the desktop app.'
        : 'No engine can run Verilog here.',
      'error');
    setFindingActions([{ label: 'Settings', onClick: openSettings }]);
    return;
  }

  state.running = true;
  $('btn-run').disabled = true;
  $('run-label').textContent = 'Running';
  setFinding('Starting…', 'busy');

  const files = [...p.files.entries()].map(([name, f]) => ({
    name,
    content: name === p.testbench ? ensureDump(f.content, p.lang) : f.content
  }));
  const stageText = { preprocess: 'Preprocessing', compile: 'Compiling', simulate: 'Simulating' };

  let result;
  try {
    result = await engine.simulate({
      lang: p.lang,
      files,
      design: p.design,
      testbench: p.testbench,
      targetDir: p.diskPath,
      onStage: (s) => setFinding(`${stageText[s] || s}…`, 'busy')
    });
  } catch (err) {
    result = { success: false, stage: 'engine', stdout: '', stderr: String(err && err.message || err), diagnostics: [], hasVcd: false, engine: engine.id };
  }

  state.running = false;
  $('btn-run').disabled = false;
  $('run-label').textContent = 'Run';
  state.result = { ...result, engineLabel: engine.label, ranAt: new Date() };
  showResult(state.result);
}

function resetResults() {
  waveform.clear();
  $('wave-empty').hidden = false;
  $('wave-empty-text').textContent = 'Run the simulation (Ctrl+Enter) to see the waveform.';
  $('log-lines').innerHTML = '';
  $('log-hint').textContent = '';
  $('diag-list').innerHTML = '';
  $('console-count').hidden = true;
  state.logTimes = [];
  setMarkers([]);
  const p = state.project;
  if (p && p.design) schematic.render(p.files.get(p.design).content, p.lang);
}

function showResult(r) {
  const p = state.project;
  const diags = [...(r.diagnostics || [])].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const errors = diags.filter((d) => d.severity === 'error');
  const warnings = diags.filter((d) => d.severity === 'warning');

  // Console: what ran and everything it said
  const con = $('console-output');
  con.innerHTML = '';
  logLine(`${r.ranAt.toLocaleTimeString()}  ${p.title}: ${p.design} + ${p.testbench} on ${r.engineLabel}`, 'meta');
  if (r.stderr) for (const l of r.stderr.split('\n')) if (l.trim()) logLine(l, /warning/i.test(l) ? 'warn' : (r.success ? 'meta' : 'err'));
  if (r.stdout) for (const l of r.stdout.split('\n')) logLine(l);
  logLine(r.success ? `Finished in ${r.executionTimeMs} ms.` : `Stopped at ${r.stage}.`, r.success ? 'ok' : 'err');

  renderDiagnostics(diags);
  setMarkers(diags);
  $('console-count').textContent = String(errors.length + warnings.length);
  $('console-count').hidden = !(errors.length + warnings.length);

  if (p.design) schematic.render(p.files.get(p.design).content, p.lang);

  if (r.hasVcd && r.vcdContent) {
    waveform.parseVCD(r.vcdContent);
    $('wave-empty').hidden = waveform.signals.length > 0;
    $('wave-empty-text').textContent = 'The VCD has no signals. Check the $dumpvars call in the testbench.';
  } else {
    waveform.clear();
    $('wave-empty').hidden = false;
    $('wave-empty-text').textContent = r.success
      ? 'The run wrote no waveform. Add $dumpfile("dump.vcd"); $dumpvars(0, <testbench>); to the testbench.'
      : 'No waveform: the run stopped before simulating. See the error above.';
  }
  renderOutputLog(r.stdout || '');

  if (!r.success) {
    const first = errors[0];
    if (first) {
      setFinding(`<b>${errors.length} error${errors.length === 1 ? '' : 's'}</b> · ${escapeHtml(first.file)} line ${first.line}: ${escapeHtml(first.message)}`, 'error', true);
      setFindingActions([{ label: `Go to line ${first.line}`, onClick: () => goTo(first) }]);
    } else {
      const msg = (r.stderr || '').split('\n').find((l) => l.trim()) || `Stopped at ${r.stage}.`;
      setFinding(`<b>${r.stage === 'timeout' ? 'Timed out' : 'Failed'}</b> · ${escapeHtml(msg)}`, 'error', true);
      setFindingActions([{ label: 'Open console', onClick: () => activateTab('console') }]);
    }
    activateTab('console');
    if (document.querySelector('.app').dataset.view !== 'design') setView('results');
    return;
  }

  const sigs = waveform.signals.length;
  const span = waveform.signals.length ? `${waveform.formatTime(waveform.maxTime)} ${waveform.timeScale} simulated` : 'no waveform';
  setFinding(
    `Ran in <b>${r.executionTimeMs} ms</b> on ${escapeHtml(r.engineLabel.toLowerCase())} · ${sigs} signal${sigs === 1 ? '' : 's'} · ${span}` +
    (warnings.length ? ` · <b>${warnings.length} warning${warnings.length === 1 ? '' : 's'}</b>` : ''),
    'ok', true);
  setFindingActions(warnings.length ? [{ label: 'Show warnings', onClick: () => activateTab('console') }] : []);
  activateTab('waveform');
}

function logLine(text, kind = '') {
  const div = document.createElement('div');
  div.className = `ln ${kind}`;
  div.textContent = text;
  $('console-output').appendChild(div);
}

function renderDiagnostics(diags) {
  const ul = $('diag-list');
  ul.innerHTML = '';
  for (const d of diags) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.className = 'diag';
    b.innerHTML = '<span class="diag-sev"></span><span class="diag-loc"></span><span class="diag-msg"></span>';
    b.querySelector('.diag-sev').textContent = d.severity === 'warning' ? 'Warning' : 'Error';
    b.querySelector('.diag-sev').classList.toggle('warning', d.severity === 'warning');
    b.querySelector('.diag-loc').textContent = `${d.file}:${d.line}`;
    b.querySelector('.diag-msg').textContent = d.message;
    b.addEventListener('click', () => goTo(d));
    li.appendChild(b);
    ul.appendChild(li);
  }
}

function setMarkers(diags) {
  if (!window.monaco || !state.project) return;
  for (const [ed, name] of [[designEditor, state.project.design], [testbenchEditor, state.project.testbench]]) {
    const model = ed && ed.getModel();
    if (!model) continue;
    monaco.editor.setModelMarkers(model, 'hdl', diags.filter((d) => d.file === name).map((d) => ({
      startLineNumber: d.line, endLineNumber: d.line,
      startColumn: d.column || 1, endColumn: model.getLineMaxColumn(Math.min(d.line, model.getLineCount())),
      message: d.message,
      severity: d.severity === 'warning' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Error
    })));
  }
}

function goTo(d) {
  const p = state.project;
  if (d.file !== p.design && d.file !== p.testbench && p.files.has(d.file)) selectFile(d.file);
  const ed = d.file === p.testbench ? testbenchEditor : designEditor;
  setView(ed === testbenchEditor ? 'testbench' : 'design');
  if (!ed) return;
  ed.revealLineInCenter(d.line);
  ed.setPosition({ lineNumber: d.line, column: d.column || 1 });
  ed.focus();
}

// ---------------------------------------------------------------------------
// Output log with simulation times (the console <-> waveform link)

const UNIT_SEC = { s: 1, ms: 1e-3, us: 1e-6, ns: 1e-9, ps: 1e-12, fs: 1e-15 };

// The unit of the times the testbench prints, in seconds.
//   %t  prints in $timeformat units; without $timeformat, in the smallest time precision
//       of the whole design (the second number of `timescale).
//   $time with %d prints in the testbench's own time unit (the first number).
function printedTimeUnit() {
  const p = state.project;
  const tb = p.files.get(p.testbench).content;
  const fmt = tb.match(/\$timeformat\s*\(\s*(-?\d+)/);
  if (fmt) return Math.pow(10, Number(fmt[1]));
  let unit = null;
  let precision = null;
  for (const [name, f] of p.files) {
    for (const m of f.content.matchAll(/`timescale\s+(\d+)\s*(s|ms|us|ns|ps|fs)\s*\/\s*(\d+)\s*(s|ms|us|ns|ps|fs)/g)) {
      const u = Number(m[1]) * UNIT_SEC[m[2]];
      const pr = Number(m[3]) * UNIT_SEC[m[4]];
      if (name === p.testbench && unit === null) unit = u;
      precision = precision === null ? pr : Math.min(precision, pr);
    }
  }
  if (/%\d*t/.test(tb)) return precision ?? 1;
  return unit ?? 1; // Icarus default timescale is 1s/1s
}

function renderOutputLog(stdout) {
  const ol = $('log-lines');
  ol.innerHTML = '';
  state.logTimes = [];
  const lines = stdout.split('\n').filter((l) => l.trim() && !/^VCD info:/.test(l) && !/\$finish called/.test(l));
  if (!lines.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'The testbench printed nothing. Use $display or $monitor to log values with their time.';
    ol.appendChild(li);
    $('log-hint').textContent = '';
    return;
  }
  const factor = waveform.signals.length ? printedTimeUnit() / UNIT_SEC[waveform.timeScale] : null;
  let timeColumn = false;
  for (const line of lines) {
    const li = document.createElement('li');
    li.textContent = line;
    li.title = line;
    if (/^\s*time\b/i.test(line)) timeColumn = true;
    let t = null;
    const named = line.match(/\btime\s*[=:]\s*(\d+(?:\.\d+)?)/i);
    if (named) t = Number(named[1]);
    else if (timeColumn) { const lead = line.match(/^\s*(\d+(?:\.\d+)?)\s*(\||\s)/); if (lead) t = Number(lead[1]); }
    if (t !== null && factor !== null) {
      const tDisp = t * factor;
      li.classList.add('timed');
      li.title = `Move the cursor to ${waveform.formatTime(tDisp)} ${waveform.timeScale}`;
      li.addEventListener('click', () => {
        waveform.setCursor(tDisp, { scroll: true });
        highlightLogAtCursor(tDisp);
      });
      state.logTimes.push({ el: li, t: tDisp });
    }
    ol.appendChild(li);
  }
  $('log-hint').textContent = state.logTimes.length ? 'click a time to move the cursor' : '';
}

function highlightLogAtCursor(t) {
  let best = null;
  for (const e of state.logTimes) if (e.t <= t + 1e-9) best = e;
  for (const e of state.logTimes) e.el.classList.toggle('at-cursor', e === best);
  if (best) best.el.scrollIntoView({ block: 'nearest' });
}

// ---------------------------------------------------------------------------
// Save, open, download

async function saveProject() {
  const p = state.project;
  if (!p) return;
  writeDraft();
  const disk = engines.disk;
  const changed = [...p.files.entries()].filter(([, f]) => f.content !== f.original);
  if (disk && p.diskPath) {
    if (!changed.length) { setFinding('Nothing to save: no file has changed.', null); return; }
    let res;
    if (disk.id === 'desktop') {
      res = await disk.invoke('save_project', {
        dirPath: p.diskPath, lang: p.lang,
        design: p.files.get(p.design).content, testbench: p.files.get(p.testbench).content,
        designFileName: p.design, testbenchFileName: p.testbench
      }).catch((e) => ({ success: false, error: String(e) }));
    } else {
      res = await disk.saveFolder(p.diskPath, changed.map(([name, f]) => ({ name, content: f.content })));
    }
    if (res && res.success) {
      for (const [, f] of changed) f.original = f.content;
      safeDel(DRAFT_PREFIX + p.id);
      renderFileList();
      updateDirtyMarks();
      setFinding(`Saved ${changed.map(([n]) => n).join(', ')} to ${escapeHtml(p.diskPath)}.`, 'ok', true);
    } else {
      setFinding(`Could not save: ${escapeHtml((res && res.error) || 'unknown error')}`, 'error', true);
    }
    return;
  }
  setFinding('Saved in this browser. Your edits stay here when you reload; use Download source files to keep a copy.', 'ok');
  setFindingActions([{ label: 'Download source files', onClick: downloadSources }]);
}

function download(name, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadSources() {
  const p = state.project;
  if (!p) return;
  for (const [name, f] of p.files) download(name, f.content);
}

async function openDiskFolder(path) {
  const disk = engines.disk;
  if (!disk || !path) return;
  setFinding(`Opening ${escapeHtml(path)}…`, 'busy', true);
  const res = await disk.loadFolder(path).catch((e) => ({ success: false, error: String(e) }));
  if (!res || !res.success) { setFinding(`Could not open the folder: ${escapeHtml((res && res.error) || 'unknown error')}`, 'error', true); return; }
  let files = res.files || [];
  // The desktop app returns the active pair only.
  if (files.length && files[0].content === undefined) {
    files = [{ name: res.active_design_file || res.activeDesignFile, content: res.design }, { name: res.active_testbench_file || res.activeTestbenchFile, content: res.testbench }].filter((f) => f.name);
  }
  const dir = res.dirPath || res.dir_path || path;
  const name = dir.split(/[\\/]/).filter(Boolean).pop() || dir;
  openProject({ id: `disk:${dir}`, title: name, sub: dir, source: 'disk', diskPath: dir, files }, { run: true });
}

async function openBrowserFiles(fileList) {
  const picked = [...fileList].filter((f) => /\.(v|sv|vh|svh|vhd|vhdl|mem|hex|txt)$/i.test(f.name) && f.size < 256 * 1024);
  if (!picked.length) { setFinding('No .v, .sv or .vhd files in what you picked.', 'error'); return; }
  const files = await Promise.all(picked.map(async (f) => ({ name: f.name, content: await f.text() })));
  const folder = (picked[0].webkitRelativePath || '').split('/')[0] || 'Picked files';
  openProject({ id: `browser:${folder}:${files.map((f) => f.name).sort().join(',')}`, title: folder, sub: `${files.length} file${files.length === 1 ? '' : 's'} from this computer`, source: 'browser', diskPath: null, files }, { run: true });
}

// ---------------------------------------------------------------------------
// Finding line

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function setFinding(text, kind, html = false) {
  const el = $('finding');
  el.classList.remove('is-ok', 'is-error', 'is-busy');
  if (kind) el.classList.add(`is-${kind}`);
  const t = $('finding-text');
  if (html) t.innerHTML = text; else t.textContent = text;
  setFindingActions([]);
}

function setFindingActions(actions) {
  const box = $('finding-actions');
  box.innerHTML = '';
  for (const a of actions) {
    const b = document.createElement('button');
    b.className = 'text-btn';
    b.textContent = a.label;
    b.addEventListener('click', a.onClick);
    box.appendChild(b);
  }
}

// ---------------------------------------------------------------------------
// Shell wiring

function bindShell() {
  $('btn-run').addEventListener('click', runSimulation);
  $('btn-save').addEventListener('click', saveProject);
  $('btn-toggle-explorer').addEventListener('click', toggleExplorer);
  $('btn-close-explorer').addEventListener('click', toggleExplorer);
  $('explorer-scrim').addEventListener('click', toggleExplorer);
  $('btn-theme').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
  $('btn-settings').addEventListener('click', openSettings);
  $('btn-shortcuts').addEventListener('click', () => $('shortcuts-dialog').showModal());
  $('engine-chip').addEventListener('click', openSettings);
  $('btn-open-folder').addEventListener('click', openFolderDialog);

  $('btn-copy-design').addEventListener('click', () => copyText(designEditor && designEditor.getValue(), 'Design source copied.'));
  $('btn-copy-tb').addEventListener('click', () => copyText(testbenchEditor && testbenchEditor.getValue(), 'Testbench source copied.'));

  // More menu
  const more = $('btn-more');
  const menu = $('more-menu');
  const closeMenu = () => { menu.hidden = true; more.setAttribute('aria-expanded', 'false'); };
  more.addEventListener('click', (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
    more.setAttribute('aria-expanded', String(!menu.hidden));
    $('m-download-vcd').disabled = !(state.result && state.result.vcdContent);
    $('m-export-wave').disabled = !waveform.signals.length;
    if (!menu.hidden) menu.querySelector('button:not(:disabled)').focus();
  });
  document.addEventListener('click', (e) => { if (!menu.contains(e.target)) closeMenu(); });
  menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeMenu(); more.focus(); } });
  menu.addEventListener('click', closeMenu);
  $('m-gtkwave').addEventListener('click', openGtkwave);
  $('m-download-vcd').addEventListener('click', () => state.result && download(state.result.vcdFile || 'dump.vcd', state.result.vcdContent));
  $('m-download-files').addEventListener('click', downloadSources);
  $('m-export-wave').addEventListener('click', () => waveform.exportImage());
  $('m-export-svg').addEventListener('click', () => schematic.exportSVG());
  $('m-export-png').addEventListener('click', () => schematic.exportPNG());
  $('m-revert').addEventListener('click', revertProject);

  // Phone view switch
  document.querySelectorAll('.phone-switch button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  document.querySelector('.app').dataset.view = 'design';

  // Splitter
  const split = $('split');
  const sheet = $('sheet');
  let drag = null;
  split.addEventListener('pointerdown', (e) => {
    drag = { y: e.clientY, h: $('results').getBoundingClientRect().height };
    split.setPointerCapture(e.pointerId);
    split.classList.add('dragging');
  });
  split.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const max = sheet.getBoundingClientRect().height - 200;
    const h = Math.max(160, Math.min(max, drag.h - (e.clientY - drag.y)));
    document.documentElement.style.setProperty('--results-h', `${h}px`);
  });
  const end = () => {
    if (!drag) return;
    drag = null;
    split.classList.remove('dragging');
    waveform.resize(); waveform.render(); schematic.zoomFit();
  };
  split.addEventListener('pointerup', end);
  split.addEventListener('pointercancel', end);
  split.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    const h = $('results').getBoundingClientRect().height + (e.key === 'ArrowUp' ? 24 : -24);
    document.documentElement.style.setProperty('--results-h', `${Math.max(160, h)}px`);
    waveform.resize(); waveform.render();
  });
}

function setView(view) {
  const app = document.querySelector('.app');
  app.dataset.view = view;
  document.querySelectorAll('.phone-switch button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  if (view === 'results') requestAnimationFrame(() => { waveform.resize(); waveform.zoomFit(); });
}

function toggleExplorer() {
  const app = $('app');
  if (matchMedia('(max-width: 960px)').matches) app.classList.toggle('explorer-open');
  else app.classList.toggle('explorer-hidden');
  requestAnimationFrame(() => { waveform.resize(); waveform.render(); });
}
function closeExplorerOnPhone() { $('app').classList.remove('explorer-open'); }

async function copyText(text, msg) {
  if (!text) return;
  try { await navigator.clipboard.writeText(text); setFinding(msg, null); }
  catch (_) { setFinding('The browser blocked the clipboard. Select the text and copy it instead.', 'error'); }
}

async function openGtkwave() {
  const p = state.project;
  const disk = engines.disk;
  if (!disk || !p || !p.diskPath) return;
  const res = await disk.openGtkwave(p.diskPath, state.result && state.result.vcdFile);
  setFinding(res.success ? res.message : `GTKWave: ${res.error}`, res.success ? 'ok' : 'error');
}

// ---------------------------------------------------------------------------
// Results tabs and tools

function bindResults() {
  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => activateTab(t.dataset.tab)));
  $('btn-zoom-in').addEventListener('click', () => waveform.setZoom(waveform.zoom * 1.3));
  $('btn-zoom-out').addEventListener('click', () => waveform.setZoom(waveform.zoom * 0.77));
  $('btn-zoom-fit').addEventListener('click', () => waveform.zoomFit());
  $('radix-select').addEventListener('change', (e) => waveform.setRadix(e.target.value));
  $('signal-search-input').addEventListener('input', (e) => waveform.setFilter(e.target.value));
  $('btn-schem-zoom-in').addEventListener('click', () => schematic.setZoom(schematic.zoom * 1.25));
  $('btn-schem-zoom-out').addEventListener('click', () => schematic.setZoom(schematic.zoom * 0.8));
  $('btn-schem-zoom-fit').addEventListener('click', () => schematic.zoomFit());
  $('btn-export-svg').addEventListener('click', () => schematic.exportSVG());
  $('btn-export-png').addEventListener('click', () => schematic.exportPNG());
  $('btn-copy-console').addEventListener('click', () => copyText($('console-output').innerText, 'Console copied.'));
  $('btn-clear-console').addEventListener('click', () => { $('console-output').innerHTML = ''; $('diag-list').innerHTML = ''; $('console-count').hidden = true; });
  new ResizeObserver(() => { if (state.tab === 'waveform') { waveform.resize(); waveform.render(); } }).observe($('waveform-viewport'));
}

function activateTab(name) {
  state.tab = name;
  document.querySelectorAll('.tab').forEach((t) => {
    const on = t.dataset.tab === name;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.tab-tools').forEach((el) => { el.hidden = el.dataset.for !== name; });
  $('waveform-tab').hidden = name !== 'waveform';
  $('schematic-tab').hidden = name !== 'schematic';
  $('console-tab').hidden = name !== 'console';
  if (name === 'waveform') requestAnimationFrame(() => { waveform.resize(); waveform.zoomFit(); });
  if (name === 'schematic') requestAnimationFrame(() => schematic.zoomFit());
}

// The signal names scroll with the waveform: a wheel over the names scrolls the plot.
function forwardSignalListWheel() {
  $('signal-list').addEventListener('wheel', (e) => {
    $('waveform-viewport').scrollTop += e.deltaY;
    e.preventDefault();
  }, { passive: false });
}

// ---------------------------------------------------------------------------
// Dialogs

function bindDialogs() {
  // Folder
  $('btn-pick-folder').addEventListener('click', () => $('folder-input-picker').click());
  $('btn-pick-files').addEventListener('click', () => $('files-input-picker').click());
  $('folder-input-picker').addEventListener('change', (e) => { $('folder-dialog').close(); openBrowserFiles(e.target.files); e.target.value = ''; });
  $('files-input-picker').addEventListener('change', (e) => { $('folder-dialog').close(); openBrowserFiles(e.target.files); e.target.value = ''; });
  $('folder-dialog').addEventListener('close', () => {
    if ($('folder-dialog').returnValue === 'default') openDiskFolder($('folder-path-input').value.trim());
  });
  $('btn-native-picker').addEventListener('click', async () => {
    const dir = engines.desktop && await engines.desktop.selectFolder();
    $('folder-dialog').close();
    if (dir) openDiskFolder(dir);
  });

  // Settings
  $('btn-test-server').addEventListener('click', async () => {
    const out = $('server-test-result');
    const url = $('server-url-input').value.trim();
    if (!url) { out.textContent = 'Enter the server address first.'; out.className = 'field-help err'; return; }
    out.textContent = 'Testing…';
    out.className = 'field-help';
    try {
      const r = await fetch(new URL('api/health', url.endsWith('/') ? url : `${url}/`));
      const h = await r.json();
      out.textContent = `Connected: ${[h.tools.iverilog && `Icarus ${h.tools.iverilog}`, h.tools.ghdl && `GHDL ${h.tools.ghdl}`].filter(Boolean).join(', ') || 'no tools installed'}.`;
      out.className = 'field-help ok';
    } catch (_) {
      out.textContent = 'Could not reach that server, or it does not allow requests from this site (ALLOWED_ORIGINS).';
      out.className = 'field-help err';
    }
  });
  $('settings-dialog').addEventListener('close', async () => {
    if ($('settings-dialog').returnValue !== 'save') return;
    const form = $('settings-form');
    const s = { ...loadSettings(), serverUrl: $('server-url-input').value.trim(), engine: form.elements.engine.value };
    saveSettings(s);
    engines.settings = s;
    setTheme(form.elements.theme.value);
    await engines.connectServer();
    await updateEngineChip();
    setFinding('Settings saved.', null);
  });
}

function openFolderDialog() {
  const disk = engines.disk;
  $('folder-disk').hidden = !disk;
  $('btn-native-picker').hidden = !(disk && disk.id === 'desktop');
  $('folder-path-input').value = (state.project && state.project.diskPath) || 'workspace/';
  $('folder-dialog').showModal();
}

function openSettings() {
  const s = loadSettings();
  const form = $('settings-form');
  $('server-url-input').value = s.serverUrl || '';
  form.elements.engine.value = s.engine || 'auto';
  form.elements.theme.value = safeGet(THEME_KEY) || 'system';
  const out = $('server-test-result');
  out.className = 'field-help';
  out.textContent = engines.server && engines.server.health
    ? `Connected now: ${engines.server.label} (${engines.server.tool}).`
    : 'Needed for VHDL on the hosted site. Your design files are sent to this server when you run.';
  $('settings-dialog').showModal();
}

// ---------------------------------------------------------------------------
// Keys

function bindKeys() {
  window.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod) return;
    const k = e.key.toLowerCase();
    if (k === 'enter') { e.preventDefault(); runSimulation(); }
    else if (k === 's') { e.preventDefault(); saveProject(); }
    else if (k === 'o') { e.preventDefault(); openFolderDialog(); }
    else if (k === 'b') { e.preventDefault(); toggleExplorer(); }
  });
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { if (!safeGet(THEME_KEY)) setTheme('system'); });
}

// Exposed for debugging in the browser console.
window.hdlStudio = { state, engines, runSimulation, isTauri };
