// Web Worker: Yosys (WebAssembly, from the YoWASP project) turns Verilog into a netlist.
// In:  { id, files: [{ name, content }], compile: [names], view }
// Out: { id, percent } while Yosys downloads, { id, started: true }, then { id, netlist } or { id, error }
const YOSYS = 'https://cdn.jsdelivr.net/npm/@yowasp/yosys@0.72.1309/gen/bundle.js';

// The same design at different stages of synthesis. tribuf makes 'z' a tri-state buffer; the renderer cannot draw a 'z'.
const VIEWS = {
  written: 'hierarchy -auto-top; proc; tribuf; opt_clean',
  simplified: 'hierarchy -auto-top; proc; tribuf; prep -auto-top; opt -full; opt_clean',
  gates: 'hierarchy -auto-top; proc; tribuf; synth -auto-top; abc -g AND,OR,XOR,NAND,NOR,XNOR,MUX; opt_clean',
  flat: 'hierarchy -auto-top; proc; tribuf; prep -auto-top -flatten; delete t:$scopeinfo; opt_clean' // every submodule opened up in place
};

self.onmessage = async ({ data: { id, files, compile, view } }) => {
  let log = '';
  try {
    const { runYosys } = await import(YOSYS);
    const fetchProgress = ({ doneLength, totalLength }) => postMessage({ id, percent: Math.floor((100 * doneLength) / totalLength) });
    await runYosys(['-V'], {}, { stdout: null, stderr: null, fetchProgress }); // download before the time limit starts
    postMessage({ id, started: true });
    const names = compile.map((n) => `"${n.replace(/["\\\n]/g, '')}"`).join(' ');
    const out = await runYosys(
      ['-q', '-p', `read_verilog -sv ${names}; ${VIEWS[view]}; write_json -compat-int out.json`],
      Object.fromEntries(files.map((f) => [f.name, f.content])),
      { stdout: null, stderr: (bytes) => { if (bytes) log += new TextDecoder().decode(bytes); } }
    );
    const json = out['out.json'];
    postMessage({ id, netlist: JSON.parse(typeof json === 'string' ? json : new TextDecoder().decode(json)) });
  } catch (err) {
    const line = log.replace(/\x1b\[[\d;]*m/g, '').split('\n') // Yosys colours its messages
     .find((l) => /ERROR/.test(l));
    postMessage({ id, error: line ? line.trim() : String((err && err.message) || err) });
  }
};
