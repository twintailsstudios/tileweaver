/**
 * @fileoverview TileWeaverPhaser.js - Standalone 2.5D Cliff, Dual-Grid & Hybrid Physics Plugin for Phaser 3
 * @subsystem Phaser 3 Runtime Dual-Grid, Conditional Overhang Occlusion & 16x16 Cliff Collision Adapter
 * @archetype SceneInit-TilemapLayerAndColliderBuilder
 * @tickBudget <= 0.002ms per active entity per client frame (O(1) 16-bit Uint16Array sub-grid lookups)
 * @spatialAOI Expands W*H 32px dual-grid & 2.5D cliff layers into (2W)*(2H) 16px Phaser sub-quadrant layers
 * @authors TastyTails & TileWeaver Engineering
 *
 * Compatible with: Phaser 3.50+ through 3.87+ (WebGL & Canvas), ES Modules, CommonJS & `<script>` globals.
 * Includes the self-contained `TileWeaverPhaser.CliffNav` isomorphic kernel so single-file downloads from
 * TileWeaver's Export menu work out of the box with zero external dependencies.
 */

const _TW_CLIFF_NAV = (() => {
    const g = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : {});
    if (g.TileWeaverCliffNav) return g.TileWeaverCliffNav;
    if (typeof require === 'function') {
        try { return require('./TileWeaverCliffNav.js'); } catch (_) {}
    }

    // Embedded standalone isomorphic fallback for single-file ES Module browser downloads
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

    const isStairTrans = (t) => t === 1 || t === 2 || t === 3;
    const isLedgeTrans = (t) => t === 5 || t === 6 || t === 7;

    function decodeNav16(mapOrPayload) {
        if (!mapOrPayload) return null;
        if (typeof mapOrPayload === 'object' && mapOrPayload.data instanceof Uint16Array &&
            typeof mapOrPayload.width === 'number' && typeof mapOrPayload.height === 'number') {
            return mapOrPayload;
        }
        let raw = mapOrPayload;
        if (typeof raw === 'string') {
            try { raw = JSON.parse(raw); } catch (_) { return null; }
        }
        if (raw && typeof raw === 'object' && !raw.runs) {
            if (raw.twCliffNav16) {
                raw = typeof raw.twCliffNav16 === 'string' ? JSON.parse(raw.twCliffNav16) : raw.twCliffNav16;
            } else if (Array.isArray(raw.properties)) {
                const p = raw.properties.find(x => x && x.name === 'twCliffNav16' && x.value);
                if (!p) return null;
                raw = typeof p.value === 'string' ? JSON.parse(p.value) : p.value;
            } else if (raw.properties && raw.properties.twCliffNav16) {
                const val = raw.properties.twCliffNav16;
                raw = typeof val === 'string' ? JSON.parse(val) : val;
            }
        }
        if (!raw || typeof raw.width !== 'number' || typeof raw.height !== 'number') return null;
        const w = Math.max(0, raw.width | 0);
        const h = Math.max(0, raw.height | 0);
        const total = w * h;
        const data = new Uint16Array(total);
        const runs = Array.isArray(raw.runs) ? raw.runs : [];
        let cur = 0;
        for (let i = 0; i + 1 < runs.length && cur < total; i += 2) {
            const end = Math.min(total, cur + Math.max(0, runs[i] | 0));
            data.fill((runs[i + 1] | 0) & 0xFFFF, cur, end);
            cur = end;
        }
        const stSize = Math.max(1, raw.subTileSize || 16);
        return { width: w, height: h, subTileSize: stSize, mapWidthPx: w * stSize, mapHeightPx: h * stSize, data };
    }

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

    function getStairCorridorMetrics(nav, sx, sy) {
        if (!nav || sx < 0 || sy < 0 || sx >= nav.width || sy >= nav.height) return null;
        const w = nav.width, h = nav.height, stSize = nav.subTileSize || 16;
        const word = nav.data[sy * w + sx];
        const transType = (word & NAV16.TRANS_MASK) >>> NAV16.TRANS_SHIFT;
        if (!isStairTrans(transType)) return null;
        const upperZ = word & NAV16.UPPER_Z_MASK;
        const lowerZ = (word & NAV16.LOWER_Z_MASK) >>> NAV16.LOWER_Z_SHIFT;
        const same = (cx, cy) => {
            if (cx < 0 || cy < 0 || cx >= w || cy >= h) return false;
            const cw = nav.data[cy * w + cx];
            return (((cw & NAV16.TRANS_MASK) >>> NAV16.TRANS_SHIFT) === transType) &&
                   ((cw & NAV16.UPPER_Z_MASK) === upperZ) &&
                   (((cw & NAV16.LOWER_Z_MASK) >>> NAV16.LOWER_Z_SHIFT) === lowerZ);
        };
        let minSx = sx, maxSx = sx, minSy = sy, maxSy = sy;
        if (transType === 1) {
            while (same(sx, minSy - 1)) minSy--;
            while (same(sx, maxSy + 1)) maxSy++;
            const matchCol = (cx) => same(cx, sy) && same(cx, minSy) && same(cx, maxSy) && !same(cx, minSy - 1) && !same(cx, maxSy + 1);
            while (matchCol(minSx - 1)) minSx--;
            while (matchCol(maxSx + 1)) maxSx++;
        } else {
            while (same(minSx - 1, sy)) minSx--;
            while (same(maxSx + 1, sy)) maxSx++;
            const matchRow = (cy) => same(sx, cy) && same(minSx, cy) && same(maxSx, cy) && !same(minSx - 1, cy) && !same(maxSx + 1, cy);
            while (matchRow(minSy - 1)) minSy--;
            while (matchRow(maxSy + 1)) maxSy++;
        }
        return {
            transType, upperZ, lowerZ, minSx, maxSx, minSy, maxSy,
            xLeftPx: minSx * stSize, xRightPx: (maxSx + 1) * stSize,
            yTopPx: minSy * stSize, yBotPx: (maxSy + 1) * stSize
        };
    }

    function computeStairProgress(m, x, y) {
        if (!m) return 0;
        let t = 0;
        if (m.transType === 1) t = (m.yBotPx - y) / Math.max(1, m.yBotPx - m.yTopPx);
        else if (m.transType === 2) t = (m.xRightPx - x) / Math.max(1, m.xRightPx - m.xLeftPx);
        else if (m.transType === 3) t = (x - m.xLeftPx) / Math.max(1, m.xRightPx - m.xLeftPx);
        return t < 0 ? 0 : (t > 1 ? 1 : t);
    }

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
            ez: z | 0, x: centerX, y: centerY, centerSx, centerSy,
            bodyMinSx, bodyMaxSx, bodyMinSy, bodyMaxSy,
            onStairTrans: stairMetrics ? cTrans : 0, stairMetrics, stairProgress
        };
    }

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

        if (isStairTrans(transType)) {
            const sm = context && context.stairMetrics;
            const inSameCorridor = Boolean(
                sm && sm.transType === transType &&
                sx >= sm.minSx && sx <= sm.maxSx &&
                sy >= sm.minSy && sy <= sm.maxSy
            );
            if (!inSameCorridor && ez !== lowerZ && ez !== upperZ) return true;
            if (context && !inSameCorridor) {
                const m = getStairCorridorMetrics(nav, sx, sy);
                if (m) {
                    const minBx = context.bodyMinSx !== undefined ? context.bodyMinSx : context.centerSx;
                    const maxBx = context.bodyMaxSx !== undefined ? context.bodyMaxSx : context.centerSx;
                    const minBy = context.bodyMinSy !== undefined ? context.bodyMinSy : context.centerSy;
                    const maxBy = context.bodyMaxSy !== undefined ? context.bodyMaxSy : context.centerSy;
                    if (transType === 1) {
                        if (minBx < m.minSx || maxBx > m.maxSx) return true;
                        if (ez === lowerZ && context.centerSy < m.maxSy) return true;
                        if (ez === upperZ && context.centerSy > m.minSy) return true;
                    } else if (transType === 2) {
                        if (minBy < m.minSy || maxBy > m.maxSy) return true;
                        if (ez === upperZ && context.centerSx > m.minSx) return true;
                        if (ez === lowerZ && context.centerSx < m.maxSx) return true;
                    } else if (transType === 3) {
                        if (minBy < m.minSy || maxBy > m.maxSy) return true;
                        if (ez === upperZ && context.centerSx < m.maxSx) return true;
                        if (ez === lowerZ && context.centerSx > m.minSx) return true;
                    }
                }
            }
            return false;
        }

        if (context && context.onStairTrans && context.stairMetrics) {
            const m = context.stairMetrics;
            if (m.transType === 1) { if (sy >= m.minSy && sy <= m.maxSy) return true; }
            else { if (sx >= m.minSx && sx <= m.maxSx) return true; }
            if (context.stairProgress >= 0.65 && upperZ === m.upperZ && !upperBlocked) return false;
            if (context.stairProgress <= 0.35 && (upperZ === m.lowerZ ? !upperBlocked : (lowerZ === m.lowerZ && !lowerBlocked))) return false;
        }

        if (upperZ > lowerZ) {
            if (ez === upperZ) return upperBlocked;
            if (ez === lowerZ) return lowerBlocked;
            return true;
        }
        if (ez !== upperZ) return true;
        return upperBlocked;
    }

    function isAABBBlocked(nav, x, y, width, height, entityZ, context = null) {
        if (!nav || !nav.data) return false;
        const stSize = nav.subTileSize || 16;
        const eps = 1e-4, w = Math.max(0.5, width || 16), h = Math.max(0.5, height || 12);
        const minSx = Math.floor((x + eps) / stSize), maxSx = Math.floor((x + w - eps) / stSize);
        const minSy = Math.floor((y + eps) / stSize), maxSy = Math.floor((y + h - eps) / stSize);
        const ctx = context || buildEntityNavContext(nav, x + w * 0.5, y + h * 0.5, entityZ, w, h);
        if (ctx) {
            ctx.bodyMinSx = minSx; ctx.bodyMaxSx = maxSx;
            ctx.bodyMinSy = minSy; ctx.bodyMaxSy = maxSy;
        }
        for (let sy = minSy; sy <= maxSy; sy++) {
            for (let sx = minSx; sx <= maxSx; sx++) {
                if (isSubCellBlocked(nav, sx, sy, entityZ, ctx)) return true;
            }
        }
        return false;
    }

    function computeBlockedOverlapArea(nav, x, y, w, h, entityZ, ctx) {
        const stSize = nav.subTileSize || 16, eps = 1e-4;
        const minSx = Math.floor((x + eps) / stSize), maxSx = Math.floor((x + w - eps) / stSize);
        const minSy = Math.floor((y + eps) / stSize), maxSy = Math.floor((y + h - eps) / stSize);
        if (ctx) {
            ctx.bodyMinSx = minSx; ctx.bodyMaxSx = maxSx;
            ctx.bodyMinSy = minSy; ctx.bodyMaxSy = maxSy;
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

    function resolveEntityElevation(nav, x, y, prevZ = 0, spriteHeight = 32) {
        const fbZ = Math.max(0, prevZ | 0);
        if (!nav || !nav.data || nav.width <= 0 || nav.height <= 0) {
            return { z: fbZ, renderZ: fbZ, inShadow: false, isBehindOverhang: false, isOnStairs: false, stairProgress: 0, isFullyOccluded: false };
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

        if (isStairTrans(transType)) {
            const m = getStairCorridorMetrics(nav, sx, sy);
            const t = computeStairProgress(m, x, y);
            const renderZ = lowerZ + t * (upperZ - lowerZ);
            const z = t > 0.55 ? upperZ : (t < 0.45 ? lowerZ : ((fbZ === upperZ || fbZ === lowerZ) ? fbZ : (t >= 0.5 ? upperZ : lowerZ)));
            return { z, renderZ, inShadow, isBehindOverhang: false, isOnStairs: true, stairProgress: t, isFullyOccluded: false };
        }
        if (upperZ > lowerZ) {
            const z = (fbZ === upperZ && !upperBlocked) ? upperZ : lowerZ;
            const isBehind = (z === lowerZ);
            let isFullyOccluded = false;
            if (isBehind) {
                let rimSy = sy;
                while (rimSy > 0) {
                    const nw = nav.data[(rimSy - 1) * nav.width + sx];
                    if ((nw & 0x0F) > ((nw & 0xF0) >>> 4) && (((nw & 0xF0) >>> 4) === lowerZ)) rimSy--;
                    else break;
                }
                isFullyOccluded = Math.max(0, y - rimSy * stSize) >= Math.max(8, spriteHeight);
            }
            return { z, renderZ: z, inShadow: Boolean(isBehind && inShadow), isBehindOverhang: isBehind, isOnStairs: false, stairProgress: 0, isFullyOccluded };
        }
        const z = !upperBlocked ? upperZ : fbZ;
        return { z, renderZ: z, inShadow, isBehindOverhang: false, isOnStairs: false, stairProgress: 0, isFullyOccluded: false };
    }

    function stepSweptAABB(nav, body, dx, dy, options = {}) {
        const w = Math.max(1, body.width || 18), h = Math.max(1, body.height || 12);
        if (typeof body.z !== 'number') body.z = 0;
        if (!nav || !nav.data) {
            body.x += dx; body.y += dy; body.renderZ = body.z;
            return { x: body.x, y: body.y, z: body.z, renderZ: body.z, collidedX: false, collidedY: false, inShadow: false, isBehindOverhang: false, isOnStairs: false, isFullyOccluded: false };
        }
        const stSize = nav.subTileSize || 16;
        const maxStep = Math.max(1, Math.min(stSize * 0.5, options.maxStepPx || 8));
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / maxStep));
        let remX = dx / steps, remY = dy / steps, collidedX = false, collidedY = false;
        const spriteH = options.spriteHeight || 32;

        for (let s = 0; s < steps; s++) {
            if (remX !== 0) {
                const ctxX = buildEntityNavContext(nav, body.x + w * 0.5, body.y + h * 0.5, body.z, w, h);
                const wasBlockedX = isAABBBlocked(nav, body.x, body.y, w, h, body.z, ctxX);
                const candX = body.x + remX;
                if (!isAABBBlocked(nav, candX, body.y, w, h, body.z, ctxX)) body.x = candX;
                else if (wasBlockedX && computeBlockedOverlapArea(nav, candX, body.y, w, h, body.z, ctxX) < computeBlockedOverlapArea(nav, body.x, body.y, w, h, body.z, ctxX)) body.x = candX;
                else {
                    if (!wasBlockedX) {
                        body.x = remX > 0 ? Math.max(body.x, Math.floor((candX + w - 1e-4) / stSize) * stSize - w) : Math.min(body.x, (Math.floor((candX + 1e-4) / stSize) + 1) * stSize);
                    }
                    collidedX = true; remX = 0;
                }
            }
            if (remY !== 0) {
                const ctxY = buildEntityNavContext(nav, body.x + w * 0.5, body.y + h * 0.5, body.z, w, h);
                const wasBlockedY = isAABBBlocked(nav, body.x, body.y, w, h, body.z, ctxY);
                const candY = body.y + remY;
                if (!isAABBBlocked(nav, body.x, candY, w, h, body.z, ctxY)) body.y = candY;
                else if (wasBlockedY && computeBlockedOverlapArea(nav, body.x, candY, w, h, body.z, ctxY) < computeBlockedOverlapArea(nav, body.x, body.y, w, h, body.z, ctxY)) body.y = candY;
                else {
                    if (!wasBlockedY) {
                        body.y = remY > 0 ? Math.max(body.y, Math.floor((candY + h - 1e-4) / stSize) * stSize - h) : Math.min(body.y, (Math.floor((candY + 1e-4) / stSize) + 1) * stSize);
                    }
                    collidedY = true; remY = 0;
                }
            }
            const el = resolveEntityElevation(nav, body.x + w * 0.5, body.y + h * 0.5, body.z, spriteH);
            body.z = el.z; body.renderZ = el.renderZ; body.inShadow = el.inShadow; body.isBehindOverhang = el.isBehindOverhang;
            body.isOnStairs = el.isOnStairs; body.isFullyOccluded = el.isFullyOccluded;
        }
        const fnEl = resolveEntityElevation(nav, body.x + w * 0.5, body.y + h * 0.5, body.z, spriteH);
        body.z = fnEl.z; body.renderZ = fnEl.renderZ; body.inShadow = fnEl.inShadow; body.isBehindOverhang = fnEl.isBehindOverhang;
        body.isOnStairs = fnEl.isOnStairs; body.isFullyOccluded = fnEl.isFullyOccluded;
        return { x: body.x, y: body.y, z: body.z, renderZ: body.renderZ, collidedX, collidedY, inShadow: body.inShadow, isBehindOverhang: body.isBehindOverhang, isOnStairs: fnEl.isOnStairs, isFullyOccluded: fnEl.isFullyOccluded };
    }

    function evaluateLedgeHopTrigger(nav, body, inputDx, inputDy, dtMs, options = {}) {
        if (!nav || !nav.data || !body) return null;
        const stSize = nav.subTileSize || 16, w = Math.max(1, body.width || 18), h = Math.max(1, body.height || 12);
        const sx = Math.max(0, Math.min(nav.width - 1, Math.floor((body.x + w * 0.5) / stSize)));
        const sy = Math.max(0, Math.min(nav.height - 1, Math.floor((body.y + h * 0.5) / stSize)));
        const word = nav.data[sy * nav.width + sx];
        const transType = (word & NAV16.TRANS_MASK) >>> NAV16.TRANS_SHIFT;
        const upperZ = word & NAV16.UPPER_Z_MASK;
        if (!isLedgeTrans(transType) || (body.z | 0) !== upperZ) { body._ledgeHoldMs = 0; return null; }
        let dirX = 0, dirY = 0, dirName = 'south';
        if (transType === 5 && inputDy > 0) { dirY = 1; dirName = 'south'; }
        else if (transType === 6 && inputDx > 0) { dirX = 1; dirName = 'east'; }
        else if (transType === 7 && inputDx < 0) { dirX = -1; dirName = 'west'; }
        else { body._ledgeHoldMs = 0; return null; }

        body._ledgeHoldMs = (body._ledgeHoldMs || 0) + Math.max(0, dtMs || 0);
        if (body._ledgeHoldMs < (options.holdThresholdMs !== undefined ? options.holdThresholdMs : 120)) return null;

        const maxScanSteps = dirX !== 0 ? 2 : Math.min(nav.height, 196);
        let reachedSouthFoot = false, southFootGrace = 1;
        for (let step = 1; step <= maxScanSteps; step++) {
            const landSx = sx + dirX * step, landSy = sy + dirY * step;
            if (landSx < 0 || landSy < 0 || landSx >= nav.width || landSy >= nav.height) break;
            const lw = nav.data[landSy * nav.width + landSx];
            const lUp = lw & 0x0F, lLow = (lw & 0xF0) >>> 4;
            if (dirY > 0 && lUp >= upperZ) continue;
            const candZ = lUp > lLow ? lLow : lUp;
            const candBlocked = lUp > lLow ? Boolean(lw & NAV16.LOWER_BLOCKED_BIT) : Boolean(lw & NAV16.UPPER_BLOCKED_BIT);
            const lInShadow = Boolean(lw & NAV16.IN_SHADOW_BIT);
            if (dirY > 0 && candZ < upperZ && (lInShadow || !candBlocked)) reachedSouthFoot = true;
            if (candZ < upperZ && !candBlocked) {
                const targetX = dirX !== 0 ? (dirX > 0 ? landSx * stSize + 2 : (landSx + 1) * stSize - w - 2) : body.x;
                const targetY = dirY !== 0 ? landSy * stSize + Math.max(1, (stSize - h) * 0.5) : body.y;
                if (!isAABBBlocked(nav, targetX, targetY, w, h, candZ, null)) {
                    const hopDistPx = Math.hypot(targetX - body.x, targetY - body.y);
                    const autoDur = hopDistPx > 96 ? Math.min(620, 280 + Math.round((hopDistPx - 96) * 1.15)) : 280;
                    const autoArc = hopDistPx > 96 ? Math.min(34, 18 + Math.round((hopDistPx - 96) * 0.09)) : 18;
                    body._ledgeHoldMs = 0;
                    return { dir: dirName, startX: body.x, startY: body.y, targetX, targetY, startZ: upperZ, targetZ: candZ, elapsedMs: 0, durationMs: options.durationMs || autoDur, arcHeightPx: options.arcHeightPx || autoArc, completed: false };
                }
            }
            if (reachedSouthFoot) {
                if (southFootGrace <= 0) break;
                southFootGrace--;
            }
        }
        return null;
    }

    function stepLedgeHopArc(hopState, dtMs) {
        if (!hopState) return null;
        hopState.elapsedMs = Math.min(hopState.durationMs, (hopState.elapsedMs || 0) + Math.max(0, dtMs || 0));
        const u = hopState.durationMs > 0 ? (hopState.elapsedMs / hopState.durationMs) : 1;
        const completed = u >= 1;
        hopState.completed = completed;
        return {
            x: hopState.startX + (hopState.targetX - hopState.startX) * u,
            y: hopState.startY + (hopState.targetY - hopState.startY) * u,
            arcOffsetY: -4 * (hopState.arcHeightPx || 18) * u * (1 - u),
            z: completed ? hopState.targetZ : hopState.startZ,
            renderZ: completed ? hopState.targetZ : (hopState.startZ + (hopState.targetZ - hopState.startZ) * (u * 0.45)),
            completed
        };
    }

    function canEntitiesInteractAcrossZ(entityA, entityB, maxDeltaZ = 0.55) {
        if (!entityA || !entityB) return false;
        const za = typeof entityA.renderZ === 'number' ? entityA.renderZ : (entityA.z || 0);
        const zb = typeof entityB.renderZ === 'number' ? entityB.renderZ : (entityB.z || 0);
        return Math.abs(za - zb) <= maxDeltaZ;
    }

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
        const yNorm = Math.max(0, Math.min(safeMapH, Number(yFeet) || 0)) / (safeMapH + 1);
        return baseDepth + renderZ * step + 0.20 * step + yNorm * (0.35 * step);
    }

    function resolveObjectElevationZ(nav, obj) {
        if (!obj) return 0;
        const readProp = (k) => {
            if (obj[k] !== undefined) return Number(obj[k]);
            if (obj.custom && obj.custom[k] !== undefined) return Number(obj.custom[k]);
            if (Array.isArray(obj.properties)) {
                const hit = obj.properties.find(p => p && p.name === k && p.value !== undefined);
                if (hit) return Number(hit.value);
            }
            return NaN;
        };
        const ez = readProp('elevationZ');
        if (!Number.isNaN(ez)) return Math.max(0, ez | 0);
        const iz = readProp('inferredElevationZ');
        if (!Number.isNaN(iz)) return Math.max(0, iz | 0);
        if (!nav || !nav.data) return 0;
        const stSize = Math.max(1, nav.subTileSize || 16);
        const w = obj.width || 0;
        const h = obj.height || 0;
        const isTileObj = Boolean(obj.gid || obj.tilesetId || obj.imageId);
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
        NAV16, decodeNav16, unpackNav16Word, getStairCorridorMetrics, computeStairProgress,
        buildEntityNavContext, isSubCellBlocked, isAABBBlocked, resolveEntityElevation,
        stepSweptAABB, evaluateLedgeHopTrigger, stepLedgeHopArc, canEntitiesInteractAcrossZ,
        computeEntityDepth, resolveObjectElevationZ
    });
})();

const _TW_HIGH_GRASS = (() => {
    const g = typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : {});
    if (g.TileWeaverHighGrass) return g.TileWeaverHighGrass;
    if (typeof require === 'function') {
        try { return require('./TileWeaverHighGrass.js'); } catch (_) {}
    }

    // Embedded standalone isomorphic fallback for single-file ES Module browser downloads
    const HIGH_GRASS_SCHEMA = Object.freeze({
        UPPER_DEPTH_MASK: 0x003F,
        LOWER_DEPTH_SHIFT: 6,
        LOWER_DEPTH_MASK: 0x0FC0,
        UPPER_CUTOUT_BIT: 1 << 12,
        LOWER_CUTOUT_BIT: 1 << 13,
        STYLE_SHIFT: 14,
        STYLE_MASK: 0xC000,
        MAX_DEPTH_PX: 63,
        MAX_SCALED_DEPTH_PX: 252,
        DEFAULT_DEPTH_RATIO: 0.375,
        MAX_ENTITY_WADE_RATIO: 0.48
    });

    const JAGGED_BLADE_PROFILE_16 = Object.freeze([
        0.58, 0.85, 1.00, 0.64, 0.46, 0.78, 0.96, 0.62,
        0.50, 0.88, 0.98, 0.70, 0.48, 0.82, 0.94, 0.60
    ]);

    let _clumpAtlasSeq = 0;

    /**
     * Unpacks a 16-bit `twHighGrass16` word into its exact 5 canonical fields (`RT2-14`).
     */
    function unpackHighGrass16Word(word, depthScale = 1) {
        const w = (word | 0) & 0xFFFF;
        const dScale = (depthScale === 2 || depthScale === 4) ? depthScale : 1;
        return {
            upperDepthPx: (w & HIGH_GRASS_SCHEMA.UPPER_DEPTH_MASK) * dScale,
            lowerDepthPx: ((w & HIGH_GRASS_SCHEMA.LOWER_DEPTH_MASK) >>> HIGH_GRASS_SCHEMA.LOWER_DEPTH_SHIFT) * dScale,
            upperIsCutout: Boolean(w & HIGH_GRASS_SCHEMA.UPPER_CUTOUT_BIT),
            lowerIsCutout: Boolean(w & HIGH_GRASS_SCHEMA.LOWER_CUTOUT_BIT),
            styleHint: (w & HIGH_GRASS_SCHEMA.STYLE_MASK) >>> HIGH_GRASS_SCHEMA.STYLE_SHIFT
        };
    }

    /**
     * 100% DOM-free `twHighGrass16` RLE16 decoder supporting `depthScale: 1 | 2 | 4` (`0..252px` canopies).
     */
    function decodeHighGrass16(mapOrPayload) {
        if (!mapOrPayload) return null;
        if (typeof mapOrPayload === 'object' && mapOrPayload.data instanceof Uint16Array &&
            typeof mapOrPayload.width === 'number' && typeof mapOrPayload.height === 'number') {
            if (!mapOrPayload.depthScale) mapOrPayload.depthScale = 1;
            return mapOrPayload;
        }
        let raw = mapOrPayload;
        if (typeof raw === 'string') {
            try { raw = JSON.parse(raw); } catch (_) { return null; }
        }
        if (raw && typeof raw === 'object' && !Array.isArray(raw.runs)) {
            if (raw.twHighGrass16) {
                raw = typeof raw.twHighGrass16 === 'string' ? JSON.parse(raw.twHighGrass16) : raw.twHighGrass16;
            } else if (Array.isArray(raw.properties)) {
                const p = raw.properties.find(x => x && x.name === 'twHighGrass16' && x.value);
                if (!p) return null;
                raw = typeof p.value === 'string' ? JSON.parse(p.value) : p.value;
            } else if (raw.properties && raw.properties.twHighGrass16) {
                const pv = raw.properties.twHighGrass16;
                raw = typeof pv === 'string' ? JSON.parse(pv) : pv;
            } else {
                return null;
            }
        }
        if (!raw || typeof raw.width !== 'number' || typeof raw.height !== 'number') return null;

        const width = raw.width | 0;
        const height = raw.height | 0;
        const subTileSize = raw.subTileSize || 16;
        const depthScale = (raw.depthScale === 2 || raw.depthScale === 4) ? raw.depthScale : 1;
        const total = Math.max(0, width * height);
        const data = new Uint16Array(total);
        const runs = Array.isArray(raw.runs) ? raw.runs : [];
        let cursor = 0;
        let hasAnyHighGrass = false;
        for (let i = 0; i + 1 < runs.length && cursor < total; i += 2) {
            const count = Math.max(0, runs[i] | 0);
            const word = (runs[i + 1] | 0) & 0xFFFF;
            if (word !== 0 && count > 0) hasAnyHighGrass = true;
            const end = Math.min(total, cursor + count);
            data.fill(word, cursor, end);
            cursor = end;
        }

        return {
            width,
            height,
            subTileSize,
            depthScale,
            mapWidthPx: width * subTileSize,
            mapHeightPx: height * subTileSize,
            hasAnyHighGrass,
            data
        };
    }

    /**
     * 100% DOM-free `O(1)` entity wading evaluator safe for Node.js 30Hz server ticks & 60-144Hz Phaser frames.
     */
    function resolveWadingAt(hgGrid, xFeet, yFeet, opts = {}) {
        const empty = { inHighGrass: false, rawDepthPx: 0, depthPx: 0, isCutout: false, subX: -1, subY: -1 };
        if (!hgGrid || !hgGrid.data || hgGrid.width <= 0 || hgGrid.height <= 0) return empty;

        if (opts.isOnStairs || (typeof opts.arcOffsetY === 'number' && opts.arcOffsetY < -2)) {
            return empty;
        }

        const stSize = Math.max(1, hgGrid.subTileSize || 16);
        const dScale = Math.max(1, hgGrid.depthScale | 0);
        const footX = Number(xFeet) || 0;
        const footY = Number(yFeet) - 1;
        if (footX < 0 || footY < 0 || footX >= hgGrid.width * stSize || footY >= hgGrid.height * stSize) {
            return empty;
        }

        const sx = Math.max(0, Math.min(hgGrid.width - 1, Math.floor(footX / stSize)));
        const sy = Math.max(0, Math.min(hgGrid.height - 1, Math.floor(footY / stSize)));
        const entityZ = Math.max(0, opts.entityZ | 0);
        const nav = opts.nav || null;

        const readSub = (cx, cy) => {
            if (cx < 0 || cy < 0 || cx >= hgGrid.width || cy >= hgGrid.height) return { depth: 0, cutout: false };
            const idx = cy * hgGrid.width + cx;
            const w = hgGrid.data[idx];
            if (!w) return { depth: 0, cutout: false };
            const upD = (w & HIGH_GRASS_SCHEMA.UPPER_DEPTH_MASK) * dScale;
            const lowD = ((w & HIGH_GRASS_SCHEMA.LOWER_DEPTH_MASK) >>> HIGH_GRASS_SCHEMA.LOWER_DEPTH_SHIFT) * dScale;
            const upCut = Boolean(w & HIGH_GRASS_SCHEMA.UPPER_CUTOUT_BIT);
            const lowCut = Boolean(w & HIGH_GRASS_SCHEMA.LOWER_CUTOUT_BIT);

            if (nav && nav.data && idx < nav.data.length) {
                const nw = nav.data[idx];
                const upZ = nw & 0x0F;
                const lowZ = (nw & 0xF0) >>> 4;
                if (upZ > lowZ) {
                    if (entityZ <= lowZ) return { depth: lowD, cutout: lowCut };
                    if (entityZ >= upZ) return { depth: upD, cutout: upCut };
                    return { depth: 0, cutout: false };
                }
                if (entityZ !== upZ) return { depth: 0, cutout: false };
            }
            return { depth: upD, cutout: upCut };
        };

        const ankleHalf = Math.min(5, Math.max(2, (opts.spriteWidth || 32) * 0.16));
        const cSample = readSub(sx, sy);
        const lSample = readSub(Math.floor((footX - ankleHalf) / stSize), sy);
        const rSample = readSub(Math.floor((footX + ankleHalf) / stSize), sy);

        let best = cSample;
        if (best.depth === 0) {
            if (lSample.depth > 0 && rSample.depth > 0) {
                best = lSample.depth >= rSample.depth ? lSample : rSample;
            } else if (lSample.depth > 0 || rSample.depth > 0) {
                const side = lSample.depth > 0 ? lSample : rSample;
                best = { depth: Math.max(1, Math.round(side.depth * 0.5)), cutout: side.cutout };
            }
        }
        if (best.depth <= 0) return empty;

        let rampedDepth = best.depth;
        if (cSample.depth > 0) {
            const localX = footX - sx * stSize;
            const localY = footY - sy * stSize;
            const rampPx = 4;
            let edgeFactor = 1.0;
            if (localX < rampPx && readSub(sx - 1, sy).depth === 0) {
                edgeFactor = Math.min(edgeFactor, (localX + 1) / (rampPx + 1));
            }
            if (stSize - localX < rampPx && readSub(sx + 1, sy).depth === 0) {
                edgeFactor = Math.min(edgeFactor, (stSize - localX + 1) / (rampPx + 1));
            }
            if (localY < rampPx && readSub(sx, sy - 1).depth === 0) {
                edgeFactor = Math.min(edgeFactor, (localY + 1) / (rampPx + 1));
            }
            if (stSize - localY < rampPx && readSub(sx, sy + 1).depth === 0) {
                edgeFactor = Math.min(edgeFactor, (stSize - localY + 1) / (rampPx + 1));
            }
            rampedDepth = Math.max(2, Math.round(best.depth * (0.45 + 0.55 * edgeFactor)));
        }

        const spriteH = Math.max(8, Number(opts.spriteHeight) || 32);
        const maxAllowed = Math.max(2, Math.floor(spriteH * HIGH_GRASS_SCHEMA.MAX_ENTITY_WADE_RATIO));
        const effDepthPx = Math.min(rampedDepth, maxAllowed);

        return {
            inHighGrass: effDepthPx > 0,
            rawDepthPx: best.depth,
            depthPx: effDepthPx,
            isCutout: best.cutout,
            subX: sx,
            subY: sy
        };
    }

    /**
     * 100% DOM-free authoritative foliage cover & stealth evaluator (`RT2-10` — byte-identical to `highGrassEngine.js`).
     * Scans `0..8` `16px` sub-rows South to compute `visualCoverPx` & `coverRatio` (`0.0..1.0`) for `160px+` characters,
     * including behind-curtain cover when standing on bare dirt `1..3` sub-rows north of tall grass!
     */
    function resolveFoliageCoverAt(hgGrid, xFeet, yFeet, opts = {}) {
        const empty = { inFootGrass: false, footDepthPx: 0, visualCoverPx: 0, coverRatio: 0, subX: -1, subY: -1 };
        if (!hgGrid || !hgGrid.data || hgGrid.width <= 0 || hgGrid.height <= 0) return empty;
        if (opts.isOnStairs || (typeof opts.arcOffsetY === 'number' && opts.arcOffsetY < -2)) return empty;

        const stSize = Math.max(1, hgGrid.subTileSize || 16);
        const dScale = Math.max(1, hgGrid.depthScale | 0);
        const footX = Number(xFeet) || 0;
        const footY = Number(yFeet) - 1;
        if (footX < 0 || footY < 0 || footX >= hgGrid.width * stSize || footY >= hgGrid.height * stSize) {
            return empty;
        }

        const sx = Math.max(0, Math.min(hgGrid.width - 1, Math.floor(footX / stSize)));
        const sy = Math.max(0, Math.min(hgGrid.height - 1, Math.floor(footY / stSize)));
        const entityZ = Math.max(0, opts.entityZ | 0);
        const nav = opts.nav || null;
        const spriteW = Math.max(8, Number(opts.spriteWidth) || 32);
        const spriteH = Math.max(8, Number(opts.spriteHeight) || 160);
        const maxSouthRows = Math.max(1, Math.min(16, opts.maxSouthScanRows !== undefined ? (opts.maxSouthScanRows | 0) : 8));

        const readDepthAtZ = (cx, cy) => {
            if (cx < 0 || cy < 0 || cx >= hgGrid.width || cy >= hgGrid.height) return 0;
            const idx = cy * hgGrid.width + cx;
            const w = hgGrid.data[idx];
            if (!w) return 0;
            const upD = (w & HIGH_GRASS_SCHEMA.UPPER_DEPTH_MASK) * dScale;
            const lowD = ((w & HIGH_GRASS_SCHEMA.LOWER_DEPTH_MASK) >>> HIGH_GRASS_SCHEMA.LOWER_DEPTH_SHIFT) * dScale;
            if (nav && nav.data && idx < nav.data.length) {
                const nw = nav.data[idx];
                const upZ = nw & 0x0F;
                const lowZ = (nw & 0xF0) >>> 4;
                if (upZ > lowZ) {
                    if (entityZ <= lowZ) return lowD;
                    if (entityZ >= upZ) return upD;
                    return 0;
                }
                if (entityZ !== upZ) return 0;
            }
            return upD;
        };

        const halfSpanPx = Math.min(16, Math.max(3, spriteW * 0.25));
        const minCheckSx = Math.max(0, Math.floor((footX - halfSpanPx) / stSize));
        const maxCheckSx = Math.min(hgGrid.width - 1, Math.floor((footX + halfSpanPx) / stSize));

        let footDepthPx = 0;
        for (let cx = minCheckSx; cx <= maxCheckSx; cx++) {
            const d = readDepthAtZ(cx, sy);
            if (d > footDepthPx) footDepthPx = d;
        }

        let maxCoverPx = footDepthPx;
        const exactYFeet = Number(yFeet) || 0;
        for (let dr = 1; dr <= maxSouthRows; dr++) {
            const cy = sy + dr;
            if (cy >= hgGrid.height) break;
            let rowDepth = 0;
            for (let cx = minCheckSx; cx <= maxCheckSx; cx++) {
                const d = readDepthAtZ(cx, cy);
                if (d > rowDepth) rowDepth = d;
            }
            if (rowDepth <= 0) continue;
            const southRootY = (cy + 0.85) * stSize;
            const distSouth = Math.max(0, southRootY - exactYFeet);
            const projectedCover = Math.max(0, Math.round(rowDepth - distSouth));
            if (projectedCover > maxCoverPx) maxCoverPx = projectedCover;
        }

        const visualCoverPx = Math.max(0, Math.min(spriteH, maxCoverPx));
        const coverRatio = Math.round((visualCoverPx / spriteH) * 1000) / 1000;

        return {
            inFootGrass: footDepthPx > 0,
            footDepthPx,
            visualCoverPx,
            coverRatio,
            subX: sx,
            subY: sy
        };
    }

    // =========================================================================
    // ISOMORPHIC DETERMINISTIC CLUMP LATTICE KERNEL (`1:1` WITH `foliageClumpScatter.js`)
    // =========================================================================

    function hashSubCoord(subX, subY, salt = 0) {
        let h = (Math.imul(subX | 0, 374761393) + Math.imul(subY | 0, 668265263) + Math.imul(salt | 0, 1442695041)) | 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
        return (h ^ (h >>> 16)) >>> 0;
    }

    function pickWeightedClumpIndex(clumps, hashVal) {
        if (!Array.isArray(clumps) || clumps.length <= 1) return 0;
        let totalWeight = 0;
        for (let i = 0; i < clumps.length; i++) {
            totalWeight += Math.max(1, Number(clumps[i] && clumps[i].weight) || 100);
        }
        if (totalWeight <= 0) return hashVal % clumps.length;
        let roll = hashVal % totalWeight;
        for (let i = 0; i < clumps.length; i++) {
            const w = Math.max(1, Number(clumps[i] && clumps[i].weight) || 100);
            if (roll < w) return i;
            roll -= w;
        }
        return 0;
    }

    function extractMapMaterialsAndLayers(rawMapData) {
        if (!rawMapData || typeof rawMapData !== 'object') {
            return { materials: [], autotiles: [], passabilityGrid: null, isPre16: false, logicalLayers: [], baseTileSize: 32, cliffBrushHeight: 2 };
        }
        let materials = [];
        let autotiles = Array.isArray(rawMapData.autotiles) ? rawMapData.autotiles : [];
        let passabilityGrid = Array.isArray(rawMapData.passabilityGrid) ? rawMapData.passabilityGrid : null;
        let isPre16 = Boolean(rawMapData.isPreExpandedSubGrid);
        let baseTileSize = rawMapData.tileSize || rawMapData.tilewidth || 32;
        let cliffBrushHeight = rawMapData.cliffBrushHeight || 2;

        if (Array.isArray(rawMapData.materials)) {
            materials = rawMapData.materials;
        }
        if (Array.isArray(rawMapData.properties)) {
            for (let i = 0; i < rawMapData.properties.length; i++) {
                const p = rawMapData.properties[i];
                if (!p) continue;
                if (p.name === 'materials' && p.value && materials.length === 0) {
                    try { materials = typeof p.value === 'string' ? JSON.parse(p.value) : p.value; } catch (_) {}
                } else if (p.name === 'autotiles' && p.value && autotiles.length === 0) {
                    try { autotiles = typeof p.value === 'string' ? JSON.parse(p.value) : p.value; } catch (_) {}
                } else if (p.name === 'passabilityGrid' && p.value && !passabilityGrid) {
                    try { passabilityGrid = typeof p.value === 'string' ? JSON.parse(p.value) : p.value; } catch (_) {}
                } else if (p.name === 'baseTileSize' && p.value) {
                    baseTileSize = parseInt(p.value, 10) || baseTileSize;
                } else if (p.name === 'isPreExpandedSubGrid' && (p.value === true || p.value === 'true')) {
                    isPre16 = true;
                    if (baseTileSize <= 16) baseTileSize = 32;
                } else if (p.name === 'cliffBrushHeight' && p.value) {
                    cliffBrushHeight = parseInt(p.value, 10) || 2;
                }
            }
        }

        const logicalLayers = [];
        if (Array.isArray(rawMapData.layers)) {
            for (let i = 0; i < rawMapData.layers.length; i++) {
                const l = rawMapData.layers[i];
                if (!l || l.visible === false || l.type === 'objectgroup') continue;
                const lName = typeof l.name === 'string' ? l.name : '';
                if (lName.includes('__tw_z') || lName.includes('__tw_ground_overlays')) continue;
                let isSynth = false;
                let verts = l.terrainVertices || null;
                let elevVerts = l.elevationVertices || null;
                let cellMetaArr = null;
                if (Array.isArray(l.properties)) {
                    for (let pi = 0; pi < l.properties.length; pi++) {
                        const lp = l.properties[pi];
                        if (!lp) continue;
                        if (lp.name === '__twSynthesizedSubLayer' && (lp.value === true || lp.value === 'true')) {
                            isSynth = true;
                            break;
                        }
                        if (lp.name === 'terrainVertices' && lp.value && !verts) {
                            try { verts = typeof lp.value === 'string' ? JSON.parse(lp.value) : lp.value; } catch (_) {}
                        }
                        if (lp.name === 'elevationVertices' && lp.value && !elevVerts) {
                            try { elevVerts = typeof lp.value === 'string' ? JSON.parse(lp.value) : lp.value; } catch (_) {}
                        }
                        if (lp.name === 'twCellMeta' && lp.value && !cellMetaArr) {
                            try { cellMetaArr = typeof lp.value === 'string' ? JSON.parse(lp.value) : lp.value; } catch (_) {}
                        }
                    }
                }
                if (isSynth) continue;
                let cellMetaByCoord = null;
                if (Array.isArray(cellMetaArr) && cellMetaArr.length > 0) {
                    cellMetaByCoord = new Map();
                    for (let ci = 0; ci < cellMetaArr.length; ci++) {
                        const ce = cellMetaArr[ci];
                        if (ce && typeof ce.c === 'number' && typeof ce.r === 'number') {
                            cellMetaByCoord.set(`${ce.c},${ce.r}`, ce);
                        }
                    }
                }
                logicalLayers.push({ rawLayer: l, terrainVertices: verts, elevationVertices: elevVerts, cellMetaByCoord });
            }
        }
        return {
            materials: Array.isArray(materials) ? materials : [],
            autotiles: Array.isArray(autotiles) ? autotiles : [],
            passabilityGrid: Array.isArray(passabilityGrid) ? passabilityGrid : null,
            isPre16,
            logicalLayers,
            baseTileSize: Math.max(16, baseTileSize),
            cliffBrushHeight: Math.max(1, Math.min(8, cliffBrushHeight))
        };
    }

    function computeInterleavedDepth(yFeet, renderZ, mapHeightPx, baseDepth, step) {
        const safeMapH = Math.max(1, Number(mapHeightPx) || 16384);
        const yNorm = Math.max(0, Math.min(safeMapH, Number(yFeet) || 0)) / (safeMapH + 1);
        return baseDepth + renderZ * step + 0.20 * step + yNorm * (0.35 * step);
    }

    /**
     * Synthesizes a reusable `16x16` white/grayscale pixel-art jagged blade-crown texture once per Phaser scene
     * so `sprite.setTint(biomeGreenInt)` renders crisp GBA-style grass crowns over opaque tiles with 0 batch breaks!
     */
    function ensureProceduralCrownTexture(scene, texKey = '__tw_hg_blade_crown_16') {
        if (!scene || !scene.textures || typeof scene.textures.exists !== 'function') return null;
        if (scene.textures.exists(texKey)) return texKey;
        if (typeof scene.textures.createCanvas !== 'function') return null;

        const cTex = scene.textures.createCanvas(texKey, 16, 16);
        if (!cTex || !cTex.context) return null;
        const ctx = cTex.context;
        ctx.clearRect(0, 0, 16, 16);

        for (let x = 0; x < 16; x++) {
            const prof = JAGGED_BLADE_PROFILE_16[x];
            const bladeH = Math.max(3, Math.round(15 * prof));
            const rootH = Math.max(1, Math.floor(bladeH * 0.38));
            const midH = Math.max(1, bladeH - rootH - 2);

            ctx.fillStyle = '#526860';
            ctx.fillRect(x, 16 - rootH, 1, rootH);

            ctx.fillStyle = '#b4d8be';
            ctx.fillRect(x, 16 - rootH - midH, 1, midH);

            ctx.fillStyle = '#ffffff';
            ctx.fillRect(x, 16 - bladeH, 1, 2);
        }
        if (typeof cTex.refresh === 'function') cTex.refresh();
        return texKey;
    }

    /**
     * Creates a Zero-GC, Zero-Batch-Break Pooled High Grass & Camera-Frustum Clump Scatter Controller for Phaser 3.
     */
    function createHighGrassOverlay(scene, map, options = {}) {
        const rawMapData = (scene && scene.cache && scene.cache.tilemap && map && map.key && scene.cache.tilemap.get(map.key)?.data) || map;
        const hgGrid = options.hgGrid ? decodeHighGrass16(options.hgGrid) : decodeHighGrass16(rawMapData);

        const maxPoolSize = Math.max(8, Math.min(256, options.maxPoolSize || 64));
        const maxCameraClumps = Math.max(16, Math.min(2048, options.maxCameraClumps || 768));
        const defaultWadeStyle = options.wadeStyle || 'crown';
        const hasExplicitDefaultTint = options.defaultTint !== undefined;
        const defaultTint = hasExplicitDefaultTint ? options.defaultTint : 0x2ecc71;
        const nav = options.nav || null;
        const baseDepth = options.baseDepth || 0;
        const elevationDepthStep = options.elevationDepthStep !== undefined ? options.elevationDepthStep : 100;
        const mapHeightPx = options.mapHeightPx ||
            (hgGrid ? hgGrid.mapHeightPx : ((nav && nav.mapHeightPx) || (map && map.heightInPixels) || 16384));
        const expandedSubLayers = Array.isArray(options.expandedSubLayers) ? options.expandedSubLayers : null;
        const crownTexKey = ensureProceduralCrownTexture(scene);

        // Per-entity WeakMap free-list AOI sprite pool (classic 16x16 Mode A/B crowns)
        const pool = [];
        const slotOwners = [];
        const freeIndices = [];
        const activeIndicesSet = new Set();
        let entitySlotsMap = new WeakMap();
        const destroyHookedEntities = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
        let lastFrameStamp = -1;

        // =====================================================================
        // OPTION #2: PACKED CLUMP ATLAS & CAMERA-FRUSTUM SPATIAL POOL (`RT2-01/06`)
        // =====================================================================
        const parsedMeta = extractMapMaterialsAndLayers(rawMapData);
        const clumpMaterials = parsedMeta.materials.filter(m =>
            m && Array.isArray(m.scatterClumps) && m.scatterClumps.length > 0 &&
            (m.isBush === true || (m.isBush === undefined && (m.aiMaterial === 'tall_grass' || m.aiMaterial === 'bush')))
        );
        const clumpMaterialVertexSet = new Set(clumpMaterials.map(m => m.vertexVal));
        const matByVertexVal = new Map();
        const clumpMatByAutotileId = new Map();
        for (let i = 0; i < parsedMeta.materials.length; i++) {
            const m = parsedMeta.materials[i];
            if (!m) continue;
            if (typeof m.vertexVal === 'number') matByVertexVal.set(m.vertexVal, m);
            if (Array.isArray(m.autotileIds) && Array.isArray(m.scatterClumps) && m.scatterClumps.length > 0) {
                for (let ai = 0; ai < m.autotileIds.length; ai++) {
                    clumpMatByAutotileId.set(m.autotileIds[ai], m);
                }
            }
        }

        // Pre-index explicit `isBush` & `overhang` GIDs from `rawMapData.tilesets` so upper-layer road checks & Mode A cutouts know tile semantics
        const bushGidSet = new Set();
        const nonBushOverhangGidSet = new Set();
        let hasAnyExplicitTileMeta = false;
        if (rawMapData && Array.isArray(rawMapData.tilesets)) {
            for (let ti = 0; ti < rawMapData.tilesets.length; ti++) {
                const ts = rawMapData.tilesets[ti];
                if (!ts || !Array.isArray(ts.tiles) || ts.tiles.length === 0) continue;
                const fg = ts.firstgid || 1;
                for (let ei = 0; ei < ts.tiles.length; ei++) {
                    const te = ts.tiles[ei];
                    if (!te || !Array.isArray(te.properties)) continue;
                    hasAnyExplicitTileMeta = true;
                    let isB = false;
                    let isOvh = false;
                    for (let pi = 0; pi < te.properties.length; pi++) {
                        const pr = te.properties[pi];
                        if (!pr) continue;
                        if (pr.name === 'isBush' && (pr.value === true || pr.value === 'true')) isB = true;
                        if (pr.name === 'aiMaterial' && (pr.value === 'tall_grass' || pr.value === 'bush')) isB = true;
                        if (pr.name === 'passable' && pr.value === 'overhang') isOvh = true;
                    }
                    if (isB) bushGidSet.add(fg + (te.id | 0));
                    else if (isOvh) nonBushOverhangGidSet.add(fg + (te.id | 0));
                }
            }
        }

        const hasScatterClumps = Boolean(hgGrid && hgGrid.hasAnyHighGrass && clumpMaterials.length > 0);
        let clumpAtlasKey = null;
        const clumpFrameKeyByRefSig = new Map();
        const cameraPool = [];
        const freeCameraIndices = [];
        const activeCameraClumpsByKey = new Map(); // slotKey -> { poolIdx, clump, frameName }
        const trackedEntitiesThisFrame = [];
        let maxClumpCanopyPx = 32;

        function buildClumpRefSig(cRef) {
            if (!cRef) return '';
            return cRef.kind === 'collection'
                ? `coll:${cRef.tilesetId || ''}:${cRef.tilesetName || ''}:${cRef.imageId || ''}:${cRef.tileId ?? ''}`
                : `strip:${cRef.tilesetId || ''}:${cRef.tilesetName || ''}:${cRef.sx || 0},${cRef.sy || 0},${cRef.sw || cRef.width || 64}x${cRef.sh || cRef.height || 112}`;
        }

        if (hasScatterClumps && scene && scene.textures && typeof scene.textures.createCanvas === 'function') {
            const uniqueEntries = [];
            for (let mi = 0; mi < clumpMaterials.length; mi++) {
                const scList = clumpMaterials[mi].scatterClumps;
                for (let ci = 0; ci < scList.length; ci++) {
                    const cRef = scList[ci];
                    if (!cRef) continue;
                    const h = Math.max(16, Number(cRef.height || cRef.sh) || 112);
                    if (h > maxClumpCanopyPx) maxClumpCanopyPx = h;
                    const sig = buildClumpRefSig(cRef);
                    if (!clumpFrameKeyByRefSig.has(sig)) {
                        const frameName = `clump_${uniqueEntries.length}`;
                        clumpFrameKeyByRefSig.set(sig, frameName);
                        uniqueEntries.push({ sig, frameName, cRef });
                    }
                }
            }

            if (uniqueEntries.length > 0) {
                const mapTag = (map && map.key) ? String(map.key) : String(++_clumpAtlasSeq);
                clumpAtlasKey = options.clumpAtlasKey || `__tw_clump_atlas_${mapTag}`;
                if (typeof scene.textures.exists === 'function' && scene.textures.exists(clumpAtlasKey) && typeof scene.textures.remove === 'function') {
                    scene.textures.remove(clumpAtlasKey);
                }

                // Pack all clump frames side-by-side (2px gutter preventing WebGL linear-filter bleed) onto 1 CanvasTexture
                let atlasW = 2;
                let atlasH = 16;
                for (let i = 0; i < uniqueEntries.length; i++) {
                    const c = uniqueEntries[i].cRef;
                    const fw = Math.max(4, Number(c.sw || c.width) || 64);
                    const fh = Math.max(4, Number(c.sh || c.height) || 112);
                    uniqueEntries[i].atlasX = atlasW;
                    uniqueEntries[i].atlasY = 1;
                    uniqueEntries[i].fw = fw;
                    uniqueEntries[i].fh = fh;
                    atlasW += fw + 2;
                    if (fh + 2 > atlasH) atlasH = fh + 2;
                }

                const atlasTex = scene.textures.createCanvas(clumpAtlasKey, atlasW, atlasH);
                const atlasCtx = atlasTex && atlasTex.context;
                if (atlasCtx) {
                    if (options.pixelArt !== false) atlasCtx.imageSmoothingEnabled = false;
                    if (typeof atlasCtx.clearRect === 'function') atlasCtx.clearRect(0, 0, atlasW, atlasH);
                }
                if (options.pixelArt !== false && atlasTex && typeof atlasTex.setFilter === 'function') {
                    try { atlasTex.setFilter(1); } catch (_) {}
                }

                const rawTilesets = (rawMapData && Array.isArray(rawMapData.tilesets)) ? rawMapData.tilesets : [];
                const findRawTileset = (cRef) => {
                    return rawTilesets.find(t => {
                        if (!t) return false;
                        if (cRef.tilesetName && t.name && String(t.name).toLowerCase() === String(cRef.tilesetName).toLowerCase()) return true;
                        if (t.id && t.id === cRef.tilesetId) return true;
                        if (Array.isArray(t.properties)) {
                            return t.properties.some(p => p && p.name === 'tilesetId' && String(p.value) === String(cRef.tilesetId));
                        }
                        return false;
                    }) || null;
                };

                const blitEntryToAtlas = (entry, srcImg, sx, sy, sw, sh) => {
                    if (atlasCtx && srcImg && typeof atlasCtx.drawImage === 'function') {
                        try {
                            if (options.pixelArt !== false) atlasCtx.imageSmoothingEnabled = false;
                            atlasCtx.clearRect(entry.atlasX, entry.atlasY, entry.fw, entry.fh);
                            atlasCtx.drawImage(srcImg, sx, sy, sw, sh, entry.atlasX, entry.atlasY, entry.fw, entry.fh);
                        } catch (_) {}
                    }
                    if (atlasTex && typeof atlasTex.add === 'function') {
                        const already = typeof atlasTex.has === 'function'
                            ? atlasTex.has(entry.frameName)
                            : Boolean(atlasTex.frames && atlasTex.frames[entry.frameName]);
                        if (!already) {
                            try { atlasTex.add(entry.frameName, 0, entry.atlasX, entry.atlasY, entry.fw, entry.fh); } catch (_) {}
                        }
                    }
                    if (atlasTex && typeof atlasTex.refresh === 'function') atlasTex.refresh();
                    if (options.pixelArt !== false && atlasTex && typeof atlasTex.setFilter === 'function') {
                        try { atlasTex.setFilter(1); } catch (_) {}
                    }
                    // Re-sync any live camera pool sprites already referencing this frame after async base64 `onload` (`RT2-06`),
                    // preserving tapered `drawW x drawH` display size & horizontal flip in real Phaser 3 WebGL/Canvas!
                    activeCameraClumpsByKey.forEach((slot) => {
                        if (slot.frameName === entry.frameName && cameraPool[slot.poolIdx]) {
                            const spr = cameraPool[slot.poolIdx];
                            const cl = slot.clump;
                            if (typeof spr.setTexture === 'function') spr.setTexture(clumpAtlasKey, entry.frameName);
                            if (cl) {
                                if (typeof spr.setFlipX === 'function') spr.setFlipX(Boolean(cl.flipH));
                                else spr.flipX = Boolean(cl.flipH);
                                if (typeof spr.setDisplaySize === 'function') {
                                    spr.setDisplaySize(cl.drawW, cl.drawH);
                                } else if (typeof spr.setScale === 'function') {
                                    spr.setScale(cl.drawW / Math.max(1, entry.fw), cl.drawH / Math.max(1, entry.fh));
                                }
                            }
                        }
                    });
                };

                for (let i = 0; i < uniqueEntries.length; i++) {
                    const entry = uniqueEntries[i];
                    const cRef = entry.cRef;
                    // Register frame slot immediately so even headless mock scenes batch onto `clumpAtlasKey`
                    if (atlasTex && typeof atlasTex.add === 'function') {
                        try { atlasTex.add(entry.frameName, 0, entry.atlasX, entry.atlasY, entry.fw, entry.fh); } catch (_) {}
                    }

                    const rawTs = findRawTileset(cRef);
                    if (cRef.kind !== 'collection') {
                        const texName = cRef.tilesetName || (rawTs && rawTs.name) || cRef.tilesetId;
                        const phaserTex = (texName && typeof scene.textures.get === 'function') ? scene.textures.get(texName) : null;
                        const srcImg = phaserTex && phaserTex.key !== '__MISSING'
                            ? (typeof phaserTex.getSourceImage === 'function'
                                ? phaserTex.getSourceImage()
                                : ((phaserTex.source && phaserTex.source[0] && phaserTex.source[0].image) || (phaserTex.context && phaserTex.context.canvas)))
                            : (rawTs && rawTs.image && typeof rawTs.image === 'object' ? rawTs.image : null);

                        if (srcImg) {
                            blitEntryToAtlas(entry, srcImg, cRef.sx || 0, cRef.sy || 0, entry.fw, entry.fh);
                        } else if (rawTs) {
                            const dataUrl = rawTs.dataUrl ||
                                (Array.isArray(rawTs.properties) && rawTs.properties.find(p => p && p.name === '__imageData')?.value) || '';
                            if (dataUrl && typeof Image !== 'undefined') {
                                const asyncImg = new Image();
                                asyncImg.onload = () => blitEntryToAtlas(entry, asyncImg, cRef.sx || 0, cRef.sy || 0, entry.fw, entry.fh);
                                asyncImg.src = dataUrl;
                            }
                        }
                    } else if (rawTs) {
                        // Collection clump: check Native `rawTs.images[]`, preloaded Phaser texture, or `.tmj` `rawTs.tiles[].properties(__imageData)`
                        let matchedDataUrl = '';
                        let directImg = null;
                        if (Array.isArray(rawTs.images)) {
                            const im = rawTs.images.find(x => x && (String(x.id) === String(cRef.imageId) || (cRef.imageName && x.name === cRef.imageName) || (typeof cRef.tileId === 'number' && x.tileId === cRef.tileId)));
                            if (im) {
                                directImg = im.image || null;
                                matchedDataUrl = im.dataUrl || '';
                            }
                        }
                        if (!directImg && !matchedDataUrl && Array.isArray(rawTs.tiles)) {
                            const te = rawTs.tiles.find(t => {
                                if (!t) return false;
                                if (typeof cRef.tileId === 'number' && t.id === cRef.tileId) return true;
                                if (Array.isArray(t.properties)) {
                                    return t.properties.some(p => p && (
                                        (p.name === 'imageId' && String(p.value) === String(cRef.imageId)) ||
                                        (p.name === 'name' && cRef.imageName && String(p.value) === String(cRef.imageName))
                                    ));
                                }
                                return false;
                            });
                            if (te && Array.isArray(te.properties)) {
                                matchedDataUrl = te.properties.find(p => p && p.name === '__imageData')?.value || '';
                            }
                        }
                        if (!directImg && cRef.imageName && typeof scene.textures.get === 'function') {
                            const pTex = scene.textures.get(cRef.imageName);
                            if (pTex && pTex.key !== '__MISSING') {
                                directImg = typeof pTex.getSourceImage === 'function' ? pTex.getSourceImage() : null;
                            }
                        }
                        if (directImg) {
                            const sw = directImg.naturalWidth || directImg.width || entry.fw;
                            const sh = directImg.naturalHeight || directImg.height || entry.fh;
                            blitEntryToAtlas(entry, directImg, 0, 0, sw, sh);
                        } else if (matchedDataUrl && typeof Image !== 'undefined') {
                            const asyncImg = new Image();
                            asyncImg.onload = () => {
                                const sw = asyncImg.naturalWidth || asyncImg.width || entry.fw;
                                const sh = asyncImg.naturalHeight || asyncImg.height || entry.fh;
                                blitEntryToAtlas(entry, asyncImg, 0, 0, sw, sh);
                            };
                            asyncImg.src = matchedDataUrl;
                        }
                    }
                }
                if (atlasTex && typeof atlasTex.refresh === 'function') atlasTex.refresh();
            }
        }

        function resolveRuntimeSubCellOwner(sx, sy) {
            if (!hgGrid || sx < 0 || sy < 0 || sx >= hgGrid.width || sy >= hgGrid.height) return null;
            const idx = sy * hgGrid.width + sx;
            const hw = hgGrid.data[idx] || 0;
            if (!hw) return null;

            let tierZ = 0;
            if (nav && nav.data && idx < nav.data.length) {
                const nw = nav.data[idx] || 0;
                const trans = (nw & 0x1C00) >>> 10;
                if (trans === 1 || trans === 2 || trans === 3) return null;
                const upZ = nw & 0x0F;
                const lowZ = (nw & 0xF0) >>> 4;
                const upD = hw & 0x003F;
                const lowD = (hw & 0x0FC0) >>> 6;
                if (upZ > lowZ) {
                    if (upD > 0 && !(nw & (1 << 8))) tierZ = upZ;
                    else if (lowD > 0 && !(nw & (1 << 9))) tierZ = lowZ;
                    else return null;
                } else {
                    if (upD <= 0 || (nw & (1 << 8))) return null;
                    tierZ = upZ;
                }
            }

            const c = sx >> 1;
            const r = sy >> 1;
            const dx = sx & 1;
            const dy = sy & 1;

            // Scan topmost-to-bottommost logical layer's `terrainVertices` (and `twCellMeta` autotiles) for a clump-bearing material
            for (let li = parsedMeta.logicalLayers.length - 1; li >= 0; li--) {
                const lEntry = parsedMeta.logicalLayers[li];
                const verts = lEntry.terrainVertices;
                if (Array.isArray(verts) && verts[r + dy]) {
                    const vVal = verts[r + dy][c + dx] || 0;
                    if (!(li > 0 && vVal === 0)) {
                        const mat = matByVertexVal.get(vVal);
                        if (mat && clumpMaterialVertexSet.has(mat.vertexVal)) {
                            return { mat, tierZ, layerIndex: li };
                        }
                    }
                }
                if (lEntry.cellMetaByCoord) {
                    const ce = lEntry.cellMetaByCoord.get(`${c},${r}`);
                    if (ce && !ce.io && ce.a && clumpMatByAutotileId.has(ce.a)) {
                        return { mat: clumpMatByAutotileId.get(ce.a), tierZ, layerIndex: li };
                    }
                }
            }
            if (expandedSubLayers && expandedSubLayers.length > 0) {
                for (let eli = expandedSubLayers.length - 1; eli >= 0; eli--) {
                    const verts = expandedSubLayers[eli] && expandedSubLayers[eli].terrainVertices;
                    if (!Array.isArray(verts) || !verts[r + dy]) continue;
                    const vVal = verts[r + dy][c + dx] || 0;
                    const mat = matByVertexVal.get(vVal);
                    if (mat && clumpMaterialVertexSet.has(mat.vertexVal)) {
                        return { mat, tierZ, layerIndex: Math.min(eli, Math.max(0, parsedMeta.logicalLayers.length - 1)) };
                    }
                }
            }
            return clumpMaterials.length === 1 ? { mat: clumpMaterials[0], tierZ, layerIndex: 0 } : null;
        }

        function isRuntimeMaterialBush(m) {
            if (!m || m.isWall || m.isCliff || m.isWallpaper) return false;
            return m.isBush === true || (m.isBush === undefined && (m.aiMaterial === 'tall_grass' || m.aiMaterial === 'bush'));
        }

        function isRuntimeGrassAtTier(sx, sy, tierZ) {
            if (!hgGrid || sx < 0 || sy < 0 || sx >= hgGrid.width || sy >= hgGrid.height) return false;
            const idx = sy * hgGrid.width + sx;
            const hw = hgGrid.data[idx] || 0;
            if (!hw) return false;
            if (nav && nav.data && idx < nav.data.length) {
                const nw = nav.data[idx] || 0;
                const trans = (nw & 0x1C00) >>> 10;
                if (trans === 1 || trans === 2 || trans === 3) return false;
                const upZ = nw & 0x0F;
                const lowZ = (nw & 0xF0) >>> 4;
                if (upZ > lowZ) {
                    if (tierZ === upZ) return (hw & 0x003F) > 0 && !(nw & (1 << 8));
                    if (tierZ === lowZ) return ((hw & 0x0FC0) >>> 6) > 0 && !(nw & (1 << 9));
                    return false;
                }
                return tierZ === upZ && (hw & 0x003F) > 0 && !(nw & (1 << 8));
            }
            return tierZ === 0 && (hw & 0x003F) > 0;
        }

        /**
         * 1:1 Runtime Mirror of `foliageClumpScatter.js#isHardObstacleOrRoadNeighbor` (`RT2-08` & `RT2-11`):
         * Inspects `nav`, `passabilityGrid` (`Solid X`), upper `logicalLayers` (both `terrainVertices` and `rawLayer.data`
         * road/floor GIDs), and the owning layer's `terrainVertices` so Phaser & Editor produce identical `xRoot` containment!
         */
        function isRuntimeHardNeighbor(sx, sy, tierZ, ownerLayerIdx = 0) {
            if (!hgGrid || sx < 0 || sy < 0 || sx >= hgGrid.width || sy >= hgGrid.height) return false;
            const idx = sy * hgGrid.width + sx;
            if (nav && nav.data && idx < nav.data.length) {
                const nw = nav.data[idx] || 0;
                const trans = (nw & 0x1C00) >>> 10;
                if (trans === 1 || trans === 2 || trans === 3) return true;
                const upZ = nw & 0x0F;
                const lowZ = (nw & 0xF0) >>> 4;
                if (upZ > lowZ) {
                    if (tierZ === upZ && (nw & (1 << 8))) return true;
                    if (tierZ === lowZ && (nw & (1 << 9))) return true;
                } else if (upZ !== tierZ || (nw & (1 << 8))) {
                    return true;
                }
            }
            const c = sx >> 1, r = sy >> 1, dx = sx & 1, dy = sy & 1;
            if (parsedMeta.passabilityGrid && parsedMeta.passabilityGrid[r] && (parsedMeta.passabilityGrid[r][c] | 0) === 2) {
                return true;
            }
            // Check upper logical layers for stamped cobblestone roads, floors, or non-bush Dual-Grid paths
            for (let u = ownerLayerIdx + 1; u < parsedMeta.logicalLayers.length; u++) {
                const uEntry = parsedMeta.logicalLayers[u];
                if (!uEntry) continue;
                const uVerts = uEntry.terrainVertices;
                const hasUVerts = Array.isArray(uVerts) && Boolean(uVerts[r + dy]);
                if (hasUVerts) {
                    const uv = uVerts[r + dy][c + dx] || 0;
                    if (uv > 0) {
                        const uMat = matByVertexVal.get(uv);
                        if (uMat && !isRuntimeMaterialBush(uMat)) return true;
                    }
                }
                const rawL = uEntry.rawLayer;
                if (rawL && Array.isArray(rawL.data) && !hasUVerts) {
                    const ce = uEntry.cellMetaByCoord ? uEntry.cellMetaByCoord.get(`${c},${r}`) : null;
                    if (ce && (ce.io || ce.pm)) continue;
                    const lCol = parsedMeta.isPre16 ? sx : c;
                    const lRow = parsedMeta.isPre16 ? sy : r;
                    const lW = rawL.width || (parsedMeta.isPre16 ? hgGrid.width : (hgGrid.width >> 1));
                    const gid = (rawL.data[lRow * lW + lCol] >>> 0) & 0x1FFFFFFF;
                    if (gid > 0 && !nonBushOverhangGidSet.has(gid) && !bushGidSet.has(gid)) {
                        return true;
                    }
                } else if (rawL && Array.isArray(rawL.data) && hasUVerts) {
                    // Upper Dual-Grid layer may also carry stamped static road cells (`!ce.d && !ce.io && !ce.a`)
                    const ce = uEntry.cellMetaByCoord ? uEntry.cellMetaByCoord.get(`${c},${r}`) : null;
                    if (!ce) {
                        const lCol = parsedMeta.isPre16 ? sx : c;
                        const lRow = parsedMeta.isPre16 ? sy : r;
                        const lW = rawL.width || (parsedMeta.isPre16 ? hgGrid.width : (hgGrid.width >> 1));
                        const gid = (rawL.data[lRow * lW + lCol] >>> 0) & 0x1FFFFFFF;
                        if (gid > 0 && (uVerts[r + dy][c + dx] || 0) === 0 && !nonBushOverhangGidSet.has(gid) && !bushGidSet.has(gid)) {
                            return true;
                        }
                    }
                }
            }
            const ownerLayer = parsedMeta.logicalLayers[ownerLayerIdx] || parsedMeta.logicalLayers[0];
            if (ownerLayer && Array.isArray(ownerLayer.terrainVertices) && ownerLayer.terrainVertices[r + dy]) {
                const vVal = ownerLayer.terrainVertices[r + dy][c + dx] || 0;
                const vMat = matByVertexVal.get(vVal);
                if (vMat) {
                    if (vMat.isWall || vMat.isCliff || vMat.isWallpaper) return true;
                    if (vMat.aiMaterial === 'water_source' || vMat.aiMaterial === 'boulder' || vMat.aiMaterial === 'cliff_wall') return true;
                    return vVal !== 0;
                }
                return vVal !== 0;
            }
            return true;
        }

        function collectRuntimeClumpsInMacroRect(minMc, minMr, maxMc, maxMr) {
            if (!hgGrid || !hasScatterClumps) return [];
            const stSize = Math.max(8, hgGrid.subTileSize || 16);
            const subW = hgGrid.width;
            const subH = hgGrid.height;
            const cliffWallUnitPx = parsedMeta.cliffBrushHeight * parsedMeta.baseTileSize;
            const out = [];
            const groups = [];

            for (let mr = minMr; mr <= maxMr; mr++) {
                const sy0 = mr * 2;
                if (sy0 >= subH || sy0 + 1 < 0) continue;
                for (let mc = minMc; mc <= maxMc; mc++) {
                    const sx0 = mc * 2;
                    if (sx0 >= subW || sx0 + 1 < 0) continue;
                    groups.length = 0;

                    for (let dy = 0; dy <= 1; dy++) {
                        const sy = sy0 + dy;
                        if (sy < 0 || sy >= subH) continue;
                        for (let dx = 0; dx <= 1; dx++) {
                            const sx = sx0 + dx;
                            if (sx < 0 || sx >= subW) continue;
                            const owner = resolveRuntimeSubCellOwner(sx, sy);
                            if (!owner || !isRuntimeGrassAtTier(sx, sy, owner.tierZ)) continue;
                            let grp = null;
                            for (let gi = 0; gi < groups.length; gi++) {
                                if (groups[gi].tierZ === owner.tierZ) {
                                    grp = groups[gi];
                                    break;
                                }
                            }
                            if (!grp) {
                                grp = { mat: owner.mat, hasMultipleMats: false, tierZ: owner.tierZ, layerIndex: owner.layerIndex || 0, subs: [] };
                                groups.push(grp);
                            } else if (grp.mat !== owner.mat) {
                                grp.hasMultipleMats = true;
                            }
                            grp.subs.push({ sx, sy, mat: owner.mat, layerIndex: owner.layerIndex || 0 });
                        }
                    }

                    for (let gi = 0; gi < groups.length; gi++) {
                        const grp = groups[gi];
                        const tierZ = grp.tierZ;
                        const subs = grp.subs;
                        const activeCount = subs.length;
                        const pickedSub = grp.hasMultipleMats
                            ? subs[hashSubCoord(sx0, sy0, tierZ * 131 + 17) % activeCount]
                            : subs[0];
                        const mat = grp.hasMultipleMats ? pickedSub.mat : grp.mat;
                        const ownerLayerIdx = pickedSub ? (pickedSub.layerIndex || 0) : (grp.layerIndex || 0);
                        const density = mat.scatterDensity || 'normal';
                        const edgeTaper = mat.edgeTaper !== false;
                        const h0 = hashSubCoord(sx0, sy0, (mat.vertexVal || 0) * 131 + tierZ * 17);
                        const h1 = hashSubCoord(sx0 + 1, sy0 + 1, (mat.vertexVal || 0) * 977 + 53);

                        const hasWest = isRuntimeGrassAtTier(sx0 - 2, sy0, tierZ) || isRuntimeGrassAtTier(sx0 - 2, sy0 + 1, tierZ);
                        const hasEast = isRuntimeGrassAtTier(sx0 + 3, sy0, tierZ) || isRuntimeGrassAtTier(sx0 + 3, sy0 + 1, tierZ);
                        const hasNorth = isRuntimeGrassAtTier(sx0, sy0 - 2, tierZ) || isRuntimeGrassAtTier(sx0 + 1, sy0 - 2, tierZ);
                        const hasSouth = isRuntimeGrassAtTier(sx0, sy0 + 3, tierZ) || isRuntimeGrassAtTier(sx0 + 1, sy0 + 3, tierZ);
                        const isDeepInterior = activeCount === 4 && hasWest && hasEast && hasNorth && hasSouth;

                        if (density === 'sparse' && isDeepInterior && (h0 % 100) >= 58) continue;

                        let sumX = 0, sumY = 0;
                        let minSx = subs[0].sx, maxSx = subs[0].sx, minSy = subs[0].sy, maxSy = subs[0].sy;
                        for (let si = 0; si < activeCount; si++) {
                            const s = subs[si];
                            sumX += (s.sx + 0.5) * stSize;
                            sumY += (s.sy + 0.78) * stSize;
                            if (s.sx < minSx) minSx = s.sx;
                            if (s.sx > maxSx) maxSx = s.sx;
                            if (s.sy < minSy) minSy = s.sy;
                            if (s.sy > maxSy) maxSy = s.sy;
                        }
                        const baseX = sumX / activeCount;
                        const baseY = (sumY / activeCount) + (activeCount >= 3 ? ((mc & 1) ? 3.5 : -3.5) : 0);

                        const emitClump = (seedA, seedB, extraOffX, extraOffY, scaleMult, ordinal) => {
                            const clumpIdx = pickWeightedClumpIndex(mat.scatterClumps, seedA);
                            const clumpRef = mat.scatterClumps[clumpIdx];
                            if (!clumpRef) return;

                            const isCore = activeCount >= 2;
                            const naturalVar = 0.96 + ((seedB % 9) * 0.01);
                            const baseScale = isCore ? (naturalVar * scaleMult) : ((edgeTaper ? 0.60 : 0.90) * scaleMult);
                            let drawW = Math.max(8, Math.round((Number(clumpRef.width || clumpRef.sw) || 64) * baseScale));
                            let drawH = Math.max(8, Math.round((Number(clumpRef.height || clumpRef.sh) || 112) * baseScale));

                            let jx = ((seedA >>> 8) % 11) - 5 + extraOffX;
                            let jy = ((seedB >>> 8) % 7) - 3 + extraOffY;

                            const westOpen = isRuntimeGrassAtTier(minSx - 1, minSy, tierZ) || isRuntimeGrassAtTier(minSx - 1, maxSy, tierZ);
                            const eastOpen = isRuntimeGrassAtTier(maxSx + 1, minSy, tierZ) || isRuntimeGrassAtTier(maxSx + 1, maxSy, tierZ);
                            const southOpen = isRuntimeGrassAtTier(minSx, maxSy + 1, tierZ) || isRuntimeGrassAtTier(maxSx, maxSy + 1, tierZ);
                            const northOpen = isRuntimeGrassAtTier(minSx, minSy - 1, tierZ) || isRuntimeGrassAtTier(maxSx, minSy - 1, tierZ);

                            if (!westOpen && eastOpen) jx = Math.abs(jx) + 4;
                            else if (!eastOpen && westOpen) jx = -Math.abs(jx) - 4;
                            if (!southOpen && northOpen) jy = -Math.abs(jy) - 2;
                            else if (!northOpen && southOpen) jy = Math.abs(jy) + 2;

                            let xRoot = Math.round(baseX + jx);
                            let yRoot = Math.round(baseY + jy);

                            const maxLatSteps = Math.max(1, Math.ceil((drawW * 0.5) / stSize) + 1);
                            let hardWestWallPx = null;
                            for (let stepW = 1; stepW <= maxLatSteps; stepW++) {
                                const csx = minSx - stepW;
                                const grassHere = isRuntimeGrassAtTier(csx, minSy, tierZ) || isRuntimeGrassAtTier(csx, maxSy, tierZ);
                                if (!grassHere && (isRuntimeHardNeighbor(csx, minSy, tierZ, ownerLayerIdx) || isRuntimeHardNeighbor(csx, maxSy, tierZ, ownerLayerIdx))) {
                                    hardWestWallPx = (csx + 1) * stSize;
                                    break;
                                }
                            }
                            let hardEastWallPx = null;
                            for (let stepE = 1; stepE <= maxLatSteps; stepE++) {
                                const csx = maxSx + stepE;
                                const grassHere = isRuntimeGrassAtTier(csx, minSy, tierZ) || isRuntimeGrassAtTier(csx, maxSy, tierZ);
                                if (!grassHere && (isRuntimeHardNeighbor(csx, minSy, tierZ, ownerLayerIdx) || isRuntimeHardNeighbor(csx, maxSy, tierZ, ownerLayerIdx))) {
                                    hardEastWallPx = csx * stSize;
                                    break;
                                }
                            }
                            const southHard = !southOpen && (isRuntimeHardNeighbor(minSx, maxSy + 1, tierZ, ownerLayerIdx) || isRuntimeHardNeighbor(maxSx, maxSy + 1, tierZ, ownerLayerIdx));

                            const westBorderPx = minSx * stSize;
                            const eastBorderPx = (maxSx + 1) * stSize;
                            const southBorderPx = (maxSy + 1) * stSize;

                            if (hardWestWallPx !== null && hardEastWallPx !== null) {
                                const corridorW = Math.max(12, hardEastWallPx - hardWestWallPx);
                                if (drawW > corridorW) drawW = corridorW;
                                const minC = Math.ceil(hardWestWallPx + drawW * 0.5);
                                const maxC = Math.floor(hardEastWallPx - drawW * 0.5);
                                xRoot = minC <= maxC
                                    ? Math.max(minC, Math.min(maxC, xRoot))
                                    : Math.round((hardWestWallPx + hardEastWallPx) * 0.5);
                            } else if (hardWestWallPx !== null) {
                                xRoot = Math.max(xRoot, Math.ceil(hardWestWallPx + drawW * 0.5));
                            } else if (hardEastWallPx !== null) {
                                xRoot = Math.min(xRoot, Math.floor(hardEastWallPx - drawW * 0.5));
                            } else {
                                if (!westOpen) xRoot = Math.max(xRoot, Math.ceil(westBorderPx + drawW * 0.5 - 6));
                                if (!eastOpen) xRoot = Math.min(xRoot, Math.floor(eastBorderPx - drawW * 0.5 + 6));
                            }
                            if (southHard) yRoot = Math.min(yRoot, southBorderPx - 2);
                            else if (!southOpen) yRoot = Math.min(yRoot, southBorderPx);

                            // 2.5D Cliff Overhang & South Cliff-Base Tapering (`RT2-07`)
                            if (nav && nav.data) {
                                let maxAllowed = 252;
                                for (let csx = minSx; csx <= maxSx; csx++) {
                                    if (csx < 0 || csx >= nav.width) continue;
                                    const csy = Math.max(0, Math.min(nav.height - 1, maxSy));
                                    const nw = nav.data[csy * nav.width + csx] || 0;
                                    const upZ = nw & 0x0F;
                                    const lowZ = (nw & 0xF0) >>> 4;
                                    if (upZ > lowZ && tierZ <= lowZ) {
                                        let rimSy = csy;
                                        while (rimSy > 0) {
                                            const pw = nav.data[(rimSy - 1) * nav.width + csx] || 0;
                                            if ((pw & 0x0F) > ((pw & 0xF0) >>> 4) && (((pw & 0xF0) >>> 4) === lowZ)) rimSy--;
                                            else break;
                                        }
                                        const clearPx = Math.floor(yRoot - rimSy * stSize - 6);
                                        if (clearPx < 18) return;
                                        if (clearPx < maxAllowed) maxAllowed = clearPx;
                                    }
                                    if (edgeTaper) {
                                        const maxScanN = Math.min(csy, Math.ceil((252 + 32) / stSize));
                                        for (let sn = 1; sn <= maxScanN; sn++) {
                                            const northW = nav.data[(csy - sn) * nav.width + csx] || 0;
                                            const northUp = northW & 0x0F;
                                            if (northUp > tierZ) {
                                                const browScreenY = (csy - sn + 1) * stSize;
                                                const safePx = Math.max(22, Math.floor(yRoot - browScreenY - 26));
                                                if (safePx < maxAllowed) maxAllowed = safePx;
                                                break;
                                            }
                                        }
                                    }
                                }
                                if (maxAllowed < 16) return;
                                if (drawH > maxAllowed) {
                                    const shrink = maxAllowed / Math.max(1, drawH);
                                    drawH = Math.max(12, Math.round(maxAllowed));
                                    drawW = Math.max(12, Math.round(drawW * Math.max(0.62, shrink)));
                                    if (hardWestWallPx !== null && xRoot - drawW * 0.5 < hardWestWallPx) xRoot = Math.ceil(hardWestWallPx + drawW * 0.5);
                                    if (hardEastWallPx !== null && xRoot + drawW * 0.5 > hardEastWallPx) xRoot = Math.floor(hardEastWallPx - drawW * 0.5);
                                }
                            }

                            const slotKey = `${mc}:${mr}:${mat.vertexVal || 0}:${tierZ}:${ordinal}`;
                            out.push({
                                slotKey,
                                subX: minSx,
                                subY: maxSy,
                                macroCol: mc,
                                macroRow: mr,
                                xRoot,
                                yRoot,
                                drawW,
                                drawH,
                                tierZ,
                                isCore,
                                flipH: ((seedB >>> 4) & 1) === 1,
                                clumpRef
                            });
                        };

                        emitClump(h0, h1, 0, 0, 1.0, 0);
                        if (density === 'lush' && isDeepInterior && ((h1 >>> 3) % 100) < 65) {
                            const h2 = hashSubCoord(sx0 + 1, sy0, (mat.vertexVal || 0) * 313 + 911);
                            emitClump(h2, h0 ^ h2, ((mc + mr) & 1) ? -8 : 8, (mc & 1) ? -5 : 5, 0.88, 1);
                        }
                    }
                }
            }
            return out;
        }

        function acquireCameraClumpSprite(frameName) {
            if (freeCameraIndices.length > 0) {
                const idx = freeCameraIndices.pop();
                const spr = cameraPool[idx];
                if (spr) {
                    if (typeof spr.setVisible === 'function') spr.setVisible(true);
                    else spr.visible = true;
                }
                return idx;
            }
            if (cameraPool.length >= maxCameraClumps) return -1;
            if (!scene || !scene.add || typeof scene.add.image !== 'function' || !clumpAtlasKey) return -1;
            const spr = scene.add.image(0, 0, clumpAtlasKey, frameName);
            if (typeof spr.setOrigin === 'function') spr.setOrigin(0.5, 1.0);
            const idx = cameraPool.length;
            cameraPool.push(spr);
            return idx;
        }

        function applyClumpPartingForTrackedEntities() {
            // Evict any deactivated or destroyed entities so despawned actors never leave permanently bent clumps
            for (let ti = trackedEntitiesThisFrame.length - 1; ti >= 0; ti--) {
                const eObj = trackedEntitiesThisFrame[ti] && trackedEntitiesThisFrame[ti].entity;
                if (!eObj || eObj.active === false || eObj.destroyed === true || eObj._destroyed === true || eObj.scene === null) {
                    trackedEntitiesThisFrame.splice(ti, 1);
                }
            }
            if (activeCameraClumpsByKey.size === 0) return;
            activeCameraClumpsByKey.forEach((slot) => {
                const spr = cameraPool[slot.poolIdx];
                const clump = slot.clump;
                if (!spr || !clump) return;

                let bestAngle = 0;
                let bestShiftX = 0;
                for (let ei = 0; ei < trackedEntitiesThisFrame.length; ei++) {
                    const ent = trackedEntitiesThisFrame[ei];
                    if (ent.z !== clump.tierZ) continue;
                    const dy = clump.yRoot - ent.yFeet;
                    if (dy < -6 || dy > 44) continue;
                    const dx = clump.xRoot - ent.xFeet;
                    const radius = Math.max(28, Math.min(56, ent.spriteW * 0.72));
                    const dist = Math.hypot(dx, dy * 0.85);
                    if (dist >= radius) continue;
                    const f = 1 - (dist / radius);
                    const smooth = f * f * (3 - 2 * f);
                    const dir = dx >= 0 ? 1 : -1;
                    const angle = dir * 0.175 * smooth;
                    if (Math.abs(angle) > Math.abs(bestAngle)) {
                        bestAngle = angle;
                        bestShiftX = Math.round(dir * 2.5 * smooth);
                    }
                }

                const px = clump.xRoot + bestShiftX;
                const py = clump.yRoot + (clump.clumpRef.anchorOffsetY || 0);
                if (typeof spr.setPosition === 'function') spr.setPosition(px, py);
                else { spr.x = px; spr.y = py; }
                if (typeof spr.setRotation === 'function') spr.setRotation(bestAngle);
                else spr.rotation = bestAngle;
            });
        }

        /**
         * Updates the Single-Draw Camera-Frustum Clump Pool for the visible camera rectangle (`RT2-01` / `RT2-06`).
         * Recycles only off-screen clumps and mounts newly entering clumps onto `1` shared `__tw_clump_atlas`.
         */
        function updateCamera(cameraOrView = null) {
            if (!hasScatterClumps || !clumpAtlasKey || !hgGrid) return 0;

            const cam = cameraOrView || options.camera || (scene && scene.cameras && scene.cameras.main) || null;
            const view = (cam && cam.worldView && cam.worldView.width > 0 && cam.worldView.height > 0)
                ? cam.worldView
                : (cam && typeof cam.width === 'number' && cam.width > 0
                    ? { x: cam.scrollX || cam.x || 0, y: cam.scrollY || cam.y || 0, width: cam.width, height: cam.height }
                    : { x: 0, y: 0, width: hgGrid.mapWidthPx, height: hgGrid.mapHeightPx });

            const macroCellPx = Math.max(16, (hgGrid.subTileSize || 16) * 2);
            const maxMacroW = Math.max(0, (hgGrid.width >> 1) - 1);
            const maxMacroH = Math.max(0, (hgGrid.height >> 1) - 1);
            const minMc = Math.max(0, Math.floor((view.x - 64) / macroCellPx));
            const maxMc = Math.min(maxMacroW, Math.ceil((view.x + view.width + 64) / macroCellPx));
            const minMr = Math.max(0, Math.floor((view.y - 32) / macroCellPx));
            const maxMr = Math.min(maxMacroH, Math.ceil((view.y + view.height + maxClumpCanopyPx + 32) / macroCellPx));

            const visibleClumps = collectRuntimeClumpsInMacroRect(minMc, minMr, maxMc, maxMr);
            const wantedKeys = new Set();
            for (let i = 0; i < visibleClumps.length; i++) {
                wantedKeys.add(visibleClumps[i].slotKey);
            }

            // 1. Recycle clumps that scrolled outside the padded camera frustum
            const toRelease = [];
            activeCameraClumpsByKey.forEach((slot, key) => {
                if (!wantedKeys.has(key)) toRelease.push(key);
            });
            for (let i = 0; i < toRelease.length; i++) {
                const slot = activeCameraClumpsByKey.get(toRelease[i]);
                activeCameraClumpsByKey.delete(toRelease[i]);
                if (slot) {
                    const spr = cameraPool[slot.poolIdx];
                    if (spr) {
                        if (typeof spr.setVisible === 'function') spr.setVisible(false);
                        else spr.visible = false;
                        if (typeof spr.setRotation === 'function') spr.setRotation(0);
                        else spr.rotation = 0;
                    }
                    freeCameraIndices.push(slot.poolIdx);
                }
            }

            // 2. Mount newly entering clumps & sync true world Y-sort depth
            for (let i = 0; i < visibleClumps.length; i++) {
                const clump = visibleClumps[i];
                const frameName = clumpFrameKeyByRefSig.get(buildClumpRefSig(clump.clumpRef)) || 'clump_0';
                let slot = activeCameraClumpsByKey.get(clump.slotKey);
                if (!slot) {
                    const poolIdx = acquireCameraClumpSprite(frameName);
                    if (poolIdx < 0) break;
                    slot = { poolIdx, clump, frameName };
                    activeCameraClumpsByKey.set(clump.slotKey, slot);
                    const spr = cameraPool[poolIdx];
                    if (spr) {
                        if (typeof spr.setTexture === 'function') spr.setTexture(clumpAtlasKey, frameName);
                        if (typeof spr.setFlipX === 'function') spr.setFlipX(Boolean(clump.flipH));
                        else spr.flipX = Boolean(clump.flipH);
                        if (typeof spr.setDisplaySize === 'function') {
                            spr.setDisplaySize(clump.drawW, clump.drawH);
                        } else if (typeof spr.setScale === 'function') {
                            const rawW = Math.max(1, Number(clump.clumpRef.sw || clump.clumpRef.width) || 64);
                            const rawH = Math.max(1, Number(clump.clumpRef.sh || clump.clumpRef.height) || 112);
                            spr.setScale(clump.drawW / rawW, clump.drawH / rawH);
                        }
                        const py = clump.yRoot + (clump.clumpRef.anchorOffsetY || 0);
                        if (typeof spr.setPosition === 'function') spr.setPosition(clump.xRoot, py);
                        else { spr.x = clump.xRoot; spr.y = py; }
                        const cDepth = computeInterleavedDepth(clump.yRoot, clump.tierZ, mapHeightPx, baseDepth, elevationDepthStep);
                        if (typeof spr.setDepth === 'function') spr.setDepth(cDepth);
                        else spr.depth = cDepth;
                    }
                } else {
                    slot.clump = clump;
                }
            }

            applyClumpPartingForTrackedEntities();
            return activeCameraClumpsByKey.size;
        }

        function registerSubTileFrameOnTexture(texKey, srcX, srcY, subW, subH) {
            if (!scene || !scene.textures || typeof scene.textures.get !== 'function') return null;
            const tex = scene.textures.get(texKey);
            if (!tex || tex.key === '__MISSING' || typeof tex.add !== 'function') return null;
            const frameName = `__tw_hg16_${srcX}_${srcY}_${subW}x${subH}`;
            const hasFrame = typeof tex.has === 'function' ? tex.has(frameName) : Boolean(tex.frames && tex.frames[frameName]);
            if (!hasFrame) {
                try {
                    tex.add(frameName, 0, srcX, srcY, subW, subH);
                } catch (_) {
                    return null;
                }
            }
            return { texKey, frameName, subW, subH, srcX, srcY };
        }

        const cutoutFrameCache = new Map();
        function resolveCutoutSubTileFrame(subX, subY) {
            if (!scene || !scene.textures || typeof scene.textures.get !== 'function') return null;
            const cacheKey = (subY << 15) | subX;
            if (cutoutFrameCache.has(cacheKey)) return cutoutFrameCache.get(cacheKey);

            if (expandedSubLayers && expandedSubLayers.length > 0) {
                for (let eli = expandedSubLayers.length - 1; eli >= 0; eli--) {
                    const exp = expandedSubLayers[eli];
                    if (!exp || !exp.tilesetMetaMap || !Array.isArray(exp.tilesetMetaMap.list)) continue;

                    if (exp.terrainVertices && exp.bushVertexVals && exp.bushVertexVals.size > 0) {
                        const vx = (subX >> 1) + (subX & 1);
                        const vy = (subY >> 1) + (subY & 1);
                        const vVal = (exp.terrainVertices[vy] && exp.terrainVertices[vy][vx]) || 0;
                        if (!exp.bushVertexVals.has(vVal)) continue;
                    }

                    let hitSubGid = 0;
                    if (Array.isArray(exp.groundOverlayGrids)) {
                        for (let gi = exp.groundOverlayGrids.length - 1; gi >= 0; gi--) {
                            const gGrid = exp.groundOverlayGrids[gi];
                            const ovGid = (gGrid && gGrid[subY] && gGrid[subY][subX]) || 0;
                            if (ovGid > 0) { hitSubGid = ovGid; break; }
                        }
                    }
                    if (hitSubGid <= 0 && exp.subData && exp.subData[subY]) {
                        hitSubGid = exp.subData[subY][subX] || 0;
                    }
                    if (hitSubGid <= 0) continue;

                    let hitMeta = null;
                    for (let mi = 0; mi < exp.tilesetMetaMap.list.length; mi++) {
                        const m = exp.tilesetMetaMap.list[mi];
                        if (m && !m.isCollection && m.subFirstGid <= hitSubGid && (!hitMeta || m.subFirstGid > hitMeta.subFirstGid)) {
                            hitMeta = m;
                        }
                    }
                    if (!hitMeta) continue;

                    const subW = exp.subTileSize || 16;
                    const subH = exp.subTileSize || 16;
                    const subCols = hitMeta.subCols || 2;
                    const subLocal = hitSubGid - hitMeta.subFirstGid;
                    const subCol = subLocal % subCols;
                    const subRow = Math.floor(subLocal / subCols);
                    const texKey = hitMeta.textureKey || hitMeta.name;
                    const isCleanTex = texKey !== hitMeta.name;
                    const baseTw = subW * 2;
                    const baseTh = subH * 2;
                    const margin = isCleanTex ? 0 : (hitMeta.margin || 0);
                    const spacing = isCleanTex ? 0 : (hitMeta.spacing || 0);
                    const srcX = margin + (subCol >> 1) * (baseTw + spacing) + (subCol & 1) * subW;
                    const srcY = margin + (subRow >> 1) * (baseTh + spacing) + (subRow & 1) * subH;
                    const spec = registerSubTileFrameOnTexture(texKey, srcX, srcY, subW, subH);
                    if (spec) {
                        cutoutFrameCache.set(cacheKey, spec);
                        return spec;
                    }
                }
            }

            if (!rawMapData || !Array.isArray(rawMapData.layers) || !Array.isArray(rawMapData.tilesets)) {
                cutoutFrameCache.set(cacheKey, null);
                return null;
            }
            const isPre16 = Boolean(
                Array.isArray(rawMapData.properties) &&
                rawMapData.properties.some(p => p && p.name === 'isPreExpandedSubGrid' && (p.value === true || p.value === 'true'))
            );
            const mapW = rawMapData.width || 0;
            const col = isPre16 ? subX : (subX >> 1);
            const row = isPre16 ? subY : (subY >> 1);
            const dx = isPre16 ? 0 : (subX & 1);
            const dy = isPre16 ? 0 : (subY & 1);

            let hitGid = 0;
            for (let li = rawMapData.layers.length - 1; li >= 0; li--) {
                const lyr = rawMapData.layers[li];
                if (!lyr || lyr.type !== 'tilelayer' || lyr.visible === false || !Array.isArray(lyr.data)) continue;
                const lName = typeof lyr.name === 'string' ? lyr.name : '';
                if (lName.includes('__tw_z')) continue;
                const lW = lyr.width || mapW;
                const g = (lyr.data[row * lW + col] >>> 0) & 0x1FFFFFFF;
                if (g <= 0) continue;
                if (hasAnyExplicitTileMeta) {
                    if (bushGidSet.has(g) || lName.includes('__tw_ground_overlays')) {
                        hitGid = g;
                        break;
                    }
                    if (nonBushOverhangGidSet.has(g)) continue;
                    continue;
                }
                hitGid = g;
                break;
            }
            if (hitGid <= 0) {
                cutoutFrameCache.set(cacheKey, null);
                return null;
            }

            let matchedTs = null;
            for (let ti = 0; ti < rawMapData.tilesets.length; ti++) {
                const ts = rawMapData.tilesets[ti];
                if (ts && (ts.firstgid || 1) <= hitGid && (!matchedTs || (ts.firstgid || 1) > (matchedTs.firstgid || 1))) {
                    matchedTs = ts;
                }
            }
            if (!matchedTs || !matchedTs.name) {
                cutoutFrameCache.set(cacheKey, null);
                return null;
            }

            const tw = matchedTs.tilewidth || (isPre16 ? 16 : 32);
            const th = matchedTs.tileheight || (isPre16 ? 16 : 32);
            const margin = matchedTs.margin || 0;
            const spacing = matchedTs.spacing || 0;
            const cols = matchedTs.columns || 1;
            const localId = hitGid - (matchedTs.firstgid || 1);
            const tx = localId % cols;
            const ty = Math.floor(localId / cols);
            const subW = isPre16 ? tw : Math.floor(tw / 2);
            const subH = isPre16 ? th : Math.floor(th / 2);
            const srcX = margin + tx * (tw + spacing) + dx * subW;
            const srcY = margin + ty * (th + spacing) + dy * subH;
            const spec = registerSubTileFrameOnTexture(matchedTs.name, srcX, srcY, subW, subH);
            cutoutFrameCache.set(cacheKey, spec);
            return spec;
        }

        const biomeTintCache = new Map();
        let paletteProbeCtx = null;
        function getPaletteProbeCtx() {
            if (paletteProbeCtx) return paletteProbeCtx;
            try {
                if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
                    const c = document.createElement('canvas');
                    c.width = 16;
                    c.height = 16;
                    const ctx = c && typeof c.getContext === 'function' ? c.getContext('2d', { willReadFrequently: true }) : null;
                    if (ctx && typeof ctx.drawImage === 'function' && typeof ctx.getImageData === 'function') {
                        paletteProbeCtx = ctx;
                        return paletteProbeCtx;
                    }
                }
                if (scene && scene.textures && typeof scene.textures.createCanvas === 'function') {
                    const pKey = '__tw_hg_palette_probe_16';
                    const existing = typeof scene.textures.exists === 'function' && scene.textures.exists(pKey)
                        ? (typeof scene.textures.get === 'function' ? scene.textures.get(pKey) : null)
                        : scene.textures.createCanvas(pKey, 16, 16);
                    const ctx = existing && existing.context;
                    if (ctx && typeof ctx.drawImage === 'function' && typeof ctx.getImageData === 'function') {
                        paletteProbeCtx = ctx;
                        return paletteProbeCtx;
                    }
                }
            } catch (_) {}
            return null;
        }

        function resolveBiomeTintAt(subX, subY) {
            if (hasExplicitDefaultTint) return defaultTint;
            const coordKey = (subY << 15) | subX;
            if (biomeTintCache.has(coordKey)) return biomeTintCache.get(coordKey);
            if (!scene || !scene.textures || typeof scene.textures.get !== 'function' || !rawMapData || !Array.isArray(rawMapData.layers) || !Array.isArray(rawMapData.tilesets)) {
                return defaultTint;
            }

            const isPre16 = Boolean(
                Array.isArray(rawMapData.properties) &&
                rawMapData.properties.some(p => p && p.name === 'isPreExpandedSubGrid' && (p.value === true || p.value === 'true'))
            );
            const mapW = rawMapData.width || 0;
            const col = isPre16 ? subX : (subX >> 1);
            const row = isPre16 ? subY : (subY >> 1);
            const dx = isPre16 ? 0 : (subX & 1);
            const dy = isPre16 ? 0 : (subY & 1);

            let hitGid = 0;
            for (let li = rawMapData.layers.length - 1; li >= 0; li--) {
                const lyr = rawMapData.layers[li];
                if (!lyr || lyr.type !== 'tilelayer' || lyr.visible === false || !Array.isArray(lyr.data)) continue;
                const lName = typeof lyr.name === 'string' ? lyr.name : '';
                if (lName.includes('__tw_z')) continue;
                const lW = lyr.width || mapW;
                const g = (lyr.data[row * lW + col] >>> 0) & 0x1FFFFFFF;
                if (g <= 0) continue;
                if (hasAnyExplicitTileMeta && !bushGidSet.has(g) && !lName.includes('__tw_ground_overlays')) continue;
                hitGid = g;
                break;
            }
            if (hitGid <= 0) {
                biomeTintCache.set(coordKey, defaultTint);
                return defaultTint;
            }

            const gidCacheKey = -hitGid;
            if (biomeTintCache.has(gidCacheKey)) {
                const cached = biomeTintCache.get(gidCacheKey);
                biomeTintCache.set(coordKey, cached);
                return cached;
            }

            let matchedTs = null;
            for (let ti = 0; ti < rawMapData.tilesets.length; ti++) {
                const ts = rawMapData.tilesets[ti];
                if (ts && (ts.firstgid || 1) <= hitGid && (!matchedTs || (ts.firstgid || 1) > (matchedTs.firstgid || 1))) {
                    matchedTs = ts;
                }
            }
            const tex = matchedTs && matchedTs.name ? scene.textures.get(matchedTs.name) : null;
            const srcImg = tex && (typeof tex.getSourceImage === 'function' ? tex.getSourceImage() : (tex.source && tex.source[0] && tex.source[0].image));
            const pCtx = srcImg ? getPaletteProbeCtx() : null;
            if (!matchedTs || !srcImg || !pCtx) {
                biomeTintCache.set(coordKey, defaultTint);
                return defaultTint;
            }

            try {
                const tw = matchedTs.tilewidth || (isPre16 ? 16 : 32);
                const th = matchedTs.tileheight || (isPre16 ? 16 : 32);
                const margin = matchedTs.margin || 0;
                const spacing = matchedTs.spacing || 0;
                const cols = matchedTs.columns || 1;
                const localId = hitGid - (matchedTs.firstgid || 1);
                const tx = localId % cols;
                const ty = Math.floor(localId / cols);
                const subW = isPre16 ? tw : Math.floor(tw / 2);
                const subH = isPre16 ? th : Math.floor(th / 2);
                const srcX = margin + tx * (tw + spacing) + dx * subW;
                const srcY = margin + ty * (th + spacing) + dy * subH;

                pCtx.clearRect(0, 0, 16, 16);
                pCtx.drawImage(srcImg, srcX, srcY, subW, subH, 0, 0, 16, 16);
                const data = pCtx.getImageData(0, 0, 16, 16).data;
                const samples = [];
                for (let i = 0; i < data.length; i += 8) {
                    if (data[i + 3] >= 180) {
                        const r = data[i], g = data[i + 1], b = data[i + 2];
                        samples.push({ r, g, b, lum: 0.299 * r + 0.587 * g + 0.114 * b });
                    }
                }
                if (samples.length >= 3) {
                    samples.sort((a, b) => a.lum - b.lum);
                    const pick = samples[Math.floor((samples.length - 1) * 0.78)];
                    const tintInt = ((Math.min(255, Math.round(pick.r * 1.08)) & 0xFF) << 16) |
                        ((Math.min(255, Math.round(pick.g * 1.08)) & 0xFF) << 8) |
                        (Math.min(255, Math.round(pick.b * 1.08)) & 0xFF);
                    biomeTintCache.set(gidCacheKey, tintInt);
                    biomeTintCache.set(coordKey, tintInt);
                    return tintInt;
                }
            } catch (_) {}

            biomeTintCache.set(coordKey, defaultTint);
            return defaultTint;
        }

        const RUSTLE_SLOTS = 64;
        const rustleBuffer = new Int32Array(RUSTLE_SLOTS * 3);
        let rustleWriteIdx = 0;

        function recordStepRustle(subX, subY, dx) {
            if (subX < 0 || subY < 0) return;
            const packed = ((subY & 0x7FFF) << 15) | (subX & 0x7FFF) | 0x40000000;
            const sway = dx > 0.1 ? 1 : (dx < -0.1 ? -1 : 1);
            for (let i = 0; i < RUSTLE_SLOTS; i++) {
                const off = i * 3;
                if (rustleBuffer[off] === packed) {
                    rustleBuffer[off + 1] = 420;
                    rustleBuffer[off + 2] = sway;
                    return;
                }
            }
            const off = rustleWriteIdx * 3;
            rustleBuffer[off] = packed;
            rustleBuffer[off + 1] = 420;
            rustleBuffer[off + 2] = sway;
            rustleWriteIdx = (rustleWriteIdx + 1) % RUSTLE_SLOTS;
        }

        function getRustleOffsetPx(subX, subY) {
            const packed = ((subY & 0x7FFF) << 15) | (subX & 0x7FFF) | 0x40000000;
            for (let i = 0; i < RUSTLE_SLOTS; i++) {
                const off = i * 3;
                if (rustleBuffer[off] === packed && rustleBuffer[off + 1] > 0) {
                    const phase = rustleBuffer[off + 1];
                    const mag = phase > 240 ? 2 : 1;
                    return (phase & 64 ? 1 : -1) * mag * (rustleBuffer[off + 2] || 1);
                }
            }
            return 0;
        }

        function stepRustleBuffer(dtMs = 16) {
            const step = Math.max(1, dtMs | 0);
            for (let i = 0; i < RUSTLE_SLOTS; i++) {
                const off = i * 3;
                if (rustleBuffer[off + 1] > 0) {
                    rustleBuffer[off + 1] = Math.max(0, rustleBuffer[off + 1] - step);
                    if (rustleBuffer[off + 1] === 0) rustleBuffer[off] = 0;
                }
            }
        }

        function sweepInactiveEntitySlots() {
            if (activeIndicesSet.size === 0) return;
            const staleOwners = [];
            activeIndicesSet.forEach((idx) => {
                const owner = slotOwners[idx];
                if (!owner || owner.active === false || owner.destroyed === true || owner._destroyed === true || owner.scene === null) {
                    staleOwners.push({ idx, owner });
                }
            });
            for (let i = 0; i < staleOwners.length; i++) {
                const entry = staleOwners[i];
                if (entry.owner) {
                    releaseEntityPoolSlots(entry.owner);
                } else if (activeIndicesSet.has(entry.idx)) {
                    activeIndicesSet.delete(entry.idx);
                    slotOwners[entry.idx] = null;
                    freeIndices.push(entry.idx);
                    const spr = pool[entry.idx];
                    if (spr) {
                        if (typeof spr.setVisible === 'function') spr.setVisible(false);
                        else spr.visible = false;
                    }
                }
            }
        }

        function acquirePoolIndex() {
            if (freeIndices.length === 0 && activeIndicesSet.size > 0) {
                sweepInactiveEntitySlots();
            }
            if (freeIndices.length > 0) {
                const idx = freeIndices.pop();
                activeIndicesSet.add(idx);
                const spr = pool[idx];
                if (spr) {
                    if (typeof spr.setVisible === 'function') spr.setVisible(true);
                    else spr.visible = true;
                }
                return idx;
            }
            if (pool.length >= maxPoolSize) return -1;
            if (!scene || !scene.add || typeof scene.add.image !== 'function' || !crownTexKey) {
                return -1;
            }
            const spr = scene.add.image(0, 0, crownTexKey);
            if (typeof spr.setOrigin === 'function') spr.setOrigin(0.5, 1.0);
            const idx = pool.length;
            pool.push(spr);
            slotOwners.push(null);
            activeIndicesSet.add(idx);
            return idx;
        }

        function releaseEntityPoolSlots(entity) {
            if (!entity) return;
            const slots = entitySlotsMap.get(entity);
            if (!slots || slots.length === 0) return;
            for (let i = 0; i < slots.length; i++) {
                const idx = slots[i];
                slotOwners[idx] = null;
                if (activeIndicesSet.has(idx)) {
                    activeIndicesSet.delete(idx);
                    freeIndices.push(idx);
                    const spr = pool[idx];
                    if (spr) {
                        if (typeof spr.setVisible === 'function') spr.setVisible(false);
                        else spr.visible = false;
                    }
                }
            }
            slots.length = 0;
        }

        function ensureEntityPoolSlots(entity, desiredCount) {
            if (entity && typeof entity.once === 'function' && destroyHookedEntities && !destroyHookedEntities.has(entity)) {
                destroyHookedEntities.add(entity);
                entity.once('destroy', () => releaseEntityPoolSlots(entity));
            }
            let slots = entitySlotsMap.get(entity);
            if (!slots) {
                slots = [];
                entitySlotsMap.set(entity, slots);
            }
            while (slots.length > desiredCount) {
                const idx = slots.pop();
                slotOwners[idx] = null;
                if (activeIndicesSet.has(idx)) {
                    activeIndicesSet.delete(idx);
                    freeIndices.push(idx);
                    const spr = pool[idx];
                    if (spr) {
                        if (typeof spr.setVisible === 'function') spr.setVisible(false);
                        else spr.visible = false;
                    }
                }
            }
            while (slots.length < desiredCount) {
                const idx = acquirePoolIndex();
                if (idx < 0) break;
                slotOwners[idx] = entity;
                slots.push(idx);
            }
            for (let i = 0; i < slots.length; i++) {
                const idx = slots[i];
                slotOwners[idx] = entity;
                const spr = pool[idx];
                if (spr) {
                    if (typeof spr.setVisible === 'function') spr.setVisible(true);
                    else spr.visible = true;
                }
            }
            return slots;
        }

        function beginFrame(dtMs = 16) {
            for (let i = 0; i < pool.length; i++) {
                slotOwners[i] = null;
                const spr = pool[i];
                if (spr) {
                    if (typeof spr.setVisible === 'function') spr.setVisible(false);
                    else spr.visible = false;
                }
            }
            activeIndicesSet.clear();
            freeIndices.length = 0;
            for (let i = pool.length - 1; i >= 0; i--) freeIndices.push(i);
            entitySlotsMap = new WeakMap();
            trackedEntitiesThisFrame.length = 0;
            stepRustleBuffer(dtMs);
        }

        function resetEntityVisualWade(entity, evictFromClumpParting = false) {
            if (!entity) return;
            releaseEntityPoolSlots(entity);
            if (evictFromClumpParting && trackedEntitiesThisFrame.length > 0) {
                let removedFromTrack = false;
                for (let ti = trackedEntitiesThisFrame.length - 1; ti >= 0; ti--) {
                    if (trackedEntitiesThisFrame[ti].entity === entity) {
                        trackedEntitiesThisFrame.splice(ti, 1);
                        removedFromTrack = true;
                    }
                }
                if (removedFromTrack) {
                    applyClumpPartingForTrackedEntities();
                }
            }
            if (entity.__twWasCropped && typeof entity.setCrop === 'function') {
                entity.setCrop();
                entity.__twWasCropped = false;
            }
            if (entity.__twSavedAlpha !== undefined) {
                if (typeof entity.setAlpha === 'function') entity.setAlpha(entity.__twSavedAlpha);
                else entity.alpha = entity.__twSavedAlpha;
                delete entity.__twSavedAlpha;
            }
        }

        function applyFrameSafeCrop(entity, effDepthPx, spriteH) {
            if (typeof entity.setCrop !== 'function') return false;
            const frame = entity.frame;
            const fw = (frame && (frame.cutWidth || frame.width)) || entity.width || 32;
            const fh = (frame && (frame.cutHeight || frame.height)) || entity.height || spriteH || 32;
            const keepH = Math.max(2, Math.round(fh - effDepthPx));
            entity.setCrop(0, 0, fw, keepH);
            entity.__twWasCropped = true;
            return true;
        }

        // Initial camera frustum mount when `scatterClumps` exist
        if (hasScatterClumps && clumpAtlasKey) {
            updateCamera();
        }

        /**
         * Updates High Grass wading state, Foliage Cover telemetry, Camera-Frustum Clump parting, and AOI crowns.
         */
        function updateEntity(entity, entityOpts = {}) {
            if (!entity || !hgGrid || !hgGrid.hasAnyHighGrass) {
                if (entity) {
                    entity.inHighGrass = false;
                    entity.highGrassDepthPx = 0;
                    entity.foliageCoverRatio = 0;
                    resetEntityVisualWade(entity, true);
                }
                return { inHighGrass: false, rawDepthPx: 0, depthPx: 0, isCutout: false, subX: -1, subY: -1 };
            }

            if (entity && (entity.active === false || entity.destroyed === true || entity._destroyed === true || entity.scene === null)) {
                entity.inHighGrass = false;
                entity.highGrassDepthPx = 0;
                entity.foliageCoverRatio = 0;
                resetEntityVisualWade(entity, true);
                return { inHighGrass: false, rawDepthPx: 0, depthPx: 0, isCutout: false, subX: -1, subY: -1 };
            }

            const sceneNow = (scene && scene.time && typeof scene.time.now === 'number') ? scene.time.now : -1;
            if (sceneNow >= 0 && sceneNow !== lastFrameStamp) {
                const dt = lastFrameStamp >= 0 ? Math.min(50, Math.max(4, sceneNow - lastFrameStamp)) : 16;
                lastFrameStamp = sceneNow;
                trackedEntitiesThisFrame.length = 0;
                stepRustleBuffer(dt);
                sweepInactiveEntitySlots();
                if (hasScatterClumps && clumpAtlasKey) {
                    updateCamera(entityOpts.camera || null);
                }
            }

            const hasBody = Boolean(entity.body && typeof entity.body === 'object');
            const body = hasBody ? entity.body : null;
            const spriteW = entityOpts.spriteWidth || entity.displayWidth || entity.width || (body && body.width ? body.width * 2 : 32);
            const spriteH = entityOpts.spriteHeight || entity.displayHeight || entity.height || 32;
            const originX = typeof entity.originX === 'number' ? entity.originX : 0.5;
            const originY = typeof entity.originY === 'number' ? entity.originY : 1.0;
            const xFeet = body && body.x !== undefined
                ? (body.x + (body.width || 16) * 0.5)
                : ((entity.x || 0) + (0.5 - originX) * spriteW);
            const yFeet = body
                ? (body.bottom !== undefined ? body.bottom : ((body.y || 0) + (body.height || 12)))
                : ((entity.y || 0) + (1.0 - originY) * spriteH);
            const entityZ = Math.max(0, typeof entity.z === 'number' ? (entity.z | 0) : 0);
            const arcOffsetY = entityOpts.arcOffsetY !== undefined ? entityOpts.arcOffsetY : (entity.arcOffsetY || 0);
            const isOnStairs = Boolean(entityOpts.isOnStairs || entity.isOnStairs);
            const effNav = entityOpts.nav || nav;

            const wade = resolveWadingAt(hgGrid, xFeet, yFeet, {
                entityZ,
                spriteWidth: spriteW,
                spriteHeight: spriteH,
                arcOffsetY,
                isOnStairs,
                nav: effNav
            });

            const cover = resolveFoliageCoverAt(hgGrid, xFeet, yFeet, {
                entityZ,
                spriteWidth: spriteW,
                spriteHeight: spriteH,
                arcOffsetY,
                isOnStairs,
                nav: effNav
            });

            entity.inHighGrass = wade.inHighGrass;
            entity.highGrassDepthPx = wade.depthPx;
            entity.highGrassIsCutout = wade.isCutout;
            entity.foliageCoverPx = cover.visualCoverPx;
            entity.foliageCoverRatio = cover.coverRatio;

            if (entity && typeof entity.once === 'function' && destroyHookedEntities && !destroyHookedEntities.has(entity)) {
                destroyHookedEntities.add(entity);
                entity.once('destroy', () => resetEntityVisualWade(entity, true));
            }
            // Track entity in Camera-Frustum Clump Parting list EVEN WHEN `!wade.inHighGrass` (e.g. walking on a
            // dirt road `1–2` rows north of tall grass so south-curtain clumps part & Y-occlude smoothly! `RT2-06`)
            if (hasScatterClumps && clumpAtlasKey) {
                if (arcOffsetY >= -2 && !isOnStairs) {
                    const existingTrack = trackedEntitiesThisFrame.find(t => t.entity === entity);
                    if (existingTrack) {
                        existingTrack.xFeet = xFeet;
                        existingTrack.yFeet = yFeet;
                        existingTrack.z = entityZ;
                        existingTrack.spriteW = spriteW;
                    } else {
                        trackedEntitiesThisFrame.push({ entity, xFeet, yFeet, z: entityZ, spriteW });
                    }
                } else {
                    for (let ti = trackedEntitiesThisFrame.length - 1; ti >= 0; ti--) {
                        if (trackedEntitiesThisFrame[ti].entity === entity) trackedEntitiesThisFrame.splice(ti, 1);
                    }
                }
                if (sceneNow < 0) {
                    updateCamera(entityOpts.camera || null);
                } else {
                    applyClumpPartingForTrackedEntities();
                }
            }

            if (!wade.inHighGrass || wade.depthPx <= 0) {
                resetEntityVisualWade(entity);
                return wade;
            }

            // When this sub-cell belongs to a scattered-clump material, the Camera-Frustum Clump Pool already renders
            // full 80-112px Y-sorted clumps — skip redundant 16px ankle stamps (`RT2-01`)!
            if (hasScatterClumps && clumpAtlasKey && resolveRuntimeSubCellOwner(wade.subX, wade.subY)) {
                resetEntityVisualWade(entity);
                return wade;
            }

            const prevX = entity.__twPrevGrassX !== undefined ? entity.__twPrevGrassX : xFeet;
            const prevY = entity.__twPrevGrassY !== undefined ? entity.__twPrevGrassY : yFeet;
            const moveDx = xFeet - prevX;
            const moveDy = yFeet - prevY;
            entity.__twPrevGrassX = xFeet;
            entity.__twPrevGrassY = yFeet;
            if (Math.abs(moveDx) > 0.35 || Math.abs(moveDy) > 0.35) {
                recordStepRustle(wade.subX, wade.subY, moveDx);
            }

            const style = entityOpts.wadeStyle || defaultWadeStyle;
            const entityDepth = typeof entity.depth === 'number' ? entity.depth : 20;

            if (!wade.isCutout && style === 'crop') {
                resetEntityVisualWade(entity);
                if (applyFrameSafeCrop(entity, wade.depthPx, spriteH)) {
                    return wade;
                }
            } else if (!wade.isCutout && style === 'translucent') {
                releaseEntityPoolSlots(entity);
                if (entity.__twWasCropped && typeof entity.setCrop === 'function') {
                    entity.setCrop();
                    entity.__twWasCropped = false;
                }
                if (entity.__twSavedAlpha === undefined) {
                    entity.__twSavedAlpha = typeof entity.alpha === 'number' ? entity.alpha : 1;
                }
                const targetAlpha = entity.__twSavedAlpha * 0.62;
                if (typeof entity.setAlpha === 'function') entity.setAlpha(targetAlpha);
                else entity.alpha = targetAlpha;
                return wade;
            }

            if (entity.__twWasCropped && typeof entity.setCrop === 'function') {
                entity.setCrop();
                entity.__twWasCropped = false;
            }
            if (entity.__twSavedAlpha !== undefined) {
                if (typeof entity.setAlpha === 'function') entity.setAlpha(entity.__twSavedAlpha);
                else entity.alpha = entity.__twSavedAlpha;
                delete entity.__twSavedAlpha;
            }

            const stSize = Math.max(1, hgGrid.subTileSize || 16);
            const rustleShift = getRustleOffsetPx(wade.subX, wade.subY);

            if (wade.isCutout) {
                const candidateXs = [];
                if (spriteW > 20) {
                    const lx = Math.max(0, Math.min(hgGrid.width - 1, Math.floor((xFeet - 7) / stSize)));
                    const rx = Math.max(0, Math.min(hgGrid.width - 1, Math.floor((xFeet + 7) / stSize)));
                    candidateXs.push(lx);
                    if (rx !== lx) candidateXs.push(rx);
                } else {
                    candidateXs.push(wade.subX);
                }

                const cutoutSpecs = [];
                for (let ci = 0; ci < candidateXs.length; ci++) {
                    const cx = candidateXs[ci];
                    const idx = wade.subY * hgGrid.width + cx;
                    const cw = hgGrid.data[idx] || 0;
                    if (!cw) continue;
                    let cellIsCutout = false;
                    if (effNav && effNav.data && idx < effNav.data.length) {
                        const nw = effNav.data[idx];
                        const upZ = nw & 0x0F;
                        const lowZ = (nw & 0xF0) >>> 4;
                        if (upZ > lowZ) {
                            if (entityZ <= lowZ) cellIsCutout = Boolean(cw & HIGH_GRASS_SCHEMA.LOWER_CUTOUT_BIT);
                            else if (entityZ >= upZ) cellIsCutout = Boolean(cw & HIGH_GRASS_SCHEMA.UPPER_CUTOUT_BIT);
                        } else if (entityZ === upZ) {
                            cellIsCutout = Boolean(cw & HIGH_GRASS_SCHEMA.UPPER_CUTOUT_BIT);
                        }
                    } else {
                        cellIsCutout = Boolean(cw & HIGH_GRASS_SCHEMA.UPPER_CUTOUT_BIT);
                    }
                    if (!cellIsCutout) continue;
                    const frameSpec = resolveCutoutSubTileFrame(cx, wade.subY);
                    if (frameSpec) cutoutSpecs.push({ subX: cx, frameSpec });
                }

                if (cutoutSpecs.length > 0) {
                    const slots = ensureEntityPoolSlots(entity, cutoutSpecs.length);
                    for (let si = 0; si < slots.length; si++) {
                        const spr = pool[slots[si]];
                        const item = cutoutSpecs[si];
                        if (!spr || !item || typeof spr.setTexture !== 'function') continue;
                        spr.setTexture(item.frameSpec.texKey, item.frameSpec.frameName);
                        const subWorldCenterX = Math.round(item.subX * stSize + stSize * 0.5 + rustleShift);
                        const subWorldBottomY = Math.round((wade.subY + 1) * stSize);
                        if (typeof spr.setPosition === 'function') spr.setPosition(subWorldCenterX, subWorldBottomY);
                        else { spr.x = subWorldCenterX; spr.y = subWorldBottomY; }
                        if (typeof spr.setScale === 'function') spr.setScale(1, 1);
                        else { spr.scaleX = 1; spr.scaleY = 1; }
                        if (typeof spr.clearTint === 'function') spr.clearTint();
                        if (typeof spr.setDepth === 'function') spr.setDepth(entityDepth + 0.0001);
                        else spr.depth = entityDepth + 0.0001;
                    }
                    return wade;
                }
            }

            if (wade.isCutout && hasAnyExplicitTileMeta && (!expandedSubLayers || expandedSubLayers.length === 0)) {
                const isPre16Check = Boolean(
                    rawMapData && Array.isArray(rawMapData.properties) &&
                    rawMapData.properties.some(p => p && p.name === 'isPreExpandedSubGrid' && (p.value === true || p.value === 'true'))
                );
                const checkCol = isPre16Check ? wade.subX : (wade.subX >> 1);
                const checkRow = isPre16Check ? wade.subY : (wade.subY >> 1);
                let anyTileLayerBush = false;
                if (rawMapData && Array.isArray(rawMapData.layers)) {
                    for (let li = rawMapData.layers.length - 1; li >= 0; li--) {
                        const lyr = rawMapData.layers[li];
                        if (!lyr || lyr.type !== 'tilelayer' || lyr.visible === false || !Array.isArray(lyr.data)) continue;
                        const lName = typeof lyr.name === 'string' ? lyr.name : '';
                        if (lName.includes('__tw_z')) continue;
                        const lW = lyr.width || rawMapData.width || 0;
                        const g = (lyr.data[checkRow * lW + checkCol] >>> 0) & 0x1FFFFFFF;
                        if (g > 0 && (bushGidSet.has(g) || lName.includes('__tw_ground_overlays'))) {
                            anyTileLayerBush = true;
                            break;
                        }
                    }
                }
                if (!anyTileLayerBush) {
                    releaseEntityPoolSlots(entity);
                    return wade;
                }
            }

            const tint = entityOpts.grassTint !== undefined
                ? entityOpts.grassTint
                : resolveBiomeTintAt(wade.subX, wade.subY);

            const stampCount = spriteW > 20 ? 2 : 1;
            const slots = ensureEntityPoolSlots(entity, stampCount);

            for (let si = 0; si < slots.length; si++) {
                const spr = pool[slots[si]];
                if (!spr) continue;
                if (crownTexKey && typeof spr.setTexture === 'function' && spr.key !== crownTexKey) {
                    spr.setTexture(crownTexKey);
                }
                const localOffX = stampCount === 2 ? (si === 0 ? -7 : 7) : 0;
                const partOutward = stampCount === 2 ? (si === 0 ? -1 : 1) : 0;
                const sx = Math.round(xFeet + localOffX + partOutward + rustleShift);
                const sy = Math.round(yFeet);
                if (typeof spr.setPosition === 'function') spr.setPosition(sx, sy);
                else { spr.x = sx; spr.y = sy; }
                const scaleY = Math.max(0.25, Math.min(2.5, wade.depthPx / 15));
                if (typeof spr.setScale === 'function') spr.setScale(1, scaleY);
                else { spr.scaleX = 1; spr.scaleY = scaleY; }
                if (typeof spr.setTint === 'function') spr.setTint(tint);
                else spr.tint = tint;
                if (typeof spr.setDepth === 'function') spr.setDepth(entityDepth + 0.0001);
                else spr.depth = entityDepth + 0.0001;
            }

            return wade;
        }

        function clearOverlays() {
            beginFrame(0);
            rustleBuffer.fill(0);
            activeCameraClumpsByKey.forEach((slot) => {
                const spr = cameraPool[slot.poolIdx];
                if (spr) {
                    if (typeof spr.setVisible === 'function') spr.setVisible(false);
                    else spr.visible = false;
                }
                freeCameraIndices.push(slot.poolIdx);
            });
            activeCameraClumpsByKey.clear();
        }

        function destroy() {
            for (let i = 0; i < pool.length; i++) {
                if (pool[i] && typeof pool[i].destroy === 'function') pool[i].destroy();
            }
            for (let i = 0; i < cameraPool.length; i++) {
                if (cameraPool[i] && typeof cameraPool[i].destroy === 'function') cameraPool[i].destroy();
            }
            if (clumpAtlasKey && scene && scene.textures && typeof scene.textures.exists === 'function' &&
                scene.textures.exists(clumpAtlasKey) && typeof scene.textures.remove === 'function') {
                scene.textures.remove(clumpAtlasKey);
            }
            pool.length = 0;
            cameraPool.length = 0;
            freeCameraIndices.length = 0;
            activeCameraClumpsByKey.clear();
            trackedEntitiesThisFrame.length = 0;
            slotOwners.length = 0;
            freeIndices.length = 0;
            activeIndicesSet.clear();
            entitySlotsMap = new WeakMap();
            cutoutFrameCache.clear();
            biomeTintCache.clear();
            rustleBuffer.fill(0);
        }

        return {
            hgGrid,
            pool,
            cameraPool,
            clumpAtlasKey,
            activeCameraClumps: activeCameraClumpsByKey,
            rustleBuffer,
            beginFrame,
            stepRustleBuffer,
            sweepInactiveEntities: sweepInactiveEntitySlots,
            releaseEntity: (entity) => resetEntityVisualWade(entity, true),
            updateCamera,
            updateEntity,
            clearOverlays,
            destroy
        };
    }

    return Object.freeze({
        HIGH_GRASS_SCHEMA,
        unpackHighGrass16Word,
        decodeHighGrass16,
        resolveWadingAt,
        resolveFoliageCoverAt,
        hashSubCoord,
        ensureProceduralCrownTexture,
        createHighGrassOverlay
    });
})();

const _TW_EXPANDED_SUBGRID_CACHE = typeof WeakMap !== 'undefined' ? new WeakMap() : null;

export class TileWeaverPhaser {
    /**
     * Initializes and expands a TileWeaver dual-grid layer into a high-performance
     * 16x16 sub-quadrant Phaser TilemapLayer, automatically mounting synthesized 2.5D cliff
     * companion layers (`walls`, `lips`, `upper_walls`, `tops`, `tops_decor`) in exact depth order.
     */
    static createDualGridLayer(scene, map, layerName, tilesets, options = {}) {
        const baseTileSize = options.baseTileSize || map.tileWidth || 32;
        const subTileSize = baseTileSize / 2;
        const depth = options.depth !== undefined ? options.depth : 0;

        const rawMapData = (scene && scene.cache && scene.cache.tilemap && scene.cache.tilemap.get(map.key)?.data) || map;
        const rawLayer = (rawMapData.layers || []).find(l => l.name === layerName);
        if (!rawLayer) {
            console.warn(`[TileWeaverPhaser] Layer '${layerName}' not found in map data.`);
            return map.createLayer(layerName, tilesets, 0, 0);
        }

        const tilesetList = this._ensureEmbeddedCompanionTilesets(scene, map, rawMapData, tilesets);

        const isPreExpanded = rawMapData.tilewidth === subTileSize ||
            rawMapData.properties?.some?.(p => p.name === 'isPreExpandedSubGrid' && (p.value === true || p.value === 'true'));

        if (isPreExpanded) {
            const layerTsArg = tilesetList.length > 0 ? tilesetList : tilesets;
            const layer = map.createLayer(layerName, layerTsArg, 0, 0);
            if (layer) {
                if (typeof layer.setDepth === 'function') layer.setDepth(depth);
                layer.companionCliffLayers = this._mountCompanionCliffLayers(map, rawMapData, layerName, layerTsArg, depth, options, null);
            }
            return layer;
        }

        const terrainVertices = this._extractTerrainVertices(rawLayer, rawMapData, map);
        if (!terrainVertices) {
            const layerTsArg = tilesetList.length > 0 ? tilesetList : tilesets;
            const layer = map.createLayer(layerName, layerTsArg, 0, 0);
            if (layer) {
                if (typeof layer.setDepth === 'function') layer.setDepth(depth);
                let nonDualSubCtx = null;
                if (scene && scene.make && typeof scene.make.tilemap === 'function' &&
                    Array.isArray(rawLayer.properties) && rawLayer.properties.some(p => p && p.name === 'twCellMeta' && p.value)) {
                    const tsMetaMap = this._buildTilesetMetaMap(tilesetList, subTileSize, baseTileSize, rawMapData, scene);
                    nonDualSubCtx = {
                        scene,
                        rawLayer,
                        subWidth: map.width * 2,
                        subHeight: map.height * 2,
                        subTileSize,
                        tilesetMetaMap: tsMetaMap
                    };
                }
                layer.companionCliffLayers = this._mountCompanionCliffLayers(map, rawMapData, layerName, layerTsArg, depth, options, nonDualSubCtx);
            }
            return layer;
        }

        const autotiles = this._extractAutotileDefs(rawMapData);
        const materials = this._extractMaterialDefs(rawMapData);

        const tilesetMetaMap = this._buildTilesetMetaMap(tilesetList, subTileSize, baseTileSize, rawMapData, scene);

        const subWidth = map.width * 2;
        const subHeight = map.height * 2;

        const subData = this._buildSubQuadrantData({
            mapWidth: map.width,
            mapHeight: map.height,
            terrainVertices,
            autotiles,
            materials,
            tilesetMetaMap,
            baseTileSize,
            subTileSize
        });

        const subMap = scene.make.tilemap({
            data: subData,
            tileWidth: subTileSize,
            tileHeight: subTileSize,
            width: subWidth,
            height: subHeight
        });

        const subTilesets = this._attachSubTilesetsToSubMap(subMap, tilesetMetaMap, subTileSize);

        const groundOverlayGrids = [];
        const subLayer = subMap.createLayer(0, subTilesets, 0, 0);
        if (subLayer) {
            subLayer.setDepth(depth);
            subLayer.setScale(1.0);
            subLayer.name = layerName;
            subLayer.companionCliffLayers = this._mountCompanionCliffLayers(
                map, rawMapData, layerName, tilesets, depth, options,
                { scene, rawLayer, subWidth, subHeight, subTileSize, tilesetMetaMap, groundOverlayGrids }
            );
        }

        if (_TW_EXPANDED_SUBGRID_CACHE && rawMapData && typeof rawMapData === 'object') {
            const bushVertexVals = new Set();
            if (materials && typeof materials.forEach === 'function') {
                materials.forEach((m) => {
                    if (m && typeof m.vertexVal === 'number' &&
                        (m.isBush === true || (m.isBush === undefined && (m.aiMaterial === 'tall_grass' || m.aiMaterial === 'bush')))) {
                        bushVertexVals.add(m.vertexVal);
                    }
                });
            }
            let list = _TW_EXPANDED_SUBGRID_CACHE.get(rawMapData);
            if (!list) {
                list = [];
                _TW_EXPANDED_SUBGRID_CACHE.set(rawMapData, list);
            }
            const existingIdx = list.findIndex(e => e && e.layerName === layerName);
            const rec = { layerName, subData, groundOverlayGrids, tilesetMetaMap, subTileSize, terrainVertices, bushVertexVals };
            if (existingIdx >= 0) list[existingIdx] = rec;
            else list.push(rec);
        }

        return subLayer;
    }

    /**
     * Attaches gutterless 16x16 sub-tilesets onto a `scene.make.tilemap` instance.
     * @private
     */
    static _attachSubTilesetsToSubMap(subMap, tilesetMetaMap, subTileSize) {
        const subTilesets = [];
        if (!subMap || !tilesetMetaMap || !Array.isArray(tilesetMetaMap.list)) return subTilesets;
        tilesetMetaMap.list.forEach(tsMeta => {
            if (tsMeta.isCollection) return;
            const textureKey = tsMeta.textureKey || tsMeta.name;
            const added = subMap.addTilesetImage(
                tsMeta.name,
                textureKey,
                subTileSize,
                subTileSize,
                0,
                0,
                tsMeta.subFirstGid
            );
            if (added) subTilesets.push(added);
        });
        return subTilesets;
    }

    /**
     * Computes deterministic companion pass depth supporting BOTH legacy `step = 0.1` (`Test 13D`)
     * AND interleaved 2.5D sprite occlusion (`step = 100` -> `walls: +10, lips: +15, Entities: +20..55,
     * upper_walls: +56, tops: +60, tops_decor: +65`).
     * @private
     */
    static _computeCompanionPassDepth(baseDepth, elevationZ, cliffPass, step, seqIndex, emitBeforeParent = false) {
        if (elevationZ <= 0) {
            return baseDepth + (0.01 * step) + (0.0005 * step * seqIndex);
        }
        let passFraction = 0.60; // 'tops'
        if (cliffPass === 'walls') passFraction = 0.10;
        else if (cliffPass === 'lips') passFraction = 0.15;
        else if (cliffPass === 'upper_walls') passFraction = 0.56;
        else if (cliffPass === 'tops_decor') passFraction = 0.65;

        const standardDepth = baseDepth + (elevationZ - 1) * step + (passFraction * step) + (0.0001 * step * seqIndex);
        if (emitBeforeParent && cliffPass === 'walls') {
            const underOffset = Math.min(0.25, 0.02 * step);
            const underParentDepth = baseDepth - underOffset + (0.0001 * step * seqIndex);
            const minPlateauClearDepth = (elevationZ > 1)
                ? ((elevationZ - 1) * step + (passFraction * step) + (0.0001 * step * seqIndex))
                : -Infinity;
            return Math.max(minPlateauClearDepth, underParentDepth);
        }
        return standardDepth;
    }

    /**
     * Automatically mounts synthesized TileWeaver 2.5D cliff & alpha-overlay companion sub-layers
     * (`__twSynthesizedSubLayer: true`) above `layerName`. When mounting from a `32x32` `.tmj` with
     * `twCellMeta` + `scene.make.tilemap`, expands cliff overlays onto `16x16` `subMap`s so `halfCrop`
     * and the `48px` front-clearance cutline render identically to Pre-Expanded `.tmj`!
     *
     * @private
     */
    static _mountCompanionCliffLayers(map, rawMapData, layerName, tilesets, baseDepth, options = {}, subExpandCtx = null) {
        if (options.mountCompanionLayers === false || !rawMapData || !Array.isArray(rawMapData.layers)) {
            return [];
        }

        // WHY (`RT2-07`): Unify `elevationDepthStep = 100` automatically when `rawMapData` carries `twHighGrass16`
        // (unless explicitly overridden via `elevationDepthStep` or `useInterleavedElevationDepths: false`) so 2.5D
        // companion cliff passes (`walls +10..tops +60`) interleave seamlessly with entities & scattered clumps (`+20..+55`)!
        const hasMapHighGrass = Boolean(
            rawMapData && (
                rawMapData.twHighGrass16 ||
                (Array.isArray(rawMapData.properties) && rawMapData.properties.some(p => p && p.name === 'twHighGrass16' && p.value)) ||
                (rawMapData.properties && rawMapData.properties.twHighGrass16)
            )
        );
        const step = options.elevationDepthStep !== undefined
            ? options.elevationDepthStep
            : ((options.useInterleavedElevationDepths || (options.useInterleavedElevationDepths !== false && hasMapHighGrass)) ? 100 : 0.1);

        // If `32x32` `.tmj` carries `twCellMeta` and `scene.make.tilemap` is available, expand to 16x16 sub-quadrants!
        if (subExpandCtx && subExpandCtx.scene && subExpandCtx.scene.make &&
            typeof subExpandCtx.scene.make.tilemap === 'function' && subExpandCtx.rawLayer) {
            const expanded = this._mountExpanded16CompanionLayersFromCellMeta(rawMapData, layerName, baseDepth, step, subExpandCtx);
            if (expanded && expanded.length > 0) {
                return expanded;
            }
        }

        if (!map || typeof map.createLayer !== 'function') return [];
        const mounted = [];
        const parentRawIdx = rawMapData.layers.findIndex(rl => rl && rl.type === 'tilelayer' && rl.name === layerName);

        for (let i = 0; i < rawMapData.layers.length; i++) {
            const l = rawMapData.layers[i];
            if (!l || l.type !== 'tilelayer') continue;

            let isSynth = false;
            let parentName = '';
            let elevationZ = 0;
            let cliffPass = '';

            if (Array.isArray(l.properties)) {
                for (let pi = 0; pi < l.properties.length; pi++) {
                    const p = l.properties[pi];
                    if (!p) continue;
                    if (p.name === '__twSynthesizedSubLayer' && (p.value === true || p.value === 'true')) {
                        isSynth = true;
                    } else if (p.name === '__twParentLayerName' && p.value !== undefined) {
                        parentName = String(p.value);
                    } else if (p.name === 'elevationZ' && p.value !== undefined) {
                        elevationZ = parseInt(p.value, 10) || 0;
                    } else if (p.name === 'cliffPass' && p.value !== undefined) {
                        cliffPass = String(p.value);
                    }
                }
            }

            const matchesParent = isSynth && (
                parentName === layerName ||
                String(l.name || '').startsWith(`${layerName}__tw_`)
            );
            if (!matchesParent) continue;

            const emitBeforeParent = (parentRawIdx >= 0 && i < parentRawIdx && cliffPass === 'walls');
            const created = map.createLayer(l.name, tilesets, 0, 0);
            if (created) {
                const compDepth = this._computeCompanionPassDepth(baseDepth, elevationZ, cliffPass, step, mounted.length + 1, emitBeforeParent);
                if (typeof created.setDepth === 'function') {
                    created.setDepth(compDepth);
                }
                created.elevationZ = elevationZ;
                created.cliffPass = cliffPass;
                created.emitBeforeParent = emitBeforeParent;
                mounted.push(created);
            }
        }

        return mounted;
    }

    /**
     * Expands `32x32` `twCellMeta` cliff overlays from a standard `.tmj` onto `16x16` Phaser `subMap`
     * layers (`walls`, `lips`, `upper_walls`, `tops`, `tops_decor`) at scene init (`[P0-1]`).
     * @private
     */
    static _mountExpanded16CompanionLayersFromCellMeta(rawMapData, layerName, baseDepth, step, ctx) {
        const { scene, rawLayer, subWidth, subHeight, subTileSize, tilesetMetaMap } = ctx;
        if (!Array.isArray(rawLayer.properties)) return null;
        const metaProp = rawLayer.properties.find(p => p && p.name === 'twCellMeta' && p.value);
        if (!metaProp) return null;

        let cellMetaSparse = null;
        try {
            cellMetaSparse = typeof metaProp.value === 'string' ? JSON.parse(metaProp.value) : metaProp.value;
        } catch (_) {
            return null;
        }
        if (!Array.isArray(cellMetaSparse) || cellMetaSparse.length === 0) return null;

        const nav = this.decodeCliffNav(rawMapData);
        const resolveMeta = (tsId) => {
            if (tsId && tilesetMetaMap.byId.has(String(tsId))) return tilesetMetaMap.byId.get(String(tsId));
            return tilesetMetaMap.defaultGroundMeta;
        };

        const mapSubQuadTransform = (dx, dy, flipH, flipV, rotation) => {
            let x = dx ? 0.5 : -0.5;
            let y = dy ? 0.5 : -0.5;
            const rot = ((rotation || 0) % 360 + 360) % 360;
            if (rot === 90) { const nx = y; const ny = -x; x = nx; y = ny; }
            else if (rot === 180) { x = -x; y = -y; }
            else if (rot === 270) { const nx = -y; const ny = x; x = nx; y = ny; }
            if (flipH) x = -x;
            if (flipV) y = -y;
            return { sx: x > 0 ? 1 : 0, sy: y > 0 ? 1 : 0 };
        };

        const getPocketAt = (qx, qy) => {
            if (!nav || !nav.data || qx < 0 || qy < 0 || qx >= nav.width || qy >= nav.height) return 0;
            const w = nav.data[qy * nav.width + qx];
            const upZ = w & 0x0F;
            const lowZ = (w & 0xF0) >>> 4;
            return upZ > lowZ ? upZ : 0;
        };

        const classifySubQuad = (ov, c, r, dx, dy, isCanyonClamped) => {
            if (ov.isElevatedGround || ov.cliffPass === 'tops_decor') return 'tops_decor';

            const sx = c * 2 + dx;
            const sy = r * 2 + dy;
            const pocketUpZ = getPocketAt(sx, sy);
            const inPocket = pocketUpZ > 0;

            if (ov.isTransitionOverlay) {
                const targetUpperZ = ov.upperZ || ov.elevationZ || 1;
                if (ov.transitionKind === 'ledge') {
                    if (inPocket) return 'tops';
                    if (ov.transitionDir === 'west' && dx === 1 && getPocketAt(sx + 1, sy) === targetUpperZ) return 'tops';
                    if (ov.transitionDir === 'east' && dx === 0 && getPocketAt(sx - 1, sy) === targetUpperZ) return 'tops';
                    return 'lips';
                }
                if (ov.slotKey === 'stair_e_top') {
                    const isTurfHalf = ov.flipH ? (dx === 1) : (dx === 0);
                    if (isTurfHalf) {
                        if (inPocket) return 'tops';
                        if (ov.flipH && getPocketAt(sx + 1, sy) === targetUpperZ) return 'tops';
                        if (!ov.flipH && getPocketAt(sx - 1, sy) === targetUpperZ) return 'tops';
                    }
                }
                if (ov.subPassHint) return ov.subPassHint;
            }

            if (!ov.slotKey) return ov.cliffPass === 'walls' ? 'walls' : 'tops';

            if (ov.cliffPass === 'walls') {
                if (ov.isWallBase || isCanyonClamped) return 'walls';
                if (inPocket && pocketUpZ === (ov.topZ || ov.elevationZ)) return 'upper_walls';
                return 'walls';
            }
            const k = ov.slotKey;
            if (k === 'grid_15' || k === 'var_top_1' || k === 'grid_8' || k === 'grid_12' || k === 'grid_4' || k === 'grid_13' || k === 'grid_14') {
                return 'tops';
            }
            if (k === 'grid_9') return dx === 1 ? 'tops' : (inPocket ? 'tops' : 'lips');
            if (k === 'grid_6') return dx === 0 ? 'tops' : (inPocket ? 'tops' : 'lips');
            if (inPocket) return 'tops';
            if (k === 'grid_10' && dx === 1 && getPocketAt(sx + 1, sy) === ov.elevationZ) return 'tops';
            if (k === 'grid_5' && dx === 0 && getPocketAt(sx - 1, sy) === ov.elevationZ) return 'tops';
            return 'lips';
        };

        const resolveSubTierZ = (ov, passLabel, baseTierZ, c, r, dx, dy, isCanyonClamped) => {
            if (passLabel === 'tops' || passLabel === 'upper_walls' || passLabel === 'tops_decor') {
                if (ov.isTransitionOverlay && ov.upperZ) return Math.max(baseTierZ, ov.upperZ);
                return baseTierZ;
            }
            if (isCanyonClamped || ov.isTransitionOverlay) return baseTierZ;
            if (passLabel === 'walls') {
                if (typeof ov.footZ === 'number') return Math.min(baseTierZ, Math.max(1, ov.footZ + 1));
                if (nav && nav.data) {
                    const sx = c * 2 + dx, sy = r * 2 + dy;
                    if (sx < nav.width && sy < nav.height) {
                        const wUp = nav.data[sy * nav.width + sx] & 0x0F;
                        if (wUp < baseTierZ) return Math.min(baseTierZ, Math.max(1, wUp + 1));
                    }
                }
                return baseTierZ;
            }
            if (passLabel === 'lips' && nav && nav.data) {
                const sx = c * 2 + dx, sy = r * 2 + dy;
                const topZ = ov.elevationZ || baseTierZ;
                const sampleLowZ = (qx, qy) => {
                    if (qx < 0 || qy < 0 || qx >= nav.width || qy >= nav.height) return -1;
                    const w = nav.data[qy * nav.width + qx];
                    const up = w & 0x0F, low = (w & 0xF0) >>> 4;
                    const zVal = up > low ? low : up;
                    return zVal < topZ ? zVal : -1;
                };
                let adjLowZ = sampleLowZ(sx, sy);
                const neighbors = [[sx, sy + 1], [sx, sy - 1], [sx - 1, sy], [sx + 1, sy]];
                for (let ni = 0; ni < neighbors.length; ni++) {
                    const nz = sampleLowZ(neighbors[ni][0], neighbors[ni][1]);
                    if (nz > adjLowZ) adjLowZ = nz;
                }
                if (adjLowZ >= 0) return Math.min(baseTierZ, Math.max(1, adjLowZ + 1));
            }
            return baseTierZ;
        };

        const buckets = new Map();
        const getOrMakeBucket = (rank, suffix, elevationZ, cliffPass) => {
            let b = buckets.get(rank);
            if (!b) {
                b = {
                    rank,
                    suffix,
                    elevationZ,
                    cliffPass,
                    grid: Array.from({ length: subHeight }, () => new Array(subWidth).fill(0)),
                    transforms: [],
                    nonEmpty: false
                };
                buckets.set(rank, b);
            }
            return b;
        };

        const cellOccupied = (b, c, r) => {
            if (!b) return false;
            return b.grid[r * 2][c * 2] !== 0 || b.grid[r * 2][c * 2 + 1] !== 0 ||
                   b.grid[r * 2 + 1][c * 2] !== 0 || b.grid[r * 2 + 1][c * 2 + 1] !== 0;
        };

        const pickBucket = (tierZ, passLabel, c, r) => {
            let sOff = 20, mOff = 24, bName = 'tops';
            if (passLabel === 'walls') { sOff = 10; mOff = 15; bName = 'walls'; }
            else if (passLabel === 'lips') { sOff = 16; mOff = 17; bName = 'lips'; }
            else if (passLabel === 'upper_walls') { sOff = 18; mOff = 19; bName = 'upper_walls'; }
            else if (passLabel === 'tops_decor') { sOff = 25; mOff = 34; bName = 'tops_decor'; }
            let off = sOff;
            while (off < mOff && cellOccupied(buckets.get(tierZ * 100 + off), c, r)) off++;
            const idx = off - sOff;
            const suffix = idx === 0 ? `__tw_z${tierZ}_${bName}` : (idx === 1 && bName !== 'tops_decor' ? `__tw_z${tierZ}_${bName}_b` : `__tw_z${tierZ}_${bName}_${idx + 1}`);
            return getOrMakeBucket(tierZ * 100 + off, suffix, tierZ, passLabel);
        };

        const writeOv = (b, c, r, ov, qMask) => {
            if (Array.isArray(ov.subQuads) && ov.subQuads.length === 4) {
                for (let dy = 0; dy <= 1; dy++) {
                    for (let dx = 0; dx <= 1; dx++) {
                        if (!(qMask & (1 << (dy * 2 + dx)))) continue;
                        const q = ov.subQuads[dy * 2 + dx];
                        if (!q) continue;
                        const qMeta = resolveMeta(q.tilesetId || ov.tilesetId);
                        b.grid[r * 2 + dy][c * 2 + dx] = qMeta.subFirstGid + ((q.ty || 0) * 2 + dy) * qMeta.subCols + ((q.tx || 0) * 2 + dx);
                        b.nonEmpty = true;
                    }
                }
                return;
            }
            const tMeta = resolveMeta(ov.tilesetId);
            const hasTransform = Boolean(ov.flipH || ov.flipV || ov.rotation);
            for (let dy = 0; dy <= 1; dy++) {
                for (let dx = 0; dx <= 1; dx++) {
                    if (!(qMask & (1 << (dy * 2 + dx)))) continue;
                    if (ov.halfCrop === 'left' && dx === 1) continue;
                    if (ov.halfCrop === 'right' && dx === 0) continue;
                    const { sx, sy } = mapSubQuadTransform(dx, dy, ov.flipH, ov.flipV, ov.rotation);
                    const gx = c * 2 + dx;
                    const gy = r * 2 + dy;
                    const gid = tMeta.subFirstGid + ((ov.ty || 0) * 2 + sy) * tMeta.subCols + ((ov.tx || 0) * 2 + sx);
                    b.grid[gy][gx] = gid;
                    if (hasTransform) {
                        b.transforms.push({
                            gx,
                            gy,
                            flipH: Boolean(ov.flipH),
                            flipV: Boolean(ov.flipV),
                            rotation: ov.rotation || 0
                        });
                    }
                    b.nonEmpty = true;
                }
            }
        };

        const passOrderRank = { walls: 0, lips: 1, upper_walls: 2, tops: 3, tops_decor: 4 };
        const parentIsDualGrid = Boolean(
            rawLayer && Array.isArray(rawLayer.properties) &&
            rawLayer.properties.some(p => p && p.name === 'isDualGrid' && (p.value === true || p.value === 'true'))
        ) || cellMetaSparse.some(e => e && e.d === 1);
        const parentRawIdx = Array.isArray(rawMapData.layers)
            ? rawMapData.layers.findIndex(rl => rl && rl.type === 'tilelayer' && rl.name === layerName)
            : -1;

        for (let si = 0; si < cellMetaSparse.length; si++) {
            const entry = cellMetaSparse[si];
            if (!entry || !Array.isArray(entry.o)) continue;
            const c = entry.c | 0;
            const r = entry.r | 0;
            if (c * 2 + 1 >= subWidth || r * 2 + 1 >= subHeight) continue;

            let gSlot = 0;
            const cliffOvs = [];
            for (let oi = 0; oi < entry.o.length; oi++) {
                const ov = entry.o[oi];
                if (!ov) continue;
                if (ov.isCliffOverlay) {
                    cliffOvs.push(ov);
                } else if (ov.isWallpaperOverlay || ov.isPortalOverlay) {
                    const wpTierZ = Math.max(1, ov.elevationZ || 1);
                    const wpPass = ov.cliffPass === 'tops' ? 'tops' : 'walls';
                    const b = pickBucket(wpTierZ, wpPass, c, r);
                    if (!parentIsDualGrid && wpPass === 'walls') {
                        b.hasUnderBaseWallpaper = true;
                    }
                    writeOv(b, c, r, ov, 15);
                } else {
                    const b = getOrMakeBucket(gSlot, gSlot === 0 ? '__tw_ground_overlays' : `__tw_ground_overlays_${gSlot + 1}`, 0, 'ground_overlay');
                    writeOv(b, c, r, ov, 15);
                    gSlot++;
                }
            }

            for (let ci = 0; ci < cliffOvs.length; ci++) {
                const ov = cliffOvs[ci];
                let tierZ = Math.max(1, ov.elevationZ || 1);
                let clamped = false;
                if (ov.cliffPass === 'walls') {
                    for (let cj = ci + 1; cj < cliffOvs.length; cj++) {
                        const lz = Math.max(1, cliffOvs[cj].elevationZ || 1);
                        if (lz < tierZ) { tierZ = lz; clamped = true; }
                    }
                }
                const subGroups = [];
                for (let dy = 0; dy <= 1; dy++) {
                    for (let dx = 0; dx <= 1; dx++) {
                        if (ov.halfCrop === 'left' && dx === 1) continue;
                        if (ov.halfCrop === 'right' && dx === 0) continue;
                        if (Array.isArray(ov.subQuads) && ov.subQuads.length === 4 && !ov.subQuads[dy * 2 + dx]) continue;
                        const p = classifySubQuad(ov, c, r, dx, dy, clamped);
                        const subTierZ = resolveSubTierZ(ov, p, tierZ, c, r, dx, dy, clamped);
                        let hit = null;
                        for (let gi = 0; gi < subGroups.length; gi++) {
                            if (subGroups[gi].tierZ === subTierZ && subGroups[gi].pLabel === p) {
                                hit = subGroups[gi];
                                break;
                            }
                        }
                        if (!hit) {
                            hit = {
                                tierZ: subTierZ,
                                pLabel: p,
                                qMask: 0,
                                sortOrder: subTierZ * 10 + (passOrderRank[p] || 0)
                            };
                            subGroups.push(hit);
                        }
                        hit.qMask |= (1 << (dy * 2 + dx));
                    }
                }
                if (subGroups.length > 1) {
                    subGroups.sort((a, b) => a.sortOrder - b.sortOrder);
                }
                for (let gi = 0; gi < subGroups.length; gi++) {
                    const g = subGroups[gi];
                    const b = pickBucket(g.tierZ, g.pLabel, c, r);
                    b.hasCliffOverlay = true;
                    writeOv(b, c, r, ov, g.qMask);
                }
            }
        }

        const sorted = Array.from(buckets.values()).filter(b => b.nonEmpty).sort((a, b) => a.rank - b.rank);
        if (Array.isArray(ctx.groundOverlayGrids)) {
            for (let bi = 0; bi < sorted.length; bi++) {
                if (sorted[bi].cliffPass === 'ground_overlay') {
                    ctx.groundOverlayGrids.push(sorted[bi].grid);
                }
            }
        }
        const mounted = [];
        for (let bi = 0; bi < sorted.length; bi++) {
            const b = sorted[bi];
            const cMap = scene.make.tilemap({
                data: b.grid,
                tileWidth: subTileSize,
                tileHeight: subTileSize,
                width: subWidth,
                height: subHeight
            });
            const cTilesets = this._attachSubTilesetsToSubMap(cMap, tilesetMetaMap, subTileSize);
            const cLayer = cMap.createLayer(0, cTilesets, 0, 0);
            if (cLayer) {
                if (b.transforms.length > 0) {
                    for (let ti = 0; ti < b.transforms.length; ti++) {
                        const tf = b.transforms[ti];
                        const tile = (typeof cLayer.getTileAt === 'function' ? cLayer.getTileAt(tf.gx, tf.gy) : null) ||
                                     (cLayer.layer && cLayer.layer.data && cLayer.layer.data[tf.gy] ? cLayer.layer.data[tf.gy][tf.gx] : null);
                        if (tile) {
                            const rot = ((tf.rotation || 0) % 360 + 360) % 360;
                            tile.flipX = Boolean(tf.flipH);
                            tile.flipY = Boolean(tf.flipV);
                            if (rot !== 0) tile.rotation = (rot * Math.PI) / 180;
                        }
                    }
                }
                const fullName = `${layerName}${b.suffix}`;
                const synthRawIdx = (parentRawIdx >= 0 && Array.isArray(rawMapData.layers))
                    ? rawMapData.layers.findIndex(rl => rl && rl.name === fullName)
                    : -1;
                const emitBeforeParent = Boolean(
                    b.cliffPass === 'walls' && (
                        (synthRawIdx >= 0 && synthRawIdx < parentRawIdx) ||
                        (b.hasUnderBaseWallpaper && !b.hasCliffOverlay)
                    )
                );
                const compDepth = this._computeCompanionPassDepth(baseDepth, b.elevationZ, b.cliffPass, step, mounted.length + 1, emitBeforeParent);
                if (typeof cLayer.setDepth === 'function') cLayer.setDepth(compDepth);
                if (typeof cLayer.setScale === 'function') cLayer.setScale(1.0);
                cLayer.name = fullName;
                cLayer.elevationZ = b.elevationZ;
                cLayer.cliffPass = b.cliffPass;
                cLayer.emitBeforeParent = emitBeforeParent;
                cLayer.subTileTransforms = b.transforms;
                mounted.push(cLayer);
            }
        }
        return mounted;
    }

    // =========================================================================
    // PHASER 3 ARCADE 2.5D CLIFF COLLIDER & RUNTIME ELEVATION HELPERS
    // =========================================================================

    /**
     * Decodes `twCliffNav16` from a Phaser `Tilemap`, raw `.tmj` data object, or RLE16 payload.
     */
    static decodeCliffNav(mapOrData, scene = null) {
        const raw = (scene && scene.cache && scene.cache.tilemap && mapOrData && mapOrData.key && scene.cache.tilemap.get(mapOrData.key)?.data) || mapOrData;
        return _TW_CLIFF_NAV.decodeNav16(raw);
    }

    /**
     * Decodes `twHighGrass16` from a Phaser `Tilemap`, raw `.tmj` data object, or RLE16 payload.
     */
    static decodeHighGrass(mapOrData, scene = null) {
        const raw = (scene && scene.cache && scene.cache.tilemap && mapOrData && mapOrData.key && scene.cache.tilemap.get(mapOrData.key)?.data) || mapOrData;
        return _TW_HIGH_GRASS.decodeHighGrass16(raw);
    }

    /**
     * Statelessly evaluates `{ inHighGrass, rawDepthPx, depthPx, isCutout, subX, subY }` at `(xFeet, yFeet)`.
     */
    static resolveHighGrassWading(hgGrid, xFeet, yFeet, opts = {}) {
        return _TW_HIGH_GRASS.resolveWadingAt(hgGrid, xFeet, yFeet, opts);
    }

    /**
     * Statelessly evaluates authoritative `0..1` foliage stealth cover (`{ inFootGrass, footDepthPx, visualCoverPx, coverRatio }`),
     * including behind-curtain cover `1..3` sub-rows north of tall grass (`RT2-10`).
     */
    static resolveFoliageCoverAt(hgGrid, xFeet, yFeet, opts = {}) {
        return _TW_HIGH_GRASS.resolveFoliageCoverAt(hgGrid, xFeet, yFeet, opts);
    }

    /**
     * Creates a Zero-GC, Zero-Batch-Break Pooled AOI High Grass Controller for Phaser 3.
     */
    static createHighGrassOverlay(scene, map, options = {}) {
        const rawMapData = (scene && scene.cache && scene.cache.tilemap && map && map.key && scene.cache.tilemap.get(map.key)?.data) || map;
        const cachedExpanded = (!options.expandedSubLayers && _TW_EXPANDED_SUBGRID_CACHE && rawMapData && typeof rawMapData === 'object')
            ? _TW_EXPANDED_SUBGRID_CACHE.get(rawMapData)
            : options.expandedSubLayers;
        return _TW_HIGH_GRASS.createHighGrassOverlay(scene, map, cachedExpanded ? { ...options, expandedSubLayers: cachedExpanded } : options);
    }

    /**
     * Computes normalized interleaved sprite render depth (`baseDepth + renderZ * 100 + 20 .. +55`).
     */
    static computeEntityDepth(yFeet, renderZ = 0, mapHeightPx = 16384, options = {}) {
        return _TW_CLIFF_NAV.computeEntityDepth(yFeet, renderZ, mapHeightPx, options);
    }

    /**
     * Statelessly evaluates `{ z, renderZ, inShadow, isBehindOverhang, isOnStairs, isFullyOccluded }`.
     */
    static resolveEntityElevation(nav, x, y, prevZ = 0, spriteHeight = 32) {
        return _TW_CLIFF_NAV.resolveEntityElevation(nav, x, y, prevZ, spriteHeight);
    }

    /**
     * Resolves static `objectgroup` prop elevation `Z` (`elevationZ` -> `inferredElevationZ` -> footpoint `nav`).
     */
    static resolveObjectElevationZ(nav, obj) {
        return _TW_CLIFF_NAV.resolveObjectElevationZ(nav, obj);
    }

    /**
     * Broadphase Cross-Z interaction guard (`|a.renderZ - b.renderZ| <= 0.55`).
     */
    static canEntitiesInteractAcrossZ(entityA, entityB, maxDeltaZ = 0.55) {
        return _TW_CLIFF_NAV.canEntitiesInteractAcrossZ(entityA, entityB, maxDeltaZ);
    }

    /**
     * Creates an invisible `16x16` structural Arcade `TilemapLayer` (`recalculateFaces = false`) wired
     * with dynamic 4-neighbor face exposure in `processCallback(entity, tile)`:
     *  - Prevents `gid = 0` plateau walk-offs (`Z = 1` players stop cleanly at every `16px` cliff rim!)
     *  - Allows `Z = 0` players into height-scaled (`16px / 48px / 80px`) northern overhang pockets with
     *    zero internal wall-seam snagging!
     *  - Allows seamless bidirectional traversal of South, East, and West staircases!
     *
     * @param {Object} scene - Phaser.Scene instance
     * @param {Object} map - Phaser.Tilemaps.Tilemap or raw `.tmj` JSON
     * @param {Object|Array} entities - Player sprite, Group, or array of Arcade physics entities
     * @param {Object} [options]
     * @returns {{ nav: Object, collisionLayer: Object|null, collider: Object|null, processCallback: Function, updateEntity: Function, evaluateLedgeHop: Function }}
     */
    static createCliffCollider(scene, map, entities, options = {}) {
        const rawMapData = (scene && scene.cache && scene.cache.tilemap && map && map.key && scene.cache.tilemap.get(map.key)?.data) || map;
        const nav = options.nav ? _TW_CLIFF_NAV.decodeNav16(options.nav) : _TW_CLIFF_NAV.decodeNav16(rawMapData);

        const baseDepth = options.baseDepth || 0;
        const step = options.elevationDepthStep !== undefined ? options.elevationDepthStep : 100;
        const cachedExpanded = (_TW_EXPANDED_SUBGRID_CACHE && rawMapData && typeof rawMapData === 'object')
            ? _TW_EXPANDED_SUBGRID_CACHE.get(rawMapData)
            : null;
        const highGrassOverlay = options.enableHighGrass !== false
            ? _TW_HIGH_GRASS.createHighGrassOverlay(scene, rawMapData, {
                nav,
                hgGrid: options.hgGrid,
                wadeStyle: options.wadeStyle || 'crown',
                maxPoolSize: options.maxGrassPoolSize || 64,
                maxCameraClumps: options.maxCameraClumps || 768,
                baseDepth,
                elevationDepthStep: step,
                mapHeightPx: options.mapHeightPx,
                camera: options.camera,
                defaultTint: options.grassTint,
                expandedSubLayers: options.expandedSubLayers || cachedExpanded
            })
            : null;
        const hgGrid = highGrassOverlay ? highGrassOverlay.hgGrid : null;
        const mapHeightPx = options.mapHeightPx ||
            (nav ? nav.height * nav.subTileSize : (hgGrid ? hgGrid.height * hgGrid.subTileSize : ((map && map.heightInPixels) ||
            ((rawMapData && rawMapData.height && rawMapData.tileheight) ? rawMapData.height * rawMapData.tileheight : 16384))));

        const processCallback = (entity, tile) => {
            if (!nav || !tile) return false;
            const body = (entity && entity.body) || entity;
            const bw = (body && body.width) || 16;
            const bh = (body && body.height) || 12;
            const cx = (body && body.x !== undefined) ? (body.x + bw * 0.5) : ((entity && entity.x) || 0);
            const cy = (body && body.y !== undefined) ? (body.y + bh * 0.5) : ((entity && entity.y) || 0);
            const ez = (entity && typeof entity.z === 'number') ? entity.z : ((body && body.z) || 0);

            const ctx = _TW_CLIFF_NAV.buildEntityNavContext(nav, cx, cy, ez, bw, bh);
            if (!_TW_CLIFF_NAV.isSubCellBlocked(nav, tile.x, tile.y, ez, ctx)) {
                return false;
            }

            // Dynamically expose ONLY faces bordering unblocked sub-cells for this entity's elevation `ez`
            // (`[P0-6]` — eliminates internal 16px wall-seam snagging while keeping dynamic overhang walls crisp!)
            tile.collideUp    = !_TW_CLIFF_NAV.isSubCellBlocked(nav, tile.x, tile.y - 1, ez, ctx);
            tile.collideDown  = !_TW_CLIFF_NAV.isSubCellBlocked(nav, tile.x, tile.y + 1, ez, ctx);
            tile.collideLeft  = !_TW_CLIFF_NAV.isSubCellBlocked(nav, tile.x - 1, tile.y, ez, ctx);
            tile.collideRight = !_TW_CLIFF_NAV.isSubCellBlocked(nav, tile.x + 1, tile.y, ez, ctx);

            if (typeof options.processCallback === 'function') {
                const allowed = options.processCallback(entity, tile, nav, ctx);
                if (allowed === false) return false;
            }
            return Boolean(tile.collideUp || tile.collideDown || tile.collideLeft || tile.collideRight);
        };

        let collisionLayer = null;
        let collider = null;

        if (nav && scene && scene.make && typeof scene.make.tilemap === 'function') {
            const texKey = '__tw_cliff_nav_16';
            if (scene.textures && typeof scene.textures.exists === 'function' && !scene.textures.exists(texKey) &&
                typeof scene.textures.createCanvas === 'function') {
                const cTex = scene.textures.createCanvas(texKey, nav.subTileSize, nav.subTileSize);
                if (cTex && typeof cTex.refresh === 'function') cTex.refresh();
            }

            const gridData = Array.from({ length: nav.height }, () => new Array(nav.width).fill(1));
            const navMap = scene.make.tilemap({
                data: gridData,
                tileWidth: nav.subTileSize,
                tileHeight: nav.subTileSize,
                width: nav.width,
                height: nav.height
            });
            const navTs = navMap.addTilesetImage(texKey, texKey, nav.subTileSize, nav.subTileSize, 0, 0, 1);
            collisionLayer = navMap.createLayer(0, navTs || [], 0, 0);

            if (collisionLayer) {
                if (typeof collisionLayer.setVisible === 'function') collisionLayer.setVisible(false);
                // `recalculateFaces = false` so Phaser leaves face calculation to `processCallback`
                if (typeof collisionLayer.setCollision === 'function') {
                    collisionLayer.setCollision(1, true, false);
                }
                if (entities && scene.physics && scene.physics.add && typeof scene.physics.add.collider === 'function') {
                    collider = scene.physics.add.collider(
                        entities,
                        collisionLayer,
                        options.collideCallback || null,
                        processCallback,
                        options.callbackContext || scene
                    );
                }
            }
        }

        const updateEntity = (entity, entityOpts = {}) => {
            if (!entity || (!nav && !hgGrid)) return null;
            const hasBody = Boolean(entity.body && typeof entity.body === 'object');
            const body = hasBody ? entity.body : null;
            const bw = (body && body.width) || 16;
            const bh = (body && body.height) || 12;
            const sprW = entityOpts.spriteWidth || entity.displayWidth || entity.width || 32;
            const sprH = entityOpts.spriteHeight || entity.displayHeight || entity.height || 32;
            const originX = typeof entity.originX === 'number' ? entity.originX : 0.5;
            const originY = typeof entity.originY === 'number' ? entity.originY : 1.0;
            const cx = body && body.x !== undefined ? (body.x + bw * 0.5) : ((entity.x || 0) + (0.5 - originX) * sprW);
            const yFeet = body ? (body.bottom !== undefined ? body.bottom : ((body.y || 0) + bh)) : ((entity.y || 0) + (1.0 - originY) * sprH);
            const cy = body && body.y !== undefined ? (body.y + bh * 0.5) : (yFeet - bh * 0.5);

            const elev = nav
                ? _TW_CLIFF_NAV.resolveEntityElevation(
                    nav,
                    cx,
                    cy,
                    typeof entity.z === 'number' ? entity.z : 0,
                    entityOpts.spriteHeight || 32
                )
                : {
                    z: typeof entity.z === 'number' ? entity.z : 0,
                    renderZ: typeof entity.renderZ === 'number' ? entity.renderZ : (typeof entity.z === 'number' ? entity.z : 0),
                    inShadow: false,
                    isBehindOverhang: false,
                    isOnStairs: false,
                    isFullyOccluded: false
                };
            entity.z = elev.z;
            entity.renderZ = elev.renderZ;
            entity.inCliffShadow = elev.inShadow;
            entity.isBehindCliff = elev.isBehindOverhang;
            entity.isOnStairs = elev.isOnStairs;
            entity.isFullyOccludedByCliff = elev.isFullyOccluded;

            const computedDepth = _TW_CLIFF_NAV.computeEntityDepth(yFeet, elev.renderZ, mapHeightPx, {
                baseDepth,
                elevationDepthStep: step
            });
            if (entityOpts.autoDepth !== false) {
                if (typeof entity.setDepth === 'function') {
                    entity.setDepth(computedDepth);
                } else {
                    entity.depth = computedDepth;
                }
            }

            if (entityOpts.applyShadowTint && typeof entity.setTint === 'function' && typeof entity.clearTint === 'function') {
                if (elev.inShadow) {
                    entity.setTint(entityOpts.shadowTint !== undefined ? entityOpts.shadowTint : 0xdbeafe);
                } else {
                    entity.clearTint();
                }
            }

            if (highGrassOverlay && entityOpts.enableHighGrass !== false) {
                const wade = highGrassOverlay.updateEntity(entity, {
                    ...entityOpts,
                    isOnStairs: elev.isOnStairs,
                    nav
                });
                elev.inHighGrass = wade.inHighGrass;
                elev.highGrassDepthPx = wade.depthPx;
                elev.foliageCoverPx = entity.foliageCoverPx || 0;
                elev.foliageCoverRatio = entity.foliageCoverRatio || 0;
            }
            return elev;
        };

        const evaluateLedgeHop = (entity, inputDx, inputDy, dtMs, hopOpts) => {
            if (!entity || !nav) return null;
            const body = entity.body || entity;
            if (typeof body.z !== 'number') body.z = entity.z || 0;
            return _TW_CLIFF_NAV.evaluateLedgeHopTrigger(nav, body, inputDx, inputDy, dtMs, hopOpts);
        };

        return {
            nav,
            hgGrid,
            highGrassOverlay,
            collisionLayer,
            collider,
            processCallback,
            updateEntity,
            evaluateLedgeHop
        };
    }

    /**
     * Automatically registers embedded procedural companion transition tilesets (`__twCompanionTransitionTs: true`
     * with inline base64 `__imageData`) into `scene.textures` and `map.addTilesetImage` so stairs and jump ledges
     * render out-of-the-box in Phaser 3 without manual asset preloading!
     * @private
     */
    static _ensureEmbeddedCompanionTilesets(scene, map, rawMapData, tilesets) {
        const list = (Array.isArray(tilesets) ? tilesets : (tilesets ? [tilesets] : [])).filter(Boolean);
        if (!rawMapData || !Array.isArray(rawMapData.tilesets)) return list;

        for (let i = 0; i < rawMapData.tilesets.length; i++) {
            const rawTs = rawMapData.tilesets[i];
            if (!rawTs || !rawTs.name) continue;
            const props = Array.isArray(rawTs.properties) ? rawTs.properties : [];
            const isPortalComp = Boolean(
                rawTs.__twCompanionWallPortalTs ||
                props.some(p => p && p.name === '__twCompanionWallPortalTs' && (p.value === true || p.value === 'true'))
            );
            const isComp = isPortalComp || Boolean(
                rawTs.__twCompanionTransitionTs ||
                props.some(p => p && p.name === '__twCompanionTransitionTs' && (p.value === true || p.value === 'true'))
            );
            if (!isComp) continue;

            const tsIdProp = props.find(p => p && p.name === 'tilesetId' && p.value);
            const tsId = (tsIdProp && String(tsIdProp.value)) || rawTs.id || '';
            const imgDataProp = props.find(p => p && p.name === '__imageData' && p.value);
            const dataUrl = (imgDataProp && String(imgDataProp.value)) || '';
            const defaultCols = isPortalComp ? 6 : 8;
            const imgW = rawTs.imagewidth || ((rawTs.columns || defaultCols) * (rawTs.tilewidth || 32));
            const imgH = rawTs.imageheight || (2 * (rawTs.tileheight || 32));

            if (scene && scene.textures) {
                const hasTex = typeof scene.textures.exists === 'function' ? scene.textures.exists(rawTs.name) : false;
                if (!hasTex && typeof scene.textures.createCanvas === 'function') {
                    const cTex = scene.textures.createCanvas(rawTs.name, imgW, imgH);
                    if (dataUrl && typeof Image !== 'undefined') {
                        try {
                            const img = new Image();
                            img.onload = () => {
                                if (cTex && cTex.context) {
                                    cTex.context.clearRect(0, 0, imgW, imgH);
                                    cTex.context.drawImage(img, 0, 0);
                                }
                                if (cTex && typeof cTex.refresh === 'function') cTex.refresh();
                            };
                            img.src = dataUrl;
                        } catch (_) {}
                    }
                    if (cTex && typeof cTex.refresh === 'function') cTex.refresh();
                }
            }

            const alreadyPresent = list.some(t =>
                t && (t.name === rawTs.name || (tsId && t.id === tsId) || (rawTs.firstgid !== undefined && t.firstgid === rawTs.firstgid))
            );
            if (!alreadyPresent) {
                let addedTs = null;
                if (map && typeof map.addTilesetImage === 'function') {
                    try {
                        addedTs = map.addTilesetImage(
                            rawTs.name,
                            rawTs.name,
                            rawTs.tilewidth,
                            rawTs.tileheight,
                            rawTs.margin || 0,
                            rawTs.spacing || 0,
                            rawTs.firstgid
                        );
                    } catch (_) {}
                }
                list.push(addedTs || rawTs);
            }
        }
        return list;
    }

    /**
     * Synthesizes a cached gutterless canvas texture in Phaser when an input tileset uses extruded
     * `margin > 0` or `spacing > 0`, preventing UV bleed or split-half spacing on 16x16 sub-tiles!
     * @private
     */
    static _ensureGutterlessTexture(scene, ts, name, baseTileSize, baseCols, baseRows, margin, spacing) {
        if ((margin <= 0 && spacing <= 0) || !scene || !scene.textures) {
            return name;
        }
        const cleanKey = `${name}__tw_clean16`;
        if (typeof scene.textures.exists === 'function' && scene.textures.exists(cleanKey)) {
            return cleanKey;
        }
        try {
            const tex = typeof scene.textures.get === 'function' ? scene.textures.get(name) : null;
            const srcImg = (tex && typeof tex.getSourceImage === 'function' ? tex.getSourceImage() : null) ||
                           (ts.image && ts.image.getSourceImage ? ts.image.getSourceImage() : ts.image);
            if (!srcImg || typeof scene.textures.createCanvas !== 'function') {
                return name;
            }
            const canvasTex = scene.textures.createCanvas(cleanKey, baseCols * baseTileSize, baseRows * baseTileSize);
            if (!canvasTex || !canvasTex.context) return name;
            const ctx = canvasTex.context;
            ctx.imageSmoothingEnabled = false;
            for (let r = 0; r < baseRows; r++) {
                for (let c = 0; c < baseCols; c++) {
                    const sx = margin + c * (baseTileSize + spacing);
                    const sy = margin + r * (baseTileSize + spacing);
                    ctx.drawImage(srcImg, sx, sy, baseTileSize, baseTileSize, c * baseTileSize, r * baseTileSize, baseTileSize, baseTileSize);
                }
            }
            if (typeof canvasTex.refresh === 'function') canvasTex.refresh();
            return cleanKey;
        } catch (e) {
            return name;
        }
    }

    /**
     * Extracts custom `tilesetId` string from a Phaser Tileset or raw Tiled JSON tileset entry.
     * @private
     */
    static _extractTilesetCustomId(ts, rawMapData) {
        if (!ts) return null;
        if (typeof ts.id === 'string' && ts.id) return ts.id;
        const propsSources = [ts.tilesetProperties, ts.properties];
        if (rawMapData && Array.isArray(rawMapData.tilesets)) {
            const rawMatch = rawMapData.tilesets.find(rt => rt && (rt.name === ts.name || (ts.firstgid !== undefined && rt.firstgid === ts.firstgid)));
            if (rawMatch && rawMatch.properties) propsSources.push(rawMatch.properties);
        }
        for (let i = 0; i < propsSources.length; i++) {
            const src = propsSources[i];
            if (!src) continue;
            if (Array.isArray(src)) {
                const hit = src.find(p => p && p.name === 'tilesetId' && p.value);
                if (hit) return String(hit.value);
            } else if (typeof src === 'object' && src.tilesetId) {
                return String(src.tilesetId);
            }
        }
        if (rawMapData && rawMapData.properties) {
            const metaProp = Array.isArray(rawMapData.properties)
                ? rawMapData.properties.find(p => p && p.name === 'tileweaver_meta')
                : (rawMapData.properties.tileweaver_meta ? { value: rawMapData.properties.tileweaver_meta } : null);
            if (metaProp && metaProp.value) {
                try {
                    const parsedMeta = typeof metaProp.value === 'string' ? JSON.parse(metaProp.value) : metaProp.value;
                    if (parsedMeta && Array.isArray(parsedMeta.tilesetRegistry)) {
                        const regHit = parsedMeta.tilesetRegistry.find(r => r && r.name === ts.name && r.id);
                        if (regHit) return String(regHit.id);
                    }
                } catch (_) {}
            }
        }
        return null;
    }

    /**
     * Populates a dual-grid 16x16 sub-quadrant layer onto an existing Phaser `Tilemap` (`createBlankLayer` + `putTileAt`),
     * optionally caching a non-destructive extruded sub-tile canvas texture (`__tw_extruded_<name>_<px>`) in `scene.textures`.
     *
     * @param {Object} map - Phaser Tilemap instance.
     * @param {Object} rawMapData - Parsed Tiled TMJ JSON payload.
     * @param {string} layerName - Target layer name.
     * @param {Object} [options={}]
     * @returns {Array<Object>} Created blank sub-layers.
     */
    static addDualGridLayer(map, rawMapData, layerName, options = {}) {
        if (!map || !rawMapData) return [];
        const baseTileSize = options.baseTileSize || map.tileWidth || 32;
        const subTileSize = baseTileSize / 2;
        const extrude = Math.max(0, parseInt(options.extrude, 10) || 0);
        const rawLayer = (rawMapData.layers || []).find(l => l && l.name === layerName);
        if (!rawLayer) return [];

        const terrainVertices = this._extractTerrainVertices(rawLayer, rawMapData);
        if (!terrainVertices) return [];

        const autotiles = this._extractAutotileDefs(rawMapData);
        const materials = this._extractMaterialDefs(rawMapData);
        const scene = map.scene || null;
        const tilesetMetaMap = this._buildTilesetMetaMap(map.tilesets || [], subTileSize, baseTileSize, rawMapData, scene);

        const subData = this._buildSubQuadrantData({
            mapWidth: map.width,
            mapHeight: map.height,
            terrainVertices,
            autotiles,
            materials,
            tilesetMetaMap
        });

        const subLayersByMeta = new Map();
        const ensureBlankLayerForMeta = (meta) => {
            if (subLayersByMeta.has(meta)) return subLayersByMeta.get(meta);
            let texKey = meta.textureKey || meta.name;
            let effMargin = 0;
            let effSpacing = 0;

            if (extrude > 0 && scene && scene.textures && !meta.isCollection) {
                const extKey = `__tw_extruded_${meta.name}_${extrude}`;
                if (typeof scene.textures.exists === 'function' && !scene.textures.exists(extKey) &&
                    typeof document !== 'undefined' && typeof document.createElement === 'function' &&
                    typeof scene.textures.addCanvas === 'function') {
                    const texObj = typeof scene.textures.get === 'function' ? scene.textures.get(meta.name) : null;
                    const srcImg = (texObj && typeof texObj.getSourceImage === 'function' ? texObj.getSourceImage() : null) ||
                                   (meta.tileset && meta.tileset.image);
                    if (srcImg) {
                        const cellSpan = subTileSize + extrude * 2;
                        const extCanvas = document.createElement('canvas');
                        extCanvas.width = Math.max(1, meta.subCols * cellSpan);
                        extCanvas.height = Math.max(1, meta.subRows * cellSpan);
                        const ctx = extCanvas.getContext('2d');
                        if (ctx) {
                            ctx.imageSmoothingEnabled = false;
                            const origM = meta.origMargin || 0;
                            const origS = meta.origSpacing || 0;
                            for (let sr = 0; sr < meta.subRows; sr++) {
                                const baseR = sr >> 1;
                                const qy = (sr & 1) * subTileSize;
                                const sy = origM + baseR * (baseTileSize + origS) + qy;
                                const dy = sr * cellSpan + extrude;
                                for (let sc = 0; sc < meta.subCols; sc++) {
                                    const baseC = sc >> 1;
                                    const qx = (sc & 1) * subTileSize;
                                    const sx = origM + baseC * (baseTileSize + origS) + qx;
                                    const dx = sc * cellSpan + extrude;
                                    ctx.drawImage(srcImg, sx, sy, subTileSize, subTileSize, dx, dy, subTileSize, subTileSize);
                                }
                            }
                        }
                        scene.textures.addCanvas(extKey, extCanvas);
                    }
                }
                texKey = extKey;
                effMargin = extrude;
                effSpacing = extrude * 2;
            }

            const subTs = typeof map.addTilesetImage === 'function'
                ? map.addTilesetImage(`${meta.name}__sub16`, texKey, subTileSize, subTileSize, effMargin, effSpacing)
                : { name: meta.name, tileMargin: effMargin, tileSpacing: effSpacing };
            const blank = typeof map.createBlankLayer === 'function'
                ? map.createBlankLayer(`${layerName}__${meta.name}`, subTs, 0, 0, map.width * 2, map.height * 2, subTileSize, subTileSize)
                : null;
            subLayersByMeta.set(meta, blank);
            return blank;
        };

        for (let sy = 0; sy < subData.length; sy++) {
            const rowArr = subData[sy];
            for (let sx = 0; sx < rowArr.length; sx++) {
                const gid = rowArr[sx];
                if (!gid || gid <= 0) continue;
                const ownerMeta = tilesetMetaMap.list.find(m => gid >= m.subFirstGid && gid < (m.subFirstGid + m.subTileCount)) || tilesetMetaMap.defaultGroundMeta;
                const targetBlank = ensureBlankLayerForMeta(ownerMeta);
                if (targetBlank && typeof targetBlank.putTileAt === 'function') {
                    targetBlank.putTileAt(gid - ownerMeta.subFirstGid, sx, sy);
                }
            }
        }

        return Array.from(subLayersByMeta.values()).filter(Boolean);
    }

    /**
     * Builds standardized 16x16 sub-grid metrics and non-overlapping sequential firstgids for all tilesets.
     * @private
     */
    static _buildTilesetMetaMap(tilesetList, subTileSize, baseTileSize, rawMapData = null, scene = null) {
        const metaList = [];
        const byId = new Map();
        const byName = new Map();
        let currentSubGid = 1;

        tilesetList.forEach(ts => {
            if (!ts) return;
            const name = ts.name;
            const customTsId = this._extractTilesetCustomId(ts, rawMapData);
            const isColl = !!(ts.isCollection || ts.columns === 0 || (ts.tiles && ts.tiles.some(t => t.image)));
            if (isColl) {
                const subTileCount = Math.max(1, ts.tilecount || (ts.images ? ts.images.length : (ts.tiles ? ts.tiles.length : 1)));
                const subFirstGid = currentSubGid;
                currentSubGid += subTileCount;
                const meta = {
                    name,
                    textureKey: name,
                    tilesetId: customTsId,
                    tileset: ts,
                    isCollection: true,
                    margin: 0,
                    spacing: 0,
                    baseCols: 0,
                    baseRows: 0,
                    subCols: 0,
                    subRows: 0,
                    subTileCount,
                    subFirstGid
                };
                metaList.push(meta);
                byName.set(name.toLowerCase(), meta);
                if (ts.firstgid !== undefined) byId.set(String(ts.firstgid), meta);
                if (customTsId) byId.set(customTsId, meta);
                return;
            }

            const margin = ts.tileMargin !== undefined ? ts.tileMargin : (ts.margin || 0);
            const spacing = ts.tileSpacing !== undefined ? ts.tileSpacing : (ts.spacing || 0);

            const srcImg = (ts.image && typeof ts.image.getSourceImage === 'function') ? ts.image.getSourceImage() : ts.image;
            let imgW = (srcImg && typeof srcImg === 'object' && srcImg.width) || ts.imagewidth || 0;
            let imgH = (srcImg && typeof srcImg === 'object' && srcImg.height) || ts.imageheight || 0;
            if (!imgW && ts.columns) {
                imgW = ts.columns * baseTileSize;
            }

            const baseCols = ts.columns || (imgW ? Math.max(1, Math.floor((imgW - 2 * margin + spacing) / (baseTileSize + spacing))) : 1);
            const totalTiles = ts.total || ts.tilecount || 0;
            const baseRows = ts.rows || (
                (totalTiles && baseCols)
                    ? Math.max(1, Math.ceil(totalTiles / baseCols))
                    : (imgH ? Math.max(1, Math.floor((imgH - 2 * margin + spacing) / (baseTileSize + spacing))) : 1)
            );

            const subCols = baseCols * 2;
            const subRows = baseRows * 2;
            const subTileCount = subCols * subRows;

            const subFirstGid = currentSubGid;
            currentSubGid += Math.max(1, subTileCount);

            const textureKey = this._ensureGutterlessTexture(scene, ts, name, baseTileSize, baseCols, baseRows, margin, spacing);

            const meta = {
                name,
                textureKey,
                tilesetId: customTsId,
                tileset: ts,
                origMargin: margin,
                origSpacing: spacing,
                margin: 0,
                spacing: 0,
                baseCols,
                baseRows,
                subCols,
                subRows,
                subTileCount,
                subFirstGid
            };

            metaList.push(meta);
            byName.set(name.toLowerCase(), meta);
            if (ts.firstgid !== undefined) byId.set(String(ts.firstgid), meta);
            if (customTsId) byId.set(customTsId, meta);
        });

        const defaultGroundMeta = metaList.find(m => m.name.toLowerCase().includes('ground')) || metaList[0] || {
            name: 'default',
            textureKey: 'default',
            margin: 0,
            spacing: 0,
            subCols: 90,
            subRows: 60,
            subFirstGid: 1
        };

        return {
            list: metaList,
            byName,
            byId,
            defaultGroundMeta
        };
    }

    /**
     * Extracts 2D terrainVertices matrix from layer custom properties.
     * @private
     */
    static _extractTerrainVertices(rawLayer, rawMapData) {
        let vertices = null;

        if (rawLayer.properties) {
            const prop = Array.isArray(rawLayer.properties)
                ? rawLayer.properties.find(p => p.name === 'terrainVertices' || p.name === 'tw_vertices')
                : (rawLayer.properties.terrainVertices || rawLayer.properties.tw_vertices);
            if (prop) {
                const val = typeof prop === 'object' ? prop.value : prop;
                vertices = typeof val === 'string' ? JSON.parse(val) : val;
            }
        }

        if (!vertices && rawMapData.properties) {
            const prop = Array.isArray(rawMapData.properties)
                ? rawMapData.properties.find(p => p.name === `terrainVertices_${rawLayer.name}` || p.name === 'terrainVertices')
                : (rawMapData.properties[`terrainVertices_${rawLayer.name}`] || rawMapData.properties.terrainVertices);
            if (prop) {
                const val = typeof prop === 'object' ? prop.value : prop;
                vertices = typeof val === 'string' ? JSON.parse(val) : val;
            }
        }

        return vertices;
    }

    /**
     * Extracts autotile rule mapping definitions from Tiled TMJ Wangsets or custom properties.
     * @private
     */
    static _extractAutotileDefs(rawMapData) {
        const autotiles = [];

        if (rawMapData.properties) {
            const atProp = Array.isArray(rawMapData.properties)
                ? rawMapData.properties.find(p => p.name === 'autotiles')
                : rawMapData.properties.autotiles;
            if (atProp) {
                try {
                    const list = typeof atProp.value === 'string' ? JSON.parse(atProp.value) : atProp.value;
                    if (Array.isArray(list)) {
                        list.forEach(a => {
                            if (a && typeof a === 'object') autotiles.push(a);
                        });
                    }
                } catch (e) {}
            }
            if (autotiles.length === 0) {
                const metaProp = Array.isArray(rawMapData.properties)
                    ? rawMapData.properties.find(p => p && p.name === 'tileweaver_meta')
                    : (rawMapData.properties.tileweaver_meta ? { value: rawMapData.properties.tileweaver_meta } : null);
                if (metaProp && metaProp.value) {
                    try {
                        const parsedMeta = typeof metaProp.value === 'string' ? JSON.parse(metaProp.value) : metaProp.value;
                        if (parsedMeta && Array.isArray(parsedMeta.autotiles)) {
                            parsedMeta.autotiles.forEach(a => {
                                if (a && typeof a === 'object') autotiles.push(a);
                            });
                        }
                    } catch (e) {}
                }
            }
        }

        if (autotiles.length === 0 && rawMapData.tilesets) {
            rawMapData.tilesets.forEach(ts => {
                let tsIdProp = null;
                if (Array.isArray(ts.properties)) {
                    const hit = ts.properties.find(p => p && p.name === 'tilesetId');
                    if (hit) tsIdProp = hit.value;
                }
                if (ts.wangsets) {
                    ts.wangsets.forEach(ws => {
                        let mapping = {};
                        let mode = 'dualgrid';
                        let isCliff = false;
                        let mat1Name = '';
                        let mat2Name = '';

                        if (ws.properties) {
                            ws.properties.forEach(p => {
                                if (p.name === 'mapping') {
                                    try { mapping = typeof p.value === 'string' ? JSON.parse(p.value) : p.value; } catch (e) {}
                                } else if (p.name === 'mode') {
                                    mode = p.value;
                                } else if (p.name === 'isCliff') {
                                    isCliff = !!p.value;
                                } else if (p.name === 'mat1Name') {
                                    mat1Name = p.value;
                                } else if (p.name === 'mat2Name') {
                                    mat2Name = p.value;
                                }
                            });
                        }

                        if (ws.wangcolors && ws.wangcolors.length >= 2) {
                            if (!mat1Name) mat1Name = ws.wangcolors[0].name;
                            if (!mat2Name) mat2Name = ws.wangcolors[1].name;
                        }

                        autotiles.push({
                            id: ws.name,
                            name: ws.name,
                            mode,
                            isCliff,
                            mat1Name,
                            mat2Name,
                            tilesetId: tsIdProp || undefined,
                            tilesetName: ts.name,
                            firstgid: ts.firstgid || 1,
                            columns: ts.columns || 1,
                            mapping
                        });
                    });
                }
            });
        }

        return autotiles;
    }

    /**
     * Extracts material index and priority metadata.
     * @private
     */
    static _extractMaterialDefs(rawMapData) {
        const materials = new Map();

        if (rawMapData.properties) {
            const matProp = Array.isArray(rawMapData.properties)
                ? rawMapData.properties.find(p => p.name === 'materials')
                : rawMapData.properties.materials;
            if (matProp) {
                try {
                    const list = typeof matProp.value === 'string' ? JSON.parse(matProp.value) : matProp.value;
                    if (Array.isArray(list)) {
                        list.forEach(m => materials.set(m.vertexVal, m));
                    }
                } catch (e) {}
            }
            if (materials.size === 0) {
                const metaProp = Array.isArray(rawMapData.properties)
                    ? rawMapData.properties.find(p => p && p.name === 'tileweaver_meta')
                    : (rawMapData.properties.tileweaver_meta ? { value: rawMapData.properties.tileweaver_meta } : null);
                if (metaProp && metaProp.value) {
                    try {
                        const parsedMeta = typeof metaProp.value === 'string' ? JSON.parse(metaProp.value) : metaProp.value;
                        if (parsedMeta && Array.isArray(parsedMeta.materials)) {
                            parsedMeta.materials.forEach(m => materials.set(m.vertexVal, m));
                        }
                    } catch (e) {}
                }
            }
        }

        if (materials.size === 0) {
            materials.set(0, { id: 'mat_grass', name: 'Grass', vertexVal: 0, tx: 1, ty: 1, priority: 0, aiMaterial: 'ground' });
            materials.set(1, { id: 'mat_dirt', name: 'Dirt', vertexVal: 1, tx: 5, ty: 0, priority: 1, aiMaterial: 'ground' });
            materials.set(2, { id: 'mat_water', name: 'Water', vertexVal: 2, tx: 5, ty: 3, priority: 2, aiMaterial: 'water_source' });
            materials.set(3, { id: 'mat_sand', name: 'Sand', vertexVal: 3, tx: 5, ty: 6, priority: 3, aiMaterial: 'ground' });
            materials.set(4, { id: 'mat_cliff', name: 'Cliff Top', vertexVal: 4, tx: 1, ty: 10, priority: 4, isCliff: true, aiMaterial: 'cliff_wall' });
            materials.set(5, { id: 'mat_wall', name: 'Wall', vertexVal: 5, tx: 0, ty: 1, priority: 5, isWall: true, aiMaterial: 'boulder' });
        }

        return materials;
    }

    /**
     * Deterministic spatial-hash variation selector matching `js/engine/autotile.js`.
     * @private
     */
    static _resolveSlotEntry(slot, col, row) {
        if (!slot) return { tx: 0, ty: 0 };
        if (Array.isArray(slot)) {
            if (slot.length === 0) return { tx: 0, ty: 0 };
            if (slot.length === 1) return slot[0] || { tx: 0, ty: 0 };
            const hash = ((col * 73856093) ^ (row * 19349663)) >>> 0;
            return slot[hash % slot.length] || slot[0] || { tx: 0, ty: 0 };
        }
        return slot;
    }

    /**
     * Computes the 2x resolution sub-quadrant GID matrix.
     * @private
     */
    static _buildSubQuadrantData(params) {
        const { mapWidth, mapHeight, terrainVertices, autotiles, materials, tilesetMetaMap } = params;
        const subW = mapWidth * 2;
        const subH = mapHeight * 2;

        const data = Array.from({ length: subH }, () => new Array(subW).fill(0));

        const verts = terrainVertices;
        const vRows = verts.length;
        const vCols = verts[0]?.length || 0;

        for (let r = 0; r < mapHeight; r++) {
            for (let c = 0; c < mapWidth; c++) {
                const vTL = (r < vRows && c < vCols) ? verts[r][c] : 0;
                const vTR = (r < vRows && c + 1 < vCols) ? verts[r][c + 1] : 0;
                const vBL = (r + 1 < vRows && c < vCols) ? verts[r + 1][c] : 0;
                const vBR = (r + 1 < vRows && c + 1 < vCols) ? verts[r + 1][c + 1] : 0;

                data[r * 2][c * 2]         = this._resolveQuadrantGID(c, r, vTL, vTR, vBL, vBR, 0, autotiles, materials, tilesetMetaMap);
                data[r * 2][c * 2 + 1]     = this._resolveQuadrantGID(c, r, vTL, vTR, vBL, vBR, 1, autotiles, materials, tilesetMetaMap);
                data[r * 2 + 1][c * 2]     = this._resolveQuadrantGID(c, r, vTL, vTR, vBL, vBR, 2, autotiles, materials, tilesetMetaMap);
                data[r * 2 + 1][c * 2 + 1] = this._resolveQuadrantGID(c, r, vTL, vTR, vBL, vBR, 3, autotiles, materials, tilesetMetaMap);
            }
        }

        return data;
    }

    /**
     * Finds pairwise autotile definition matching anchorMat and partnerMat.
     * @private
     */
    static _findPairwiseAutotile(anchorMat, partnerMat, autotiles) {
        if (!anchorMat || !partnerMat || anchorMat.vertexVal === partnerMat.vertexVal) return null;
        const nameA = (anchorMat.name || '').toLowerCase();
        const nameB = (partnerMat.name || '').toLowerCase();

        return autotiles.find(a => {
            if (!a || a.mode === '16tile' || a.isWall || a.mode === 'cliff_6x5' || a.isCliff) return false;
            const mat1 = (a.mat1Name || '').toLowerCase();
            const mat2 = (a.mat2Name || '').toLowerCase();
            return (mat1 === nameA && mat2 === nameB) || (mat1 === nameB && mat2 === nameA);
        }) || null;
    }

    /**
     * Evaluates local vertex relationships and resolves the 16x16 tileset GID for a quadrant.
     * @private
     */
    static _resolveQuadrantGID(col, row, vTL, vTR, vBL, vBR, quadIndex, autotiles, materials, tilesetMetaMap) {
        const anchorVal = (quadIndex === 0) ? vTL : (quadIndex === 1 ? vTR : (quadIndex === 2 ? vBL : vBR));
        const anchorMat = materials.get(anchorVal) || { name: 'Ground', vertexVal: anchorVal, tx: 0, ty: 0 };

        let vHoriz, vVert, vDiag;
        if (quadIndex === 0) {
            vHoriz = vTR; vVert = vBL; vDiag = vBR;
        } else if (quadIndex === 1) {
            vHoriz = vTL; vVert = vBR; vDiag = vBL;
        } else if (quadIndex === 2) {
            vHoriz = vBR; vVert = vTL; vDiag = vTR;
        } else {
            vHoriz = vBL; vVert = vTR; vDiag = vTL;
        }

        let partnerVal = null;
        let isHoriz = false;
        let isVert = false;

        if (vHoriz === anchorVal && vVert === anchorVal && vDiag === anchorVal) {
            partnerVal = null;
        } else if (vHoriz === anchorVal && vVert !== anchorVal) {
            partnerVal = vVert;
            isVert = true;
        } else if (vVert === anchorVal && vHoriz !== anchorVal) {
            partnerVal = vHoriz;
            isHoriz = true;
        } else if (vHoriz !== anchorVal && vVert !== anchorVal) {
            if (vHoriz === vVert) {
                partnerVal = vHoriz;
            } else if (vVert === vDiag) {
                partnerVal = vHoriz;
                isHoriz = true;
            } else if (vHoriz === vDiag) {
                partnerVal = vVert;
                isVert = true;
            } else {
                const matH = materials.get(vHoriz);
                const matV = materials.get(vVert);
                const hasPairH = Boolean(this._findPairwiseAutotile(anchorMat, matH, autotiles));
                const hasPairV = Boolean(this._findPairwiseAutotile(anchorMat, matV, autotiles));
                if (hasPairH && !hasPairV) {
                    partnerVal = vHoriz;
                    isHoriz = true;
                } else if (hasPairV && !hasPairH) {
                    partnerVal = vVert;
                    isVert = true;
                } else {
                    const prioH = matH ? (matH.priority || 0) : 0;
                    const prioV = matV ? (matV.priority || 0) : 0;
                    if (prioH >= prioV) {
                        partnerVal = vHoriz;
                        isHoriz = true;
                    } else {
                        partnerVal = vVert;
                        isVert = true;
                    }
                }
            }
        } else if (vDiag !== anchorVal) {
            partnerVal = vDiag;
        }

        const resolveTsMeta = (tsNameOrId) => {
            if (tsNameOrId) {
                if (tilesetMetaMap.byId.has(String(tsNameOrId))) return tilesetMetaMap.byId.get(String(tsNameOrId));
                const lower = String(tsNameOrId).toLowerCase();
                if (tilesetMetaMap.byName.has(lower)) return tilesetMetaMap.byName.get(lower);
            }
            return tilesetMetaMap.defaultGroundMeta;
        };

        if (partnerVal === null) {
            const targetMeta = resolveTsMeta(anchorMat.tilesetId || anchorMat.tilesetName);
            const baseTx = anchorMat.tx || 0;
            const baseTy = anchorMat.ty || 0;
            const subTx = (baseTx * 2) + (quadIndex % 2);
            const subTy = (baseTy * 2) + Math.floor(quadIndex / 2);
            return targetMeta.subFirstGid + (subTy * targetMeta.subCols + subTx);
        }

        const partnerMat = materials.get(partnerVal) || { name: 'Ground', vertexVal: partnerVal, tx: 0, ty: 0 };
        const pairAT = this._findPairwiseAutotile(anchorMat, partnerMat, autotiles);

        if (pairAT && pairAT.mapping) {
            const anchorName = (anchorMat.name || '').toLowerCase();
            let overlayVal = partnerVal;
            if (pairAT.mat2Name && pairAT.mat2Name.toLowerCase() === anchorName) {
                overlayVal = anchorVal;
            }

            let bitmask = 0;
            if (isHoriz) {
                const c0 = (quadIndex === 0 || quadIndex === 1) ? vTL : vBL;
                const c1 = (quadIndex === 0 || quadIndex === 1) ? vTR : vBR;
                bitmask = (c0 === overlayVal ? 1 : 0) | (c1 === overlayVal ? 2 : 0) | (c0 === overlayVal ? 4 : 0) | (c1 === overlayVal ? 8 : 0);
            } else if (isVert) {
                const r0 = (quadIndex === 0 || quadIndex === 2) ? vTL : vTR;
                const r1 = (quadIndex === 0 || quadIndex === 2) ? vBL : vBR;
                bitmask = (r0 === overlayVal ? 1 : 0) | (r0 === overlayVal ? 2 : 0) | (r1 === overlayVal ? 4 : 0) | (r1 === overlayVal ? 8 : 0);
            } else {
                bitmask = (vTL === overlayVal ? 1 : 0) | (vTR === overlayVal ? 2 : 0) | (vBL === overlayVal ? 4 : 0) | (vBR === overlayVal ? 8 : 0);
            }

            const rawSlot = pairAT.mapping[`grid_${bitmask}`] || pairAT.mapping.grid_0 || { tx: 0, ty: 0 };
            const resolved = this._resolveSlotEntry(rawSlot, col, row);
            const baseTx = resolved.tx || 0;
            const baseTy = resolved.ty || 0;

            const targetMeta = resolveTsMeta(pairAT.tilesetId || pairAT.tilesetName || anchorMat.tilesetId || anchorMat.tilesetName);
            const subTx = (baseTx * 2) + (quadIndex % 2);
            const subTy = (baseTy * 2) + Math.floor(quadIndex / 2);

            return targetMeta.subFirstGid + (subTy * targetMeta.subCols + subTx);
        }

        const targetMeta = resolveTsMeta(anchorMat.tilesetId || anchorMat.tilesetName);
        const baseTx = anchorMat.tx || 0;
        const baseTy = anchorMat.ty || 0;
        const subTx = (baseTx * 2) + (quadIndex % 2);
        const subTy = (baseTy * 2) + Math.floor(quadIndex / 2);
        return targetMeta.subFirstGid + (subTy * targetMeta.subCols + subTx);
    }
}

TileWeaverPhaser.CliffNav = _TW_CLIFF_NAV;
TileWeaverPhaser.HighGrass = _TW_HIGH_GRASS;
TileWeaverPhaser.TileWeaverPhaser = TileWeaverPhaser;

if (typeof window !== 'undefined') {
    window.TileWeaverPhaser = TileWeaverPhaser;
    window.TileWeaverCliffNav = _TW_CLIFF_NAV;
    if (!window.TileWeaverHighGrass) window.TileWeaverHighGrass = _TW_HIGH_GRASS;
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = TileWeaverPhaser;
}
