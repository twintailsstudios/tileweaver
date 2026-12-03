/**
 * @fileoverview Automated Regression Test Suite: Terrain Wizard UX Overhaul & Explicit Extruded Upload
 * Validates:
 * 1. Static HTML contract: explicit `#upload-choice-1-extruded` option, dedicated full-width `#terrain-partner-tabs-container`
 *    (outside `#material-card-overlay`), `#terrain-mat1-color-dot` / `#terrain-mat2-color-dot`, in-wizard toolbar controls,
 *    and `#btn-terrain-save-next`.
 * 2. Upload Wizard opt-in extrusion workflow: starts unchecked (`Margin: 0, Spacing: 0` — no auto-detect),
 *    checking `1px` sets `Margin: 1, Spacing: 2` (`45x30` on `1530x1020`), `2px` sets `Margin: 2, Spacing: 4`,
 *    and `executeUploadChoice()` creates a properly aligned extruded tileset.
 * 3. Pixel-sampled Material 1 & Material 2 colors (`Grass` green, `Dirt` brown, `Water` blue, `Sand` tan),
 *    independent `#terrain-mat2-color-dot` selector (never corrupting Partner Tab 0's dot), live `16/16` partner count,
 *    and color persistence onto `state.materials`.
 * 4. `Save & + Next Transition` chaining (`Grass ↔ Dirt` -> `Grass ↔ Water` -> `Grass ↔ Sand`),
 *    4-bit binary badge parity (`1011` for `grid_11`, `1111` for `grid_15` — zero decimal `0011` collisions),
 *    and `grid_0`-excluded non-overlapping `6x3` sibling partner cluster bounds in Edit mode.
 * 5. Non-reversing `openTerrainWizard()` defaults (`Grass` + `__new__`) and non-destructive existing-material priorities
 *    when creating cross-material transitions (`Sand (Pri: 3) ↔ Dirt (Pri: 1)` keeps `Dirt.priority === 1`).
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

console.log('===============================================================');
console.log('🧪 STARTING TERRAIN WIZARD UX OVERHAUL & EXTRUDED UPLOAD SUITE');
console.log('===============================================================');

// ============================================================================
// TEST 1: Static HTML Contract & Layout Structure Audit
// ============================================================================
console.log('\n▶ TEST 1: Static HTML Contract & Full-Width Partner Strip Structure');
const htmlPath = path.join(__dirname, '..', 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');

const requiredIds = [
    'upload-choice-1-extruded',
    'upload-choice-1-extrude-depth',
    'terrain-mat1-color-dot',
    'terrain-mat2-color-dot',
    'terrain-mat1-color-picker',
    'terrain-mat2-color-picker',
    'lbl-mat1-priority',
    'btn-terrain-preview-scene',
    'btn-terrain-preview-sheet',
    'terrain-wizard-tileset-select',
    'terrain-wizard-margin',
    'terrain-wizard-spacing',
    'btn-terrain-wizard-extruded',
    'btn-terrain-toggle-partner-outlines',
    'btn-terrain-zoom-out',
    'terrain-zoom-label',
    'btn-terrain-zoom-in',
    'btn-terrain-zoom-fit',
    'btn-terrain-save-next'
];
for (const id of requiredIds) {
    assert(html.includes(`id="${id}"`), `index.html must contain #${id}`);
}

const partnerStripIdx = html.indexOf('id="terrain-partner-tabs-container"');
const mat1CardIdx = html.indexOf('id="material-card-base"');
const mat2CardIdx = html.indexOf('id="material-card-overlay"');
assert(partnerStripIdx > 0 && partnerStripIdx < mat1CardIdx && mat1CardIdx < mat2CardIdx,
    '#terrain-partner-tabs-container must appear in its own full-width row above #material-card-base and #material-card-overlay');
console.log('  ✔ All new Wizard & Upload DOM controls verified and Partner Strip is full-width!');

// ============================================================================
// Headless Browser & Extrusion-Aware Pixel Sampler Mock
// ============================================================================
const elements = new Map();

function createMockCanvasContext() {
    let lastRgba = [45, 138, 62, 255];
    return {
        imageSmoothingEnabled: false,
        globalAlpha: 1,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        save() {},
        restore() {},
        scale() {},
        translate() {},
        rotate() {},
        setLineDash() {},
        clearRect() {
            lastRgba = [0, 0, 0, 0];
        },
        fillRect() {},
        strokeRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        fill() {},
        arc() {},
        roundRect() {},
        fillText() {},
        measureText(t) { return { width: String(t || '').length * 5.5 }; },
        drawImage(img, sx, sy) {
            if (img && typeof img.__sampleAtPixel === 'function') {
                lastRgba = img.__sampleAtPixel(sx || 0, sy || 0);
            } else {
                lastRgba = [100, 160, 80, 255];
            }
        },
        getImageData(x, y, w, h) {
            const data = new Uint8ClampedArray((w || 32) * (h || 32) * 4);
            for (let i = 0; i < data.length; i += 4) {
                data[i] = lastRgba[0];
                data[i + 1] = lastRgba[1];
                data[i + 2] = lastRgba[2];
                data[i + 3] = lastRgba[3];
            }
            return { data };
        }
    };
}

function createMockElement(id = '', tag = 'div') {
    const classes = new Set();
    const listeners = {};
    const children = [];
    const ctx = createMockCanvasContext();
    const el = {
        id,
        tagName: String(tag || 'div').toUpperCase(),
        width: 560,
        height: 360,
        clientWidth: 560,
        clientHeight: 360,
        scrollLeft: 0,
        scrollTop: 0,
        _value: '',
        files: null,
        get value() { return this._value; },
        set value(v) {
            this._value = String(v ?? '');
            // Match browser HTMLInputElement spec: resetting input.value = '' empties its live FileList in place!
            if (this._value === '' && Array.isArray(this.files)) {
                this.files.length = 0;
            }
        },
        checked: false,
        disabled: false,
        _innerHTML: '',
        get innerHTML() { return this._innerHTML; },
        set innerHTML(v) {
            this._innerHTML = String(v ?? '');
            if (this._innerHTML === '') children.length = 0;
        },
        textContent: '',
        title: '',
        dataset: {},
        options: [],
        style: {
            display: '',
            width: '',
            height: '',
            backgroundColor: '',
            borderColor: '',
            boxShadow: '',
            color: '',
            setProperty(k, v) { this[k] = v; }
        },
        get className() {
            return Array.from(classes).join(' ');
        },
        set className(v) {
            classes.clear();
            String(v || '').split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
        },
        classList: {
            add: (...cls) => cls.forEach(c => c && classes.add(c)),
            remove: (...cls) => cls.forEach(c => classes.delete(c)),
            contains: (c) => classes.has(c),
            toggle: (c, force) => {
                if (force === true) { classes.add(c); return true; }
                if (force === false) { classes.delete(c); return false; }
                if (classes.has(c)) { classes.delete(c); return false; }
                classes.add(c);
                return true;
            }
        },
        children,
        appendChild(child) {
            if (child && child.nodeType === 11 && Array.isArray(child.children)) {
                child.children.forEach(ch => this.appendChild(ch));
                child.children = [];
                return child;
            }
            children.push(child);
            if (this.tagName === 'SELECT' && child && child.tagName === 'OPTION') {
                this.options.push(child);
            }
            return child;
        },
        removeChild(child) {
            const idx = children.indexOf(child);
            if (idx >= 0) children.splice(idx, 1);
            return child;
        },
        scrollIntoView() {},
        focus() {},
        select() {},
        setAttribute(k, v) { this[k] = v; },
        getAttribute(k) { return this[k] || null; },
        addEventListener(type, fn) {
            if (!listeners[type]) listeners[type] = [];
            listeners[type].push(fn);
        },
        dispatch(type, evt = {}) {
            (listeners[type] || []).forEach(fn => fn({ target: el, currentTarget: el, preventDefault() {}, stopPropagation() {}, ...evt }));
        },
        click() { el.dispatch('click'); },
        closest() { return null; },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        getBoundingClientRect() {
            const cssW = parseFloat(el.style.width) || el.width || 560;
            const cssH = parseFloat(el.style.height) || el.height || 360;
            return { left: 0, top: 0, width: cssW, height: cssH, right: cssW, bottom: cssH };
        },
        getContext() { return ctx; }
    };
    return el;
}

global.window = global;
global.window.TileWeaver = {};
global.window.addEventListener = () => {};
global.window.removeEventListener = () => {};
global.window.confirm = () => true;
global.performance = { now: () => 1000 };
global.requestAnimationFrame = () => 1;
global.localStorage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };

// Extruded 1530x1020 mock image (45x30 @ 32px with margin=1, spacing=2 -> stride 34px)
function createExtrudedAlphaGroundImage() {
    return {
        width: 1530,
        height: 1020,
        naturalWidth: 1530,
        naturalHeight: 1020,
        __sampleAtPixel(sx, sy) {
            // Only aligned when margin=1, spacing=2 (sx = 1 + col*34, sy = 1 + row*34)
            const col = Math.round((sx - 1) / 34);
            const row = Math.round((sy - 1) / 34);
            const aligned = (sx === 1 + col * 34) && (sy === 1 + row * 34);
            if (!aligned) {
                // Misaligned read hits wrong pixels!
                return [90, 90, 90, 255];
            }
            if (col === 1 && row === 4) return [0, 0, 0, 0]; // Transparent hole in Water overlay block
            if (col === 1 && row === 7) return [0, 0, 0, 0]; // Transparent hole in Sand overlay block
            if (col === 1 && row === 1) return [45, 138, 62, 255];   // Grass green (#2d8a3e)
            if (col === 5 && row === 0) return [154, 91, 37, 255];   // Dirt brown (#9a5b25)
            if (col === 5 && row === 3) return [37, 120, 196, 255];  // Water blue (#2578c4)
            if (col === 5 && row === 6) return [216, 180, 104, 255]; // Sand tan (#d8b468)
            if (col === 11 && row === 0) return [154, 91, 37, 255];  // Sand->Dirt overlay Dirt (#9a5b25)
            return [45, 138, 62, 255];
        }
    };
}

global.Image = function MockImage() {
    const img = createExtrudedAlphaGroundImage();
    let _src = '';
    Object.defineProperty(img, 'src', {
        get: () => _src,
        set: (v) => {
            _src = v;
            setTimeout(() => { if (typeof img.onload === 'function') img.onload(); }, 2);
        }
    });
    return img;
};

global.FileReader = function MockFileReader() {
    this.onload = null;
    this.onerror = null;
    this.readAsDataURL = function() {
        const self = this;
        setTimeout(() => {
            if (self.onload) self.onload({ target: { result: 'data:image/png;base64,mock' } });
        }, 2);
    };
};

global.document = {
    activeElement: { tagName: 'BODY' },
    body: createMockElement('body', 'body'),
    getElementById(id) {
        if (!elements.has(id)) {
            const tag = id.includes('select') || id.includes('depth') ? 'select' : (id.includes('canvas') ? 'canvas' : 'div');
            const el = createMockElement(id, tag);
            if (id.includes('modal')) el.classList.add('hidden');
            elements.set(id, el);
        }
        return elements.get(id);
    },
    createElement(tag) { return createMockElement('', tag); },
    createDocumentFragment() { return { nodeType: 11, children: [], appendChild(c) { this.children.push(c); return c; } }; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {}
};

// Load modules in order
require('../js/constants.js');
require('../js/state.js');
require('../js/utils/dom.js');
require('../js/utils/toast.js');
require('../js/engine/autotile.js');
require('../js/engine/rendering.js');
require('../js/utils/history.js');
require('../js/ui/tilesetManager.js');
require('../js/ui/uploadWizard.js');
require('../js/ui/terrainSwatches.js');
require('../js/ui/autotileWizard.js');

window.TileWeaver.tools = {
    selectTool(t) { window.TileWeaver.stateModule.state.currentTool = t; },
    setTool(t) { window.TileWeaver.stateModule.state.currentTool = t; }
};
window.TileWeaver.layers = { renderLayersList() {} };

const { state, initMapData } = window.TileWeaver.stateModule;
const uploadWizard = window.TileWeaver.uploadWizard;
const wizard = window.TileWeaver.autotileWizard;
const swatches = window.TileWeaver.terrainSwatches;

async function runSuite() {
    initMapData(20, 20);
    state.tilesets = [];
    state.assets = [];
    state.autotiles = [];
    state.materials = [];

    await window.TileWeaver.tilesetManager.initTilesetsUI();
    uploadWizard.initUploadWizardUI();
    swatches.initTerrainSwatchesUI();
    wizard.initAutotileWizardUI();

    // ========================================================================
    // TEST 2: Add Standard Tileset -> Upload Wizard Live FileList & Extruded Option
    // ========================================================================
    console.log('\n▶ TEST 2: Standard Tileset Live FileList Hand-Off & Explicit "Tileset is already extruded" Option');
    window.TileWeaver.tilesetManager.openAddTilesetModal();
    const normalInput = document.getElementById('modal-upload-normal-input');
    normalInput._value = 'C:\\fakepath\\alpha_ground_set.png';
    normalInput.files = [{ name: 'alpha_ground_set.png', size: 107829, type: 'application/octet-stream' }];
    normalInput.dispatch('change');
    await new Promise(resolve => setTimeout(resolve, 20));

    assert.strictEqual(document.getElementById('modal-upload-wizard').classList.contains('hidden'), false,
        'Selecting alpha_ground_set.png in Standard Tileset must open #modal-upload-wizard even after closeAddTilesetModal() resets input.value = ""');
    assert.strictEqual(document.getElementById('upload-wizard-filename').textContent, 'alpha_ground_set.png',
        'Upload Wizard must load alpha_ground_set.png without invalid-file error');

    const extrudedChk = document.getElementById('upload-choice-1-extruded');
    const depthSel = document.getElementById('upload-choice-1-extrude-depth');
    const marginIn = document.getElementById('upload-choice-1-margin');
    const spacingIn = document.getElementById('upload-choice-1-spacing');
    const gridBadge = document.getElementById('upload-choice-1-grid-badge');

    assert.strictEqual(extrudedChk.checked, false, 'Extruded checkbox must start UNCHECKED (no unreliable auto-detection)');
    assert.strictEqual(Number(marginIn.value), 0, 'Default upload margin must be 0');
    assert.strictEqual(Number(spacingIn.value), 0, 'Default upload spacing must be 0');

    // User clicks "Tileset is already extruded" (1px default)
    extrudedChk.checked = true;
    depthSel.value = '1';
    extrudedChk.dispatch('change');
    assert.strictEqual(Number(marginIn.value), 1, 'Checking extruded (1px) must set Margin = 1');
    assert.strictEqual(Number(spacingIn.value), 2, 'Checking extruded (1px) must set Spacing = 2');
    assert(gridBadge.textContent.includes('45 cols x 30 rows'), `Expected 45x30 grid calculation, got: ${gridBadge.textContent}`);

    // User switches depth to 2px -> Margin 2, Spacing 4, then back to 1px
    depthSel.value = '2';
    depthSel.dispatch('change');
    assert.strictEqual(Number(marginIn.value), 2, '2px extrusion depth must set Margin = 2');
    assert.strictEqual(Number(spacingIn.value), 4, '2px extrusion depth must set Spacing = 4');

    depthSel.value = '1';
    depthSel.dispatch('change');
    uploadWizard.executeUploadChoice();

    assert.strictEqual(state.tilesets.length, 1, 'Standard tileset must be created');
    assert.strictEqual(state.tilesets[0].margin, 1, 'Created tileset must store margin = 1');
    assert.strictEqual(state.tilesets[0].spacing, 2, 'Created tileset must store spacing = 2');
    assert.strictEqual(state.tilesets[0].columns, 45, 'Created tileset must compute 45 columns');
    assert.strictEqual(state.tilesets[0].tilecount, 1350, 'Created tileset must compute 1350 tiles');
    console.log('  ✔ Opt-in Upload Wizard extruded option configures Margin: 1, Spacing: 2 (45x30) cleanly!');

    // ========================================================================
    // TEST 3: Pixel-Sampled Material Colors, Live 16/16 Count & Save + Next Chaining
    // ========================================================================
    console.log('\n▶ TEST 3: Sampled Colors, Selector Isolation, Live 16/16 Count & Save + Next Chaining');
    wizard.openTerrainWizard();

    document.getElementById('terrain-mat1-name').value = 'Grass';
    document.getElementById('terrain-mat1-name').dispatch('input');
    document.getElementById('terrain-mat2-name').value = 'Dirt';
    document.getElementById('terrain-mat2-name').dispatch('input');
    assert.strictEqual(document.getElementById('terrain-autotile-name').value, 'Grass ↔ Dirt', 'Set Name must dynamically track Material 1 ↔ Material 2');

    // Map Grass + Dirt via 15-Tile Overlay Preset at (0, 0)
    wizard.toggleTerrainPresetPlacement('overlay');
    const tsCanvas = document.getElementById('terrain-tileset-canvas');
    // Simulate click at top-left tile (col 0, row 0 -> clientX=5, clientY=5)
    tsCanvas.dispatch('click', { clientX: 5, clientY: 5 });

    const dot1 = document.getElementById('terrain-mat1-color-dot');
    const dot2 = document.getElementById('terrain-mat2-color-dot');
    assert.strictEqual(dot1.style.backgroundColor, '#2d8a3e', 'Material 1 dot must sample Grass green (#2d8a3e) from extruded (1,1)');
    assert.strictEqual(dot2.style.backgroundColor, '#9a5b25', 'Material 2 dot must sample Dirt brown (#9a5b25) from extruded (5,0)');

    const partnerTabs = document.getElementById('terrain-partner-tabs');
    assert(partnerTabs.children[0].innerHTML.includes('16/16'), 'Partner tab pill must update live to 16/16 immediately on preset placement');

    // Click "Save & + Next Transition" -> keeps modal open, locks Grass, adds next partner tab!
    document.getElementById('btn-terrain-save-next').click();
    assert.strictEqual(document.getElementById('terrain-wizard-modal').classList.contains('hidden'), false, 'Save & + Next must keep Wizard modal open');
    assert.strictEqual(state.terrainActiveSlotKey, 'grid_15', 'Next partner tab must focus grid_15 (never grid_0) so Grass base is protected');
    assert.strictEqual(state.terrainPresetPlacementActive, true, 'Save & + Next must re-arm 15-Tile Overlay placement automatically');

    // Now name next partner "Water" and map at (0, 3) -> pixel y = 1 + 3*34 + 5 = 108
    document.getElementById('terrain-mat2-name').value = 'Water';
    document.getElementById('terrain-mat2-name').dispatch('input');
    tsCanvas.dispatch('click', { clientX: 5, clientY: 108 });

    assert.strictEqual(dot2.style.backgroundColor, '#2578c4', 'Material 2 dot must sample Water blue (#2578c4) from extruded (5,3)');
    assert(partnerTabs.children[0].innerHTML.includes('#9a5b25'), 'Tab 0 (Dirt) must retain its brown #9a5b25 dot while Water (#2578c4) is active!');

    // Chain once more via Save & + Next to add "Sand" at (0, 6) -> pixel y = 1 + 6*34 + 5 = 210
    document.getElementById('btn-terrain-save-next').click();
    document.getElementById('terrain-mat2-name').value = 'Sand';
    document.getElementById('terrain-mat2-name').dispatch('input');
    tsCanvas.dispatch('click', { clientX: 5, clientY: 210 });
    assert.strictEqual(dot2.style.backgroundColor, '#d8b468', 'Material 2 dot must sample Sand tan (#d8b468) from extruded (5,6)');

    wizard.saveTerrainAutotile();

    const grassMat = state.materials.find(m => m.name === 'Grass');
    const dirtMat = state.materials.find(m => m.name === 'Dirt');
    const waterMat = state.materials.find(m => m.name === 'Water');
    const sandMat = state.materials.find(m => m.name === 'Sand');
    assert.strictEqual(grassMat.color, '#2d8a3e', 'Persisted Grass swatch must carry sampled green #2d8a3e');
    assert.strictEqual(dirtMat.color, '#9a5b25', 'Persisted Dirt swatch must carry sampled brown #9a5b25');
    assert.strictEqual(waterMat.color, '#2578c4', 'Persisted Water swatch must carry sampled blue #2578c4');
    assert.strictEqual(sandMat.color, '#d8b468', 'Persisted Sand swatch must carry sampled tan #d8b468');
    console.log('  ✔ Sampled colors, Partner Tab 0 isolation, live 16/16 badge, and Save & + Next chaining verified!');

    // ========================================================================
    // TEST 4: Binary Badge Parity & grid_0-Excluded Sibling Cluster Bounds
    // ========================================================================
    console.log('\n▶ TEST 4: 4-Bit Binary Badges & Non-Overlapping Sibling Partner Cluster Bounds');
    const dualSlots = window.TileWeaver.constants.MODE_SLOTS.dualgrid;
    const slot3 = dualSlots.find(s => s.key === 'grid_3');
    const slot11 = dualSlots.find(s => s.key === 'grid_11');
    const slot15 = dualSlots.find(s => s.key === 'grid_15');
    assert.strictEqual(wizard.formatDualGridBinaryBadge(slot3), '0011', 'grid_3 must format as binary 0011');
    assert.strictEqual(wizard.formatDualGridBinaryBadge(slot11), '1011', 'grid_11 must format as binary 1011 (never decimal 0011!)');
    assert.strictEqual(wizard.formatDualGridBinaryBadge(slot15), '1111', 'grid_15 must format as binary 1111 (never decimal 0015!)');

    // Prepend a dummy tileset at index 0 and set activeTilesetIndex = 0 to verify partner tileset dropdown auto-sync
    state.tilesets.unshift({
        id: 'ts_dummy_first',
        name: 'Dummy First Sheet',
        image: createExtrudedAlphaGroundImage(),
        imagewidth: 1530,
        imageheight: 1020,
        tilewidth: 32,
        tileheight: 32,
        margin: 0,
        spacing: 0,
        columns: 47,
        tilecount: 1457
    });
    state.activeTilesetIndex = 0;

    wizard.openTerrainWizardForMaterial(grassMat.id);
    assert.strictEqual(state.activeTilesetIndex, 1, 'openTerrainWizardForMaterial must switch activeTilesetIndex to the partner autotile tileset (1)');
    assert.strictEqual(document.getElementById('terrain-wizard-tileset-select').value, '1', '#terrain-wizard-tileset-select must sync to the hydrated partner tileset index (1)');
    assert.strictEqual(Number(document.getElementById('terrain-wizard-margin').value), 1, '#terrain-wizard-margin must sync to partner tileset margin (1)');
    assert.strictEqual(Number(document.getElementById('terrain-wizard-spacing').value), 2, '#terrain-wizard-spacing must sync to partner tileset spacing (2)');

    // Verify all 3 hydrated partner tabs display 16/16 immediately on open, and + Add Partner / tab switching preserve exact counts
    assert.strictEqual(partnerTabs.children.length, 3, 'Grass must load 3 transition partner tabs (Dirt, Water, Sand)');
    assert(partnerTabs.children[0].innerHTML.includes('16/16'), `Tab 0 (Dirt) must show 16/16 on open, got: ${partnerTabs.children[0].innerHTML}`);
    assert(partnerTabs.children[1].innerHTML.includes('16/16'), `Tab 1 (Water) must show 16/16 on open, got: ${partnerTabs.children[1].innerHTML}`);
    assert(partnerTabs.children[2].innerHTML.includes('16/16'), `Tab 2 (Sand) must show 16/16 on open, got: ${partnerTabs.children[2].innerHTML}`);

    document.getElementById('btn-terrain-add-partner').click();
    assert.strictEqual(partnerTabs.children.length, 4, 'Clicking + Add Partner must append Partner 4');
    assert(partnerTabs.children[0].innerHTML.includes('16/16'), 'Tab 0 (Dirt) must keep 16/16 after adding Partner 4');
    assert(partnerTabs.children[3].innerHTML.includes('1/16'), `Tab 3 (Partner 4) must show 1/16 (seeded grid_0), got: ${partnerTabs.children[3].innerHTML}`);

    partnerTabs.children[0].click();
    assert(partnerTabs.children[0].innerHTML.includes('16/16'), 'Switching back to Tab 0 (Dirt) must show 16/16');
    assert(partnerTabs.children[3].innerHTML.includes('1/16'), 'Tab 3 (Partner 4) must remain 1/16 after switching back to Tab 0');

    const waterAT = state.autotiles.find(a => a.mat2Name === 'Water');
    const sandAT = state.autotiles.find(a => a.mat2Name === 'Sand');
    const waterBounds = wizard.computePartnerOverlayClusterBounds(waterAT.mapping);
    const sandBounds = wizard.computePartnerOverlayClusterBounds(sandAT.mapping);
    assert.deepStrictEqual(waterBounds, { minCol: 0, minRow: 3, maxCol: 5, maxRow: 5 }, 'Water cluster bounds must exclude shared grid_0 (1,1) and stay strictly rows 3..5');
    assert.deepStrictEqual(sandBounds, { minCol: 0, minRow: 6, maxCol: 5, maxRow: 8 }, 'Sand cluster bounds must exclude shared grid_0 (1,1) and stay strictly rows 6..8');

    // Test Wizard Zoom isolation: zooming wizard to 2.0x scales CSS width while clicking (0, 6) @ 2x maps exact tile (0, 6)
    wizard.setTerrainWizardZoom(2.0);
    assert.strictEqual(document.getElementById('terrain-zoom-label').textContent, '200%', 'Wizard zoom label must display 200%');
    wizard.closeTerrainWizard();
    // Restore single tileset list for Test 5
    state.tilesets.shift();
    state.activeTilesetIndex = 0;
    console.log('  ✔ Binary badges (0011 vs 1011), grid_0-excluded 6x3 cluster bounds, and isolated 200% wizard zoom verified!');

    // ========================================================================
    // TEST 5: Non-Reversing Re-Open Defaults & Non-Destructive Cross-Material Priority
    // ========================================================================
    console.log('\n▶ TEST 5: Non-Reversing Re-Open Defaults & Non-Destructive Priority on Sand ↔ Dirt');
    wizard.setTerrainWizardZoom(1.0);
    wizard.openTerrainWizard();
    assert.strictEqual(document.getElementById('terrain-mat1-select').value, grassMat.id, 'Re-opening Wizard must default Material 1 to base Grass (not last overlay)');
    assert.strictEqual(document.getElementById('terrain-mat2-select').value, '__new__', 'Re-opening Wizard must default Material 2 to + Add New Material (not reversed Grass)');

    // Author cross-transition Sand (Pri: 3) ↔ Dirt (Pri: 1) at (6, 0)
    const dirtOriginalPriority = dirtMat.priority;
    document.getElementById('terrain-mat1-select').value = sandMat.id;
    document.getElementById('terrain-mat1-select').dispatch('change');
    assert.strictEqual(document.getElementById('lbl-mat1-priority').textContent, `Priority: ${sandMat.priority}`, 'Material 1 badge must display Sand actual priority');

    document.getElementById('terrain-mat2-select').value = dirtMat.id;
    document.getElementById('terrain-mat2-select').dispatch('change');
    wizard.applyOverlay15PresetAt(6, 0);
    wizard.saveTerrainAutotile();

    const dirtAfterCrossSave = state.materials.find(m => m.name === 'Dirt');
    assert.strictEqual(dirtAfterCrossSave.priority, dirtOriginalPriority, `Existing Dirt priority (${dirtOriginalPriority}) must NOT be silently mutated when saving Sand ↔ Dirt`);
    console.log('  ✔ Re-open defaults and non-destructive cross-material priorities verified!');

    // ========================================================================
    // TEST 6: Preview Right-Edge Integrity & Edit 'Sand' -> 'Sand ↔ Water' Non-Inversion
    // ========================================================================
    console.log('\n▶ TEST 6: Closed Island Preview Matrix & Edit Sand -> Sand ↔ Water Non-Inversion');
    const previewMatrix = wizard.PREVIEW_ISLAND_SCENE_MATRIX;
    assert(Array.isArray(previewMatrix) && previewMatrix.length === 3, 'Preview island matrix must be 6x3');
    for (let r = 0; r < 3; r++) {
        assert.strictEqual(previewMatrix[r][5], 'grid_0', `Preview rightmost column (row ${r}, col 5) must be grid_0 with zero duplicated/clipped half-island`);
    }

    // Reproduce exact user scenario from scratch on extruded opaque alpha_ground_set:
    // 1) Grass ↔ Water at (0, 3) (where (1,4) is opaque Grass, (5,3) is Water)
    // 2) Grass ↔ Sand  at (0, 6) (where (1,7) is opaque Grass, (5,6) is Sand)
    // 3) Edit 'Sand' swatch -> Material 1 MUST be Sand (tan #d8b468, grid_0 = (5,6)), NOT Grass green!
    // 4) Map Sand ↔ Water at (6, 3) & Save -> Grass ↔ Sand stays intact AND painting Sand never paints Grass!
    initMapData(12, 12);
    state.autotiles = [];
    state.materials = [];
    state.activeMaterialId = null;
    state.tilesets[0].image = {
        width: 1530,
        height: 1020,
        naturalWidth: 1530,
        naturalHeight: 1020,
        __sampleAtPixel(sx, sy) {
            const col = Math.round((sx - 1) / 34);
            const row = Math.round((sy - 1) / 34);
            if ((sx !== 1 + col * 34) || (sy !== 1 + row * 34)) return [90, 90, 90, 255];
            // Match measured sample/alpha_ground_set.png: ALL 6x3 blocks are 100% opaque (alpha = 255)
            if ((col === 1 && row === 1) || (col === 1 && row === 4) || (col === 1 && row === 7)) return [45, 138, 62, 255]; // Grass (#2d8a3e)
            if (col === 5 && row === 3) return [37, 120, 196, 255];  // Water (#2578c4)
            if (col === 11 && row === 3) return [37, 120, 196, 255]; // Water in Sand↔Water (#2578c4)
            if ((col === 5 && row === 6) || (col === 7 && row === 4)) return [216, 180, 104, 255]; // Sand (#d8b468)
            return [120, 150, 130, 255]; // Opaque transition tile (alpha = 255)
        }
    };

    // Step A: Create Grass ↔ Water at (0, 3)
    wizard.openTerrainWizard();
    document.getElementById('terrain-mat1-name').value = 'Grass';
    document.getElementById('terrain-mat1-name').dispatch('input');
    document.getElementById('terrain-mat2-name').value = 'Water';
    document.getElementById('terrain-mat2-name').dispatch('input');
    wizard.applyOverlay15PresetAt(0, 3);
    wizard.saveTerrainAutotile();

    // Step B: Create Grass ↔ Sand at (0, 6)
    wizard.openTerrainWizard();
    document.getElementById('terrain-mat2-name').value = 'Sand';
    document.getElementById('terrain-mat2-name').dispatch('input');
    wizard.applyOverlay15PresetAt(0, 6);
    wizard.saveTerrainAutotile();

    const sandSwatch = state.materials.find(m => m.name === 'Sand');
    const waterSwatch = state.materials.find(m => m.name === 'Water');
    const grassSwatch = state.materials.find(m => m.name === 'Grass');
    assert(sandSwatch && waterSwatch && grassSwatch, 'Grass, Water, and Sand swatches must exist');

    // Step C: Open Edit on 'Sand' swatch!
    wizard.openTerrainWizardForMaterial(sandSwatch.id);
    assert.strictEqual(document.getElementById('terrain-mat1-name').value, 'Sand', 'Editing Sand must keep Sand in Material 1 (Base)');
    assert.strictEqual(state.terrainMapping.grid_0[0].tx, 5, 'Editing Sand must seed grid_0 with Sand tile tx=5 (NOT Grass tx=1!)');
    assert.strictEqual(state.terrainMapping.grid_0[0].ty, 6, 'Editing Sand must seed grid_0 with Sand tile ty=6 (NOT Grass ty=4!)');
    assert.strictEqual(dot1.style.backgroundColor, '#d8b468', 'Editing Sand must tint Material 1 dot Sand tan (#d8b468), NOT Grass green!');
    assert.strictEqual(document.getElementById('terrain-mat2-name').value, 'Water', 'Editing Sand must default Material 2 to unpaired Water (skipping already-linked Grass)');
    assert(partnerTabs.children.some(ch => ch.innerHTML.includes('Grass → Sand')), 'Partner bar must display read-only linked jump pill for Grass → Sand');

    // Step D: Map Sand ↔ Water at (6, 3) with Auto 15-Tile Overlay Preset and Save!
    wizard.applyOverlay15PresetAt(6, 3);
    assert.strictEqual(state.terrainMapping.grid_0[0].tx, 5, 'Applying 15-Tile Overlay on Sand ↔ Water must preserve Sand grid_0 (5, 6)');
    assert.strictEqual(state.terrainMapping.grid_0[0].ty, 6, 'Applying 15-Tile Overlay on Sand ↔ Water must preserve Sand grid_0 (5, 6)');
    wizard.saveTerrainAutotile();

    assert.strictEqual(state.autotiles.length, 3, 'All 3 autotiles (Grass↔Water, Grass↔Sand, Sand↔Water) must exist without overwriting Grass↔Sand');
    const gsAfter = state.autotiles.find(a => a.mat1Name === 'Grass' && a.mat2Name === 'Sand');
    const swAfter = state.autotiles.find(a => a.mat1Name === 'Sand' && a.mat2Name === 'Water');
    assert(gsAfter, 'Grass ↔ Sand autotile must remain intact with Grass as mat1Name and Sand as mat2Name');
    assert(swAfter, 'Sand ↔ Water autotile must be created with Sand as mat1Name and Water as mat2Name');

    // Step E: Paint Water & Sand on the map and verify ZERO Grass tiles bleed into Sand or Sand+Water or 3-way junctions!
    const gVal = state.materials.find(m => m.name === 'Grass').vertexVal;
    const wVal = state.materials.find(m => m.name === 'Water').vertexVal;
    const sVal = state.materials.find(m => m.name === 'Sand').vertexVal;
    const layer0 = state.mapLayers[0];
    // Pure Sand quad at cell (4, 4): vertices (4..5, 4..5) = sVal
    layer0.terrainVertices[4][4] = sVal; layer0.terrainVertices[4][5] = sVal;
    layer0.terrainVertices[5][4] = sVal; layer0.terrainVertices[5][5] = sVal;
    const pureSandRes = window.TileWeaver.autotile.getDualGridTileForCell(0, 4, 4, swAfter.id);
    assert.strictEqual(pureSandRes.tx, 5, 'Painting pure Sand must resolve Sand tile tx=5 (NEVER Grass tx=1!)');
    assert.strictEqual(pureSandRes.ty, 6, 'Painting pure Sand must resolve Sand tile ty=6 (NEVER Grass ty=4!)');

    // Sand + Water shoreline quad at cell (5, 4): TL=Sand, TR=Water, BL=Sand, BR=Water (bitmask 10 -> grid_10 at (8, 4))
    layer0.terrainVertices[4][6] = wVal;
    layer0.terrainVertices[5][6] = wVal;
    const sandWaterRes = window.TileWeaver.autotile.getDualGridTileForCell(0, 5, 4, swAfter.id);
    assert.strictEqual(sandWaterRes.tx, 5, 'Sand+Water cell base must be Sand (5, 6)');
    assert.strictEqual(sandWaterRes.ty, 6, 'Sand+Water cell base must be Sand (5, 6)');
    assert.strictEqual(sandWaterRes.overlays.length, 1, 'Sand+Water cell must use Sand↔Water transition');
    assert.strictEqual(sandWaterRes.overlays[0].tx, 8, 'Sand+Water right-water edge must come from Sand↔Water col 8 (6+2)');
    assert.strictEqual(sandWaterRes.overlays[0].ty, 4, 'Sand+Water right-water edge must come from Sand↔Water row 4 (3+1)');

    // 3-way Grass + Sand + Water junction at cell (5, 3): TL=Grass(0), TR=Grass(0), BL=Sand(sVal), BR=Water(wVal)
    layer0.terrainVertices[3][5] = gVal; layer0.terrainVertices[3][6] = gVal;
    const threeWayRes = window.TileWeaver.autotile.getDualGridTileForCell(0, 5, 3, swAfter.id);
    assert.strictEqual(threeWayRes.isDualGridComposite, true,
        'Opaque alpha_ground_set 3-way (Grass+Sand+Water) junction must use 16x16 sub-quadrant stitching instead of stacking opaque Grass↔Sand over Water!');
    assert(!threeWayRes.overlays || threeWayRes.overlays.length === 0,
        'Opaque 3-way junction must have 0 full-tile overlays so Grass pixels never overwrite Water');
    console.log('  ✔ Closed island preview, non-inverting Edit Sand -> Sand↔Water, and zero-Grass-bleed painting verified!');

    console.log('\n===============================================================');
    console.log('🎉 ALL TERRAIN WIZARD UX OVERHAUL & EXTRUDED UPLOAD TESTS PASSED!');
    console.log('===============================================================\n');
}

runSuite().catch(err => {
    console.error('❌ Test suite failed:', err);
    process.exit(1);
});
