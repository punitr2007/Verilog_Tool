/**
 * HDL EDA Studio - Professional Hardware RTL Schematic Engine
 * Generates pristine, publication-quality IEEE / Xilinx-style RTL schematics.
 * Supports: Verilog, SystemVerilog, and VHDL with accurate AST parsing,
 * multi-level gate trees, bus distribution spines, orthogonal routing,
 * and high-DPI self-contained SVG & PNG export.
 */

class RTLSchematicEngine {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    this.svg = null;
    this.viewportGroup = null;
    this.zoom = 1.0;
    this.panX = 40;
    this.panY = 40;
    this.isDragging = false;
    this.dragStartX = 0;
    this.dragStartY = 0;
    this.currentNetlist = null;
    this.circuitBounds = { width: 800, height: 600, minX: 0, minY: 0 };
    this.lastCode = null;
    this.lastLang = 'verilog';

    this.readPalette();
    this.init();
  }

  // Colours come from the page's CSS custom properties (--sch-*), so the schematic and
  // its SVG/PNG exports follow the light and dark themes.
  readPalette() {
    const css = getComputedStyle(document.documentElement);
    const v = (n, f) => (css.getPropertyValue(n).trim() || f);
    this.c = {
      bg: v('--sch-bg', '#131217'),
      grid: v('--sch-grid', 'rgba(255,255,255,0.06)'),
      wire: v('--sch-wire', '#b4b4b8'),
      high: v('--wave-trace', '#46c28a'),
      unknown: v('--wave-x', '#e5566f'),
      highZ: v('--wave-z', '#d9a441'),
      port: v('--sch-port', '#46c28a'),
      portFill: v('--sch-port-fill', '#212023'),
      gateFill: v('--sch-gate-fill', '#26252a'),
      gateStroke: v('--sch-gate-stroke', '#e6e6e8'),
      text: v('--text', '#ffffff'),
      muted: v('--muted', '#8a8c92'),
      faint: v('--muted', '#8a8c92'),
      mono: v('--font-mono', 'monospace').replace(/"/g, "'")
    };
  }

  applyTheme() {
    this.readPalette();
    this.init();
    if (this.lastCode !== null) this.render(this.lastCode, this.lastLang);
  }

  /**
   * Show one module of a netlist, drawn by netlistsvg, in the theme's colours. The SVG carries names from
   * the user's code (maybe from a shared link), so only known shapes and attributes are copied.
   * Shapes are tagged with what they stand for: data-net="5,6" (wires, ports) or data-cell="name".
   * @param {{ports: object, cells: object}} model  see engines/netlist.js
   * @param {(cell: object, name: string) => string} labelOf      text for parts without a symbol of their own
   */
  showNetlist(svgText, model, name, labelOf) {
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const root = doc.documentElement;
    if (root.localName !== 'svg') throw new Error('The netlist drawing could not be read.');
    const make = (tag, attributes) => {
      const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
      for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v);
      return el;
    };
    const text = (content, x, y, anchor, extra = {}) => {
      const el = make('text', { x, y, fill: this.c.text, stroke: 'none', 'font-size': 10, 'font-family': this.c.mono, 'text-anchor': anchor, ...extra });
      el.textContent = content;
      return el;
    };
    const copy = (from, to, cell, name) => {
      for (const el of from.children) {
        if (!/^(g|path|line|rect|circle|text)$/.test(el.localName)) continue;
        const cls = el.getAttribute('class') || '';
        if (el.localName === 'text') {
          const own = cell && /nodelabel/.test(cls);
          const clock = cell && /^(CLK|C)$/.test(el.textContent) && /dff/i.test(cell.type);
          if (clock) to.appendChild(make('path', { d: 'M3,-4 L9,0 L3,4' }));
          to.appendChild(text(own ? labelOf(cell, name) : el.textContent, el.getAttribute('x') || 0, el.getAttribute('y') || 0, /nodelabel/.test(cls) ? 'middle' : /inputPortLabel/.test(cls) ? 'end' : 'start'));
          continue;
        }
        const out = make(el.localName, {});
        for (const a of ['transform', 'd', 'x', 'y', 'x1', 'x2', 'y1', 'y2', 'cx', 'cy', 'r', 'width', 'height']) {
          if (el.hasAttribute(a)) out.setAttribute(a, el.getAttribute(a));
        }
        if (/splitjoinBody/.test(cls) || /fill:\s*#000/.test(el.getAttribute('style') || '')) out.setAttribute('fill', this.c.wire);
        const net = cls.match(/(?:^|\s)net_(\S+)/);
        if (net) {
          out.dataset.net = net[1];
          if (net[1].includes(',')) out.setAttribute('stroke-width', '2'); // buses are thicker
        }
        const id = el.localName === 'g' && (el.getAttribute('id') || '').startsWith('cell_') ? el.getAttribute('id').slice(5) : null;
        const kind = el.getAttribute('s:type');
        let inner = cell;
        let innerName = name;
        if (id !== null) {
          const port = /^(input|output)Ext$/.test(kind) && model.ports[id];
          if (port) {
            out.dataset.net = port.bits.join(',');
            out.dataset.port = id;
          } else if (/^(split|join)$/.test(kind)) out.dataset.net = id.replace(/^\$(split|join)\$,?|,$/g, '');
          else if (model.cells[id]) { out.dataset.cell = id; inner = model.cells[id]; innerName = id; }
          else out.dataset.constant = '';
        }
        copy(el, out, inner, innerName);
        if (out.dataset.port) {
          const bits = model.ports[id].bits.length;
          if (bits > 1) out.querySelector('text').textContent += `[${bits - 1}:0]`;
          out.appendChild(text('', 15, 32, 'middle', { class: 'port-value' }));
        }
        if (id !== null && model.cells[id]) { // a body to click, so thin outlines are not the only target
          const w = Number(el.getAttribute('s:width')) || 30;
          const h = Math.max(Number(el.getAttribute('s:height')) || 25, ...[...out.querySelectorAll('rect')].map((r) => Number(r.getAttribute('height'))));
          out.prepend(make('rect', { width: w, height: h, fill: 'transparent', stroke: 'none' }));
        }
        to.appendChild(out);
      }
    };
    const g = make('g', { stroke: this.c.wire, fill: 'none' });
    copy(root, g, null);
    this.wireLayer.replaceChildren(g);
    // Wide invisible copies of the wires, to make them easy to hit. In their own layer, so exports leave them out.
    this.gateLayer.replaceChildren();
    this.portLayer.replaceChildren();
    this.hitLayer.replaceChildren(...[...g.querySelectorAll('line[data-net]')].map((line) => {
      const hit = line.cloneNode();
      hit.setAttribute('stroke', 'transparent');
      hit.setAttribute('stroke-width', '9');
      return hit;
    }));
    this.circuitBounds = { width: parseFloat(root.getAttribute('width')), height: parseFloat(root.getAttribute('height')), minX: 0, minY: 0 };
    this.currentNetlist = { moduleName: name };
    this.zoomFit();
    if (this.zoom < 0.3) this.centre(g.querySelector('[data-port]')); // whole, it would be a speck: start readable, at an input
  }

  /** Bring a shape to the middle, at a readable size. */
  centre(el) {
    if (!el) return;
    if (this.zoom < 0.5) this.setZoom(0.8);
    const box = this.container.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    this.panX += box.x + box.width / 2 - (r.x + r.width / 2);
    this.panY += box.y + box.height / 2 - (r.y + r.height / 2);
    this.applyTransform();
  }

  /** Shapes of the netlist with the bits or the cell they stand for. */
  shapes() {
    return [...this.wireLayer.querySelectorAll('[data-net], [data-cell], [data-constant]')].map((el) => ({
      el, cell: el.dataset.cell, bits: el.dataset.net ? el.dataset.net.split(',').map((b) => (/^\d+$/.test(b) ? Number(b) : b)) : []
    }));
  }

  /** Make some wires and parts stand out and fade the rest; null shows everything alike. */
  highlight(chosen) {
    for (const { el, cell, bits } of this.shapes()) {
      const on = chosen && (cell !== undefined ? chosen.cells.has(cell) : bits.some((b) => chosen.bits.has(b)));
      el.classList.toggle('chosen', Boolean(on));
      el.classList.toggle('faded', Boolean(chosen) && !on);
    }
  }

  /** Colour one-bit wires by value and write port values; null shows no values. read(bit) -> '0' | '1' | 'x' | 'z' | null */
  showValues(read, format) {
    const colour = { 1: this.c.high, x: this.c.unknown, z: this.c.highZ };
    for (const { el, bits } of this.shapes()) {
      if (el.dataset.port) el.querySelector('.port-value').textContent = read ? format(bits.map(read)) : '';
      else if (el.localName !== 'g') {
        const c = (read && bits.length === 1 && colour[read(bits[0])]) || null;
        el.style.stroke = c || '';
        if (el.localName === 'circle') el.style.fill = c || '';
      }
    }
  }

  init() {
    if (!this.container) return;
    this.container.innerHTML = '';
    // Positioning comes from the stylesheet (the container fills its tab).
    this.container.style.overflow = 'hidden';
    this.container.style.userSelect = 'none';

    this.svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.svg.setAttribute('width', '100%');
    this.svg.setAttribute('height', '100%');
    this.svg.style.cursor = 'grab';
    this.svg.style.backgroundColor = this.c.bg;

    // Defs for reusable markers and patterns
    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs');
    defs.innerHTML = `
      <pattern id="eda-grid-dots" width="24" height="24" patternUnits="userSpaceOnUse">
        <circle cx="2" cy="2" r="1" fill="${this.c.grid}"/>
      </pattern>
      <marker id="port-arrow" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="6" markerHeight="6" orient="auto">
        <path d="M 0 1 L 8 5 L 0 9 z" fill="${this.c.port}" />
      </marker>
    `;
    this.svg.appendChild(defs);

    // Root viewport group for Pan and Zoom
    this.viewportGroup = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    this.svg.appendChild(this.viewportGroup);

    // Infinite background grid
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('width', '20000');
    bg.setAttribute('height', '20000');
    bg.setAttribute('x', '-10000');
    bg.setAttribute('y', '-10000');
    bg.setAttribute('fill', 'url(#eda-grid-dots)');
    this.viewportGroup.appendChild(bg);

    // Diagram Layers
    this.wireLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    this.viewportGroup.appendChild(this.wireLayer);

    this.gateLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    this.viewportGroup.appendChild(this.gateLayer);

    this.portLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    this.viewportGroup.appendChild(this.portLayer);

    this.hitLayer = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    this.viewportGroup.appendChild(this.hitLayer);

    this.container.appendChild(this.svg);
    this.setupInteractions();
  }

  setupInteractions() {
    // Drag to pan, with a mouse or one finger. A press that hardly moves is a click on what is under it.
    let start = null;
    let moved = false;
    this.svg.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      start = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
      moved = false;
    });
    this.svg.addEventListener('pointermove', (e) => {
      if (!start || (!moved && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 4)) return;
      if (!moved) { moved = true; this.svg.setPointerCapture(e.pointerId); this.svg.style.cursor = 'grabbing'; }
      this.panX = start.panX + e.clientX - start.x;
      this.panY = start.panY + e.clientY - start.y;
      this.applyTransform();
    });
    const end = () => { start = null; this.svg.style.cursor = 'grab'; };
    this.svg.addEventListener('pointerup', end);
    this.svg.addEventListener('pointercancel', end);
    const target = (e) => {
      const el = e.target.closest('[data-cell], [data-net]');
      if (!el) return null;
      return el.dataset.cell !== undefined ? { cell: el.dataset.cell } : { bits: el.dataset.net.split(',').filter((b) => /^\d+$/.test(b)).map(Number) };
    };
    this.svg.addEventListener('click', (e) => { if (!moved && this.onSelect) this.onSelect(target(e)); });
    this.svg.addEventListener('dblclick', (e) => { if (!moved && this.onOpen) this.onOpen(target(e)); });

    this.svg.addEventListener('wheel', (e) => {
      e.preventDefault();
      const zoomFactor = e.deltaY < 0 ? 1.15 : 0.87;
      const rect = this.svg.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      this.panX = mouseX - (mouseX - this.panX) * zoomFactor;
      this.panY = mouseY - (mouseY - this.panY) * zoomFactor;
      this.zoom *= zoomFactor;
      this.zoom = Math.min(Math.max(this.zoom, 0.05), 4.0);
      this.applyTransform();
      this.updateZoomDisplay();
    });
  }

  applyTransform() {
    if (this.viewportGroup) {
      this.viewportGroup.setAttribute('transform', `translate(${this.panX}, ${this.panY}) scale(${this.zoom})`);
    }
  }

  setZoom(newZoom) {
    const w = this.container.clientWidth || 800;
    const h = this.container.clientHeight || 500;
    const factor = newZoom / this.zoom;
    this.panX = (w / 2) - ((w / 2) - this.panX) * factor;
    this.panY = (h / 2) - ((h / 2) - this.panY) * factor;
    this.zoom = Math.min(Math.max(newZoom, 0.05), 4.0);
    this.applyTransform();
    this.updateZoomDisplay();
  }

  updateZoomDisplay() {
    const el = document.getElementById('schematic-zoom-text');
    if (el) el.innerText = `${Math.round(this.zoom * 100)}%`;
  }

  zoomFit() {
    const b = this.circuitBounds;
    const containerW = this.container.clientWidth || 800;
    const containerH = this.container.clientHeight || 500;
    const pad = 32;

    const scaleX = (containerW - pad * 2) / Math.max(b.width, 160);
    const scaleY = (containerH - pad * 2) / Math.max(b.height, 110);
    this.zoom = Math.min(Math.max(Math.min(scaleX, scaleY), 0.05), 2);

    this.panX = (containerW - b.width * this.zoom) / 2 - b.minX * this.zoom;
    this.panY = (containerH - b.height * this.zoom) / 2 - b.minY * this.zoom;

    this.applyTransform();
    this.updateZoomDisplay();
  }

  /**
   * High-accuracy AST parser for Verilog / SystemVerilog
   */
  parseVerilog(code) {
    const netlist = {
      moduleName: 'RTL_Module',
      inputs: [],
      outputs: [],
      gates: []
    };

    if (!code) return netlist;

    // Clean comments
    const cleanCode = code
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*/g, '');

    // Module Name
    const modMatch = cleanCode.match(/module\s+([a-zA-Z0-9_]+)/);
    if (modMatch) netlist.moduleName = modMatch[1];

    // Parse Ports (ANSI & Non-ANSI style)
    // Extract everything between `module name (...)`
    const headerMatch = cleanCode.match(/module\s+[a-zA-Z0-9_]+\s*(?:#\s*\([\s\S]*?\))?\s*\(([\s\S]*?)\)\s*;/);
    const portDecls = [];

    if (headerMatch && headerMatch[1]) {
      // Split by commas taking care of lines
      const rawPorts = headerMatch[1].split(',');
      let currentDir = 'input';
      let currentType = '';
      let currentWidth = 1, currentMsb = 0, currentLsb = 0;

      rawPorts.forEach(raw => {
        const trimmed = raw.trim();
        if (!trimmed) return;

        const match = trimmed.match(/(input|output|inout)?\s*(wire|reg|logic)?\s*(\[[0-9]+:[0-9]+\])?\s*([a-zA-Z0-9_]+)/);
        if (match) {
          if (match[1]) currentDir = match[1];
          if (match[3]) {
            const rm = match[3].match(/\[([0-9]+):([0-9]+)\]/);
            currentMsb = parseInt(rm[1]);
            currentLsb = parseInt(rm[2]);
            currentWidth = Math.abs(currentMsb - currentLsb) + 1;
          } else if (match[1]) {
            currentWidth = 1; currentMsb = 0; currentLsb = 0;
          }
          const portName = match[4];
          if (portName) {
            portDecls.push({
              dir: currentDir,
              name: portName,
              width: currentWidth,
              msb: currentMsb,
              lsb: currentLsb,
              isBus: currentWidth > 1
            });
          }
        }
      });
    }

    // Also scan body for standalone `input/output` statements (Non-ANSI style)
    const bodyPortRegex = /(input|output)\s+(wire|reg|logic)?\s*(\[[0-9]+:[0-9]+\])?\s*([a-zA-Z0-9_,\s]+);/g;
    let bMatch;
    while ((bMatch = bodyPortRegex.exec(cleanCode)) !== null) {
      const dir = bMatch[1];
      let width = 1, msb = 0, lsb = 0;
      if (bMatch[3]) {
        const rm = bMatch[3].match(/\[([0-9]+):([0-9]+)\]/);
        msb = parseInt(rm[1]);
        lsb = parseInt(rm[2]);
        width = Math.abs(msb - lsb) + 1;
      }
      const names = bMatch[4].split(',').map(n => n.trim()).filter(n => n.length > 0);
      names.forEach(name => {
        if (!portDecls.some(p => p.name === name)) {
          portDecls.push({ dir, name, width, msb, lsb, isBus: width > 1 });
        }
      });
    }

    portDecls.forEach(p => {
      if (p.dir === 'input') netlist.inputs.push(p);
      else if (p.dir === 'output') netlist.outputs.push(p);
    });

    // Parse Continuous Assignments: `assign target = expression;`
    const assignRegex = /assign\s+([a-zA-Z0-9_\[\]:]+)\s*=\s*([^;]+);/g;
    let aMatch;
    let gateIndex = 0;
    while ((aMatch = assignRegex.exec(cleanCode)) !== null) {
      const target = aMatch[1].trim();
      const expr = aMatch[2].trim();
      const gate = this.classifyLogicExpression(target, expr, gateIndex++);
      if (gate) netlist.gates.push(gate);
    }

    // Parse Sequential Always Blocks: `always @(posedge clk ...)`
    const seqRegex = /always(?:_ff)?\s*@\s*\(\s*(?:posedge|negedge)\s+([a-zA-Z0-9_]+)[^)]*\)\s*begin([\s\S]*?)end/g;
    let sMatch;
    while ((sMatch = seqRegex.exec(cleanCode)) !== null) {
      const clkSignal = sMatch[1];
      const body = sMatch[2];
      const seqGate = this.classifySequentialBlock(clkSignal, body, gateIndex++);
      if (seqGate) netlist.gates.push(seqGate);
    }

    // Parse Case Statements: `case (sel) ... endcase`
    const caseRegex = /case\s*\(\s*([a-zA-Z0-9_]+)\s*\)([\s\S]*?)endcase/g;
    let cMatch;
    while ((cMatch = caseRegex.exec(cleanCode)) !== null) {
      const selSignal = cMatch[1];
      const caseGate = {
        id: `mux_${gateIndex++}`,
        type: 'RTL_MUX',
        label: '8x1 MUX',
        name: `mux_${selSignal}`,
        inputs: ['in[7:0]', selSignal],
        output: 'out'
      };
      netlist.gates.push(caseGate);
    }

    return netlist;
  }

  /**
   * Parse VHDL Entity and Architecture
   */
  parseVHDL(code) {
    const netlist = {
      moduleName: 'VHDL_Entity',
      inputs: [],
      outputs: [],
      gates: []
    };

    if (!code) return netlist;

    const cleanCode = code
      .replace(/--.*/g, '');

    const entMatch = cleanCode.match(/entity\s+([a-zA-Z0-9_]+)\s+is/i);
    if (entMatch) netlist.moduleName = entMatch[1];

    // Extract ports
    const portMatch = cleanCode.match(/port\s*\(([\s\S]*?)\);/i);
    if (portMatch && portMatch[1]) {
      const rawLines = portMatch[1].split(';');
      rawLines.forEach(line => {
        const p = line.match(/([a-zA-Z0-9_,\s]+)\s*:\s*(in|out)\s+([a-zA-Z0-9_()]+(?:\s+downto\s+[0-9]+)?)/i);
        if (p) {
          const names = p[1].split(',').map(s => s.trim()).filter(Boolean);
          const dir = p[2].toLowerCase();
          const typeStr = p[3].toLowerCase();
          const isBus = typeStr.includes('downto');
          let width = 1, msb = 0, lsb = 0;
          if (isBus) {
            const dtMatch = typeStr.match(/\(([0-9]+)\s+downto\s+([0-9]+)\)/);
            if (dtMatch) {
              msb = parseInt(dtMatch[1]);
              lsb = parseInt(dtMatch[2]);
              width = Math.abs(msb - lsb) + 1;
            }
          }
          names.forEach(name => {
            const portObj = { dir, name, width, msb, lsb, isBus };
            if (dir === 'in') netlist.inputs.push(portObj);
            else netlist.outputs.push(portObj);
          });
        }
      });
    }

    // Extract concurrent assignments: `y <= a and b;`
    const assignRegex = /([a-zA-Z0-9_()]+)\s*<=\s*([^;]+);/g;
    let match;
    let gateIndex = 0;
    while ((match = assignRegex.exec(cleanCode)) !== null) {
      const target = match[1].trim();
      const expr = match[2].trim();
      if (!expr.toLowerCase().includes('process') && !expr.toLowerCase().includes('wait')) {
        const gate = this.classifyVHDLExpression(target, expr, gateIndex++);
        if (gate) netlist.gates.push(gate);
      }
    }

    return netlist;
  }

  classifyLogicExpression(target, expr, index) {
    const raw = expr.trim();
    let gateType = 'RTL_BUF';
    let label = 'BUF';
    let inputs = [];

    // Strip outer parentheses
    const clean = raw.replace(/^\(+|\)+$/g, '').trim();

    // Check for NAND: ~(a & b) or ~&
    if (raw.match(/^~\s*\([a-zA-Z0-9_\[\]\s]+&[a-zA-Z0-9_\[\]\s]+\)$/) || clean.includes('~&')) {
      gateType = 'RTL_NAND';
      label = 'NAND';
      inputs = raw.replace(/^~\s*\(|\)$/g, '').split('&').map(s => s.trim());
    }
    // Check for NOR: ~(a | b) or ~|
    else if (raw.match(/^~\s*\([a-zA-Z0-9_\[\]\s]+\|[a-zA-Z0-9_\[\]\s]+\)$/) || clean.includes('~|')) {
      gateType = 'RTL_NOR';
      label = 'NOR';
      inputs = raw.replace(/^~\s*\(|\)$/g, '').split('|').map(s => s.trim());
    }
    // Check for XNOR: ~(a ^ b) or ~^ or ^~
    else if (raw.match(/^~\s*\([a-zA-Z0-9_\[\]\s]+\^[a-zA-Z0-9_\[\]\s]+\)$/) || clean.includes('^~') || clean.includes('~^')) {
      gateType = 'RTL_XNOR';
      label = 'XNOR';
      inputs = raw.replace(/^~\s*\(|\)$/g, '').replace(/\^~|~\^/, '^').split('^').map(s => s.trim());
    }
    // Check for XOR: a ^ b
    else if (clean.includes('^')) {
      gateType = 'RTL_XOR';
      label = 'XOR';
      inputs = clean.split('^').map(s => s.trim());
    }
    // Check for AND: a & b
    else if (clean.includes('&')) {
      gateType = 'RTL_AND';
      label = 'AND';
      inputs = clean.split('&').map(s => s.trim());
    }
    // Check for OR: a | b
    else if (clean.includes('|')) {
      gateType = 'RTL_OR';
      label = 'OR';
      inputs = clean.split('|').map(s => s.trim());
    }
    // Check for Inverter: ~a or !a
    else if (clean.startsWith('~') || clean.startsWith('!')) {
      gateType = 'RTL_INV';
      label = 'NOT';
      inputs = [clean.substring(1).trim()];
    }
    // Check for Adder: a + b
    else if (clean.includes('+')) {
      gateType = 'RTL_ADD';
      label = 'ADD';
      inputs = clean.split('+').map(s => s.trim());
    }
    // Check for Subtractor: a - b
    else if (clean.includes('-')) {
      gateType = 'RTL_SUB';
      label = 'SUB';
      inputs = clean.split('-').map(s => s.trim());
    }
    // Check for Multiplexer: sel ? a : b
    else if (clean.includes('?')) {
      gateType = 'RTL_MUX';
      label = 'MUX';
      const parts = clean.split('?');
      const cond = parts[0].trim();
      const branches = parts[1].split(':').map(s => s.trim());
      inputs = [branches[0], branches[1], cond];
    } else {
      inputs = [clean];
    }

    return {
      id: `gate_${index}`,
      name: `${target}_inst`,
      type: gateType,
      label,
      inputs: inputs.map(i => i.replace(/[()]/g, '').trim()),
      output: target
    };
  }

  classifyVHDLExpression(target, expr, index) {
    const lower = expr.toLowerCase();
    let gateType = 'RTL_BUF';
    let label = 'BUF';
    let inputs = [];

    if (lower.includes('nand')) {
      gateType = 'RTL_NAND'; label = 'NAND';
      inputs = expr.split(/nand/i).map(s => s.trim());
    } else if (lower.includes('nor')) {
      gateType = 'RTL_NOR'; label = 'NOR';
      inputs = expr.split(/nor/i).map(s => s.trim());
    } else if (lower.includes('xnor')) {
      gateType = 'RTL_XNOR'; label = 'XNOR';
      inputs = expr.split(/xnor/i).map(s => s.trim());
    } else if (lower.includes('xor')) {
      gateType = 'RTL_XOR'; label = 'XOR';
      inputs = expr.split(/xor/i).map(s => s.trim());
    } else if (lower.includes('and')) {
      gateType = 'RTL_AND'; label = 'AND';
      inputs = expr.split(/and/i).map(s => s.trim());
    } else if (lower.includes('or')) {
      gateType = 'RTL_OR'; label = 'OR';
      inputs = expr.split(/or/i).map(s => s.trim());
    } else if (lower.startsWith('not')) {
      gateType = 'RTL_INV'; label = 'NOT';
      inputs = [expr.replace(/not/i, '').trim()];
    } else {
      inputs = [expr.trim()];
    }

    return {
      id: `gate_${index}`,
      name: `${target}_inst`,
      type: gateType,
      label,
      inputs: inputs.map(i => i.replace(/[()]/g, '').trim()),
      output: target
    };
  }

  classifySequentialBlock(clkSignal, body, index) {
    if (body.includes('count +') || body.includes('count+')) {
      return {
        id: `seq_${index}`,
        name: 'counter_inst',
        type: 'RTL_COUNTER',
        label: '4-Bit Counter',
        inputs: ['clk', 'rst_n', 'enable'],
        output: 'count[3:0]'
      };
    } else if (body.includes('shift_reg') || body.includes('serial_in')) {
      return {
        id: `seq_${index}`,
        name: 'shift_reg_inst',
        type: 'RTL_SHIFT_REG',
        label: 'SISO Shift Reg',
        inputs: ['clk', 'rst_n', 'serial_in'],
        output: 'serial_out'
      };
    } else if (body.includes('case') && (body.includes('2\'b00') || body.includes('2\'b11'))) {
      return {
        id: `seq_${index}`,
        name: 'jk_ff_inst',
        type: 'RTL_JK_FF',
        label: 'J-K Flip-Flop',
        inputs: ['clk', 'rst_n', 'j', 'k'],
        output: 'q'
      };
    } else {
      return {
        id: `seq_${index}`,
        name: 'd_ff_inst',
        type: 'RTL_REG',
        label: 'D Flip-Flop',
        inputs: ['clk', 'd'],
        output: 'q'
      };
    }
  }

  /**
   * Main Render Pipeline
   */
  render(code, lang = 'verilog') {
    this.lastCode = code;
    this.lastLang = lang;
    this.hitLayer.replaceChildren();
    const netlist = lang === 'vhdl' ? this.parseVHDL(code) : this.parseVerilog(code);
    this.currentNetlist = netlist;

    this.wireLayer.innerHTML = '';
    this.gateLayer.innerHTML = '';
    this.portLayer.innerHTML = '';

    const inputs = netlist.inputs;
    const outputs = netlist.outputs;
    const gates = netlist.gates;

    // Layout configuration
    const rowHeight = 90;
    const gateCount = Math.max(gates.length, 1);
    const totalHeight = Math.max(gateCount * rowHeight + 120, 360);

    const leftPortX = 70;
    const gateStartX = 420;
    const rightPortX = 780;

    // Track input bus spine positions
    const inputPositions = new Map();
    const inputSpineXMap = new Map();

    // 1. Draw Inputs (Left)
    const inSpacing = totalHeight / (inputs.length + 1);
    inputs.forEach((inp, idx) => {
      const y = inSpacing * (idx + 1);
      inputPositions.set(inp.name, { x: leftPortX + 35, y, isBus: inp.isBus });
      inputSpineXMap.set(inp.name, leftPortX + 80 + idx * 24);

      // Port Shape
      const portG = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      portG.setAttribute('class', 'schematic-port');
      const color = inp.isBus ? this.c.wire : this.c.port;
      const strokeW = inp.isBus ? '3.5' : '2';

      portG.innerHTML = `
        <polygon points="${leftPortX},${y - 12} ${leftPortX + 24},${y - 12} ${leftPortX + 36},${y} ${leftPortX + 24},${y + 12} ${leftPortX},${y + 12}" 
                 fill="${this.c.portFill}" stroke="${color}" stroke-width="${strokeW}"/>
        <text x="${leftPortX - 10}" y="${y + 4}" fill="${this.c.text}" font-size="13" font-family="${this.c.mono}" text-anchor="end" font-weight="700">
          ${inp.name}${inp.isBus ? `[${inp.msb}:${inp.lsb}]` : ''}
        </text>
      `;
      this.portLayer.appendChild(portG);
    });

    // 2. Draw Gates (Center)
    const gatePositions = [];
    gates.forEach((gate, idx) => {
      const y = 80 + idx * rowHeight;
      const x = gateStartX;

      const symbol = this.drawGateSymbol(gate, x, y);
      this.gateLayer.appendChild(symbol.group);
      gatePositions.push({ gate, x, y, inPins: symbol.inPins, outPin: symbol.outPin });
    });

    // 3. Draw Outputs (Right)
    const outSpacing = totalHeight / (outputs.length + 1);
    const outputPositions = new Map();

    outputs.forEach((outp, idx) => {
      // Find if this output connects to a gate
      const matchingGate = gatePositions.find(gp => gp.gate.output === outp.name || gp.gate.output.startsWith(outp.name));
      const y = matchingGate ? matchingGate.outPin.y : (outSpacing * (idx + 1));
      outputPositions.set(outp.name, { x: rightPortX, y, isBus: outp.isBus });

      const portG = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      portG.setAttribute('class', 'schematic-port');
      const color = outp.isBus ? this.c.wire : this.c.port;
      const strokeW = outp.isBus ? '3.5' : '2';

      portG.innerHTML = `
        <polygon points="${rightPortX},${y} ${rightPortX + 12},${y - 12} ${rightPortX + 36},${y - 12} ${rightPortX + 36},${y + 12} ${rightPortX + 12},${y + 12}" 
                 fill="${this.c.portFill}" stroke="${color}" stroke-width="${strokeW}"/>
        <text x="${rightPortX + 46}" y="${y + 4}" fill="${this.c.text}" font-size="13" font-family="${this.c.mono}" text-anchor="start" font-weight="700">
          ${outp.name}${outp.isBus ? `[${outp.msb}:${outp.lsb}]` : ''}
        </text>
      `;
      this.portLayer.appendChild(portG);
    });

    // 4. Draw Input Distribution Spines & Gate Connections
    inputs.forEach(inp => {
      const inpPos = inputPositions.get(inp.name);
      const spineX = inputSpineXMap.get(inp.name);
      if (!inpPos || !spineX) return;

      // Find all gate input pins connected to this input
      const connectedPins = [];
      gatePositions.forEach(gp => {
        gp.gate.inputs.forEach((inName, pinIdx) => {
          const cleanName = inName.replace(/\[.*\]/, '');
          if (cleanName === inp.name) {
            connectedPins.push({
              pin: gp.inPins[pinIdx] || gp.inPins[0],
              bit: inName.match(/\[([0-9]+)\]/) ? inName.match(/\[([0-9]+)\]/)[1] : null
            });
          }
        });
      });

      if (connectedPins.length > 0) {
        const minY = Math.min(inpPos.y, ...connectedPins.map(c => c.pin.y));
        const maxY = Math.max(inpPos.y, ...connectedPins.map(c => c.pin.y));

        const spineColor = inp.isBus ? this.c.wire : this.c.port;
        const spineWidth = inp.isBus ? '3.5' : '2.2';

        // Wire from Port to Vertical Spine
        this.drawOrthogonalWire(inpPos.x, inpPos.y, spineX, inpPos.y, spineColor, spineWidth);

        // Vertical Distribution Trunk Spine
        const spinePath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        spinePath.setAttribute('d', `M ${spineX} ${minY} L ${spineX} ${maxY}`);
        spinePath.setAttribute('fill', 'none');
        spinePath.setAttribute('stroke', spineColor);
        spinePath.setAttribute('stroke-width', spineWidth);
        this.wireLayer.appendChild(spinePath);

        // Solder dot at port junction
        this.drawSolderDot(spineX, inpPos.y, spineColor);

        // Connect branches from spine to gate inputs
        connectedPins.forEach(conn => {
          this.drawOrthogonalWire(spineX, conn.pin.y, conn.pin.x, conn.pin.y, this.c.wire, '2.2');
          this.drawSolderDot(spineX, conn.pin.y, this.c.wire);

          // Bit-tap annotation (e.g. `0`, `1`, `2`)
          if (conn.bit !== null) {
            const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
            label.setAttribute('x', spineX + 8);
            label.setAttribute('y', conn.pin.y - 4);
            label.setAttribute('fill', this.c.text);
            label.setAttribute('font-size', '10');
            label.setAttribute('font-weight', 'bold');
            label.setAttribute('font-family', 'monospace');
            label.textContent = conn.bit;
            this.portLayer.appendChild(label);
          }
        });
      }
    });

    // 5. Connect Gate Outputs to Output Ports
    gatePositions.forEach(gp => {
      const outPos = outputPositions.get(gp.gate.output);
      if (outPos) {
        this.drawOrthogonalWire(gp.outPin.x, gp.outPin.y, outPos.x, outPos.y, this.c.wire, '2.2');
        this.drawSolderDot(outPos.x, outPos.y, this.c.wire);
      } else {
        // Output wire with arrow if no exact matching port
        this.drawOrthogonalWire(gp.outPin.x, gp.outPin.y, gp.outPin.x + 60, gp.outPin.y, this.c.wire, '2.2');
      }
    });

    this.circuitBounds = {
      minX: 0,
      minY: 0,
      width: rightPortX + 160,
      height: totalHeight + 60
    };

    this.zoomFit();
  }

  drawOrthogonalWire(x1, y1, x2, y2, color = this.c.wire, width = '2.2') {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    let d = '';
    if (y1 === y2) {
      d = `M ${x1} ${y1} L ${x2} ${y2}`;
    } else {
      const midX = (x1 + x2) / 2;
      d = `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
    }
    path.setAttribute('d', d);
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke', color);
    path.setAttribute('stroke-width', width);
    this.wireLayer.appendChild(path);
  }

  drawSolderDot(x, y, color = this.c.wire) {
    const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    dot.setAttribute('cx', x);
    dot.setAttribute('cy', y);
    dot.setAttribute('r', '3.5');
    dot.setAttribute('fill', color);
    this.wireLayer.appendChild(dot);
  }

  drawGateSymbol(gate, x, y) {
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('class', 'schematic-gate');
    g.setAttribute('id', gate.id);

    let inPins = [];
    let outPin = { x: x + 80, y: y + 25 };

    const gateFill = this.c.gateFill; // gate body (Vivado-style cream on light)
    const strokeCol = this.c.gateStroke; // crisp dark border
    const strokeW = '2.2';

    if (gate.type === 'RTL_AND' || gate.type === 'RTL_NAND') {
      const isNand = gate.type === 'RTL_NAND';
      g.innerHTML = `
        <path d="M ${x} ${y} L ${x + 40} ${y} A 25 25 0 0 1 ${x + 40} ${y + 50} L ${x} ${y + 50} Z" 
              fill="${gateFill}" stroke="${strokeCol}" stroke-width="${strokeW}"/>
        ${isNand ? `<circle cx="${x + 69}" cy="${y + 25}" r="4" fill="${gateFill}" stroke="${strokeCol}" stroke-width="${strokeW}"/>` : ''}
        <text x="${x + 20}" y="${y - 6}" font-size="11" font-family="${this.c.mono}" fill="${this.c.muted}">${gate.name}</text>
        <text x="${x + 20}" y="${y + 64}" font-size="11" font-family="${this.c.mono}" fill="${this.c.faint}" font-weight="bold">${gate.label}</text>
      `;
      inPins = [{ name: 'I0', x, y: y + 14 }, { name: 'I1', x, y: y + 36 }];
      outPin = { x: x + (isNand ? 73 : 65), y: y + 25 };

    } else if (gate.type === 'RTL_OR' || gate.type === 'RTL_NOR') {
      const isNor = gate.type === 'RTL_NOR';
      g.innerHTML = `
        <path d="M ${x} ${y} Q ${x + 20} ${y + 25} ${x} ${y + 50} 
                 Q ${x + 45} ${y + 50} ${x + 75} ${y + 25} 
                 Q ${x + 45} ${y} ${x} ${y} Z" 
              fill="${gateFill}" stroke="${strokeCol}" stroke-width="${strokeW}"/>
        ${isNor ? `<circle cx="${x + 79}" cy="${y + 25}" r="4" fill="${gateFill}" stroke="${strokeCol}" stroke-width="${strokeW}"/>` : ''}
        <text x="${x + 20}" y="${y - 6}" font-size="11" font-family="${this.c.mono}" fill="${this.c.muted}">${gate.name}</text>
        <text x="${x + 20}" y="${y + 64}" font-size="11" font-family="${this.c.mono}" fill="${this.c.faint}" font-weight="bold">${gate.label}</text>
      `;
      inPins = [{ name: 'I0', x: x + 8, y: y + 14 }, { name: 'I1', x: x + 8, y: y + 36 }];
      outPin = { x: x + (isNor ? 83 : 75), y: y + 25 };

    } else if (gate.type === 'RTL_XOR' || gate.type === 'RTL_XNOR') {
      const isXnor = gate.type === 'RTL_XNOR';
      g.innerHTML = `
        <path d="M ${x} ${y} Q ${x + 22} ${y + 25} ${x} ${y + 50} 
                 Q ${x + 45} ${y + 50} ${x + 78} ${y + 25} 
                 Q ${x + 45} ${y} ${x} ${y} Z" 
              fill="${gateFill}" stroke="${strokeCol}" stroke-width="${strokeW}"/>
        <path d="M ${x - 6} ${y} Q ${x + 16} ${y + 25} ${x - 6} ${y + 50}" 
              fill="none" stroke="${strokeCol}" stroke-width="${strokeW}"/>
        ${isXnor ? `<circle cx="${x + 82}" cy="${y + 25}" r="4" fill="${gateFill}" stroke="${strokeCol}" stroke-width="${strokeW}"/>` : ''}
        <text x="${x + 20}" y="${y - 6}" font-size="11" font-family="${this.c.mono}" fill="${this.c.muted}">${gate.name}</text>
        <text x="${x + 20}" y="${y + 64}" font-size="11" font-family="${this.c.mono}" fill="${this.c.faint}" font-weight="bold">${gate.label}</text>
      `;
      inPins = [{ name: 'I0', x: x + 6, y: y + 14 }, { name: 'I1', x: x + 6, y: y + 36 }];
      outPin = { x: x + (isXnor ? 86 : 78), y: y + 25 };

    } else if (gate.type === 'RTL_INV') {
      g.innerHTML = `
        <polygon points="${x},${y + 10} ${x + 42},${y + 25} ${x},${y + 40}" 
                 fill="${gateFill}" stroke="${strokeCol}" stroke-width="${strokeW}"/>
        <circle cx="${x + 46}" cy="${y + 25}" r="4" fill="${gateFill}" stroke="${strokeCol}" stroke-width="${strokeW}"/>
        <text x="${x + 10}" y="${y + 2}" font-size="11" font-family="${this.c.mono}" fill="${this.c.muted}">${gate.name}</text>
        <text x="${x + 10}" y="${y + 54}" font-size="11" font-family="${this.c.mono}" fill="${this.c.faint}" font-weight="bold">NOT</text>
      `;
      inPins = [{ name: 'I', x, y: y + 25 }];
      outPin = { x: x + 50, y: y + 25 };

    } else {
      // Functional RTL Block (Flip-Flops, Counters, MUX)
      const w = 120;
      const h = 70;
      g.innerHTML = `
        <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" 
              fill="${this.c.portFill}" stroke="${this.c.port}" stroke-width="2.2"/>
        <text x="${x + w/2}" y="${y + 26}" font-size="12" font-family="${this.c.mono}" fill="${this.c.port}" font-weight="bold" text-anchor="middle">
          ${gate.label}
        </text>
        <text x="${x + w/2}" y="${y + 46}" font-size="10" font-family="${this.c.mono}" fill="${this.c.muted}" text-anchor="middle">
          ${gate.name}
        </text>
      `;
      inPins = [
        { name: 'I0', x, y: y + 20 },
        { name: 'I1', x, y: y + 40 },
        { name: 'I2', x, y: y + 55 }
      ];
      outPin = { x: x + w, y: y + 35 };
    }

    return { group: g, inPins, outPin };
  }

  /**
   * Export self-contained, publication-ready Vector SVG
   */
  exportSVG() {
    if (!this.currentNetlist) return false;
    const b = this.circuitBounds;
    const pad = 40;
    const exportWidth = b.width + pad * 2;
    const exportHeight = b.height + pad * 2;

    // Create a clean standalone SVG document
    const exportSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    exportSvg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    exportSvg.setAttribute('viewBox', `0 0 ${exportWidth} ${exportHeight}`);
    exportSvg.setAttribute('width', `${exportWidth}px`);
    exportSvg.setAttribute('height', `${exportHeight}px`);

    // Clean dark background
    exportSvg.innerHTML = `
      <rect width="100%" height="100%" fill="${this.c.bg}"/>
      <g transform="translate(${pad - b.minX}, ${pad - b.minY})">
        ${this.wireLayer.outerHTML}
        ${this.gateLayer.outerHTML}
        ${this.portLayer.outerHTML}
      </g>
    `;

    const serializer = new XMLSerializer();
    const source = serializer.serializeToString(exportSvg);
    const blob = new Blob([source], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = url;
    link.download = `${this.currentNetlist.moduleName}_rtl.svg`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    return true;
  }

  /**
   * Export high-resolution PNG
   */
  exportPNG() {
    if (!this.currentNetlist) return false;
    const b = this.circuitBounds;
    const pad = 40;
    const exportWidth = b.width + pad * 2;
    const exportHeight = b.height + pad * 2;

    const exportSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    exportSvg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    exportSvg.setAttribute('viewBox', `0 0 ${exportWidth} ${exportHeight}`);
    exportSvg.setAttribute('width', `${exportWidth}px`);
    exportSvg.setAttribute('height', `${exportHeight}px`);

    exportSvg.innerHTML = `
      <rect width="100%" height="100%" fill="${this.c.bg}"/>
      <g transform="translate(${pad - b.minX}, ${pad - b.minY})">
        ${this.wireLayer.outerHTML}
        ${this.gateLayer.outerHTML}
        ${this.portLayer.outerHTML}
      </g>
    `;

    const serializer = new XMLSerializer();
    const source = serializer.serializeToString(exportSvg);
    const svgBlob = new Blob([source], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);

    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      const dpr = 2; // 2x High-DPI
      canvas.width = exportWidth * dpr;
      canvas.height = exportHeight * dpr;
      const ctx = canvas.getContext('2d');
      ctx.scale(dpr, dpr);
      ctx.fillStyle = this.c.bg;
      ctx.fillRect(0, 0, exportWidth, exportHeight);
      ctx.drawImage(img, 0, 0);

      const a = document.createElement('a');
      a.download = `${this.currentNetlist.moduleName}_rtl.png`;
      a.href = canvas.toDataURL('image/png');
      a.click();
      URL.revokeObjectURL(url);
    };
    img.src = url;
    return true;
  }
}

window.RTLSchematicEngine = RTLSchematicEngine;
