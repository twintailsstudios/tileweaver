/**
 * @fileoverview Automated Regression Test Suite: Large-Map Viewport Windowing, Zoom-Out Coverage & Panning
 * Validates:
 * 1. `#canvas-wrapper` Flexbox shrink protection (`shrink-0` in index.html, `flex-shrink: 0` in styles.css & inline).
 * 2. Zoom-aware virtual backing-store sizing across 240x240 (7680x7680px) and 500x500 (16000x16000px) maps
 *    while preserving `<= 4096x4096` physical canvas cap and `imageSmoothingEnabled === false`.
 * 3. Clean state reset when resizing from >4096px back down to <=4096px maps.
 * 4. Exact pointer-to-world coordinate mapping (`getCanvasPixelCoordinates`) across zoom levels and pan offsets.
 * 5. Single-pass centered camera reset (`zoomLevel = 1.0, panX = 0, panY = 0`) in `synchronizeAppAfterMapImport`.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.join(__dirname, '..');

console.log('===============================================================');
console.log('🧪 STARTING LARGE-MAP VIEWPORT & VIRTUAL WINDOW TEST SUITE');
console.log('===============================================================');

// 1. Static Markup & CSS Layout Guard Audit
console.log('\n▶ TEST 1: #canvas-wrapper Flexbox Shrink Protection in HTML & CSS');
const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf8');
const stylesCss = fs.readFileSync(path.join(ROOT_DIR, 'css', 'styles.css'), 'utf8');

const wrapperTagMatch = indexHtml.match(/<div[^>]*id="canvas-wrapper"[^>]*>/);
assert(wrapperTagMatch, '#canvas-wrapper element must exist in index.html');
assert(wrapperTagMatch[0].includes('shrink-0'), '#canvas-wrapper in index.html must include shrink-0 class');
assert(/#canvas-wrapper\s*\{[^}]*flex-shrink\s*:\s*0\s*;/.test(stylesCss), 'css/styles.css must enforce #canvas-wrapper { flex-shrink: 0; }');
console.log('  ✔ index.html and css/styles.css protect #canvas-wrapper from Flexbox horizontal shrinkage!');

// 2. Headless DOM & Canvas Mock Setup
global.window = global;
global.window.TileWeaver = {};
global.performance = { now: () => 1000 };
global.requestAnimationFrame = (cb) => setTimeout(cb, 16);

const elementStore = new Map();

function parseTranslatePx(transformStr) {
    if (!transformStr) return { x: 0, y: 0 };
    const m = String(transformStr).match(/translate\(\s*([-\d.]+)px\s*,\s*([-\d.]+)px\s*\)/);
    if (!m) return { x: 0, y: 0 };
    return { x: parseFloat(m[1]) || 0, y: parseFloat(m[2]) || 0 };
}

function makeMockCtx() {
    return {
        imageSmoothingEnabled: true,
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
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        drawImage() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        fill() {},
        arc() {},
        fillText() {},
        setLineDash() {},
        measureText(t) { return { width: String(t || '').length * 6 }; }
    };
}

const mockContainer = {
    id: 'map-container',
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {},
    getBoundingClientRect() {
        return { left: 300, top: 56, width: 1200, height: 800, right: 1500, bottom: 856 };
    }
};

const mockWrapper = {
    id: 'canvas-wrapper',
    style: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    getBoundingClientRect() {
        const state = global.window.TileWeaver.stateModule.state;
        const zoom = state.zoomLevel || 1.0;
        const w = (parseFloat(this.style.width) || (state.mapWidth * state.TILE_SIZE)) * zoom;
        const h = (parseFloat(this.style.height) || (state.mapHeight * state.TILE_SIZE)) * zoom;
        const cRect = mockContainer.getBoundingClientRect();
        const cx = cRect.left + cRect.width / 2 + (state.panX || 0);
        const cy = cRect.top + cRect.height / 2 + (state.panY || 0);
        return { left: cx - w / 2, top: cy - h / 2, width: w, height: h, right: cx + w / 2, bottom: cy + h / 2 };
    }
};

const mapCtx = makeMockCtx();
let internalCanvasW = 800;
let internalCanvasH = 600;

const mockMapCanvas = {
    id: 'map-canvas',
    style: {},
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {},
    get width() { return internalCanvasW; },
    set width(v) {
        internalCanvasW = v;
        // Per HTML5 Canvas 2D spec: setting canvas.width resets context state including imageSmoothingEnabled!
        mapCtx.imageSmoothingEnabled = true;
    },
    get height() { return internalCanvasH; },
    set height(v) {
        internalCanvasH = v;
        mapCtx.imageSmoothingEnabled = true;
    },
    getContext() { return mapCtx; },
    getBoundingClientRect() {
        const state = global.window.TileWeaver.stateModule.state;
        const zoom = state.zoomLevel || 1.0;
        const wrapRect = mockWrapper.getBoundingClientRect();
        const cssW = parseFloat(this.style.width) || internalCanvasW;
        const cssH = parseFloat(this.style.height) || internalCanvasH;
        const tr = parseTranslatePx(this.style.transform);
        const left = wrapRect.left + tr.x * zoom;
        const top = wrapRect.top + tr.y * zoom;
        const width = cssW * zoom;
        const height = cssH * zoom;
        return { left, top, width, height, right: left + width, bottom: top + height };
    }
};

elementStore.set('map-container', mockContainer);
elementStore.set('canvas-wrapper', mockWrapper);
elementStore.set('map-canvas', mockMapCanvas);

global.document = {
    getElementById(id) {
        if (!elementStore.has(id)) {
            elementStore.set(id, {
                id,
                value: '',
                textContent: '',
                style: {},
                dataset: {},
                classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
                addEventListener() {},
                getContext() { return makeMockCtx(); },
                getBoundingClientRect() { return { left: 0, top: 0, width: 256, height: 256, right: 256, bottom: 256 }; }
            });
        }
        return elementStore.get(id);
    },
    createElement(tag) {
        if (String(tag).toUpperCase() === 'CANVAS') {
            const ctx = makeMockCtx();
            return {
                width: 32,
                height: 32,
                style: {},
                getContext() { return ctx; }
            };
        }
        return { style: {}, classList: { add() {}, remove() {} }, appendChild() {} };
    },
    querySelectorAll() { return []; },
    addEventListener() {}
};

require('../js/constants.js');
require('../js/state.js');
require('../js/utils/dom.js');
require('../js/utils/toast.js');
require('../js/utils/history.js');
require('../js/engine/autotile.js');
require('../js/engine/rendering.js');
require('../js/engine/exportImport.js');
require('../js/ui/viewport.js');

const { state, initMapData } = global.window.TileWeaver.stateModule;
const rendering = global.window.TileWeaver.rendering;
const viewport = global.window.TileWeaver.viewport;
const exportImport = global.window.TileWeaver.exportImport;

initMapData();
rendering.initRenderingElements();

// 3. Test 240x240 (7680x7680px) Virtual Backing Store Across Zoom Levels
console.log('\n▶ TEST 2: 240x240 (7680x7680px) Zoom-Aware Virtual Windowing & VRAM Cap');
state.mapWidth = 240;
state.mapHeight = 240;
state.TILE_SIZE = 32;
state.zoomLevel = 1.0;
state.panX = 0;
state.panY = 0;

rendering.resizeCanvases();
rendering.drawMap();

assert.strictEqual(mockWrapper.style.flexShrink, '0', 'Wrapper must enforce flexShrink = 0');
assert.strictEqual(mockWrapper.style.width, '7680px', 'Wrapper width must equal 7680px');
assert.strictEqual(mockWrapper.style.height, '7680px', 'Wrapper height must equal 7680px');
assert.strictEqual(mockMapCanvas.width, 4096, 'At 100% zoom, backing width must be 4096px');
assert.strictEqual(mockMapCanvas.style.width, '4096px', 'At 100% zoom, CSS world span must be 4096px');
assert.strictEqual(mockMapCanvas.style.transform, 'translate(1792px, 1792px)', 'At 100% zoom centered, canvasOrigin must be (1792, 1792)');
assert.strictEqual(mapCtx.imageSmoothingEnabled, false, 'imageSmoothingEnabled must remain false at 100% zoom');

// Verify viewport container [300..1500] is 100% covered by #map-canvas at 100% zoom!
let cBox = mockMapCanvas.getBoundingClientRect();
let vBox = mockContainer.getBoundingClientRect();
assert(cBox.left <= vBox.left && cBox.right >= vBox.right, `At 100% zoom, canvas [${cBox.left}..${cBox.right}] must cover viewport [${vBox.left}..${vBox.right}]`);

// Zoom out to 75%
viewport.setZoomLevel(0.75);
assert.strictEqual(mockMapCanvas.width, 4080, 'At 75% zoom, backing width must be tile-aligned 4080px (<= 4096)');
assert.strictEqual(mockMapCanvas.style.width, '5440px', 'At 75% zoom, world span must expand to 5440px (170 tiles)');
assert.strictEqual(mockMapCanvas.width / parseFloat(mockMapCanvas.style.width), 0.75, 'Backing-to-world ratio must equal exact 0.75');
assert.strictEqual(mapCtx.imageSmoothingEnabled, false, 'imageSmoothingEnabled must remain false after resize to 75%');
cBox = mockMapCanvas.getBoundingClientRect();
assert(cBox.left <= vBox.left && cBox.right >= vBox.right, 'At 75% zoom, canvas must completely cover viewport');

// Zoom out to 50% -> Entire 7680x7680 map fits inside <= 4096 backing store!
viewport.setZoomLevel(0.5);
assert.strictEqual(mockMapCanvas.style.width, '7680px', 'At 50% zoom, canvas must span 100% of 7680px map width');
assert.strictEqual(mockMapCanvas.style.height, '7680px', 'At 50% zoom, canvas must span 100% of 7680px map height');
assert.strictEqual(mockMapCanvas.width, 3840, 'At 50% zoom, backing width must be 3840px (<= 4096)');
assert.strictEqual(mockMapCanvas.style.transform, '', 'At 50% zoom, canvasOrigin must be (0, 0) with empty transform');
assert.strictEqual(mapCtx.imageSmoothingEnabled, false, 'imageSmoothingEnabled must remain false after resize to 50%');

// Zoom out to 25% on 240x240 and 500x500
viewport.setZoomLevel(0.25);
assert.strictEqual(mockMapCanvas.style.width, '7680px', 'At 25% zoom on 240x240, canvas must span full 7680px');
assert.strictEqual(mockMapCanvas.width, 1920, 'At 25% zoom on 240x240, backing width must be 1920px');
assert.strictEqual(mapCtx.imageSmoothingEnabled, false, 'imageSmoothingEnabled must remain false at 25%');

state.mapWidth = 500;
state.mapHeight = 500;
rendering.resizeCanvases();
rendering.drawMap();
assert.strictEqual(mockMapCanvas.style.width, '16000px', 'At 25% zoom on 500x500, canvas must span full 16000px');
assert.strictEqual(mockMapCanvas.width, 4000, 'At 25% zoom on 500x500, backing width must be 4000px (<= 4096)');
assert.strictEqual(mockMapCanvas.style.transform, '', 'At 25% zoom on 500x500, full map fits with zero offset');
console.log('  ✔ 240x240 and 500x500 maps cover full viewport across all zoom levels within 4096px cap!');

// 4. Test Pointer Coordinate Accuracy Across Zoom & Pan States
console.log('\n▶ TEST 3: Pointer-to-World Coordinate Accuracy Across Zoom & Pan States');
state.mapWidth = 240;
state.mapHeight = 240;
state.TILE_SIZE = 32;

const vCenterClientX = vBox.left + vBox.width / 2; // 900
const vCenterClientY = vBox.top + vBox.height / 2; // 456

for (const testCase of [
    { zoom: 1.0, panX: 0, panY: 0 },
    { zoom: 1.0, panX: 640, panY: -320 },
    { zoom: 1.0, panX: -2200, panY: 1800 },
    { zoom: 0.75, panX: -480, panY: 240 },
    { zoom: 0.5, panX: 800, panY: -600 },
    { zoom: 0.25, panX: -300, panY: 200 }
]) {
    state.zoomLevel = testCase.zoom;
    state.panX = testCase.panX;
    state.panY = testCase.panY;
    viewport.updateZoomUI();
    rendering.drawMap();

    // Expected world pixel at viewport center: worldMid - pan / zoom
    const expectedWorldX = 3840 - (testCase.panX / testCase.zoom);
    const expectedWorldY = 3840 - (testCase.panY / testCase.zoom);

    const hit = rendering.getCanvasPixelCoordinates(mockMapCanvas, {
        clientX: vCenterClientX,
        clientY: vCenterClientY
    });

    assert(Math.abs(hit.x - expectedWorldX) <= 1, `World X mismatch at zoom=${testCase.zoom}, panX=${testCase.panX}: got ${hit.x}, expected ${expectedWorldX}`);
    assert(Math.abs(hit.y - expectedWorldY) <= 1, `World Y mismatch at zoom=${testCase.zoom}, panY=${testCase.panY}: got ${hit.y}, expected ${expectedWorldY}`);
    assert.strictEqual(hit.col, Math.floor(expectedWorldX / 32), `Grid col mismatch at zoom=${testCase.zoom}`);
    assert.strictEqual(hit.row, Math.floor(expectedWorldY / 32), `Grid row mismatch at zoom=${testCase.zoom}`);
}
console.log('  ✔ getCanvasPixelCoordinates maps screen events to exact world & tile coordinates at all zooms/pans!');

// 5. Test Downsizing Back to Small Map (<= 4096px)
console.log('\n▶ TEST 4: Clean Style Reset When Resizing Back to <= 4096px Map');
state.mapWidth = 30;
state.mapHeight = 20;
state.zoomLevel = 1.0;
state.panX = 0;
state.panY = 0;
rendering.resizeCanvases();
rendering.drawMap();

assert.strictEqual(mockMapCanvas.width, 960, 'Small map width must reset to 960px');
assert.strictEqual(mockMapCanvas.height, 640, 'Small map height must reset to 640px');
assert.strictEqual(mockMapCanvas.style.width, '', 'Small map style.width must clear to empty string');
assert.strictEqual(mockMapCanvas.style.height, '', 'Small map style.height must clear to empty string');
assert.strictEqual(mockMapCanvas.style.transform, '', 'Small map style.transform must clear to empty string');
console.log('  ✔ Small map transition clears virtual window inline styles cleanly!');

// 6. Test Single-Pass Camera Reset on synchronizeAppAfterMapImport
console.log('\n▶ TEST 5: Single-Pass Centered Camera Reset on Map Import');
state.mapWidth = 240;
state.mapHeight = 240;
state.zoomLevel = 0.5;
state.panX = -950;
state.panY = 420;

let drawMapCount = 0;
const origDrawMap = rendering.drawMap;
rendering.drawMap = function(...args) {
    drawMapCount++;
    return origDrawMap.apply(this, args);
};

exportImport.synchronizeAppAfterMapImport();
rendering.drawMap = origDrawMap;

assert.strictEqual(state.zoomLevel, 1.0, 'Import sync must reset zoomLevel to 1.0');
assert.strictEqual(state.panX, 0, 'Import sync must reset panX to 0');
assert.strictEqual(state.panY, 0, 'Import sync must reset panY to 0');
assert.strictEqual(drawMapCount, 1, 'Import sync must execute drawMap() exactly once (no double render)');
assert.strictEqual(mockMapCanvas.width, 4096, 'Import sync must size canvas at 100% zoom on first pass');
assert.strictEqual(mockMapCanvas.style.transform, 'translate(1792px, 1792px)', 'Import sync must center virtual window at (1792, 1792)');
console.log('  ✔ synchronizeAppAfterMapImport centers camera at 100% (0, 0) in a single drawMap() pass!');

console.log('\n===============================================================');
console.log('🎉 ALL LARGE-MAP VIEWPORT & VIRTUAL WINDOW TESTS PASSED (5/5)!');
console.log('===============================================================');
