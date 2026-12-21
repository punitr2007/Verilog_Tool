// Web Worker: Yosys (WebAssembly, from the YoWASP project) turns Verilog into a netlist.
// In:  { id, files: [{ name, content }], compile: [names] }
// Out: { id, percent } while Yosys downloads, { id, started: true }, then { id, netlist } or { id, error }
const YOSYS = 'https://cdn.jsdelivr.net/npm/@yowasp/yosys@0.72.1309/gen/bundle.js';

self.onmessage = async ({ data: { id, files, compile } }) => {
  let log = '';
  try {
    const { runYosys } = await import(YOSYS);
    const fetchProgress = ({ doneLength, totalLength }) => postMessage({ id, percent: Math.floor((100 * doneLength) / totalLength) });
    await runYosys(['-V'], {}, { stdout: null, stderr: null, fetchProgress }); // download before the time limit starts
    postMessage({ id, started: true });
    const names = compile.map((n) => `"${n.replace(/["\\\n]/g, '')}"`).join(' ');
    const out = await runYosys(
      ['-q', '-p', `read_verilog -sv ${names}; prep -auto-top; write_json -compat-int out.json`],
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
