// The user's own projects (kept in this browser) and share links (a project packed into a URL).

import { langOf } from './engines/pairs.js';

const PREFIX = 'hdl-eda-studio.project.';
const FILE_NAME = /^\w[\w.-]{0,95}$/;
const ALLOWED = /\.(v|sv|vh|svh|vhd|vhdl|mem|hex|txt|dat)$/i;
const MAX_SHARED_BYTES = 1024 * 1024;

export const TEMPLATES = {
  verilog: [
    { name: 'design.sv', content: 'module top (\n    input  logic a,\n    input  logic b,\n    output logic y\n);\n    assign y = a & b;\nendmodule\n' },
    { name: 'testbench.sv', content: '`timescale 1ns/1ps\n\nmodule testbench;\n    logic a, b, y;\n\n    top dut (.a(a), .b(b), .y(y));\n\n    initial begin\n        $dumpfile("dump.vcd");\n        $dumpvars(0, testbench);\n        $monitor("Time=%0t | a=%b b=%b | y=%b", $time, a, b, y);\n        a = 0; b = 0; #10;\n        a = 0; b = 1; #10;\n        a = 1; b = 0; #10;\n        a = 1; b = 1; #10;\n        $finish;\n    end\nendmodule\n' }
  ],
  vhdl: [
    { name: 'design.vhd', content: 'library ieee;\nuse ieee.std_logic_1164.all;\n\nentity top is\n    port (a, b : in std_logic; y : out std_logic);\nend entity;\n\narchitecture rtl of top is\nbegin\n    y <= a and b;\nend architecture;\n' },
    { name: 'testbench.vhd', content: "library ieee;\nuse ieee.std_logic_1164.all;\n\nentity testbench is\nend entity;\n\narchitecture sim of testbench is\n    signal a, b, y : std_logic := '0';\nbegin\n    dut : entity work.top port map (a => a, b => b, y => y);\n\n    process\n    begin\n        a <= '0'; b <= '0'; wait for 10 ns;\n        a <= '0'; b <= '1'; wait for 10 ns;\n        a <= '1'; b <= '0'; wait for 10 ns;\n        a <= '1'; b <= '1'; wait for 10 ns;\n        wait;\n    end process;\nend architecture;\n" }
  ]
};

/** Why `name` cannot be a file of this project, or ''. */
export function fileNameError(name, lang, existing) {
  if (!FILE_NAME.test(name)) return 'Use letters, digits, _ . and - only.';
  if (!ALLOWED.test(name)) return 'End the name in .v, .sv, .svh, .vhd, .mem, .hex or .txt.';
  if (langOf(name) && langOf(name) !== lang) return `This is a ${lang === 'vhdl' ? 'VHDL' : 'Verilog'} project. Create a new project for the other language.`;
  if (existing.some((n) => n.toLowerCase() === name.toLowerCase())) return 'A file with that name already exists.';
  return '';
}

// ---------------------------------------------------------------- storage

/** Newest first: [{ id, title, files: [{ name, content }], untrusted }] */
export function listProjects() {
  const out = [];
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(PREFIX)) continue;
      try { out.push({ id: key.slice(PREFIX.length), ...JSON.parse(localStorage.getItem(key)) }); } catch (_) { /* unreadable entry: leave it alone */ }
    }
  } catch (_) { /* storage blocked */ }
  return out.sort((a, b) => b.id.localeCompare(a.id));
}

/** Throws when the browser refuses to store it. */
export function storeProject({ id, title, files, untrusted }) {
  localStorage.setItem(PREFIX + id, JSON.stringify({ title, files, untrusted: untrusted || undefined }));
}
export const removeProject = (id) => localStorage.removeItem(PREFIX + id);
export const newProjectId = () => `mine:${Date.now().toString(36)}`;

// ---------------------------------------------------------------- share links

export async function encodeShare(title, files) {
  const json = JSON.stringify({ title, files: files.map(({ name, content }) => [name, content]) });
  const packed = await new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
  let binary = '';
  for (const byte of new Uint8Array(packed)) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** { title, files } from a link made by anyone, so everything in it is checked. Throws if it is not valid. */
export async function decodeShare(text) {
  const packed = Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_SHARED_BYTES) { reader.cancel(); throw new Error('The shared project is larger than 1 MB.'); }
    chunks.push(value);
  }
  const data = JSON.parse(await new Blob(chunks).text());
  if (!Array.isArray(data.files) || !data.files.length || data.files.length > 32) throw new Error('The link holds no project.');
  const files = [];
  for (const [name, content] of data.files) {
    if (typeof content !== 'string' || typeof name !== 'string' || !FILE_NAME.test(name) || !ALLOWED.test(name) || files.some((f) => f.name === name)) throw new Error('The link holds a file this app cannot open.');
    files.push({ name, content });
  }
  return { title: String(data.title || 'Shared project').slice(0, 80), files };
}
