# HDL EDA Studio

Write Verilog or SystemVerilog, simulate it with Icarus Verilog, and read the waveform, the output and an RTL
schematic side by side. It runs three ways:

| Where | Verilog | VHDL | Your files |
| --- | --- | --- | --- |
| **The website** (GitHub Pages) | Icarus Verilog compiled to WebAssembly, running in your browser | NVC compiled to WebAssembly, running in your browser | Picked from your computer; edits stay in the browser |
| **Locally** (`npm start`) | Native `iverilog` + `vvp` | Native GHDL | Any folder on your computer, saved to disk |
| **Desktop app** (Tauri) | Native `iverilog` + `vvp` | Native GHDL | Any folder, native folder picker |

The top bar always shows which engine runs your code. Nothing is simulated with made-up data: if no engine can run
a language here, the IDE says so.

![The IDE in the dark theme: explorer, design and testbench editors, waveform with output log](docs/images/ide-dark.jpg)

## What it does

- **Two editors** (Monaco): the design under test and its testbench, with syntax colouring for Verilog,
  SystemVerilog and VHDL. Compile errors are underlined on their line; "Go to line" jumps there.
- **Real simulation.** Icarus Verilog (`-g2012`) for Verilog; NVC (website) or GHDL (locally) for VHDL-2008. `npm test`
  checks that the browser builds give the same results as native Icarus and GHDL. VHDL runs stop at 1000 ns.
- **Waveform viewer:** buses in hex, decimal or binary, and bit by bit when you click their name; X and Z marked in their own colours; zoom with
  Ctrl + wheel; drag signals to reorder; filter by name; export PNG or download the VCD.
- **Output linked to time:** click a line the testbench printed (`$monitor`, `$display`) and the waveform cursor
  moves to that simulation time; move the cursor and the matching line is highlighted.
- **Synthesized RTL schematic** for Verilog, made by Yosys in your browser:
  - four views: as written, simplified, gates, and flattened;
  - double-click a submodule to open it; the path at the bottom leads back;
  - wires show their value at the waveform's cursor (green is 1), and the arrows step to the next change;
  - click a wire or part to highlight it, trace what decides it or what it affects, jump to its source line, or
    show it in the waveform. Find jumps to a name;
  - export as SVG or PNG.

  The first use downloads about 12 MB. VHDL gets a quick sketch from the source text instead.
- **Your own projects:** New project starts with a working design and testbench. Add, rename and delete files. Modules
  in other files are found and compiled automatically. Projects are kept in the browser.
- **Share links:** "Copy share link" (⋯ menu) packs the whole project into the address. No account, nothing stored on
  a server. A shared project does not run until you press Run.
- **The 12 DCS lab experiments** (adders, subtractors, comparator, code converters, decoders, multiplexer, J-K
  flip-flop, shift register, counters) and 7 starter examples, one click each.
- **Light and dark themes**, keyboard shortcuts (Ctrl+Enter run, Ctrl+S save, Ctrl+O open, Ctrl+B explorer), and a
  phone layout.

![The same screen in the light theme](docs/images/ide-light.jpg)

## Run it locally

Needs Node 18+ and Icarus Verilog; GHDL for VHDL; GTKWave if you want to open waveforms in it.

```bash
npm install
npm start            # http://127.0.0.1:4500
```

The local server listens on 127.0.0.1 only, because it can read and write folders on your computer.
`./launch.sh` starts it and opens the browser.

## Desktop app

```bash
npm run desktop          # development
npm run desktop:build    # installers in src-tauri/target/release/bundle/
```

## The website (GitHub Pages)

`.github/workflows/deploy.yml` publishes `public/` on every push to `main`. It first runs
`node scripts/build-examples.mjs`, which writes `public/examples/index.json` from the tracked folders in
`workspace/`. Only folders committed to git are published.

Simulations run in the visitor's browser: the first run downloads the simulator (about 3 MB each for Verilog and VHDL,
cached after that).
Code is not uploaded anywhere.

## Optional simulation server

The website does not need one. To run native Icarus and GHDL for others, run the server in public mode somewhere, enter
its address in Settings and choose "Prefer the server".

```bash
docker build -t hdl-eda-studio-server .
docker run -p 8080:8080 -e ALLOWED_ORIGINS=https://<your-user>.github.io hdl-eda-studio-server
```

In public mode
the server:

- offers only `GET /api/health` and `POST /api/simulate`; opening, saving and GTKWave are off;
- writes each request's files to its own temporary folder, runs the tools without a shell, and deletes the folder;
- stops compiles after 15 s and runs after 10 s, caps requests at 1 MB and 30 runs per minute per address;
- answers cross-origin requests only from `ALLOWED_ORIGINS`.

## Project layout

```
public/                  the IDE (static; this is what GitHub Pages serves)
  index.html, styles.css, app.js
  projects.js            your projects and share links
  engines/               engine selection, simulation and synthesis workers, file dependencies
  vendor/iverilog/       Icarus Verilog for the browser (GPL-2.0, see SOURCE.md)
  vendor/nvc/            NVC, the VHDL simulator, for the browser (GPL-3.0, see SOURCE.md)
  waveform.js            VCD parser and waveform canvas
  schematic.js           schematic drawing (SVG): quick sketch and synthesized netlist
  schematic-view.js      schematic tab: views, submodules, tracing, values, links
server.js                local server and public simulation server
lib/examples.js          builds the example catalogue from workspace/
scripts/                 build-examples.mjs and the tests (`npm test`)
src-tauri/               desktop app (Rust)
workspace/               lab experiments and starter examples
docs/WORKLOG.md          what changed, why, and how it was checked
```

## Licence

MIT for this project (`LICENSE`). The vendored Icarus Verilog WebAssembly build in `public/vendor/iverilog/` is
GPL-2.0-or-later; its source and build recipe are listed in `public/vendor/iverilog/SOURCE.md`. NVC in
`public/vendor/nvc/` is GPL-3.0-or-later, see its `SOURCE.md`. Loaded from a CDN when
needed: Monaco (MIT), Yosys from YoWASP (ISC), netlistsvg (MIT), elkjs (EPL).
