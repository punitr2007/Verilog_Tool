#!/usr/bin/env node
// Checks which files are compiled together. Usage: node scripts/test-pairs.mjs
import assert from 'node:assert/strict';
import { compileList } from '../public/engines/pairs.js';

const f = (name, content) => ({ name, content });
const list = (files, roots, lang) => compileList(files, roots, lang).join(' ');

const fa = f('full_adder.v', 'module full_adder(input a); half_adder h1(a); endmodule');
const ha = f('half_adder.v', 'module half_adder(input a); gate g(a); endmodule');
const gate = f('gate.v', 'module gate(input a); endmodule');
const tb = f('fa_tb.v', 'module fa_tb; full_adder dut(1); endmodule');

assert.equal(list([fa, gate, ha, tb], ['full_adder.v', 'fa_tb.v']), 'gate.v half_adder.v full_adder.v fa_tb.v', 'nested helpers, dependencies first');
assert.equal(list([fa, ha, gate, tb], ['half_adder.v', 'fa_tb.v']), 'gate.v half_adder.v full_adder.v fa_tb.v', 'the testbench pulls in its own design');
assert.equal(list([f('a.v', 'module m; endmodule'), f('b.v', 'module m; endmodule'), f('t_tb.v', 'module t; m x(); endmodule')], ['a.v', 't_tb.v']), 'a.v t_tb.v', 'a duplicate definition stays out');
assert.equal(list([f('a.v', '// uses gate\nmodule a; initial $display("gate"); endmodule'), gate], ['a.v']), 'a.v', 'comments and strings do not count');
assert.equal(list([f('a.v', '`include "gate.v"\nmodule a; gate g(1); endmodule'), gate], ['a.v']), 'a.v', 'an included file is not compiled twice');
assert.equal(list([f('a.v', 'module a; b x(); endmodule'), f('b.v', 'module b; a x(); endmodule')], ['a.v']), 'b.v a.v', 'a cycle ends');
assert.equal(list([f('top.vhd', 'entity Top is end; architecture r of top is begin u: entity work.Inv port map(a); end;'), f('inv.vhd', 'entity INV is end;'), f('x.vhd', '-- inv\nentity x is end;')], ['top.vhd'], 'vhdl'), 'inv.vhd top.vhd', 'VHDL ignores case');
console.log('pairs: 7 passed');
