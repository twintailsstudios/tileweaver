/**
 * @fileoverview TileWeaver - Ecological AI Material & Terrain Swatches Automated Test Suite
 * @subsystem Export, Import, Live Inspector & Material Studio Verification
 * @archetype Automated-HeadlessVerificationSuite
 * @tickBudget <= 0.0ms (Offline CI/CD verification script)
 * @spatialAOI Validates constants, DOM IDs, alpha_ground_set ecological swatches, inspector polymorphism, history undo/redo, and TMJ round-trip
 * @databaseResilience N/A (Deterministic in-memory harness)
 * @memoryGC Ephemeral test process
 * @authors TastyTails & TileWeaver Engineering
 */

'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

console.log('===============================================================');
console.log('🧪 STARTING AI MATERIAL & ECOLOGICAL SWATCHES TEST SUITE');
console.log('===============================================================\n');

const ROOT = path.resolve(__dirname, '..');

// 1. Audit index.html for the 4 AI Material <select> controls & zero duplicate IDs
console.log('▶ TEST 1: HTML Contract & Unique Element IDs');
const indexHtml = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const requiredSelectIds = [
    'quick-mat-ai-material',
    'live-prop-ai-material',
    'mat-prop-ai-material',
    'new-mat-ai-material'
];
for (const selId of requiredSelectIds) {
    assert(indexHtml.includes(`id="${selId}"`), `index.html must include <select id="${selId}">`);
}
const idCounts = new Map();
const idRegex = /\bid="([^"]+)"/g;
let match;
while ((match = idRegex.exec(indexHtml)) !== null) {
    idCounts.set(match[1], (idCounts.get(match[1]) || 0) + 1);
}
for (const [id, count] of idCounts.entries()) {
    assert.strictEqual(count, 1, `Duplicate HTML id="${id}" found (${count} times)`);
}
console.log('  ✔ All 4 AI Material <select> controls verified with 0 duplicate HTML IDs!\n');

// 2. Setup headless DOM + load TileWeaver UMD modules
const elemMap = new Map();
function makeMockEl(id, tag = 'DIV') {
    const classes = new Set();
    const listeners = {};
    const el = {
        id,
        tagName: tag.toUpperCase(),
        value: '',
        checked: false,
        textContent: '',
        innerHTML: '',
        title: '',
        disabled: false,
        style: {},
        children: [],
        listeners,
        classList: {
            add: (...cs) => cs.forEach(c => classes.add(c)),
            remove: (...cs) => cs.forEach(c => classes.delete(c)),
            toggle: (c, force) => {
                const next = force !== undefined ? !!force : !classes.has(c);
                if (next) classes.add(c); else classes.delete(c);
                return next;
            },
            contains: (c) => classes.has(c)
        },
        addEventListener: (ev, fn) => {
            listeners[ev] = listeners[ev] || [];
            listeners[ev].push(fn);
        },
        dispatch: (ev, payload = {}) => {
            (listeners[ev] || []).forEach(fn => fn(Object.assign({ target: el, stopPropagation: () => {}, preventDefault: () => {} }, payload)));
        },
        appendChild: (child) => { el.children.push(child); return child; },
        insertAdjacentHTML: () => {},
        remove: () => {},
        focus: () => {},
        select: () => {},
        blur: () => {},
        setAttribute: () => {},
        removeAttribute: () => {},
        contains: () => false,
        closest: () => null,
        querySelector: () => makeMockEl('sub', 'INPUT'),
        querySelectorAll: () => [],
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 32 }),
        getContext: () => ({
            imageSmoothingEnabled: false,
            clearRect: () => {},
            fillRect: () => {},
            strokeRect: () => {},
            drawImage: () => {},
            save: () => {},
            restore: () => {},
            beginPath: () => {},
            moveTo: () => {},
            lineTo: () => {},
            closePath: () => {},
            clip: () => {},
            stroke: () => {},
            fillText: () => {}
        }),
        toDataURL: () => 'data:image/png;base64,AA=='
    };
    return el;
}

global.window = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener: () => {},
    confirm: () => true
};
global.Image = class MockImage {
    constructor() {
        this.width = 1440;
        this.height = 960;
        this.naturalWidth = 1440;
        this.naturalHeight = 960;
    }
    set src(val) {
        this._src = val;
        if (typeof this.onload === 'function') this.onload();
    }
    get src() { return this._src || ''; }
};
global.document = {
    activeElement: { tagName: 'BODY' },
    getElementById: (id) => {
        if (!elemMap.has(id)) elemMap.set(id, makeMockEl(id));
        return elemMap.get(id);
    },
    createElement: (tag) => makeMockEl('', tag),
    createDocumentFragment: () => makeMockEl('frag', 'FRAGMENT'),
    querySelectorAll: () => []
};

const moduleOrder = [
    'js/constants.js',
    'js/state.js',
    'js/utils/dom.js',
    'js/utils/toast.js',
    'js/utils/history.js',
    'js/engine/autotile.js',
    'js/engine/rendering.js',
    'js/engine/exportImport.js',
    'js/ui/terrainSwatches.js',
    'js/ui/tileProperties.js',
    'js/ui/objectInspector.js',
    'js/ui/materialProperties.js'
];
for (const rel of moduleOrder) {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    eval(code);
}
window.TileWeaver.tools = { selectTool: (t) => { window.TileWeaver.stateModule.state.currentTool = t; } };

const constants = window.TileWeaver.constants;
const { state } = window.TileWeaver.stateModule;
const swatches = window.TileWeaver.terrainSwatches;
const tileProps = window.TileWeaver.tileProperties;
const objInspector = window.TileWeaver.objectInspector;
const matProps = window.TileWeaver.materialProperties;
const history = window.TileWeaver.history;
const exportImport = window.TileWeaver.exportImport;

// 3. Validate AI_MATERIAL_TYPES & AI_MATERIAL_KEYS
console.log('▶ TEST 2: Frozen AI_MATERIAL_TYPES Taxonomy Parity');
const expectedKeys = [
    '',
    'ground',
    'tall_grass',
    'edible_vegetation',
    'water_source',
    'sunbathing_spot',
    'elevated_terrain',
    'cliff_wall',
    'tree',
    'bush',
    'boulder',
    'indoor_sanctuary'
];
assert.deepStrictEqual(Array.from(constants.AI_MATERIAL_KEYS), expectedKeys);
assert(Object.isFrozen(constants.AI_MATERIAL_TYPES), 'AI_MATERIAL_TYPES must be frozen');
assert(constants.isValidAiMaterial('sunbathing_spot'), 'sunbathing_spot must validate');
assert(constants.isValidAiMaterial('tall_grass'), 'tall_grass must validate');
assert(!constants.isValidAiMaterial('lava_portal_xyz'), 'unknown aiMaterial must be rejected');
console.log('  ✔ Canonical 12-entry AI_MATERIAL_TYPES frozen & verified!\n');

// 4. Verify Clean New-Map Zero-Seeding + Ecological Swatch Tagging & Undo/Redo
console.log('▶ TEST 3: Zero Unsolicited Preset Seeding + Ecological Swatches + Undo/Redo');
swatches.initTerrainSwatchesUI();
tileProps.initTilePropertiesUI();
matProps.initMaterialPropertiesUI();

state.tilesets = [
    {
        id: 'ts_3',
        name: 'alpha_ground_set',
        filename: 'alpha_ground_set.png',
        image: { width: 1440, height: 960 },
        tilewidth: 32,
        tileheight: 32,
        columns: 45,
        tilecount: 1350,
        margin: 0,
        spacing: 0,
        tileProperties: {}
    }
];
state.autotiles = [];
state._alphaEcologicalSwatchesSeeded = null;
state.materials = [];
swatches.syncMaterialsFromAutotiles();
assert.strictEqual(state.materials.length, 0, 'Loading alpha_ground_set on an empty map must NOT auto-seed unsolicited preset materials');
window.TileWeaver.dom.setProjectProfile('ecological');
assert.strictEqual(state.materials.length, 0, 'Switching project profile to ecological must NOT inject unsolicited materials');

// Register explicit user/imported autotiles and verify canonical aiMaterial inference & anchor sync
state.autotiles = [
    {
        id: 'at_grass_water',
        name: 'Grass ↔ Water',
        mode: 'dualgrid',
        tilesetId: 'ts_3',
        mat1Name: 'Grass',
        mat2Name: 'Water',
        mapping: { grid_0: { tx: 1, ty: 1 }, grid_15: { tx: 5, ty: 3 } }
    },
    {
        id: 'at_eco_tall_grass',
        name: 'Tall Grass',
        mode: 'dualgrid',
        tilesetId: 'ts_3',
        mat1Name: 'Tall Grass',
        mat2Name: 'Tall Grass',
        mapping: { grid_0: { tx: 19, ty: 1 }, grid_15: { tx: 19, ty: 1 } }
    },
    {
        id: 'at_eco_clover',
        name: 'Clover Patch',
        mode: 'dualgrid',
        tilesetId: 'ts_3',
        mat1Name: 'Clover Patch',
        mat2Name: 'Clover Patch',
        mapping: { grid_0: { tx: 20, ty: 1 }, grid_15: { tx: 20, ty: 1 } }
    },
    {
        id: 'at_eco_basking',
        name: 'Sunlit Basking Stone',
        mode: 'dualgrid',
        tilesetId: 'ts_3',
        mat1Name: 'Sunlit Basking Stone',
        mat2Name: 'Sunlit Basking Stone',
        mapping: { grid_0: { tx: 2, ty: 2 }, grid_15: { tx: 2, ty: 2 } }
    },
    {
        id: 'at_eco_ramp',
        name: 'Plateau Ramp',
        mode: 'dualgrid',
        tilesetId: 'ts_3',
        mat1Name: 'Plateau Ramp',
        mat2Name: 'Plateau Ramp',
        mapping: { grid_0: { tx: 21, ty: 1 }, grid_15: { tx: 21, ty: 1 } }
    }
];
state.materials = [];
swatches.syncMaterialsFromAutotiles();
state.materials.forEach(m => swatches.syncMaterialAnchorTileAiProperty(m));

const tallGrass = state.materials.find(m => m.name === 'Tall Grass');
const cloverPatch = state.materials.find(m => m.name === 'Clover Patch');
const baskingStone = state.materials.find(m => m.name === 'Sunlit Basking Stone');
const plateauRamp = state.materials.find(m => m.name === 'Plateau Ramp');
const waterMat = state.materials.find(m => m.name === 'Water');

assert(tallGrass && tallGrass.aiMaterial === 'tall_grass', 'Tall Grass ecological swatch must default to tall_grass');
assert(cloverPatch && cloverPatch.aiMaterial === 'edible_vegetation', 'Clover Patch must default to edible_vegetation');
assert(baskingStone && baskingStone.aiMaterial === 'sunbathing_spot', 'Sunlit Basking Stone must default to sunbathing_spot');
assert(plateauRamp && plateauRamp.aiMaterial === 'elevated_terrain', 'Plateau Ramp must default to elevated_terrain');
assert(waterMat && waterMat.aiMaterial === 'water_source', 'Water material must infer water_source');

// Edit via Material Properties Modal & verify Undo/Redo restores aiMaterial
history.pushHistoryState();
matProps.openMaterialPropertiesModal(tallGrass.id);
document.getElementById('mat-prop-ai-material').value = 'bush';
document.getElementById('mat-prop-ai-material').dispatch('change');
assert.strictEqual(tallGrass.aiMaterial, 'bush', 'Modal change must update material aiMaterial');
assert.strictEqual(state.tilesets[0].tileProperties[`${tallGrass.tx}_${tallGrass.ty}`].aiMaterial, 'bush', 'Anchor tile aiMaterial must sync');

history.undo();
const restoredTallGrass = state.materials.find(m => m.name === 'Tall Grass');
assert.strictEqual(restoredTallGrass.aiMaterial, 'tall_grass', 'Undo must restore material aiMaterial to tall_grass');
history.redo();
assert.strictEqual(state.materials.find(m => m.name === 'Tall Grass').aiMaterial, 'bush', 'Redo must re-apply bush aiMaterial');
history.undo();
console.log('  ✔ Ecological swatches, Material Studio modal, anchor sync, and Undo/Redo verified!\n');

// 5. Verify Live Inspector Polymorphism & basking_rock Walkable Sunlit Auto-Tagging
console.log('▶ TEST 4: Live Inspector Polymorphism & basking_rock Auto-Tagging');
state.mapLayers = [
    window.TileWeaver.stateModule.createNewLayerObject('ground', 'tilelayer'),
    window.TileWeaver.stateModule.createNewLayerObject('environment', 'objectgroup')
];
state.activeLayerIndex = 1;
const createdBaskingObj = objInspector.createObjectOnActiveLayer({
    name: 'basking_rock',
    x: 320,
    y: 480,
    width: 64,
    height: 48
});
assert(createdBaskingObj, 'basking_rock object must be created');
assert.strictEqual(createdBaskingObj.custom.blocked, false, 'basking_rock must default blocked=false');
assert.strictEqual(createdBaskingObj.custom.sunlit, true, 'basking_rock must default sunlit=true');
assert.strictEqual(createdBaskingObj.custom.aiMaterial, 'sunbathing_spot', 'basking_rock must default aiMaterial=sunbathing_spot');
assert(createdBaskingObj.properties.some(p => p.name === 'aiMaterial' && p.value === 'sunbathing_spot'), 'TMJ properties array must carry aiMaterial=sunbathing_spot');

state.selectedObjectId = createdBaskingObj.id;
tileProps.renderTilePropertiesForm();
assert.strictEqual(document.getElementById('live-prop-ai-material').value, 'sunbathing_spot', 'Live inspector must populate sunbathing_spot for selected basking_rock');

// Switch to Grid Tile & assign indoor_sanctuary via Live Inspector
state.activeLayerIndex = 0;
state.selectedObjectId = null;
state.activeTilesetIndex = 0;
tileProps.updateLiveTilePropertiesPanel(4, 2);
document.getElementById('live-prop-ai-material').value = 'indoor_sanctuary';
tileProps.saveCurrentTileProperties();
assert.strictEqual(state.tilesets[0].tileProperties['4_2'].aiMaterial, 'indoor_sanctuary');
console.log('  ✔ Polymorphic Live Inspector & walkable sunlit basking_rock verified!\n');

// 6. Verify Tiled TMJ Export -> Import Round-Trip
console.log('▶ TEST 5: Tiled TMJ Export -> Import Round-Trip');
let exportedJsonStr = null;
exportImport.downloadFile = (content) => { exportedJsonStr = content; };
exportImport.exportTiledTMJ('test_eco_map.json');
assert(exportedJsonStr, 'exportTiledTMJ must emit JSON payload');

const parsedTmj = JSON.parse(exportedJsonStr);
const exportedGroundTs = parsedTmj.tilesets.find(t => t.name === 'alpha_ground_set');
const exportedTallGrassTile = exportedGroundTs.tiles.find(t => t.id === (tallGrass.ty * 45 + tallGrass.tx));
assert(exportedTallGrassTile && exportedTallGrassTile.properties.some(p => p.name === 'aiMaterial' && p.value === 'tall_grass'),
    'Exported TMJ tileset must carry aiMaterial=tall_grass on Tall Grass anchor tile');
const exportedSanctuaryTile = exportedGroundTs.tiles.find(t => t.id === (2 * 45 + 4));
assert(exportedSanctuaryTile && exportedSanctuaryTile.properties.some(p => p.name === 'aiMaterial' && p.value === 'indoor_sanctuary'),
    'Exported TMJ tileset must carry aiMaterial=indoor_sanctuary on edited tile (4,2)');

// Mutate state and re-import to prove lossless round-trip
state.materials = [];
state.tilesets = [];
state.mapLayers = [];
(async () => {
    await exportImport.importMapJSON(parsedTmj);
    const reimportedTallGrass = state.materials.find(m => m.name === 'Tall Grass');
    assert(reimportedTallGrass && reimportedTallGrass.aiMaterial === 'tall_grass', 'Re-imported Tall Grass material must retain aiMaterial=tall_grass');
    const reimportedEnv = state.mapLayers.find(l => l.name === 'environment');
    const reimportedRock = reimportedEnv.objects.find(o => o.name === 'basking_rock');
    assert(reimportedRock && reimportedRock.custom.aiMaterial === 'sunbathing_spot' && reimportedRock.custom.blocked === false,
        'Re-imported basking_rock object must retain walkable sunbathing_spot metadata');
    assert.strictEqual(state.tilesets[0].tileProperties['4_2'].aiMaterial, 'indoor_sanctuary',
        'Re-imported grid tile (4,2) must retain aiMaterial=indoor_sanctuary');

    console.log('  ✔ Tiled TMJ export -> import round-trip preserved 100% of aiMaterial & basking_rock metadata!\n');
    console.log('===============================================================');
    console.log('🎉 ALL AI MATERIAL & ECOLOGICAL SWATCHES TESTS PASSED (5/5)!');
    console.log('===============================================================\n');
})().catch(err => {
    console.error(err);
    process.exit(1);
});
