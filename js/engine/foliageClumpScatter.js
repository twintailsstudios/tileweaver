/**
 * @fileoverview foliageClumpScatter.js - Isomorphic 16px Sub-Grid Foliage Clump Scatterer & 2.5D Cliff-Safe Renderer
 * @subsystem Autotiling, Dual-Grid & 2.5D Topographical Elevation Engine / Option #2 Oversized Foliage Scatter Subsystem
 * @archetype Pure-DeterministicSubGridMacroLatticeAndCanvasCompositor
 * @frameBudget <= 0.12ms per dirty 512x512 chunk bake; 0.00ms idle editor frame cost (cached in `rendering.js` chunks)
 * @coordinateSpace SubGrid16 `(subX, subY)` -> MacroBlock32 `(mc = subX>>1, mr = subY>>1)` -> WorldPX `(xRoot, yRoot)`
 * @stateInvariants `state.materials[i].scatterClumps` stores 100% pure JSON primitives (ZERO `HTMLImageElement` / `Canvas`
 *                  references so `history.js#clonePlainData` never corrupts Undo/Redo snapshots — `RT2-12`).
 * @historyTracked Material clump edits are Undo/Redo tracked via `state.materials`; runtime frame lookups are memoized
 *                 in an external module-scoped `Map` invalidated automatically by `structureRevision` / `highGrassRevision`.
 * @exportCompatibility Deterministic 1:1 lattice parity across Editor `512x512` chunks, `walkDummyPreview.js`,
 *                      `exportPNG()`, Native JSON v3.3, Standard `32px` `.tmj`, Pre-Expanded `16px` `.tmj`, and Phaser 3.
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * ARCHITECTURAL OVERVIEW & DEVELOPER GUIDE ("HOW TO EXTEND")
 * ==========================================================
 *
 * 1. WHY OPTION #2 (`32x32` DUAL-GRID TURF + AUTO-SCATTERED `64x112` CLUMPS):
 *    In games with tall `160px+` character sprites on a `32px` tile grid (such as `tastytails.net`), a `32x32` tile
 *    alone can only occlude `<= 32px` (`20%` of the sprite). By pairing fast `32x32` Dual-Grid terrain painting for the
 *    ground root carpet with deterministic, Y-sorted `64x112` (up to `252px`) scattered foliage clumps, artists paint
 *    sweeping organic meadows at `32px` speed while achieving `>= 80px–110px` (`50%–69%`) half-body sprite occlusion.
 *
 * 2. BRICK-STAGGERED `2x2` SUB-GRID MACRO-LATTICE (`RT2-09`, `RT2-11`, `RT2-15`):
 *    Every `32x32` world cell corresponds to a `2x2` block of `16x16` `twHighGrass16` sub-cells `(sx0..sx0+1, sy0..sy0+1)`:
 *
 *        Macro-Block (mc, mr)          Active Sub-Cells == 4 (Meadow)     Active Sub-Cells == 2 (1-Tile Strip!)
 *        ┌─────────┬─────────┐         ┌───────────────────┐              ┌─────────┬─────────┐
 *        │ (0, 0)  │ (1, 0)  │         │                   │              │  GRASS  │  dirt   │
 *        │ 16x16   │ 16x16   │   ==>   │     ★ Core        │              ├─────────┼─────────┤  ==> ★ Full 1.0x
 *        ├─────────┼─────────┤         │   (96-112px)      │              │  GRASS  │  dirt   │      Core Clump!
 *        │ (0, 1)  │ (1, 1)  │         │  brick-staggered  │              └─────────┴─────────┘
 *        └─────────┴─────────┘         └───────────────────┘              Active == 1 (Outer Corner) => • 0.60x Feather
 *
 *    - Keyed strictly to `(subX, subY)` (`worldPx = sub * 16`) so `32px` `.tmj` and Pre-Expanded `16px` `.tmj` produce
 *      byte-identical `(xRoot, yRoot, drawW, drawH, clumpIdx)` tuples (`RT2-11`).
 *    - Spawns ~1 primary Core Clump per `32x32` cell (`~2.2x` fill-rate vs `28x` overdraw if spawned per `16x16` cell, `RT2-15`),
 *      while guaranteeing full `>= 96px` height on narrow `1-tile` (`32px`) strips (`activeCount >= 2`, `RT2-09`).
 *
 * 3. NEIGHBOR-REPELLING SAFE JITTER (`RT2-08`) & 2.5D CLIFF ENVELOPE (`RT2-07`):
 *    - Inspects adjacent sub-cells `(sx ± 1, sy ± 1)` for roads, walls, doorways, water, or stairs: repels jitter
 *      inward and clamps horizontal span so `64px`-wide clumps never invade adjacent cobblestone roads or stairways.
 *    - Inspects `twCliffNav16`: clamps/suppresses clumps inside behind-cliff overhang pockets (`upperZ > lowerZ`) so
 *      blades never stab up through solid rock, and tapers `Z` clumps within `32px` south of `Z+1` cliff walls to stay
 *      cleanly below Phaser's `Z+1` `tops` (`depth = 60`) brow!
 *
 * 4. HOW TO EXTEND:
 *    - To add a new clump property (e.g. `windPhaseBoost` or `tintHex`), whitelist the primitive in `sanitizeClumpRef()`
 *      below and read `clump.clumpRef.<field>` inside `renderScatteredClumpsForLayer()` and `TileWeaverHighGrass.js`.
 *    - To add a new scatter density preset, register its name in `SCATTER_DENSITIES` and add its branch in
 *      `evaluateMacroBlockClumps()`.
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined'
        ? window
        : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;

    /** Maximum supported foliage canopy height (`63 * 4 = 252px`, matching `twHighGrass16` `depthScale = 4`). */
    const MAX_CANOPY_HEIGHT_PX = 252;

    const SCATTER_DENSITIES = Object.freeze({
        SPARSE: 'sparse',
        NORMAL: 'normal',
        LUSH: 'lush'
    });

    // =========================================================================
    // SECTION 1: PURE-JSON MATERIAL SCATTER SCHEMA & ASSET HYGIENE (`RT2-03/05/12`)
    // =========================================================================

    /**
     * Normalizes a single clump descriptor into strictly JSON-serializable primitives.
     * WHY (`RT2-12`): `history.js#clonePlainData` deep-clones `state.materials` via `Object.keys()`.
     * Keeping `scatterClumps` 100% free of DOM `HTMLImageElement` or `Canvas` references guarantees
     * `Ctrl+Z` / `Ctrl+Y` never turns cached images into `{}` plain objects!
     */
    function sanitizeClumpRef(raw) {
        if (!raw || typeof raw !== 'object') return null;
        const kind = raw.kind === 'collection' ? 'collection' : 'strip';
        const out = {
            kind,
            tilesetId: String(raw.tilesetId || '')
        };
        if (raw.tilesetName) out.tilesetName = String(raw.tilesetName);

        if (kind === 'collection') {
            if (raw.imageId !== undefined && raw.imageId !== null && raw.imageId !== '') {
                out.imageId = String(raw.imageId);
            }
            if (raw.imageName) out.imageName = String(raw.imageName);
            if (typeof raw.tileId === 'number' && Number.isFinite(raw.tileId)) {
                out.tileId = raw.tileId | 0;
            }
        } else {
            out.sx = Math.max(0, Number(raw.sx) | 0);
            out.sy = Math.max(0, Number(raw.sy) | 0);
            out.sw = Math.max(4, Math.min(512, Number(raw.sw || raw.width) || 64)) | 0;
            out.sh = Math.max(4, Math.min(MAX_CANOPY_HEIGHT_PX, Number(raw.sh || raw.height) || 112)) | 0;
        }

        out.width = Math.max(4, Math.min(512, Math.round(Number(raw.width || out.sw) || 64)));
        out.height = Math.max(4, Math.min(MAX_CANOPY_HEIGHT_PX, Math.round(Number(raw.height || out.sh) || 112)));
        out.weight = Math.max(1, Math.min(1000, Math.round(Number(raw.weight) || 100)));
        if (typeof raw.anchorOffsetY === 'number' && Number.isFinite(raw.anchorOffsetY) && raw.anchorOffsetY !== 0) {
            out.anchorOffsetY = Math.round(raw.anchorOffsetY);
        }
        return out;
    }

    /**
     * Deep-clones optional scatter properties from an existing material metadata record.
     * Emits `{}` when unused so non-bush materials keep 0 extra JSON fields (`RT2-03`).
     */
    function cloneMaterialScatterConfig(meta) {
        if (!meta || typeof meta !== 'object') return {};
        const result = {};
        if (Array.isArray(meta.scatterClumps) && meta.scatterClumps.length > 0) {
            const clean = [];
            for (let i = 0; i < meta.scatterClumps.length; i++) {
                const c = sanitizeClumpRef(meta.scatterClumps[i]);
                if (c) clean.push(c);
            }
            if (clean.length > 0) {
                result.scatterClumps = clean;
            }
        }
        if (typeof meta.canopyHeightPx === 'number' && Number.isFinite(meta.canopyHeightPx) && meta.canopyHeightPx > 0) {
            result.canopyHeightPx = Math.max(4, Math.min(MAX_CANOPY_HEIGHT_PX, Math.round(meta.canopyHeightPx)));
        }
        if (meta.scatterDensity === 'sparse' || meta.scatterDensity === 'normal' || meta.scatterDensity === 'lush') {
            result.scatterDensity = meta.scatterDensity;
        }
        if (typeof meta.edgeTaper === 'boolean') {
            result.edgeTaper = meta.edgeTaper;
        }
        return result;
    }

    function materialHasScatterClumps(mat) {
        return Boolean(mat && Array.isArray(mat.scatterClumps) && mat.scatterClumps.length > 0);
    }

    function hasAnyMaterialScatterClumps(stateOrMaterials) {
        const mats = Array.isArray(stateOrMaterials)
            ? stateOrMaterials
            : ((stateOrMaterials && stateOrMaterials.materials) || (getState() && getState().materials));
        if (!Array.isArray(mats)) return false;
        for (let i = 0; i < mats.length; i++) {
            const m = mats[i];
            if (materialHasScatterClumps(m)) return true;
        }
        return false;
    }

    /**
     * Resolves the maximum canopy height in pixels (`[tileSize .. 252]`) for a Material Swatch (`RT2-04`).
     */
    function resolveMaterialMaxCanopyPx(mat, tilesets = null, tileSize = 32) {
        const baseH = Math.max(4, Math.round(Number(tileSize) || 32));
        if (!mat || typeof mat !== 'object') return baseH;

        let maxH = baseH;
        if (Array.isArray(mat.scatterClumps) && mat.scatterClumps.length > 0) {
            const tsList = tilesets || (getState() && getState().tilesets) || [];
            let clumpMaxH = 0;
            for (let i = 0; i < mat.scatterClumps.length; i++) {
                const c = mat.scatterClumps[i];
                if (!c) continue;
                let h = Number(c.height || c.sh) || 0;
                if (c.kind === 'collection' && tsList.length > 0) {
                    const ts = tsList.find(t => t && (t.id === c.tilesetId || (c.tilesetName && String(t.name || '').toLowerCase() === String(c.tilesetName).toLowerCase())));
                    if (ts && ts.isCollection && Array.isArray(ts.images)) {
                        const imgObj = ts.images.find(im => im && (String(im.id) === String(c.imageId) || (c.imageName && im.name === c.imageName)));
                        if (imgObj && imgObj.height > 0) h = imgObj.height;
                    }
                }
                if (h > clumpMaxH) clumpMaxH = h;
            }
            if (clumpMaxH > maxH) {
                maxH = clumpMaxH;
            }
        } else if (typeof mat.canopyHeightPx === 'number' && Number.isFinite(mat.canopyHeightPx) && mat.canopyHeightPx > maxH) {
            maxH = mat.canopyHeightPx;
        }
        return Math.max(baseH, Math.min(MAX_CANOPY_HEIGHT_PX, Math.round(maxH)));
    }

    /**
     * Computes how many tile rows southward a chunk or viewport query must pad so tall clumps rooted south
     * of a boundary never clip at `512x512` chunk seams or screen bottoms (`RT2-02`).
     */
    function resolveMaxCanopyRowsAcrossState(stateOrMaterials, tileSize = 32) {
        const st = (!Array.isArray(stateOrMaterials) && stateOrMaterials) ? stateOrMaterials : getState();
        const mats = Array.isArray(stateOrMaterials) ? stateOrMaterials : (st && st.materials);
        const effTile = Math.max(8, Number(tileSize || (st && st.TILE_SIZE)) || 32);
        if (!Array.isArray(mats)) return 0;

        let maxPx = 0;
        const tsList = st && st.tilesets;
        for (let i = 0; i < mats.length; i++) {
            const m = mats[i];
            if (!materialHasScatterClumps(m)) continue;
            const h = resolveMaterialMaxCanopyPx(m, tsList, effTile);
            if (h > maxPx) maxPx = h;
        }
        if (maxPx <= 0) return 0;
        return Math.max(4, Math.ceil(maxPx / effTile) + 1);
    }

    /**
     * Prunes clump references matching `shouldRemoveFn(clumpRef, mat)` across all materials when an image
     * or tileset is deleted in `tilesetManager.js` (`RT2-05`).
     * Automatically clamps `mat.bushDepthPx` back down to `tileSize` if a material loses its last tall clump!
     */
    function pruneDeletedClumpRefs(materials, shouldRemoveFn, tileSize = 32) {
        if (!Array.isArray(materials) || typeof shouldRemoveFn !== 'function') {
            return { prunedCount: 0, affectedMaterials: 0 };
        }
        const baseH = Math.max(4, Number(tileSize) || 32);
        let prunedCount = 0;
        let affectedMaterials = 0;

        for (let i = 0; i < materials.length; i++) {
            const mat = materials[i];
            if (!mat || !Array.isArray(mat.scatterClumps) || mat.scatterClumps.length === 0) continue;

            const beforeLen = mat.scatterClumps.length;
            mat.scatterClumps = mat.scatterClumps.filter(c => !c || !shouldRemoveFn(c, mat));
            const diff = beforeLen - mat.scatterClumps.length;
            if (diff > 0) {
                prunedCount += diff;
                affectedMaterials++;
                if (mat.scatterClumps.length === 0) {
                    delete mat.scatterClumps;
                    delete mat.canopyHeightPx;
                    if (typeof mat.bushDepthPx === 'number' && mat.bushDepthPx > baseH) {
                        mat.bushDepthPx = Math.min(63, baseH);
                    }
                } else {
                    const nextMax = resolveMaterialMaxCanopyPx(mat, null, baseH);
                    mat.canopyHeightPx = nextMax;
                    if (typeof mat.bushDepthPx === 'number' && mat.bushDepthPx > nextMax) {
                        mat.bushDepthPx = nextMax;
                    }
                }
            }
        }
        return { prunedCount, affectedMaterials };
    }

    /**
     * 1-Click Horizontal Strip / Grid Sheet Slicer (`RT2-06`):
     * Slices a loaded Grid/Strip Tileset (`ts`, e.g. `256x112` `tall_grass_clumps_64x112.png`) into
     * `frameW x frameH` pure-JSON `'strip'` clump descriptors, skipping 100% empty transparent frames.
     */
    function sliceTilesetIntoStripClumps(ts, frameW = 64, frameH = 112, defaultWeight = 100) {
        if (!ts || ts.isCollection) return [];
        const img = ts.image;
        const imgW = (img && (img.naturalWidth || img.width)) || ts.imagewidth || 0;
        const imgH = (img && (img.naturalHeight || img.height)) || ts.imageheight || 0;
        if (imgW <= 0 || imgH <= 0) return [];

        const fw = Math.max(8, Math.min(imgW, Math.round(Number(frameW) || 64)));
        const fh = Math.max(8, Math.min(MAX_CANOPY_HEIGHT_PX, Math.min(imgH, Math.round(Number(frameH) || imgH))));
        const cols = Math.max(1, Math.floor(imgW / fw));
        const rows = Math.max(1, Math.floor(imgH / fh));

        let probeCtx = null;
        if (img) {
            try {
                if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
                    const c = document.createElement('canvas');
                    c.width = fw;
                    c.height = fh;
                    const cx = c && typeof c.getContext === 'function' ? c.getContext('2d', { willReadFrequently: true }) : null;
                    if (cx && typeof cx.drawImage === 'function' && typeof cx.getImageData === 'function') probeCtx = cx;
                }
                if (!probeCtx && typeof require === 'function') {
                    const { createCanvas } = require('@napi-rs/canvas');
                    probeCtx = createCanvas(fw, fh).getContext('2d');
                }
            } catch (_) {}
        }

        const out = [];
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const sx = c * fw;
                const sy = r * fh;
                if (probeCtx && img) {
                    try {
                        probeCtx.clearRect(0, 0, fw, fh);
                        probeCtx.drawImage(img, sx, sy, fw, fh, 0, 0, fw, fh);
                        const data = probeCtx.getImageData(0, 0, fw, fh).data;
                        let anyOpaque = false;
                        for (let i = 3; i < data.length; i += 16) {
                            if (data[i] >= 24) { anyOpaque = true; break; }
                        }
                        if (!anyOpaque) continue;
                    } catch (_) {}
                }
                out.push(sanitizeClumpRef({
                    kind: 'strip',
                    tilesetId: ts.id,
                    tilesetName: ts.name,
                    sx,
                    sy,
                    sw: fw,
                    sh: fh,
                    width: fw,
                    height: fh,
                    weight: defaultWeight
                }));
            }
        }
        return out;
    }

    // =========================================================================
    // SECTION 2: EXTERNAL DRAWABLE FRAME CACHE (`RT2-12` — ZERO DOM REFS IN STATE)
    // =========================================================================

    let _frameCacheRevKey = '';
    const _drawableFrameCache = new Map();
    let _cachedScatterEnvSig = '';
    let _cachedScatterEnv = null;

    function invalidateClumpFrameCache() {
        _frameCacheRevKey = '';
        _drawableFrameCache.clear();
        _cachedScatterEnvSig = '';
        _cachedScatterEnv = null;
    }

    function resolveClumpDrawableFrame(clumpRef, tilesetMap = null, stateTilesets = null) {
        if (!clumpRef) return null;
        const st = getState();
        const revKey = st ? `${st.structureRevision || 0}:${st.highGrassRevision || 0}:${(st.tilesets && st.tilesets.length) || 0}` : 'stateless';
        if (_frameCacheRevKey !== revKey) {
            _frameCacheRevKey = revKey;
            _drawableFrameCache.clear();
        }

        const cacheKey = `${clumpRef.kind}:${clumpRef.tilesetId}:${clumpRef.tilesetName || ''}:${clumpRef.imageId || ''}:${clumpRef.sx || 0},${clumpRef.sy || 0},${clumpRef.sw || 0}x${clumpRef.sh || 0}:${clumpRef.width}x${clumpRef.height}`;
        if (!tilesetMap && !stateTilesets && _drawableFrameCache.has(cacheKey)) {
            return _drawableFrameCache.get(cacheKey);
        }

        const tsList = stateTilesets || (st && st.tilesets) || [];
        let ts = (tilesetMap && clumpRef.tilesetId && tilesetMap.get(clumpRef.tilesetId)) ||
            tsList.find(t => t && t.id === clumpRef.tilesetId) ||
            null;
        if (!ts && clumpRef.tilesetName) {
            const targetLower = String(clumpRef.tilesetName).toLowerCase();
            ts = tsList.find(t => t && String(t.name || '').toLowerCase() === targetLower) || null;
        }
        if (!ts || ts.isMissing) return null;

        let resolved = null;
        if (clumpRef.kind === 'collection') {
            if (ts.isCollection && Array.isArray(ts.images)) {
                const imgObj = (clumpRef.imageId !== undefined && clumpRef.imageId !== null
                    ? ts.images.find(im => im && String(im.id) === String(clumpRef.imageId))
                    : null) ||
                    (clumpRef.imageName ? ts.images.find(im => im && im.name === clumpRef.imageName) : null) ||
                    (typeof clumpRef.tileId === 'number' ? ts.images.find(im => im && im.tileId === clumpRef.tileId) : null);
                const imgEl = imgObj && imgObj.image;
                const iw = imgEl && (imgEl.naturalWidth || imgEl.width || 0);
                const ih = imgEl && (imgEl.naturalHeight || imgEl.height || 0);
                if (imgEl && iw > 0 && ih > 0) {
                    resolved = {
                        image: imgEl,
                        sx: 0,
                        sy: 0,
                        sw: iw,
                        sh: ih,
                        width: clumpRef.width || imgObj.width || iw,
                        height: clumpRef.height || imgObj.height || ih,
                        anchorOffsetY: (clumpRef.anchorOffsetY || imgObj.anchorOffsetY || 0)
                    };
                }
            }
        } else if (ts.image) {
            const imgEl = ts.image;
            const iw = imgEl.naturalWidth || imgEl.width || 0;
            const ih = imgEl.naturalHeight || imgEl.height || 0;
            const sx = Math.max(0, clumpRef.sx | 0);
            const sy = Math.max(0, clumpRef.sy | 0);
            const sw = Math.max(1, Math.min(iw - sx, (clumpRef.sw || clumpRef.width || 64) | 0));
            const sh = Math.max(1, Math.min(ih - sy, (clumpRef.sh || clumpRef.height || 112) | 0));
            if (iw > 0 && ih > 0 && sw > 0 && sh > 0 && sx < iw && sy < ih) {
                resolved = {
                    image: imgEl,
                    sx,
                    sy,
                    sw,
                    sh,
                    width: clumpRef.width || sw,
                    height: clumpRef.height || sh,
                    anchorOffsetY: clumpRef.anchorOffsetY || 0
                };
            }
        }

        if (!tilesetMap && !stateTilesets && resolved) {
            _drawableFrameCache.set(cacheKey, resolved);
        }
        return resolved;
    }

    // =========================================================================
    // SECTION 3: DETERMINISTIC 16px SUB-GRID MACRO-LATTICE KERNEL (`RT2-07..15`)
    // =========================================================================

    /**
     * Pure 32-bit integer avalanche spatial hash (`(subX, subY, salt) -> uint32`).
     * Identical in V8 Browser, Node.js, and Phaser 3 (`Math.imul` 32-bit exact).
     */
    function hashSubCoord(subX, subY, salt = 0) {
        let h = (Math.imul(subX | 0, 374761393) + Math.imul(subY | 0, 668265263) + Math.imul(salt | 0, 1442695041)) | 0;
        h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
        return (h ^ (h >>> 16)) >>> 0;
    }

    /**
     * Selects a clump variant index `[0 .. clumps.length - 1]` deterministically by relative `weight`.
     */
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

    /**
     * Reads `{ upperDepth, lowerDepth, upperZ, lowerZ, upperBlocked, lowerBlocked, isStair }` at `16px` sub-cell `(sx, sy)`.
     */
    function inspectSubCellNavAndGrass(hgGrid, nav, sx, sy) {
        if (!hgGrid || !hgGrid.data || sx < 0 || sy < 0 || sx >= hgGrid.width || sy >= hgGrid.height) {
            return { valid: false, upperDepth: 0, lowerDepth: 0, upperZ: 0, lowerZ: 0, upperBlocked: true, lowerBlocked: true, isStair: false };
        }
        const idx = sy * hgGrid.width + sx;
        const hw = hgGrid.data[idx] || 0;
        const dScale = Math.max(1, hgGrid.depthScale | 0);
        const upperDepth = (hw & 0x003F) * dScale;
        const lowerDepth = ((hw & 0x0FC0) >>> 6) * dScale;

        let upperZ = 0;
        let lowerZ = 0;
        let upperBlocked = false;
        let lowerBlocked = false;
        let isStair = false;
        if (nav && nav.data && idx < nav.data.length) {
            const nw = nav.data[idx] || 0;
            upperZ = nw & 0x000F;
            lowerZ = (nw & 0x00F0) >>> 4;
            upperBlocked = Boolean(nw & (1 << 8));
            lowerBlocked = Boolean(nw & (1 << 9));
            const trans = (nw & 0x1C00) >>> 10;
            isStair = trans === 1 || trans === 2 || trans === 3;
        }
        return {
            valid: true,
            upperDepth,
            lowerDepth,
            upperZ,
            lowerZ,
            upperBlocked,
            lowerBlocked,
            isStair
        };
    }

    function isGrassActiveAtTier(hgGrid, nav, sx, sy, tierZ) {
        const info = inspectSubCellNavAndGrass(hgGrid, nav, sx, sy);
        if (!info.valid || info.isStair) return false;
        if (info.upperZ > info.lowerZ) {
            if (tierZ === info.upperZ) return info.upperDepth > 0 && !info.upperBlocked;
            if (tierZ === info.lowerZ) return info.lowerDepth > 0 && !info.lowerBlocked;
            return false;
        }
        return tierZ === info.upperZ && info.upperDepth > 0 && !info.upperBlocked;
    }

    /**
     * Checks whether a non-grass neighbor `(sx, sy)` is a Hard Border (road, wall, cliff drop, water, doorway, stair,
     * or out-of-bounds) vs a Soft Dual-Grid Meadow-Turf Fringe (`RT2-08`).
     */
    function isHardObstacleOrRoadNeighbor(hgGrid, nav, sx, sy, tierZ, isSoftTurfFn) {
        const info = inspectSubCellNavAndGrass(hgGrid, nav, sx, sy);
        if (!info.valid) return false; // Map outer edge can bleed naturally off-canvas
        if (info.isStair) return true;
        if (info.upperZ > info.lowerZ) {
            if (tierZ === info.upperZ && info.upperBlocked) return true;
            if (tierZ === info.lowerZ && info.lowerBlocked) return true;
        } else {
            if (info.upperZ !== tierZ || info.upperBlocked) return true;
        }
        if (typeof isSoftTurfFn === 'function') {
            return !isSoftTurfFn(sx, sy, tierZ);
        }
        return true;
    }

    /**
     * Evaluates 2.5D cliff overhang clearance (`upperZ > lowerZ` pocket) & south cliff-base brow tapering (`RT2-07`).
     * Returns adjusted `{ suppress: boolean, maxAllowedHeightPx: number }`.
     */
    function resolveCliffHeightEnvelope(nav, minSx, maxSx, maxSy, yRoot, tierZ, stSize, cliffWallUnitPx, allowEdgeTaper) {
        if (!nav || !nav.data) {
            return { suppress: false, maxAllowedHeightPx: MAX_CANOPY_HEIGHT_PX };
        }
        let maxAllowed = MAX_CANOPY_HEIGHT_PX;

        for (let sx = minSx; sx <= maxSx; sx++) {
            if (sx < 0 || sx >= nav.width) continue;
            const sy = Math.max(0, Math.min(nav.height - 1, maxSy));
            const nw = nav.data[sy * nav.width + sx] || 0;
            const upZ = nw & 0x0F;
            const lowZ = (nw & 0xF0) >>> 4;

            // 1. Walk-Behind Cliff Overhang Pocket (`upZ > lowZ` and grass is on pocket floor `tierZ === lowZ`):
            //    Never let 112px grass blades stab upward through solid northern plateau rock!
            if (upZ > lowZ && tierZ <= lowZ) {
                let rimSy = sy;
                while (rimSy > 0) {
                    const prevW = nav.data[(rimSy - 1) * nav.width + sx] || 0;
                    const pUp = prevW & 0x0F;
                    const pLow = (prevW & 0xF0) >>> 4;
                    if (pUp > pLow && pLow === lowZ) rimSy--;
                    else break;
                }
                const rimScreenY = rimSy * stSize;
                const pocketClearancePx = Math.floor(yRoot - rimScreenY - 6);
                if (pocketClearancePx < 18) {
                    return { suppress: true, maxAllowedHeightPx: 0 };
                }
                if (pocketClearancePx < maxAllowed) {
                    maxAllowed = pocketClearancePx;
                }
            }

            // 2. South Foot of Higher-Z Cliff Wall:
            //    In Phaser (`TileWeaverPhaser.js`), `Z = 0` sprites sit at `depth = 20..55` while `Z = 1` plateau
            //    `tops` sits at `depth = 60` (`y <= browScreenY`). Note that in `cliffNavCompiler`, the vertical
            //    south rock wall (`2 * unitH` sub-rows) encodes `footZ` (`0`) with `blocked = 1`, while the elevated
            //    `northUpZ > tierZ` word sits at the plateau brow (`checkSy`) above the rock wall! Scanning north
            //    across `maxScanN` sub-rows and clamping `drawH <= yRoot - browScreenY - 20` keeps every lowland
            //    blade tip cleanly below the `Z+1` cliff brow (`~54px` at cliff base -> `~80px` 1 row south -> `112px`
            //    2+ rows south) so `tops = 60` never guillotines grass mid-blade (`RT2-07`)!
            if (allowEdgeTaper !== false) {
                const maxScanN = Math.min(sy, Math.ceil((MAX_CANOPY_HEIGHT_PX + 32) / stSize));
                for (let stepN = 1; stepN <= maxScanN; stepN++) {
                    const checkSy = sy - stepN;
                    const northW = nav.data[checkSy * nav.width + sx] || 0;
                    const northUpZ = northW & 0x0F;
                    if (northUpZ > tierZ) {
                        const browScreenY = (checkSy + 1) * stSize;
                        const browSafePx = Math.max(22, Math.floor(yRoot - browScreenY - 26));
                        if (browSafePx < maxAllowed) {
                            maxAllowed = browSafePx;
                        }
                        break;
                    }
                }
            }
        }

        return { suppress: maxAllowed < 16, maxAllowedHeightPx: maxAllowed };
    }

    /**
     * Core Isomorphic Macro-Lattice Generator (`[minMc..maxMc] x [minMr..maxMr]`).
     * Shared 1:1 between `collectScatteredClumpsInRect` (Editor / `exportPNG` / `walkDummyPreview`)
     * and `TileWeaverHighGrass` (Phaser Camera-Frustum Spatial Pool).
     */
    function evaluateMacroLattice(ctx) {
        const {
            hgGrid,
            nav,
            subW,
            subH,
            stSize,
            cliffWallUnitPx,
            minMc,
            maxMc,
            minMr,
            maxMr,
            resolveSubCellMaterial, // (sx, sy) => { mat, tierZ } | null
            isSoftTurfNeighbor      // (sx, sy, tierZ) => boolean
        } = ctx;

        const clumpsOut = [];
        const groupsScratch = [];

        for (let mr = minMr; mr <= maxMr; mr++) {
            const sy0 = mr * 2;
            if (sy0 >= subH || sy0 + 1 < 0) continue;

            for (let mc = minMc; mc <= maxMc; mc++) {
                const sx0 = mc * 2;
                if (sx0 >= subW || sx0 + 1 < 0) continue;

                groupsScratch.length = 0;

                for (let dy = 0; dy <= 1; dy++) {
                    const sy = sy0 + dy;
                    if (sy < 0 || sy >= subH) continue;
                    for (let dx = 0; dx <= 1; dx++) {
                        const sx = sx0 + dx;
                        if (sx < 0 || sx >= subW) continue;

                        const owner = resolveSubCellMaterial(sx, sy);
                        if (!owner || !owner.mat || !materialHasScatterClumps(owner.mat)) continue;
                        if (!isGrassActiveAtTier(hgGrid, nav, sx, sy, owner.tierZ)) continue;

                        let grp = null;
                        for (let gi = 0; gi < groupsScratch.length; gi++) {
                            if (groupsScratch[gi].tierZ === owner.tierZ) {
                                grp = groupsScratch[gi];
                                break;
                            }
                        }
                        if (!grp) {
                            grp = { mat: owner.mat, hasMultipleMats: false, tierZ: owner.tierZ, subs: [] };
                            groupsScratch.push(grp);
                        } else if (grp.mat !== owner.mat) {
                            grp.hasMultipleMats = true;
                        }
                        grp.subs.push({ sx, sy, dx, dy, mat: owner.mat });
                    }
                }

                if (groupsScratch.length === 0) continue;

                for (let gi = 0; gi < groupsScratch.length; gi++) {
                    const grp = groupsScratch[gi];
                    const tierZ = grp.tierZ;
                    const subs = grp.subs;
                    const activeCount = subs.length;
                    // WHY UNIFIED TIER-Z SEAM GROUP (`RT2-15`): When two different clump-scattered materials meet inside
                    // one `32x32` Dual-Grid seam cell at the same `tierZ` (e.g. `2 + 2` sub-cells), deterministically pick
                    // ONE material proportional to sub-cell share instead of double-spawning two full Core Clumps `16px` apart!
                    const mat = grp.hasMultipleMats
                        ? subs[hashSubCoord(sx0, sy0, tierZ * 131 + 17) % activeCount].mat
                        : grp.mat;
                    const density = mat.scatterDensity || 'normal';
                    const edgeTaper = mat.edgeTaper !== false;

                    const h0 = hashSubCoord(sx0, sy0, (mat.vertexVal || 0) * 131 + tierZ * 17);
                    const h1 = hashSubCoord(sx0 + 1, sy0 + 1, (mat.vertexVal || 0) * 977 + 53);

                    // Determine if surrounded by FULL neighbor grass cells on all 4 cardinal sides.
                    // WHY `±2/+3` sub-cells (RT2-09): In Dual-Grid, a `1-tile` (`32px`) painted strip owns `16px`
                    // feather sub-rows at `sy0 - 1` and `sy0 + 2`! Checking `sy0 - 2` and `sy0 + 3` (`sx0 - 2` / `sx0 + 3`)
                    // guarantees `isDeepInterior` is `false` on `1-tile` strips (`100%` kept in Sparse mode) while
                    // staying `true` across open multi-tile meadows!
                    const hasWestGrass = isGrassActiveAtTier(hgGrid, nav, sx0 - 2, sy0, tierZ) || isGrassActiveAtTier(hgGrid, nav, sx0 - 2, sy0 + 1, tierZ);
                    const hasEastGrass = isGrassActiveAtTier(hgGrid, nav, sx0 + 3, sy0, tierZ) || isGrassActiveAtTier(hgGrid, nav, sx0 + 3, sy0 + 1, tierZ);
                    const hasNorthGrass = isGrassActiveAtTier(hgGrid, nav, sx0, sy0 - 2, tierZ) || isGrassActiveAtTier(hgGrid, nav, sx0 + 1, sy0 - 2, tierZ);
                    const hasSouthGrass = isGrassActiveAtTier(hgGrid, nav, sx0, sy0 + 3, tierZ) || isGrassActiveAtTier(hgGrid, nav, sx0 + 1, sy0 + 3, tierZ);
                    const isDeepInterior = activeCount === 4 && hasWestGrass && hasEastGrass && hasNorthGrass && hasSouthGrass;

                    // In 'sparse' mode, thin ONLY deep interior 4-sub-cell meadow tiles (`100%` kept on 1-tile strips! `RT2-09`)
                    if (density === 'sparse' && isDeepInterior && (h0 % 100) >= 58) {
                        continue;
                    }

                    // Compute active sub-cells bounding box & centroid
                    let sumX = 0;
                    let sumY = 0;
                    let minSx = subs[0].sx;
                    let maxSx = subs[0].sx;
                    let minSy = subs[0].sy;
                    let maxSy = subs[0].sy;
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
                    // Brick-stagger odd/even macro-columns by ±3.5px vertically so rows never form artificial horizontal lines (`RT2-15`)
                    const brickStaggerY = activeCount >= 3 ? ((mc & 1) ? 3.5 : -3.5) : 0;
                    const baseY = (sumY / activeCount) + brickStaggerY;

                    const spawnSingleClump = (seedA, seedB, extraOffX, extraOffY, scaleMult) => {
                        const clumpIdx = pickWeightedClumpIndex(mat.scatterClumps, seedA);
                        const clumpRef = mat.scatterClumps[clumpIdx];
                        if (!clumpRef) return;

                        const isCore = activeCount >= 2;
                        const naturalVar = 0.96 + ((seedB % 9) * 0.01); // 0.96 .. 1.04
                        const baseScale = isCore
                            ? (naturalVar * scaleMult)
                            : ((edgeTaper ? 0.60 : 0.90) * scaleMult);

                        const rawW = Math.max(8, Number(clumpRef.width || clumpRef.sw) || 64);
                        const rawH = Math.max(8, Number(clumpRef.height || clumpRef.sh) || 112);
                        let drawW = Math.max(8, Math.round(rawW * baseScale));
                        let drawH = Math.max(8, Math.round(rawH * baseScale));

                        // Raw deterministic pixel jitter in `[-5 .. +5]px` X, `[-3 .. +3]px` Y
                        let jx = ((seedA >>> 8) % 11) - 5 + extraOffX;
                        let jy = ((seedB >>> 8) % 7) - 3 + extraOffY;

                        // Neighbor-Repelling Safe Jitter (`RT2-08`): pull inward away from non-grass borders
                        const westOpen = isGrassActiveAtTier(hgGrid, nav, minSx - 1, minSy, tierZ) || isGrassActiveAtTier(hgGrid, nav, minSx - 1, maxSy, tierZ);
                        const eastOpen = isGrassActiveAtTier(hgGrid, nav, maxSx + 1, minSy, tierZ) || isGrassActiveAtTier(hgGrid, nav, maxSx + 1, maxSy, tierZ);
                        const southOpen = isGrassActiveAtTier(hgGrid, nav, minSx, maxSy + 1, tierZ) || isGrassActiveAtTier(hgGrid, nav, maxSx, maxSy + 1, tierZ);
                        const northOpen = isGrassActiveAtTier(hgGrid, nav, minSx, minSy - 1, tierZ) || isGrassActiveAtTier(hgGrid, nav, maxSx, minSy - 1, tierZ);

                        if (!westOpen && eastOpen) jx = Math.abs(jx) + 4;
                        else if (!eastOpen && westOpen) jx = -Math.abs(jx) - 4;
                        if (!southOpen && northOpen) jy = -Math.abs(jy) - 2;
                        else if (!northOpen && southOpen) jy = Math.abs(jy) + 2;

                        let xRoot = Math.round(baseX + jx);
                        let yRoot = Math.round(baseY + jy);

                        // Hard Road / Wall / Stair / Water Border Containment (`0.0px` lateral or south road invasion! `RT2-08`):
                        // Scan outward across the clump's full lateral wingspan (`<= 3` sub-cells = `48px` each side) so
                        // `64px`-wide clumps inside `1-tile` (`32px`) or `2-tile` (`64px`) corridors squeezed between a road
                        // and an opposite wall/Solid-X obstacle never push across an intervening grass sub-cell onto the road!
                        const maxLatSteps = Math.max(1, Math.ceil((drawW * 0.5) / stSize) + 1);
                        let hardWestWallPx = null;
                        for (let stepW = 1; stepW <= maxLatSteps; stepW++) {
                            const csx = minSx - stepW;
                            const grassHere = isGrassActiveAtTier(hgGrid, nav, csx, minSy, tierZ) || isGrassActiveAtTier(hgGrid, nav, csx, maxSy, tierZ);
                            if (!grassHere && (
                                isHardObstacleOrRoadNeighbor(hgGrid, nav, csx, minSy, tierZ, isSoftTurfNeighbor) ||
                                isHardObstacleOrRoadNeighbor(hgGrid, nav, csx, maxSy, tierZ, isSoftTurfNeighbor)
                            )) {
                                hardWestWallPx = (csx + 1) * stSize;
                                break;
                            }
                        }
                        let hardEastWallPx = null;
                        for (let stepE = 1; stepE <= maxLatSteps; stepE++) {
                            const csx = maxSx + stepE;
                            const grassHere = isGrassActiveAtTier(hgGrid, nav, csx, minSy, tierZ) || isGrassActiveAtTier(hgGrid, nav, csx, maxSy, tierZ);
                            if (!grassHere && (
                                isHardObstacleOrRoadNeighbor(hgGrid, nav, csx, minSy, tierZ, isSoftTurfNeighbor) ||
                                isHardObstacleOrRoadNeighbor(hgGrid, nav, csx, maxSy, tierZ, isSoftTurfNeighbor)
                            )) {
                                hardEastWallPx = csx * stSize;
                                break;
                            }
                        }
                        const southHard = !southOpen && (
                            isHardObstacleOrRoadNeighbor(hgGrid, nav, minSx, maxSy + 1, tierZ, isSoftTurfNeighbor) ||
                            isHardObstacleOrRoadNeighbor(hgGrid, nav, maxSx, maxSy + 1, tierZ, isSoftTurfNeighbor)
                        );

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
                            const minAllowedCenter = Math.ceil(hardWestWallPx + drawW * 0.5);
                            if (xRoot < minAllowedCenter) xRoot = minAllowedCenter;
                        } else if (hardEastWallPx !== null) {
                            const maxAllowedCenter = Math.floor(hardEastWallPx - drawW * 0.5);
                            if (xRoot > maxAllowedCenter) xRoot = maxAllowedCenter;
                        } else {
                            // Soft Dual-Grid meadow border: keep within Dual-Grid 6px transition feather
                            if (!westOpen) xRoot = Math.max(xRoot, Math.ceil(westBorderPx + drawW * 0.5 - 6));
                            if (!eastOpen) xRoot = Math.min(xRoot, Math.floor(eastBorderPx - drawW * 0.5 + 6));
                        }

                        if (southHard) {
                            yRoot = Math.min(yRoot, southBorderPx - 2);
                        } else if (!southOpen) {
                            yRoot = Math.min(yRoot, southBorderPx);
                        }

                        // 2.5D Cliff Overhang Pocket & South Cliff-Base Brow Envelope (`RT2-07`)
                        const cliffEnv = resolveCliffHeightEnvelope(
                            nav, minSx, maxSx, maxSy, yRoot, tierZ, stSize, cliffWallUnitPx, edgeTaper
                        );
                        if (cliffEnv.suppress) return;
                        if (drawH > cliffEnv.maxAllowedHeightPx) {
                            const shrinkRatio = cliffEnv.maxAllowedHeightPx / Math.max(1, drawH);
                            drawH = Math.max(12, Math.round(cliffEnv.maxAllowedHeightPx));
                            drawW = Math.max(12, Math.round(drawW * Math.max(0.62, shrinkRatio)));
                            // Re-verify hard horizontal road borders if width changed
                            if (hardWestWallPx !== null && xRoot - drawW * 0.5 < hardWestWallPx) xRoot = Math.ceil(hardWestWallPx + drawW * 0.5);
                            if (hardEastWallPx !== null && xRoot + drawW * 0.5 > hardEastWallPx) xRoot = Math.floor(hardEastWallPx - drawW * 0.5);
                        }

                        const flipH = ((seedB >>> 4) & 1) === 1;

                        clumpsOut.push({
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
                            flipH,
                            clumpIndex: clumpIdx,
                            clumpRef,
                            materialId: mat.id || '',
                            vertexVal: mat.vertexVal || 0
                        });
                    };

                    spawnSingleClump(h0, h1, 0, 0, 1.0);

                    // Lush density spawns a staggered companion sheaf on ~65% of full 4-sub-cell interior meadow blocks
                    if (density === 'lush' && isDeepInterior && ((h1 >>> 3) % 100) < 65) {
                        const h2 = hashSubCoord(sx0 + 1, sy0, (mat.vertexVal || 0) * 313 + 911);
                        const compOffX = ((mc + mr) & 1) ? -8 : 8;
                        const compOffY = ((mc & 1) ? -5 : 5);
                        spawnSingleClump(h2, h0 ^ h2, compOffX, compOffY, 0.88);
                    }
                }
            }
        }

        // Deterministic Y-sort: lower elevation Z first, then North-to-South `yRoot`, then West-to-East `xRoot`
        clumpsOut.sort((a, b) => {
            if (a.tierZ !== b.tierZ) return a.tierZ - b.tierZ;
            if (a.yRoot !== b.yRoot) return a.yRoot - b.yRoot;
            if (a.xRoot !== b.xRoot) return a.xRoot - b.xRoot;
            return a.subX - b.subX;
        });

        return clumpsOut;
    }

    // =========================================================================
    // SECTION 4: EDITOR / EXPORT LAYER ADAPTER & CANVAS COMPOSITOR
    // =========================================================================

    function buildLayerCumulativeElevAtLayer(st, targetLayerIdx, mapW, mapH, unitH) {
        const cliffElev = root.TileWeaver.cliffElevation;
        const navComp = root.TileWeaver.cliffNavCompiler;
        if (!cliffElev || !navComp || typeof cliffElev.layerHasElevationData !== 'function') return null;

        let anyElev = false;
        for (let i = 0; i <= targetLayerIdx && i < st.mapLayers.length; i++) {
            const l = st.mapLayers[i];
            if (l && l.visible !== false && l.type !== 'objectgroup' && cliffElev.layerHasElevationData(l)) {
                anyElev = true;
                break;
            }
        }
        if (!anyElev) return null;

        const targetLayer = st.mapLayers[targetLayerIdx];
        if (targetLayer && cliffElev.layerHasElevationData(targetLayer)) {
            const analysis = typeof navComp.getCachedLayerCliffSubGrid === 'function'
                ? navComp.getCachedLayerCliffSubGrid(targetLayer, mapW, mapH, unitH)
                : navComp.analyzeLayerCliffSubGrid(targetLayer, mapW, mapH, unitH);
            if (analysis && analysis.localPlateauZ) return analysis.localPlateauZ;
        }

        const total = mapW * 2 * mapH * 2;
        const accumZ = new Uint8Array(total);
        for (let i = 0; i <= targetLayerIdx && i < st.mapLayers.length; i++) {
            const l = st.mapLayers[i];
            if (!l || l.visible === false || l.type === 'objectgroup' || !cliffElev.layerHasElevationData(l)) continue;
            const an = typeof navComp.getCachedLayerCliffSubGrid === 'function'
                ? navComp.getCachedLayerCliffSubGrid(l, mapW, mapH, unitH)
                : navComp.analyzeLayerCliffSubGrid(l, mapW, mapH, unitH);
            if (an && an.activeMask && an.localPlateauZ) {
                for (let idx = 0; idx < total; idx++) {
                    if (an.activeMask[idx] && an.localPlateauZ[idx] > accumZ[idx]) {
                        accumZ[idx] = an.localPlateauZ[idx];
                    }
                }
            }
        }
        return accumZ;
    }

    function buildScatterEnvForState(st, isStateOverride, explicitNav, explicitHgGrid) {
        const hge = root.TileWeaver.highGrassEngine;
        const navComp = root.TileWeaver.cliffNavCompiler;
        const cliffElev = root.TileWeaver.cliffElevation;

        const mapW = Math.max(1, st.mapWidth || 30);
        const mapH = Math.max(1, st.mapHeight || 20);
        const tileSize = Math.max(16, st.TILE_SIZE || 32);
        const unitH = Math.max(1, Math.min(8, st.cliffBrushHeight || 2));

        let layerVisSig = '';
        if (Array.isArray(st.mapLayers)) {
            for (let i = 0; i < st.mapLayers.length; i++) {
                const l = st.mapLayers[i];
                if (l) layerVisSig += `${l.id || i}:${l.visible !== false ? 1 : 0},`;
            }
        }
        const sig = [
            mapW,
            mapH,
            tileSize,
            unitH,
            st.terrainVerticesRevision || 0,
            st.elevationVerticesRevision || 0,
            st.wallpapersRevision || 0,
            st.structureRevision || 0,
            st.highGrassRevision || 0,
            Array.isArray(st.materials) ? st.materials.length : 0,
            Array.isArray(st.autotiles) ? st.autotiles.length : 0,
            layerVisSig
        ].join(':');

        const canUseCache = !isStateOverride && explicitNav === undefined && !explicitHgGrid;
        if (canUseCache && _cachedScatterEnv && _cachedScatterEnvSig === sig) {
            return _cachedScatterEnv;
        }

        const anyElev = Boolean(
            cliffElev && typeof cliffElev.layerHasElevationData === 'function' &&
            Array.isArray(st.mapLayers) && st.mapLayers.some(l => l && l.visible !== false && cliffElev.layerHasElevationData(l))
        );
        const nav = explicitNav !== undefined
            ? explicitNav
            : ((anyElev && navComp && typeof navComp.compileMapCliffNav16 === 'function')
                ? navComp.compileMapCliffNav16(isStateOverride ? { stateOverride: st } : undefined)
                : null);

        const hgGrid = explicitHgGrid || (isStateOverride
            ? hge.compileMapHighGrass16({ stateOverride: st, compiledNav16: nav })
            : hge.getCachedMapHighGrass16({ compiledNav16: nav }));

        const matByVertexVal = new Map();
        const matByAutotileId = new Map();
        if (Array.isArray(st.materials)) {
            for (let i = 0; i < st.materials.length; i++) {
                const m = st.materials[i];
                if (!m) continue;
                if (typeof m.vertexVal === 'number') matByVertexVal.set(m.vertexVal, m);
                if (Array.isArray(m.autotileIds)) {
                    for (let ai = 0; ai < m.autotileIds.length; ai++) {
                        if (!matByAutotileId.has(m.autotileIds[ai]) || materialHasScatterClumps(m)) {
                            matByAutotileId.set(m.autotileIds[ai], m);
                        }
                    }
                }
            }
        }

        const atById = new Map();
        if (Array.isArray(st.autotiles)) {
            for (let i = 0; i < st.autotiles.length; i++) {
                const a = st.autotiles[i];
                if (a && a.id) atById.set(a.id, a);
            }
        }

        const tsById = new Map();
        if (Array.isArray(st.tilesets)) {
            for (let i = 0; i < st.tilesets.length; i++) {
                const t = st.tilesets[i];
                if (t && t.id) tsById.set(t.id, t);
            }
        }

        const env = {
            mapW,
            mapH,
            tileSize,
            unitH,
            nav,
            hgGrid,
            matByVertexVal,
            matByAutotileId,
            atById,
            tsById,
            defaultTs: (Array.isArray(st.tilesets) && st.tilesets[0]) || null,
            layerElevByIdx: new Map()
        };

        if (canUseCache) {
            _cachedScatterEnvSig = sig;
            _cachedScatterEnv = env;
        }
        return env;
    }

    /**
     * Collects all deterministic scattered foliage clumps for a single `tilelayer` within cell bounds
     * `[minCol..maxCol, minRow..maxRow]` (clamped safely to map dimensions).
     */
    function collectScatteredClumpsInRect(options = {}) {
        const liveState = getState();
        const st = options.state || liveState;
        const isStateOverride = Boolean(options.state && options.state !== liveState);
        const layer = options.layer || (st && st.mapLayers && st.mapLayers[options.layerIndex || 0]);
        if (!st || !layer || layer.visible === false || layer.type === 'objectgroup') return [];
        if (!hasAnyMaterialScatterClumps(st)) return [];

        const hge = root.TileWeaver.highGrassEngine;
        const cliffElev = root.TileWeaver.cliffElevation;
        if (!hge || typeof hge.getCachedMapHighGrass16 !== 'function') return [];

        const env = buildScatterEnvForState(st, isStateOverride, options.nav, options.hgGrid);
        const { mapW, mapH, tileSize, unitH, nav, hgGrid, matByVertexVal, matByAutotileId, atById, tsById, defaultTs } = env;
        if (!hgGrid || !hgGrid.hasAnyHighGrass) return [];

        const stSize = Math.max(8, hgGrid.subTileSize || Math.floor(tileSize / 2));
        const subW = hgGrid.width;
        const subH = hgGrid.height;
        const layerIndex = typeof options.layerIndex === 'number'
            ? options.layerIndex
            : (Array.isArray(st.mapLayers) ? Math.max(0, st.mapLayers.indexOf(layer)) : 0);

        let layerElevArr = env.layerElevByIdx.get(layerIndex);
        if (layerElevArr === undefined) {
            layerElevArr = buildLayerCumulativeElevAtLayer(st, layerIndex, mapW, mapH, unitH);
            env.layerElevByIdx.set(layerIndex, layerElevArr);
        }
        const hostsGround = cliffElev && typeof cliffElev.layerHostsGroundTerrain === 'function'
            ? cliffElev.layerHostsGroundTerrain(layer)
            : Boolean(layer.isDualGrid);
        const verts = layer.terrainVertices;

        const resolveSubCellMaterial = (sx, sy) => {
            const c = sx >> 1;
            const r = sy >> 1;
            const dx = sx & 1;
            const dy = sy & 1;
            if (c < 0 || c >= mapW || r < 0 || r >= mapH) return null;

            const idx = sy * subW + sx;
            const tierZ = layerElevArr ? layerElevArr[idx] : 0;
            const cell = layer.data && layer.data[r] ? layer.data[r][c] : null;
            const cellAt = (cell && cell.autotileId) ? atById.get(cell.autotileId) : null;
            const isDualCell = Boolean(
                hostsGround && (
                    !cell ||
                    cell.isDualGridComposite ||
                    cell.isOverlayOnly ||
                    (cellAt && (cellAt.mode === 'dualgrid' || cellAt.mode === 'overlay_dualgrid'))
                )
            );

            if (isDualCell && Array.isArray(verts) && verts[r] && verts[r + 1]) {
                const isOverlayModeAt = Boolean(cellAt && (cellAt.mode === 'overlay_dualgrid' || cellAt.isOverlayMode));
                const vVal = verts[r + dy][c + dx] || 0;
                if (vVal === 0 && layerIndex > 0 && (!cell || isOverlayModeAt)) return null;
                const mat = matByVertexVal.get(vVal) || null;
                if (!mat || !materialHasScatterClumps(mat)) return null;
                const mCfg = hge.resolveMaterialHighGrassConfig(mat, tileSize, st.tilesets);
                if (!mCfg.isBush) return null;
                return { mat, tierZ };
            }

            if (cell && !cell.isOverlayOnly && cell.autotileId) {
                const linkedMat = matByAutotileId.get(cell.autotileId) || null;
                if (linkedMat && materialHasScatterClumps(linkedMat)) {
                    const mCfg = hge.resolveMaterialHighGrassConfig(linkedMat, tileSize, st.tilesets);
                    if (mCfg.isBush) return { mat: linkedMat, tierZ };
                }
            }
            return null;
        };

        const isSoftTurfNeighbor = (sx, sy, tierZ) => {
            const c = sx >> 1;
            const r = sy >> 1;
            const dx = sx & 1;
            const dy = sy & 1;
            if (c < 0 || c >= mapW || r < 0 || r >= mapH) return true;
            if (Array.isArray(st.passabilityGrid) && st.passabilityGrid[r] && (st.passabilityGrid[r][c] | 0) === 2) {
                return false;
            }
            // Check if any upper layer stamped a non-bush, non-overhang road, floor, or wall tile on `(c, r)` at the same Z
            for (let u = layerIndex + 1; u < st.mapLayers.length; u++) {
                const uLayer = st.mapLayers[u];
                if (!uLayer || uLayer.visible === false || uLayer.type === 'objectgroup' || !uLayer.data) continue;
                if (Array.isArray(uLayer.terrainVertices) && uLayer.terrainVertices[r + dy]) {
                    const uv = uLayer.terrainVertices[r + dy][c + dx] || 0;
                    if (uv > 0) {
                        const uMat = matByVertexVal.get(uv);
                        if (uMat && !hge.resolveMaterialHighGrassConfig(uMat, tileSize, st.tilesets).isBush) return false;
                    }
                }
                const uCell = uLayer.data[r] && uLayer.data[r][c];
                if (uCell && !uCell.isOverlayOnly && !uCell.isPortalMaskedWall && uCell.tx >= 0) {
                    const uCellAt = uCell.autotileId ? atById.get(uCell.autotileId) : null;
                    const isOverlayDg = Boolean(uCellAt && (uCellAt.mode === 'overlay_dualgrid' || uCellAt.isOverlayMode || uCellAt.mode === 'dualgrid'));
                    if (!isOverlayDg) {
                        const uTs = (uCell.tilesetId && tsById.get(uCell.tilesetId)) || defaultTs;
                        const uTp = uTs && uTs.tileProperties && (uTs.tileProperties[`${uCell.tx || 0}_${uCell.ty || 0}`] || uTs.tileProperties[`tile_${uCell.tx || 0}_${uCell.ty || 0}`]);
                        const isOverhang = Boolean(uTp && uTp.passable === 'overhang');
                        const uLinkedMat = uCell.autotileId ? (matByAutotileId.get(uCell.autotileId) || null) : null;
                        const isUpperBush = Boolean(uTs && hge.resolveTileHighGrassConfig(uTs, uCell.tx || 0, uCell.ty || 0, uLinkedMat, tileSize).isBush);
                        if (!isOverhang && !isUpperBush) return false;
                    }
                }
            }
            if (Array.isArray(verts) && verts[r + dy]) {
                const vVal = verts[r + dy][c + dx] || 0;
                const vMat = matByVertexVal.get(vVal);
                if (vMat) {
                    if (vMat.isWall || vMat.isCliff || vMat.isWallpaper) return false;
                    if (vMat.aiMaterial === 'water_source' || vMat.aiMaterial === 'boulder' || vMat.aiMaterial === 'cliff_wall') return false;
                    // Base ground material (`vertexVal === 0` or `aiMaterial === 'ground'`) is soft turf;
                    // explicit higher-priority paths/cobblestone (`vertexVal > 0` non-bush) act as clean borders!
                    return vVal === 0;
                }
            }
            return false;
        };

        const minMc = Math.max(0, options.minCol !== undefined ? (options.minCol | 0) : 0);
        const maxMc = Math.min(mapW - 1, options.maxCol !== undefined ? (options.maxCol | 0) : (mapW - 1));
        const minMr = Math.max(0, options.minRow !== undefined ? (options.minRow | 0) : 0);
        const maxMr = Math.min(mapH - 1, options.maxRow !== undefined ? (options.maxRow | 0) : (mapH - 1));
        if (maxMc < minMc || maxMr < minMr) return [];

        return evaluateMacroLattice({
            hgGrid,
            nav,
            subW,
            subH,
            stSize,
            cliffWallUnitPx: unitH * tileSize,
            minMc,
            maxMc,
            minMr,
            maxMr,
            resolveSubCellMaterial,
            isSoftTurfNeighbor
        });
    }

    /**
     * Computes smooth radial waist-parting transform `{ angleRad, shiftX }` for a foreground clump (`yRoot >= target.y - 6`)
     * within `radiusPx` (`44px`) of a character (`RT2-01` / `RT2-13`).
     */
    function computeClumpPartingTransform(clump, partingTarget) {
        if (!partingTarget || typeof partingTarget.x !== 'number' || typeof partingTarget.y !== 'number') {
            return { angleRad: 0, shiftX: 0 };
        }
        if (typeof partingTarget.tierZ === 'number' && clump.tierZ !== partingTarget.tierZ) {
            return { angleRad: 0, shiftX: 0 };
        }
        const dy = clump.yRoot - partingTarget.y;
        if (dy < -6 || dy > (partingTarget.southReachPx || 44)) {
            return { angleRad: 0, shiftX: 0 };
        }
        const dx = clump.xRoot - partingTarget.x;
        const radius = Math.max(16, partingTarget.radiusPx || 44);
        const dist = Math.hypot(dx, dy * 0.85);
        if (dist >= radius) {
            return { angleRad: 0, shiftX: 0 };
        }
        const falloff = 1 - (dist / radius);
        const smooth = falloff * falloff * (3 - 2 * falloff); // smoothstep [0..1]
        const dir = dx >= 0 ? 1 : -1;
        const maxAngle = partingTarget.maxAngleRad || 0.175; // ~10.0 degrees
        return {
            angleRad: dir * maxAngle * smooth,
            shiftX: Math.round(dir * 2.5 * smooth)
        };
    }

    /**
     * Renders collected scattered clumps for `layer` within `[minCol..maxCol, minRow..maxRow]` onto `targetCtx`
     * relative to pixel origin `(originPxX, originPxY)`.
     *
     * Supports:
     *  - `renderOpts.filterFn(clump)` for clean background/foreground Y-split (`walkDummyPreview.js` / `exportPNG()`).
     *  - `renderOpts.partingTarget` (`{ x, y, tierZ }`) for `±10°` smooth radial waist parting with 0 ghost clones (`RT2-01`).
     *  - `renderOpts.preCollectedClumps` to reuse a single lattice query across multi-pass Y-interleaving!
     */
    function renderScatteredClumpsForLayer(
        targetCtx,
        layerIndex,
        layer,
        minCol,
        minRow,
        maxCol,
        maxRow,
        originPxX = 0,
        originPxY = 0,
        tilesetMap = null,
        renderOpts = null
    ) {
        if (!targetCtx || typeof targetCtx.drawImage !== 'function') return 0;
        const st = (renderOpts && renderOpts.state) || getState();
        if (!st || !hasAnyMaterialScatterClumps(st)) return 0;

        const clumps = (renderOpts && Array.isArray(renderOpts.preCollectedClumps))
            ? renderOpts.preCollectedClumps
            : collectScatteredClumpsInRect({
                state: renderOpts && renderOpts.state ? renderOpts.state : undefined,
                layer,
                layerIndex,
                minCol,
                minRow,
                maxCol,
                maxRow,
                hgGrid: renderOpts && renderOpts.hgGrid,
                nav: renderOpts ? renderOpts.nav : undefined
            });
        if (!clumps || clumps.length === 0) return 0;

        const filterFn = renderOpts && typeof renderOpts.filterFn === 'function' ? renderOpts.filterFn : null;
        const partingTarget = renderOpts && renderOpts.partingTarget ? renderOpts.partingTarget : null;
        const canTransform = typeof targetCtx.save === 'function' &&
            typeof targetCtx.restore === 'function' &&
            typeof targetCtx.translate === 'function';
        const manageSmoothing = !(renderOpts && renderOpts.allowSmoothing) && ('imageSmoothingEnabled' in targetCtx);
        const prevSmoothing = manageSmoothing ? targetCtx.imageSmoothingEnabled : undefined;
        if (manageSmoothing) {
            targetCtx.imageSmoothingEnabled = false;
        }

        let drawnCount = 0;
        try {
            for (let i = 0; i < clumps.length; i++) {
                const clump = clumps[i];
                if (filterFn && !filterFn(clump)) continue;

                const frame = resolveClumpDrawableFrame(clump.clumpRef, tilesetMap, st.tilesets);
                if (!frame || !frame.image) continue;

                const part = partingTarget ? computeClumpPartingTransform(clump, partingTarget) : { angleRad: 0, shiftX: 0 };
                const pivotX = clump.xRoot - originPxX + part.shiftX;
                const pivotY = clump.yRoot - originPxY + (frame.anchorOffsetY || 0);
                const dw = clump.drawW;
                const dh = clump.drawH;

                const needsTransform = Boolean(
                    canTransform && (
                        (part.angleRad !== 0 && typeof targetCtx.rotate === 'function') ||
                        (clump.flipH && typeof targetCtx.scale === 'function')
                    )
                );

                if (!needsTransform) {
                    targetCtx.drawImage(
                        frame.image,
                        frame.sx,
                        frame.sy,
                        frame.sw,
                        frame.sh,
                        Math.round(pivotX - dw * 0.5),
                        Math.round(pivotY - dh),
                        dw,
                        dh
                    );
                } else {
                    targetCtx.save();
                    targetCtx.translate(Math.round(pivotX), Math.round(pivotY));
                    if (part.angleRad !== 0 && typeof targetCtx.rotate === 'function') {
                        targetCtx.rotate(part.angleRad);
                    }
                    if (clump.flipH && typeof targetCtx.scale === 'function') {
                        targetCtx.scale(-1, 1);
                    }
                    targetCtx.drawImage(
                        frame.image,
                        frame.sx,
                        frame.sy,
                        frame.sw,
                        frame.sh,
                        Math.round(-dw * 0.5),
                        -dh,
                        dw,
                        dh
                    );
                    targetCtx.restore();
                }
                drawnCount++;
            }
        } finally {
            if (manageSmoothing) {
                targetCtx.imageSmoothingEnabled = prevSmoothing;
            }
        }
        return drawnCount;
    }

    const foliageClumpScatterApi = {
        MAX_CANOPY_HEIGHT_PX,
        SCATTER_DENSITIES,
        sanitizeClumpRef,
        cloneMaterialScatterConfig,
        materialHasScatterClumps,
        hasAnyMaterialScatterClumps,
        resolveMaterialMaxCanopyPx,
        resolveMaxCanopyRowsAcrossState,
        pruneDeletedClumpRefs,
        sliceTilesetIntoStripClumps,
        invalidateClumpFrameCache,
        resolveClumpDrawableFrame,
        hashSubCoord,
        pickWeightedClumpIndex,
        evaluateMacroLattice,
        computeClumpPartingTransform,
        collectScatteredClumpsInRect,
        renderScatteredClumpsForLayer
    };

    root.TileWeaver.foliageClumpScatter = foliageClumpScatterApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = foliageClumpScatterApi;
    }
})();
