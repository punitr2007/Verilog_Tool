// What a Yosys netlist says about a design: who drives each wire, what depends on it, where it
// comes from in the source, and its value at a moment of the simulation. No drawing here.
//
// A "bit" is a wire number of the netlist, or a constant: '0', '1', 'x', 'z'. Lists of bits start at bit 0.

const REGISTER = /dff|dlatch|^\$(sr|ff|mem|fsm)|^\$_(FF|SR|ALDFF)/i;
export const isRegister = (type) => REGISTER.test(type);

/** The name written in the source: "counter" for "$paramod\counter\N=…". */
export const moduleTitle = (key) => (key.startsWith('$paramod') ? key.split('\\')[1] || key : key.replace(/^\\/, ''));

export const topModule = (netlist) => Object.keys(netlist.modules).find((k) => Number(netlist.modules[k].attributes.top)) || Object.keys(netlist.modules)[0];

/** "adder.sv:12.5-12.20|…" -> { file, line, column } or null */
export function sourceOf(attributes) {
  const m = String((attributes && attributes.src) || '').match(/^(?:.*\/)?([^/|:]+):(\d+)(?:\.(\d+))?/);
  return m ? { file: m[1], line: Number(m[2]), column: Number(m[3] || 1) } : null;
}

export function modelOf(module) {
  const drivers = new Map(); // bit -> cell name
  const loads = new Map(); // bit -> [cell names]
  const cells = {};
  for (const [name, c] of Object.entries(module.cells)) {
    const inputs = [];
    const outputs = [];
    for (const [port, bits] of Object.entries(c.connections)) {
      const list = c.port_directions[port] === 'output' ? outputs : inputs;
      for (const bit of bits) {
        if (typeof bit !== 'number') continue;
        list.push(bit);
        if (list === outputs) drivers.set(bit, name);
        else loads.set(bit, [...(loads.get(bit) || []), name]);
      }
    }
    cells[name] = { ...c, inputs, outputs };
  }
  // Names from the source win over the ones Yosys made up; ports win over other names for the same wire.
  const nets = Object.entries(module.netnames).filter(([, n]) => !Number(n.hide_name)).map(([name, n]) => ({ name, bits: n.bits, source: sourceOf(n.attributes) }));
  nets.sort((a, b) => Number(b.name in module.ports) - Number(a.name in module.ports));
  const named = new Map(); // bit -> { net, index }
  for (const net of nets) net.bits.forEach((bit, index) => { if (typeof bit === 'number' && !named.has(bit)) named.set(bit, { net, index }); });
  return { ports: module.ports, cells, nets, named, drivers, loads };
}

/** "sum", "bin[2]", "count[3:0]", or '' for a wire without a name in the source. */
export function nameOfBits(model, bits) {
  const first = model.named.get(bits[0]);
  if (!first || !bits.every((b, i) => { const n = model.named.get(b); return n && n.net === first.net && n.index === first.index + i; })) return '';
  const { net, index } = first;
  if (net.bits.length === 1) return net.name;
  return bits.length === 1 ? `${net.name}[${index}]` : `${net.name}[${index + bits.length - 1}:${index}]`;
}

/** Everything that decides these bits ("back") or depends on them ("forward"), up to registers and ports. */
export function trace(model, bits, direction) {
  const back = direction === 'back';
  const seenBits = new Set(bits);
  const seenCells = new Set();
  const queue = [...bits];
  while (queue.length) {
    const bit = queue.pop();
    const next = back ? [model.drivers.get(bit)] : model.loads.get(bit) || [];
    for (const name of next) {
      if (!name || seenCells.has(name)) continue;
      seenCells.add(name);
      const cell = model.cells[name];
      if (isRegister(cell.type)) continue; // the value before the clock edge is another story
      for (const b of back ? cell.inputs : cell.outputs) if (!seenBits.has(b)) { seenBits.add(b); queue.push(b); }
    }
  }
  return { bits: seenBits, cells: seenCells };
}

// ---------------------------------------------------------------- values

const not = (a) => (a === '0' ? '1' : a === '1' ? '0' : 'x');
const and = (a, b) => (a === '0' || b === '0' ? '0' : a === '1' && b === '1' ? '1' : 'x');
const or = (a, b) => not(and(not(a), not(b)));
const xor = (a, b) => (/[01]/.test(a) && /[01]/.test(b) ? (a === b ? '0' : '1') : 'x');
const pick = (s, a, b) => (s === '1' ? b : s === '0' ? a : a === b ? a : 'x');
const BIT_OPS = {
  and, or, xor, xnor: (a, b) => not(xor(a, b)), nand: (a, b) => not(and(a, b)), nor: (a, b) => not(or(a, b)),
  andnot: (a, b) => and(a, not(b)), ornot: (a, b) => or(a, not(b))
};
const NUMBER_OPS = {
  add: (a, b) => a + b, sub: (a, b) => a - b, mul: (a, b) => a * b, lt: (a, b) => a < b, le: (a, b) => a <= b, gt: (a, b) => a > b, ge: (a, b) => a >= b
};

/** Output bits of one combinational cell, or null if this kind is not known here. `v` maps input port -> bit values. */
function evaluateCell(cell, v, width) {
  const kind = cell.type.replace(/^\$_?/, '').replace(/_$/, '').toLowerCase();
  const p = cell.parameters || {};
  const signed = Boolean(Number(p.A_SIGNED)) && (!v.B || Boolean(Number(p.B_SIGNED)));
  const extend = (bits, n) => Array.from({ length: n }, (_, i) => (i < bits.length ? bits[i] : signed ? bits[bits.length - 1] : '0'));
  const one = (bit) => extend([bit, '0'], width);
  const any = (bits) => bits.reduce(or, '0');
  const same = () => { const n = Math.max(v.A.length, v.B.length); const b = extend(v.B, n); return extend(v.A, n).reduce((r, a, i) => and(r, not(xor(a, b[i]))), '1'); };

  if (kind === 'not') return extend(v.A, width).map(not);
  if (kind === 'pos' || kind === 'buf') return extend(v.A, width);
  if (kind in BIT_OPS) { const b = extend(v.B, width); return extend(v.A, width).map((a, i) => BIT_OPS[kind](a, b[i])); }
  if (kind === 'mux') return v.A.map((a, i) => pick(v.S[0], a, v.B[i]));
  if (kind === 'tribuf' || kind === 'tbuf') return v.A.map((a) => pick((v.EN || v.E)[0], 'z', a));
  if (kind === 'pmux') {
    if (v.S.some((s) => !/[01]/.test(s)) || v.S.filter((s) => s === '1').length > 1) return v.A.map(() => 'x');
    const s = v.S.indexOf('1');
    return s < 0 ? v.A : v.B.slice(s * width, (s + 1) * width);
  }
  switch (kind) {
    case 'reduce_and': return one(v.A.reduce(and, '1'));
    case 'reduce_or': case 'reduce_bool': return one(any(v.A));
    case 'reduce_xor': return one(v.A.reduce(xor, '0'));
    case 'reduce_xnor': return one(not(v.A.reduce(xor, '0')));
    case 'logic_not': return one(not(any(v.A)));
    case 'logic_and': return one(and(any(v.A), any(v.B)));
    case 'logic_or': return one(or(any(v.A), any(v.B)));
    case 'eq': case 'eqx': return one(same());
    case 'ne': case 'nex': return one(not(same()));
    default:
  }
  const op = NUMBER_OPS[kind];
  if (!op) return null;
  if ([...v.A, ...v.B].some((b) => !/[01]/.test(b))) return Array(width).fill('x');
  const number = (bits) => { const n = BigInt(`0b${[...bits].reverse().join('')}`); return signed ? BigInt.asIntN(bits.length, n) : n; };
  const r = op(number(v.A), number(v.B));
  if (typeof r === 'boolean') return one(r ? '1' : '0');
  return [...BigInt.asUintN(width, r).toString(2).padStart(width, '0')].reverse();
}

/**
 * Value of any bit, given the simulated ones. Wires without a name in the source are not in the
 * waveform; their value follows from the gates that drive them. Unknown is null.
 * @param {(bit:number)=>string|null} simulated
 */
export function valueReader(model, simulated) {
  const cache = new Map();
  const read = (bit) => {
    if (typeof bit !== 'number') return bit;
    if (cache.has(bit)) return cache.get(bit);
    cache.set(bit, null); // a combinational loop ends here
    cache.set(bit, simulated(bit) ?? compute(bit));
    return cache.get(bit);
  };
  const compute = (bit) => {
    const cell = model.cells[model.drivers.get(bit)];
    if (!cell || !cell.connections.Y || !cell.connections.A) return null;
    const v = {};
    for (const [port, bits] of Object.entries(cell.connections)) {
      if (port === 'Y') continue;
      v[port] = bits.map(read);
      if (v[port].includes(null)) return null;
    }
    const y = evaluateCell(cell, v, cell.connections.Y.length);
    return y && y[cell.connections.Y.indexOf(bit)];
  };
  return read;
}

/**
 * Where the simulation holds this module: the scope that has all its ports ("tb.uut").
 * @param {Map<string,{width:number}>} signals  by full name, "tb.uut.count"
 */
export function findScope(ports, signals) {
  const scopes = [...new Set([...signals.keys()].map((k) => k.slice(0, k.lastIndexOf('.'))))];
  const fits = scopes.filter((s) => Object.entries(ports).every(([name, p]) => signals.get(`${s}.${name}`)?.width === p.bits.length));
  // The testbench often has the same names one level up: prefer the instance inside it.
  const depth = (s) => s.split('.').length;
  return fits.filter((s) => depth(s) > 1).sort((a, b) => depth(a) - depth(b))[0] ?? fits[0] ?? null;
}
