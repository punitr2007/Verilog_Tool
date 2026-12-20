# Icarus Verilog for the browser (WebAssembly)

These files run Icarus Verilog inside the browser, in a Web Worker:

| File | Program |
| --- | --- |
| `ivlpp.js`, `ivlpp.wasm` | preprocessor |
| `ivl.js`, `ivl.wasm` | compiler, with the `vvp` code generator linked in |
| `vvp.js`, `vvp.wasm` | simulator, with `system.vpi` linked in |

- Upstream: Icarus Verilog, https://github.com/steveicarus/iverilog, commit `c7530db` (14.0 devel, 2026-05-31).
- Port and build: VeriSim by Şenol Gülgönül, https://github.com/senolgulgonul/verisim, taken at commit `3006b77`.
  `iverilog-wasm.patch` and `build.sh` in this folder are that project's patch and build script (Emscripten 6.0.0).
- Licence: GNU GPL version 2 or later (`COPYING`). The complete corresponding source is the upstream commit above
  plus `iverilog-wasm.patch`.
- `SHA256SUMS` lists the hashes of the files as vendored.

To rebuild: `bash build.sh` (needs git, make, autoconf, bison, flex, gperf and a C++ compiler; it fetches Emscripten
and Icarus itself), then copy the six `.js`/`.wasm` files here and update `SHA256SUMS`. Run `npm run test:parity`
afterwards: it compares every example against the native `iverilog`/`vvp`.

Limits of this build: only `system.vpi` is linked, so `$sqrt`/`$ln` (v2005_math), VHDL-in-Icarus and other
optional VPI modules are not available; GHDL (VHDL) does not run in the browser.
