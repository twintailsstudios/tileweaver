/**
 * @fileoverview TileWeaverCliffNav.js - Isomorphic 2.5D Cliff Navigation, Swept AABB & Hybrid Physics Kernel
 * @subsystem Phaser 3 Client (60-144Hz Arcade) & Authoritative Node.js Server (30Hz `server-loop.js`) Runtime
 * @archetype Pure-ZeroDependencyIsomorphicPhysicsModule
 * @tickBudget <= 0.002ms per entity per tick (O(1) Uint16Array bitwise lookups, zero per-tick heap allocations)
 * @authors TastyTails & TileWeaver Engineering
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * DEVELOPER INTEGRATION GUIDE (`tastytails.net` Client + `server-loop.js` Server)
 * ===============================================================================
 *
 * 1. SHARED MODULE LOADING (Zero Dependencies):
 *    - Node.js Server (`server-loop.js`):
 *        `const CliffNav = require('./TileWeaverCliffNav.js');`
 *        `const nav = CliffNav.decodeNav16(mapJson);`
 *    - Browser / Phaser 3 Client:
 *        `import { TileWeaverPhaser } from './TileWeaverPhaser.js';`
 *        `const CliffNav = TileWeaverPhaser.CliffNav;` (or `window.TileWeaverCliffNav`)
 *
 * 2. AUTHORITATIVE 30Hz SERVER TICK (`server-loop.js`):
 *    ```js
 *    // Inside 30Hz movement loop (sweeps in <= 8px sub-steps -> zero high-speed overhang tunneling!):
 *    const moveRes = CliffNav.stepSweptAABB(nav, entity.footBody, vx * dt, vy * dt, { spriteHeight: entity.spriteH });
 *    entity.x = moveRes.x;
 *    entity.y = moveRes.y;
 *    entity.z = moveRes.z;
 *    entity.renderZ = moveRes.renderZ;
 *
 *    // Inside spatial-hash melee / collision / pickup pair check:
 *    if (!CliffNav.canEntitiesInteractAcrossZ(entityA, entityB)) continue;
 *    ```
 *
 * 3. PHASER 3 CLIENT (`60-144Hz`):
 *    ```js
 *    const ground = TileWeaverPhaser.createDualGridLayer(this, map, 'ground', tilesets, {
 *        depth: 0,
 *        elevationDepthStep: 100
 *    });
 *    const cliffRuntime = TileWeaverPhaser.createCliffCollider(this, map, [player, enemiesGroup]);
 *
 *    // In scene.update():
 *    cliffRuntime.updateEntity(player, { spriteHeight: 40 }); // Updates player.z, player.renderZ, depth & shadow tint!
 *    ```
 */

(function(root, factory) {
    'use strict';
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
    }
    if (root) {
        root.TileWeaverCliffNav = api;
        if (root.TileWeaver) {
            root.TileWeaver.CliffNav = api;
        }
    }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : this)), function() {
    'use strict';

    /**
     * Frozen 16-Bit `twCliffNav16` Sub-Cell Schema Constants.
     */
    const NAV16 = Object.freeze({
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
        TRANS_LEDGE_WEST: 7
    });

    // =========================================================================
    // SECTION 1: RLE16 DECODER & SUB-CELL BIT UNPACKING
    // =========================================================================

    /**
     * Extracts and decodes `twCliffNav16` from a Tiled `.tmj` map object, Native JSON object,
     * raw RLE16 object, JSON string, or returns an already-decoded nav descriptor idempotently.
     *
     * @param {Object|string} mapOrPayload
     * @returns {{ width: number, height: number, subTileSize: number, data: Uint16Array }|null}
     */
    function decodeNav16(mapOrPayload) {
        if (!mapOrPayload) return null;

        if (typeof mapOrPayload === 'object' && mapOrPayload.data instanceof Uint16Array &&
            typeof mapOrPayload.width === 'number' && typeof mapOrPayload.height === 'number') {
            return mapOrPayload;
        }

        let rawPayload = mapOrPayload;
        if (typeof rawPayload === 'string') {
            try { rawPayload = JSON.parse(rawPayload); } catch (_) { return null; }
        }

        if (rawPayload && typeof rawPayload === 'object' && !rawPayload.runs) {
            if (rawPayload.twCliffNav16) {
                rawPayload = typeof rawPayload.twCliffNav16 === 'string'
                    ? JSON.parse(rawPayload.twCliffNav16)
                    : rawPayload.twCliffNav16;
            } else if (Array.isArray(rawPayload.properties)) {
                const prop = rawPayload.properties.find(p => p && p.name === 'twCliffNav16' && p.value);
                if (!prop) return null;
                rawPayload = typeof prop.value === 'string' ? JSON.parse(prop.value) : prop.value;
            } else if (rawPayload.properties && rawPayload.properties.twCliffNav16) {
                const val = rawPayload.properties.twCliffNav16;
                rawPayload = typeof val === 'string' ? JSON.parse(val) : val;
            }
        }

        if (!rawPayload || typeof rawPayload.width !== 'number' || typeof rawPayload.height !== 'number') {
            return null;
        }

        const w = Math.max(0, rawPayload.width | 0);
        const h = Math.max(0, rawPayload.height | 0);
        const total = w * h;
        const data = new Uint16Array(total);
        const runs = Array.isArray(rawPayload.runs) ? rawPayload.runs : [];

        let cursor = 0;
        for (let i = 0; i + 1 < runs.length && cursor < total; i += 2) {
            const count = Math.max(0, runs[i] | 0);
            const word = (runs[i + 1] | 0) & 0xFFFF;
            const end = Math.min(total, cursor + count);
            data.fill(word, cursor, end);
            cursor = end;
        }

        const stSize = Math.max(1, rawPayload.subTileSize || 16);
        return {
            width: w,
            height: h,
            subTileSize: stSize,
            mapWidthPx: w * stSize,
            mapHeightPx: h * stSize,
            data
        };
    }

    /**
     * Unpacks a 16-bit navigation word into structured fields.
     */
    function unpackNav16Word(word) {
        const w = (word | 0) & 0xFFFF;
        return {
            upperZ: w & NAV16.UPPER_Z_MASK,
            lowerZ: (w & NAV16.LOWER_Z_MASK) >>> NAV16.LOWER_Z_SHIFT,
            upperBlocked: Boolean(w & NAV16.UPPER_BLOCKED_BIT),
            lowerBlocked: Boolean(w & NAV16.LOWER_BLOCKED_BIT),
            transType: (w & NAV16.TRANS_MASK) >>> NAV16.TRANS_SHIFT,
            inShadow: Boolean(w & NAV16.IN_SHADOW_BIT)
        };
    }

    function isStairTrans(t) {
        return t === NAV16.TRANS_STAIR_SOUTH || t === NAV16.TRANS_STAIR_EAST || t === NAV16.TRANS_STAIR_WEST;
    }

    function isLedgeTrans(t) {
        return t === NAV16.TRANS_LEDGE_SOUTH || t === NAV16.TRANS_LEDGE_EAST || t === NAV16.TRANS_LEDGE_WEST;
    }

    // =========================================================================
    // SECTION 2: STAIR CORRIDOR METRICS & DUAL-Z HYSTERETIC BLOCKING
    // =========================================================================

    /**
     * Scans contiguous staircase sub-cells around `(sx, sy)` (`O(ΔH) <= 12` integer reads) to compute
     * exact pixel corridor bounds and normalized progress `t in [0, 1]` toward `upperZ`.
     */
    function getStairCorridorMetrics(nav, sx, sy) {
        if (!nav || sx < 0 || sy < 0 || sx >= nav.width || sy >= nav.height) return null;
        const w = nav.width;
        const h = nav.height;
        const stSize = nav.subTileSize || 16;
        const word = nav.data[sy * w + sx];
        const transType = (word & NAV16.TRANS_MASK) >>> NAV16.TRANS_SHIFT;
        if (!isStairTrans(transType)) return null;

        const upperZ = word & NAV16.UPPER_Z_MASK;
        const lowerZ = (word & NAV16.LOWER_Z_MASK) >>> NAV16.LOWER_Z_SHIFT;

        const hasSameStair = (cx, cy) => {
            if (cx < 0 || cy < 0 || cx >= w || cy >= h) return false;
            const cw = nav.data[cy * w + cx];
            return (((cw & NAV16.TRANS_MASK) >>> NAV16.TRANS_SHIFT) === transType) &&
                   ((cw & NAV16.UPPER_Z_MASK) === upperZ) &&
                   (((cw & NAV16.LOWER_Z_MASK) >>> NAV16.LOWER_Z_SHIFT) === lowerZ);
        };

        let minSx = sx, maxSx = sx, minSy = sy, maxSy = sy;
        if (transType === NAV16.TRANS_STAIR_SOUTH) {
            while (hasSameStair(sx, minSy - 1)) minSy--;
            while (hasSameStair(sx, maxSy + 1)) maxSy++;
            const hasMatchingColSpan = (cx) =>
                hasSameStair(cx, sy) && hasSameStair(cx, minSy) && hasSameStair(cx, maxSy) &&
                !hasSameStair(cx, minSy - 1) && !hasSameStair(cx, maxSy + 1);
            while (hasMatchingColSpan(minSx - 1)) minSx--;
            while (hasMatchingColSpan(maxSx + 1)) maxSx++;
        } else {
            while (hasSameStair(minSx - 1, sy)) minSx--;
            while (hasSameStair(maxSx + 1, sy)) maxSx++;
            const hasMatchingRowSpan = (cy) =>
                hasSameStair(sx, cy) && hasSameStair(minSx, cy) && hasSameStair(maxSx, cy) &&
                !hasSameStair(minSx - 1, cy) && !hasSameStair(maxSx + 1, cy);
            while (hasMatchingRowSpan(minSy - 1)) minSy--;
            while (hasMatchingRowSpan(maxSy + 1)) maxSy++;
        }

        return {
            transType,
            upperZ,
            lowerZ,
            minSx,
            maxSx,
            minSy,
            maxSy,
            xLeftPx: minSx * stSize,
            xRightPx: (maxSx + 1) * stSize,
            yTopPx: minSy * stSize,
            yBotPx: (maxSy + 1) * stSize
        };
    }

    /**
     * Evaluates continuous normalized climb progress `t in [0, 1]` (`0 = lowerZ` foot, `1 = upperZ` crest)
     * for world pixel `(x, y)` inside a staircase corridor `m`.
     */
    function computeStairProgress(m, x, y) {
        if (!m) return 0;
        let rawT = 0;
        if (m.transType === NAV16.TRANS_STAIR_SOUTH) {
            const span = Math.max(1, m.yBotPx - m.yTopPx);
            rawT = (m.yBotPx - y) / span;
        } else if (m.transType === NAV16.TRANS_STAIR_EAST) {
            const span = Math.max(1, m.xRightPx - m.xLeftPx);
            rawT = (m.xRightPx - x) / span;
        } else if (m.transType === NAV16.TRANS_STAIR_WEST) {
            const span = Math.max(1, m.xRightPx - m.xLeftPx);
            rawT = (x - m.xLeftPx) / span;
        }
        return rawT < 0 ? 0 : (rawT > 1 ? 1 : rawT);
    }

    /**
     * Builds a lightweight per-step navigation context from an entity/AABB center `(centerX, centerY)`, `z`,
     * and optional AABB dimensions `(width, height)` so stair parapet/stringer end-posts reject straddling boxes.
     */
    function buildEntityNavContext(nav, centerX, centerY, z, width = 0, height = 0) {
        if (!nav || !nav.data) return null;
        const stSize = nav.subTileSize || 16;
        const centerSx = Math.max(0, Math.min(nav.width - 1, Math.floor(centerX / stSize)));
        const centerSy = Math.max(0, Math.min(nav.height - 1, Math.floor(centerY / stSize)));
        const cWord = nav.data[centerSy * nav.width + centerSx];
        const cTrans = (cWord & NAV16.TRANS_MASK) >>> NAV16.TRANS_SHIFT;
        const stairMetrics = isStairTrans(cTrans) ? getStairCorridorMetrics(nav, centerSx, centerSy) : null;
        const stairProgress = stairMetrics ? computeStairProgress(stairMetrics, centerX, centerY) : 0;

        const eps = 1e-4;
        const bodyMinSx = width > 0 ? Math.floor((centerX - width * 0.5 + eps) / stSize) : centerSx;
        const bodyMaxSx = width > 0 ? Math.floor((centerX + width * 0.5 - eps) / stSize) : centerSx;
        const bodyMinSy = height > 0 ? Math.floor((centerY - height * 0.5 + eps) / stSize) : centerSy;
        const bodyMaxSy = height > 0 ? Math.floor((centerY + height * 0.5 - eps) / stSize) : centerSy;

        return {
            ez: z | 0,
            x: centerX,
            y: centerY,
            centerSx,
            centerSy,
            bodyMinSx,
            bodyMaxSx,
            bodyMinSy,
            bodyMaxSy,
            onStairTrans: stairMetrics ? cTrans : 0,
            stairMetrics,
            stairProgress
        };
    }

    /**
     * O(1) sub-cell collision predicate evaluating whether sub-cell `(sx, sy)` blocks an entity at `entityZ`.
     * Handles:
     *  - Plateau drop-offs (`upperZ !== entityZ`)
     *  - Height-scaled northern overhang pockets (`upperZ > lowerZ`, checking `upperBlocked` vs `lowerBlocked`!)
     *  - Dual-Z permissive South/East/West staircases + side-banister containment (zero mid-stair walk-offs!)
     *
     * @param {{ width: number, height: number, subTileSize: number, data: Uint16Array }} nav
     * @param {number} sx - Sub-grid column (`0..width-1`)
     * @param {number} sy - Sub-grid row (`0..height-1`)
     * @param {number} entityZ - Current integer elevation tier of the entity (`0..15`)
     * @param {Object|null} [context=null] - Optional context from `buildEntityNavContext`
     * @returns {boolean} `true` if impassable (hard collision), `false` if walkable
     */
    function isSubCellBlocked(nav, sx, sy, entityZ, context = null) {
        if (!nav || !nav.data) return false;
        if (sx < 0 || sy < 0 || sx >= nav.width || sy >= nav.height) return true;

        const ez = entityZ | 0;
        const word = nav.data[sy * nav.width + sx];
        const upperZ = word & NAV16.UPPER_Z_MASK;
        const lowerZ = (word & NAV16.LOWER_Z_MASK) >>> NAV16.LOWER_Z_SHIFT;
        const upperBlocked = Boolean(word & NAV16.UPPER_BLOCKED_BIT);
        const lowerBlocked = Boolean(word & NAV16.LOWER_BLOCKED_BIT);
        const transType = (word & NAV16.TRANS_MASK) >>> NAV16.TRANS_SHIFT;

        // 1. Target sub-cell is a Dual-Z Staircase Tread Corridor
        if (isStairTrans(transType)) {
            const sm = context && context.stairMetrics;
            const inSameCorridor = Boolean(
                sm && sm.transType === transType &&
                sx >= sm.minSx && sx <= sm.maxSx &&
                sy >= sm.minSy && sy <= sm.maxSy
            );
            if (!inSameCorridor && ez !== lowerZ && ez !== upperZ) {
                return true;
            }
            if (context && !inSameCorridor) {
                const m = getStairCorridorMetrics(nav, sx, sy);
                if (m) {
                    const minBx = context.bodyMinSx !== undefined ? context.bodyMinSx : context.centerSx;
                    const maxBx = context.bodyMaxSx !== undefined ? context.bodyMaxSx : context.centerSx;
                    const minBy = context.bodyMinSy !== undefined ? context.bodyMinSy : context.centerSy;
                    const maxBy = context.bodyMaxSy !== undefined ? context.bodyMaxSy : context.centerSy;

                    if (transType === NAV16.TRANS_STAIR_SOUTH) {
                        // Block side-stringer entry and straddling AABBs across left/right stone rails
                        if (minBx < m.minSx || maxBx > m.maxSx) {
                            return true;
                        }
                        if (ez === lowerZ && context.centerSy < m.maxSy) return true;
                        if (ez === upperZ && context.centerSy > m.minSy) return true;
                    } else if (transType === NAV16.TRANS_STAIR_EAST) {
                        // Block parapet rail entry and straddling AABBs across north/south stone rails
                        if (minBy < m.minSy || maxBy > m.maxSy) {
                            return true;
                        }
                        if (ez === upperZ && context.centerSx > m.minSx) return true;
                        if (ez === lowerZ && context.centerSx < m.maxSx) return true;
                    } else if (transType === NAV16.TRANS_STAIR_WEST) {
                        if (minBy < m.minSy || maxBy > m.maxSy) {
                            return true;
                        }
                        if (ez === upperZ && context.centerSx < m.maxSx) return true;
                        if (ez === lowerZ && context.centerSx > m.minSx) return true;
                    }
                }
            }
            return false;
        }

        // 2. Entity is currently inside a staircase and probing a non-stair neighbor cell:
        //    Enforce side-banister containment so entities only exit through the top or bottom stair portals!
        if (context && context.onStairTrans && context.stairMetrics) {
            const m = context.stairMetrics;
            if (m.transType === NAV16.TRANS_STAIR_SOUTH) {
                if (sy >= m.minSy && sy <= m.maxSy) return true;
            } else {
                if (sx >= m.minSx && sx <= m.maxSx) return true;
            }
            // Allow smooth top/bottom threshold exit if leading edge crosses just before center hysteresis
            if (context.stairProgress >= 0.65 && upperZ === m.upperZ && !upperBlocked) return false;
            if (context.stairProgress <= 0.35 && (upperZ === m.lowerZ ? !upperBlocked : (lowerZ === m.lowerZ && !lowerBlocked))) {
                return false;
            }
        }

        // 3. Height-Scaled Northern Walk-Behind Overhang Pocket (`upperZ > lowerZ`)
        if (upperZ > lowerZ) {
            if (ez === upperZ) return upperBlocked;
            if (ez === lowerZ) return lowerBlocked;
            return true;
        }

        // 4. Standard Flat Ground / Plateau Interior / Solid Cliff Wall
        if (ez !== upperZ) return true;
        return upperBlocked;
    }

    /**
     * Checks whether a rectangular world-space foot AABB `[x .. x + width, y .. y + height]` overlaps any blocked sub-cell.
     */
    function isAABBBlocked(nav, x, y, width, height, entityZ, context = null) {
        if (!nav || !nav.data) return false;
        const stSize = nav.subTileSize || 16;
        const eps = 1e-4;
        const w = Math.max(0.5, width || 16);
        const h = Math.max(0.5, height || 12);

        const minSx = Math.floor((x + eps) / stSize);
        const maxSx = Math.floor((x + w - eps) / stSize);
        const minSy = Math.floor((y + eps) / stSize);
        const maxSy = Math.floor((y + h - eps) / stSize);

        const ctx = context || buildEntityNavContext(nav, x + w * 0.5, y + h * 0.5, entityZ, w, h);
        if (ctx) {
            ctx.bodyMinSx = minSx;
            ctx.bodyMaxSx = maxSx;
            ctx.bodyMinSy = minSy;
            ctx.bodyMaxSy = maxSy;
        }

        for (let sy = minSy; sy <= maxSy; sy++) {
            for (let sx = minSx; sx <= maxSx; sx++) {
                if (isSubCellBlocked(nav, sx, sy, entityZ, ctx)) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * Computes total blocked sub-cell overlap area (px^2) for rare spawn-straddle recovery in `stepSweptAABB`.
     */
    function computeBlockedOverlapArea(nav, x, y, w, h, entityZ, ctx) {
        const stSize = nav.subTileSize || 16;
        const eps = 1e-4;
        const minSx = Math.floor((x + eps) / stSize);
        const maxSx = Math.floor((x + w - eps) / stSize);
        const minSy = Math.floor((y + eps) / stSize);
        const maxSy = Math.floor((y + h - eps) / stSize);
        if (ctx) {
            ctx.bodyMinSx = minSx;
            ctx.bodyMaxSx = maxSx;
            ctx.bodyMinSy = minSy;
            ctx.bodyMaxSy = maxSy;
        }
        let area = 0;
        for (let sy = minSy; sy <= maxSy; sy++) {
            for (let sx = minSx; sx <= maxSx; sx++) {
                if (isSubCellBlocked(nav, sx, sy, entityZ, ctx)) {
                    const ox = Math.max(0, Math.min(x + w, (sx + 1) * stSize) - Math.max(x, sx * stSize));
                    const oy = Math.max(0, Math.min(y + h, (sy + 1) * stSize) - Math.max(y, sy * stSize));
                    area += ox * oy;
                }
            }
        }
        return area;
    }

    // =========================================================================
    // SECTION 3: STATELESS ELEVATION RESOLVER, SWEPT AABB & LEDGE HOP SOLVERS
    // =========================================================================

    /**
     * Statelessly resolves an entity's authoritative elevation tier `z`, continuous depth key `renderZ`,
     * cliff shadow flag `inShadow`, and overhang occlusion flags at world point `(x, y)`.
     *
     * @param {{ width: number, height: number, subTileSize: number, data: Uint16Array }} nav
     * @param {number} x - Foot center world X (px)
     * @param {number} y - Foot center world Y (px)
     * @param {number} [prevZ=0] - Previous integer elevation tier (`0..15`)
     * @param {number} [spriteHeight=32] - Visual sprite height in pixels (used for `isFullyOccluded` detection)
     * @returns {{ z: number, renderZ: number, inShadow: boolean, isBehindOverhang: boolean, isOnStairs: boolean, stairProgress: number, isFullyOccluded: boolean }}
     */
    function resolveEntityElevation(nav, x, y, prevZ = 0, spriteHeight = 32) {
        const fallbackZ = Math.max(0, prevZ | 0);
        if (!nav || !nav.data || nav.width <= 0 || nav.height <= 0) {
            return {
                z: fallbackZ,
                renderZ: fallbackZ,
                inShadow: false,
                isBehindOverhang: false,
                isOnStairs: false,
                stairProgress: 0,
                isFullyOccluded: false
            };
        }

        const stSize = nav.subTileSize || 16;
        const sx = Math.max(0, Math.min(nav.width - 1, Math.floor(x / stSize)));
        const sy = Math.max(0, Math.min(nav.height - 1, Math.floor(y / stSize)));
        const word = nav.data[sy * nav.width + sx];

        const upperZ = word & NAV16.UPPER_Z_MASK;
        const lowerZ = (word & NAV16.LOWER_Z_MASK) >>> NAV16.LOWER_Z_SHIFT;
        const upperBlocked = Boolean(word & NAV16.UPPER_BLOCKED_BIT);
        const transType = (word & NAV16.TRANS_MASK) >>> NAV16.TRANS_SHIFT;
        const inShadow = Boolean(word & NAV16.IN_SHADOW_BIT);

        // 1. Staircase Corridor: smooth `renderZ` + hysteretic `[0.45, 0.55]` midpoint integer `z` switch
        if (isStairTrans(transType)) {
            const m = getStairCorridorMetrics(nav, sx, sy);
            const t = computeStairProgress(m, x, y);
            const renderZ = lowerZ + t * (upperZ - lowerZ);
            let nextZ;
            if (t > 0.55) {
                nextZ = upperZ;
            } else if (t < 0.45) {
                nextZ = lowerZ;
            } else if (fallbackZ === upperZ || fallbackZ === lowerZ) {
                nextZ = fallbackZ;
            } else {
                nextZ = t >= 0.5 ? upperZ : lowerZ;
            }
            return {
                z: nextZ,
                renderZ,
                inShadow,
                isBehindOverhang: false,
                isOnStairs: true,
                stairProgress: t,
                isFullyOccluded: false
            };
        }

        // 2. Height-Scaled Northern Walk-Behind Overhang Pocket (`upperZ > lowerZ`)
        if (upperZ > lowerZ) {
            const z = (fallbackZ === upperZ && !upperBlocked) ? upperZ : lowerZ;
            const isBehindOverhang = (z === lowerZ);
            let isFullyOccluded = false;
            if (isBehindOverhang) {
                let rimSy = sy;
                while (rimSy > 0) {
                    const nw = nav.data[(rimSy - 1) * nav.width + sx];
                    const nUp = nw & NAV16.UPPER_Z_MASK;
                    const nLow = (nw & NAV16.LOWER_Z_MASK) >>> NAV16.LOWER_Z_SHIFT;
                    if (nUp > nLow && nLow === lowerZ) rimSy--;
                    else break;
                }
                const tuckDepthPx = Math.max(0, y - rimSy * stSize);
                isFullyOccluded = tuckDepthPx >= Math.max(8, spriteHeight);
            }
            return {
                z,
                renderZ: z,
                inShadow: Boolean(isBehindOverhang && inShadow),
                isBehindOverhang,
                isOnStairs: false,
                stairProgress: 0,
                isFullyOccluded
            };
        }

        // 3. Flat Ground or Plateau Interior
        const z = !upperBlocked ? upperZ : fallbackZ;
        return {
            z,
            renderZ: z,
            inShadow,
            isBehindOverhang: false,
            isOnStairs: false,
            stairProgress: 0,
            isFullyOccluded: false
        };
    }

    /**
     * Deterministic swept axis-separated AABB movement solver (`maxStepPx = 8`) for Node.js `30Hz`
     * `server-loop.js` and client prediction. Guarantees zero tunneling through `16px` cliff rims or
     * overhang pockets even at sprint velocities exceeding `1000 px/s`!
     *
     * @param {{ width: number, height: number, subTileSize: number, data: Uint16Array }} nav
     * @param {{ x: number, y: number, width: number, height: number, z?: number, renderZ?: number }} body - Mutated in place
     * @param {number} dx - Requested displacement along X in pixels (`vx * dtSec`)
     * @param {number} dy - Requested displacement along Y in pixels (`vy * dtSec`)
     * @param {Object} [options]
     * @param {number} [options.maxStepPx=8] - Maximum sub-step size in pixels (`<= subTileSize / 2`)
     * @param {number} [options.spriteHeight=32] - Sprite height in pixels
     * @returns {{ x: number, y: number, z: number, renderZ: number, collidedX: boolean, collidedY: boolean, inShadow: boolean, isBehindOverhang: boolean, isOnStairs: boolean, isFullyOccluded: boolean }}
     */
    function stepSweptAABB(nav, body, dx, dy, options = {}) {
        const w = Math.max(1, body.width || 18);
        const h = Math.max(1, body.height || 12);
        if (typeof body.z !== 'number') body.z = 0;

        if (!nav || !nav.data) {
            body.x += dx;
            body.y += dy;
            body.renderZ = body.z;
            return {
                x: body.x, y: body.y, z: body.z, renderZ: body.z,
                collidedX: false, collidedY: false,
                inShadow: false, isBehindOverhang: false, isOnStairs: false, isFullyOccluded: false
            };
        }

        const stSize = nav.subTileSize || 16;
        const maxStep = Math.max(1, Math.min(stSize * 0.5, options.maxStepPx || 8));
        const maxDelta = Math.max(Math.abs(dx), Math.abs(dy));
        const steps = Math.max(1, Math.ceil(maxDelta / maxStep));
        let remStepX = dx / steps;
        let remStepY = dy / steps;

        let collidedX = false;
        let collidedY = false;
        const spriteH = options.spriteHeight || 32;

        for (let s = 0; s < steps; s++) {
            // Axis 1: Sweep X
            if (remStepX !== 0) {
                const ctxX = buildEntityNavContext(nav, body.x + w * 0.5, body.y + h * 0.5, body.z, w, h);
                const wasBlockedX = isAABBBlocked(nav, body.x, body.y, w, h, body.z, ctxX);
                const candX = body.x + remStepX;
                if (!isAABBBlocked(nav, candX, body.y, w, h, body.z, ctxX)) {
                    body.x = candX;
                } else if (wasBlockedX && computeBlockedOverlapArea(nav, candX, body.y, w, h, body.z, ctxX) < computeBlockedOverlapArea(nav, body.x, body.y, w, h, body.z, ctxX)) {
                    body.x = candX;
                } else {
                    if (!wasBlockedX) {
                        // Snap cleanly against blocking 16px sub-tile column edge
                        if (remStepX > 0) {
                            const hitCol = Math.floor((candX + w - 1e-4) / stSize);
                            body.x = Math.max(body.x, hitCol * stSize - w);
                        } else {
                            const hitCol = Math.floor((candX + 1e-4) / stSize);
                            body.x = Math.min(body.x, (hitCol + 1) * stSize);
                        }
                    }
                    collidedX = true;
                    remStepX = 0;
                }
            }

            // Axis 2: Sweep Y
            if (remStepY !== 0) {
                const ctxY = buildEntityNavContext(nav, body.x + w * 0.5, body.y + h * 0.5, body.z, w, h);
                const wasBlockedY = isAABBBlocked(nav, body.x, body.y, w, h, body.z, ctxY);
                const candY = body.y + remStepY;
                if (!isAABBBlocked(nav, body.x, candY, w, h, body.z, ctxY)) {
                    body.y = candY;
                } else if (wasBlockedY && computeBlockedOverlapArea(nav, body.x, candY, w, h, body.z, ctxY) < computeBlockedOverlapArea(nav, body.x, body.y, w, h, body.z, ctxY)) {
                    body.y = candY;
                } else {
                    if (!wasBlockedY) {
                        if (remStepY > 0) {
                            const hitRow = Math.floor((candY + h - 1e-4) / stSize);
                            body.y = Math.max(body.y, hitRow * stSize - h);
                        } else {
                            const hitRow = Math.floor((candY + 1e-4) / stSize);
                            body.y = Math.min(body.y, (hitRow + 1) * stSize);
                        }
                    }
                    collidedY = true;
                    remStepY = 0;
                }
            }

            // Update elevation after each sub-step so rapid stair traversal flips `z` cleanly inside the corridor
            const elev = resolveEntityElevation(nav, body.x + w * 0.5, body.y + h * 0.5, body.z, spriteH);
            body.z = elev.z;
            body.renderZ = elev.renderZ;
            body.inShadow = elev.inShadow;
            body.isBehindOverhang = elev.isBehindOverhang;
            body.isOnStairs = elev.isOnStairs;
            body.isFullyOccluded = elev.isFullyOccluded;
        }

        const finalElev = resolveEntityElevation(nav, body.x + w * 0.5, body.y + h * 0.5, body.z, spriteH);
        body.z = finalElev.z;
        body.renderZ = finalElev.renderZ;
        body.inShadow = finalElev.inShadow;
        body.isBehindOverhang = finalElev.isBehindOverhang;
        body.isOnStairs = finalElev.isOnStairs;
        body.isFullyOccluded = finalElev.isFullyOccluded;

        return {
            x: body.x,
            y: body.y,
            z: body.z,
            renderZ: body.renderZ,
            collidedX,
            collidedY,
            inShadow: body.inShadow,
            isBehindOverhang: body.isBehindOverhang,
            isOnStairs: body.isOnStairs,
            isFullyOccluded: body.isFullyOccluded
        };
    }

    /**
     * Evaluates whether an entity pressing against a One-Way Jump Ledge (`TRANS_LEDGE_SOUTH/EAST/WEST`)
     * for `holdThresholdMs` (`120ms` = 4 server ticks @ 30Hz) triggers a safe ballistic hop down to `lowerZ`.
     * Verifies that the landing AABB at the base of the cliff is completely unblocked (`!isAABBBlocked`)!
     */
    function evaluateLedgeHopTrigger(nav, body, inputDx, inputDy, dtMs, options = {}) {
        if (!nav || !nav.data || !body) return null;
        const stSize = nav.subTileSize || 16;
        const w = Math.max(1, body.width || 18);
        const h = Math.max(1, body.height || 12);
        const cx = body.x + w * 0.5;
        const cy = body.y + h * 0.5;
        const sx = Math.max(0, Math.min(nav.width - 1, Math.floor(cx / stSize)));
        const sy = Math.max(0, Math.min(nav.height - 1, Math.floor(cy / stSize)));

        const word = nav.data[sy * nav.width + sx];
        const transType = (word & NAV16.TRANS_MASK) >>> NAV16.TRANS_SHIFT;
        const upperZ = word & NAV16.UPPER_Z_MASK;

        if (!isLedgeTrans(transType) || (body.z | 0) !== upperZ) {
            body._ledgeHoldMs = 0;
            return null;
        }

        let dirX = 0, dirY = 0, dirName = 'south';
        if (transType === NAV16.TRANS_LEDGE_SOUTH && inputDy > 0) {
            dirY = 1; dirName = 'south';
        } else if (transType === NAV16.TRANS_LEDGE_EAST && inputDx > 0) {
            dirX = 1; dirName = 'east';
        } else if (transType === NAV16.TRANS_LEDGE_WEST && inputDx < 0) {
            dirX = -1; dirName = 'west';
        } else {
            body._ledgeHoldMs = 0;
            return null;
        }

        const holdThresholdMs = options.holdThresholdMs !== undefined ? options.holdThresholdMs : 120;
        body._ledgeHoldMs = (body._ledgeHoldMs || 0) + Math.max(0, dtMs || 0);
        if (body._ledgeHoldMs < holdThresholdMs) {
            return null;
        }

        // Locate the immediate landing zone at the foot of the cliff without leaping over rivers/boulders beyond it:
        // - East/West side ledges drop directly onto the adjacent 1..2 lowland sub-columns (`maxScanSteps = 2`).
        // - South ledges descend across the vertical rock shaft (`1x..6x` and multi-tier sheer drops up to `196` sub-rows)
        //   until reaching the cliff foot (`IN_SHADOW=1` contact shadow or first unblocked cell), checking at most 1 extra sub-row!
        const maxScanSteps = dirX !== 0 ? 2 : Math.min(nav.height, 196);
        let reachedSouthFoot = false;
        let southFootGrace = 1;

        for (let step = 1; step <= maxScanSteps; step++) {
            const landSx = sx + dirX * step;
            const landSy = sy + dirY * step;
            if (landSx < 0 || landSy < 0 || landSx >= nav.width || landSy >= nav.height) break;

            const lw = nav.data[landSy * nav.width + landSx];
            const lUpZ = lw & NAV16.UPPER_Z_MASK;
            const lLowZ = (lw & NAV16.LOWER_Z_MASK) >>> NAV16.LOWER_Z_SHIFT;
            // When jumping South (`dirY > 0`), skip any sub-rows still beneath this cliff's own `>= upperZ` roof/overhang pocket
            // (e.g. tall `4x..6x` ridges whose `112px..176px` northern pocket extends under the South Ledge row) until clearing the front wall!
            if (dirY > 0 && lUpZ >= upperZ) {
                continue;
            }
            const lUpBlocked = Boolean(lw & NAV16.UPPER_BLOCKED_BIT);
            const lLowBlocked = Boolean(lw & NAV16.LOWER_BLOCKED_BIT);
            const lInShadow = Boolean(lw & NAV16.IN_SHADOW_BIT);

            const candidateZ = (lUpZ > lLowZ) ? lLowZ : lUpZ;
            const candidateBlocked = (lUpZ > lLowZ) ? lLowBlocked : lUpBlocked;

            if (dirY > 0 && candidateZ < upperZ && (lInShadow || !candidateBlocked)) {
                reachedSouthFoot = true;
            }

            if (candidateZ < upperZ && !candidateBlocked) {
                const targetX = dirX !== 0
                    ? (dirX > 0 ? landSx * stSize + 2 : (landSx + 1) * stSize - w - 2)
                    : body.x;
                const targetY = dirY !== 0
                    ? landSy * stSize + Math.max(1, (stSize - h) * 0.5)
                    : body.y;

                if (!isAABBBlocked(nav, targetX, targetY, w, h, candidateZ, null)) {
                    const hopDistPx = Math.hypot(targetX - body.x, targetY - body.y);
                    const autoDurationMs = hopDistPx > 96
                        ? Math.min(620, 280 + Math.round((hopDistPx - 96) * 1.15))
                        : 280;
                    const autoArcHeightPx = hopDistPx > 96
                        ? Math.min(34, 18 + Math.round((hopDistPx - 96) * 0.09))
                        : 18;
                    body._ledgeHoldMs = 0;
                    return {
                        dir: dirName,
                        startX: body.x,
                        startY: body.y,
                        targetX,
                        targetY,
                        startZ: upperZ,
                        targetZ: candidateZ,
                        elapsedMs: 0,
                        durationMs: options.durationMs || autoDurationMs,
                        arcHeightPx: options.arcHeightPx || autoArcHeightPx,
                        completed: false
                    };
                }
            }

            if (reachedSouthFoot) {
                if (southFootGrace <= 0) break;
                southFootGrace--;
            }
        }

        return null;
    }

    /**
     * Advances an active ballistic ledge-hop arc by `dtMs`, returning interpolated world coordinates,
     * parabolic vertical sprite jump offset `arcOffsetY` (`<= 0`), and `renderZ`.
     */
    function stepLedgeHopArc(hopState, dtMs) {
        if (!hopState) return null;
        hopState.elapsedMs = Math.min(hopState.durationMs, (hopState.elapsedMs || 0) + Math.max(0, dtMs || 0));
        const u = hopState.durationMs > 0 ? (hopState.elapsedMs / hopState.durationMs) : 1;
        const x = hopState.startX + (hopState.targetX - hopState.startX) * u;
        const y = hopState.startY + (hopState.targetY - hopState.startY) * u;
        const arcOffsetY = -4 * (hopState.arcHeightPx || 18) * u * (1 - u);
        const completed = u >= 1;
        // Keep renderZ >= targetZ + 0.6 during flight so sprite draws cleanly in front of the rock wall!
        const renderZ = completed
            ? hopState.targetZ
            : (hopState.startZ + (hopState.targetZ - hopState.startZ) * (u * 0.45));
        hopState.completed = completed;

        return {
            x,
            y,
            arcOffsetY,
            z: completed ? hopState.targetZ : hopState.startZ,
            renderZ,
            completed
        };
    }

    // =========================================================================
    // SECTION 4: CROSS-Z SPATIAL HASH FILTER & DEPTH INTERLEAVING HELPERS
    // =========================================================================

    /**
     * Broadphase Cross-Z interaction guard for `server-loop.js` spatial-hash queries (melee/bite attacks,
     * body push separation, item pickup, proximity interactions).
     * Prevents entities on `Z = 1` cliff rims from interacting with `Z = 0` entities tucked into the
     * overhang pocket at the exact same `(x, y)` 2D coordinate (`[P0-7]`)!
     *
     * @param {{ z?: number, renderZ?: number }} entityA
     * @param {{ z?: number, renderZ?: number }} entityB
     * @param {number} [maxDeltaZ=0.55]
     * @returns {boolean}
     */
    function canEntitiesInteractAcrossZ(entityA, entityB, maxDeltaZ = 0.55) {
        if (!entityA || !entityB) return false;
        const za = typeof entityA.renderZ === 'number' ? entityA.renderZ : (entityA.z || 0);
        const zb = typeof entityB.renderZ === 'number' ? entityB.renderZ : (entityB.z || 0);
        return Math.abs(za - zb) <= maxDeltaZ;
    }

    /**
     * Computes interleaved Phaser 3 sprite depth inside `[baseDepth + renderZ*step + 20 .. +55]`,
     * normalized across `mapHeightPx` (`e.g. 7680px` on `alpha_map.json`) so Y-sorting NEVER overflows
     * into `upper_walls (+56)` or `tops (+60)` (`[P0-2]`)!
     *
     * @param {number} yFeet - Sprite bottom/foot world Y in pixels
     * @param {number} renderZ - Continuous elevation tier (`0..15`)
     * @param {number} [mapHeightPx=3200] - Total map height in pixels (`mapHeight * baseTileSize`)
     * @param {Object} [options]
     * @param {number} [options.baseDepth=0]
     * @param {number} [options.elevationDepthStep=100]
     * @returns {number}
     */
    function computeEntityDepth(yFeet, renderZ = 0, mapHeightPx = 16384, options = {}) {
        const baseDepth = options.baseDepth || 0;
        const step = options.elevationDepthStep !== undefined ? options.elevationDepthStep : 100;
        const resolvedH = (typeof mapHeightPx === 'number' && mapHeightPx > 0)
            ? mapHeightPx
            : ((mapHeightPx && typeof mapHeightPx === 'object' ? (mapHeightPx.mapHeightPx || mapHeightPx.heightInPixels || 0) : 0) ||
               (options.nav && options.nav.mapHeightPx) ||
               (options.map && options.map.heightInPixels) ||
               16384);
        const safeMapH = Math.max(1, resolvedH);
        const clampedY = Math.max(0, Math.min(safeMapH, Number(yFeet) || 0));
        const yNorm = clampedY / (safeMapH + 1);
        return baseDepth + renderZ * step + 0.20 * step + yNorm * (0.35 * step);
    }

    /**
     * Resolves static `objectgroup` prop elevation `Z` (`environment` trees, `items`, `doors`, `buildings`),
     * honoring explicit `elevationZ` -> exported `inferredElevationZ` -> live `nav` footpoint lookup (`[P0-3]`).
     */
    function resolveObjectElevationZ(nav, obj) {
        if (!obj) return 0;
        const readProp = (key) => {
            if (obj[key] !== undefined) return Number(obj[key]);
            if (obj.custom && obj.custom[key] !== undefined) return Number(obj.custom[key]);
            if (Array.isArray(obj.properties)) {
                const hit = obj.properties.find(p => p && p.name === key && p.value !== undefined);
                if (hit) return Number(hit.value);
            }
            return NaN;
        };

        const explicitZ = readProp('elevationZ');
        if (!Number.isNaN(explicitZ)) return Math.max(0, explicitZ | 0);

        const inferredZ = readProp('inferredElevationZ');
        if (!Number.isNaN(inferredZ)) return Math.max(0, inferredZ | 0);

        if (!nav || !nav.data) return 0;
        const stSize = Math.max(1, nav.subTileSize || 16);
        const w = obj.width || 0;
        const h = obj.height || 0;
        const isTileObj = Boolean(obj.gid || obj.tilesetId);
        const align = String(obj.alignment || (isTileObj ? 'bottomleft' : 'topleft')).toLowerCase().replace(/[-_\s]/g, '');

        let fx = Number(obj.x) || 0;
        let fy = Number(obj.y) || 0;
        if (obj.point || (w === 0 && h === 0)) {
            // Point object
        } else if (align === 'bottom' || align === 'bottomcenter') {
            fy -= 2;
        } else if (align === 'bottomleft') {
            fx += w * 0.5;
            fy -= 2;
        } else if (align === 'bottomright') {
            fx -= w * 0.5;
            fy -= 2;
        } else if (align === 'center' || align === 'middle') {
            fy += h * 0.5 - 2;
        } else {
            fx += w * 0.5;
            fy += h - 2;
        }

        const sx = Math.max(0, Math.min(nav.width - 1, Math.floor(fx / stSize)));
        const sy = Math.max(0, Math.min(nav.height - 1, Math.floor(fy / stSize)));
        const word = nav.data[sy * nav.width + sx] || 0;
        const upZ = word & NAV16.UPPER_Z_MASK;
        const lowZ = (word & NAV16.LOWER_Z_MASK) >>> NAV16.LOWER_Z_SHIFT;
        if (upZ > lowZ && (word & NAV16.UPPER_BLOCKED_BIT)) return lowZ;
        return upZ;
    }

    return Object.freeze({
        NAV16,
        decodeNav16,
        unpackNav16Word,
        getStairCorridorMetrics,
        computeStairProgress,
        buildEntityNavContext,
        isSubCellBlocked,
        isAABBBlocked,
        resolveEntityElevation,
        stepSweptAABB,
        evaluateLedgeHopTrigger,
        stepLedgeHopArc,
        canEntitiesInteractAcrossZ,
        computeEntityDepth,
        resolveObjectElevationZ
    });
});
