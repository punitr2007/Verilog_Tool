# HDL EDA Studio: work log

This log records the redesign of December 2026: why it was done, what changed, and how each change was checked.
It starts with the earlier work the redesign builds on.

- Repository: `Projects/Ideas/Verilog_Tool` (remote `punitr2007/Verilog_Tool`)
- Branch: `redesign/web-ide`, from `main` at `7c080b2`
- Restore point: tag `pre-sequel-removal`, on `7c080b2`
- Date: 2026-12-20

---

## 1. Background: earlier work this builds on

The full session transcript of 2026-09-09 is kept in `docs/history/2026-09-09_session_transcript.md`. These parts
of it matter for the redesign.

| Earlier work | Where | Why it matters now |
| --- | --- | --- |
| VCD `$timescale` parsing (fs to s), `zoomFit()` width, bus and bit drawing fixes | `public/waveform.js` | The parser is kept as it was. Only drawing, theme and cursor code were rewritten. |
| Targeted compilation: only the active design and testbench go to `iverilog`/`ghdl`, not every file in the folder (this fixed "`basic_gates` has already been declared") | `server.js`, `src-tauri/src/lib.rs` | The same rule is used by the browser engine and the rewritten server. |
| `workspace/` with starter examples and the 12 DCS lab experiments (`exp01`–`exp12`), each with a design and a `_tb.v` | `workspace/` | These become the catalogue in the explorer, and the parity test runs on them. |
| `RTLSchematicEngine`: SVG gates, port parsing fix, export without the pan/zoom transform | `public/schematic.js` | The drawing code is kept. Its colours now come from theme tokens. |
| Tauri v2 desktop app (`7801ba0`) | `src-tauri/` | Kept as the third engine. |
| SEQUEL integration, SEQUEL Hub, GitHub Pages and Vercel deployment (`ab4571b`, `2480ce3`, `0ed8c63`, `c925546`, `25d2540`, `7c080b2`) | many | Removed or replaced (see sections 2 and 4). |

The earlier Pages and Vercel attempts could not simulate:
- **GitHub Pages** serves static files only. When `/api/simulate` failed, the app fell back to a canned waveform.
- **Vercel** routed `/api` to a copy of `server.js` that runs native binaries. Vercel functions do not have those binaries.

## 2. What the analysis found (2026-12-20)

1. **The hosted site faked simulation.** `generateClientSideDemoVCD()` (`public/app.js:41-85` at `7c080b2`)
   returned the same clk/pwm/count waveform for any code whenever `/api/simulate` failed, which is always on
   GitHub Pages.
2. **Vercel could not work.** `vercel.json` routed `/api` to the root `app.js`, a byte-identical copy of
   `server.js`. That code runs `iverilog`, `ghdl` and SEQUEL binaries, which serverless functions lack.
3. **The server was unsafe to expose:**
   - `exec()` built shell strings from file and entity names (`server.js` simulate handler);
   - `/api/project/load` and `/api/project/save` accepted any absolute path;
   - `/api/open-gtkwave` started a desktop program;
   - it listened on `0.0.0.0`.
4. **Visible bugs in the running app:**
   - "Simulator Error: width is not defined": `renderAnalogWave()` used an undefined `width`.
   - Every digital signal was drawn as "Analog". A SEQUEL-era guess marked any name containing `ic`, `vc` or `v_` as analog.
   - `parseSEQUEL()` returned nothing.
   - The schematic container collapsed to 22 px high, because the engine set `position: relative` inline.
5. **The desktop app did not compile.** `cargo check` failed with E0505 (use of moved value) in `load_project`
   (`src-tauri/src/lib.rs:106-119`), and the GHDL step ran through `sh -c` with interpolated names.
6. **The UI broke the design rules** (design-taste-frontend, app-screen rules). Before measurements
   (`inspect.mjs --app`, 1440/768/390): **5 FAIL, 2 WARN**.
   - FAILs: emoji in the interface, gradient and glow buttons, text against the screen edge, 290 text blocks under 11 px, no `h1`.
   - WARNs: low-contrast buttons, three typefaces.
   - Source lint: 718 FAIL and 7941 WARN, mostly inside the SEQUEL Hub's animation pages.
7. **Size.** `public/sequel_hub` was 166 MB and `sequel_engine/` 17 MB. Both were uploaded to Pages on every deploy.

## 3. Decisions (user, 2026-12-20)

| Question | Decision |
| --- | --- |
| Hosting | Real Verilog in the browser (Icarus in WebAssembly) on GitHub Pages, plus an optional server for VHDL |
| Theme | Both light and dark, with a toggle |
| Where to work | In place, in `Projects/Ideas/Verilog_Tool`, on a branch |
| SEQUEL | Remove it from the frontend and everywhere else for now, in a way that can be restored |
| Documentation | Everything done, and the earlier work it depends on, written up in this file |

Decisions taken while building. Each was checked against the screenshots.
- **The Verilog/VHDL switch was dropped.** The language comes from the files in the folder. The engine chip names it
  ("Verilog · in browser"), and a VHDL folder with no engine says so.
- **Automatic engine order: desktop, then local server, then browser, then remote server.** A configured remote
  server is used only for what the browser cannot run (VHDL), so Verilog code stays on the visitor's computer.
- **Save on the website** keeps edits in the browser (localStorage) and offers "Download source files". It does not
  pretend to write to disk.

## 4. Changes by phase

### Phase 0: safety and before-state

- Ran `git tag pre-sequel-removal` and `git checkout -b redesign/web-ide`.
- Ran `npm ci --omit=dev`; `node_modules` was missing, so `node server.js` failed with "Cannot find module 'express'".
- Before screenshots and measurements are in `.taste-skill/before/`, which is git-ignored.
- Added `.taste-skill/` to `.gitignore`.

### Phase 2 spike: Icarus Verilog in WebAssembly (go/no-go)

Candidates checked:
- `senolgulgonul/verisim`: prebuilt `ivlpp`/`ivl`/`vvp` wasm, its patch and its build script.
- `noslacklabs/engine-recipe`: a recipe only. It also has an NVC (VHDL) recipe, but no prebuilt files.
- `tinycpu.github.io`: the same files as verisim.

The VeriSim build was vendored into `public/vendor/iverilog/`:
- Icarus 14.0-devel at commit `c7530db`, Emscripten 6.0.0, GPL-2.0-or-later.
- `COPYING`, `iverilog-wasm.patch`, `build.sh`, `SHA256SUMS` and `SOURCE.md` are kept alongside it.

The driver is `public/engines/iverilog-pipeline.js`. It plays the part of the `iverilog` driver:
1. **ivlpp**, given a flags file (`I:/`, `D:__ICARUS__=1`).
2. **ivl**, given an `ivl.conf` that mirrors native `iverilog -g2012`. That conf was captured from the native driver
   with a fake `-B` directory.
3. **vvp** with `-n`, so `$stop` cannot block on stdin.

One real bug was found on the way: `ivlpp` rejects `-I`. Include folders must go through `-F`.

**Result: `node scripts/parity.mjs`: 21 passed, 0 failed.** That covers every Verilog design/testbench pair in
`workspace/`. Each pair produced byte-identical VCD bodies and console output against native Icarus 13.0, ignoring
the `$date` and `$version` headers. Runs take 7–58 ms in WASM. Decision: go.

### Phase 1: SEQUEL removed

Deleted from the tree:
- `public/sequel_hub/` (166 MB), `sequel_engine/` (17 MB), `workspace/06_sequel_buck_ssw/`;
- the Vercel entry points `vercel.json` and `api/index.js`;
- the duplicate root `app.js` (a copy of `server.js`).

In total 737 files were removed from git.

Code changes:
- **`public/schematic.js`:** removed `parseSEQUEL()` and `renderAnalogCircuit()`, and the SEQUEL branch in `render()`.
- **`public/waveform.js`:** removed the name-based "analog" guess. Only VCD `real` variables are analog now.
- **`server.js`, `public/app.js`, `public/index.html`, `public/styles.css`:** rewritten without the SEQUEL mode,
  the Hub, the Ctrl+H shortcut and the SEQUEL examples.
- **`README.md`:** rewritten; it now makes no SEQUEL claims.

`.sim_runtime/` (git-ignored) still holds local SEQUEL run leftovers. Nothing uses it now, and it can be deleted by hand.

### Phase 2: engine layer

- **`public/engines/engines.js`** holds one result shape for every engine and the order in which they are chosen.
  - `BrowserEngine`: a Web Worker, a 10 s watchdog that terminates and respawns the worker, and download progress.
  - `ServerEngine`: same origin, or a URL from Settings or `?server=`; it probes `/api/health`.
  - `DesktopEngine`: Tauri `invoke`.
  - Shared helpers: diagnostics parsing (iverilog `file:line:` and GHDL `file:line:col:`), and `ensureDump()`,
    which adds a dump module to testbenches without `$dumpfile`.
- **`public/engines/wasm-iverilog.worker.js`** downloads the three modules once, with real progress, compiles them
  once, and reuses them for every run.
- **`public/engines/pairs.js`** decides which file is a testbench (`_tb`, `tb_`, `testbench`, `_test`) and which
  design it tests. It is shared by the UI and the parity test.
- `generateClientSideDemoVCD()` is gone. No code path shows a waveform that a simulator did not produce.

### Phase 3: static examples and Pages paths

- **`lib/examples.js`** builds the catalogue from the **git-tracked** folders of `workspace/`. The untracked
  `practice_exps/` and `verilog_exps/` are never published.
- **`scripts/build-examples.mjs`** writes `public/examples/index.json` (19 folders, 44 files, 37 KB). This file is
  git-ignored and built in CI.
- **Paths:** every asset and data URL is relative, so the site works under `/Verilog_Tool/`.
- **`.github/workflows/deploy.yml`** sets up Node, builds the catalogue, then uploads `public/`. The upload is now
  3.2 MB, down from over 170 MB.
- **`package.json`** is now 3.0.0. `main` and `start` point to `server.js`, and `start:public`, `build:examples`
  and `test:parity` were added.

### Phase 4: server hardening, Docker, desktop fixes

`server.js` was rewritten:
- tools run through `execFile` with argument lists; there is no shell anywhere;
- each request gets its own `mkdtemp` folder, which is deleted afterwards;
- file names must match `^[A-Za-z0-9_.-]{1,96}$` and an HDL or data extension;
- the VHDL top entity must match `^[A-Za-z][A-Za-z0-9_]*$`;
- limits: 15 s per compile, 10 s per run, 1 MB per request, 32 files, 256 KB per file;
- temporary paths are stripped from tool messages.

Modes:
- **Local (default):** listens on `127.0.0.1`. It can open and save folders, copies the VCD next to the sources
  for GTKWave, and serves `/examples/index.json` live from disk.
- **`PUBLIC_MODE=1`:** only `/api/health` and `/api/simulate` are open. Runs are limited to 30 per minute per IP,
  and CORS answers only origins in `ALLOWED_ORIGINS`.

Deployment files:
- **`Dockerfile`:** Debian bookworm, `iverilog` 11 and GHDL 2.0, an unprivileged user, and `ulimit -u 256 -f 65536`.
  It uses bash because dash's `ulimit` has no `-u`. That bug was found when the first container exited at once.
- **`.dockerignore`** and **`fly.toml`** (Fly.io app `hdl-eda-studio-sim`; region and app name are only suggestions).

`src-tauri/src/lib.rs`:
- The GHDL steps now call `Command::new("ghdl")` with argument lists, and the entity name is validated.
- The E0505 compile error in `load_project` is fixed.
- `HdlFileInfo` now carries `content`, so the desktop app can open every file of a folder.

`src-tauri/tauri.conf.json`: `beforeBuildCommand` builds the example catalogue, and the version is 3.0.0.

### Phase 5: UI redesign

The process followed the design skill's app-screen rules:
- Data and jobs were inventoried, and the styles dealt with `draw.mjs --app --kind devtools`:
  - dark: style `data-terminal`, seed 837836227;
  - light: style `framed-sheet`, seed 158975858.

Decisions:
- **The screen's question:** "Did my design do what my testbench checks?"
- **The finding line** sits under the title. It reads either "Ran in 17 ms on local server · 5 signals · 160 ns
  simulated", or "2 errors · bin_to_gray.v line 11: syntax error" with a "Go to line 11" action.
- **The face:** the logic-analyser trace green (dark `#46c28a`, light `#1e7b4f`). It is the only data hue: waveform
  levels, the brand mark and the status dot. X is drawn in the negative colour and Z in the warning colour.
- **The signature element:** the output log is linked to the waveform's time.
  - Clicking a printed line moves the cursor to that time.
  - The printed unit is worked out correctly: `%t` prints in the design's smallest precision (or in `$timeformat`
    units), while `%d` with `$time` prints in the testbench's own unit.
  - Moving the cursor highlights the matching line.
  - Checked: the "50000 | 0101 | 0111" line moves the cursor to 50 ns, where `bin=0x5` and `gray=0x7`.
- **Shell:** one structure for both themes. A labelled 240 px explorer holds the brand, the open folder's files
  (Design and Testbench roles), the lab experiments and the starter examples. Theme, Settings and Shortcuts sit at
  its foot. The work is on an inset sheet: title row, finding line, two editors, a draggable splitter, and the
  results with Waveform, Schematic and Console tabs.
  - Dark: the sheet is one step darker than the frame, and the selection is a 1 px accent line.
  - Light: a tinted frame, a white sheet and a 2 px ink underline.
- **Type:** IBM Plex Sans for the interface. IBM Plex Mono only for code, file and signal names, values and the log.
- **Icons:** one inline SVG outline set replaces every emoji.
- **States:** not run yet; first download (with its true size); each stage (preprocess, compile, simulate);
  compile error; engine unavailable; timeout; empty VCD; no testbench in the folder.
- **Phone (≤640 px):** a Design / Testbench / Results switch shows one region at a time. The explorer becomes a
  drawer, and touch targets are 44 px.
- **Tablet (≤1180 px):** the output column folds into the Console tab. At ≤960 px the explorer becomes a drawer.

Files:
- `public/index.html`, `public/styles.css` and `public/app.js`: rewritten.
- `public/waveform.js`: drawing, theme and cursor code rewritten; the parser is unchanged.
- `public/schematic.js`: colours now come from the palette; drawing unchanged.

Fixes made after looking at screenshots:
- the editors collapsed because a hidden grid item shifted every row;
- duplicate `gray`/`bin` rows were ambiguous; names are now scope-qualified (`uut.gray`);
- the schematic container had no height;
- narrow bus segments now fall back to hex without `0x`;
- on the phone, the sheet overflowed and the header wrapped;
- diagnostics are now sorted by line.

**After measurements** (`inspect.mjs --app`, served as on Pages under `/Verilog_Tool/`):

| | Before | After, dark | After, light |
| --- | --- | --- | --- |
| FAIL | 5 | 0 | 0 |
| WARN | 2 | 0 | 0 |
| Typefaces | Inter, JetBrains Mono, Arial | IBM Plex Sans, IBM Plex Mono | same |
| Type sizes | 9–16 px, 8 sizes | 11/12/13/14/18 px | same |

Lint after: 0 FAIL, 21 WARN, all defended:
- **mono:** IBM Plex Mono is used only for code, file names, signal names, values and logs, as the app rules allow.
- **shadow:** shadows appear only on the floating menu and the dialogs; the other hits are inset 1–2 px selection
  and drop lines, not shadows.
- Monaco code lines are marked `data-ui`, the interface-fragment convention. Before that mark the inspector flagged
  a long `$display` line scrolling under the editor's edge.

Critique (app-screens §2.7) of the final screenshots:
1. **The question is answered first.** The finding line and the waveform answer it, and the editors are the biggest
   block before a run.
2. **The edges hold.** One left edge per pane, and the cards end level. Known gap: with few signals, the waveform
   area below the last row is empty. That is honest, because it holds no data.
3. **Colour is on data and status only.** The primary button is ink-filled.
4. **The numbers agree.** The signal count and the simulated time in the finding line come from the same parsed
   VCD as the waveform.
5. **Zeros and dashes read correctly.** Zeros print as 0, and the cursor column shows "–" before any data.
6. **No legend is needed.** The only colour codes are level, X and Z.
7. **Phone:** the explorer folds away, and each view answers its question.

### Release (2026-12-21)

**Website.** `redesign/web-ide` was fast-forwarded into `main` and pushed (`6f068ec`). The Pages workflow
succeeded, and the live site at https://punitr2007.github.io/Verilog_Tool/ was opened in headless Chrome: Verilog
ran in the browser, a removed `;` was reported on line 10, and there were no page errors.

**VHDL server.** App `hdl-eda-studio-sim` in the owner's Fly.io organization (slug `personal`), region `sin` (Mumbai is closed to new machines), one
machine that stops when idle.

Changes made for it:
- **`public/index.html`:** `<meta name="hdl-default-server">` holds the server address. A server in `?server=` or
  in Settings wins over it.
- **`public/engines/engines.js`:** a remote server is contacted only when something needs it, with up to 20 s for a
  stopped machine to wake. Before, it was probed on every page load with a 2.5 s limit, so a sleeping server would
  have left VHDL without an engine. A failed attempt is retried on the next Run.
- **`public/app.js`:** shows "Connecting to the simulation server…" and, on failure, "did not answer. Press Run to
  try again". Opening another folder while waiting cancels the pending run.
- **`server.js`:** the rate limit uses Fly's `Fly-Client-IP` header when running on Fly. Before, all visitors
  behind Fly's proxy shared one limit of 30 runs per minute.

Checked locally: 31 requests from one client gave 30 accepted and one 429 while another client was still accepted;
a server that took 5 s to answer was waited for; a Verilog-only visit made 0 requests to it; a dead address gave
the retry message.

Checked on the deployed server (https://hdl-eda-studio-sim.fly.dev): Icarus 11.0 and GHDL 2.0.0 reported;
`exp09_jk_flipflop` ran in 27 ms and `05_vhdl_logic_gates` in 60 ms; `/api/project/load?path=/etc` gave 403; only
the origin `https://punitr2007.github.io` was allowed. From a stopped machine the first answer took 6.1 s.

### Playground features and the real schematic (2026-12-21)

Asked for: a visible schematic, creating files, and a site that works like EDA Playground. The projects the user
listed were looked at for ideas (Silinx, FPGALab, playhdl, rueda; also VeriSim). No code was taken from them.

**The blank schematic was a bug in this redesign.** The rule `svg { width: 16px; height: 16px }`, meant for icons,
also shrank the schematic to 16 × 16 px. The earlier "fixed" note in this log was wrong: only the height of the
container had been measured, not the drawing.

- **Synthesized schematic** (`public/engines/synth.js`, `synth.worker.js`, `showNetlist()` in `schematic.js`):
  `prep -auto-top; write_json -compat-int` in Yosys 0.72.1309 (YoWASP), drawn by netlistsvg 1.0.2. Everything runs in the
  browser and loads from jsDelivr on first use (about 12 MB). Netlist names come from user code, so only known
  shapes and attributes are copied into the page. The old sketch shows while Yosys loads, if it fails, and for VHDL.
- **elkjs must stay at 0.3.0.** With 0.7.1 and 0.9.3 the picture looks fine but wires end on the wrong pins. Every
  cell pin of all 21 example designs was compared with the netlist: 360 of 360 right with 0.3.0; with 0.9.3 only
  128 were right, 9 were wrong and 223 had no wire end.
- **Projects and files** (`public/projects.js`, `public/app.js`): new project (Verilog or VHDL), new file, rename,
  delete. Stored in the browser. Files that exist in a folder on disk are renamed and deleted there, not here.
- **Several files:** `compileList()` in `public/engines/pairs.js` adds the files that define the modules, packages
  or entities in use, dependencies first. Unrelated files stay out, so the old "already declared" error does not
  return. The server and the desktop app take the same list (`compile`).
- **Share links:** the project is compressed into `#p=…`. Links are checked when opened (names, types, 1 MB limit)
  and never run by themselves, because a local server would run them with the user's rights.
- **Fixed on the way:** an edit made less than 0.4 s before opening another project was lost; full browser storage
  failed silently; the desktop app marked files as saved that it had not written; reopening an example after saving
  showed the old text; Enter in a dialog cancelled it; Escape in Settings could save again.

Checked: `npm test` (7 dependency, 11 project and link checks, 21 parity pairs); in Chrome on a static copy: new
project, new file, two-file run, two-file schematic, reload, rename, delete, share link opened again; on the local
server with a throwaway folder: save, revert, header editing, broken code, SVG and PNG export; three-file VHDL on
GHDL; both starter templates; `cargo check`; design inspector 0 FAIL, 0 WARN in both themes.

### VHDL in the browser, and buses bit by bit (2026-12-21)

- **NVC replaces the Fly.io server.** NVC r1.23.1 in WebAssembly (`public/vendor/nvc/`, 3.3 MB, plus 0.5 MB for the fixed
  and floating point packages when a design uses them) runs VHDL-2008 in the visitor's browser. It was built with the
  noslacklabs/engine-recipe scripts (commit `e68aceb`) in Docker; all four files have the hashes that project
  publishes. `public/engines/nvc-pipeline.js` drives it and `browser.worker.js` now serves both languages. The
  website contacts no simulation server any more; one can still be set in Settings.
- **Compared with GHDL 4.1** (`scripts/parity-vhdl.mjs`, every signal at every time): the VHDL example, the 17
  testbenches of the owner's own lab folder (not published), and fixtures for `numeric_std` with generics,
  `fixed_pkg`, `std_logic_unsigned` and an error. All agree.
- An earlier entry said that no GHDL WebAssembly build exists. One does (UnsignedChad/ghdl-wasm), but it lists full
  simulation as in progress.
- **VHDL runs stop at 1000 ns**, as on the server, because VHDL clocks usually never end. The page now says so when it happens.
- **Buses open bit by bit:** click or tap a bus name in the waveform, or press Enter on it. Bits are numbered as
  declared, move with their bus, and stay open after the next run. x and z are extended as VCD defines.
- **Fixed on the way:** a bus with the value 1 was coloured like a single high bit; the end of long output lines was cut off;
  buses not declared as `[n-1:0]` showed the wrong range; the signal names jumped to the top after reordering.

### An interactive schematic (2026-12-21)

The owner asked for the ideas of VeriView, Naja-schematic, the ROHD Schematic Viewer and Vajra. All four exist; no code
was taken from them. New: `public/engines/netlist.js` (what the netlist says; no drawing), `public/schematic-view.js` (the
tab), and tagged shapes in `schematic.js`.

| Recommendation | Done |
| --- | --- |
| Hierarchy | Double-click opens a submodule, a path leads back; the "Flattened" view opens all in place |
| Highlighting and cones | Click a wire or part; "Trace back" and "Trace forward" stop at registers and ports |
| Links | Part or wire to source line (Yosys `src`), wire to waveform row |
| Several views | As written, Simplified, Gates, Flattened |
| Symbols | Gates, multiplexers, adders and comparisons as symbols; flip-flops with a clock mark; plain names instead of `$adff` |
| Values | Wires coloured and ports labelled at the waveform's cursor; arrows step from change to change |
| Conventions | Inputs left, outputs right, junction dots, thicker buses, widths on ports, both themes |

Not done: revealing logic port by port (tracing covers it for designs of this size), a separate design tree (Find lists
every name), symbols from Liberty files (there is no cell library in this flow), and canvas drawing (SVG is limited to
600 parts per module; the largest example has 225).

- **Values.** Named wires come from the simulation. Others are calculated from their gate, never guessed: registers and
  unknown parts have no value. All calculated values of named wires were compared with Icarus for the 21 examples in the
  four views: 37,602 comparisons, 0 differences. After an edit the values disappear until the next run.
- **A bug in netlistsvg 1.0.2 is patched when it loads.** If a bundle of wires begins with another part's bundle, the
  remaining wires were left out of the drawing. On 400 random netlists 157 drawings lacked wires before the one-line fix and
  none after it. The release of this morning had the bug; its "360 of 360 pins" check could not see it.
- `1'bz` could not be drawn at all; Yosys' `tribuf` pass now makes tri-state buffers of it.
- "Go to line" shows a helper file without making it the design under test.
- One-finger panning works on phones.

**VHDL schematics** are still sketches. `vhd2vl` (VHDL to Verilog, GPL-2.0) is a candidate; it was not tried.

## 5. How the work was verified

| Check | Command or method | Result |
| --- | --- | --- |
| WASM vs native parity | `npm run test:parity` | 21 passed, 0 failed |
| Server, Verilog and VHDL | `POST /api/simulate` with `exp02_subtractors` and `05_vhdl_logic_gates` | both succeed, 11 ms and 90 ms |
| Injection | VHDL entity `a;touch /tmp/pwn`; file names `a;b.v` and `../../etc/x.v` | no shell involved, `/tmp/pwn` not created; bad name returns 400; path reduced to its base name |
| Public mode | `PUBLIC_MODE=1`: `/api/project/load?path=/etc`, `/examples/index.json`, `/api/open-gtkwave` | 403, 403, 403; no CORS header for an unknown origin |
| Docker image | `docker build`; run; simulate `exp09_jk_flipflop` and VHDL; `load?path=/etc` | `{"mode":"public","tools":{"iverilog":"11.0","ghdl":"2.0.0"}}`; both runs succeed; 403 |
| Local mode in the browser | headless Chrome on `http://127.0.0.1:4500/` | runs on the local server; error markers on lines 10–11; VHDL runs; no page errors |
| Pages-like site | `public/` served statically under `/Verilog_Tool/`, no API | Verilog runs in the browser (55–82 ms); VHDL shows the "needs GHDL" state; no page errors |
| Pages-like site plus remote server | `?server=http://127.0.0.1:8099` (Docker) | Verilog stays in the browser; VHDL runs on the server (41 ms) |
| Watchdog | testbench with `$finish` removed | "Timed out · Stopped after 10 s…" at 10.0 s; the next run succeeds (16 ms) |
| Desktop crate | `cargo check` in `src-tauri/` | compiles; it failed before |
| Design gate | `inspect.mjs --app` at 1440, 768 and 390, both themes | 0 FAIL, 0 WARN |

Not verified:
- **The desktop app was not launched (`npm run desktop`).** Only `cargo check` was run; no GUI was available here.

## 6. How to

**Restore SEQUEL** (all of it, or single paths):

```bash
git checkout pre-sequel-removal -- sequel_engine public/sequel_hub workspace/06_sequel_buck_ssw
# the old UI and server that used them:
git show pre-sequel-removal:server.js > server.sequel.js
```

The SEQUEL UI code is in `public/app.js`, `public/index.html` and `public/styles.css` at that tag. It cannot be
dropped back in as-is: the shell was rewritten. Treat it as a reference for a new engine in `public/engines/`.

**Run locally:** `npm install && npm start`, then open http://127.0.0.1:4500.

**Deploy the website:** merge to `main` and push. The workflow builds `examples/index.json` and publishes `public/`.
In the repository settings, Pages must be set to "GitHub Actions".

**Deploy the optional server:** see README, "Optional simulation server". Set `ALLOWED_ORIGINS` to the Pages origin.
Then enter the server URL in Settings, or link to the site with `?server=…`.

**Update the WebAssembly Icarus:** see `public/vendor/iverilog/SOURCE.md`. Rebuild with `build.sh`, replace the six
files, update `SHA256SUMS`, then run `npm run test:parity`.

**Re-measure the design:**

```bash
node ~/.claude/skills/design-taste-frontend/scripts/inspect.mjs --app "http://127.0.0.1:4500/?theme=dark"
```

## 7. Open items and known limits

- **Schematics for VHDL are still sketches.** Yosys reads VHDL only with a GHDL plugin that has no browser build.
- **Your projects live in one browser.** Clearing its data deletes them. A share link or "Download source files" is the backup.
- **Desktop releases are not set up.** Phase 7 of the plan (a `tauri-action` workflow on `v*` tags) is not started.
- **Root files from earlier sessions** (`demo_logo.png`, `basic_gates_rtl.png`, `basic_gates_rtl.svg`) are no longer
  referenced and were left in place for the owner to decide.
- **The waveform panel can be mostly empty.** With few signals, the area under the last row is blank. The splitter
  resizes it.
- **Sample content:** none. All examples are the existing `workspace/` files.
