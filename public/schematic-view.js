// The Schematic tab: views of the design, submodules, selecting and tracing wires, their value at
// the waveform's cursor, and links to the source line and the waveform.

import { compileList } from './engines/pairs.js';
import { drawModule, synthesize } from './engines/synth.js';
import { findScope, isRegister, modelOf, moduleTitle, nameOfBits, sourceOf, topModule, trace, valueReader } from './engines/netlist.js';

const $ = (id) => document.getElementById(id);

// Yosys' names for parts that have no symbol, in words people know.
const PARTS = {
  and: 'AND', or: 'OR', xor: 'XOR', xnor: 'XNOR', nand: 'NAND', nor: 'NOR', not: 'NOT', mux: 'multiplexer', pmux: 'multiplexer',
  add: 'adder', sub: 'subtractor', mul: '×', div: '÷', mod: 'remainder', neg: 'negate', pos: 'buffer', buf: 'buffer', tribuf: 'tri-state', tbuf: 'tri-state',
  eq: '=', eqx: '=', ne: '≠', nex: '≠', lt: '<', le: '≤', gt: '>', ge: '≥', shl: '<<', shr: '>>', sshl: '<<<', sshr: '>>>',
  logic_not: '= 0', logic_and: 'AND', logic_or: 'OR', reduce_and: 'all 1', reduce_or: 'any 1', reduce_bool: 'any 1', reduce_xor: 'parity', reduce_xnor: 'even'
};

function partName(type, isModule) {
  if (isModule || !type.startsWith('$')) return moduleTitle(type);
  if (/dlatch/i.test(type)) return 'latch';
  if (/dff/i.test(type)) return 'flip-flop';
  if (/^\$mem/.test(type)) return 'memory';
  const kind = type.replace(/^\$_?|_$/g, '').toLowerCase();
  return PARTS[kind] || kind;
}

/**
 * @param {object} app
 * @param {RTLSchematicEngine} app.canvas
 * @param {WaveformEngine} app.waveform
 * @param {() => {id, lang, design, files}|null} app.project   files: [{ name, content }]
 * @param {() => boolean} app.isOpen          is the tab showing?
 * @param {() => boolean} app.isSimulated     does the waveform belong to the current source?
 * @param {(place: {file, line, column}) => void} app.goTo
 * @param {(tab: string) => void} app.activateTab
 */
export function createSchematicView({ canvas, waveform, project, isOpen, isSimulated, goTo, activateTab }) {
  let drawnKey = ''; // what is on screen; '' = nothing worth keeping
  let done = Promise.resolve();
  let netlist = null;
  let path = []; // submodules opened, outermost first: [{ instance, module }]
  let model = null;
  let chosen = null; // { bits, cell }

  // ------------------------------------------------------------ drawing

  /** Quick sketch at once; for Verilog, the synthesized netlist replaces it when the tab is open. */
  function refresh() {
    const p = project();
    if (!p) return;
    const compile = p.design ? compileList(p.files, [p.design], p.lang) : [];
    const view = $('schematic-view').value;
    const key = JSON.stringify([p.id, view, compile, p.files]);
    if (key === drawnKey) { showValues(); return; }
    const reopen = netlist && drawnKey ? path.map((s) => s.instance) : [];
    drawnKey = isOpen() ? key : '';
    netlist = null;
    model = null;
    setControls();
    canvas.render(p.design ? p.files.find((f) => f.name === p.design).content : '', p.lang);
    if (!drawnKey) return;
    if (!p.design) { say('Add a design file to see its schematic.'); return; }
    if (p.lang === 'vhdl') { say('Quick sketch from the source text. Synthesized schematics work for Verilog only.'); return; }
    say('Quick sketch. Synthesizing the real schematic…');
    const current = () => key === drawnKey;
    done = synthesize(p.files, compile, view, (percent) => {
      if (current()) say(`Quick sketch. Loading Yosys for the real schematic (about 12 MB, once): ${percent}%`);
    }).then(async (result) => {
      if (!current()) return;
      netlist = result;
      const top = [{ instance: '', module: topModule(result) }];
      for (const instance of reopen.slice(1)) { // stay in the submodule that was open, if it still exists
        const cell = result.modules[top[top.length - 1].module].cells[instance];
        if (!cell || !result.modules[cell.type]) break;
        top.push({ instance, module: cell.type });
      }
      await show(top);
    }).catch((err) => {
      if (!current()) return;
      drawnKey = ''; // try again when the tab is opened next
      say(`Quick sketch only. ${err.message}`);
    });
  }

  async function show(steps) {
    const { module } = steps[steps.length - 1];
    const from = netlist;
    const svg = await drawModule(netlist, module);
    if (from !== netlist) return;
    path = steps;
    model = modelOf(netlist.modules[module]);
    canvas.showNetlist(svg, model, moduleTitle(module), (cell, name) => {
      const isModule = cell.type in netlist.modules;
      return `${isModule ? `${name} ` : ''}${partName(cell.type, isModule)}`;
    });
    setControls();
    select(null);
    showValues();
  }

  function setControls() {
    $('schematic-view').disabled = project()?.lang === 'vhdl';
    $('schematic-find').disabled = !model;
    $('schematic-path').hidden = !model || path.length < 2;
    $('schematic-path').replaceChildren(...(model ? path : []).map((step, i) => {
      const b = document.createElement('button');
      b.className = 'text-btn';
      b.textContent = step.instance || moduleTitle(step.module);
      b.title = moduleTitle(step.module);
      b.disabled = i === path.length - 1;
      b.addEventListener('click', () => show(path.slice(0, i + 1)));
      return b;
    }));
    const names = model ? [...model.nets.map((n) => n.name), ...Object.keys(model.cells).filter((n) => !n.startsWith('$'))] : [];
    $('schematic-names').replaceChildren(...[...new Set(names)].sort().map((n) => new Option(n)));
    if (!model) $('schematic-time').hidden = true;
  }

  function say(text, actions = []) {
    $('schematic-note').textContent = text;
    $('schematic-actions').replaceChildren(...actions.map(([label, onClick]) => {
      const b = document.createElement('button');
      b.className = 'text-btn';
      b.textContent = label;
      b.addEventListener('click', onClick);
      return b;
    }));
  }

  // ------------------------------------------------------------ selecting and tracing

  function open(cellName) {
    const cell = model && model.cells[cellName];
    if (cell && netlist.modules[cell.type]) show([...path, { instance: cellName, module: cell.type }]).catch((err) => say(err.message));
  }

  function select(what) {
    chosen = what;
    describe();
    if (!model || !what) { canvas.highlight(null); return; }
    if (what.cell !== undefined) {
      const { inputs, outputs } = model.cells[what.cell];
      canvas.highlight({ cells: new Set([what.cell]), bits: new Set([...inputs, ...outputs]) });
    } else {
      const touching = what.bits.flatMap((b) => [model.drivers.get(b), ...(model.loads.get(b) || [])]);
      canvas.highlight({ cells: new Set(touching), bits: new Set(what.bits) });
    }
  }

  function describe() {
    if (!model) return;
    if (!chosen) {
      const parts = Object.values(model.cells).filter((c) => c.type !== '$scopeinfo').length;
      say(`${parts} part${parts === 1 ? '' : 's'}, synthesized by Yosys. Click a wire or a part${parts > 60 ? ', drag to move around' : ''}${Object.values(model.cells).some((c) => netlist.modules[c.type]) ? '; double-click a submodule to open it' : ''}.`);
      return;
    }
    if (chosen.cell !== undefined) {
      const cell = model.cells[chosen.cell];
      const isModule = cell.type in netlist.modules;
      // Gates made by technology mapping have lost their line; the wire they drive may still know it.
      const source = sourceOf(cell.attributes) || cell.outputs.map((b) => model.named.get(b)?.net.source).find(Boolean);
      const out = nameOfBits(model, cell.outputs);
      say(`${partName(cell.type, isModule)}${chosen.cell.startsWith('$') ? '' : ` ${chosen.cell}`}${out ? `, drives ${out}` : ''}`, [
        ...(isModule ? [['Open', () => open(chosen.cell)]] : []),
        ...(source ? [[`${source.file} line ${source.line}`, () => goTo(source)]] : []),
        ['Trace back', () => follow('back')],
        ['Trace forward', () => follow('forward')]
      ]);
      return;
    }
    const { bits } = chosen;
    const name = nameOfBits(model, bits);
    const read = reader();
    const value = read ? format(bits.map(read)) : '';
    const signal = signalOf(bits);
    const source = model.named.get(bits[0])?.net.source;
    say(`${name || (bits.length > 1 ? `${bits.length} wires` : 'Wire without a name in the source')}${value ? ` = ${value}` : ''}`, [
      ...(signal ? [['Show in waveform', () => { activateTab('waveform'); requestAnimationFrame(() => { $('signal-search-input').value = ''; waveform.reveal(signal); }); }]] : []),
      ...(name && source ? [[`${source.file} line ${source.line}`, () => goTo(source)]] : []),
      ['Trace back', () => follow('back')],
      ['Trace forward', () => follow('forward')]
    ]);
  }

  function follow(direction) {
    const back = direction === 'back';
    const start = chosen.cell === undefined ? chosen.bits : back ? model.cells[chosen.cell].inputs : model.cells[chosen.cell].outputs;
    const found = trace(model, start, direction);
    if (chosen.cell !== undefined) found.cells.add(chosen.cell);
    canvas.highlight(found);
    // Where the trace ends: ports, and registers.
    const ends = Object.keys(model.ports).filter((n) => model.ports[n].direction === (back ? 'input' : 'output') && model.ports[n].bits.some((b) => found.bits.has(b)));
    const registers = [...found.cells].filter((c) => isRegister(model.cells[c].type)).length;
    const list = [...ends, ...(registers ? [`${registers} register${registers === 1 ? '' : 's'}`] : [])].join(', ') || 'nothing';
    const what = chosen.cell === undefined ? nameOfBits(model, chosen.bits) || 'This wire' : 'This part';
    say(back ? `${what} is decided by ${list}.` : `${what} affects ${list}.`, [['Back to selection', () => select(chosen)]]);
  }

  // ------------------------------------------------------------ values over time

  function scope() {
    if (!netlist || !isSimulated()) return null;
    const top = findScope(netlist.modules[path[0].module].ports, waveform.byPath);
    return top && [top, ...path.slice(1).map((s) => s.instance)].join('.');
  }

  const signalAt = (where, name) => waveform.byPath.get(`${where}.${name}`);
  function signalOf(bits) {
    const where = scope();
    const net = model.named.get(bits[0])?.net;
    return where && net && signalAt(where, net.name);
  }

  /** (bit) -> value at the cursor, or null when there is no simulation of this source. */
  function reader() {
    const where = model && scope();
    if (!where) return null;
    const simulated = new Map();
    return valueReader(model, (bit) => {
      const at = model.named.get(bit);
      if (!at) return null;
      if (!simulated.has(at.net)) {
        const signal = signalAt(where, at.net.name);
        simulated.set(at.net, signal ? WaveformEngine.padBits(waveform.getValueAtTime(signal, waveform.cursorTime), signal.width) : null);
      }
      const value = simulated.get(at.net);
      return value && value[value.length - 1 - at.index];
    });
  }

  function format(values) {
    if (values.includes(null)) return '';
    return waveform.formatValue([...values].reverse().join(''), values.length);
  }

  function showValues() {
    if (!model) return;
    const read = reader();
    $('schematic-time').hidden = !read;
    canvas.showValues(read, format);
    if (read) $('schematic-time-text').textContent = `${waveform.formatTime(waveform.cursorTime)} ${waveform.timeScale}`;
  }

  /** Move the shared cursor to the next or previous moment at which something in this module changes. */
  function step(direction) {
    const where = `${scope()}.`;
    const now = waveform.cursorTime;
    let next = null;
    for (const [name, signal] of waveform.byPath) {
      if (!name.startsWith(where)) continue;
      for (const { time } of signal.changes) {
        if (direction > 0 ? time > now + 1e-9 && (next === null || time < next) : time < now - 1e-9 && (next === null || time > next)) next = time;
      }
    }
    if (next !== null) waveform.setCursor(next, { scroll: true, notify: true });
  }

  // ------------------------------------------------------------ wiring

  canvas.onSelect = (what) => model && select(what);
  canvas.onOpen = (what) => what && what.cell !== undefined && open(what.cell);
  $('schematic-view').addEventListener('change', refresh);
  $('schematic-earlier').addEventListener('click', () => step(-1));
  $('schematic-later').addEventListener('click', () => step(1));
  $('schematic-find').addEventListener('change', (e) => {
    const name = e.target.value.trim();
    const net = model && model.nets.find((n) => n.name === name);
    if (net) select({ bits: net.bits.filter((b) => typeof b === 'number') });
    else if (model && model.cells[name]) select({ cell: name });
    else if (name) say(`Nothing here is called ${name}.`);
    if (net || (model && model.cells[name])) canvas.centre(canvas.shapes().map((s) => s.el).find((el) => el.classList.contains('chosen')));
  });

  return {
    refresh,
    /** The cursor moved. */
    timeChanged() { if (isOpen() && model) { showValues(); if (chosen && chosen.bits) describe(); } },
    /** The colours changed: draw the same thing again. */
    themeChanged() { if (netlist) show(path).catch(() => {}); },
    /** Resolves when the current drawing is finished. */
    ready: () => done
  };
}
