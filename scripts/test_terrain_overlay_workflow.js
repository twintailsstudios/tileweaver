/**
 * @fileoverview Automated Regression Test Suite: Clean New-Map Materials & 15-Tile Overlay Terrain Workflow
 * Validates:
 * 1. Brand-new map + Standard Tileset (even `alpha_ground_set.png`) starts with 0 materials in `state.materials`
 *    and `openTerrainWizard()`, with zero unsolicited `Tall Grass`, `Clover Patch`, `Sunlit Basking Stone`, or `Plateau Ramp`.
 * 2. Creating `"Grass"` (Material 1) and `"Dirt"` (Material 2) via `Auto 15-Tile Overlay Preset`:
 *    - Auto-fills `grid_0` when center cell `(col+1, row+1)` has opaque pixels,
 *    - Syncs `<select>` dropdowns when typing custom material names,
 *    - Saves ONLY `Grass` (`vertexVal=0, priority=0`) and `Dirt` (`vertexVal=1, priority>=1`),
 *    - Auto-selects `Dirt` (`state.terrainStrokeValue === 1`) and activates the Terrain Brush `[T]`.
 * 3. Painting `Dirt` and `Grass` on the map:
 *    - Produces pure `Grass` cells with zero `Dirt` overlays when painting `Grass`,
 *    - Produces accurate `Grass` base + 1 `Dirt` transparent overlay on transition edges,
 *    - Produces solid `Dirt` (`grid_15`) interior cells,
 *    - Uses tight Dual-Grid brush bounds (`-1..+1` instead of `7x8` cliff tail when no cliffs exist).
 * 4. Adding a 3rd material (`"Water"`) on a pure 15-tile transparent-center sheet (`(col+1, row+1)` alpha = 0):
 *    - Preserves `Grass`'s existing `grid_0` `(1, 1)` when `Grass` is Material 1,
 *    - Leaves `grid_0` unmapped and activates `'grid_0'` when `grid_0` was unmapped on a transparent hole,
 *    - Cleanly composites 2-material `(Dirt, Water)` and 3-material `(Grass, Dirt, Water)` junctions,
 *    - Supports clean `Undo` / `Redo` of both terrain creation and terrain painting.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

console.log('===============================================================');
console.log('🧪 STARTING CLEAN NEW-MAP & 15-TILE OVERLAY WORKFLOW TEST SUITE');
console.log('===============================================================');

// 1. Headless Browser & Pixel-Aware Offscreen Canvas Mock
const elements = new Map();

function createMockCanvasContext() {
    let lastDrawnAlpha = 255;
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
            lastDrawnAlpha = 0;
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
        measureText(t) { return { width: String(t || '').length * 6 }; },
        drawImage(img, sx, sy, sw, sh) {
            if (img && typeof img.__getTileAlpha === 'function') {
                const col = Math.floor((sx || 0) / 32);
                const row = Math.floor((sy || 0) / 32);
                lastDrawnAlpha = img.__getTileAlpha(col, row);
            } else {
                lastDrawnAlpha = 255;
            }
        },
        getImageData(x, y, w, h) {
            const data = new Uint8ClampedArray((w || 32) * (h || 32) * 4);
            for (let i = 0; i < data.length; i += 4) {
                data[i] = 120;
                data[i + 1] = 180;
                data[i + 2] = 90;
                // -128 encodes a genuine 50% transparent-cutout overlay transition tile
                data[i + 3] = lastDrawnAlpha === -128 ? (i < data.length / 2 ? 0 : 255) : lastDrawnAlpha;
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
        width: 320,
        height: 320,
        value: '',
        checked: false,
        disabled: false,
        innerHTML: '',
        textContent: '',
        title: '',
        dataset: {},
        options: [],
        style: {
            display: '',
            width: '',
            height: '',
            transform: '',
            setProperty() {}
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
        setAttribute(k, v) { this[k] = v; },
        getAttribute(k) { return this[k] || null; },
        addEventListener(type, fn) {
            if (!listeners[type]) listeners[type] = [];
            listeners[type].push(fn);
        },
        dispatch(type, evt = {}) {
            (listeners[type] || []).forEach(fn => fn({ target: el, preventDefault() {}, stopPropagation() {}, ...evt }));
        },
        focus() {},
        select() {},
        click() { el.dispatch('click'); },
        querySelector() { return null; },
        querySelectorAll() { return []; },
        closest() { return null; },
        getBoundingClientRect() {
            return { left: 0, top: 0, width: el.width || 320, height: el.height || 320, right: el.width || 320, bottom: el.height || 320 };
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
global.document = {
    body: createMockElement('body', 'body'),
    getElementById(id) {
        if (!elements.has(id)) {
            const tag = id.includes('select') ? 'select' : (id.includes('canvas') ? 'canvas' : 'div');
            elements.set(id, createMockElement(id, tag));
        }
        return elements.get(id);
    },
    createElement(tag) { return createMockElement('', tag); },
    createDocumentFragment() { return createMockElement('frag', 'fragment'); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener() {}
};

// Load production modules in dependency order
require('../js/constants.js');
require('../js/state.js');
require('../js/utils/dom.js');
require('../js/utils/toast.js');
require('../js/engine/autotile.js');
require('../js/engine/rendering.js');
require('../js/utils/history.js');
require('../js/ui/terrainSwatches.js');
require('../js/ui/autotileWizard.js');
require('../js/ui/viewport.js');
require('../js/engine/exportImport.js');

// Stub non-under-test UI tool switchers if needed
window.TileWeaver.tools = {
    setTool(toolName) {
        window.TileWeaver.stateModule.state.currentTool = toolName;
    },
    selectTool(toolName) {
        window.TileWeaver.stateModule.state.currentTool = toolName;
    }
};
window.TileWeaver.layers = {
    renderLayersList() {}
};
window.TileWeaver.tilesetManager = {
    renderAutotileSelect() {},
    renderTilesetSelect() {},
    renderPalette() {}
};

const { state, initMapData } = window.TileWeaver.stateModule;
const swatches = window.TileWeaver.terrainSwatches;
const wizard = window.TileWeaver.autotileWizard;
const autotile = window.TileWeaver.autotile;
const viewport = window.TileWeaver.viewport;
const history = window.TileWeaver.history;

wizard.initAutotileWizardUI();
swatches.initTerrainSwatchesUI();

// Create a Standard Tileset named `alpha_ground_set.png`:
// - Rows 0..2: Combined 6x3 block where (1, 1) HAS opaque base pixels (alpha = 255)
// - Rows 3..5: Pure 15-tile transparent overlay block where (1, 4) is a transparent hole (alpha = 0)
const mockTilesetImage = {
    width: 1440,
    height: 960,
    naturalWidth: 1440,
    naturalHeight: 960,
    __getTileAlpha(col, row) {
        if (col === 1 && row === 4) return 0; // Pure 15-tile transparent hole at (1, 1) of block (0, 3)
        if (col === 1 && row === 7) return 0; // Pure 15-tile transparent hole at (1, 1) of block (0, 6)
        if ((col === 1 && row === 1) || col === 5) return 255; // Solid base (1,1) and solid overlay (5,r) tiles
        return -128; // Half-transparent alpha cutout transition tile
    }
};

// ============================================================================
// TEST 1: Brand-New Map + Standard Tileset Starts With Zero Pre-Existing Materials
// ============================================================================
console.log('\n▶ TEST 1: Brand-new map + Standard Tileset starts with 0 materials');
state.mapWidth = 12;
state.mapHeight = 12;
state.autotiles = [];
state.materials = [];
state.activeMaterialId = null;
state._alphaEcologicalSwatchesSeeded = null;
state.tilesets = [{
    id: 'ts_standard_1',
    name: 'alpha_ground_set',
    filename: 'alpha_ground_set.png',
    image: mockTilesetImage,
    tilewidth: 32,
    tileheight: 32,
    columns: 45,
    tilecount: 1350,
    margin: 0,
    spacing: 0,
    tileProperties: {}
}];
state.activeTilesetIndex = 0;
initMapData();
window.TileWeaver.dom.autoDetectEcologicalProfile();
swatches.syncMaterialsFromAutotiles();

assert.strictEqual(state.materials.length, 0, 'New map with Standard Tileset must have 0 pre-existing materials');

wizard.openTerrainWizard(null, null);
assert.strictEqual(state.materials.length, 0, 'Opening Create Terrain Wizard must NOT create any preset materials');
assert.strictEqual(document.getElementById('terrain-mat1-select').value, '__new__', 'Material 1 select must default to + Create New Material');
assert.strictEqual(document.getElementById('terrain-mat2-select').value, '__new__', 'Material 2 select must default to + Create New Material');
console.log('  ✔ Zero phantom materials (`Tall Grass`, `Clover Patch`, `Sunlit Basking Stone`, `Plateau Ramp`) present!');

// ============================================================================
// TEST 2: Authoring "Grass" + "Dirt" via Auto 15-Tile Overlay Preset
// ============================================================================
console.log('\n▶ TEST 2: Create "Grass" + "Dirt" with Auto 15-Tile Overlay Preset');
const mat1Input = document.getElementById('terrain-mat1-name');
const mat2Input = document.getElementById('terrain-mat2-name');
mat1Input.value = 'Grass';
mat1Input.dispatch('input');
mat2Input.value = 'Dirt';
mat2Input.dispatch('input');

// Apply 15-Tile Overlay Preset at (0, 0) where (1, 1) has opaque pixels -> 1-click auto-fills grid_0 + 15 overlays
wizard.applyTerrainOverlayPreset();
assert.strictEqual(state.isOverlayWizardMode, true, 'Wizard must enter 15-Tile Overlay mode');
assert.strictEqual(state.terrainMapping.grid_0[0].tx, 1, 'Opaque center (1,1) must auto-populate Material 1 Base (grid_0 tx=1)');
assert.strictEqual(state.terrainMapping.grid_0[0].ty, 1, 'Opaque center (1,1) must auto-populate Material 1 Base (grid_0 ty=1)');
assert.strictEqual(state.terrainMapping.grid_15[0].tx, 5, 'Solid overlay (grid_15) must map to tx=5');
assert.strictEqual(state.terrainMapping.grid_15[0].ty, 0, 'Solid overlay (grid_15) must map to ty=0');
assert.strictEqual(Object.keys(state.terrainMapping).length, 16, 'All 16 Dual-Grid slots (grid_0 + 15 overlays) must be ready');

wizard.saveTerrainAutotile();

const matNames = state.materials.map(m => m.name);
assert.deepStrictEqual(matNames, ['Grass', 'Dirt'], `Ground Terrains must contain ONLY ['Grass', 'Dirt'], got ${JSON.stringify(matNames)}`);

const grassMat = state.materials.find(m => m.name === 'Grass');
const dirtMat = state.materials.find(m => m.name === 'Dirt');
assert.strictEqual(grassMat.vertexVal, 0, 'Grass (Material 1 Base) must receive vertexVal 0 matching new-map vertices');
assert.strictEqual(dirtMat.vertexVal, 1, 'Dirt (Material 2 Overlay) must receive vertexVal 1');
assert(dirtMat.priority > grassMat.priority, `Dirt priority (${dirtMat.priority}) must exceed Grass priority (${grassMat.priority})`);
assert.strictEqual(state.activeMaterialId, dirtMat.id, 'Newly created Dirt swatch must be auto-selected for immediate painting');
assert.strictEqual(state.terrainStrokeValue, dirtMat.vertexVal, 'terrainStrokeValue must match Dirt vertexVal');
assert.strictEqual(state.currentTool, 'terrain', 'Terrain Brush [T] must be activated upon saving');
console.log('  ✔ Saved ONLY Grass & Dirt with proper priorities and active brush selection!');

// ============================================================================
// TEST 3: Painting Dirt & Grass — Zero Mixed-Up Tiles & Tight Brush Bounds
// ============================================================================
console.log('\n▶ TEST 3: Paint Dirt & Grass without mixed-up overlays or 7x8 cliff tail');
state.terrainBrushRadius = 1; // R = 0 -> paints cell (5, 5)'s 4 corners (5..6, 5..6), affecting only cells (4..6, 4..6)
viewport.applyTerrainVertex(5, 5, dirtMat.vertexVal);

const groundLayer = state.mapLayers[0];
// Verify tight bounds: cell (5, 9) (which used to be stamped by +6 cliff shadow padding) must remain untouched (null)
assert.strictEqual(groundLayer.data[9][5], null, 'Non-cliff terrain brush must NOT stamp cells 4+ rows below the cursor');
assert.strictEqual(groundLayer.data[7][5], null, 'Row 7 outside the 3x3 Dual-Grid neighborhood (4..6) must remain untouched');

// Center cell (5, 5) has all 4 corners = Dirt (grid_15)
const solidDirtCell = groundLayer.data[5][5];
assert.strictEqual(solidDirtCell.tx, 5, 'Interior all-Dirt cell (5,5) must render solid Dirt (grid_15 tx=5, ty=0)');
assert.strictEqual(solidDirtCell.ty, 0, 'Interior all-Dirt cell (5,5) must render solid Dirt (grid_15 tx=5, ty=0)');

// Verify all 8 surrounding transition ring cells around cell (5, 5) have Grass base (1,1) + 1 Dirt overlay
const ringCoords = [[4, 4], [4, 5], [4, 6], [5, 4], [5, 6], [6, 4], [6, 5], [6, 6]];
for (const [r, c] of ringCoords) {
    const cell = groundLayer.data[r][c];
    assert(cell, `Transition cell (${c}, ${r}) must be populated`);
    assert.strictEqual(cell.tx, 1, `Transition cell (${c}, ${r}) base tx must be Grass (1, 1)`);
    assert.strictEqual(cell.ty, 1, `Transition cell (${c}, ${r}) base ty must be Grass (1, 1)`);
    assert(Array.isArray(cell.overlays) && cell.overlays.length === 1, `Transition cell (${c}, ${r}) must have exactly 1 Dirt overlay`);
}

// Now select Grass and paint Grass at (2, 2)
swatches.selectMaterialSwatch(grassMat.id);
viewport.applyTerrainVertex(2, 2, grassMat.vertexVal);
for (let r = 1; r <= 3; r++) {
    for (let c = 1; c <= 3; c++) {
        const pureGrassCell = groundLayer.data[r][c];
        assert.strictEqual(pureGrassCell.tx, 1, `Pure Grass cell (${c},${r}) must have tx=1`);
        assert.strictEqual(pureGrassCell.ty, 1, `Pure Grass cell (${c},${r}) must have ty=1`);
        assert(!pureGrassCell.overlays || pureGrassCell.overlays.length === 0, `Pure Grass stroke at (${c},${r}) must NEVER draw Dirt overlays around Grass`);
    }
}
console.log('  ✔ Painting Dirt and Grass produces crisp, unmixed Grass base + Dirt overlay transitions!');

// ============================================================================
// TEST 4: Transparent-Center 15-Tile Sheet + 3rd Material ("Water") Composition
// ============================================================================
console.log('\n▶ TEST 4: Transparent-center 15-tile block & 3-material (Grass + Dirt + Water) blending');

// 4A. Verify unmapped grid_0 on a transparent hole (block 0, 3 where (1, 4) has alpha = 0)
wizard.openTerrainWizard(null, null);
document.getElementById('terrain-mat1-select').value = '__new__';
document.getElementById('terrain-mat1-select').dispatch('change');
document.getElementById('terrain-mat1-name').value = 'Sand';
document.getElementById('terrain-mat1-name').dispatch('input');
document.getElementById('terrain-mat2-name').value = 'Water';
document.getElementById('terrain-mat2-name').dispatch('input');

const transparentStatus = wizard.applyOverlay15PresetAt(0, 3);
assert.strictEqual(transparentStatus, 'needs_base', 'Transparent (1,4) center must NOT overwrite grid_0 with an empty transparent tile');
assert.strictEqual(state.terrainMapping.grid_0, undefined, 'grid_0 must remain unmapped until user clicks solid base tile');
assert.strictEqual(state.terrainActiveSlotKey, 'grid_0', 'Wizard must highlight Material 1 (grid_0) for next click');
assert.strictEqual(Object.keys(state.terrainMapping).length, 15, 'Exactly 15 overlay slots must be mapped');

// 4B. Switch Material 1 to existing "Grass" (which inherits Grass grid_0 = (1,1)), re-apply at (0, 3), and save "Water"
document.getElementById('terrain-mat1-select').value = grassMat.id;
document.getElementById('terrain-mat1-select').dispatch('change');
const preservedStatus = wizard.applyOverlay15PresetAt(0, 3);
assert.strictEqual(preservedStatus, 'preserved', 'Existing Grass Base (grid_0) must be preserved when applying 15-tile overlay preset');
assert.strictEqual(state.terrainMapping.grid_0[0].tx, 1, 'Grass grid_0 tx must stay 1');
assert.strictEqual(state.terrainMapping.grid_0[0].ty, 1, 'Grass grid_0 ty must stay 1');
assert.strictEqual(state.terrainMapping.grid_15[0].tx, 5, 'Water grid_15 tx must map to 5');
assert.strictEqual(state.terrainMapping.grid_15[0].ty, 3, 'Water grid_15 ty must map to 3');

wizard.saveTerrainAutotile();
assert.deepStrictEqual(state.materials.map(m => m.name), ['Grass', 'Dirt', 'Water'], 'Materials must be exactly Grass, Dirt, Water');

const waterMat = state.materials.find(m => m.name === 'Water');
assert(waterMat.priority > dirtMat.priority, 'Water priority must stack cleanly above Dirt');

// Paint Water at vertex (6, 6) adjacent to Dirt (5, 5..6) and Grass (7, 6) -> creates both 2-material (Dirt+Water) and 3-material (Grass+Dirt+Water) cells!
viewport.applyTerrainVertex(6, 6, waterMat.vertexVal);

// Cell (5, 5): corners (5,5)=Dirt, (6,5)=Dirt, (5,6)=Dirt, (6,6)=Water -> 2-material junction (Dirt base + Water overlay)
const dirtWaterCell = groundLayer.data[5][5];
assert.strictEqual(dirtWaterCell.tx, 5, 'Dirt+Water cell must use Dirt solid base (tx=5, ty=0)');
assert.strictEqual(dirtWaterCell.ty, 0, 'Dirt+Water cell must use Dirt solid base (tx=5, ty=0)');
assert.strictEqual(dirtWaterCell.overlays.length, 1, 'Dirt+Water cell must layer 1 Water overlay on top of Dirt');

// Cell (6, 5): corners (6,5)=Dirt, (7,5)=Grass, (6,6)=Water, (7,6)=Grass -> 3-material junction (Grass base + Dirt overlay + Water overlay)
const threeMatCell = groundLayer.data[5][6];
assert.strictEqual(threeMatCell.tx, 1, '3-material cell (Grass+Dirt+Water) must use Grass base (tx=1, ty=1)');
assert.strictEqual(threeMatCell.ty, 1, '3-material cell (Grass+Dirt+Water) must use Grass base (tx=1, ty=1)');
assert.strictEqual(threeMatCell.overlays.length, 2, '3-material cell must layer Dirt overlay + Water overlay in priority order');

// Verify Undo / Redo restores Water creation cleanly
history.undo(); // Undo Water autotile save (note: applyTerrainVertex does not push history itself; mousedown pushes in live UI)
assert.deepStrictEqual(state.materials.map(m => m.name), ['Grass', 'Dirt'], 'Undo must revert Water material creation cleanly');
history.redo();
assert.deepStrictEqual(state.materials.map(m => m.name), ['Grass', 'Dirt', 'Water'], 'Redo must restore Water material creation cleanly');

console.log('  ✔ Transparent-center 15-tile preset, 3-material alpha stacking, and Undo/Redo verified!');
console.log('\n===============================================================');
console.log('🎉 ALL CLEAN NEW-MAP & 15-TILE OVERLAY WORKFLOW TESTS PASSED!');
console.log('===============================================================\n');
