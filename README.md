# HDL EDA Studio

Write Verilog or SystemVerilog, simulate it with Icarus Verilog, and read the waveform, the output and an RTL
schematic side by side. It runs three ways:

| Where | Verilog | VHDL | Your files |
| --- | --- | --- | --- |
| **The website** (GitHub Pages) | Icarus Verilog compiled to WebAssembly, running in your browser | Only with a simulation server set in Settings | Picked from your computer; edits stay in the browser |
| **Locally** (`npm start`) | Native `iverilog` + `vvp` | Native GHDL | Any folder on your computer, saved to disk |
| **Desktop app** (Tauri) | Native `iverilog` + `vvp` | Native GHDL | Any folder, native folder picker |

The top bar always shows which engine runs your code. Nothing is simulated with made-up data: if no engine can run
a language here, the IDE says so.

![The IDE in the dark theme: explorer, design and testbench editors, waveform with output log](docs/images/ide-dark.jpg)

## What it does

- **Two editors** (Monaco): the design under test and its testbench, with syntax colouring for Verilog,
  SystemVerilog and VHDL. Compile errors are underlined on their line; "Go to line" jumps there.
- **Real simulation.** Icarus Verilog (`-g2012`) or GHDL (`--std=08`). The browser build gives the same waveform
  and console output as native Icarus on every example in `workspace/` (checked by `npm run test:parity`).
- **Waveform viewer:** buses in hex, decimal or binary; X and Z marked in their own colours; zoom with
  Ctrl + wheel; drag signals to reorder; filter by name; export PNG or download the VCD.
- **Output linked to time:** click a line the testbench printed (`$monitor`, `$display`) and the waveform cursor
  moves to that simulation time; move the cursor and the matching line is highlighted.
- **RTL schematic** drawn from the design source (a pattern parser for gates, flip-flops, counters, multiplexers; it
  is not synthesis), exportable as SVG or PNG.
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

Verilog runs in the visitor's browser: the first run downloads Icarus Verilog (about 2.8 MB, cached after that).
Code is not uploaded anywhere.

## Optional simulation server (VHDL on the website)

GHDL does not run in a browser. To offer VHDL on the website, run the server in public mode somewhere and enter its
address in Settings (or open the site with `?server=https://…`).

```bash
docker build -t hdl-eda-studio-server .
docker run -p 8080:8080 -e ALLOWED_ORIGINS=https://<your-user>.github.io hdl-eda-studio-server
```

`fly.toml` deploys the same image to Fly.io (`fly apps create <name>`, set `app` in the file, then `fly deploy --ha=false`). In public mode
the server:

- offers only `GET /api/health` and `POST /api/simulate`; opening, saving and GTKWave are off;
- writes each request's files to its own temporary folder, runs the tools without a shell, and deletes the folder;
- stops compiles after 15 s and runs after 10 s, caps requests at 1 MB and 30 runs per minute per address;
- answers cross-origin requests only from `ALLOWED_ORIGINS`.

## Project layout

```
public/                  the IDE (static; this is what GitHub Pages serves)
  index.html, styles.css, app.js
  engines/               engine selection, the WebAssembly worker, file pairing
  vendor/iverilog/       Icarus Verilog for the browser (GPL-2.0, see SOURCE.md)
  waveform.js            VCD parser and waveform canvas
  schematic.js           RTL schematic (SVG)
server.js                local server and public simulation server
lib/examples.js          builds the example catalogue from workspace/
scripts/                 build-examples.mjs, parity.mjs
src-tauri/               desktop app (Rust)
workspace/               lab experiments and starter examples
docs/WORKLOG.md          what changed, why, and how it was checked
```

## Licence

MIT for this project (`LICENSE`). The vendored Icarus Verilog WebAssembly build in `public/vendor/iverilog/` is
GPL-2.0-or-later; its source and build recipe are listed in `public/vendor/iverilog/SOURCE.md`.
