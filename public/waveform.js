/**
 * Waveform viewer: VCD parser and canvas renderer.
 *
 * Colours come from the page's CSS custom properties (--wave-*), read by applyTheme(),
 * so the viewer follows the light and dark themes. Features: drag-and-drop signal
 * order, filter, radix, zoom (Ctrl/Alt + wheel), a cursor with values per signal, and
 * PNG export. setCursor() lets the console move the cursor to a simulation time.
 */
class WaveformEngine {
  constructor(canvasContainer, signalListContainer, timelineHeader) {
    this.canvasContainer = canvasContainer;
    this.signalListContainer = signalListContainer;
    this.timelineHeader = timelineHeader;

    this.signals = [];        // every parsed signal
    this.visibleSignals = []; // signals that pass the filter
    this.filterQuery = '';
    this.byPath = new Map();
    this.expanded = new Set(); // names of the buses shown bit by bit; kept from run to run

    this.timeScale = 'ns';    // display unit chosen by parseVCD
    this.minTime = 0;
    this.maxTime = 100;
    this.cursorTime = 0;

    this.baseZoom = 15;
    this.zoom = 15;           // pixels per display unit
    this.scrollLeft = 0;
    this.rowHeight = 32;
    this.headerHeight = 28;

    this.radixMode = 'hex';
    this.hoveredSignalIndex = -1;
    this.onCursorChange = null; // (timeInDisplayUnits) => void

    this.applyTheme();
    this.initDOM();
    this.bindEvents();
  }

  applyTheme() {
    const css = getComputedStyle(document.documentElement);
    const v = (name, fallback) => (css.getPropertyValue(name).trim() || fallback);
    this.theme = {
      bg: v('--wave-bg', '#131217'),
      header: v('--wave-header', '#171719'),
      grid: v('--wave-grid', '#1f1e23'),
      rule: v('--wave-rule', '#1b1a1f'),
      hover: v('--wave-hover', 'rgba(255,255,255,0.04)'),
      trace: v('--wave-trace', '#46c28a'),
      traceFill: v('--wave-trace-fill', 'rgba(70,194,138,0.14)'),
      bus: v('--wave-bus', '#e6e6e8'),
      busFill: v('--wave-bus-fill', 'rgba(255,255,255,0.04)'),
      unknown: v('--wave-x', '#e5566f'),
      highZ: v('--wave-z', '#d9a441'),
      cursor: v('--wave-cursor', '#ffffff'),
      text: v('--text', '#ffffff'),
      muted: v('--muted', '#8a8c92'),
      mono: v('--font-mono', '"IBM Plex Mono", monospace')
    };
  }

  initDOM() {
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d');
    this.canvas.className = 'waveform-canvas';
    this.canvasContainer.innerHTML = '';
    this.canvasContainer.appendChild(this.canvas);

    this.headerCanvas = document.createElement('canvas');
    this.headerCtx = this.headerCanvas.getContext('2d');
    this.headerCanvas.className = 'timeline-canvas';
    this.timelineHeader.innerHTML = '';
    this.timelineHeader.appendChild(this.headerCanvas);
  }

  bindEvents() {
    window.addEventListener('resize', () => { this.resize(); this.render(); });

    const handleScrub = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const t = Math.max(this.minTime, Math.min(this.maxTime, x / this.zoom));
      this.setCursor(Math.round(t * 1000) / 1000, { notify: true });

      const y = e.clientY - rect.top;
      const rowIndex = Math.floor(y / this.rowHeight);
      this.setHoveredRow(rowIndex >= 0 && rowIndex < this.visibleSignals.length ? rowIndex : -1);
      this.render();
    };

    let isMouseDown = false;
    this.canvasContainer.addEventListener('pointerdown', (e) => { isMouseDown = true; handleScrub(e); });
    window.addEventListener('pointerup', () => { isMouseDown = false; });
    this.canvasContainer.addEventListener('pointermove', (e) => {
      if (isMouseDown || e.pointerType === 'mouse') handleScrub(e);
    });
    this.canvasContainer.addEventListener('pointerleave', () => { this.setHoveredRow(-1); this.render(); });

    this.canvasContainer.addEventListener('scroll', () => {
      this.scrollLeft = this.canvasContainer.scrollLeft;
      this.timelineHeader.scrollLeft = this.scrollLeft;
      this.signalListContainer.scrollTop = this.canvasContainer.scrollTop;
    });

    this.canvasContainer.addEventListener('wheel', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        this.setZoom(this.zoom * (e.deltaY < 0 ? 1.25 : 0.8));
      }
    }, { passive: false });
  }

  setHoveredRow(index) {
    if (this.hoveredSignalIndex === index) return;
    this.hoveredSignalIndex = index;
    this.signalListContainer.querySelectorAll('.signal-row').forEach((row, i) => {
      row.classList.toggle('highlighted', i === index);
    });
  }

  /** Move the cursor (time in display units). notify: tell onCursorChange. scroll: bring it into view. */
  setCursor(t, { notify = false, scroll = false } = {}) {
    this.cursorTime = Math.max(this.minTime, Math.min(this.maxTime, t));
    if (scroll) {
      const x = this.cursorTime * this.zoom;
      const vp = this.canvasContainer;
      if (x < vp.scrollLeft + 40 || x > vp.scrollLeft + vp.clientWidth - 40) vp.scrollLeft = Math.max(0, x - vp.clientWidth / 2);
    }
    this.render();
    this.updateSignalValuesAtCursor();
    if (notify && this.onCursorChange) this.onCursorChange(this.cursorTime);
  }

  setFilter(query) {
    this.filterQuery = (query || '').toLowerCase().trim();
    this.refreshVisible();
    this.renderSignalList();
    this.resize();
    this.render();
  }

  setZoom(newZoom) {
    this.zoom = Math.max(0.001, Math.min(2000, newZoom));
    this.updateZoomIndicator();
    this.resize();
    this.render();
  }

  zoomFit() {
    const availableWidth = Math.max(200, (this.canvasContainer.clientWidth || 800) - 24);
    const duration = Math.max(0.1, this.maxTime - this.minTime);
    this.zoom = Math.max(0.01, availableWidth / duration);
    this.updateZoomIndicator();
    this.resize();
    this.render();
  }

  updateZoomIndicator() {
    const el = document.getElementById('zoom-indicator-text');
    if (el) el.textContent = `${Math.max(1, Math.round((this.zoom / this.baseZoom) * 100))}%`;
  }

  setRadix(radix) {
    this.radixMode = radix;
    this.render();
    this.updateSignalValuesAtCursor();
  }

  /** Scroll a signal from byPath into view and mark it. */
  reveal(signal) {
    const shown = this.signals.find((s) => s === signal) || this.signals.find((s) => s.id === signal.id);
    if (!shown) return;
    this.setFilter('');
    const row = this.visibleSignals.indexOf(shown);
    this.canvasContainer.scrollTop = row * this.rowHeight - this.canvasContainer.clientHeight / 2;
    this.signalListContainer.scrollTop = this.canvasContainer.scrollTop;
    this.setHoveredRow(row);
    this.render();
  }

  clear() {
    this.byPath = new Map();
    this.signals = [];
    this.visibleSignals = [];
    this.renderSignalList();
    this.resize();
    this.render();
  }

  parseVCD(vcdText) {
    if (!vcdText || typeof vcdText !== 'string') return false;

    this.signals = [];
    const idMap = new Map();
    const lines = vcdText.split('\n');
    let currentTime = 0;
    let maxTimeFound = 0;
    let currentScope = [];
    let inDefinitions = true;

    // 1. Extract timescale across multi-line or single-line declarations
    let timescaleUnit = 'ns';
    let timescaleMultiplier = 1;
    
    // Match variations like: $timescale 1ns $end, $timescale\n  100ps\n$end, $timescale 1 ps $end
    const timescaleMatch = vcdText.match(/\$timescale\s+([0-9]+)?\s*([a-zA-Z]+)\s*\$end/i);
    if (timescaleMatch) {
      timescaleMultiplier = parseInt(timescaleMatch[1] || '1', 10);
      timescaleUnit = (timescaleMatch[2] || 'ns').toLowerCase();
    }

    const unitToSec = {
      's': 1,
      'ms': 1e-3,
      'us': 1e-6,
      'ns': 1e-9,
      'ps': 1e-12,
      'fs': 1e-15
    };
    const tickInSeconds = (timescaleMultiplier || 1) * (unitToSec[timescaleUnit] || 1e-9);

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i].trim();
      if (!line) continue;

      // Definitions stage
      if (inDefinitions) {
        if (line.startsWith('$scope')) {
          const parts = line.split(/\s+/);
          if (parts[2]) currentScope.push(parts[2]);
        } else if (line.startsWith('$upscope')) {
          currentScope.pop();
        } else if (line.startsWith('$var')) {
          const parts = line.split(/\s+/);
          const type = (parts[1] || '').toLowerCase();
          const width = parseInt(parts[2], 10) || 1;
          const id = parts[3];
          const name = parts[4];
          const bitRange = parts[5] && parts[5].startsWith('[') ? parts[5] : '';
          const scopeStr = currentScope.length ? currentScope.join('.') : '';
          const fullName = (scopeStr ? scopeStr + '.' : '') + name + (bitRange ? ' ' + bitRange : '');

          const isRealType = type === 'real' || type === 'analog';
          const sigObj = {
            id,
            name: fullName,
            shortName: name + (bitRange ? ' ' + bitRange : ''),
            scope: scopeStr,
            depth: currentScope.length,
            width,
            type,
            isAnalog: isRealType,
            changes: []
          };

          this.signals.push(sigObj);

          if (!idMap.has(id)) {
            idMap.set(id, []);
          }
          idMap.get(id).push(sigObj);
        } else if (line.startsWith('$enddefinitions')) {
          inDefinitions = false;
        }
        continue;
      }

      // Value Dump Stage
      if (line.startsWith('#')) {
        currentTime = parseInt(line.substring(1), 10);
        if (currentTime > maxTimeFound) maxTimeFound = currentTime;
      } else if (line.startsWith('$dumpvars') || line.startsWith('$end') || line.startsWith('$comment') || line.startsWith('$dumpall')) {
        continue;
      } else if (line.startsWith('r') || line.startsWith('R')) {
        // Real / Floating Point Analog VCD Dump (e.g. r12.45 !)
        const parts = line.substring(1).trim().split(/\s+/);
        const val = parseFloat(parts[0]);
        const id = parts[1];
        const sigList = idMap.get(id);
        if (sigList) {
          sigList.forEach(s => {
            s.isAnalog = true;
            s.changes.push({ time: currentTime, val: isNaN(val) ? 0 : val });
          });
        }
      } else if (line.startsWith('b') || line.startsWith('B')) {
        const parts = line.split(/\s+/);
        const rawVal = parts[0].substring(1);
        const id = parts[1];
        const sigList = idMap.get(id);
        if (sigList) {
          sigList.forEach(s => {
            s.changes.push({ time: currentTime, val: rawVal.toLowerCase() });
          });
        }
      } else if (line.length >= 2) {
        const val = line[0].toLowerCase();
        const id = line.substring(1).trim();
        const sigList = idMap.get(id);
        if (sigList) {
          sigList.forEach(s => s.changes.push({ time: currentTime, val }));
        }
      }
    }

    // Determine optimal human display unit (ps, ns, us, ms, s)
    const totalSimDurationSec = maxTimeFound * tickInSeconds;
    let displayUnit = 'ns';
    let scaleToDisplay = 1;

    if (totalSimDurationSec === 0) {
      displayUnit = timescaleUnit || 'ns';
      scaleToDisplay = 1;
    } else if (totalSimDurationSec < 1e-9) {
      displayUnit = 'ps';
      scaleToDisplay = tickInSeconds / 1e-12;
    } else if (totalSimDurationSec < 1e-6) {
      displayUnit = 'ns';
      scaleToDisplay = tickInSeconds / 1e-9;
    } else if (totalSimDurationSec < 1e-3) {
      displayUnit = 'us';
      scaleToDisplay = tickInSeconds / 1e-6;
    } else if (totalSimDurationSec < 1) {
      displayUnit = 'ms';
      scaleToDisplay = tickInSeconds / 1e-3;
    } else {
      displayUnit = 's';
      scaleToDisplay = tickInSeconds / 1;
    }

    this.timeScale = displayUnit;

    // Scale all changes to the display unit
    this.signals.forEach(sig => {
      sig.changes.forEach(c => {
        c.time = Math.round(c.time * scaleToDisplay * 1000000) / 1000000;
      });

      // Only VCD `real` variables are analog. (A name-based guess that marked any net
      // containing "ic", "vc" or "v_" as analog was removed with SEQUEL: it turned
      // ordinary digital nets into analog traces.)

      // If analog, convert all string changes to numbers and compute min / max span
      if (sig.isAnalog && sig.changes.length > 0) {
        let min = Infinity;
        let max = -Infinity;
        sig.changes.forEach(c => {
          let numVal = typeof c.val === 'number' ? c.val : parseFloat(c.val);
          if (isNaN(numVal) && typeof c.val === 'string') {
            const clean = c.val.replace(/^b/i, '');
            const parsedInt = parseInt(clean, 2);
            if (!isNaN(parsedInt)) numVal = parsedInt / 1000.0;
          }
          if (isNaN(numVal)) numVal = 0;
          c.val = numVal;
          if (numVal < min) min = numVal;
          if (numVal > max) max = numVal;
        });

        sig.minVal = isFinite(min) ? min : 0;
        sig.maxVal = isFinite(max) ? max : 1;
        if (sig.maxVal === sig.minVal) {
          sig.minVal -= (Math.abs(sig.maxVal) * 0.2 || 1);
          sig.maxVal += (Math.abs(sig.maxVal) * 0.2 || 1);
        }
      }
    });

    // Every signal by full name, before duplicates are dropped: the schematic looks values up here.
    this.byPath = new Map(this.signals.map((s) => [`${s.scope}.${s.shortName.replace(/\s*\[[^\]]*\]$/, '')}`, s]));

    // Deduplicate nets sharing the same VCD id while preserving clear names
    const seenIds = new Set();
    const seenNames = new Set();
    const uniqueSignals = [];
    this.signals.sort((a, b) => a.depth - b.depth);

    for (const sig of this.signals) {
      const key = `${sig.shortName}#${sig.id}`;
      if (!seenNames.has(sig.shortName) || !seenIds.has(sig.id)) {
        seenNames.add(sig.shortName);
        seenIds.add(sig.id);
        uniqueSignals.push(sig);
      }
    }
    this.signals = uniqueSignals.length > 0 ? uniqueSignals : this.signals;
    this.refreshVisible();

    this.minTime = 0;
    this.maxTime = maxTimeFound > 0 ? (Math.round(maxTimeFound * scaleToDisplay * 1000000) / 1000000) : 40;
    this.cursorTime = 0;

    this.renderSignalList();
    this.zoomFit();
    return true;
  }

  formatValue(val, width, radix = this.radixMode, sig = null) {
    if (val === null || val === undefined) return 'x';

    // `real` signals
    if (typeof val === 'number' || (sig && sig.isAnalog)) {
      const num = typeof val === 'number' ? val : parseFloat(val);
      if (isNaN(num)) return 'x';
      if (num === 0) return '0';
      if (Math.abs(num) >= 100) return num.toFixed(1);
      if (Math.abs(num) >= 0.001) return num.toFixed(3);
      return num.toExponential(2);
    }

    if (val === 'x' || val === 'z') return val.toUpperCase();
    if (width === 1) return val;

    // A bus with any x or z bit shows its bits rather than a number.
    if (/[xz]/i.test(String(val))) return WaveformEngine.padBits(val, width).toUpperCase();
    try {
      const num = BigInt('0b' + (String(val) || '0'));
      if (radix === 'hex') return '0x' + num.toString(16).toUpperCase().padStart(Math.ceil(width / 4), '0');
      if (radix === 'dec') return num.toString(10);
      if (radix === 'ascii') return String.fromCharCode(Number(num & 0xFFn)) || String(val);
      return String(val).padStart(width, '0');
    } catch (e) {
      return String(val);
    }
  }

  getValueAtTime(signal, t) {
    if (!signal.changes || signal.changes.length === 0) return 'x';

    if (signal.isAnalog) {
      const changes = signal.changes;
      if (t <= changes[0].time) return changes[0].val;
      if (t >= changes[changes.length - 1].time) return changes[changes.length - 1].val;
      for (let i = 0; i < changes.length - 1; i++) {
        const c1 = changes[i];
        const c2 = changes[i + 1];
        if (t >= c1.time && t <= c2.time) {
          const dt = c2.time - c1.time;
          const ratio = dt > 0 ? (t - c1.time) / dt : 0;
          return c1.val + ratio * (c2.val - c1.val);
        }
      }
      return changes[changes.length - 1].val;
    }

    let lastVal = signal.changes[0].val;
    for (let i = 0; i < signal.changes.length; i++) {
      if (signal.changes[i].time <= t) lastVal = signal.changes[i].val;
      else break;
    }
    return lastVal;
  }

  /** Move a signal before or after another one. Bit rows belong to their bus and move with it. */
  reorderSignals(fromIndex, toIndex, isAfter) {
    const moved = this.visibleSignals[fromIndex];
    const row = this.visibleSignals[toIndex];
    if (!moved || !row || moved.parent) return;
    const target = row.parent || row;
    if (target === moved) return;
    this.signals.splice(this.signals.indexOf(moved), 1);
    this.signals.splice(this.signals.indexOf(target) + (isAfter || row.parent ? 1 : 0), 0, moved);
    this.refreshVisible();
    this.renderSignalList();
    this.render();
  }

  /** Rows to show: the signals that pass the filter, each opened bus followed by its bits. */
  refreshVisible() {
    const q = this.filterQuery;
    this.visibleSignals = this.signals
      .filter((s) => !q || s.shortName.toLowerCase().includes(q) || s.name.toLowerCase().includes(q))
      .flatMap((s) => (this.expanded.has(s.name) ? [s, ...(s.bits = s.bits || WaveformEngine.bitSignals(s))] : [s]));
  }

  toggleBits(sig) {
    if (sig.isAnalog || sig.width < 2) return;
    if (!this.expanded.delete(sig.name)) this.expanded.add(sig.name);
    this.refreshVisible();
    this.renderSignalList();
    this.resize();
    this.render();
    // The rows were rebuilt: keep the keyboard where it was.
    this.signalListContainer.children[this.visibleSignals.indexOf(sig)].querySelector('.sig-toggle').focus({ preventScroll: true });
  }

  /** A VCD bus value at full width. VCD drops leading digits: x and z extend as themselves, 0 and 1 as 0. */
  static padBits(val, width) {
    const v = String(val);
    return v.padStart(width, v[0] === 'x' || v[0] === 'z' ? v[0] : '0');
  }

  /** One 1-bit signal per bit of a bus, leftmost first, numbered as declared ([3:0], [0:7], [7:4]). */
  static bitSignals(sig) {
    const range = sig.shortName.match(/\[(-?\d+):(-?\d+)\]$/);
    const left = range ? Number(range[1]) : sig.width - 1;
    const step = range && Number(range[2]) > left ? 1 : -1;
    const base = sig.shortName.replace(/\s*\[[^\]]*\]$/, '');
    return Array.from({ length: sig.width }, (_, i) => {
      const changes = [];
      for (const c of sig.changes) {
        const val = WaveformEngine.padBits(c.val, sig.width)[i];
        if (!changes.length || changes[changes.length - 1].val !== val) changes.push({ time: c.time, val });
      }
      const label = `[${left + i * step}]`;
      return { parent: sig, label, name: `${sig.scope ? `${sig.scope}.` : ''}${base}${label}`, shortName: base + label, scope: sig.scope, width: 1, isAnalog: false, changes };
    });
  }

  renderSignalList() {
    this.signalListContainer.innerHTML = '';
    if (this.visibleSignals.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'signal-empty';
      empty.textContent = this.signals.length === 0 ? 'No signals yet.' : 'No signal matches the filter.';
      this.signalListContainer.appendChild(empty);
      return;
    }

    this.visibleSignals.forEach((sig, idx) => {
      const item = document.createElement('div');
      item.className = 'signal-row';
      item.style.height = `${this.rowHeight}px`;
      item.draggable = !sig.parent;
      item.dataset.index = idx;
      const isBus = !sig.isAnalog && sig.width > 1;
      const open = isBus && this.expanded.has(sig.name);
      item.title = sig.parent ? sig.name : `${sig.name}: ${isBus ? `click to ${open ? 'hide' : 'show'} its bits, ` : ''}drag to reorder`;
      item.classList.toggle('bus', isBus);
      item.classList.toggle('bit', Boolean(sig.parent));

      const kind = sig.isAnalog ? 'real' : isBus ? (sig.shortName.match(/\[[^\]]*\]$/) || [`[${sig.width - 1}:0]`])[0] : '';
      const tag = isBus ? 'button' : 'span';
      item.innerHTML = `
        <span class="drag-handle" aria-hidden="true"></span>
        <${tag} class="sig-name-text${isBus ? ' sig-toggle' : ''}"></${tag}>
        <span class="sig-width"></span>
        <span class="sig-value-text" id="sig-val-${idx}">–</span>`;
      // Name relative to the top scope: "uut.gray" for the design's net, "gray" for the testbench's.
      const scopeTail = sig.scope.split('.').slice(1).join('.');
      const bare = sig.shortName.replace(/\s*\[.*\]$/, '');
      item.querySelector('.sig-name-text').textContent = sig.parent ? sig.label : scopeTail ? `${scopeTail}.${bare}` : bare;
      if (isBus) {
        item.querySelector('.sig-toggle').setAttribute('aria-expanded', String(open));
        item.addEventListener('click', () => this.toggleBits(sig));
      }
      item.querySelector('.sig-width').textContent = kind;

      item.addEventListener('mouseenter', () => { this.setHoveredRow(idx); this.render(); });

      item.addEventListener('dragstart', (e) => {
        item.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(idx));
      });
      item.addEventListener('dragend', () => {
        item.classList.remove('dragging');
        this.signalListContainer.querySelectorAll('.signal-row').forEach((r) => r.classList.remove('drop-before', 'drop-after'));
      });
      item.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const rect = item.getBoundingClientRect();
        const before = e.clientY < rect.top + rect.height / 2;
        item.classList.toggle('drop-before', before);
        item.classList.toggle('drop-after', !before);
      });
      item.addEventListener('dragleave', () => item.classList.remove('drop-before', 'drop-after'));
      item.addEventListener('drop', (e) => {
        e.preventDefault();
        const fromIndex = parseInt(e.dataTransfer.getData('text/plain'), 10);
        const rect = item.getBoundingClientRect();
        const isAfter = e.clientY >= rect.top + rect.height / 2;
        if (!isNaN(fromIndex) && fromIndex !== idx) this.reorderSignals(fromIndex, idx, isAfter);
        item.classList.remove('drop-before', 'drop-after');
      });

      this.signalListContainer.appendChild(item);
    });
    this.signalListContainer.scrollTop = this.canvasContainer.scrollTop; // rebuilding the rows reset it
    this.updateSignalValuesAtCursor();
  }

  updateSignalValuesAtCursor() {
    this.visibleSignals.forEach((sig, idx) => {
      const el = document.getElementById(`sig-val-${idx}`);
      if (!el) return;
      const rawVal = this.getValueAtTime(sig, this.cursorTime);
      el.textContent = this.formatValue(rawVal, sig.width, this.radixMode, sig);
      let state = 'val-low';
      if (rawVal === '1' && sig.width === 1) state = 'val-high';
      else if (rawVal === 'x' || /x/i.test(String(rawVal))) state = 'val-x';
      else if (rawVal === 'z' || /z/i.test(String(rawVal))) state = 'val-z';
      el.className = `sig-value-text ${state}`;
    });
    const cursorTimeEl = document.getElementById('cursor-time-display');
    if (cursorTimeEl) cursorTimeEl.textContent = `${this.formatTime(this.cursorTime)} ${this.timeScale}`;
  }

  formatTime(t) {
    return String(Math.round(t * 1000) / 1000);
  }

  resize() {
    const vpW = this.canvasContainer.clientWidth || 0;
    const totalWidth = Math.max(vpW, (this.maxTime - this.minTime) * this.zoom + 24);
    const totalHeight = Math.max(this.canvasContainer.clientHeight || 0, this.visibleSignals.length * this.rowHeight);

    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, totalWidth * dpr);
    this.canvas.height = Math.max(1, totalHeight * dpr);
    this.canvas.style.width = `${totalWidth}px`;
    this.canvas.style.height = `${totalHeight}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.headerCanvas.width = Math.max(1, totalWidth * dpr);
    this.headerCanvas.height = this.headerHeight * dpr;
    this.headerCanvas.style.width = `${totalWidth}px`;
    this.headerCanvas.style.height = `${this.headerHeight}px`;
    this.headerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  calculateNiceStep(rawStep) {
    if (rawStep <= 0 || !isFinite(rawStep)) return 10;
    const exponent = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const fraction = rawStep / exponent;
    const nice = fraction < 1.5 ? 1 : fraction < 3 ? 2 : fraction < 7 ? 5 : 10;
    return parseFloat((nice * exponent).toPrecision(6));
  }

  renderTimeline() {
    const ctx = this.headerCtx;
    const th = this.theme;
    const width = parseFloat(this.headerCanvas.style.width) || 0;
    const height = this.headerHeight;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = th.header;
    ctx.fillRect(0, 0, width, height);

    const timeStep = this.calculateNiceStep(80 / this.zoom);
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    ctx.fillStyle = th.muted;
    ctx.font = `12px ${th.mono}`;
    ctx.textBaseline = 'alphabetic';

    for (let t = this.minTime; t <= this.maxTime + 1e-9; t += timeStep) {
      const x = Math.round(t * this.zoom) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, height - 6);
      ctx.lineTo(x, height);
      ctx.stroke();
      const label = `${this.formatTime(t)} ${this.timeScale}`;
      ctx.textAlign = t === this.minTime ? 'left' : 'center';
      if (x + ctx.measureText(label).width / 2 > width) ctx.textAlign = 'right';
      ctx.fillText(label, t === this.minTime ? x + 4 : x, height - 10);
    }

    // Cursor flag
    if (this.signals.length) {
      const cx = Math.round(this.cursorTime * this.zoom) + 0.5;
      ctx.fillStyle = th.cursor;
      ctx.fillRect(cx - 0.5, 0, 1, height);
    }
  }

  render() {
    this.renderTimeline();

    const ctx = this.ctx;
    const th = this.theme;
    const width = parseFloat(this.canvas.style.width) || 0;
    const height = parseFloat(this.canvas.style.height) || 0;

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, width, height);

    // Vertical time grid
    const timeStep = this.calculateNiceStep(80 / this.zoom);
    ctx.strokeStyle = th.grid;
    ctx.lineWidth = 1;
    for (let t = this.minTime; t <= this.maxTime + 1e-9; t += timeStep) {
      const x = Math.round(t * this.zoom) + 0.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    this.visibleSignals.forEach((sig, idx) => {
      const yBase = idx * this.rowHeight;
      if (idx === this.hoveredSignalIndex) {
        ctx.fillStyle = th.hover;
        ctx.fillRect(0, yBase, width, this.rowHeight);
      }
      ctx.strokeStyle = th.rule;
      ctx.beginPath();
      ctx.moveTo(0, yBase + this.rowHeight - 0.5);
      ctx.lineTo(width, yBase + this.rowHeight - 0.5);
      ctx.stroke();

      if (sig.isAnalog) this.renderAnalogWave(ctx, sig, yBase, width);
      else if (sig.width === 1) this.renderSingleBitWave(ctx, sig, yBase);
      else this.renderBusWave(ctx, sig, yBase);
    });

    if (this.signals.length) {
      const cursorX = Math.round(this.cursorTime * this.zoom) + 0.5;
      ctx.strokeStyle = th.cursor;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cursorX, 0);
      ctx.lineTo(cursorX, height);
      ctx.stroke();
    }
  }

  renderAnalogWave(ctx, sig, yBase, totalWidth) {
    const th = this.theme;
    const topY = yBase + 5;
    const botY = yBase + this.rowHeight - 5;
    const span = botY - topY;
    const changes = sig.changes.length > 0 ? sig.changes : [{ time: 0, val: 0 }];
    const minV = sig.minVal !== undefined ? sig.minVal : 0;
    const maxV = sig.maxVal !== undefined ? sig.maxVal : 1;
    const range = (maxV - minV) || 1;

    const pts = changes.map((c) => ({
      x: c.time * this.zoom,
      y: botY - Math.max(0, Math.min(1, (c.val - minV) / range)) * span
    }));
    const endX = this.maxTime * this.zoom;
    if (pts[pts.length - 1].x < endX) pts.push({ x: endX, y: pts[pts.length - 1].y });

    // Flat tint under the line
    ctx.fillStyle = th.traceFill;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, botY);
    pts.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.lineTo(pts[pts.length - 1].x, botY);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = th.trace;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    pts.forEach((p) => ctx.lineTo(p.x, p.y));
    ctx.stroke();

    // Range labels at the right end of the trace
    const labelX = Math.min(totalWidth - 4, endX + 6);
    ctx.fillStyle = th.muted;
    ctx.font = `11px ${th.mono}`;
    ctx.textAlign = labelX < endX + 6 ? 'right' : 'left';
    ctx.fillText(this.formatValue(maxV, 1, 'dec', sig), labelX, topY + 9);
    ctx.fillText(this.formatValue(minV, 1, 'dec', sig), labelX, botY - 1);
  }

  renderSingleBitWave(ctx, sig, yBase) {
    const th = this.theme;
    const highY = yBase + 7.5;
    const lowY = yBase + this.rowHeight - 7.5;
    const midY = Math.round((highY + lowY) / 2) + 0.5;
    const changes = sig.changes.length > 0 ? sig.changes : [{ time: 0, val: 'x' }];
    const endLimit = this.maxTime;

    ctx.lineWidth = 1.5;
    let prevY = null;
    for (let i = 0; i < changes.length; i++) {
      const cur = changes[i];
      const nextTime = i + 1 < changes.length ? changes[i + 1].time : endLimit;
      const startX = Math.round(cur.time * this.zoom) + 0.5;
      const endX = Math.max(startX, Math.round(nextTime * this.zoom) + 0.5);
      const v = cur.val;
      const isHigh = v === '1' || v === 'h';
      const isLow = v === '0' || v === 'l';
      const y = isHigh ? highY : isLow ? lowY : midY;
      const colour = isHigh || isLow ? th.trace : v === 'z' ? th.highZ : th.unknown;

      ctx.strokeStyle = colour;
      ctx.beginPath();
      if (prevY !== null && prevY !== y) {
        ctx.moveTo(startX, prevY);
        ctx.lineTo(startX, y);
      } else {
        ctx.moveTo(startX, y);
      }
      ctx.lineTo(endX, y);
      ctx.stroke();

      if (!isHigh && !isLow && endX - startX > 2) {
        // Unknown or high-impedance: a band, so it reads apart from a level.
        ctx.fillStyle = colour;
        ctx.globalAlpha = 0.16;
        ctx.fillRect(startX, highY, endX - startX, lowY - highY);
        ctx.globalAlpha = 1;
      }
      prevY = y;
    }
  }

  renderBusWave(ctx, sig, yBase) {
    const th = this.theme;
    const topY = yBase + 6.5;
    const botY = yBase + this.rowHeight - 6.5;
    const midY = (topY + botY) / 2;
    const changes = sig.changes.length > 0 ? sig.changes : [{ time: 0, val: 'x' }];
    const endLimit = this.maxTime;

    ctx.font = `12px ${th.mono}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (let i = 0; i < changes.length; i++) {
      const cur = changes[i];
      const nextTime = i + 1 < changes.length ? changes[i + 1].time : endLimit;
      const startX = cur.time * this.zoom;
      const endX = Math.max(startX, nextTime * this.zoom);
      const segmentWidth = endX - startX;
      const slant = Math.min(4, segmentWidth / 2);
      const unknown = /x/i.test(String(cur.val));
      const highZ = !unknown && /z/i.test(String(cur.val));
      const colour = unknown ? th.unknown : highZ ? th.highZ : th.bus;

      ctx.beginPath();
      ctx.moveTo(startX, midY);
      ctx.lineTo(startX + slant, topY);
      ctx.lineTo(endX - slant, topY);
      ctx.lineTo(endX, midY);
      ctx.lineTo(endX - slant, botY);
      ctx.lineTo(startX + slant, botY);
      ctx.closePath();
      if (unknown || highZ) {
        ctx.fillStyle = colour;
        ctx.globalAlpha = 0.16;
        ctx.fill();
        ctx.globalAlpha = 1;
      } else {
        ctx.fillStyle = th.busFill;
        ctx.fill();
      }
      ctx.strokeStyle = colour;
      ctx.lineWidth = 1;
      ctx.stroke();

      // Full value if it fits; else hex without "0x"; else nothing (the cursor column still shows it).
      let label = this.formatValue(cur.val, sig.width, this.radixMode, sig);
      if (ctx.measureText(label).width > segmentWidth - 8 && label.startsWith('0x')) label = label.slice(2);
      if (ctx.measureText(label).width <= segmentWidth - 8) {
        ctx.fillStyle = unknown || highZ ? colour : th.text;
        ctx.fillText(label, startX + segmentWidth / 2, midY + 0.5);
      }
    }
    ctx.textBaseline = 'alphabetic';
  }

  exportImage() {
    try {
      const exportCanvas = document.createElement('canvas');
      const dpr = window.devicePixelRatio || 1;
      const width = parseFloat(this.canvas.style.width) || this.canvas.width;
      const height = parseFloat(this.canvas.style.height) || this.canvas.height;
      const headerH = this.headerHeight;
      exportCanvas.width = width * dpr;
      exportCanvas.height = (height + headerH) * dpr;
      const expCtx = exportCanvas.getContext('2d');
      expCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      expCtx.drawImage(this.headerCanvas, 0, 0, width, headerH);
      expCtx.drawImage(this.canvas, 0, headerH, width, height);
      const link = document.createElement('a');
      link.download = `waveform_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '_')}.png`;
      link.href = exportCanvas.toDataURL('image/png');
      link.click();
      return true;
    } catch (e) {
      console.error('Failed to export waveform image:', e);
      return false;
    }
  }
}

window.WaveformEngine = WaveformEngine;
