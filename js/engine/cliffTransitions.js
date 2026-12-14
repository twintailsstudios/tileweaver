/**
 * @fileoverview cliffTransitions.js - Multi-Face 2.5D Cliff Stairs, Tapered Cabinet Side-Walls & One-Way Jump Ledges
 * @subsystem Autotiling, Dual-Grid & 2.5D Topographical Elevation Engine / Transitions
 * @archetype Pure-GeometryAndProceduralCompanionEngine
 * @frameBudget <= 0.08ms per discrete click; 0.00ms during idle frames (cached in 16x16 offscreen chunks)
 * @coordinateSpace GridVertexXY [H+1][W+1] -> GridTileXY [H][W] -> SubGrid16 [2H][2W] -> WorldDepthY (px)
 * @stateInvariants Stores non-destructive transition records in `layer.cliffTransitions[]` without zeroing
 *                  `layer.elevationVertices`; automatically stretches with `state.cliffBrushHeight` (1x..6x)
 *                  and prunes cleanly when host cliff vertices are flattened, lowered, or resized out of bounds
 * @historyTracked Recorded via `history.recordCliffTransitionsDelta` & snapshot `cliffTransitions` serialization
 * @exportCompatibility Native JSON v3.3, Tiled TMJ 1.10+, Pre-Expanded 16px Phaser TMJ, and TileWeaverCliffNav RLE16
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * ARCHITECTURAL OVERVIEW & DEVELOPER EXTENSION GUIDE
 * ==================================================
 *
 * 1. WHY TRANSITIONS LIVE IN `layer.cliffTransitions[]` INSTEAD OF `elevationVertices`:
 *    Lowering integer `elevationVertices` inside a cliff carves a sheer 3-sided rock canyon rather than a ramp.
 *    Keeping `elevationVertices` intact and storing `{ id, kind, dir, col, row, upperZ, lowerZ, styleIdx }` in
 *    `layer.cliffTransitions[]` provides three major wins:
 *      a) Changing Cliff Wall Height (`1x <-> ... <-> 6x`) automatically stretches staircases and side-walls!
 *      b) Removing a staircase (`Alt+Click` or clicking again) instantly restores the unbroken rock face!
 *      c) Standard `6x5` (`30`-slot) Diorama cliff sheets work out of the box via palette-matched companion generation!
 *
 * 2. MULTI-FACE 3/4 CABINET GEOMETRY (SOLVING THE EAST/WEST ESCHER PARADOX):
 *
 *    A) SOUTH FACE STAIRS (`dir: 'south'`, carved into `grid_3` South Brow Lip):
 *         row              : [ stair_s_top  ]  y=0..15 plateau turf join, y=16..31 upper chiseled steps
 *         row + 1..ΔH - 1  : [ stair_s_mid  ]  32x32 stone treads & risers (replaces `wall_mid_c`)
 *         row + ΔH         : [ stair_s_base ]  y=0..15 final steps to y=16 ground + y=16..21 contact shadow
 *
 *    B) EAST & WEST FACE STAIRS (`dir: 'east' | 'west'`, extending from `grid_5` / `grid_10` Side Rims):
 *       In 3/4 cabinet projection (`y_screen = Y_world - Z * H * 32`), a pure 1-row floating horizontal strip
 *       looks detached from the ground below. We pair the `32px`-tall horizontal tread corridor (`row`) with a
 *       **tapered triangular southern stone side-wall** (`row + 1 .. row + ΔH`) resting solidly on `Z = lowerZ`:
 *
 *         col         col + 1       col + 2       col + 3   (Example: East Stairs @ ΔH = 3)
 *       ┌───────────┬─────────────┬─────────────┬───────────┐
 *   r   │ Grass│Step│  Step Mid   │  Step Mid   │ Step│Air  │ ◄── Dual-Z Walkable Tread Corridor (sy = 2r..2r+1)
 *       ├──────┼────┼─────────────┼─────────────┼─────┼─────┤
 *   r+1 │ Cliff│Wall│  Side Wall  │  Side Base  │Curb │     │ ◄── Tapered Stone Side-Wall (UPPER_BLOCKED @ lowerZ)
 *       │ Wall ├────┼─────────────┼─────────────┴─────┘     │
 *   r+2 │ (x<16│Wall│  Side Base  │  (Z = lowerZ Ground)    │
 *       │  )   ├────┼─────────────┘                         │
 *   r+3 │      │Base│  <-- Joins flush with cliff's own `wall_base_r` at row + ΔH!
 *       └──────┴────┘
 *       West Face (`dir: 'west'`) mirrors East Face horizontally (`flipH: true`) with zero extra tiles!
 *
 * 3. HOW TO ADD NEW TRANSITION KINDS OR CUSTOM ARTIST SLOTS:
 *    - To let pixel artists supply custom hand-drawn stair/ledge tiles on an extended tileset, map any key from
 *      `constants.CLIFF_TRANSITION_SLOT_KEYS` (`stair_s_top`, `stair_e_mid`, `ledge_s`, etc.) onto `cliffAT.mapping`.
 *      `resolveTransitionSlotTile()` automatically prefers artist-mapped coordinates per slot and falls back to
 *      the palette-matched companion sheet only for unmapped slots.
 *    - To add a new transition kind (e.g. `'ladder'` or `'vine'`), extend `detectCliffTransitionSite`, add its
 *      companion art cell in Row 1 Cols 5..7 of `COMPANION_SLOT_COORDS`, and emit its `TRANS_*` code in
 *      `cliffNavCompiler.js` and `TileWeaverCliffNav.js`.
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;
    const getConstants = () => root.TileWeaver.constants || {};

    /** Monotonic counter for unique transition IDs */
    let _transitionSeq = 1;

    /**
     * Cache of procedurally synthesized palette-matched companion tilesets keyed by
     * `${autotileId}:${tilesetId}:${tileSize}:${structureRevision}`.
     * Kept outside `state.tilesets` so internal companion sheets never clutter UI dropdowns.
     * @type {Map<string, Object>}
     */
    const _companionByCacheKey = new Map();
    const _companionById = new Map();

    /** Slot `{ tx, ty }` lookup on the 8x2 procedural companion transition sheet */
    const COMPANION_SLOT_COORDS = Object.freeze({
        stair_s_top:       Object.freeze({ tx: 0, ty: 0 }),
        stair_s_mid:       Object.freeze({ tx: 1, ty: 0 }),
        stair_s_base:      Object.freeze({ tx: 2, ty: 0 }),
        ledge_s:           Object.freeze({ tx: 3, ty: 0 }),
        stair_e_top:       Object.freeze({ tx: 4, ty: 0 }),
        stair_e_mid:       Object.freeze({ tx: 5, ty: 0 }),
        stair_e_bot:       Object.freeze({ tx: 6, ty: 0 }),
        ledge_e:           Object.freeze({ tx: 7, ty: 0 }),
        stair_e_wall:      Object.freeze({ tx: 0, ty: 1 }),
        stair_e_wall_half: Object.freeze({ tx: 1, ty: 1 }),
        stair_e_base:      Object.freeze({ tx: 2, ty: 1 }),
        stair_e_base_half: Object.freeze({ tx: 3, ty: 1 }),
        stair_e_curb_half: Object.freeze({ tx: 4, ty: 1 })
    });

    // =========================================================================
    // SECTION 1: LAYER TRANSITION ARRAY & SITE DETECTION HELPERS
    // =========================================================================

    /**
     * Ensures `layer.cliffTransitions` is a valid Array.
     *
     * @param {Object} layer
     * @returns {Array<Object>}
     */
    function ensureLayerCliffTransitions(layer) {
        if (!layer || layer.type === 'objectgroup') return [];
        if (!Array.isArray(layer.cliffTransitions)) {
            layer.cliffTransitions = [];
        }
        return layer.cliffTransitions;
    }

    /**
     * Fast check for whether a layer currently hosts at least one cliff transition.
     *
     * @param {Object} layer
     * @returns {boolean}
     */
    function layerHasCliffTransitions(layer) {
        return Boolean(layer && Array.isArray(layer.cliffTransitions) && layer.cliffTransitions.length > 0);
    }

    /**
     * Deep-clones a transition array for immutable history deltas and layer duplication.
     *
     * @param {Array<Object>} list
     * @returns {Array<Object>}
     */
    function cloneCliffTransitions(list) {
        if (!Array.isArray(list) || list.length === 0) return [];
        const out = new Array(list.length);
        for (let i = 0; i < list.length; i++) {
            const tr = list[i];
            out[i] = tr ? {
                id: String(tr.id || ('tr_' + (_transitionSeq++))),
                kind: tr.kind === 'ledge' ? 'ledge' : 'stairs',
                dir: (tr.dir === 'east' || tr.dir === 'west') ? tr.dir : 'south',
                col: tr.col | 0,
                row: tr.row | 0,
                upperZ: Math.max(1, tr.upperZ | 0),
                lowerZ: Math.max(0, tr.lowerZ | 0),
                styleIdx: (tr.styleIdx | 0) & 0xFF
            } : null;
        }
        return out.filter(Boolean);
    }

    /**
     * Inspects `layer.elevationVertices` around `(col, row)` to determine whether `(col, row)` is a valid
     * straight South, East, or West cliff rim capable of hosting `'stairs'` or `'ledge'`.
     *
     * @param {Object} layer - Target tilelayer containing `elevationVertices`
     * @param {number} col - Grid column (`0..mapWidth-1`)
     * @param {number} row - Grid row (`0..mapHeight-1`)
     * @param {string} [kind='stairs'] - `'stairs' | 'ledge'`
     * @param {number} [unitHOverride] - Optional wall height per tier `H` (`1..8`)
     * @returns {Object} Site descriptor `{ valid, reason?, message?, dir?, kind?, col, row, upperZ?, lowerZ?, styleIdx?, dropSteps? }`
     */
    function detectCliffTransitionSite(layer, col, row, kind = 'stairs', unitHOverride) {
        const st = getState();
        const elev = layer && layer.elevationVertices;
        if (!Array.isArray(elev) || elev.length < 2 || !Array.isArray(elev[0])) {
            return { valid: false, reason: 'no_elevation', col, row, message: 'Sculpt a raised cliff plateau first before placing Stairs or Ledges.' };
        }

        const mapH = elev.length - 1;
        const mapW = elev[0].length - 1;
        if (col < 0 || col >= mapW || row < 0 || row >= mapH) {
            return { valid: false, reason: 'out_of_bounds', col, row, message: 'Target cell is outside map bounds.' };
        }

        const unitH = Math.max(1, Math.min(8, unitHOverride || (st && st.cliffBrushHeight) || 2));
        const normKind = kind === 'ledge' ? 'ledge' : 'stairs';

        const pTL = elev[row][col] | 0;
        const pTR = elev[row][col + 1] | 0;
        const pBL = elev[row + 1][col] | 0;
        const pBR = elev[row + 1][col + 1] | 0;

        const zTL = pTL & 0xFF;
        const zTR = pTR & 0xFF;
        const zBL = pBL & 0xFF;
        const zBR = pBR & 0xFF;

        // 1. Reject Northern Back-Rims (`grid_12`) with clear artistic explanation
        if (zBL === zBR && zTL === zTR && zBL > zTL) {
            return {
                valid: false,
                reason: 'north_occluded',
                dir: 'north',
                col,
                row,
                message: 'Northern cliff back-rims are self-occluded in 3/4 perspective — place Stairs or Ledges on South, East, or West faces.'
            };
        }

        // 2. South Brow Lip (`grid_3`: `zTL === zTR > zBL === zBR`)
        if (zTL === zTR && zBL === zBR && zTL > zBL) {
            const upperZ = zTL;
            const lowerZ = zBL;
            const dropSteps = (upperZ - lowerZ) * unitH;
            if (row + dropSteps >= mapH) {
                return {
                    valid: false,
                    reason: 'insufficient_south_room',
                    dir: 'south',
                    col,
                    row,
                    message: `Not enough rows below cliff lip (needs ${dropSteps} rows for ${upperZ - lowerZ}x${unitH} drop).`
                };
            }
            return {
                valid: true,
                kind: normKind,
                dir: 'south',
                col,
                row,
                upperZ,
                lowerZ,
                styleIdx: (pTL >>> 8) & 0xFF,
                dropSteps
            };
        }

        // 3. East Side Rim (`grid_5`: `zTL === zBL > zTR === zBR`)
        if (zTL === zBL && zTR === zBR && zTL > zTR) {
            const upperZ = zTL;
            const lowerZ = zTR;
            const dropSteps = (upperZ - lowerZ) * unitH;
            const reqMaxCol = normKind === 'ledge' ? (col + 1) : (col + dropSteps);
            if (reqMaxCol >= mapW) {
                return {
                    valid: false,
                    reason: 'insufficient_east_room',
                    dir: 'east',
                    col,
                    row,
                    message: `Not enough columns east of cliff rim (needs ${reqMaxCol - col} tile(s)).`
                };
            }
            return {
                valid: true,
                kind: normKind,
                dir: 'east',
                col,
                row,
                upperZ,
                lowerZ,
                styleIdx: (pTL >>> 8) & 0xFF,
                dropSteps
            };
        }

        // 4. West Side Rim (`grid_10`: `zTR === zBR > zTL === zBL`)
        if (zTR === zBR && zTL === zBL && zTR > zTL) {
            const upperZ = zTR;
            const lowerZ = zTL;
            const dropSteps = (upperZ - lowerZ) * unitH;
            const reqMinCol = normKind === 'ledge' ? (col - 1) : (col - dropSteps);
            if (reqMinCol < 0) {
                return {
                    valid: false,
                    reason: 'insufficient_west_room',
                    dir: 'west',
                    col,
                    row,
                    message: `Not enough columns west of cliff rim (needs ${col - reqMinCol} tile(s)).`
                };
            }
            return {
                valid: true,
                kind: normKind,
                dir: 'west',
                col,
                row,
                upperZ,
                lowerZ,
                styleIdx: (pTR >>> 8) & 0xFF,
                dropSteps
            };
        }

        return {
            valid: false,
            reason: 'not_straight_rim',
            col,
            row,
            message: 'Click a straight South, East, or West cliff rim to place Stairs or a Jump Ledge.'
        };
    }

    /**
     * Computes exact `32x32` cell bounds and `16x16` sub-grid corridor bounds for a transition `tr`.
     *
     * @param {Object} tr - Transition record `{ id, kind, dir, col, row, upperZ, lowerZ, styleIdx }`
     * @param {number} [unitH=2] - Wall height per elevation tier
     * @param {number} [mapW=30] - Map width in tiles
     * @param {number} [mapH=20] - Map height in tiles
     * @returns {Object} Footprint descriptor
     */
    function computeTransitionFootprint(tr, unitH = 2, mapW = 30, mapH = 20) {
        const NAV16 = getConstants().NAV16_SCHEMA || {
            TRANS_STAIR_SOUTH: 1, TRANS_STAIR_EAST: 2, TRANS_STAIR_WEST: 3,
            TRANS_LEDGE_SOUTH: 5, TRANS_LEDGE_EAST: 6, TRANS_LEDGE_WEST: 7
        };
        const deltaZ = Math.max(1, (tr.upperZ | 0) - (tr.lowerZ | 0));
        const dropSteps = deltaZ * Math.max(1, unitH | 0);
        const c = tr.col | 0;
        const r = tr.row | 0;

        if (tr.kind === 'ledge') {
            if (tr.dir === 'east') {
                return {
                    dropSteps,
                    minC: c,
                    maxC: Math.min(mapW - 1, c + 1),
                    minR: r,
                    maxR: r,
                    treadMinSx: 2 * c,
                    treadMaxSx: 2 * c,
                    treadMinSy: 2 * r,
                    treadMaxSy: 2 * r + 1,
                    transCode: NAV16.TRANS_LEDGE_EAST
                };
            }
            if (tr.dir === 'west') {
                return {
                    dropSteps,
                    minC: Math.max(0, c - 1),
                    maxC: c,
                    minR: r,
                    maxR: r,
                    treadMinSx: 2 * c + 1,
                    treadMaxSx: 2 * c + 1,
                    treadMinSy: 2 * r,
                    treadMaxSy: 2 * r + 1,
                    transCode: NAV16.TRANS_LEDGE_WEST
                };
            }
            // 'south'
            return {
                dropSteps,
                minC: c,
                maxC: c,
                minR: r,
                maxR: Math.min(mapH - 1, r + dropSteps),
                treadMinSx: 2 * c,
                treadMaxSx: 2 * c + 1,
                treadMinSy: 2 * r,
                treadMaxSy: 2 * r,
                transCode: NAV16.TRANS_LEDGE_SOUTH
            };
        }

        // Stairs (`kind === 'stairs'`)
        if (tr.dir === 'east') {
            return {
                dropSteps,
                minC: c,
                maxC: Math.min(mapW - 1, c + dropSteps),
                minR: r,
                maxR: Math.min(mapH - 1, r + dropSteps),
                treadMinSx: 2 * c + 1,
                treadMaxSx: 2 * (c + dropSteps),
                treadMinSy: 2 * r,
                treadMaxSy: 2 * r + 1,
                transCode: NAV16.TRANS_STAIR_EAST
            };
        }

        if (tr.dir === 'west') {
            return {
                dropSteps,
                minC: Math.max(0, c - dropSteps),
                maxC: c,
                minR: r,
                maxR: Math.min(mapH - 1, r + dropSteps),
                treadMinSx: 2 * (c - dropSteps) + 1,
                treadMaxSx: 2 * c,
                treadMinSy: 2 * r,
                treadMaxSy: 2 * r + 1,
                transCode: NAV16.TRANS_STAIR_WEST
            };
        }

        // South stairs (`dir === 'south'`)
        return {
            dropSteps,
            minC: c,
            maxC: c,
            minR: r,
            maxR: Math.min(mapH - 1, r + dropSteps),
            treadMinSx: 2 * c,
            treadMaxSx: 2 * c + 1,
            treadMinSy: 2 * r + 1,
            treadMaxSy: 2 * (r + dropSteps),
            transCode: NAV16.TRANS_STAIR_SOUTH
        };
    }

    /**
     * Checks whether cell `(col, row)` hits an existing transition's interactive tread/rim footprint.
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @param {number} [unitH]
     * @returns {Object|null} Matching transition object or `null`
     */
    function findTransitionAtCell(layer, col, row, unitH) {
        if (!layerHasCliffTransitions(layer)) return null;
        const st = getState();
        const h = Math.max(1, unitH || (st && st.cliffBrushHeight) || 2);
        const mapW = (st && st.mapWidth) || 30;
        const mapH = (st && st.mapHeight) || 20;
        const list = layer.cliffTransitions;

        // First prefer exact anchor match `(tr.col === col && tr.row === row)`
        for (let i = 0; i < list.length; i++) {
            const tr = list[i];
            if (tr && tr.col === col && tr.row === row) return tr;
        }

        // Next check tread corridor / side-wall cells
        for (let i = 0; i < list.length; i++) {
            const tr = list[i];
            if (!tr) continue;
            if (tr.kind === 'ledge') continue;
            const fp = computeTransitionFootprint(tr, h, mapW, mapH);
            if (tr.dir === 'south') {
                if (col === tr.col && row >= tr.row && row <= fp.maxR) return tr;
            } else if (tr.dir === 'east' || tr.dir === 'west') {
                if (row === tr.row && col >= fp.minC && col <= fp.maxC) return tr;
            }
        }
        return null;
    }

    /**
     * Places, replaces, or toggles off a Cliff Staircase or One-Way Jump Ledge on `layer` at `(col, row)`,
     * recording pre-mutation delta history automatically if a stroke transaction is active!
     *
     * @param {number|Object} layerOrIdx - Layer index in `state.mapLayers` or layer object
     * @param {number} col - Clicked cell column
     * @param {number} row - Clicked cell row
     * @param {'stairs'|'ledge'} [kind='stairs'] - Transition kind
     * @param {Object} [options]
     * @param {boolean} [options.removeOnly=false] - Force removal if occupied (`Alt+Click`)
     * @returns {{ mutated: boolean, action: 'added'|'removed'|'replaced'|'invalid', transition: Object|null, minC: number, maxC: number, minR: number, maxR: number, message: string }}
     */
    function placeOrToggleCliffTransition(layerOrIdx, col, row, kind = 'stairs', options = {}) {
        const st = getState();
        const layer = typeof layerOrIdx === 'number'
            ? (st && st.mapLayers ? st.mapLayers[layerOrIdx] : null)
            : layerOrIdx;
        if (!layer || layer.locked || layer.visible === false || layer.type === 'objectgroup') {
            return { mutated: false, action: 'invalid', transition: null, minC: 0, maxC: -1, minR: 0, maxR: -1, message: 'Layer is locked or unavailable.' };
        }

        const mapW = (st && st.mapWidth) || 30;
        const mapH = (st && st.mapHeight) || 20;
        const unitH = Math.max(1, (st && st.cliffBrushHeight) || 2);
        const list = ensureLayerCliffTransitions(layer);
        const normKind = kind === 'ledge' ? 'ledge' : 'stairs';
        const removeOnly = Boolean(options.removeOnly);

        const recordDelta = (prevSnap) => {
            const hist = root.TileWeaver.history;
            if (hist && typeof hist.recordCliffTransitionsDelta === 'function') {
                hist.recordCliffTransitionsDelta(layer, prevSnap);
            }
        };

        // 1. Check if clicking an existing transition to remove or replace it
        const hitExisting = findTransitionAtCell(layer, col, row, unitH);
        if (hitExisting && (removeOnly || hitExisting.kind === normKind)) {
            const prevSnap = cloneCliffTransitions(list);
            const fp = computeTransitionFootprint(hitExisting, unitH, mapW, mapH);
            recordDelta(prevSnap);
            layer.cliffTransitions = list.filter(t => t !== hitExisting);
            if (st) {
                st.elevationVerticesRevision = (st.elevationVerticesRevision || 0) + 1;
                st.isDirty = true;
            }
            return {
                mutated: true,
                action: 'removed',
                transition: hitExisting,
                minC: Math.max(0, fp.minC - 1),
                maxC: Math.min(mapW - 1, fp.maxC + 1),
                minR: Math.max(0, fp.minR - 1),
                maxR: Math.min(mapH - 1, fp.maxR + 1),
                message: `Removed ${hitExisting.dir}-facing cliff ${hitExisting.kind}.`
            };
        }

        if (removeOnly) {
            return { mutated: false, action: 'invalid', transition: null, minC: 0, maxC: -1, minR: 0, maxR: -1, message: 'No cliff transition at this cell to remove.' };
        }

        // 2. Validate cliff rim site
        const site = detectCliffTransitionSite(layer, col, row, normKind, unitH);
        if (!site.valid) {
            return {
                mutated: false,
                action: 'invalid',
                transition: null,
                minC: 0,
                maxC: -1,
                minR: 0,
                maxR: -1,
                message: site.message || 'Invalid cliff rim for transition.'
            };
        }

        const prevSnap = cloneCliffTransitions(list);
        recordDelta(prevSnap);

        // Remove any conflicting transition anchored on the exact same `(col, row)`
        let minC = col;
        let maxC = col;
        let minR = row;
        let maxR = row;

        const filtered = [];
        let replaced = false;
        for (let i = 0; i < list.length; i++) {
            const t = list[i];
            if (!t) continue;
            if (t.col === col && t.row === row) {
                const oldFp = computeTransitionFootprint(t, unitH, mapW, mapH);
                if (oldFp.minC < minC) minC = oldFp.minC;
                if (oldFp.maxC > maxC) maxC = oldFp.maxC;
                if (oldFp.minR < minR) minR = oldFp.minR;
                if (oldFp.maxR > maxR) maxR = oldFp.maxR;
                replaced = true;
                continue;
            }
            filtered.push(t);
        }

        const newTr = {
            id: 'tr_' + (_transitionSeq++),
            kind: normKind,
            dir: site.dir,
            col: site.col,
            row: site.row,
            upperZ: site.upperZ,
            lowerZ: site.lowerZ,
            styleIdx: site.styleIdx
        };
        filtered.push(newTr);
        layer.cliffTransitions = filtered;

        const newFp = computeTransitionFootprint(newTr, unitH, mapW, mapH);
        if (newFp.minC < minC) minC = newFp.minC;
        if (newFp.maxC > maxC) maxC = newFp.maxC;
        if (newFp.minR < minR) minR = newFp.minR;
        if (newFp.maxR > maxR) maxR = newFp.maxR;

        if (st) {
            st.elevationVerticesRevision = (st.elevationVerticesRevision || 0) + 1;
            st.isDirty = true;
        }

        const labelDir = newTr.dir.charAt(0).toUpperCase() + newTr.dir.slice(1);
        const labelKind = normKind === 'ledge' ? 'Jump Ledge' : 'Stone Stairs';
        return {
            mutated: true,
            action: replaced ? 'replaced' : 'added',
            transition: newTr,
            minC: Math.max(0, minC - 1),
            maxC: Math.min(mapW - 1, maxC + 1),
            minR: Math.max(0, minR - 1),
            maxR: Math.min(mapH - 1, maxR + 1),
            message: `Placed ${labelDir} ${labelKind} (Z=${newTr.lowerZ} ↔ Z=${newTr.upperZ}).`
        };
    }

    /**
     * Validates all transitions in `layer.cliffTransitions` after a vertex sculpt stroke or map resize:
     * - If the host cliff rim at `(tr.col, tr.row)` still drops in the same `tr.dir` and stays within map bounds,
     *   updates `tr.upperZ`, `tr.lowerZ`, and `tr.styleIdx` dynamically!
     * - If the cliff was flattened, inverted, or cropped out of bounds, prunes the stale transition cleanly
     *   and returns expanded dirty bounds so orphan stair overlays never linger!
     *
     * @param {Object} layer
     * @param {number} [mapW]
     * @param {number} [mapH]
     * @param {number} [unitH]
     * @returns {{ mutated: boolean, minC: number, maxC: number, minR: number, maxR: number }}
     */
    function pruneInvalidTransitionsOnLayer(layer, mapW, mapH, unitH) {
        const noop = { mutated: false, minC: Infinity, maxC: -Infinity, minR: Infinity, maxR: -Infinity };
        if (!layerHasCliffTransitions(layer)) return noop;

        const st = getState();
        const w = Math.max(1, mapW || (st && st.mapWidth) || 30);
        const h = Math.max(1, mapH || (st && st.mapHeight) || 20);
        const uH = Math.max(1, unitH || (st && st.cliffBrushHeight) || 2);

        const prevSnap = cloneCliffTransitions(layer.cliffTransitions);
        const kept = [];
        let mutated = false;
        let minC = Infinity;
        let maxC = -Infinity;
        let minR = Infinity;
        let maxR = -Infinity;

        const expandDirty = (fp) => {
            if (fp.minC < minC) minC = Math.max(0, fp.minC);
            if (fp.maxC > maxC) maxC = Math.min(w - 1, fp.maxC);
            if (fp.minR < minR) minR = Math.max(0, fp.minR);
            if (fp.maxR > maxR) maxR = Math.min(h - 1, fp.maxR);
        };

        for (let i = 0; i < layer.cliffTransitions.length; i++) {
            const tr = layer.cliffTransitions[i];
            if (!tr) {
                mutated = true;
                continue;
            }
            const oldFp = computeTransitionFootprint(tr, uH, w, h);
            const site = detectCliffTransitionSite(layer, tr.col, tr.row, tr.kind, uH);
            if (!site.valid || site.dir !== tr.dir) {
                mutated = true;
                expandDirty(oldFp);
                continue;
            }
            if (tr.upperZ !== site.upperZ || tr.lowerZ !== site.lowerZ || tr.styleIdx !== site.styleIdx) {
                mutated = true;
                expandDirty(oldFp);
                tr.upperZ = site.upperZ;
                tr.lowerZ = site.lowerZ;
                tr.styleIdx = site.styleIdx;
                expandDirty(computeTransitionFootprint(tr, uH, w, h));
            }
            kept.push(tr);
        }

        if (mutated) {
            const hist = root.TileWeaver.history;
            if (hist && typeof hist.recordCliffTransitionsDelta === 'function') {
                hist.recordCliffTransitionsDelta(layer, prevSnap, cloneCliffTransitions(kept));
            }
            layer.cliffTransitions = kept;
            if (st) {
                st.elevationVerticesRevision = (st.elevationVerticesRevision || 0) + 1;
            }
        }

        return { mutated, minC, maxC, minR, maxR };
    }

    // =========================================================================
    // SECTION 2: PALETTE-MATCHED 8x2 COMPANION SPRITESHEET GENERATOR
    // =========================================================================

    /**
     * Clamps RGB channels and formats as `'rgb(r,g,b)'`.
     */
    function rgbStr(r, g, b, mult = 1.0, add = 0) {
        const cr = Math.max(0, Math.min(255, Math.round(r * mult + add)));
        const cg = Math.max(0, Math.min(255, Math.round(g * mult + add)));
        const cb = Math.max(0, Math.min(255, Math.round(b * mult + add)));
        return `rgb(${cr}, ${cg}, ${cb})`;
    }

    /**
     * Samples the representative grass (`grid_15`) and stone (`wall_mid_c`) base RGB colors directly from
     * `cliffAT`'s linked tileset image when pixel readback is available, falling back cleanly to highland
     * meadow (`#4d9b36`) and warm limestone (`#78716c`) in headless mock environments.
     */
    function sampleCliffPaletteColors(cliffAT, tileSize) {
        let grass = [77, 155, 54];
        let stone = [120, 113, 108];

        try {
            const st = getState();
            const ts = st && Array.isArray(st.tilesets)
                ? st.tilesets.find(t => t && t.id === (cliffAT && cliffAT.tilesetId))
                : null;
            if (!ts || !ts.image || typeof document === 'undefined' || typeof document.createElement !== 'function') {
                return { grass, stone };
            }
            const probe = document.createElement('canvas');
            probe.width = 2;
            probe.height = 1;
            const pCtx = probe.getContext ? probe.getContext('2d', { willReadFrequently: true }) : null;
            if (!pCtx || typeof pCtx.drawImage !== 'function' || typeof pCtx.getImageData !== 'function') {
                return { grass, stone };
            }

            const margin = ts.margin || 0;
            const spacing = ts.spacing || 0;
            const tw = ts.tilewidth || tileSize;
            const th = ts.tileheight || tileSize;
            const pickCoord = (slotKey) => {
                const raw = cliffAT && cliffAT.mapping ? cliffAT.mapping[slotKey] : null;
                return Array.isArray(raw) ? raw[0] : raw;
            };

            const gSlot = pickCoord('grid_15');
            if (gSlot && typeof gSlot.tx === 'number' && typeof gSlot.ty === 'number') {
                const sx = margin + gSlot.tx * (tw + spacing) + Math.floor(tw / 2);
                const sy = margin + gSlot.ty * (th + spacing) + Math.floor(th / 2);
                pCtx.clearRect(0, 0, 2, 1);
                pCtx.drawImage(ts.image, sx, sy, 1, 1, 0, 0, 1, 1);
                const d = pCtx.getImageData(0, 0, 1, 1).data;
                if (d && d[3] > 128) grass = [d[0], d[1], d[2]];
            }

            const sSlot = pickCoord('wall_mid_c');
            if (sSlot && typeof sSlot.tx === 'number' && typeof sSlot.ty === 'number') {
                const sx = margin + sSlot.tx * (tw + spacing) + Math.floor(tw / 2);
                const sy = margin + sSlot.ty * (th + spacing) + Math.floor(th / 2);
                pCtx.clearRect(0, 0, 2, 1);
                pCtx.drawImage(ts.image, sx, sy, 1, 1, 1, 0, 1, 1);
                const d = pCtx.getImageData(1, 0, 1, 1).data;
                if (d && d[3] > 128) stone = [d[0], d[1], d[2]];
            }
        } catch (_) {
            // Headless mock fallback
        }

        return { grass, stone };
    }

    /**
     * Renders a crisp, integer-snapped `8x2` (`8*tileSize x 2*tileSize`) companion transition tileset
     * matched to `cliffAT`'s grass and stone palette.
     *
     * @param {Object} cliffAT
     * @returns {Object|null} Companion tileset descriptor `{ id, name, image, dataUrl, columns: 8, rows: 2, tilecount: 16, tilewidth, tileheight, __twCompanionTransitionTs: true }`
     */
    function ensureCompanionTransitionTileset(cliffAT) {
        const st = getState();
        const tileSize = Math.max(16, (st && st.TILE_SIZE) || 32);
        const atId = (cliffAT && cliffAT.id) || 'default_cliff';
        const tsId = (cliffAT && cliffAT.tilesetId) || 'default_ts';
        const rev = (st && st.structureRevision) || 0;
        const cacheKey = `${atId}:${tsId}:${tileSize}:${rev}`;

        if (_companionByCacheKey.has(cacheKey)) {
            return _companionByCacheKey.get(cacheKey);
        }

        if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
            return null;
        }

        const cols = 8;
        const rows = 2;
        const canvas = document.createElement('canvas');
        canvas.width = cols * tileSize;
        canvas.height = rows * tileSize;
        canvas.naturalWidth = canvas.width;
        canvas.naturalHeight = canvas.height;
        const ctx = canvas.getContext ? canvas.getContext('2d') : null;

        if (ctx && typeof ctx.fillRect === 'function') {
            ctx.imageSmoothingEnabled = false;
            if (typeof ctx.clearRect === 'function') {
                ctx.clearRect(0, 0, canvas.width, canvas.height);
            }

            const { grass, stone } = sampleCliffPaletteColors(cliffAT, tileSize);
            const gBase = rgbStr(grass[0], grass[1], grass[2], 1.0, 0);
            const gSun  = rgbStr(grass[0], grass[1], grass[2], 1.16, 12);
            const gShade = rgbStr(grass[0], grass[1], grass[2], 0.78, -6);

            const sBase = rgbStr(stone[0], stone[1], stone[2], 1.0, 0);
            const sLight = rgbStr(stone[0], stone[1], stone[2], 1.24, 16);
            const sMidLight = rgbStr(stone[0], stone[1], stone[2], 1.12, 8);
            const sDark = rgbStr(stone[0], stone[1], stone[2], 0.72, -10);
            const sOutline = rgbStr(stone[0], stone[1], stone[2], 0.42, -20);
            const shadowRgba = 'rgba(15, 23, 42, 0.34)';

            const half = Math.floor(tileSize / 2);
            const rem = tileSize - half;
            const stepH = Math.max(4, Math.floor(tileSize / 4)); // 8px @ 32px
            const railW = Math.max(2, Math.floor(tileSize / 10)); // 3px @ 32px
            const shadowBand = Math.max(4, Math.floor(tileSize * 0.19)); // 6px @ 32px

            const drawHorizStoneSteps = (ox, oy, yStart, yEnd) => {
                for (let y = yStart; y < yEnd; y += stepH) {
                    const h = Math.min(stepH, yEnd - y);
                    // Tread surface
                    ctx.fillStyle = sMidLight;
                    ctx.fillRect(ox + railW, oy + y, tileSize - railW * 2, h);
                    // Sunlit step nose highlight
                    ctx.fillStyle = sLight;
                    ctx.fillRect(ox + railW, oy + y, tileSize - railW * 2, Math.max(1, Math.floor(h * 0.25)));
                    // Dark under-step riser AO
                    if (h >= 3) {
                        ctx.fillStyle = sDark;
                        ctx.fillRect(ox + railW, oy + y + h - 2, tileSize - railW * 2, 2);
                    }
                    // Staggered vertical stone joint
                    const jointX = (((y / stepH) | 0) & 1) ? (ox + Math.floor(tileSize * 0.38)) : (ox + Math.floor(tileSize * 0.62));
                    ctx.fillStyle = sDark;
                    ctx.fillRect(jointX, oy + y + 1, 1, Math.max(1, h - 2));
                }
                // Left & right chiseled stone stringer rails
                ctx.fillStyle = sOutline;
                ctx.fillRect(ox, oy + yStart, 1, yEnd - yStart);
                ctx.fillRect(ox + tileSize - 1, oy + yStart, 1, yEnd - yStart);
                ctx.fillStyle = sLight;
                ctx.fillRect(ox + 1, oy + yStart, Math.max(1, railW - 1), yEnd - yStart);
                ctx.fillStyle = sBase;
                ctx.fillRect(ox + tileSize - railW, oy + yStart, Math.max(1, railW - 1), yEnd - yStart);
            };

            const drawVertStoneStepsEast = (ox, oy, xStart, xEnd) => {
                for (let x = xStart; x < xEnd; x += stepH) {
                    const w = Math.min(stepH, xEnd - x);
                    ctx.fillStyle = sMidLight;
                    ctx.fillRect(ox + x, oy + railW, w, tileSize - railW * 2);
                    // Sunlit western step edge
                    ctx.fillStyle = sLight;
                    ctx.fillRect(ox + x, oy + railW, Math.max(1, Math.floor(w * 0.25)), tileSize - railW * 2);
                    // Eastern riser drop shadow
                    if (w >= 3) {
                        ctx.fillStyle = sDark;
                        ctx.fillRect(ox + x + w - 2, oy + railW, 2, tileSize - railW * 2);
                    }
                    const jointY = (((x / stepH) | 0) & 1) ? (oy + Math.floor(tileSize * 0.4)) : (oy + Math.floor(tileSize * 0.65));
                    ctx.fillStyle = sDark;
                    ctx.fillRect(ox + x + 1, jointY, Math.max(1, w - 2), 1);
                }
                // North & south stone parapet rails
                ctx.fillStyle = sOutline;
                ctx.fillRect(ox + xStart, oy, xEnd - xStart, 1);
                ctx.fillRect(ox + xStart, oy + tileSize - 1, xEnd - xStart, 1);
                ctx.fillStyle = sLight;
                ctx.fillRect(ox + xStart, oy + 1, xEnd - xStart, Math.max(1, railW - 1));
                ctx.fillStyle = sBase;
                ctx.fillRect(ox + xStart, oy + tileSize - railW, xEnd - xStart, Math.max(1, railW - 1));
            };

            const drawAshlarWall = (ox, oy, xOff, widthPx, heightPx, withBaseShadow) => {
                ctx.fillStyle = sBase;
                ctx.fillRect(ox + xOff, oy, widthPx, heightPx);
                // Subtle stone courses
                ctx.fillStyle = sDark;
                for (let wy = stepH - 1; wy < heightPx; wy += stepH) {
                    ctx.fillRect(ox + xOff, oy + wy, widthPx, 1);
                }
                ctx.fillStyle = sOutline;
                ctx.fillRect(ox + xOff, oy, 1, heightPx);
                ctx.fillRect(ox + xOff + widthPx - 1, oy, 1, heightPx);
                if (withBaseShadow) {
                    ctx.fillStyle = sOutline;
                    ctx.fillRect(ox + xOff, oy + heightPx - 1, widthPx, 1);
                    ctx.fillStyle = shadowRgba;
                    ctx.fillRect(ox + xOff, oy + heightPx, widthPx, shadowBand);
                }
            };

            // (0,0) stair_s_top
            {
                const ox = 0 * tileSize, oy = 0;
                ctx.fillStyle = gBase;
                ctx.fillRect(ox, oy, tileSize, half);
                ctx.fillStyle = gSun;
                ctx.fillRect(ox + railW, oy + half - 3, tileSize - railW * 2, 2);
                ctx.fillStyle = sOutline;
                ctx.fillRect(ox + railW, oy + half - 1, tileSize - railW * 2, 1);
                drawHorizStoneSteps(ox, oy, half, tileSize);
            }
            // (1,0) stair_s_mid
            drawHorizStoneSteps(1 * tileSize, 0, 0, tileSize);

            // (2,0) stair_s_base
            {
                const ox = 2 * tileSize, oy = 0;
                drawHorizStoneSteps(ox, oy, 0, half);
                ctx.fillStyle = sOutline;
                ctx.fillRect(ox, oy + half - 1, tileSize, 1);
                ctx.fillStyle = shadowRgba;
                ctx.fillRect(ox, oy + half, tileSize, shadowBand);
            }

            // (3,0) ledge_s (Beveled One-Way South Hop Rim)
            {
                const ox = 3 * tileSize, oy = 0;
                ctx.fillStyle = gBase;
                ctx.fillRect(ox, oy, tileSize, half);
                ctx.fillStyle = gSun;
                ctx.fillRect(ox, oy + half - 4, tileSize, 2);
                ctx.fillStyle = sBase;
                ctx.fillRect(ox, oy + half, tileSize, rem);
                ctx.fillStyle = sDark;
                ctx.fillRect(ox, oy + half, tileSize, 4);
                // Crisp beveled hop lip + chevrons
                ctx.fillStyle = sLight;
                ctx.fillRect(ox + 2, oy + half - 2, tileSize - 4, 3);
                ctx.fillStyle = sOutline;
                ctx.fillRect(ox, oy + half + 1, tileSize, 1);
            }

            // (4,0) stair_e_top
            {
                const ox = 4 * tileSize, oy = 0;
                ctx.fillStyle = gBase;
                ctx.fillRect(ox, oy, half, tileSize);
                ctx.fillStyle = gShade;
                ctx.fillRect(ox + half - 3, oy + railW, 2, tileSize - railW * 2);
                ctx.fillStyle = sOutline;
                ctx.fillRect(ox + half - 1, oy + railW, 1, tileSize - railW * 2);
                drawVertStoneStepsEast(ox, oy, half, tileSize);
            }
            // (5,0) stair_e_mid
            drawVertStoneStepsEast(5 * tileSize, 0, 0, tileSize);

            // (6,0) stair_e_bot
            {
                const ox = 6 * tileSize, oy = 0;
                drawVertStoneStepsEast(ox, oy, 0, half);
                ctx.fillStyle = sOutline;
                ctx.fillRect(ox + half - 1, oy, 1, tileSize);
                ctx.fillStyle = shadowRgba;
                ctx.fillRect(ox + half, oy, shadowBand, tileSize);
            }

            // (7,0) ledge_e (Beveled One-Way East Hop Rim)
            {
                const ox = 7 * tileSize, oy = 0;
                ctx.fillStyle = gBase;
                ctx.fillRect(ox, oy, half, tileSize);
                ctx.fillStyle = sLight;
                ctx.fillRect(ox + half - 3, oy + 2, 3, tileSize - 4);
                ctx.fillStyle = sOutline;
                ctx.fillRect(ox + half, oy, 1, tileSize);
                ctx.fillStyle = shadowRgba;
                ctx.fillRect(ox + half + 1, oy + 2, 3, tileSize - 4);
            }

            // Row 1: Tapered southern stone side-walls & base footings for East/West stairs
            // (0,1) stair_e_wall (full 32x32)
            drawAshlarWall(0 * tileSize, tileSize, 0, tileSize, tileSize, false);
            // (1,1) stair_e_wall_half (right 16px x=16..31)
            drawAshlarWall(1 * tileSize, tileSize, half, rem, tileSize, false);
            // (2,1) stair_e_base (full 32px x 16px + shadow)
            drawAshlarWall(2 * tileSize, tileSize, 0, tileSize, half, true);
            // (3,1) stair_e_base_half (right 16px x 16px + shadow)
            drawAshlarWall(3 * tileSize, tileSize, half, rem, half, true);
            // (4,1) stair_e_curb_half (left 16px subtle landing shadow under stair_e_bot)
            ctx.fillStyle = shadowRgba;
            ctx.fillRect(4 * tileSize, tileSize, half, shadowBand);
        }

        const companionId = `__tw_cliff_trans_${atId}`;
        const dataUrl = typeof canvas.toDataURL === 'function' ? canvas.toDataURL('image/png') : '';
        const descriptor = {
            id: companionId,
            name: `${(cliffAT && cliffAT.name) || 'Cliff'} Transitions`,
            filename: `${companionId}.png`,
            imagePath: `assets/${companionId}.png`,
            image: canvas,
            dataUrl,
            imagewidth: canvas.width,
            imageheight: canvas.height,
            tilewidth: tileSize,
            tileheight: tileSize,
            margin: 0,
            spacing: 0,
            columns: cols,
            rows,
            tilecount: cols * rows,
            isCollection: false,
            __twCompanionTransitionTs: true,
            __twSourceAutotileId: atId,
            tileProperties: {}
        };

        _companionByCacheKey.set(cacheKey, descriptor);
        _companionById.set(companionId, descriptor);
        return descriptor;
    }

    /**
     * Looks up a procedural companion transition tileset by `tilesetId` (`__tw_cliff_trans_*`).
     *
     * @param {string} tilesetId
     * @returns {Object|null}
     */
    function getCompanionTilesetById(tilesetId) {
        if (!tilesetId || typeof tilesetId !== 'string') return null;
        return _companionById.get(tilesetId) || null;
    }

    /**
     * Collects all companion transition tilesets actively referenced by any layer's `cliffTransitions`
     * so `.tmj` / Pre-Expanded `.tmj` exports embed them ONLY when stairs/ledges are actually present!
     *
     * @returns {Array<Object>}
     */
    function getActiveCompanionTilesetsForMap() {
        const st = getState();
        if (!st || !Array.isArray(st.mapLayers)) return [];
        const cliffElev = root.TileWeaver.cliffElevation;
        const seenIds = new Set();
        const result = [];

        for (let l = 0; l < st.mapLayers.length; l++) {
            const layer = st.mapLayers[l];
            if (!layerHasCliffTransitions(layer)) continue;
            for (let ti = 0; ti < layer.cliffTransitions.length; ti++) {
                const tr = layer.cliffTransitions[ti];
                if (!tr) continue;
                const cliffAT = cliffElev && typeof cliffElev.resolveCliffAutotileByStyleIdx === 'function'
                    ? cliffElev.resolveCliffAutotileByStyleIdx(tr.styleIdx || 0)
                    : null;
                if (!cliffAT) continue;
                // Check if all required slots are custom-mapped by artist
                const m = cliffAT.mapping || {};
                const requiredKeys = tr.kind === 'ledge'
                    ? [tr.dir === 'south' ? 'ledge_s' : 'ledge_e']
                    : (tr.dir === 'south'
                        ? ['stair_s_top', 'stair_s_mid', 'stair_s_base']
                        : ['stair_e_top', 'stair_e_mid', 'stair_e_bot', 'stair_e_wall', 'stair_e_base']);
                const allCustomMapped = requiredKeys.every(k => Boolean(m[k]));
                if (allCustomMapped) continue;

                const comp = ensureCompanionTransitionTileset(cliffAT);
                if (comp && !seenIds.has(comp.id)) {
                    seenIds.add(comp.id);
                    result.push(comp);
                }
            }
        }
        return result;
    }

    /**
     * Resolves `{ tx, ty, tilesetId }` for a transition slot key, preferring explicit artist-mapped
     * coordinates on `cliffAT.mapping` and falling back to `ensureCompanionTransitionTileset(cliffAT)`.
     */
    function resolveTransitionSlotTile(cliffAT, slotKey, fallbackSlotKey) {
        if (cliffAT && cliffAT.mapping) {
            const raw = cliffAT.mapping[slotKey] || (fallbackSlotKey ? cliffAT.mapping[fallbackSlotKey] : null);
            const entry = Array.isArray(raw) ? raw[0] : raw;
            if (entry && typeof entry.tx === 'number' && typeof entry.ty === 'number') {
                return { tx: entry.tx, ty: entry.ty, tilesetId: cliffAT.tilesetId };
            }
        }
        const comp = ensureCompanionTransitionTileset(cliffAT);
        const coord = COMPANION_SLOT_COORDS[slotKey] || (fallbackSlotKey ? COMPANION_SLOT_COORDS[fallbackSlotKey] : null);
        if (!comp || !coord) return null;
        return { tx: coord.tx, ty: coord.ty, tilesetId: comp.id };
    }

    // =========================================================================
    // SECTION 3: CELL OVERLAY & CARVE SUPPRESSION RESOLVER
    // =========================================================================

    /**
     * Evaluates all cliff transition overlays (stair treads, tapered East/West stone side-walls, and
     * one-way jump ledges) affecting `(col, row)` on `layer`, along with suppression directives so
     * South/East/West stairs cleanly replace solid cliff rims/walls where carved.
     *
     * @param {Object} layer
     * @param {number} col
     * @param {number} row
     * @param {number} [unitH=2]
     * @returns {{ overlays: Array<Object>, suppressTopTiers: Set<number>|null, suppressSouthWallLips: Set<number>|null }}
     */
    function resolveTransitionOverlaysForCell(layer, col, row, unitH = 2) {
        if (!layerHasCliffTransitions(layer)) {
            return { overlays: [], suppressTopTiers: null, suppressSouthWallLips: null };
        }

        const st = getState();
        const cliffElev = root.TileWeaver.cliffElevation;
        const mapW = (st && st.mapWidth) || 30;
        const mapH = (st && st.mapHeight) || 20;
        const overlays = [];
        let suppressTopTiers = null;
        let suppressSouthWallLips = null;

        const addSuppressedTopTier = (z) => {
            if (!suppressTopTiers) suppressTopTiers = new Set();
            suppressTopTiers.add(z);
        };
        const addSuppressedWallLip = (lipRow) => {
            if (!suppressSouthWallLips) suppressSouthWallLips = new Set();
            suppressSouthWallLips.add(lipRow);
        };

        const list = layer.cliffTransitions;
        for (let i = 0; i < list.length; i++) {
            const tr = list[i];
            if (!tr) continue;
            const deltaZ = Math.max(1, (tr.upperZ | 0) - (tr.lowerZ | 0));
            const dropSteps = deltaZ * unitH;
            if (col < Math.max(0, tr.col - dropSteps) || col > Math.min(mapW - 1, tr.col + dropSteps) ||
                row < tr.row || row > Math.min(mapH - 1, tr.row + dropSteps)) {
                continue;
            }

            const cliffAT = cliffElev && typeof cliffElev.resolveCliffAutotileByStyleIdx === 'function'
                ? cliffElev.resolveCliffAutotileByStyleIdx(tr.styleIdx || 0)
                : null;
            // Stair treads & side-walls sit in `tierZ = lowerZ + 1` (`walls`/`lips` below climbing entities!)
            const stairRenderTierZ = Math.max(1, (tr.lowerZ | 0) + 1);
            const topSortBase = (tr.row + 0.28) * 32 + tr.upperZ * unitH * 32;
            const wallSortBase = (tr.row + 0.52) * 32 + tr.upperZ * unitH * 32;

            // -----------------------------------------------------------------
            // A. ONE-WAY JUMP LEDGES (`kind === 'ledge'`)
            // -----------------------------------------------------------------
            if (tr.kind === 'ledge') {
                if (col === tr.col && row === tr.row) {
                    const isSouth = tr.dir === 'south';
                    const slotKey = isSouth ? 'ledge_s' : 'ledge_e';
                    const tileRef = resolveTransitionSlotTile(cliffAT, slotKey, null);
                    if (tileRef) {
                        addSuppressedTopTier(tr.upperZ);
                        overlays.push({
                            tx: tileRef.tx,
                            ty: tileRef.ty,
                            tilesetId: tileRef.tilesetId,
                            autotileId: cliffAT ? cliffAT.id : undefined,
                            flipH: tr.dir === 'west',
                            slotKey,
                            isCliffOverlay: true,
                            isTransitionOverlay: true,
                            transitionKind: 'ledge',
                            transitionDir: tr.dir,
                            cliffPass: 'tops',
                            subPassHint: 'lips',
                            elevationZ: stairRenderTierZ,
                            upperZ: tr.upperZ,
                            lowerZ: tr.lowerZ,
                            sortKey: topSortBase + 0.05
                        });
                    }
                }
                continue;
            }

            // -----------------------------------------------------------------
            // B. SOUTH-FACING CHISELED STONE STAIRS (`dir === 'south'`)
            // -----------------------------------------------------------------
            if (tr.dir === 'south' && col === tr.col) {
                const offset = row - tr.row;
                if (offset === 0) {
                    const tileRef = resolveTransitionSlotTile(cliffAT, 'stair_s_top', null);
                    if (tileRef) {
                        addSuppressedTopTier(tr.upperZ);
                        overlays.push({
                            tx: tileRef.tx,
                            ty: tileRef.ty,
                            tilesetId: tileRef.tilesetId,
                            autotileId: cliffAT ? cliffAT.id : undefined,
                            slotKey: 'stair_s_top',
                            isCliffOverlay: true,
                            isTransitionOverlay: true,
                            transitionKind: 'stairs',
                            transitionDir: 'south',
                            cliffPass: 'tops',
                            subPassHint: 'lips',
                            elevationZ: stairRenderTierZ,
                            sortKey: topSortBase + 0.06
                        });
                    }
                } else if (offset >= 1 && offset <= dropSteps) {
                    const isBase = offset === dropSteps;
                    const slotKey = isBase ? 'stair_s_base' : 'stair_s_mid';
                    const tileRef = resolveTransitionSlotTile(cliffAT, slotKey, null);
                    if (tileRef) {
                        addSuppressedWallLip(tr.row);
                        overlays.push({
                            tx: tileRef.tx,
                            ty: tileRef.ty,
                            tilesetId: tileRef.tilesetId,
                            autotileId: cliffAT ? cliffAT.id : undefined,
                            slotKey,
                            isCliffOverlay: true,
                            isTransitionOverlay: true,
                            transitionKind: 'stairs',
                            transitionDir: 'south',
                            isWallBase: isBase,
                            cliffPass: 'walls',
                            subPassHint: 'walls',
                            elevationZ: stairRenderTierZ,
                            sortKey: wallSortBase + 0.06
                        });
                    }
                }
                continue;
            }

            // -----------------------------------------------------------------
            // C. EAST & WEST STAIRS + TAPERED SOUTHERN STONE SIDE-WALLS
            // -----------------------------------------------------------------
            if (tr.dir === 'east' || tr.dir === 'west') {
                const isWest = tr.dir === 'west';
                const k = isWest ? (tr.col - col) : (col - tr.col); // 0 .. dropSteps outward from cliff rim
                if (k < 0 || k > dropSteps) continue;

                if (row === tr.row) {
                    // Horizontal walkable tread row (`k = 0`: top join, `1..dropSteps-1`: mid steps, `dropSteps`: bottom landing)
                    const slotKey = k === 0 ? 'stair_e_top' : (k === dropSteps ? 'stair_e_bot' : 'stair_e_mid');
                    const tileRef = resolveTransitionSlotTile(cliffAT, slotKey, null);
                    if (tileRef) {
                        if (k === 0) addSuppressedTopTier(tr.upperZ);
                        overlays.push({
                            tx: tileRef.tx,
                            ty: tileRef.ty,
                            tilesetId: tileRef.tilesetId,
                            autotileId: cliffAT ? cliffAT.id : undefined,
                            flipH: isWest,
                            slotKey,
                            isCliffOverlay: true,
                            isTransitionOverlay: true,
                            transitionKind: 'stairs',
                            transitionDir: tr.dir,
                            cliffPass: 'tops',
                            subPassHint: 'lips',
                            elevationZ: stairRenderTierZ,
                            upperZ: tr.upperZ,
                            lowerZ: tr.lowerZ,
                            sortKey: topSortBase + 0.06 + k * 0.01
                        });
                    }
                } else {
                    // Tapered Southern Stone Side-Wall (`row > tr.row`):
                    // Height at step column `k` (`0 <= k < dropSteps`) is `wallRows = dropSteps - k`!
                    // If an adjacent horizontal staircase sits at `other.row` (`tr.row < other.row <= row`) covering `col`,
                    // yield to that southern neighbor so multi-row grand staircases merge cleanly without wall overdraw!
                    const dyRow = row - tr.row;
                    let occludedBySouthernStair = false;
                    for (let oi = 0; oi < list.length; oi++) {
                        const other = list[oi];
                        if (!other || other === tr || other.kind !== 'stairs') continue;
                        if (other.dir !== 'east' && other.dir !== 'west') continue;
                        if (other.row <= tr.row || other.row > row) continue;
                        const oDeltaZ = Math.max(1, (other.upperZ | 0) - (other.lowerZ | 0));
                        const oSteps = oDeltaZ * unitH;
                        const oMinC = other.dir === 'west' ? (other.col - oSteps) : other.col;
                        const oMaxC = other.dir === 'west' ? other.col : (other.col + oSteps);
                        if (col >= oMinC && col <= oMaxC && (other.row === row || (other.dir === tr.dir && other.col === tr.col))) {
                            occludedBySouthernStair = true;
                            break;
                        }
                    }
                    if (occludedBySouthernStair) continue;

                    if (k === dropSteps) {
                        if (dyRow === 1) {
                            const curbRef = resolveTransitionSlotTile(cliffAT, 'stair_e_curb_half', 'stair_e_base');
                            if (curbRef) {
                                overlays.push({
                                    tx: curbRef.tx,
                                    ty: curbRef.ty,
                                    tilesetId: curbRef.tilesetId,
                                    autotileId: cliffAT ? cliffAT.id : undefined,
                                    flipH: isWest,
                                    slotKey: 'stair_e_curb_half',
                                    isCliffOverlay: true,
                                    isTransitionOverlay: true,
                                    isWallBase: true,
                                    cliffPass: 'walls',
                                    subPassHint: 'walls',
                                    elevationZ: stairRenderTierZ,
                                    sortKey: wallSortBase + 0.04
                                });
                            }
                        }
                        continue;
                    }

                    const wallRows = dropSteps - k;
                    if (dyRow >= 1 && dyRow <= wallRows) {
                        const isBase = dyRow === wallRows;
                        const isHalfOuter = k === 0;
                        const desiredKey = isHalfOuter
                            ? (isBase ? 'stair_e_base_half' : 'stair_e_wall_half')
                            : (isBase ? 'stair_e_base' : 'stair_e_wall');
                        const fallbackFullKey = isBase ? 'stair_e_base' : 'stair_e_wall';
                        const hasCustomFullOnly = Boolean(
                            isHalfOuter && cliffAT && cliffAT.mapping &&
                            !cliffAT.mapping[desiredKey] && cliffAT.mapping[fallbackFullKey]
                        );
                        const tileRef = resolveTransitionSlotTile(cliffAT, desiredKey, fallbackFullKey);
                        if (tileRef) {
                            overlays.push({
                                tx: tileRef.tx,
                                ty: tileRef.ty,
                                halfCrop: hasCustomFullOnly ? (isWest ? 'left' : 'right') : undefined,
                                tilesetId: tileRef.tilesetId,
                                autotileId: cliffAT ? cliffAT.id : undefined,
                                flipH: isWest,
                                slotKey: desiredKey,
                                isCliffOverlay: true,
                                isTransitionOverlay: true,
                                isWallBase: isBase,
                                cliffPass: 'walls',
                                subPassHint: 'walls',
                                elevationZ: stairRenderTierZ,
                                sortKey: wallSortBase + 0.05 + k * 0.01
                            });
                        }
                    }
                }
            }
        }

        return { overlays, suppressTopTiers, suppressSouthWallLips };
    }

    const cliffTransitionsApi = {
        COMPANION_SLOT_COORDS,
        ensureLayerCliffTransitions,
        layerHasCliffTransitions,
        cloneCliffTransitions,
        detectCliffTransitionSite,
        computeTransitionFootprint,
        findTransitionAtCell,
        placeOrToggleCliffTransition,
        pruneInvalidTransitionsOnLayer,
        ensureCompanionTransitionTileset,
        getCompanionTilesetById,
        getActiveCompanionTilesetsForMap,
        resolveTransitionSlotTile,
        resolveTransitionOverlaysForCell
    };

    root.TileWeaver.cliffTransitions = cliffTransitionsApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = cliffTransitionsApi;
    }
})();
