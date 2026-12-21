// Classifies the HDL files of a folder into designs and testbenches, and pairs each
// testbench with the design it tests. Shared by the UI and scripts/parity.mjs.

export const VERILOG_EXT = /\.(v|sv|vh|svh)$/i;
export const VHDL_EXT = /\.(vhd|vhdl)$/i;
const HEADER_EXT = /\.(vh|svh)$/i;
const TB_NAME = /(^tb_|_tb\.|^tb\.|testbench|_test\.)/i;

export const isTestbench = (name) => TB_NAME.test(name);
export const langOf = (name) => (VHDL_EXT.test(name) ? 'vhdl' : VERILOG_EXT.test(name) ? 'verilog' : null);

const stem = (name) => name.replace(/\.[^.]+$/, '');

/** Split names into {designs, testbenches} for one language ('verilog' | 'vhdl'). */
export function classify(names, lang = 'verilog') {
  const ext = lang === 'vhdl' ? VHDL_EXT : VERILOG_EXT;
  const hdl = names.filter((n) => ext.test(n) && !HEADER_EXT.test(n)).sort();
  return {
    designs: hdl.filter((n) => !isTestbench(n)),
    testbenches: hdl.filter((n) => isTestbench(n))
  };
}

/** The design that a testbench most likely tests, or null. */
export function designFor(tb, designs) {
  const s = stem(tb);
  const candidates = [
    s.replace(/_tb$/i, ''),
    s.replace(/^tb_/i, ''),
    s.replace(/_test$/i, ''),
    s.replace(/^testbench$/i, 'design')
  ];
  for (const c of candidates) {
    const hit = designs.find((d) => stem(d).toLowerCase() === c.toLowerCase());
    if (hit) return hit;
  }
  return designs.length === 1 ? designs[0] : null;
}

/** [[design, testbench], ...] for every testbench that has a design. */
export function pairsForFolder(names, lang = 'verilog') {
  const { designs, testbenches } = classify(names, lang);
  const pairs = [];
  for (const tb of testbenches) {
    const d = designFor(tb, designs);
    if (d) pairs.push([d, tb]);
  }
  return pairs;
}

const DEFINES = {
  verilog: /\b(?:module|macromodule|interface|package|program)\s+(?:automatic\s+|static\s+)?([A-Za-z_][\w$]*)/g,
  vhdl: /\b(?:entity|package)\s+(?!body\b)([a-z]\w*)\s+is\b/g
};

/**
 * Names to compile for `roots`, dependencies first: the roots plus every file that defines
 * a module, package or entity they use. Files nobody uses stay out, so two unrelated files
 * of one folder may define the same module. `include'd files stay out too.
 */
export function compileList(files, roots, lang = 'verilog') {
  const info = new Map();
  const included = new Set();
  for (const f of files) {
    if (langOf(f.name) !== lang || HEADER_EXT.test(f.name)) continue;
    let text = lang === 'vhdl' ? f.content.replace(/--.*$/gm, '').toLowerCase() : f.content.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
    for (const m of text.matchAll(/`include\s+"([^"]+)"/g)) included.add(m[1].split(/[\\/]/).pop());
    text = text.replace(/"(?:[^"\\\n]|\\.)*"/g, '""');
    info.set(f.name, { defs: [...text.matchAll(DEFINES[lang])].map((m) => m[1]), words: new Set(text.match(/[A-Za-z_][\w$]*/g)) });
  }
  const list = [];
  const seen = new Set();
  const have = new Set(roots.flatMap((n) => (info.has(n) ? info.get(n).defs : [])));
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const [other, { defs }] of info) {
      if (seen.has(other) || roots.includes(other) || included.has(other) || isTestbench(other)) continue;
      if (!defs.some((d) => info.get(name)?.words.has(d)) || defs.some((d) => have.has(d))) continue;
      defs.forEach((d) => have.add(d));
      visit(other);
    }
    list.push(name);
  };
  roots.forEach(visit);
  return list;
}
