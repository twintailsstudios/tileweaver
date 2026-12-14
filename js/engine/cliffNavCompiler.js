/**
 * @fileoverview cliffNavCompiler.js - 16x16 Sub-Grid Cliff Navigation, Height-Scaled Overhangs & 48px Cutline Compiler
 * @subsystem Autotiling, Dual-Grid & 2.5D Topographical Elevation Engine / Navigation & Depth Compiler
 * @archetype Pure-TypedArraySubGridCompilerAndRLECodec
 * @frameBudget <= 0.35ms on 240x240 maps (single flat Uint16Array pass, zero per-subcell heap object allocations)
 * @coordinateSpace GridVertexXY [H+1][W+1] -> SubGrid16 [2H][2W] (16px) -> RLE16 Compact Transport Stream
 * @stateInvariants Read-only compiler over `state.mapLayers`, `state.tilesets`, `state.materials`, and `state.passabilityGrid`;
 *                  NEVER mutates authoring state
 * @exportCompatibility Emits `twCliffNav16` (`encoding: 'rle16'`) consumed identically by `TileWeaverPhaser.js`
 *                      (60-144Hz Arcade client) and Node.js `server-loop.js` (30Hz authoritative server)
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * ARCHITECTURAL PROOFS & DEVELOPER GUIDE
 * ======================================
 *
 * 1. HEIGHT-SCALED WALK-BEHIND OVERHANG POCKET INVARIANT (`16px` @ 1x, `48px` @ 2x, `80px` @ 3x):
 *    Along any 16px Dual-Grid sub-column `sx = 2*col + dx` (governed by vertex column `vx = col + dx`):
 *    - When vertex elevation rises at `vy_north` (`zHigh > zLow`), the sunlit northern cliff rim begins at
 *      sub-row `sy_rim = 2 * vy_north - 1` (`y_rim = (2 * vy_north - 1) * 16px`).
 *    - For drop height `ΔH = (zHigh - zLow) * unitH` tiles (`1, 2, 3...`), the walk-behind pocket extends
 *      southward for:
 *
 *          pocketSubRows(ΔH) = 2 * ΔH - 1   sub-tiles   ==>   16px (1x),  48px (2x),  80px (3x)
 *
 *    - Even on a 1-vertex-thin spine (`lipRow = vy_north`), the southern rock foot ends at
 *      `sy_wall_end = 2 * (vy_north + ΔH)`, while the pocket ends at `sy_pocket_max = 2 * vy_north + 2 * ΔH - 3`:
 *
 *          sy_wall_end - sy_pocket_max  ===  3 sub-rows (48px)   FOR ALL ΔH >= 1!
 *
 *      Thus a lowland (`Z = zLow`) player can tuck `16px / 48px / 80px` behind the northern cliff while ALWAYS
 *      remaining separated from the southern lowland by at least `48px` (`3` sub-tiles) of solid rock!
 *
 * 2. ZERO-SHADER CONDITIONAL OCCLUSION CUTLINE (`walls` / `lips` vs. `upper_walls` / `tops`):
 *    Because a sprite with foot anchor `y_feet` extends strictly UPWARD on screen (`[y_feet - spriteH .. y_feet]`):
 *      - Any `Z = zLow` sprite behind the cliff has `sy_feet <= sy_pocket_max` and NEVER projects pixels into
 *        `sy > sy_pocket_max`. Routing all cliff sub-tiles inside `[sy_rim .. sy_pocket_max]` (and interior `grid_15`)
 *        into `upper_walls` (`+56`) or `tops` (`+60`) guarantees 100% behind-cliff body occlusion!
 *      - Any `Z = zLow` sprite in front of or alongside the cliff has `sy > sy_pocket_max`. Routing front/side
 *        sub-tiles with `sy > sy_pocket_max` (`wall_base_*`, lower `wall_mid_*`, non-pocket `grid_1/2/3` South Lips,
 *        and non-pocket `grid_10/5` Side Rims) into `walls` (`+10`) or `lips` (`+15`) guarantees zero head clipping
 *        in front AND zero quadruped tail guillotining along East/West cliff sides!
 *
 * 3. 16-BIT `NAV16` WORD LAYOUT (`Uint16Array[sy * subW + sx]`):
 *      Bits  3..0  : UPPER_Z       (0..15)
 *      Bits  7..4  : LOWER_Z       (0..15)
 *      Bit   8     : UPPER_BLOCKED (0|1)
 *      Bit   9     : LOWER_BLOCKED (0|1)
 *      Bits 12..10 : TRANS_TYPE    (0=None, 1=StairS, 2=StairE, 3=StairW, 5=LedgeS, 6=LedgeE, 7=LedgeW)
 *      Bit  13     : IN_SHADOW     (0|1)
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;

    const DEFAULT_NAV16 = Object.freeze({
        UPPER_Z_MASK: 0x000F,
        LOWER_Z_SHIFT: 4,
        LOWER_Z_MASK: 0x00F0,
        UPPER_BLOCKED_BIT: 1 << 8,
        LOWER_BLOCKED_BIT: 1 << 9,
        TRANS_SHIFT: 10,
        TRANS_MASK: 0x1C00,
        IN_SHADOW_BIT: 1 << 13,
        TRANS_NONE: 0,
        TRANS_STAIR_SOUTH: 1,
        TRANS_STAIR_EAST: 2,
        TRANS_STAIR_WEST: 3,
        TRANS_LEDGE_SOUTH: 5,
        TRANS_LEDGE_EAST: 6,
        TRANS_LEDGE_WEST: 7,
        FRONT_CUTLINE_SUB_ROWS: 3
    });

    function getNavSchema() {
        return (root.TileWeaver.constants && root.TileWeaver.constants.NAV16_SCHEMA) || DEFAULT_NAV16;
    }

    function getCliffTransitions() {
        if (root.TileWeaver.cliffTransitions) return root.TileWeaver.cliffTransitions;
        if (typeof require === 'function') {
            try {
                const path = require('path');
                const fs = require('fs');
                const localPath = path.join(__dirname, 'cliffTransitions.js');
                const repoPath = path.join(__dirname, '..', 'js', 'engine', 'cliffTransitions.js');
                if (fs.existsSync(localPath)) return require(localPath);
                if (fs.existsSync(repoPath)) return require(repoPath);
            } catch (_) {}
        }
        return null;
    }

    /**
     * Packs individual navigation fields into a 16-bit unsigned integer word.
     */
    function packNav16Word(upperZ, lowerZ, upperBlocked, lowerBlocked, transType, inShadow) {
        const NAV = getNavSchema();
        return (
            ((upperZ & 0x0F)) |
            (((lowerZ & 0x0F) << NAV.LOWER_Z_SHIFT)) |
            (upperBlocked ? NAV.UPPER_BLOCKED_BIT : 0) |
            (lowerBlocked ? NAV.LOWER_BLOCKED_BIT : 0) |
            (((transType & 0x07) << NAV.TRANS_SHIFT)) |
            (inShadow ? NAV.IN_SHADOW_BIT : 0)
        ) & 0xFFFF;
    }

    /**
     * Unpacks a 16-bit navigation word into human-readable fields (intended for debugging, tests & inspectors).
     */
    function unpackNav16Word(word) {
        const NAV = getNavSchema();
        const w = (word | 0) & 0xFFFF;
        return {
            upperZ: w & NAV.UPPER_Z_MASK,
            lowerZ: (w & NAV.LOWER_Z_MASK) >>> NAV.LOWER_Z_SHIFT,
            upperBlocked: Boolean(w & NAV.UPPER_BLOCKED_BIT),
            lowerBlocked: Boolean(w & NAV.LOWER_BLOCKED_BIT),
            transType: (w & NAV.TRANS_MASK) >>> NAV.TRANS_SHIFT,
            inShadow: Boolean(w & NAV.IN_SHADOW_BIT)
        };
    }

    // =========================================================================
    // SECTION 1: PER-LAYER POCKET & WALL SPAN GEOMETRY SOLVER
    // =========================================================================

    /**
     * Precomputes exact `16x16` sub-cell overhang pockets, solid cliff wall spans, base contact shadows,
     * and stair carve masks for a single `tilelayer`.
     *
     * @param {Object} layer - TileWeaver tilelayer
     * @param {number} mapW - Map width in base tiles
     * @param {number} mapH - Map height in base tiles
     * @param {number} unitH - Vertical wall height per elevation tier (`1..8`)
     * @returns {Object} TypedArray lookup tables over `subW x subH`
     */
    function analyzeLayerCliffSubGrid(layer, mapW, mapH, unitH) {
        const subW = mapW * 2;
        const subH = mapH * 2;
        const total = subW * subH;

        const activeMask     = new Uint8Array(total); // 1 if layer affects this sub-cell via elevation/walls/transitions
        const localPlateauZ  = new Uint8Array(total); // Local corner elevation z(vx, vy)
        const pocketUpperZ   = new Uint8Array(total); // > 0 when sub-cell is inside a walk-behind overhang pocket
        const pocketLowerZ   = new Uint8Array(total); // Lowland Z beneath overhang pocket
        const wallRockMask   = new Uint8Array(total); // 1 when solid vertical cliff wall or dy=0 rock base covers sub-cell
        const wallTopZ       = new Uint8Array(total); // Casting upper Z of vertical cliff wall covering sub-cell
        const wallFootZ      = new Uint8Array(total); // Lower landing Z at foot of rock wall
        const shadowMask     = new Uint8Array(total); // 1 when in base contact shadow or overhang shade
        const stairTreadMask = new Uint8Array(total); // 1 when carved by a walkable stair corridor

        const elev = layer && layer.elevationVertices;
        const transMod = getCliffTransitions();
        const transitions = (transMod && transMod.layerHasCliffTransitions(layer)) ? layer.cliffTransitions : [];

        // Track South Staircase `(col, lipRow)` pairs so Pass A suppresses solid wall extrusion there,
        // while Pass B STILL clamps northern overhang pockets at `sy <= 2 * lipRow - 1` so behind-cliff
        // entities never step onto `stair_s_top` (`lips` +15)!
        const carvedSouthStairLips = new Set();
        const carvedSouthStairRowsByCol = new Map();
        const stairFootprints = [];
        for (let ti = 0; ti < transitions.length; ti++) {
            const tr = transitions[ti];
            if (!tr || tr.kind !== 'stairs') continue;
            const fp = transMod.computeTransitionFootprint(tr, unitH, mapW, mapH);
            stairFootprints.push({ tr, fp });
            if (tr.dir === 'south') {
                carvedSouthStairLips.add(`${tr.col}:${tr.row}`);
                let arr = carvedSouthStairRowsByCol.get(tr.col);
                if (!arr) {
                    arr = [];
                    carvedSouthStairRowsByCol.set(tr.col, arr);
                }
                arr.push(tr.row | 0);
            }
            const x0 = Math.max(0, fp.treadMinSx);
            const x1 = Math.min(subW - 1, fp.treadMaxSx);
            const y0 = Math.max(0, fp.treadMinSy);
            const y1 = Math.min(subH - 1, fp.treadMaxSy);
            for (let sy = y0; sy <= y1; sy++) {
                const rowOff = sy * subW;
                for (let sx = x0; sx <= x1; sx++) {
                    stairTreadMask[rowOff + sx] = 1;
                    activeMask[rowOff + sx] = 1;
                }
            }
        }

        // Stamp East/West staircases' tapered southern stone side-walls (`row > tr.row`) into `wallRockMask`
        // AFTER all `stairTreadMask` corridors are populated so multi-row grand staircases never block adjacent treads!
        for (let ti = 0; ti < stairFootprints.length; ti++) {
            const { tr, fp } = stairFootprints[ti];
            if (tr.dir === 'east' || tr.dir === 'west') {
                const isWest = tr.dir === 'west';
                const dropSteps = fp.dropSteps;
                for (let k = 0; k < dropSteps; k++) {
                    const stepCol = isWest ? (tr.col - k) : (tr.col + k);
                    if (stepCol < 0 || stepCol >= mapW) continue;
                    const sxStart = k === 0 ? (isWest ? 2 * stepCol : 2 * stepCol + 1) : 2 * stepCol;
                    const sxEnd   = k === 0 ? sxStart : (2 * stepCol + 1);
                    const wallRows = dropSteps - k;
                    const syRockStart = 2 * (tr.row + 1);
                    const syRockEnd   = Math.min(subH - 1, 2 * (tr.row + wallRows));
                    for (let sy = syRockStart; sy <= syRockEnd; sy++) {
                        if (sy < 0) continue;
                        const rowOff = sy * subW;
                        for (let sx = sxStart; sx <= sxEnd; sx++) {
                            const idx = rowOff + sx;
                            if (stairTreadMask[idx]) continue;
                            wallRockMask[idx] = 1;
                            if (tr.upperZ > wallTopZ[idx]) wallTopZ[idx] = tr.upperZ;
                            wallFootZ[idx] = tr.lowerZ;
                            activeMask[idx] = 1;
                        }
                    }
                    const syShad = 2 * (tr.row + wallRows) + 1;
                    if (syShad >= 0 && syShad < subH) {
                        const rowOff = syShad * subW;
                        for (let sx = sxStart; sx <= sxEnd; sx++) {
                            shadowMask[rowOff + sx] = 1;
                            activeMask[rowOff + sx] = 1;
                        }
                    }
                }
            }
        }

        if (!Array.isArray(elev) || elev.length < mapH + 1) {
            return {
                subW, subH, activeMask, localPlateauZ, pocketUpperZ, pocketLowerZ,
                wallRockMask, wallTopZ, wallFootZ, shadowMask, stairTreadMask
            };
        }

        const dropsPerSx = new Array(subW);

        // Pass A: Populate `localPlateauZ`, `wallRockMask`, `wallTopZ`, `wallFootZ`, and `shadowMask` across ALL `sx`
        // first so Pass B can inspect horizontal neighbor sub-columns `sx - 1` and `sx + 1` for lateral side-wall sealing.
        for (let sx = 0; sx < subW; sx++) {
            const col = sx >> 1;
            const dx = sx & 1;
            const vx = col + dx;

            // 1. Populate local plateau surface elevation `z(vx, vy)` (`vy = row + dy`)
            for (let sy = 0; sy < subH; sy++) {
                const row = sy >> 1;
                const dy = sy & 1;
                const vy = row + dy;
                const z = (elev[vy] ? (elev[vy][vx] | 0) : 0) & 0xFF;
                if (z > 0) {
                    const idx = sy * subW + sx;
                    localPlateauZ[idx] = z;
                    activeMask[idx] = 1;
                }
            }

            // 2. Collect all Southern Cliff Wall Drops (`zTop > zBot` at `lipVy`) along `vx`
            // Each drop spans solid rock `sy = 2*lipVy + 1 .. 2*(lipVy + dropRows)` and shadow `2*(lipVy + dropRows) + 1`.
            const drops = [];
            dropsPerSx[sx] = drops;
            for (let lipVy = 0; lipVy < mapH; lipVy++) {
                const zTop = (elev[lipVy][vx] | 0) & 0xFF;
                const zBot = (elev[lipVy + 1][vx] | 0) & 0xFF;
                if (zTop <= zBot) continue;
                if (carvedSouthStairLips.has(`${col}:${lipVy}`)) continue;

                const dropRows = (zTop - zBot) * unitH;
                const syWallStart = 2 * lipVy + 1;
                const syWallEnd = 2 * (lipVy + dropRows);
                drops.push({ lipVy, zTop, zBot, dropRows, syWallStart, syWallEnd });

                const clampedEnd = Math.min(subH - 1, syWallEnd);
                for (let sy = syWallStart; sy <= clampedEnd; sy++) {
                    const idx = sy * subW + sx;
                    if (stairTreadMask[idx]) continue;
                    wallRockMask[idx] = 1;
                    if (zTop > wallTopZ[idx]) wallTopZ[idx] = zTop;
                    wallFootZ[idx] = zBot;
                    activeMask[idx] = 1;
                }

                const syShadow = syWallEnd + 1;
                if (syShadow >= 0 && syShadow < subH) {
                    const sIdx = syShadow * subW + sx;
                    shadowMask[sIdx] = 1;
                    activeMask[sIdx] = 1;
                }
            }
        }

        // Pass B: Solve Height-Scaled Northern Walk-Behind Overhang Pockets (`pocketSubRows = 2 * ΔH - 1`)
        // In 3/4 oblique projection (`y_screen = Y_3D - Z_3D`), an elevated plateau of height `ΔH` projects its
        // roof `2 * ΔH - 1` sub-rows northward over open `Z = zLow` ground before the physical 3D rock base begins.
        // Keeping East/West side-rim bevels (`grid_10` dx=1, `grid_5` dx=0) and stepped northern seams open across
        // `[syRim .. syEnd]` lets `Z = zLow` entities walk smoothly in and out from behind the cliff horizontally,
        // while `sy > syEnd` stays solid (`upperZ = zHigh, lowerZ = zHigh`) to block side entry onto the cliff!
        for (let sx = 0; sx < subW; sx++) {
            const col = sx >> 1;
            const dx = sx & 1;
            const vx = col + dx;
            const drops = dropsPerSx[sx];

            for (let vyNorth = 1; vyNorth <= mapH; vyNorth++) {
                const zLow = (elev[vyNorth - 1][vx] | 0) & 0xFF;
                const zHigh = (elev[vyNorth][vx] | 0) & 0xFF;
                if (zHigh <= zLow) continue;

                const syRim = 2 * vyNorth - 1; // `row = vyNorth - 1, dy = 1`
                if (syRim < 0 || syRim >= subH) continue;

                // Canyon Rock Guard: If a higher northern cliff's solid rock wall already covers `syRim`
                // (`lipVy < vyNorth` and `syWallEnd >= syRim`), there is no open ground behind this rim!
                let blockedByNorthCanyonWall = false;
                for (let di = 0; di < drops.length; di++) {
                    const d = drops[di];
                    if (d.lipVy < vyNorth && d.syWallEnd >= syRim && d.zTop > zLow) {
                        blockedByNorthCanyonWall = true;
                        break;
                    }
                }
                if (blockedByNorthCanyonWall) continue;

                const deltaH = (zHigh - zLow) * unitH;
                const pocketSubRows = Math.max(1, 2 * deltaH - 1); // 1 (16px) @ 1x, 3 (48px) @ 2x, 5 (80px) @ 3x

                // Find the nearest southern drop at or south of `vyNorth` to enforce the invariant `48px` (`3`-sub-row) rock barrier,
                // AND clamp before any carved South Staircase crest (`sy <= 2 * stairLipVy - 1`) on `col`!
                let maxAllowedPocketSy = subH - 1;
                for (let di = 0; di < drops.length; di++) {
                    const d = drops[di];
                    if (d.lipVy >= vyNorth) {
                        const cutlineLimit = d.syWallEnd - 3; // Leaves [syWallEnd-2, syWallEnd-1, syWallEnd] = 48px solid rock!
                        if (cutlineLimit < maxAllowedPocketSy) {
                            maxAllowedPocketSy = cutlineLimit;
                        }
                        break;
                    }
                }
                const colStairRows = carvedSouthStairRowsByCol.get(col);
                if (colStairRows) {
                    for (let si = 0; si < colStairRows.length; si++) {
                        const sLipVy = colStairRows[si];
                        if (sLipVy >= vyNorth) {
                            const stairCrestLimit = 2 * sLipVy - 1;
                            if (stairCrestLimit < maxAllowedPocketSy) {
                                maxAllowedPocketSy = stairCrestLimit;
                            }
                        }
                    }
                }

                const syEnd = Math.min(subH - 1, syRim + pocketSubRows - 1, maxAllowedPocketSy);
                for (let sy = syRim; sy <= syEnd; sy++) {
                    const idx = sy * subW + sx;
                    if (stairTreadMask[idx]) break;
                    pocketUpperZ[idx] = zHigh;
                    pocketLowerZ[idx] = zLow;
                    shadowMask[idx] = 1;
                    activeMask[idx] = 1;
                }
            }
        }

        return {
            subW,
            subH,
            activeMask,
            localPlateauZ,
            pocketUpperZ,
            pocketLowerZ,
            wallRockMask,
            wallTopZ,
            wallFootZ,
            shadowMask,
            stairTreadMask
        };
    }

    /**
     * Revision-keyed `WeakMap` cache of `analyzeLayerCliffSubGrid` results so 60 FPS viewport
     * Passability (`P`) sub-grid rendering allocates zero TypedArrays during mouse hover (`[Bug 6]`).
     * @type {WeakMap<Object, Object>}
     */
    const _layerSubGridCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;

    /**
     * Returns a cached `analyzeLayerCliffSubGrid` result when `elevationVerticesRevision`, `structureRevision`,
     * `mapW`, `mapH`, and `unitH` match, recomputing only when cliff geometry or map dimensions change.
     */
    function getCachedLayerCliffSubGrid(layer, mapW, mapH, unitH) {
        if (!layer || !_layerSubGridCache) {
            return analyzeLayerCliffSubGrid(layer, mapW, mapH, unitH);
        }
        const st = getState();
        const elevRev = (st && st.elevationVerticesRevision) || 0;
        const structRev = (st && st.structureRevision) || 0;
        const transLen = Array.isArray(layer.cliffTransitions) ? layer.cliffTransitions.length : 0;
        const hit = _layerSubGridCache.get(layer);
        if (hit &&
            hit.elevRev === elevRev &&
            hit.structRev === structRev &&
            hit.mapW === mapW &&
            hit.mapH === mapH &&
            hit.unitH === unitH &&
            hit.elevRef === layer.elevationVertices &&
            hit.transRef === layer.cliffTransitions &&
            hit.transLen === transLen) {
            return hit.analysis;
        }
        const analysis = analyzeLayerCliffSubGrid(layer, mapW, mapH, unitH);
        _layerSubGridCache.set(layer, {
            elevRev,
            structRev,
            mapW,
            mapH,
            unitH,
            elevRef: layer.elevationVertices,
            transRef: layer.cliffTransitions,
            transLen,
            analysis
        });
        return analysis;
    }

    // =========================================================================
    // SECTION 2: 48PX FRONT-CLEARANCE SUB-QUADRANT RENDER PASS CLASSIFIER
    // =========================================================================

    /**
     * Classifies a single `16x16` sub-quadrant `(dx, dy)` of a cliff overlay `ov` at `(col, row)` into
     * one of the interleaved 2.5D depth passes:
     * - `'walls'`       (`+10`, below `Z = lowerZ` entities)
     * - `'lips'`        (`+15`, below `Z = lowerZ` entities — prevents front head-clipping & side-tail guillotines)
     * - `'upper_walls'` (`+56`, above `Z = lowerZ` entities — occludes deep `80px` 3x pockets on thin ridges)
     * - `'tops'`        (`+60`, above `Z = lowerZ` entities — occludes `16px / 48px / 80px` behind-cliff pockets)
     * - `'tops_decor'`  (`+65`, elevated roads/water/props on plateaus, below `Z = upperZ` entities)
     *
     * @param {Object} ov - Cliff overlay descriptor from `resolveCliffOverlaysForCell`
     * @param {Object} layerAnalysis - Output of `analyzeLayerCliffSubGrid`
     * @param {number} col - Base cell column
     * @param {number} row - Base cell row
     * @param {0|1} dx - Sub-quadrant X (`0` = left 16px, `1` = right 16px)
     * @param {0|1} dy - Sub-quadrant Y (`0` = top 16px, `1` = bottom 16px)
     * @param {boolean} [isCanyonClamped=false] - True when background canyon wall is occluded by a lower foreground cliff
     * @returns {'walls'|'lips'|'upper_walls'|'tops'|'tops_decor'}
     */
    function classifyCliffOverlaySubPass(ov, layerAnalysis, col, row, dx, dy, isCanyonClamped = false) {
        if (!ov) return 'tops';
        if (ov.isElevatedGround || ov.cliffPass === 'tops_decor') return 'tops_decor';

        if (ov.isTransitionOverlay) {
            if (layerAnalysis) {
                const sx = (col << 1) + (dx & 1);
                const sy = (row << 1) + (dy & 1);
                const idx = sy * layerAnalysis.subW + sx;
                const inPocket = layerAnalysis.pocketUpperZ[idx] > 0;
                const targetUpperZ = ov.upperZ || ov.elevationZ || 1;
                if (ov.transitionKind === 'ledge') {
                    if (inPocket) return 'tops';
                    if (ov.transitionDir === 'west' && dx === 1 && sx + 1 < layerAnalysis.subW && layerAnalysis.pocketUpperZ[idx + 1] === targetUpperZ) {
                        return 'tops';
                    }
                    if (ov.transitionDir === 'east' && dx === 0 && sx > 0 && layerAnalysis.pocketUpperZ[idx - 1] === targetUpperZ) {
                        return 'tops';
                    }
                    return 'lips';
                }
                if (ov.slotKey === 'stair_e_top') {
                    const isTurfHalf = ov.flipH ? (dx === 1) : (dx === 0);
                    if (isTurfHalf) {
                        if (inPocket) return 'tops';
                        if (ov.flipH && sx + 1 < layerAnalysis.subW && layerAnalysis.pocketUpperZ[idx + 1] === targetUpperZ) return 'tops';
                        if (!ov.flipH && sx > 0 && layerAnalysis.pocketUpperZ[idx - 1] === targetUpperZ) return 'tops';
                    }
                }
            }
            if (ov.subPassHint) return ov.subPassHint;
        }

        // Preserve synthetic/custom overlays lacking `slotKey` (`Test 16` overflow compatibility)
        if (!ov.slotKey || !layerAnalysis) {
            return ov.cliffPass === 'walls' ? 'walls' : 'tops';
        }

        const sx = (col << 1) + (dx & 1);
        const sy = (row << 1) + (dy & 1);
        const idx = sy * layerAnalysis.subW + sx;
        const inPocket = layerAnalysis.pocketUpperZ[idx] > 0;

        // 1. Vertical Wall & Base Footing Overlays (`cliffPass === 'walls'`)
        if (ov.cliffPass === 'walls') {
            if (ov.isWallBase || isCanyonClamped) return 'walls';
            // If this upper `wall_mid_*` sub-cell sits inside an `80px` (`H >= 3`) thin-ridge overhang pocket,
            // route it to `'upper_walls'` (`+56`) so the behind-cliff entity is 100% occluded!
            if (inPocket && layerAnalysis.pocketUpperZ[idx] === (ov.topZ || ov.elevationZ)) {
                return 'upper_walls';
            }
            return 'walls';
        }

        // 2. Plateau Surface, Rims, Lips & Saddles (`cliffPass === 'tops'`)
        const key = ov.slotKey;

        // Pure interior & pure northern rims ALWAYS stay in `tops` (`+60`)
        if (key === 'grid_15' || key === 'var_top_1' ||
            key === 'grid_8'  || key === 'grid_12'  || key === 'grid_4' ||
            key === 'grid_13' || key === 'grid_14') {
            return 'tops';
        }

        // Diagonal Saddles (`grid_9 = [1,0,0,1]` & `grid_6 = [0,1,1,0]`):
        // North-rim corner half stays in `tops`; south-lip half routes to `tops` only if inside a thin-ridge pocket, else `lips`!
        if (key === 'grid_9') {
            if (dx === 1) return 'tops'; // BR is NW North-Rim corner
            return inPocket ? 'tops' : 'lips';
        }
        if (key === 'grid_6') {
            if (dx === 0) return 'tops'; // BL is NE North-Rim corner
            return inPocket ? 'tops' : 'lips';
        }

        // Pure East/West Side Rims (`grid_10`, `grid_5`), South Brow Lips (`grid_1`, `grid_2`, `grid_3`, `var_lip_1`),
        // and Inner South Cutouts (`grid_7`, `grid_11`):
        // - When `(sx, sy)` is inside a `16px / 48px / 80px` northern overhang pocket (`inPocket === true`), OR is the
        //   16px lateral side-rim bevel (`grid_10` dx=1 / `grid_5` dx=0) immediately sealing an active overhang pocket
        //   sub-cell (`idx + 1` / `idx - 1`), route to `'tops'` (`+60`) so 32px-wide behind-cliff sprites (including
        //   their 6px shoulder overhang beyond a 20px physics collider) are 100% occluded!
        // - Everywhere south of the pocket, route to `'lips'` (`+15`) so front sprites never clip their heads AND
        //   wide quadrupeds along East/West sides never get their tails guillotined!
        if (inPocket) {
            return 'tops';
        }
        if (key === 'grid_10' && dx === 1 && sx + 1 < layerAnalysis.subW && layerAnalysis.pocketUpperZ[idx + 1] === ov.elevationZ) {
            return 'tops';
        }
        if (key === 'grid_5' && dx === 0 && sx > 0 && layerAnalysis.pocketUpperZ[idx - 1] === ov.elevationZ) {
            return 'tops';
        }
        return 'lips';
    }

    /**
     * Resolves the exact depth-band tier `tierZ` (`>= 1`) for a classified `16x16` sub-quadrant `(dx, dy)`:
     * - On sheer multi-tier drops (`e.g. Z = 2 -> Z = 0`), front `'walls'` and front/side `'lips'` border
     *   `lowZ = 0` entities (`depth = 20..55`), so they MUST emit into `tierZ = lowZ + 1 = 1` (`depth = 10, 15`)
     *   rather than `tierZ = 2` (`depth = 110, 115`), preventing head decapitation & side-rim tail guillotines!
     * - Meanwhile `'upper_walls'`, `'tops'`, and `'tops_decor'` stay at the upper plateau tier `topZ` (`>= 2`)
     *   so behind-cliff pockets at both `Z = 0` and `Z = 1` remain 100% occluded underneath!
     */
    function resolveCliffSubPassTierZ(ov, passLabel, baseTierZ, layer, layerAnalysis, col, row, dx, dy, isCanyonClamped = false) {
        if (!ov) return Math.max(1, baseTierZ || 1);
        if (passLabel === 'tops' || passLabel === 'upper_walls' || passLabel === 'tops_decor') {
            if (ov.isTransitionOverlay && ov.upperZ) {
                return Math.max(baseTierZ, ov.upperZ);
            }
            return Math.max(1, baseTierZ || 1);
        }
        if (isCanyonClamped || ov.isTransitionOverlay) {
            return Math.max(1, baseTierZ || 1);
        }

        if (passLabel === 'walls') {
            if (typeof ov.footZ === 'number') {
                return Math.min(baseTierZ, Math.max(1, ov.footZ + 1));
            }
            if (layerAnalysis) {
                const sx = (col << 1) + (dx & 1);
                const sy = (row << 1) + (dy & 1);
                const idx = sy * layerAnalysis.subW + sx;
                if (layerAnalysis.wallRockMask[idx] || layerAnalysis.shadowMask[idx]) {
                    return Math.min(baseTierZ, Math.max(1, layerAnalysis.wallFootZ[idx] + 1));
                }
            }
            return Math.max(1, baseTierZ || 1);
        }

        if (passLabel === 'lips' && layer && Array.isArray(layer.elevationVertices)) {
            const elev = layer.elevationVertices;
            const r0 = elev[row];
            const r1 = elev[row + 1];
            if (r0 && r1) {
                const topZ = ov.elevationZ || baseTierZ;
                const zTL = (r0[col] | 0) & 0xFF;
                const zTR = (r0[col + 1] | 0) & 0xFF;
                const zBL = (r1[col] | 0) & 0xFF;
                const zBR = (r1[col + 1] | 0) & 0xFF;
                const cTop = dx === 0 ? zTL : zTR;
                const cBot = dx === 0 ? zBL : zBR;
                let adjLowZ = -1;
                if (cBot < topZ && cBot > adjLowZ) adjLowZ = cBot;
                if (cTop < topZ && cTop > adjLowZ) adjLowZ = cTop;
                if (adjLowZ < 0) {
                    if (zBL < topZ && zBL > adjLowZ) adjLowZ = zBL;
                    if (zBR < topZ && zBR > adjLowZ) adjLowZ = zBR;
                    if (zTL < topZ && zTL > adjLowZ) adjLowZ = zTL;
                    if (zTR < topZ && zTR > adjLowZ) adjLowZ = zTR;
                }
                if (adjLowZ >= 0) {
                    return Math.min(baseTierZ, Math.max(1, adjLowZ + 1));
                }
            }
        }
        return Math.max(1, baseTierZ || 1);
    }

    // =========================================================================
    // SECTION 3: FULL MULTI-LAYER `twCliffNav16` COMPILER & RLE16 CODEC
    // =========================================================================

    /**
     * Evaluates whether a base ground / static cell or Dual-Grid biome material blocks `Z = 0` movement.
     */
    function buildSurfaceObstacleMaskForLayer(layer, layerIdx, st, subW, subH, matByVertexVal, tsById, atById) {
        const mask = new Uint8Array(subW * subH);
        if (!layer || layer.visible === false || layer.type === 'objectgroup') return mask;

        const mapW = st.mapWidth || 0;
        const mapH = st.mapHeight || 0;
        const cliffElev = root.TileWeaver.cliffElevation;
        const hostsGround = cliffElev && typeof cliffElev.layerHostsGroundTerrain === 'function'
            ? cliffElev.layerHostsGroundTerrain(layer)
            : Boolean(layer.isDualGrid);
        const verts = layer.terrainVertices;

        const isMatBlocked = (mat) => {
            if (!mat || mat.isCliff || mat.isWallpaper) return false;
            if (mat.isWall) return true;
            const ai = mat.aiMaterial || '';
            if (ai === 'water_source' || ai === 'boulder' || ai === 'cliff_wall' || ai === 'tree') return true;
            const ts = mat.tilesetId ? tsById.get(mat.tilesetId) : null;
            if (ts && ts.tileProperties && typeof mat.tx === 'number' && typeof mat.ty === 'number') {
                const tp = ts.tileProperties[`${mat.tx}_${mat.ty}`] || ts.tileProperties[`tile_${mat.tx}_${mat.ty}`];
                if (tp && (tp.passable === 'solid' || tp.aiMaterial === 'water_source' || tp.aiMaterial === 'boulder')) {
                    return true;
                }
            }
            return false;
        };

        const isTileCellBlocked = (cell) => {
            if (!cell || cell.isOverlayOnly || cell.tx < 0 || cell.ty < 0) return false;
            if (cell.autotileId) {
                const at = atById.get(cell.autotileId);
                if (at && (at.isCliff || at.mode === 'cliff_6x5' || at.isWallpaper || at.mode === 'wallpaper')) return false;
                if (at && (at.isWall || at.mode === 'wall_9x3' || at.mode === 'wall')) return true;
            }
            const ts = cell.tilesetId ? tsById.get(cell.tilesetId) : (st.tilesets && st.tilesets[0]);
            if (!ts) return false;
            if (ts.isCollection && Array.isArray(ts.images) && cell.imageId) {
                const img = ts.images.find(im => im && im.id === cell.imageId);
                const ip = img && img.tileProperties;
                const ipCustom = (ip && ip.custom && typeof ip.custom === 'object') ? ip.custom : null;
                const effPassable = (ip && ip.passable) || (ipCustom && ipCustom.passable) || '';
                const effBlocked = Boolean((ip && ip.blocked === true) || (ipCustom && ipCustom.blocked === true));
                const effAi = (ip && ip.aiMaterial) || (ipCustom && ipCustom.aiMaterial) || '';
                if (effPassable === 'solid' || effBlocked || effAi === 'boulder' || effAi === 'tree') {
                    return true;
                }
                return false;
            }
            if (ts.tileProperties) {
                const tp = ts.tileProperties[`${cell.tx || 0}_${cell.ty || 0}`] || ts.tileProperties[`tile_${cell.tx || 0}_${cell.ty || 0}`];
                const tpCustom = (tp && tp.custom && typeof tp.custom === 'object') ? tp.custom : null;
                const effAi = (tp && tp.aiMaterial) || (tpCustom && tpCustom.aiMaterial) || '';
                if (tp && (tp.passable === 'solid' || effAi === 'water_source' || effAi === 'boulder' || effAi === 'tree' || effAi === 'cliff_wall')) {
                    return true;
                }
            }
            return false;
        };

        for (let r = 0; r < mapH; r++) {
            const rowData = layer.data && layer.data[r];
            for (let c = 0; c < mapW; c++) {
                const cell = rowData ? rowData[c] : null;
                const isStaticNonDual = Boolean(cell && !cell.isOverlayOnly && !cell.isDualGridComposite && !cell.autotileId);
                const staticBlocked = isTileCellBlocked(cell);

                for (let dy = 0; dy <= 1; dy++) {
                    for (let dx = 0; dx <= 1; dx++) {
                        let blocked = staticBlocked;
                        if (!blocked && !isStaticNonDual && hostsGround && Array.isArray(verts) && verts[r + dy]) {
                            const vVal = verts[r + dy][c + dx] || 0;
                            const mat = matByVertexVal.get(vVal);
                            if (isMatBlocked(mat)) blocked = true;
                        }
                        if (blocked) {
                            mask[((r << 1) + dy) * subW + ((c << 1) + dx)] = 1;
                        }
                    }
                }
            }
        }

        return mask;
    }

    /**
     * Compiles the complete `(2 * mapWidth) x (2 * mapHeight)` `16x16` sub-grid cliff navigation matrix
     * across all visible layers in `state.mapLayers` (`[P1-5]`), returning `{ width, height, subTileSize, data: Uint16Array }`.
     *
     * @param {Object} [options]
     * @param {Object} [options.stateOverride] - Optional state container override
     * @returns {{ width: number, height: number, subTileSize: number, data: Uint16Array }}
     */
    function compileMapCliffNav16(options = {}) {
        const st = options.stateOverride || getState();
        const NAV = getNavSchema();
        const mapW = Math.max(1, (st && st.mapWidth) || 30);
        const mapH = Math.max(1, (st && st.mapHeight) || 20);
        const tileSize = Math.max(16, (st && st.TILE_SIZE) || 32);
        const subTileSize = Math.floor(tileSize / 2);
        const unitH = Math.max(1, Math.min(8, (st && st.cliffBrushHeight) || 2));

        const subW = mapW * 2;
        const subH = mapH * 2;
        const total = subW * subH;

        const curUpperZ       = new Uint8Array(total);
        const curLowerZ       = new Uint8Array(total);
        const curUpperBlocked = new Uint8Array(total);
        const curLowerBlocked = new Uint8Array(total);
        const curTransType    = new Uint8Array(total);
        const curInShadow     = new Uint8Array(total);

        if (!st || !Array.isArray(st.mapLayers)) {
            return { width: subW, height: subH, subTileSize, data: new Uint16Array(total) };
        }

        const matByVertexVal = new Map();
        if (Array.isArray(st.materials)) {
            for (let i = 0; i < st.materials.length; i++) {
                const m = st.materials[i];
                if (m && typeof m.vertexVal === 'number') matByVertexVal.set(m.vertexVal, m);
            }
        }
        const tsById = new Map();
        if (Array.isArray(st.tilesets)) {
            for (let i = 0; i < st.tilesets.length; i++) {
                const t = st.tilesets[i];
                if (t && t.id) tsById.set(t.id, t);
            }
        }
        const atById = new Map();
        if (Array.isArray(st.autotiles)) {
            for (let i = 0; i < st.autotiles.length; i++) {
                const a = st.autotiles[i];
                if (a && a.id) atById.set(a.id, a);
            }
        }

        const cliffElev = root.TileWeaver.cliffElevation;
        const transMod = getCliffTransitions();

        // Composite visible tilelayers in bottom-to-top render order (`0 .. N - 1`)
        for (let lIdx = 0; lIdx < st.mapLayers.length; lIdx++) {
            const layer = st.mapLayers[lIdx];
            if (!layer || layer.visible === false || layer.type === 'objectgroup') continue;

            const surfaceObstacles = buildSurfaceObstacleMaskForLayer(layer, lIdx, st, subW, subH, matByVertexVal, tsById, atById);
            const hasElev = Boolean(cliffElev && typeof cliffElev.layerHasElevationData === 'function' && cliffElev.layerHasElevationData(layer));
            const hasTrans = Boolean(transMod && transMod.layerHasCliffTransitions(layer));

            const analysis = (hasElev || hasTrans) ? analyzeLayerCliffSubGrid(layer, mapW, mapH, unitH) : null;

            // 1. Apply flat ground/static obstacles where this layer has no cliff elevation override
            for (let idx = 0; idx < total; idx++) {
                if (surfaceObstacles[idx] && (!analysis || !analysis.activeMask[idx])) {
                    curUpperBlocked[idx] = 1;
                    if (curUpperZ[idx] === curLowerZ[idx]) {
                        curLowerBlocked[idx] = 1;
                    }
                }
            }

            if (!analysis) continue;

            const elev = layer.elevationVertices;
            const isFullPlateauCellAtTier = (subIdx, targetZ) => {
                if (!Array.isArray(elev)) return false;
                const sy = (subIdx / subW) | 0;
                const sx = subIdx - sy * subW;
                const r = sy >> 1;
                const c = sx >> 1;
                const r0 = elev[r];
                const r1 = elev[r + 1];
                if (!r0 || !r1) return false;
                return ((r0[c] | 0) & 0xFF) >= targetZ &&
                       ((r0[c + 1] | 0) & 0xFF) >= targetZ &&
                       ((r1[c] | 0) & 0xFF) >= targetZ &&
                       ((r1[c + 1] | 0) & 0xFF) >= targetZ;
            };

            // 2. Composite 2.5D Cliff Elevation, Rock Walls, Base Shadows & Height-Scaled Overhang Pockets
            for (let idx = 0; idx < total; idx++) {
                if (!analysis.activeMask[idx]) continue;

                if (analysis.shadowMask[idx]) {
                    curInShadow[idx] = 1;
                }

                const pUpZ = analysis.pocketUpperZ[idx];
                if (pUpZ > 0) {
                    // Height-Scaled Overhang Pocket (`16px` @ 1x, `48px` @ 2x, `80px` @ 3x)!
                    // Preserve underlying `lowerZ` biome walkability (`surfaceObstacles` / prior `curLowerBlocked`)
                    // so rivers or boulders behind a cliff STILL block lowland entities!
                    const pLowZ = analysis.pocketLowerZ[idx];
                    const fullTop = isFullPlateauCellAtTier(idx, pUpZ);
                    // Only treat `surfaceObstacles` on this same layer as `lowerZ` water/boulder when `(c,r)` is NOT
                    // an interior plateau (`fullTop`) whose `terrainVertices` represent an elevated pond on top!
                    const underlyingLowBlocked = (!fullTop && surfaceObstacles[idx]) ? 1 : curLowerBlocked[idx];
                    const onUpperPlateau = analysis.localPlateauZ[idx] >= pUpZ && !analysis.wallRockMask[idx];

                    curUpperZ[idx] = pUpZ;
                    curLowerZ[idx] = pLowZ;
                    curUpperBlocked[idx] = onUpperPlateau ? ((fullTop && surfaceObstacles[idx]) ? 1 : 0) : 1;
                    curLowerBlocked[idx] = underlyingLowBlocked ? 1 : 0;
                    curTransType[idx] = NAV.TRANS_NONE;
                    continue;
                }

                if (analysis.wallRockMask[idx]) {
                    // Solid Cliff Wall Shaft (`wall_mid_*`, South Lip `dy=1`, or `wall_base_*` `dy=0` rock foot)
                    const footZ = analysis.wallFootZ[idx];
                    if (footZ >= curUpperZ[idx]) {
                        curUpperZ[idx] = footZ;
                        curLowerZ[idx] = footZ;
                    }
                    curUpperBlocked[idx] = 1;
                    curLowerBlocked[idx] = 1;
                    curTransType[idx] = NAV.TRANS_NONE;
                    continue;
                }

                const platZ = analysis.localPlateauZ[idx];
                if (platZ > 0 && platZ >= curUpperZ[idx]) {
                    const fullTop = isFullPlateauCellAtTier(idx, platZ);
                    curUpperZ[idx] = platZ;
                    curLowerZ[idx] = platZ;
                    curUpperBlocked[idx] = (fullTop && surfaceObstacles[idx]) ? 1 : 0;
                    curLowerBlocked[idx] = curUpperBlocked[idx];
                    curTransType[idx] = NAV.TRANS_NONE;
                }
            }

            // 3. Stamp Multi-Face Stair Corridors, Tapered East/West Stone Side-Walls & Jump Ledges
            if (hasTrans) {
                const list = layer.cliffTransitions;
                for (let ti = 0; ti < list.length; ti++) {
                    const tr = list[ti];
                    if (!tr) continue;
                    const fp = transMod.computeTransitionFootprint(tr, unitH, mapW, mapH);

                    if (tr.kind === 'ledge') {
                        const x0 = Math.max(0, fp.treadMinSx);
                        const x1 = Math.min(subW - 1, fp.treadMaxSx);
                        const y0 = Math.max(0, fp.treadMinSy);
                        const y1 = Math.min(subH - 1, fp.treadMaxSy);
                        for (let sy = y0; sy <= y1; sy++) {
                            for (let sx = x0; sx <= x1; sx++) {
                                const idx = sy * subW + sx;
                                const preservePocket = (curUpperZ[idx] === tr.upperZ && curLowerZ[idx] < tr.upperZ);
                                curUpperZ[idx] = tr.upperZ;
                                if (!preservePocket) {
                                    curLowerZ[idx] = tr.upperZ;
                                    curLowerBlocked[idx] = 0;
                                }
                                curUpperBlocked[idx] = 0;
                                curTransType[idx] = fp.transCode;
                            }
                        }
                        continue;
                    }

                    // Walkable Dual-Z Staircase Tread Corridor
                    const x0 = Math.max(0, fp.treadMinSx);
                    const x1 = Math.min(subW - 1, fp.treadMaxSx);
                    const y0 = Math.max(0, fp.treadMinSy);
                    const y1 = Math.min(subH - 1, fp.treadMaxSy);
                    for (let sy = y0; sy <= y1; sy++) {
                        for (let sx = x0; sx <= x1; sx++) {
                            const idx = sy * subW + sx;
                            curUpperZ[idx] = tr.upperZ;
                            curLowerZ[idx] = tr.lowerZ;
                            curUpperBlocked[idx] = 0;
                            curLowerBlocked[idx] = 0;
                            curTransType[idx] = fp.transCode;
                        }
                    }

                    // Tapered Southern Stone Side-Walls under East & West Stairs (`UPPER_BLOCKED = 1` at `Z = lowerZ`)
                    if (tr.dir === 'east' || tr.dir === 'west') {
                        const isWest = tr.dir === 'west';
                        const dropSteps = fp.dropSteps;
                        for (let k = 0; k <= dropSteps; k++) {
                            const c = isWest ? (tr.col - k) : (tr.col + k);
                            if (c < 0 || c >= mapW) continue;

                            if (k === dropSteps) {
                                // Subtle contact shadow under the bottom-most landing step
                                const curbSx = isWest ? (2 * c + 1) : (2 * c);
                                const curbSy = 2 * (tr.row + 1);
                                if (curbSy < subH && curbSx >= 0 && curbSx < subW) {
                                    curInShadow[curbSy * subW + curbSx] = 1;
                                }
                                continue;
                            }

                            const sxList = (k === 0)
                                ? [isWest ? (2 * c) : (2 * c + 1)]
                                : [2 * c, 2 * c + 1];
                            const wallRows = dropSteps - k;
                            const syWallStart = 2 * (tr.row + 1);
                            const syWallEnd = 2 * (tr.row + wallRows);

                            for (let si = 0; si < sxList.length; si++) {
                                const sx = sxList[si];
                                if (sx < 0 || sx >= subW) continue;
                                const clampedEnd = Math.min(subH - 1, syWallEnd);
                                for (let sy = syWallStart; sy <= clampedEnd; sy++) {
                                    const idx = sy * subW + sx;
                                    if (curTransType[idx] !== NAV.TRANS_NONE) continue;
                                    // Do not overwrite a higher southern plateau if stairs abut a canyon corner
                                    if (curUpperZ[idx] <= tr.lowerZ) {
                                        curUpperZ[idx] = tr.lowerZ;
                                        curLowerZ[idx] = tr.lowerZ;
                                        curUpperBlocked[idx] = 1;
                                        curLowerBlocked[idx] = 1;
                                    }
                                }
                                const syShadow = syWallEnd + 1;
                                if (syShadow < subH) {
                                    curInShadow[syShadow * subW + sx] = 1;
                                }
                            }
                        }
                    }
                }
            }
        }

        // Pass 3.5: 2.5D Interior Wallpaper Facades (`Solid X`), Walkable Floor Shadows (`IN_SHADOW = 1`),
        // Open Doorway Thresholds (`Passable O`), & Walk-Under Archway Lintels (`Overhang *`) (`Red Team Pushback 4.1`)
        const wpMod = root.TileWeaver.wallpaperFacade;
        if (wpMod && typeof wpMod.mapHasAnyWallpapersOrPortals === 'function' && wpMod.mapHasAnyWallpapersOrPortals()) {
            for (let r = 0; r < mapH; r++) {
                for (let c = 0; c < mapW; c++) {
                    const wpPass = typeof wpMod.getDerivedWallpaperPassabilityAt === 'function'
                        ? wpMod.getDerivedWallpaperPassabilityAt(c, r)
                        : 0;
                    const inWpShadow = typeof wpMod.isCellInWallpaperFloorShadow === 'function'
                        ? wpMod.isCellInWallpaperFloorShadow(c, r)
                        : false;
                    if (wpPass === 0 && !inWpShadow) continue;

                    for (let dy = 0; dy <= 1; dy++) {
                        for (let dx = 0; dx <= 1; dx++) {
                            const idx = ((r << 1) + dy) * subW + ((c << 1) + dx);
                            if (inWpShadow) {
                                curInShadow[idx] = 1;
                            }
                            if (wpPass === 1) {
                                curUpperBlocked[idx] = 0;
                                if (curUpperZ[idx] === curLowerZ[idx]) {
                                    curLowerBlocked[idx] = 0;
                                }
                            } else if (wpPass === 2) {
                                curUpperBlocked[idx] = 1;
                                if (curUpperZ[idx] === curLowerZ[idx]) {
                                    curLowerBlocked[idx] = 1;
                                }
                            } else if (wpPass === 3) {
                                // Walk-under archway lintel: lower room floor `roomZ` stays passable beneath `roomZ + 1` arch top!
                                const roomZ = curLowerZ[idx];
                                curLowerZ[idx] = roomZ;
                                curLowerBlocked[idx] = 0;
                                curUpperZ[idx] = Math.min(15, Math.max(curUpperZ[idx], roomZ + 1));
                                curUpperBlocked[idx] = 1;
                                curInShadow[idx] = 1;
                            }
                        }
                    }
                }
            }
        }

        // Pass 4: Manual `state.passabilityGrid` Designer Overrides Always Win (`1 = O`, `2 = X`, `3 = *`)
        if (Array.isArray(st.passabilityGrid)) {
            for (let r = 0; r < mapH && r < st.passabilityGrid.length; r++) {
                const pRow = st.passabilityGrid[r];
                if (!Array.isArray(pRow)) continue;
                for (let c = 0; c < mapW && c < pRow.length; c++) {
                    const manual = pRow[c] | 0;
                    if (manual === 0) continue;
                    for (let dy = 0; dy <= 1; dy++) {
                        for (let dx = 0; dx <= 1; dx++) {
                            const idx = ((r << 1) + dy) * subW + ((c << 1) + dx);
                            if (manual === 1) {
                                curUpperBlocked[idx] = 0;
                                curLowerBlocked[idx] = 0;
                            } else if (manual === 2) {
                                curUpperBlocked[idx] = 1;
                                curLowerBlocked[idx] = 1;
                            } else if (manual === 3) {
                                curLowerBlocked[idx] = 0;
                                curInShadow[idx] = 1;
                                if (curUpperZ[idx] === curLowerZ[idx]) {
                                    if (curUpperZ[idx] > 0) {
                                        curLowerZ[idx] = curUpperZ[idx] - 1;
                                    } else {
                                        curUpperZ[idx] = 1;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        const out = new Uint16Array(total);
        for (let idx = 0; idx < total; idx++) {
            out[idx] = packNav16Word(
                curUpperZ[idx],
                curLowerZ[idx],
                curUpperBlocked[idx],
                curLowerBlocked[idx],
                curTransType[idx],
                curInShadow[idx]
            );
        }

        return {
            width: subW,
            height: subH,
            subTileSize,
            data: out
        };
    }

    /**
     * Compresses a `Uint16Array` navigation buffer into a compact flat RLE16 JSON object:
     * `{ version: 1, width, height, subTileSize, encoding: 'rle16', runs: [count0, word0, count1, word1, ...] }`.
     * Shrinks `240x240` (`230,400` sub-cells) from `~1.1 MB` to `< 10 KB`!
     */
    function encodeNav16RLE(navOrArr, width, height, subTileSize = 16) {
        const arr = (navOrArr && navOrArr.data) ? navOrArr.data : navOrArr;
        const w = (navOrArr && navOrArr.width) || width || 0;
        const h = (navOrArr && navOrArr.height) || height || 0;
        const stSize = (navOrArr && navOrArr.subTileSize) || subTileSize || 16;

        const runs = [];
        if (arr && arr.length > 0) {
            let curWord = arr[0] & 0xFFFF;
            let runLen = 1;
            for (let i = 1; i < arr.length; i++) {
                const nextWord = arr[i] & 0xFFFF;
                if (nextWord === curWord) {
                    runLen++;
                } else {
                    runs.push(runLen, curWord);
                    curWord = nextWord;
                    runLen = 1;
                }
            }
            runs.push(runLen, curWord);
        }

        return {
            version: 1,
            width: w,
            height: h,
            subTileSize: stSize,
            encoding: 'rle16',
            runs
        };
    }

    /**
     * Decodes an RLE16 payload object or JSON string back into `{ width, height, subTileSize, data: Uint16Array }`.
     */
    function decodeNav16RLE(payload) {
        if (!payload) return null;
        const obj = typeof payload === 'string' ? JSON.parse(payload) : payload;
        if (!obj || typeof obj.width !== 'number' || typeof obj.height !== 'number') return null;

        const total = Math.max(0, (obj.width | 0) * (obj.height | 0));
        const data = new Uint16Array(total);
        const runs = Array.isArray(obj.runs) ? obj.runs : [];
        let cursor = 0;
        for (let i = 0; i + 1 < runs.length && cursor < total; i += 2) {
            const count = Math.max(0, runs[i] | 0);
            const word = (runs[i + 1] | 0) & 0xFFFF;
            const end = Math.min(total, cursor + count);
            data.fill(word, cursor, end);
            cursor = end;
        }

        return {
            width: obj.width | 0,
            height: obj.height | 0,
            subTileSize: obj.subTileSize || 16,
            data
        };
    }

    /**
     * Resolves the elevation tier `Z` (`0..15`) at the aligned ground footpoint of a static `objectgroup`
     * object (`environment` trees, `items` pickups, `doors`, `buildings`) so plateau props never bury
     * underneath `__tw_z{z}_tops` (`[P0-3]`).
     *
     * @param {{ width: number, height: number, subTileSize: number, data: Uint16Array }} nav
     * @param {Object} obj - Tiled / TileWeaver object record
     * @returns {number} Inferred integer elevation tier `Z` (`0..15`)
     */
    function resolveInferredObjectElevationZ(nav, obj) {
        if (!nav || !nav.data || !obj) return 0;
        const NAV = getNavSchema();
        const stSize = Math.max(1, nav.subTileSize || 16);
        const w = obj.width || 0;
        const h = obj.height || 0;
        const isTileObj = Boolean(obj.gid || obj.tilesetId || obj.imageId);
        const align = String(obj.alignment || (isTileObj ? 'bottomleft' : 'topleft')).toLowerCase().replace(/[-_\s]/g, '');

        let footX = Number(obj.x) || 0;
        let footY = Number(obj.y) || 0;

        if (obj.point || (w === 0 && h === 0)) {
            // Exact point coordinate
        } else if (align === 'bottom' || align === 'bottomcenter') {
            footY -= 2;
        } else if (align === 'bottomleft') {
            footX += w * 0.5;
            footY -= 2;
        } else if (align === 'bottomright') {
            footX -= w * 0.5;
            footY -= 2;
        } else if (align === 'center' || align === 'middle') {
            footY += h * 0.5 - 2;
        } else {
            // 'topleft' (standard vector rectangle/ellipse/item box)
            footX += w * 0.5;
            footY += h - 2;
        }

        const sx = Math.max(0, Math.min(nav.width - 1, Math.floor(footX / stSize)));
        const sy = Math.max(0, Math.min(nav.height - 1, Math.floor(footY / stSize)));
        const word = nav.data[sy * nav.width + sx] || 0;
        const upperZ = word & NAV.UPPER_Z_MASK;
        const lowerZ = (word & NAV.LOWER_Z_MASK) >>> NAV.LOWER_Z_SHIFT;

        // If placed inside a walk-behind overhang pocket where the upper rim is blocked (`dy=1` of south lip),
        // prefer `upperZ` when the upper rim is walkable (`!upperBlocked`), else `lowerZ`.
        if (upperZ > lowerZ && (word & NAV.UPPER_BLOCKED_BIT)) {
            return lowerZ;
        }
        return upperZ;
    }

    const cliffNavCompilerApi = {
        packNav16Word,
        unpackNav16Word,
        analyzeLayerCliffSubGrid,
        getCachedLayerCliffSubGrid,
        classifyCliffOverlaySubPass,
        resolveCliffSubPassTierZ,
        compileMapCliffNav16,
        encodeNav16RLE,
        decodeNav16RLE,
        resolveInferredObjectElevationZ
    };

    root.TileWeaver.cliffNavCompiler = cliffNavCompilerApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = cliffNavCompilerApi;
    }
})();
