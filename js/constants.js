/**
 * @fileoverview TileWeaver - Engine Constants, AI Material Taxonomy & Autotile Mode Slot Definitions
 * @subsystem Core State & Bootstrapper / Constants & Slot Definitions
 * @archetype Pure-DataImmutableRegistry
 * @tickBudget <= 0.0ms (Static frozen lookup tables; zero runtime per-tick work)
 * @spatialAOI Global editor & runtime constant dictionary (viewport-independent)
 * @databaseResilience N/A (Stateless immutable in-memory specification)
 * @memoryGC Zero-GC; all arrays and slot descriptors recursively deep-frozen once at module load
 * @authors TastyTails & TileWeaver Engineering
 * @frameBudget 0.0ms (Static lookup tables and immutable matrix definitions)
 * @coordinateSpace ScreenPX -> CanvasDPR -> ViewportPanZoom -> GridTileXY
 * @stateInvariants Enforces MAX_HISTORY=50 ceiling, canonical AI_MATERIAL_TYPES enum, and DEFAULT_* bounds for state store initialization
 * @historyTracked Read-only baseline; defines undo/redo history stack depth
 * @exportCompatibility Full Native JSON v3.3, Tiled TMJ 1.10+ autotile bitmask schemas, and NPC_Alpha WorldMap.fromTiledJSON aiMaterial parity
 * -------------------------------------------------------------------
 * This module defines central immutable parameters for the editor and
 * authoritative slot mapping schemas for all supported autotile modes:
 *
 * 1. `dualgrid`: 16 4-corner binary vertex bitmasks (0..15).
 * 2. `overlay_dualgrid`: 15 transparent overlay dual-grid slots.
 * 3. `cliff_6x5`: 30-cell (6x5) True Standing Diorama 2.5D elevation cliffside slots (25 core + 4 variations + 1 empty).
 * 4. `9slice`: Basic 3x3 outer terrain box (9 slots).
 * 5. `wall_9x3`: 16 cardinal wall and fence slots (bitmasks 0..15).
 * 6. `16tile`: Single 1x1 paths, 1-tile wide roads, crossroads, turns & dead-ends (16 slots).
 * 7. `25tile`: Extended 9-slice + 45° diagonal ramps + inner concave corners (19 slots).
 * 8. `47tile`: RPG Maker A2 full terrain set with inner corner cutouts (13 slots).
 */

(function() {
    'use strict';

    // Universal root resolver supporting Browser (window), Web Worker (self), and Node.js (global/globalThis)
    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};
    root.TileWeaver = root.TileWeaver; // Backward-compatibility alias

    /**
     * Pre-allocated frozen empty array for zero-allocation fallback queries.
     * @type {ReadonlyArray<never>}
     */
    const FROZEN_EMPTY_ARRAY = Object.freeze([]);

    /**
     * Recursively freezes an object and its nested properties to guarantee complete immutability.
     * @template T
     * @param {T} obj
     * @returns {Readonly<T>}
     */
    function deepFreeze(obj) {
        if (obj === null || typeof obj !== 'object' || Object.isFrozen(obj)) {
            return obj;
        }
        Object.freeze(obj);
        const props = Object.getOwnPropertyNames(obj);
        for (let i = 0; i < props.length; i++) {
            const val = obj[props[i]];
            if (val !== null && (typeof val === 'object' || typeof val === 'function')) {
                deepFreeze(val);
            }
        }
        return obj;
    }

    let appReleaseVersion = '3.3.3';
    if (typeof require !== 'undefined') {
        try {
            const pkg = require('../package.json');
            if (pkg && pkg.version) {
                appReleaseVersion = String(pkg.version);
            }
        } catch (e) {
            // Standalone or browser fallback
        }
    }

    const constantsObj = {
        /** Authoritative application release version */
        APP_VERSION: appReleaseVersion,

        /** Backward compatibility alias for APP_VERSION */
        VERSION: appReleaseVersion,

        /** Maximum snapshots stored in the undo/redo history stack (caps heap memory) */
        MAX_HISTORY: 50,

        /** Default tile size in pixels (32x32px) */
        DEFAULT_TILE_SIZE: 32,

        /** Default map width in tiles (30 tiles) */
        DEFAULT_MAP_WIDTH: 30,

        /** Default map height in tiles (20 tiles) */
        DEFAULT_MAP_HEIGHT: 20,

        /**
         * Canonical Ecological & Navigation AI Material Taxonomy.
         * WHY: Directly mirrors NPC_Alpha `WorldMap.fromTiledJSON` (`aiMaterialByGid` & object `aiMaterial`)
         * and TastyTails `server-loop.js` terrain classification so artists can author NPC stealth cover,
         * grazing flora, hydration, reptile basking stones, and sanctuary zones without code changes.
         */
        AI_MATERIAL_TYPES: [
            { value: '', label: 'Auto / None (Default)' },
            { value: 'ground', label: 'Ground (Walkable Base)' },
            { value: 'tall_grass', label: 'Tall Grass (Stealth Cover)' },
            { value: 'edible_vegetation', label: 'Edible Vegetation (Grazing)' },
            { value: 'water_source', label: 'Water Source (Hydration / Swim)' },
            { value: 'sunbathing_spot', label: 'Sunbathing Spot (Warmth / Basking)' },
            { value: 'elevated_terrain', label: 'Elevated Terrain (Plateau / Ramp)' },
            { value: 'cliff_wall', label: 'Cliff Wall (Impassable Drop)' },
            { value: 'tree', label: 'Tree (Canopy / Trunk Obstacle)' },
            { value: 'bush', label: 'Bush (Forage / Foliar Cover)' },
            { value: 'boulder', label: 'Boulder / Wall (Hard Obstacle)' },
            { value: 'indoor_sanctuary', label: 'Indoor Sanctuary (Safe Zone)' }
        ],

        /** Flat ordered list of valid `aiMaterial` property keys for O(1)-bounded schema validation */
        AI_MATERIAL_KEYS: [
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
        ],

        /** Pre-allocated Dual-Grid slot lookup strings ('grid_0' .. 'grid_15') eliminating hot-loop template string churn */
        DUALGRID_KEYS: Array.from({ length: 16 }, function(_, i) { return 'grid_' + i; }),

        /** Pre-allocated Region ID overlay HSLA fill styles (0..255) eliminating per-cell string allocations */
        REGION_HSLA: Array.from({ length: 256 }, function(_, i) { return 'hsla(' + ((i * 45) % 360) + ', 80%, 50%, 0.3)'; }),

        /**
         * Authoritative 6x3 Artist Dual-Grid Matrix Layout.
         * Maps (Row 0..2, Col 0..5) on a 6x3 tileset footprint to dual-grid bitmask keys.
         * Position (1,5) and (2,5) are null (reserved variation/padding slots).
         */
        DUALGRID_6X3_MATRIX: [
            ['grid_7',  'grid_3',  'grid_11', 'grid_8',  'grid_4',  'grid_15'], // Row 0 (6 tiles)
            ['grid_5',  'grid_0',  'grid_10', 'grid_2',  'grid_1',  null],      // Row 1 (5 tiles + reserved)
            ['grid_13', 'grid_12', 'grid_14', 'grid_6',  'grid_9',  null]       // Row 2 (5 tiles + reserved)
        ],

        /**
         * Canonical 6x5 (30-Cell) True Standing Diorama Cliffside Matrix (`mode: 'cliff_6x5'`).
         *
         * WHY THIS EXACT GEOMETRY:
         * Cols 0..2 of Rows 0..4 form a 100% pixel-contiguous 3x5 standing cliff island so pixel artists
         * paint unbroken vertical rock cracks from the South Brow Lip (`grid_2, grid_3, grid_1` in Row 2)
         * straight down through the repeating Mid Shaft (`wall_mid_l/c/r` in Row 3) and Base Footing
         * (`wall_base_l/c/r` in Row 4) directly in Aseprite/Photoshop without cutting/pasting strips:
         *
         *   Col:     0 (West)         1 (Center)         2 (East)         3 (Inner SE)      4 (Inner SW)      5 (Vars / Empty)
         *   Row 0: [ grid_8  (NW)   ] [ grid_12 (N-Rim)] [ grid_4  (NE) ] [ grid_7  (iSE) ] [ grid_11 (iSW) ] [ var_top_1     ]
         *   Row 1: [ grid_10 (W-Rim)] [ grid_15 (Top)  ] [ grid_5  (E)  ] [ grid_13 (iNE) ] [ grid_14 (iNW) ] [ var_lip_1     ]
         *   Row 2: [ grid_2  (SW)   ] [ grid_3  (S-Lip)] [ grid_1  (SE) ] [ grid_9  (Sad1)] [ grid_6  (Sad2)] [ grid_0 (Empty)]
         *   ═══════╪══════════════════╪══════════════════╪════════════════╪═════════════════╪═════════════════╪═════════════════
         *   Row 3: [ wall_mid_l     ] [ wall_mid_c     ] [ wall_mid_r   ] [ wall_mid_in_l ] [ wall_mid_in_r ] [ var_wall_1    ]
         *   Row 4: [ wall_base_l    ] [ wall_base_c    ] [ wall_base_r  ] [ wall_base_in_l] [ wall_base_in_r] [ var_base_1    ]
         */
        CLIFF_DIORAMA_6X5_MATRIX: [
            ['grid_8',      'grid_12',     'grid_4',      'grid_7',        'grid_11',       'var_top_1' ],
            ['grid_10',     'grid_15',     'grid_5',      'grid_13',       'grid_14',       'var_lip_1' ],
            ['grid_2',      'grid_3',      'grid_1',      'grid_9',        'grid_6',        'grid_0'    ],
            ['wall_mid_l',  'wall_mid_c',  'wall_mid_r',  'wall_mid_in_l', 'wall_mid_in_r', 'var_wall_1'],
            ['wall_base_l', 'wall_base_c', 'wall_base_r', 'wall_base_in_l','wall_base_in_r','var_base_1']
        ],

        /**
         * Authoritative Per-Slot Ecological (`NPC_Alpha` `aiMaterial`), Passability & Half-Column Occupancy Metadata.
         *
         * WHY `wall_base_*` HAS EMPTY `aiMaterial: ''`:
         * In 3/4 oblique Dual-Grid cliffs, `wall_base_*` overhangs only the upper 16px (`y = 0..15`) of the
         * lowland cell at the foot of the cliff (`y = 16..31` is walkable shoreline/grass/water). Stamping
         * `'cliff_wall'` on `wall_base_*` would overwrite `water_source` / `tall_grass` in `WorldMap.fromTiledJSON`
         * and block NPCs from walking or drinking along cliff-base shorelines!
         *
         * Derived Passability Flags: `0` = Auto/Inherit Lower Ground, `1` = Passable (`O`), `2` = Solid (`X`), `3` = Overhang (`*`).
         */
        CLIFF_SLOT_METADATA: {
            // Plateau Interior (Walkable Elevated Surface)
            grid_15:        { aiMaterial: 'elevated_terrain', passable: 'passable', derivedFlag: 1, halfOccupancy: 'full',  role: 'interior' },
            var_top_1:      { aiMaterial: 'elevated_terrain', passable: 'passable', derivedFlag: 1, halfOccupancy: 'full',  role: 'interior' },
            // North Back-Rims (Overhangs northern lowland; impassable drop from plateau)
            grid_8:         { aiMaterial: 'cliff_wall',       passable: 'overhang', derivedFlag: 3, halfOccupancy: 'right', role: 'north_rim' },
            grid_12:        { aiMaterial: 'cliff_wall',       passable: 'overhang', derivedFlag: 3, halfOccupancy: 'full',  role: 'north_rim' },
            grid_4:         { aiMaterial: 'cliff_wall',       passable: 'overhang', derivedFlag: 3, halfOccupancy: 'left',  role: 'north_rim' },
            grid_13:        { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'full',  role: 'north_cutout' },
            grid_14:        { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'full',  role: 'north_cutout' },
            // East/West Side Rims, Saddles & South Brow Lips (Impassable Drop)
            grid_10:        { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'right', role: 'side_rim' },
            grid_5:         { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'left',  role: 'side_rim' },
            grid_2:         { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'right', role: 'south_lip' },
            grid_3:         { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'full',  role: 'south_lip' },
            grid_1:         { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'left',  role: 'south_lip' },
            grid_7:         { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'full',  role: 'south_cutout' },
            grid_11:        { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'full',  role: 'south_cutout' },
            grid_9:         { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'full',  role: 'saddle' },
            grid_6:         { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'full',  role: 'saddle' },
            var_lip_1:      { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'full',  role: 'south_lip' },
            // Empty / Transparent Air Slot
            grid_0:         { aiMaterial: '',                 passable: 'passable', derivedFlag: 0, halfOccupancy: 'none',  role: 'empty' },
            // Vertical Cliff Middle Wall Shafts (Impassable Solid Rock)
            wall_mid_l:     { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'right', role: 'wall_mid' },
            wall_mid_c:     { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'full',  role: 'wall_mid' },
            wall_mid_r:     { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'left',  role: 'wall_mid' },
            wall_mid_in_l:  { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'right', role: 'wall_mid_inner' },
            wall_mid_in_r:  { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'left',  role: 'wall_mid_inner' },
            var_wall_1:     { aiMaterial: 'cliff_wall',       passable: 'solid',    derivedFlag: 2, halfOccupancy: 'full',  role: 'wall_mid' },
            // Cliff Base Footing & Contact Shadow (Transparent to aiMaterialByGid; preserves lower ground!)
            wall_base_l:    { aiMaterial: '',                 passable: 'passable', derivedFlag: 0, halfOccupancy: 'right', role: 'wall_base' },
            wall_base_c:    { aiMaterial: '',                 passable: 'passable', derivedFlag: 0, halfOccupancy: 'full',  role: 'wall_base' },
            wall_base_r:    { aiMaterial: '',                 passable: 'passable', derivedFlag: 0, halfOccupancy: 'left',  role: 'wall_base' },
            wall_base_in_l: { aiMaterial: '',                 passable: 'passable', derivedFlag: 0, halfOccupancy: 'right', role: 'wall_base_inner' },
            wall_base_in_r: { aiMaterial: '',                 passable: 'passable', derivedFlag: 0, halfOccupancy: 'left',  role: 'wall_base_inner' },
            var_base_1:     { aiMaterial: '',                 passable: 'passable', derivedFlag: 0, halfOccupancy: 'full',  role: 'wall_base' }
        },

        /**
         * Authoritative 9x3 Cardinal Wall Matrix Layout.
         * Row 0: [ null, 'cornerTL', 'cornerTR', null, 'capN', null, null, 'tNorth', null ]
         * Row 1: [ 'post', 'cornerBL', 'cornerBR', 'capW', 'cross', 'capE', 'tWest', null, 'tEast' ]
         * Row 2: [ 'pipeH', 'pipeV', null, null, 'capS', null, null, 'tSouth', null ]
         */
        WALL_9X3_MATRIX: [
            [null, 'cornerTL', 'cornerTR', null, 'capN',  null, null, 'tNorth', null],
            ['post', 'cornerBL', 'cornerBR', 'capW', 'cross', 'capE', 'tWest', null, 'tEast'],
            ['pipeH', 'pipeV',   null,       null, 'capS',  null, null, 'tSouth', null]
        ],

        /**
         * Authoritative slot schemas for the interactive Autotile Wizard and Bitmask Engine.
         * Used to render interactive slot mapping buttons and match bitmask keys.
         */
        MODE_SLOTS: {
            // Canonical 6x5 (30-Cell) True Standing Diorama 2.5D Elevation Cliffside System
            'cliff_6x5': [
                // Row 0: North Rim, Inner South Cutouts & Top Variation
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 0)', tier: 'top', gridCoordStr: '(0,0)', anatomicalBadge: 'Outer NW Rim', mirrorKey: 'grid_4', key: 'grid_8', corners: [0, 0, 0, 1], quadrants: { tl: 3, tr: 3, bl: 3, br: 1 }, label: '(0,0) [Material 1 Name] - Outer NW Corner', tagLabel: 'NW Rim', desc: 'Rounded north-west plateau corner in BR quadrant (x=16..31, y=16..31); outer area alpha-transparent.', icon: 'ph-arrow-up-left' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 0)', tier: 'top', gridCoordStr: '(0,1)', anatomicalBadge: 'North Back-Rim', mirrorKey: null, key: 'grid_12', corners: [0, 0, 1, 1], quadrants: { tl: 3, tr: 3, bl: 1, br: 1 }, label: '(0,1) [Material 1 Name] - North Back-Rim', tagLabel: 'North Rim', desc: 'Top half (y=0..15) transparent; bottom half (y=16..31) sunlit north plateau back-rim.', icon: 'ph-arrow-up' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 0)', tier: 'top', gridCoordStr: '(0,2)', anatomicalBadge: 'Outer NE Rim', mirrorKey: 'grid_8', key: 'grid_4', corners: [0, 0, 1, 0], quadrants: { tl: 3, tr: 3, bl: 1, br: 3 }, label: '(0,2) [Material 1 Name] - Outer NE Corner', tagLabel: 'NE Rim', desc: 'Rounded north-east plateau corner in BL quadrant (x=0..15, y=16..31); outer area alpha-transparent.', icon: 'ph-arrow-up-right' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 0)', tier: 'top', gridCoordStr: '(0,3)', anatomicalBadge: 'Inner SE Cutout', mirrorKey: 'grid_11', key: 'grid_7', corners: [1, 1, 1, 0], quadrants: { tl: 1, tr: 1, bl: 1, br: 2 }, label: '(0,3) [Material 1 Name] - Inner SE Brow Cutout', tagLabel: 'Inner SE', desc: 'Plateau on TL, TR, BL; BR (x=16..31, y=16..31) upper inner-crease rock wall tucked under TR lip with AO crease at x=16.', icon: 'ph-intersect' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 0)', tier: 'top', gridCoordStr: '(0,4)', anatomicalBadge: 'Inner SW Cutout', mirrorKey: 'grid_7', key: 'grid_11', corners: [1, 1, 0, 1], quadrants: { tl: 1, tr: 1, bl: 2, br: 1 }, label: '(0,4) [Material 1 Name] - Inner SW Brow Cutout', tagLabel: 'Inner SW', desc: 'Plateau on TL, TR, BR; BL (x=0..15, y=16..31) upper inner-crease rock wall tucked under TL lip with AO crease at x=15.', icon: 'ph-intersect' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 0)', tier: 'top', gridCoordStr: '(0,5)', anatomicalBadge: 'Top Variant', mirrorKey: null, key: 'var_top_1', corners: [1, 1, 1, 1], quadrants: { tl: 1, tr: 1, bl: 1, br: 1 }, label: '(0,5) [Material 1 Name] - Plateau Top Variation (Optional)', tagLabel: 'Top Var', desc: 'Optional flora/pebble surface variation scattered onto solid plateau interior (grid_15). Leave transparent if unused.', icon: 'ph-sparkle' },

                // Row 1: West/East Rims, Solid Top, Inner North Cutouts & Lip Variation
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 1)', tier: 'top', gridCoordStr: '(1,0)', anatomicalBadge: 'West Side Rim', mirrorKey: 'grid_5', key: 'grid_10', corners: [0, 1, 0, 1], quadrants: { tl: 3, tr: 1, bl: 3, br: 1 }, label: '(1,0) [Material 1 Name] - West Side Rim', tagLabel: 'West Rim', desc: 'Left half (x=0..15) transparent; right half (x=16..31) sunlit west side rim.', icon: 'ph-arrow-left' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 1)', tier: 'top', gridCoordStr: '(1,1)', anatomicalBadge: 'Plateau Top', mirrorKey: null, key: 'grid_15', corners: [1, 1, 1, 1], quadrants: { tl: 1, tr: 1, bl: 1, br: 1 }, label: '(1,1) [Material 1 Name] - Solid Plateau Interior', tagLabel: 'Solid Top', desc: '100% opaque walkable elevated plateau surface (tagged aiMaterial: elevated_terrain).', icon: 'ph-square' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 1)', tier: 'top', gridCoordStr: '(1,2)', anatomicalBadge: 'East Side Rim', mirrorKey: 'grid_10', key: 'grid_5', corners: [1, 0, 1, 0], quadrants: { tl: 1, tr: 3, bl: 1, br: 3 }, label: '(1,2) [Material 1 Name] - East Side Rim', tagLabel: 'East Rim', desc: 'Left half (x=0..15) shaded east side rim; right half (x=16..31) transparent.', icon: 'ph-arrow-right' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 1)', tier: 'top', gridCoordStr: '(1,3)', anatomicalBadge: 'Inner NE Cutout', mirrorKey: 'grid_14', key: 'grid_13', corners: [1, 0, 1, 1], quadrants: { tl: 1, tr: 3, bl: 1, br: 1 }, label: '(1,3) [Material 1 Name] - Inner NE Cutout', tagLabel: 'Inner NE', desc: 'Plateau on TL, BL, BR; TR quadrant transparent cutout with north/east inner rim.', icon: 'ph-intersect' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 1)', tier: 'top', gridCoordStr: '(1,4)', anatomicalBadge: 'Inner NW Cutout', mirrorKey: 'grid_13', key: 'grid_14', corners: [0, 1, 1, 1], quadrants: { tl: 3, tr: 1, bl: 1, br: 1 }, label: '(1,4) [Material 1 Name] - Inner NW Cutout', tagLabel: 'Inner NW', desc: 'Plateau on TR, BL, BR; TL quadrant transparent cutout with north/west inner rim.', icon: 'ph-intersect' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 1)', tier: 'top', gridCoordStr: '(1,5)', anatomicalBadge: 'Lip Variant', mirrorKey: null, key: 'var_lip_1', corners: [1, 1, 0, 0], quadrants: { tl: 1, tr: 1, bl: 2, br: 2 }, label: '(1,5) [Material 1 Name] - South Brow Lip Variation (Optional)', tagLabel: 'Lip Var', desc: 'Optional vine/cracked overhang variation for straight South Brow Lip (grid_3). Leave transparent if unused.', icon: 'ph-sparkle' },

                // Row 2: South Brow Lip (Directly touching Row 3 Walls!), Saddles & Empty Air
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 2)', tier: 'top', gridCoordStr: '(2,0)', anatomicalBadge: 'Outer SW Lip', mirrorKey: 'grid_1', key: 'grid_2', corners: [0, 1, 0, 0], quadrants: { tl: 3, tr: 1, bl: 3, br: 2 }, label: '(2,0) [Material 1 Name] - Outer SW Brow Corner', tagLabel: 'SW Lip', desc: 'TR (x=16..31, y=0..15) SW lip corner; BR (x=16..31, y=16..31) upper-left rock wall seamlessly joining (3,0) wall_mid_l; x=0..15 transparent.', icon: 'ph-arrow-down-left' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 2)', tier: 'top', gridCoordStr: '(2,1)', anatomicalBadge: 'South Brow Lip', mirrorKey: null, key: 'grid_3', corners: [1, 1, 0, 0], quadrants: { tl: 1, tr: 1, bl: 2, br: 2 }, label: '(2,1) [Material 1 Name] - South Brow Lip Overhang', tagLabel: 'South Lip', desc: 'y=0..15 plateau + turf overhang; y=16..31 upper 16px of cliff wall seamlessly joining (3,1) wall_mid_c.', icon: 'ph-arrow-down' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 2)', tier: 'top', gridCoordStr: '(2,2)', anatomicalBadge: 'Outer SE Lip', mirrorKey: 'grid_2', key: 'grid_1', corners: [1, 0, 0, 0], quadrants: { tl: 1, tr: 3, bl: 2, br: 3 }, label: '(2,2) [Material 1 Name] - Outer SE Brow Corner', tagLabel: 'SE Lip', desc: 'TL (x=0..15, y=0..15) SE lip corner; BL (x=0..15, y=16..31) upper-right rock wall seamlessly joining (3,2) wall_mid_r; x=16..31 transparent.', icon: 'ph-arrow-down-right' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 2)', tier: 'top', gridCoordStr: '(2,3)', anatomicalBadge: 'Saddle TL+BR', mirrorKey: 'grid_6', key: 'grid_9', corners: [1, 0, 0, 1], quadrants: { tl: 1, tr: 3, bl: 2, br: 1 }, label: '(2,3) [Material 1 Name] - Diagonal Saddle (TL + BR)', tagLabel: 'Saddle 1', desc: 'Diagonal plateau bridge across TL + BR quadrants with upper-right wall under TL and transparent TR.', icon: 'ph-arrows-down-up' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 2)', tier: 'top', gridCoordStr: '(2,4)', anatomicalBadge: 'Saddle TR+BL', mirrorKey: 'grid_9', key: 'grid_6', corners: [0, 1, 1, 0], quadrants: { tl: 3, tr: 1, bl: 1, br: 2 }, label: '(2,4) [Material 1 Name] - Diagonal Saddle (TR + BL)', tagLabel: 'Saddle 2', desc: 'Diagonal plateau bridge across TR + BL quadrants with upper-left wall under TR and transparent TL.', icon: 'ph-arrows-down-up' },
                { category: '🏔️ [Tier 1: Plateau Surface & Rim] Standing Diorama (Row 2)', tier: 'top', gridCoordStr: '(2,5)', anatomicalBadge: 'Empty / Air', mirrorKey: null, key: 'grid_0', corners: [0, 0, 0, 0], quadrants: { tl: 3, tr: 3, bl: 3, br: 3 }, label: '(2,5) Empty / Transparent Air (0000)', tagLabel: 'Empty 0000', desc: 'Transparent air cell (0000) allowing any underlying ground biome (Grass, Sand, Water) to show through untouched.', icon: 'ph-selection' },

                // Row 3: Repeating Middle Cliff Wall Shafts (Repeats H - 1 times vertically)
                { category: '🧱 [Tier 2: Middle Wall Shaft] Seamless Vertical Drop (Row 3)', tier: 'mid', gridCoordStr: '(3,0)', anatomicalBadge: 'Left Outer Wall', mirrorKey: 'wall_mid_r', key: 'wall_mid_l', corners: [0, 0, 0, 0], quadrants: { tl: 3, tr: 2, bl: 3, br: 2 }, label: '(3,0) [Material 2 Name] - Left Outer Mid Wall', tagLabel: 'Mid Wall L', desc: 'Sunlit west cliff profile in x=16..31; x=0..15 MUST remain alpha-transparent.', icon: 'ph-arrow-left' },
                { category: '🧱 [Tier 2: Middle Wall Shaft] Seamless Vertical Drop (Row 3)', tier: 'mid', gridCoordStr: '(3,1)', anatomicalBadge: 'Center Mid Wall', mirrorKey: null, key: 'wall_mid_c', corners: [0, 0, 0, 0], quadrants: { tl: 2, tr: 2, bl: 2, br: 2 }, label: '(3,1) [Material 2 Name] - Center Full Mid Wall', tagLabel: 'Mid Wall C', desc: 'Full 32x32 repeating vertical rock shaft (repeats H-1 rows for cliffs of height H >= 2).', icon: 'ph-walls' },
                { category: '🧱 [Tier 2: Middle Wall Shaft] Seamless Vertical Drop (Row 3)', tier: 'mid', gridCoordStr: '(3,2)', anatomicalBadge: 'Right Outer Wall', mirrorKey: 'wall_mid_l', key: 'wall_mid_r', corners: [0, 0, 0, 0], quadrants: { tl: 2, tr: 3, bl: 2, br: 3 }, label: '(3,2) [Material 2 Name] - Right Outer Mid Wall', tagLabel: 'Mid Wall R', desc: 'Shaded east cliff profile in x=0..15; x=16..31 MUST remain alpha-transparent.', icon: 'ph-arrow-right' },
                { category: '🧱 [Tier 2: Middle Wall Shaft] Seamless Vertical Drop (Row 3)', tier: 'mid', gridCoordStr: '(3,3)', anatomicalBadge: 'Inner Crease L', mirrorKey: 'wall_mid_in_r', key: 'wall_mid_in_l', corners: [0, 0, 0, 0], quadrants: { tl: 3, tr: 2, bl: 3, br: 2 }, label: '(3,3) [Material 2 Name] - Left Inner-Crease Wall', tagLabel: 'Inner Wall L', desc: 'Recessed inner-corner rock in x=16..31 with dark AO crease along x=16 (extruded below grid_7); x=0..15 transparent.', icon: 'ph-corners-in' },
                { category: '🧱 [Tier 2: Middle Wall Shaft] Seamless Vertical Drop (Row 3)', tier: 'mid', gridCoordStr: '(3,4)', anatomicalBadge: 'Inner Crease R', mirrorKey: 'wall_mid_in_l', key: 'wall_mid_in_r', corners: [0, 0, 0, 0], quadrants: { tl: 2, tr: 3, bl: 2, br: 3 }, label: '(3,4) [Material 2 Name] - Right Inner-Crease Wall', tagLabel: 'Inner Wall R', desc: 'Recessed inner-corner rock in x=0..15 with dark AO crease along x=15 (extruded below grid_11); x=16..31 transparent.', icon: 'ph-corners-in' },
                { category: '🧱 [Tier 2: Middle Wall Shaft] Seamless Vertical Drop (Row 3)', tier: 'mid', gridCoordStr: '(3,5)', anatomicalBadge: 'Wall Variant', mirrorKey: null, key: 'var_wall_1', corners: [0, 0, 0, 0], quadrants: { tl: 2, tr: 2, bl: 2, br: 2 }, label: '(3,5) [Material 2 Name] - Mid Wall Variation (Optional)', tagLabel: 'Wall Var', desc: 'Optional fissure/vine variation scattered onto Center Mid Wall (wall_mid_c). Leave transparent if unused.', icon: 'ph-sparkle' },

                // Row 4: Cliff Base Footings & Translucent Contact Shadow (1 row at cliff foot)
                { category: '🌿 [Tier 3: Base Footing & Shadow] Centerline Ground Join (Row 4)', tier: 'base', gridCoordStr: '(4,0)', anatomicalBadge: 'Left Outer Base', mirrorKey: 'wall_base_r', key: 'wall_base_l', corners: [0, 0, 0, 0], quadrants: { tl: 3, tr: 2, bl: 3, br: 3 }, label: '(4,0) [Material 2 Name] - Left Outer Base Footing', tagLabel: 'Base L', desc: 'x=16..31: final 16px rock wall (y=0..15) + ~30% alpha contact shadow (y=16..22); x=0..15 & y=23..31 transparent.', icon: 'ph-arrow-down-left' },
                { category: '🌿 [Tier 3: Base Footing & Shadow] Centerline Ground Join (Row 4)', tier: 'base', gridCoordStr: '(4,1)', anatomicalBadge: 'Center Base', mirrorKey: null, key: 'wall_base_c', corners: [0, 0, 0, 0], quadrants: { tl: 2, tr: 2, bl: 3, br: 3 }, label: '(4,1) [Material 2 Name] - Center Full Base Footing', tagLabel: 'Base C', desc: 'y=0..15 final 16px rock wall landing on the Dual-Grid centerline; y=16..22 translucent contact shadow; y=23..31 transparent.', icon: 'ph-line-segments' },
                { category: '🌿 [Tier 3: Base Footing & Shadow] Centerline Ground Join (Row 4)', tier: 'base', gridCoordStr: '(4,2)', anatomicalBadge: 'Right Outer Base', mirrorKey: 'wall_base_l', key: 'wall_base_r', corners: [0, 0, 0, 0], quadrants: { tl: 2, tr: 3, bl: 3, br: 3 }, label: '(4,2) [Material 2 Name] - Right Outer Base Footing', tagLabel: 'Base R', desc: 'x=0..15: final 16px rock wall (y=0..15) + ~30% alpha contact shadow (y=16..22); x=16..31 & y=23..31 transparent.', icon: 'ph-arrow-down-right' },
                { category: '🌿 [Tier 3: Base Footing & Shadow] Centerline Ground Join (Row 4)', tier: 'base', gridCoordStr: '(4,3)', anatomicalBadge: 'Inner Base L', mirrorKey: 'wall_base_in_r', key: 'wall_base_in_l', corners: [0, 0, 0, 0], quadrants: { tl: 3, tr: 2, bl: 3, br: 3 }, label: '(4,3) [Material 2 Name] - Left Inner-Crease Base', tagLabel: 'Inner Base L', desc: 'x=16..31 inner-crease base footing + shadow below grid_7 / wall_mid_in_l; x=0..15 transparent.', icon: 'ph-gradient' },
                { category: '🌿 [Tier 3: Base Footing & Shadow] Centerline Ground Join (Row 4)', tier: 'base', gridCoordStr: '(4,4)', anatomicalBadge: 'Inner Base R', mirrorKey: 'wall_base_in_l', key: 'wall_base_in_r', corners: [0, 0, 0, 0], quadrants: { tl: 2, tr: 3, bl: 3, br: 3 }, label: '(4,4) [Material 2 Name] - Right Inner-Crease Base', tagLabel: 'Inner Base R', desc: 'x=0..15 inner-crease base footing + shadow below grid_11 / wall_mid_in_r; x=16..31 transparent.', icon: 'ph-gradient' },
                { category: '🌿 [Tier 3: Base Footing & Shadow] Centerline Ground Join (Row 4)', tier: 'base', gridCoordStr: '(4,5)', anatomicalBadge: 'Base Variant', mirrorKey: null, key: 'var_base_1', corners: [0, 0, 0, 0], quadrants: { tl: 2, tr: 2, bl: 3, br: 3 }, label: '(4,5) [Material 2 Name] - Base Footing Variation (Optional)', tagLabel: 'Base Var', desc: 'Optional pebble/rubble footing variation scattered onto Center Base (wall_base_c). Leave transparent if unused.', icon: 'ph-sparkle' }
            ],

            // Layered Transparent Overlay Dual-Grid (15-Tile Set for 46-Tile 4-Material Systems)
            'overlay_dualgrid': [
                // Row 0 of 6x3 Sprite Sheet: Inverted Top & Outer Corners
                { category: '🎨 15-Tile Transparent Overlay (Row 0)', key: 'grid_7', corners: [1, 1, 1, 0], label: '(0,0) 0111 · Inner Cutout (BR Hole)', desc: 'Mostly Solid Overlay, with transparent hole in Bottom-Right.', icon: 'ph-intersect' },
                { category: '🎨 15-Tile Transparent Overlay (Row 0)', key: 'grid_3', corners: [1, 1, 0, 0], label: '(0,1) 0011 · Top Edge Overlay', desc: 'Top half is Overlay, Bottom half is transparent.', icon: 'ph-arrow-up' },
                { category: '🎨 15-Tile Transparent Overlay (Row 0)', key: 'grid_11', corners: [1, 1, 0, 1], label: '(0,2) 1011 · Inner Cutout (BL Hole)', desc: 'Mostly Solid Overlay, with transparent hole in Bottom-Left.', icon: 'ph-intersect' },
                { category: '🎨 15-Tile Transparent Overlay (Row 0)', key: 'grid_8', corners: [0, 0, 0, 1], label: '(0,3) 1000 · Outer Corner (BR)', desc: 'Bottom-Right corner overlay shape on transparent background.', icon: 'ph-arrow-down-right' },
                { category: '🎨 15-Tile Transparent Overlay (Row 0)', key: 'grid_4', corners: [0, 0, 1, 0], label: '(0,4) 0100 · Outer Corner (BL)', desc: 'Bottom-Left corner overlay shape on transparent background.', icon: 'ph-arrow-down-left' },
                { category: '🎨 15-Tile Transparent Overlay (Row 0)', key: 'grid_15', corners: [1, 1, 1, 1], label: '(0,5) 1111 · Solid Fill Overlay', desc: '100% solid fill tile of this overlay material.', icon: 'ph-square' },

                // Row 1 of 6x3 Sprite Sheet: Edges & Corners
                { category: '🎨 15-Tile Transparent Overlay (Row 1)', key: 'grid_5', corners: [1, 0, 1, 0], label: '(1,0) 0101 · Left Edge Overlay', desc: 'Left half is Overlay, Right half is transparent.', icon: 'ph-arrow-left' },
                { category: '🎨 15-Tile Transparent Overlay (Row 1)', key: 'grid_10', corners: [0, 1, 0, 1], label: '(1,2) 1010 · Right Edge Overlay', desc: 'Right half is Overlay, Left half is transparent.', icon: 'ph-arrow-right' },
                { category: '🎨 15-Tile Transparent Overlay (Row 1)', key: 'grid_2', corners: [0, 1, 0, 0], label: '(1,3) 0010 · Outer Corner (TR)', desc: 'Top-Right corner overlay shape on transparent background.', icon: 'ph-arrow-up-right' },
                { category: '🎨 15-Tile Transparent Overlay (Row 1)', key: 'grid_1', corners: [1, 0, 0, 0], label: '(1,4) 0001 · Outer Corner (TL)', desc: 'Top-Left corner overlay shape on transparent background.', icon: 'ph-arrow-up-left' },

                // Row 2 of 6x3 Sprite Sheet: Bottom & Diagonals
                { category: '🎨 15-Tile Transparent Overlay (Row 2)', key: 'grid_13', corners: [1, 0, 1, 1], label: '(2,0) 1101 · Inner Cutout (TR Hole)', desc: 'Mostly Solid Overlay, with transparent hole in Top-Right.', icon: 'ph-intersect' },
                { category: '🎨 15-Tile Transparent Overlay (Row 2)', key: 'grid_12', corners: [0, 0, 1, 1], label: '(2,1) 1100 · Bottom Edge Overlay', desc: 'Bottom half is Overlay, Top half is transparent.', icon: 'ph-arrow-down' },
                { category: '🎨 15-Tile Transparent Overlay (Row 2)', key: 'grid_14', corners: [0, 1, 1, 1], label: '(2,2) 1110 · Inner Cutout (TL Hole)', desc: 'Mostly Solid Overlay, with transparent hole in Top-Left.', icon: 'ph-intersect' },
                { category: '🎨 15-Tile Transparent Overlay (Row 2)', key: 'grid_6', corners: [0, 1, 1, 0], label: '(2,3) 0110 · Diagonal (TR + BL)', desc: 'Top-Right & Bottom-Left corners overlay on transparent background.', icon: 'ph-intersect' },
                { category: '🎨 15-Tile Transparent Overlay (Row 2)', key: 'grid_9', corners: [1, 0, 0, 1], label: '(2,4) 1001 · Diagonal (TL + BR)', desc: 'Top-Left & Bottom-Right corners overlay on transparent background.', icon: 'ph-intersect' }
            ],

            // Dual-Grid Engine (16 4-Corner States arranged in 6x3 Artist Visual Layout, Book-Reading Order)
            'dualgrid': [
                // Row 0 of 6x3 Sprite Sheet: Inverted Top & Outer Corners
                { category: '🏁 Row 0: Inverted Top & Outer Corners', key: 'grid_7', corners: [1, 1, 1, 0], label: '(0,0) 0111 · Inner Cutout (Grass in BR)', desc: 'Mostly Dirt, with Grass cutout in Bottom-Right. Select a tile of Dirt with a Grass cutout in BR.', icon: 'ph-intersect' },
                { category: '🏁 Row 0: Inverted Top & Outer Corners', key: 'grid_3', corners: [1, 1, 0, 0], label: '(0,1) 0011 · Top Edge (Dirt on Top)', desc: 'Top half is Dirt, Bottom half is Grass. Select a tile with Dirt on the top half.', icon: 'ph-arrow-up' },
                { category: '🏁 Row 0: Inverted Top & Outer Corners', key: 'grid_11', corners: [1, 1, 0, 1], label: '(0,2) 1011 · Inner Cutout (Grass in BL)', desc: 'Mostly Dirt, with Grass cutout in Bottom-Left. Select a tile of Dirt with a Grass cutout in BL.', icon: 'ph-intersect' },
                { category: '🏁 Row 0: Inverted Top & Outer Corners', key: 'grid_8', corners: [0, 0, 0, 1], label: '(0,3) 1000 · Outer Corner (BR Dirt)', desc: 'Bottom-Right corner is Dirt. Select a tile with Dirt in the Bottom-Right corner only.', icon: 'ph-arrow-down-right' },
                { category: '🏁 Row 0: Inverted Top & Outer Corners', key: 'grid_4', corners: [0, 0, 1, 0], label: '(0,4) 0100 · Outer Corner (BL Dirt)', desc: 'Bottom-Left corner is Dirt. Select a tile with Dirt in the Bottom-Left corner only.', icon: 'ph-arrow-down-left' },
                { category: '🏁 Row 0: Inverted Top & Outer Corners', key: 'grid_15', corners: [1, 1, 1, 1], label: '(0,5) 1111 · Solid Overlay (Dirt)', desc: 'All 4 corners are Overlay (Dirt). Select a 100% solid Dirt tile with no grass.', icon: 'ph-square' },

                // Row 1 of 6x3 Sprite Sheet: Inverted Middle & Outer Corners
                { category: '🏁 Row 1: Inverted Middle & Outer Corners', key: 'grid_5', corners: [1, 0, 1, 0], label: '(1,0) 0101 · Left Edge (Dirt on Left)', desc: 'Left half is Dirt, Right half is Grass. Select a tile with Dirt on the left half.', icon: 'ph-arrow-left' },
                { category: '🏁 Row 1: Inverted Middle & Outer Corners', key: 'grid_0', corners: [0, 0, 0, 0], label: '(1,1) 0000 · Solid Base (Grass)', desc: 'All 4 corners are Base (Grass). Select a 100% solid Grass tile with no dirt.', icon: 'ph-square' },
                { category: '🏁 Row 1: Inverted Middle & Outer Corners', key: 'grid_10', corners: [0, 1, 0, 1], label: '(1,2) 1010 · Right Edge (Dirt on Right)', desc: 'Right half is Dirt, Left half is Grass. Select a tile with Dirt on the right half.', icon: 'ph-arrow-right' },
                { category: '🏁 Row 1: Inverted Middle & Outer Corners', key: 'grid_2', corners: [0, 1, 0, 0], label: '(1,3) 0010 · Outer Corner (TR Dirt)', desc: 'Top-Right corner is Dirt. Select a tile with Dirt in the Top-Right corner only.', icon: 'ph-arrow-up-right' },
                { category: '🏁 Row 1: Inverted Middle & Outer Corners', key: 'grid_1', corners: [1, 0, 0, 0], label: '(1,4) 0001 · Outer Corner (TL Dirt)', desc: 'Top-Left corner is Dirt. Select a tile with Dirt in the Top-Left corner only.', icon: 'ph-arrow-up-left' },

                // Row 2 of 6x3 Sprite Sheet: Inverted Bottom & Diagonal Pairs
                { category: '🏁 Row 2: Inverted Bottom & Diagonal Pairs', key: 'grid_13', corners: [1, 0, 1, 1], label: '(2,0) 1101 · Inner Cutout (Grass in TR)', desc: 'Mostly Dirt, with Grass cutout in Top-Right. Select a tile of Dirt with a Grass cutout in TR.', icon: 'ph-intersect' },
                { category: '🏁 Row 2: Inverted Bottom & Diagonal Pairs', key: 'grid_12', corners: [0, 0, 1, 1], label: '(2,1) 1100 · Bottom Edge (Dirt on Bottom)', desc: 'Bottom half is Dirt, Top half is Grass. Select a tile with Dirt on the bottom half.', icon: 'ph-arrow-down' },
                { category: '🏁 Row 2: Inverted Bottom & Diagonal Pairs', key: 'grid_14', corners: [0, 1, 1, 1], label: '(2,2) 1110 · Inner Cutout (Grass in TL)', desc: 'Mostly Dirt, with Grass cutout in Top-Left. Select a tile of Dirt with a Grass cutout in TL.', icon: 'ph-intersect' },
                { category: '🏁 Row 2: Inverted Bottom & Diagonal Pairs', key: 'grid_6', corners: [0, 1, 1, 0], label: '(2,3) 0110 · Diagonal (TR + BL Dirt)', desc: 'Top-Right & Bottom-Left are Dirt. Select a tile with Dirt in TR and BL corners.', icon: 'ph-intersect' },
                { category: '🏁 Row 2: Inverted Bottom & Diagonal Pairs', key: 'grid_9', corners: [1, 0, 0, 1], label: '(2,4) 1001 · Diagonal (TL + BR Dirt)', desc: 'Top-Left & Bottom-Right are Dirt. Select a tile with Dirt in TL and BR corners.', icon: 'ph-intersect' }
            ],

            // 9-Slice Basic Mode (3x3 outer block)
            '9slice': [
                { category: '🏞️ 3x3 Outer Terrain Box', key: 'topLeft', label: '↖ Top-Left', desc: 'Outer top-left border corner of grass/terrain box.', icon: 'ph-arrow-up-left' },
                { category: '🏞️ 3x3 Outer Terrain Box', key: 'top', label: '↑ Top Edge', desc: 'Top straight border edge of terrain block.', icon: 'ph-arrow-up' },
                { category: '🏞️ 3x3 Outer Terrain Box', key: 'topRight', label: '↗ Top-Right', desc: 'Outer top-right border corner of terrain box.', icon: 'ph-arrow-up-right' },
                { category: '🏞️ 3x3 Outer Terrain Box', key: 'left', label: '← Left Edge', desc: 'Left straight border edge of terrain block.', icon: 'ph-arrow-left' },
                { category: '🏞️ 3x3 Outer Terrain Box', key: 'center', label: '🟩 Center Fill', desc: 'Solid interior center fill tile surrounded on all sides.', icon: 'ph-square' },
                { category: '🏞️ 3x3 Outer Terrain Box', key: 'right', label: '→ Right Edge', desc: 'Right straight border edge of terrain block.', icon: 'ph-arrow-right' },
                { category: '🏞️ 3x3 Outer Terrain Box', key: 'bottomLeft', label: '↙ Bottom-Left', desc: 'Outer bottom-left border corner of terrain box.', icon: 'ph-arrow-down-left' },
                { category: '🏞️ 3x3 Outer Terrain Box', key: 'bottom', label: '↓ Bottom Edge', desc: 'Bottom straight border edge of terrain block.', icon: 'ph-arrow-down' },
                { category: '🏞️ 3x3 Outer Terrain Box', key: 'bottomRight', label: '↘ Bottom-Right', desc: 'Outer bottom-right border corner of terrain box.', icon: 'ph-arrow-down-right' }
            ],

            // 16-Tile Cardinal Wall & Fence Mode (9x3 Matrix Layout)
            'wall_9x3': [
                // Group 1: Isolated Post & Straight Walls
                { category: '🧱 [Walls & Straight Runs] Cardinal Segments', key: 'post', gridCoordStr: '(1,0)', anatomicalBadge: 'Pillar Post', label: '(1,0) post · Isolated Pillar', tagLabel: 'Post', desc: 'Standalone 1x1 wall post or column with 0 connected neighbors.', icon: 'ph-circle', bitmask: 0 },
                { category: '🧱 [Walls & Straight Runs] Cardinal Segments', key: 'pipeH', gridCoordStr: '(2,0)', anatomicalBadge: 'Horiz Wall', label: '(2,0) pipeH · Horiz Wall (━)', tagLabel: 'Horiz Wall', desc: 'Horizontal straight wall or fence running Left to Right (East + West).', icon: 'ph-minus', bitmask: 10 },
                { category: '🧱 [Walls & Straight Runs] Cardinal Segments', key: 'pipeV', gridCoordStr: '(2,1)', anatomicalBadge: 'Vert Wall', label: '(2,1) pipeV · Vert Wall (┃)', tagLabel: 'Vert Wall', desc: 'Vertical straight wall or fence running Up to Down (North + South).', icon: 'ph-line-vertical', bitmask: 5 },

                // Group 2: 90° Wall Corners
                { category: '↪️ [Corners] 90° Wall Bends', key: 'cornerTL', gridCoordStr: '(0,1)', anatomicalBadge: 'Top-Left Corner', label: '(0,1) cornerTL · Top-Left Corner (┌)', tagLabel: 'Corner TL', desc: '90° wall corner connecting South and East.', icon: 'ph-corners-out', bitmask: 6 },
                { category: '↪️ [Corners] 90° Wall Bends', key: 'cornerTR', gridCoordStr: '(0,2)', anatomicalBadge: 'Top-Right Corner', label: '(0,2) cornerTR · Top-Right Corner (┐)', tagLabel: 'Corner TR', desc: '90° wall corner connecting South and West.', icon: 'ph-corners-out', bitmask: 12 },
                { category: '↪️ [Corners] 90° Wall Bends', key: 'cornerBL', gridCoordStr: '(1,1)', anatomicalBadge: 'Bottom-Left Corner', label: '(1,1) cornerBL · Bottom-Left Corner (└)', tagLabel: 'Corner BL', desc: '90° wall corner connecting North and East.', icon: 'ph-corners-out', bitmask: 3 },
                { category: '↪️ [Corners] 90° Wall Bends', key: 'cornerBR', gridCoordStr: '(1,2)', anatomicalBadge: 'Bottom-Right Corner', label: '(1,2) cornerBR · Bottom-Right Corner (┘)', tagLabel: 'Corner BR', desc: '90° wall corner connecting North and West.', icon: 'ph-corners-out', bitmask: 9 },

                // Group 3: Wall End Caps (Dead Ends; cardinal bitmask N=1, E=2, S=4, W=8)
                { category: '🛑 [End Caps] Wall Terminations', key: 'capN', gridCoordStr: '(0,4)', anatomicalBadge: 'End Cap Top', label: '(0,4) capN · End Cap Top (╷)', tagLabel: 'Cap Top', desc: 'Top wall termination cap connected downward to South (bitmask 4).', icon: 'ph-arrow-line-up', bitmask: 4 },
                { category: '🛑 [End Caps] Wall Terminations', key: 'capS', gridCoordStr: '(2,4)', anatomicalBadge: 'End Cap Bottom', label: '(2,4) capS · End Cap Bottom (╵)', tagLabel: 'Cap Bottom', desc: 'Bottom wall termination cap connected upward to North (bitmask 1).', icon: 'ph-arrow-line-down', bitmask: 1 },
                { category: '🛑 [End Caps] Wall Terminations', key: 'capW', gridCoordStr: '(1,3)', anatomicalBadge: 'End Cap Left', label: '(1,3) capW · End Cap Left (╶)', tagLabel: 'Cap Left', desc: 'Left wall termination cap connected rightward to East (bitmask 2).', icon: 'ph-arrow-line-left', bitmask: 2 },
                { category: '🛑 [End Caps] Wall Terminations', key: 'capE', gridCoordStr: '(1,5)', anatomicalBadge: 'End Cap Right', label: '(1,5) capE · End Cap Right (╴)', tagLabel: 'Cap Right', desc: 'Right wall termination cap connected leftward to West (bitmask 8).', icon: 'ph-arrow-line-right', bitmask: 8 },

                // Group 4: 3-Way T-Junctions & 4-Way Crossroads
                { category: '🔀 [Intersections] T-Forks & Crossroad', key: 'tNorth', gridCoordStr: '(0,7)', anatomicalBadge: 'T-North (┬)', label: '(0,7) tNorth · Top T-Junction (┬)', tagLabel: 'T-North', desc: 'Top-edge T-junction connecting South, East, and West (bitmask 14).', icon: 'ph-tree-structure', bitmask: 14 },
                { category: '🔀 [Intersections] T-Forks & Crossroad', key: 'tSouth', gridCoordStr: '(2,7)', anatomicalBadge: 'T-South (┴)', label: '(2,7) tSouth · Bottom T-Junction (┴)', tagLabel: 'T-South', desc: 'Bottom-edge T-junction connecting North, East, and West (bitmask 11).', icon: 'ph-tree-structure', bitmask: 11 },
                { category: '🔀 [Intersections] T-Forks & Crossroad', key: 'tEast', gridCoordStr: '(1,8)', anatomicalBadge: 'T-East (┤)', label: '(1,8) tEast · Right T-Junction (┤)', tagLabel: 'T-East', desc: 'Right-edge T-junction connecting North, South, and West (bitmask 13).', icon: 'ph-tree-structure', bitmask: 13 },
                { category: '🔀 [Intersections] T-Forks & Crossroad', key: 'tWest', gridCoordStr: '(1,6)', anatomicalBadge: 'T-West (├)', label: '(1,6) tWest · Left T-Junction (├)', tagLabel: 'T-West', desc: 'Left-edge T-junction connecting North, South, and East (bitmask 7).', icon: 'ph-tree-structure', bitmask: 7 },
                { category: '🔀 [Intersections] T-Forks & Crossroad', key: 'cross', gridCoordStr: '(1,4)', anatomicalBadge: 'Crossroad (┼)', label: '(1,4) cross · 4-Way Crossroad (┼)', tagLabel: 'Cross 4-Way', desc: 'Crossroad intersecting in all 4 directions (North, South, East, West).', icon: 'ph-plus', bitmask: 15 }
            ],

            // 16-Tile Corridor & Path Mode (4-neighbor cardinal bitmask 0..15)
            '16tile': [
                { category: '🏝️ Single Paths & Bridges', key: 'post', label: '🏝️ Single Island / Post', desc: 'Standalone 1x1 tile surrounded by empty space on all 4 sides.', icon: 'ph-circle' },
                { category: '🏝️ Single Paths & Bridges', key: 'pipeH', label: '↔️ Horiz Path', desc: '1-tile wide road, bridge, or river running Left to Right.', icon: 'ph-minus' },
                { category: '🏝️ Single Paths & Bridges', key: 'pipeV', label: '↕️ Vert Path', desc: '1-tile wide path or ladder running Up to Down.', icon: 'ph-line-vertical' },
                { category: '🏝️ Single Paths & Bridges', key: 'cross', label: '┼ 4-Way Crossroad', desc: 'Crossroad intersecting in all 4 directions (North, South, East, West).', icon: 'ph-plus' },
                { category: '🏝️ Single Paths & Bridges', key: 'solid', label: '🟩 Solid Center', desc: 'Middle terrain fill tile surrounded by neighbors on all sides.', icon: 'ph-square' },

                { category: '🛑 Path Endings (Dead-Ends)', key: 'capN', label: '⬆️ End Cap (Top)', desc: 'Top dead-end cap connected downward to South.', icon: 'ph-arrow-line-up' },
                { category: '🛑 Path Endings (Dead-Ends)', key: 'capS', label: '⬇️ End Cap (Bottom)', desc: 'Bottom dead-end cap connected upward to North.', icon: 'ph-arrow-line-down' },
                { category: '🛑 Path Endings (Dead-Ends)', key: 'capW', label: '⬅️ End Cap (Left)', desc: 'Left dead-end cap connected rightward to East.', icon: 'ph-arrow-line-left' },
                { category: '🛑 Path Endings (Dead-Ends)', key: 'capE', label: '➡️ End Cap (Right)', desc: 'Right dead-end cap connected leftward to West.', icon: 'ph-arrow-line-right' },

                { category: '↪️ Corners & Path Turns', key: 'cornerTL', label: '┌ Turn (Top-Left)', desc: '90° outer top-left turn connecting South and East.', icon: 'ph-corners-out' },
                { category: '↪️ Corners & Path Turns', key: 'cornerTR', label: '┐ Turn (Top-Right)', desc: '90° outer top-right turn connecting South and West.', icon: 'ph-corners-out' },
                { category: '↪️ Corners & Path Turns', key: 'cornerBL', label: '└ Turn (Bottom-Left)', desc: '90° outer bottom-left turn connecting North and East.', icon: 'ph-corners-out' },
                { category: '↪️ Corners & Path Turns', key: 'cornerBR', label: '┘ Turn (Bottom-Right)', desc: '90° outer bottom-right turn connecting North and West.', icon: 'ph-corners-out' },

                { category: '🔀 3-Way Forks (T-Junctions)', key: 'tNorth', label: '┬ 3-Way Fork (Top)', desc: 'Top-edge T-junction connecting South, East, and West.', icon: 'ph-tree-structure' },
                { category: '🔀 3-Way Forks (T-Junctions)', key: 'tSouth', label: '┴ 3-Way Fork (Bottom)', desc: 'Bottom-edge T-junction connecting North, East, and West.', icon: 'ph-tree-structure' },
                { category: '🔀 3-Way Forks (T-Junctions)', key: 'tEast', label: '┤ 3-Way Fork (Right)', desc: 'Right-edge T-junction connecting North, South, and West.', icon: 'ph-tree-structure' },
                { category: '🔀 3-Way Forks (T-Junctions)', key: 'tWest', label: '├ 3-Way Fork (Left)', desc: 'Left-edge T-junction connecting North, South, and East.', icon: 'ph-tree-structure' }
            ],

            // 25-Tile Diagonal Slopes Mode (Extended 5x5)
            '25tile': [
                { category: '🏞️ 9-Slice Terrain Block', key: 'topLeft', label: '↖ Top-Left Outer', desc: 'Outer top-left border corner.', icon: 'ph-arrow-up-left' },
                { category: '🏞️ 9-Slice Terrain Block', key: 'top', label: '↑ Top Edge', desc: 'Top straight border edge.', icon: 'ph-arrow-up' },
                { category: '🏞️ 9-Slice Terrain Block', key: 'topRight', label: '↗ Top-Right Outer', desc: 'Outer top-right border corner.', icon: 'ph-arrow-up-right' },
                { category: '🏞️ 9-Slice Terrain Block', key: 'left', label: '← Left Edge', desc: 'Left straight border edge.', icon: 'ph-arrow-left' },
                { category: '🏞️ 9-Slice Terrain Block', key: 'center', label: '🟩 Solid Center Fill', desc: 'Solid interior center fill tile.', icon: 'ph-square' },
                { category: '🏞️ 9-Slice Terrain Block', key: 'right', label: '→ Right Edge', desc: 'Right straight border edge.', icon: 'ph-arrow-right' },
                { category: '🏞️ 9-Slice Terrain Block', key: 'bottomLeft', label: '↙ Bottom-Left Outer', desc: 'Outer bottom-left border corner.', icon: 'ph-arrow-down-left' },
                { category: '🏞️ 9-Slice Terrain Block', key: 'bottom', label: '↓ Bottom Edge', desc: 'Bottom straight border edge.', icon: 'ph-arrow-down' },
                { category: '🏞️ 9-Slice Terrain Block', key: 'bottomRight', label: '↘ Bottom-Right Outer', desc: 'Outer bottom-right border corner.', icon: 'ph-arrow-down-right' },

                { category: '📐 45° Diagonal Slope Ramps', key: 'slopeNW', label: '📐 45° Ramp (Top-Left)', desc: 'Angled hillside slope facing North-West (Top-Left).', icon: 'ph-path' },
                { category: '📐 45° Diagonal Slope Ramps', key: 'slopeNE', label: '📐 45° Ramp (Top-Right)', desc: 'Angled hillside slope facing North-East (Top-Right).', icon: 'ph-path' },
                { category: '📐 45° Diagonal Slope Ramps', key: 'slopeSW', label: '📐 45° Ramp (Bottom-Left)', desc: 'Angled hillside slope facing South-West (Bottom-Left).', icon: 'ph-path' },
                { category: '📐 45° Diagonal Slope Ramps', key: 'slopeSE', label: '📐 45° Ramp (Bottom-Right)', desc: 'Angled hillside slope facing South-East (Bottom-Right).', icon: 'ph-path' },

                { category: '🧩 Inside Corners (Concave Cutouts)', key: 'innerTL', label: '🧩 Inside Corner (TL)', desc: 'L-shaped interior corner cutout facing Top-Left.', icon: 'ph-intersect' },
                { category: '🧩 Inside Corners (Concave Cutouts)', key: 'innerTR', label: '🧩 Inside Corner (TR)', desc: 'L-shaped interior corner cutout facing Top-Right.', icon: 'ph-intersect' },
                { category: '🧩 Inside Corners (Concave Cutouts)', key: 'innerBL', label: '🧩 Inside Corner (BL)', desc: 'L-shaped interior corner cutout facing Bottom-Left.', icon: 'ph-intersect' },
                { category: '🧩 Inside Corners (Concave Cutouts)', key: 'innerBR', label: '🧩 Inside Corner (BR)', desc: 'L-shaped interior corner cutout facing Bottom-Right.', icon: 'ph-intersect' },
                { category: '🧩 Inside Corners (Concave Cutouts)', key: 'iso', label: '🏝️ Single Island', desc: 'Standalone 1x1 island tile.', icon: 'ph-circle' }
            ],

            // 47-Tile Full Inner-Corner Mode (RPG Maker style terrain)
            '47tile': [
                { category: '🏞️ Outer Terrain Boundaries', key: 'topLeft', label: '↖ Top-Left Outer', desc: 'Outer top-left border corner.', icon: 'ph-arrow-up-left' },
                { category: '🏞️ Outer Terrain Boundaries', key: 'top', label: '↑ Top Edge', desc: 'Top border edge.', icon: 'ph-arrow-up' },
                { category: '🏞️ Outer Terrain Boundaries', key: 'topRight', label: '↗ Top-Right Outer', desc: 'Outer top-right border corner.', icon: 'ph-arrow-up-right' },
                { category: '🏞️ Outer Terrain Boundaries', key: 'left', label: '← Left Edge', desc: 'Left border edge.', icon: 'ph-arrow-left' },
                { category: '🏞️ Outer Terrain Boundaries', key: 'center', label: '🟩 Center Fill', desc: 'Solid interior center fill tile.', icon: 'ph-square' },
                { category: '🏞️ Outer Terrain Boundaries', key: 'right', label: '→ Right Edge', desc: 'Right border edge.', icon: 'ph-arrow-right' },
                { category: '🏞️ Outer Terrain Boundaries', key: 'bottomLeft', label: '↙ Bottom-Left Outer', desc: 'Outer bottom-left border corner.', icon: 'ph-arrow-down-left' },
                { category: '🏞️ Outer Terrain Boundaries', key: 'bottom', label: '↓ Bottom Edge', desc: 'Bottom border edge.', icon: 'ph-arrow-down' },
                { category: '🏞️ Outer Terrain Boundaries', key: 'bottomRight', label: '↘ Bottom-Right Outer', desc: 'Outer bottom-right border corner.', icon: 'ph-arrow-down-right' },
                { category: '🧩 Inner Corner Concave Cutouts', key: 'innerTL', label: '🧩 Inner TL Corner', desc: 'Interior corner cutout turning Top-Left.', icon: 'ph-intersect' },
                { category: '🧩 Inner Corner Concave Cutouts', key: 'innerTR', label: '🧩 Inner TR Corner', desc: 'Interior corner cutout turning Top-Right.', icon: 'ph-intersect' },
                { category: '🧩 Inner Corner Concave Cutouts', key: 'innerBL', label: '🧩 Inner BL Corner', desc: 'Interior corner cutout turning Bottom-Left.', icon: 'ph-intersect' },
                { category: '🧩 Inner Corner Concave Cutouts', key: 'innerBR', label: '🧩 Inner BR Corner', desc: 'Interior corner cutout turning Bottom-Right.', icon: 'ph-intersect' }
            ]

        },

        /**
         * Retrieves slot definition array for a given autotile mode.
         * @param {string} modeKey
         * @returns {ReadonlyArray<Object>}
         */
        getModeSlots: function(modeKey) {
            if (!modeKey || typeof modeKey !== 'string') return FROZEN_EMPTY_ARRAY;
            return (constantsObj.MODE_SLOTS && constantsObj.MODE_SLOTS[modeKey]) ? constantsObj.MODE_SLOTS[modeKey] : FROZEN_EMPTY_ARRAY;
        },

        /**
         * Retrieves artist 2D sprite sheet layout matrix for a given mode or preset.
         * @param {string} modeKey
         * @returns {ReadonlyArray<ReadonlyArray<string|null>>|null}
         */
        getMatrix: function(modeKey) {
            switch (modeKey) {
                case 'dualgrid':
                case 'overlay_dualgrid':
                    return constantsObj.DUALGRID_6X3_MATRIX;
                case 'cliff_6x5':
                case 'cliff_diorama_6x5':
                    return constantsObj.CLIFF_DIORAMA_6X5_MATRIX;
                case 'wall_9x3':
                    return constantsObj.WALL_9X3_MATRIX;
                default:
                    return null;
            }
        },

        /**
         * Retrieves a single slot descriptor by mode and slot key.
         * @param {string} modeKey
         * @param {string} slotKey
         * @returns {Object|null}
         */
        getSlotByKey: function(modeKey, slotKey) {
            if (!modeKey || !slotKey) return null;
            const slots = constantsObj.MODE_SLOTS ? constantsObj.MODE_SLOTS[modeKey] : null;
            if (!slots) return null;
            for (let i = 0; i < slots.length; i++) {
                if (slots[i].key === slotKey) return slots[i];
            }
            return null;
        },

        /**
         * Validates whether a string is a recognized canonical `aiMaterial` identifier.
         * @param {string} val
         * @returns {boolean}
         */
        isValidAiMaterial: function(val) {
            if (typeof val !== 'string') return false;
            return constantsObj.AI_MATERIAL_KEYS.indexOf(val.trim().toLowerCase()) !== -1;
        },

        /**
         * Deep freeze utility method exported for engine-wide immutability enforcement.
         */
        deepFreeze: deepFreeze
    };

    // Deeply freeze the complete constants dictionary and export to namespace
    root.TileWeaver.constants = deepFreeze(constantsObj);
    root.TileWeaver.constants = root.TileWeaver.constants;

    // CommonJS module export interop for headless Node.js testing environments
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = root.TileWeaver.constants;
    }
})();
