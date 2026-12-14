/**
 * @fileoverview TileWeaverHighGrass.js - Isomorphic 16x16 Sub-Grid High Grass Decoder, Foliage Cover & Phaser 3 Clump/AOI Plugin
 * @subsystem Phaser 3 Runtime & Authoritative Node.js Server Surface Wading & Tall Foliage Clump Scatter Adapter
 * @archetype ZeroGC-TypedArrayDecoderAndSingleDrawCameraClumpPool
 * @tickBudget <= 0.002ms per active entity per tick; <= 0.08ms camera pan recycle on 768-sprite single-atlas clump pool
 * @authors TastyTails & TileWeaver Engineering
 * ---------------------------------------------------------------------------------------------------------------------
 * Compatible with:
 *  - Authoritative Node.js game servers (`const HighGrass = require('./TileWeaverHighGrass.js')` — 100% DOM-free!)
 *  - Phaser 3.50+ through 3.87+ WebGL & Canvas clients (`TileWeaverHighGrass.createHighGrassOverlay(scene, map, opts)`)
 *  - Browser `<script>` globals (`window.TileWeaverHighGrass`)
 *
 * ARCHITECTURAL MODES:
 *  1. Option #2 Oversized Scattered Clumps (`160px+` TastyTails Character Support, `depthScale: 1 | 2 | 4` -> `0..252px`):
 *     - Bakes ONLY `32x32` Dual-Grid root turf onto Phaser's static `TilemapLayer`.
 *     - Packs all material `scatterClumps` (from preloaded Strip/Grid PNGs OR async-decoded Collection `__imageData`)
 *       onto ONE shared runtime `CanvasTexture` (`__tw_clump_atlas_<key>` = `1` WebGL batch draw call!).
 *     - Renders visible clumps ONCE via a Camera-Frustum Spatial Pool (`maxCameraClumps: 768`) at true interleaved
 *       2.5D world depth (`computeEntityDepth(clump.yRoot, clump.tierZ)`) with `±10°` smooth radial waist parting —
 *       eliminating static/rotated double-draw ghost clones (`RT2-01`) and occluding dirt-road players north of grass (`RT2-06`).
 *  2. Classic `32x32` Dual-Mode Wading (`Mode A` transparent `16x16` cutout sub-tiles & `Mode B` procedural blade crowns):
 *     - Preserves 100% opaque tiles untouched while foregrounding 64-slot pooled AOI crowns/cutouts at `entity.depth + 0.0001`.
 */

(function(root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
    } else {
        root.TileWeaverHighGrass = factory();
    }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this), function() {
    'use strict';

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
});
