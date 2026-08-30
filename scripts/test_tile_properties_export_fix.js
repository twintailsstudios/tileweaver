const assert = require('assert');
const fs = require('fs');

global.window = {};
global.document = {
    createElement: () => ({
        getContext: () => ({ imageSmoothingEnabled: false, drawImage: () => {}, clearRect: () => {} }),
        toDataURL: () => 'data:image/png;base64,mock',
        appendChild: () => {},
        removeChild: () => {},
        click: () => {}
    }),
    getElementById: () => null
};

window.TileWeaver = window.TileWeaver || {};
window.TileWeaver.rendering = { drawTileTransformed: () => {} };
window.TileWeaver.autotile = { drawAutotileCellSubQuadrants: () => {} };

require('../js/constants.js');
require('../js/state.js');
require('../js/utils/toast.js');
require('../js/utils/history.js');
require('../js/engine/extruder.js');
require('../js/engine/exportImport.js');

console.log("--- STARTING TILE PROPERTIES & STRIDE VERIFICATION TEST ---");

const state = window.TileWeaver.stateModule.state;
state.mapWidth = 10;
state.mapHeight = 10;
state.TILE_SIZE = 32;

// 1. Setup 1530x1020 extruded image with margin=1, spacing=2
const mockExtrudedImage = { width: 1530, height: 1020 };
const ts = {
    id: 'ts_alpha_ground',
    name: 'alpha_ground_set',
    filename: 'alpha_ground_set.png',
    image: mockExtrudedImage,
    margin: 1,
    spacing: 2,
    tilewidth: 32,
    tileheight: 32,
    tileProperties: {}
};

state.tilesets = [ts];
state.activeTilesetIndex = 0;
window.TileWeaver.stateModule.recomputeTilesetGids();

// 2. Attach Custom Properties to Tile (col 2, row 1) with dual keys
ts.tileProperties["2_1"] = {
    name: "Meadow Grass",
    terrainType: "Meadow",
    speedMult: 1.0,
    custom: {
        Blocked: true,
        fertility: "high",
        burnDamage: 5
    }
};
ts.tileProperties["tile_2_1"] = ts.tileProperties["2_1"];

let exportedJsonString = '';
window.TileWeaver.exportImport.downloadFile = (content) => { exportedJsonString = content; };

state.mapLayers = [{
    id: 1,
    name: 'Ground',
    type: 'tilelayer',
    visible: true,
    opacity: 1.0,
    data: Array.from({ length: 10 }, (_, r) => Array.from({ length: 10 }, (_, c) => {
        if (r === 1 && c === 2) return { tx: 2, ty: 1, tilesetId: ts.id };
        return { tx: 0, ty: 0, tilesetId: ts.id };
    }))
}];

window.TileWeaver.exportImport.exportTiledTMJ("test_game_engine.json");
const exported = JSON.parse(exportedJsonString);

const expTileset = exported.tilesets[0];
console.log(`[Test 1] Exported Columns: ${expTileset.columns} (Expected: 45)`);
assert.strictEqual(expTileset.columns, 45);

console.log(`[Test 2] No id: null / NaN in exported tiles:`);
const hasNullId = expTileset.tiles.some(t => t.id === null || isNaN(t.id));
assert.strictEqual(hasNullId, false);
console.log(`  Tiles count: ${expTileset.tiles.length} (no null/NaN IDs)`);

console.log(`[Test 3] Custom Properties Flattened in Tile 47:`);
const tile47 = expTileset.tiles.find(t => t.id === 47);
assert.ok(tile47, "Tile 47 must exist");
console.log(`  Properties:`, tile47.properties);

assert.ok(tile47.properties.some(p => p.name === 'Blocked' && p.type === 'bool' && p.value === true));
assert.ok(tile47.properties.some(p => p.name === 'fertility' && p.type === 'string' && p.value === 'high'));
assert.ok(tile47.properties.some(p => p.name === 'burnDamage' && p.type === 'int' && p.value === 5));
assert.strictEqual(tile47.properties.some(p => p.name === 'custom'), false);

console.log(`[Test 4] Phaser Texture Coordinate Resolution:`);
const localGid = exported.layers[0].data[1 * 10 + 2] - expTileset.firstgid;
const phaserTx = localGid % expTileset.columns;
const phaserTy = Math.floor(localGid / expTileset.columns);
console.log(`  Resolved TX: ${phaserTx}, TY: ${phaserTy} (Expected: 2, 1)`);
assert.strictEqual(phaserTx, 2);
assert.strictEqual(phaserTy, 1);

console.log("\n🎉 ALL TESTS PASSED PERFECTLY!");
