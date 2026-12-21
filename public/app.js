// HDL EDA Studio: the IDE shell.
//
// A "project" is one folder: its files, which file is the design under test and which is
// the testbench. Projects come from the example catalogue (examples/index.json), from a
// folder on disk (local server or desktop app) or from files picked in the browser.
// Edits are kept per project in this browser until saved, so nothing is lost on reload.

import { Engines, ensureDump, isTauri, loadSettings, saveSettings } from './engines/engines.js';
import { classify, compileList, designFor, langOf, isTestbench } from './engines/pairs.js';
import { synthesize } from './engines/synth.js';
import { TEMPLATES, decodeShare, encodeShare, fileNameError, listProjects, newProjectId, removeProject, storeProject } from './projects.js';

const $ = (id) => document.getElementById(id);
const MONACO_BASE = 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.45.0/min/';
const LAST_PROJECT_KEY = 'hdl-eda-studio.last';
const THEME_KEY = 'hdl-eda-studio.theme';
const DRAFT_PREFIX = 'hdl-eda-studio.draft.';
const DEFAULT_PROJECT = 'exp04_bin_to_gray';
const SITE = 'https://punitr2007.github.io/Verilog_Tool/'; // share links made on localhost or in the desktop app point here

const state = {
  catalogue: [],
  project: null,        // { id, title, source, diskPath, lang, files: Map(name -> {original, content}), design, testbench, shown, untrusted, base }
                        // original is undefined for a file added here; shown is a header or data file open in the left editor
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
  renderMyProjects();
  window.addEventListener('hashchange', openSharedLink);
  window.addEventListener('pagehide', flushDraft);
  if (await openSharedLink()) return;
  const last = safeGet(LAST_PROJECT_KEY);
  const mine = listProjects().find((e) => e.id === last);
  if (mine) { openMine(mine); return; }
  const start = state.catalogue.find((e) => e.id === last) || state.catalogue.find((e) => e.id === DEFAULT_PROJECT) || state.catalogue[0];
  if (start) openExample(start, { run: true });
  else setFinding('No examples found. Open a folder to start.', null);
});

function safeGet(k) { try { return localStorage.getItem(k); } catch (_) { return null; } }
function safeSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (_) { return false; /* storage full or blocked */ } }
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

/** onManage(entry): adds a "rename or delete" button to each row. */
function fillList(ul, entries, { open = (e) => openExample(e, { run: true }), empty = 'None in this build.', onManage = null } = {}) {
  ul.innerHTML = '';
  if (!entries.length) {
    const li = document.createElement('li');
    li.className = 'folder-path';
    li.textContent = empty;
    ul.appendChild(li);
    return;
  }
  for (const e of entries) {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.className = 'nav-item';
    b.dataset.id = e.id;
    b.title = e.path || e.title;
    b.innerHTML = '<span class="nav-title"></span>';
    b.querySelector('.nav-title').textContent = e.title;
    if (e.lang === 'vhdl') {
      const tag = document.createElement('span');
      tag.className = 'nav-lang';
      tag.textContent = 'VHDL';
      b.appendChild(tag);
    }
    b.addEventListener('click', () => { open(e); closeExplorerOnPhone(); });
    li.appendChild(b);
    if (onManage) li.appendChild(manageButton(e.title, () => onManage(e)));
    ul.appendChild(li);
  }
}

function manageButton(name, onClick) {
  const b = document.createElement('button');
  b.className = 'icon-btn small row-more';
  b.setAttribute('aria-label', `Rename or delete ${name}`);
  b.title = 'Rename or delete';
  b.innerHTML = '<svg><use href="#i-more"/></svg>';
  b.addEventListener('click', onClick);
  return b;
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
function openProject(base, { run = false, design = null, testbench = null } = {}) {
  flushDraft(); // the project being left
  const { id, title, sub, source, diskPath, files, untrusted = false } = base;
  const map = new Map();
  for (const f of files) map.set(f.name, { original: f.content, content: f.content });

  // Restore unsaved edits from this browser.
  const draft = readDraft(id);
  for (const [name, content] of Object.entries(draft)) {
    if (content === null) map.delete(name);
    else if (map.has(name)) map.get(name).content = content;
    else map.set(name, { original: undefined, content });
  }

  const names = [...map.keys()];
  const lang = langOf(names.find((n) => langOf(n)) || '') || 'verilog';
  const { designs, testbenches } = classify(names, lang);
  const tb = testbench || testbenches[0] || null;
  const d = design || (tb && designFor(tb, designs)) || designs[0] || null;

  state.project = { id, title, sub, source, diskPath, lang, files: map, design: d, testbench: tb, shown: null, untrusted, base };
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
      setFinding(!tb ? 'This folder has no testbench. Add one with New file, named like *_tb.v or testbench.sv.' : 'No design file found for this testbench. Add one with New file.', 'error');
      return;
    }
    if (untrusted) setFinding('Opened from a shared link. Read the code, then press Run.', null);
    else if (run) runSimulation();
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
    b.className = 'file-item' + (name === leftFile(p) || name === p.testbench ? ' active' : '');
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
    b.addEventListener('click', () => selectFile(name));
    li.appendChild(b);
    // Files that exist in a folder on disk are renamed and deleted there, not here.
    if (!p.diskPath || f.original === undefined) li.appendChild(manageButton(name, () => manageFile(name)));
    ul.appendChild(li);
  }
}

function selectFile(name) {
  const p = state.project;
  const { designs, testbenches } = classify([...p.files.keys()], p.lang);
  p.shown = null;
  if (!designs.includes(name) && !testbenches.includes(name)) {
    p.shown = name; // a header or data file: edit it, but keep the design under test
  } else if (isTestbench(name)) {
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

/** The file in the left editor. */
const leftFile = (p) => p.shown || p.design;

let settingModels = false;
function showActiveFiles() {
  const p = state.project;
  $('design-filename').textContent = leftFile(p) || '–';
  $('design-role').textContent = p.shown ? 'File' : 'Design';
  $('testbench-filename').textContent = p.testbench || '–';
  if (!window.monaco || !designEditor) return;
  settingModels = true;
  designEditor.setModel(modelFor(leftFile(p)));
  testbenchEditor.setModel(modelFor(p.testbench));
  settingModels = false;
  // Without a file there is nothing to type into: the text would be lost.
  designEditor.updateOptions({ readOnly: !leftFile(p) });
  testbenchEditor.updateOptions({ readOnly: !p.testbench });
  setMarkers((state.result && state.result.diagnostics) || []);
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
    m = monaco.editor.createModel(content, /\.(mem|hex|txt|dat)$/i.test(name) ? 'plaintext' : p.lang === 'vhdl' ? 'vhdl' : 'systemverilog', monaco.Uri.parse(`file:///${encodeURIComponent(p.id)}/${encodeURIComponent(name)}`));
    models.set(key, m);
  } else if (m.getValue() !== content) {
    m.setValue(content);
  }
  return m;
}

let draftTimer = null;
function onEdit(editor) {
  if (settingModels || !state.project) return;
  const name = editor === designEditor ? leftFile(state.project) : state.project.testbench;
  const f = state.project.files.get(name);
  if (!f) return;
  f.content = editor.getValue();
  updateDirtyMarks();
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => { flushDraft(); renderFileList(); updateDirtyMarks(); }, 400);
}

/** Store a pending edit now. */
function flushDraft() {
  if (!draftTimer) return;
  clearTimeout(draftTimer);
  draftTimer = null;
  writeDraft();
}

function updateDirtyMarks() {
  const p = state.project;
  const dirty = (n) => n && p.files.get(n) && p.files.get(n).content !== p.files.get(n).original;
  $('design-dirty').hidden = !dirty(leftFile(p));
  $('testbench-dirty').hidden = !dirty(p.testbench);
}

function readDraft(id) {
  try { return JSON.parse(safeGet(DRAFT_PREFIX + id) || '{}'); } catch (_) { return {}; }
}
function writeDraft() {
  const p = state.project;
  let stored = true;
  if (p.source === 'mine') {
    try {
      storeProject({ id: p.id, title: p.title, files: currentFiles(p), untrusted: p.untrusted });
      for (const f of p.files.values()) f.original = f.content;
    } catch (_) { stored = false; }
  } else {
    const changed = {};
    for (const [name, f] of p.files) if (f.content !== f.original) changed[name] = f.content;
    for (const { name } of p.base.files) if (!p.files.has(name)) changed[name] = null; // deleted here
    if (Object.keys(changed).length) stored = safeSet(DRAFT_PREFIX + p.id, JSON.stringify(changed));
    else safeDel(DRAFT_PREFIX + p.id);
  }
  if (!stored) {
    setFinding('This browser could not store your work (storage is full or blocked). Download the files to keep them.', 'error');
    setFindingActions([{ label: 'Download source files', onClick: downloadSources }]);
  }
  return stored;
}

const currentFiles = (p) => [...p.files].map(([name, f]) => ({ name, content: f.content }));

function revertProject() {
  const p = state.project;
  if (!p) return;
  flushDraft();
  if (p.source === 'mine') { setFinding('This is your own project: there is no original version to go back to.', null); return; }
  const edited = Boolean(safeGet(DRAFT_PREFIX + p.id));
  if (!edited) { setFinding('Nothing to revert: the files are as they were opened.', null); return; }
  if (!confirm(`Discard your edits to ${p.title} and go back to the original files?`)) return;
  safeDel(DRAFT_PREFIX + p.id);
  openProject(p.base);
}

// ---------------------------------------------------------------------------
// The user's own projects and files

function renderMyProjects() {
  const entries = listProjects().map((e) => ({ ...e, lang: langOf((e.files.find((f) => langOf(f.name)) || { name: '' }).name) }));
  fillList($('mine-list'), entries, { open: openMine, empty: 'Create one with New project.', onManage: manageProject });
  markCurrentInCatalogue();
}

function openMine({ id, title, files, untrusted }) {
  openProject({ id, title, sub: 'saved in this browser', source: 'mine', diskPath: null, files, untrusted }, { run: true });
}

function addProject(title, files, untrusted = false) {
  const entry = { id: newProjectId(), title, files, untrusted };
  try { storeProject(entry); } catch (_) {
    setFinding('This browser could not store the project (storage is full or blocked).', 'error');
    return;
  }
  openMine(entry);
  renderMyProjects();
  closeExplorerOnPhone();
}

/** Resolves to { name, lang }, 'delete' or null. */
function askName({ title, label, value = '', help = '', withLang = false, canDelete = false, check }) {
  const dialog = $('name-dialog');
  const form = $('name-form');
  const input = $('name-input');
  $('name-title').textContent = title;
  $('name-label').textContent = label;
  $('name-help').textContent = help;
  $('name-help').className = 'field-help';
  $('name-lang').hidden = !withLang;
  $('name-delete').hidden = !canDelete;
  input.value = value;
  dialog.returnValue = '';
  dialog.showModal();
  input.select();
  return new Promise((resolve) => {
    form.onsubmit = (e) => {
      if (e.submitter && e.submitter.value === 'delete') return;
      const error = check(input.value.trim());
      if (!error) return;
      e.preventDefault();
      $('name-help').textContent = error;
      $('name-help').className = 'field-help err';
    };
    dialog.addEventListener('close', () => {
      if (dialog.returnValue === 'delete') resolve('delete');
      else resolve(dialog.returnValue === 'ok' ? { name: input.value.trim(), lang: form.elements.lang.value } : null);
    }, { once: true });
  });
}

const titleError = (name) => (name ? '' : 'Give the project a name.');

async function newProject() {
  const answer = await askName({ title: 'New project', label: 'Project name', withLang: true, help: 'Starts with a small design and testbench. Kept in this browser.', check: titleError });
  if (answer) addProject(answer.name.slice(0, 80), TEMPLATES[answer.lang]);
}

async function manageProject(entry) {
  const answer = await askName({ title: 'Project', label: 'Project name', value: entry.title, canDelete: true, check: titleError });
  if (!answer) return;
  flushDraft();
  const open = state.project && state.project.id === entry.id;
  if (answer === 'delete') {
    if (!confirm(`Delete the project ${entry.title}? This cannot be undone.`)) return;
    removeProject(entry.id);
    if (open) openExample(state.catalogue.find((e) => e.id === DEFAULT_PROJECT) || state.catalogue[0], { run: true });
  } else {
    const title = answer.name.slice(0, 80);
    if (open) {
      state.project.title = title;
      $('screen-title').textContent = title;
      if (!writeDraft()) return;
    } else {
      try { storeProject({ ...entry, title }); } catch (_) { setFinding('This browser could not store the new name.', 'error'); return; }
    }
  }
  renderMyProjects();
}

async function newFile() {
  const p = state.project;
  if (!p) return;
  const ext = p.lang === 'vhdl' ? '.vhd' : '.sv';
  const full = (name) => (name.includes('.') ? name : name + ext);
  const answer = await askName({
    title: 'New file', label: 'File name',
    help: `For example adder${ext}, or adder_tb${ext} for a testbench. Modules in other files are found and compiled automatically.`,
    check: (name) => fileNameError(full(name), p.lang, [...p.files.keys()])
  });
  if (!answer || state.project !== p) return;
  const name = full(answer.name);
  p.files.set(name, { original: undefined, content: '' });
  filesChanged(name);
}

async function manageFile(name) {
  const p = state.project;
  const others = [...p.files.keys()].filter((n) => n !== name);
  const answer = await askName({ title: 'File', label: 'File name', value: name, canDelete: true, check: (n) => fileNameError(n, p.lang, others) });
  if (!answer || state.project !== p || answer.name === name) return;
  if (answer === 'delete') {
    if (!confirm(`Delete ${name}?${p.source === 'mine' ? ' This cannot be undone.' : ''}`)) return;
    p.files.delete(name);
    filesChanged(null);
    return;
  }
  const { content } = p.files.get(name);
  p.files.delete(name);
  p.files.set(answer.name, { original: undefined, content });
  filesChanged(answer.name);
}

/** After files were added, renamed or deleted: keep a valid design and testbench, then store. */
function filesChanged(select) {
  const p = state.project;
  const { designs, testbenches } = classify([...p.files.keys()], p.lang);
  if (!p.files.has(p.shown)) p.shown = null;
  if (!testbenches.includes(p.testbench)) p.testbench = testbenches[0] || null;
  if (!designs.includes(p.design)) p.design = (p.testbench && designFor(p.testbench, designs)) || designs[0] || null;
  if (select) selectFile(select);
  else { renderFileList(); showActiveFiles(); }
  if (writeDraft()) setFinding('Not run yet. Press Run or Ctrl+Enter.', null);
  renderFileList();
  if (p.source === 'mine') renderMyProjects();
  drawSchematic();
}

async function copyShareLink() {
  const p = state.project;
  if (!p) return;
  const local = isTauri() || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const link = `${local ? SITE : location.origin + location.pathname}#p=${await encodeShare(p.title, currentFiles(p))}`;
  copyText(link, 'Share link copied. It holds a copy of these files; later edits need a new link.');
}

/** Opens the project in the address (#p=…) as a new project. True if there was one. */
async function openSharedLink() {
  const match = location.hash.match(/^#p=(.+)$/);
  if (!match) return false;
  history.replaceState(null, '', location.pathname + location.search);
  try {
    const { title, files } = await decodeShare(match[1]);
    const known = listProjects().find((e) => e.title === title && JSON.stringify(e.files) === JSON.stringify(files));
    if (known) openMine(known);
    else addProject(title, files, true);
    return true;
  } catch (_) {
    alert('That share link is damaged or incomplete.');
    return false;
  }
}

// ---------------------------------------------------------------------------
// Schematic

let schematicKey = '';
let schematicDrawn = Promise.resolve();

/** Quick sketch at once; for Verilog, real synthesis replaces it when the tab is open. */
function drawSchematic() {
  const p = state.project;
  if (!p) return;
  const files = currentFiles(p);
  const compile = p.design ? compileList(files, [p.design], p.lang) : [];
  const key = JSON.stringify([p.id, compile, files]);
  if (key === schematicKey) return;
  schematicKey = state.tab === 'schematic' ? key : '';
  schematic.render(p.design ? p.files.get(p.design).content : '', p.lang);
  if (!schematicKey) return;
  if (!p.design) { setSchematicNote('Add a design file to see its schematic.'); return; }
  if (p.lang === 'vhdl') { setSchematicNote('Quick sketch from the source text. Synthesized schematics work for Verilog only.'); return; }
  setSchematicNote('Quick sketch. Synthesizing the real schematic…');
  schematicDrawn = synthesize(files, compile, (percent) => {
    if (key === schematicKey) setSchematicNote(`Quick sketch. Loading Yosys for the real schematic (about 12 MB, once): ${percent}%`);
  }).then((svg) => {
    if (key !== schematicKey) return;
    schematic.showNetlist(svg);
    setSchematicNote(`Synthesized by Yosys from ${compile.join(', ')}.`);
  }).catch((err) => {
    if (key !== schematicKey) return;
    schematicKey = ''; // try again when the tab is opened next
    setSchematicNote(`Quick sketch only, synthesis failed. ${err.message}`);
  });
}

function setSchematicNote(text) { $('schematic-note').textContent = text; }

async function exportSchematic(method) {
  activateTab('schematic');
  await schematicDrawn;
  schematic[method]();
}

// ---------------------------------------------------------------------------
// Engines

const NO_ENGINE = 'This browser cannot run simulations: it lacks WebAssembly or Web Workers. Try a current Chrome, Firefox, Edge or Safari.';

async function updateEngineChip() {
  const p = state.project;
  const chip = $('engine-chip');
  const label = $('engine-label');
  if (!p) return null;
  if (engines.settings.engine === 'server' && engines.server && engines.server.lazy && !engines.server.health) {
    setFinding('Connecting to the simulation server…', 'busy');
  }
  const engine = await engines.pick(p.lang);
  if (state.project !== p) return null; // another folder was opened while waiting
  const langName = p.lang === 'vhdl' ? 'VHDL' : 'Verilog';
  chip.classList.toggle('ok', Boolean(engine));
  chip.classList.toggle('none', !engine);
  if (!engine) {
    label.textContent = `${langName} · no engine`;
    chip.title = NO_ENGINE;
  } else {
    const where = engine.id === 'browser' ? 'in browser' : engine.id === 'desktop' ? 'desktop' : (engine.local ? 'local server' : 'server');
    label.textContent = `${langName} · ${where}`;
    chip.title = engine.id === 'browser'
      ? `${engine.tools[p.lang]}. Runs on this computer; your code is not uploaded.`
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
    `Downloading the ${state.project.lang === 'vhdl' ? 'VHDL simulator (NVC)' : 'Verilog simulator (Icarus)'} for the browser, once: <b>${mb(loaded)}${pct !== null ? ` of ${mb(total)}` : ''} MB</b>` +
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
    setFinding(NO_ENGINE, 'error');
    return;
  }

  state.running = true;
  $('btn-run').disabled = true;
  $('run-label').textContent = 'Running';
  setFinding('Starting…', 'busy');

  if (p.untrusted) { p.untrusted = false; writeDraft(); }
  const compile = compileList(currentFiles(p), [p.design, p.testbench], p.lang);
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
      compile,
      targetDir: p.diskPath,
      onStage: (s) => setFinding(`${stageText[s] || s}…`, 'busy')
    });
  } catch (err) {
    result = { success: false, stage: 'engine', stdout: '', stderr: String(err && err.message || err), diagnostics: [], hasVcd: false, engine: engine.id };
  }

  state.running = false;
  $('btn-run').disabled = false;
  $('run-label').textContent = 'Run';
  if (state.project !== p) { // another project was opened during the run
    if (!state.project.untrusted) runSimulation();
    return;
  }
  state.result = { ...result, compile, engineLabel: engine.label, ranAt: new Date() };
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
  drawSchematic();
}

function showResult(r) {
  const p = state.project;
  const diags = [...(r.diagnostics || [])].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  const errors = diags.filter((d) => d.severity === 'error');
  const warnings = diags.filter((d) => d.severity === 'warning');

  // Console: what ran and everything it said
  const con = $('console-output');
  con.innerHTML = '';
  logLine(`${r.ranAt.toLocaleTimeString()}  ${p.title}: ${r.compile.join(' + ')} on ${r.engineLabel}`, 'meta');
  if (r.stderr) for (const l of r.stderr.split('\n')) if (l.trim()) logLine(l, /warning/i.test(l) ? 'warn' : (r.success ? 'meta' : 'err'));
  if (r.stdout) for (const l of r.stdout.split('\n')) logLine(l);
  logLine(r.success ? `Finished in ${r.executionTimeMs} ms.` : `Stopped at ${r.stage}.`, r.success ? 'ok' : 'err');

  renderDiagnostics(diags);
  setMarkers(diags);
  $('console-count').textContent = String(errors.length + warnings.length);
  $('console-count').hidden = !(errors.length + warnings.length);

  drawSchematic();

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
  // VHDL runs stop at 1000 ns, because a VHDL clock usually never ends. Say so instead of cutting silently.
  const atLimit = p.lang === 'vhdl' && sigs && waveform.maxTime * UNIT_SEC[waveform.timeScale] > 0.98e-6;
  const span = sigs ? `${waveform.formatTime(waveform.maxTime)} ${waveform.timeScale} simulated${atLimit ? ' (VHDL runs stop at 1000 ns)' : ''}` : 'no waveform';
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
  for (const [ed, name] of [[designEditor, leftFile(state.project)], [testbenchEditor, state.project.testbench]]) {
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
  if (d.file !== leftFile(p) && d.file !== p.testbench && p.files.has(d.file)) selectFile(d.file);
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
    li.textContent = 'The testbench printed nothing. Use ' + (state.project.lang === 'vhdl' ? 'report' : '$display or $monitor') + ' to log values with their time.';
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
    // VHDL report lines carry their time and unit: "note: 30ns+0: …" (NVC), "@30ns:(report note)" (GHDL)
    const vhdl = line.match(/[@ ](\d+)(fs|ps|ns|us|ms)(?:\+\d+)?:/);
    if (factor !== null && (vhdl || t !== null)) {
      const tDisp = vhdl ? Number(vhdl[1]) * UNIT_SEC[vhdl[2]] / UNIT_SEC[waveform.timeScale] : t * factor;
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
  clearTimeout(draftTimer);
  draftTimer = null;
  if (!writeDraft()) return;
  renderFileList();
  updateDirtyMarks();
  const disk = engines.disk;
  const changed = [...p.files.entries()].filter(([, f]) => f.content !== f.original);
  if (disk && p.diskPath) {
    if (!changed.length) { setFinding('Nothing to save: no file has changed.', null); return; }
    let res;
    if (disk.id === 'desktop') {
      // save_project writes two files; give it each changed file as both.
      for (const [name, f] of changed) {
        res = await disk.invoke('save_project', {
          dirPath: p.diskPath, lang: p.lang, design: f.content, testbench: f.content, designFileName: name, testbenchFileName: name
        }).catch((e) => ({ success: false, error: String(e) }));
        if (!res || !res.success) break;
      }
    } else {
      res = await disk.saveFolder(p.diskPath, changed.map(([name, f]) => ({ name, content: f.content })));
    }
    if (res && res.success) {
      for (const [, f] of changed) f.original = f.content;
      // Reopening or reverting must start from what is on disk now.
      p.base.files = currentFiles(p);
      const entry = state.catalogue.find((e) => e.id === p.id);
      if (entry) entry.files = p.base.files;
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
  $('m-export-svg').addEventListener('click', () => exportSchematic('exportSVG'));
  $('m-export-png').addEventListener('click', () => exportSchematic('exportPNG'));
  $('m-share').addEventListener('click', copyShareLink);
  $('btn-new-project').addEventListener('click', newProject);
  $('btn-new-file').addEventListener('click', newFile);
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
  if (name === 'schematic') { drawSchematic(); requestAnimationFrame(() => schematic.zoomFit()); }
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
  // Close buttons are not submit buttons, so Enter in a field confirms instead of cancelling.
  document.querySelectorAll('dialog button[value="cancel"]').forEach((b) => {
    b.type = 'button';
    b.addEventListener('click', () => b.closest('dialog').close('cancel'));
  });
  // Escape keeps the previous returnValue unless it is cleared.
  document.querySelectorAll('dialog').forEach((d) => d.addEventListener('cancel', () => { d.returnValue = ''; }));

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
    : 'Optional: Verilog and VHDL both run in your browser. With a server, your design files are sent to it when you run.';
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
