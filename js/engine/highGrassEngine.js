/**
 * @fileoverview highGrassEngine.js - Isomorphic 16x16 Sub-Grid "Is High Grass" & Half-Body Wading Compiler
 * @subsystem Autotiling, Dual-Grid & 2.5D Topographical Elevation Engine / Ecological Surface & Wading Compiler
 * @archetype Pure-TypedArraySubGridCompilerAndRLECodec
 * @frameBudget <= 0.25ms full-map compile on 240x240 maps; <= 0.002ms O(1) runtime entity wading query (cached by revision)
 * @coordinateSpace GridVertexXY [H+1][W+1] & CellXY [H][W] -> SubGrid16 [2H][2W] (16px) -> RLE16 Transport Stream
 * @stateInvariants Read-only compiler over `state.mapLayers`, `state.tilesets`, `state.autotiles`, `state.materials`,
 *                  and `state.passabilityGrid`; NEVER mutates or luminance-keys source tileset textures!
 * @historyTracked Cache automatically invalidated via `state.highGrassRevision`, `terrainVerticesRevision`,
 *                 `elevationVerticesRevision`, `wallpapersRevision`, and `structureRevision`.
 * @exportCompatibility Emits compact RLE16 `twHighGrass16` consumed identically by `TileWeaverHighGrass.js`,
 *                      `TileWeaverPhaser.js` (Phaser 3 WebGL/Canvas), and headless Node.js `server-loop.js`.
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * ARCHITECTURAL INVARIANTS & DEVELOPER GUIDE
 * ==========================================
 *
 * 1. CANONICAL PROPERTY PRECEDENCE (`Placed Object` > `Specific Tile / Variation` > `Material Swatch`):
 *    - Any placed `objectgroup` entity can override `isBush` / `bushDepthPx` via `obj.custom`.
 *    - Individual grid tiles & variations store `isBush` and `bushDepthPx` in `ts.tileProperties["${tx}_${ty}"]`.
 *    - Dual-Grid / Autotile Material Swatches store `mat.isBush` and `mat.bushDepthPx` (with ecological fallback
 *      when `mat.aiMaterial === 'tall_grass' || mat.aiMaterial === 'bush'` unless explicitly unchecked).
 *    - Default `bushDepthPx` when first enabled: `Math.round(tileHeight * 0.375)` (`12px` @ `32px`, `6px` @ `16px`).
 *
 * 2. DUAL-GRID SUB-QUADRANT BITMASK ENDIANNESS (`TL=1, TR=2, BL=4, BR=8`):
 *    TileWeaver's Dual-Grid corner bitmask (`autotile.js`, `TileWeaverPhaser.js`) maps quadrant `(dx, dy)` via:
 *
 *        ┌───────────────┬───────────────┐
 *        │ (dx=0, dy=0)  │ (dx=1, dy=0)  │
 *        │  TL: qBit = 1 │  TR: qBit = 2 │    qBit = 1 << (dy * 2 + dx)
 *        ├───────────────┼───────────────┤
 *        │ (dx=0, dy=1)  │ (dx=1, dy=1)  │    bit = 1  =>  Overlay Material (`mat2`)
 *        │  BL: qBit = 4 │  BR: qBit = 8 │    bit = 0  =>  Base Material    (`mat1`)
 *        └───────────────┴───────────────┘
 *
 *    In `compileMapHighGrass16`, Dual-Grid sub-cell `(2*col + dx, 2*row + dy)` reads `terrainVertices[row + dy][col + dx]`
 *    DIRECTLY (1:1 vertex ownership), completely eliminating dirt-border "ghost grass" bleed!
 *
 * 3. STRICT DUAL-MODE RENDERING CONTRACT (ZERO OPAQUE-TILE PIXEL KEYING):
 *    - Mode A (`isCutout = true`): Upper canopy rows (`y = 0 .. th/2`) contain genuine transparent gaps between blade
 *      tips (`>= 15%` pixels with `alpha < 80` and `< 98%` transparent). For autotiles, the solid interior slot
 *      (`grid_15` / `center`) governs the entire material so border cutouts never schism from an opaque center.
 *    - Mode B (`isCutout = false`): 100% opaque ground tiles are left 100% UNTOUCHED on the ground layer; runtime
 *      renderers read-only sample 3 palette tones (`root`, `mid`, `tip`) to tint a pooled jagged blade crown (or crop).
 *
 * 4. 16-BIT `twHighGrass16` WORD LAYOUT (`Uint16Array[sy * subW + sx]`):
 *    ┌──────────┬──────────────┬──────────────┬──────────────────┬──────────────────┐
 *    │ 15 .. 14 │    Bit 13    │    Bit 12    │     11 .. 6      │      5 .. 0      │
 *    │  STYLE   │ LOWER_CUTOUT │ UPPER_CUTOUT │  LOWER_DEPTH_PX  │  UPPER_DEPTH_PX  │
 *    └──────────┴──────────────┴──────────────┴──────────────────┴──────────────────┘
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined'
        ? window
        : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;

    const DEFAULT_SCHEMA = Object.freeze({
        UPPER_DEPTH_MASK: 0x003F,
        LOWER_DEPTH_SHIFT: 6,
        LOWER_DEPTH_MASK: 0x0FC0,
        UPPER_CUTOUT_BIT: 1 << 12,
        LOWER_CUTOUT_BIT: 1 << 13,
        STYLE_SHIFT: 14,
        STYLE_MASK: 0xC000,
        MAX_DEPTH_PX: 63,
        DEFAULT_DEPTH_RATIO: 0.375,
        MAX_ENTITY_WADE_RATIO: 0.48,
        CUTOUT_ALPHA_MAX: 80,
        CUTOUT_MIN_TRANSPARENT_RATIO: 0.15
    });

    const DEFAULT_GRASS_PALETTE = Object.freeze({
        rootHex: '#0f4c35',
        midHex: '#229954',
        tipHex: '#8ce96a',
        rootInt: 0x0f4c35,
        midInt: 0x229954,
        tipInt: 0x8ce96a
    });

    function getSchema() {
        return (root.TileWeaver.constants && root.TileWeaver.constants.HIGH_GRASS_SCHEMA) || DEFAULT_SCHEMA;
    }

    // =========================================================================
    // SECTION 1: BIT-PACKING & DEFAULT DEPTH MATH
    // =========================================================================

    /**
     * Computes the approved default wading depth (`37.5%` of tile height: `12px` @ `32px`, `6px` @ `16px`).
     * @param {number} [tileHeight=32]
     * @returns {number} Integer pixel depth in `[1..63]`
     */
    function computeDefaultBushDepthPx(tileHeight = 32) {
        const S = getSchema();
        const h = Math.max(4, Number(tileHeight) || 32);
        return Math.max(1, Math.min(S.MAX_DEPTH_PX, Math.round(h * S.DEFAULT_DEPTH_RATIO)));
    }

    /**
     * Clamps an authored `bushDepthPx` value into `[1..63]` by default, or `[1..maxCanopyPx]` (`<= 252px`)
     * when `maxCanopyPx` is explicitly supplied for oversized scattered clumps / tall foliage props (`RT2-04/14`).
     *
     * WHY 2-ARG DEFAULT CEILING STAYS `63`:
     * - Preserves `clampBushDepthPx(999, 32) === 63` backward compatibility (`Test 1.1`), while 3-arg callers
     *   unlock `0..252px` (`depthScale: 1 | 2 | 4`) for `160px+` character sprites.
     *
     * @param {*} rawDepth
     * @param {number} [fallbackTileHeight=32]
     * @param {number} [maxCanopyPx]
     * @returns {number}
     */
    function clampBushDepthPx(rawDepth, fallbackTileHeight = 32, maxCanopyPx = undefined) {
        const S = getSchema();
        const ceiling = (typeof maxCanopyPx === 'number' && Number.isFinite(maxCanopyPx) && maxCanopyPx > 0)
            ? Math.max(1, Math.min(252, Math.round(maxCanopyPx)))
            : S.MAX_DEPTH_PX;
        const parsed = Number(rawDepth);
        if (!Number.isFinite(parsed) || parsed <= 0) {
            return Math.min(ceiling, computeDefaultBushDepthPx(fallbackTileHeight));
        }
        return Math.max(1, Math.min(ceiling, Math.round(parsed)));
    }

    /**
     * Packs upper/lower elevation wading depths, cutout flags, and style hint into a 16-bit word.
     */
    function packHighGrass16Word(upperDepthPx, lowerDepthPx, upperIsCutout, lowerIsCutout, styleHint = 0) {
        const S = getSchema();
        const upD = Math.max(0, Math.min(S.MAX_DEPTH_PX, upperDepthPx | 0));
        const lowD = Math.max(0, Math.min(S.MAX_DEPTH_PX, lowerDepthPx | 0));
        return (
            (upD & S.UPPER_DEPTH_MASK) |
            ((lowD << S.LOWER_DEPTH_SHIFT) & S.LOWER_DEPTH_MASK) |
            (upD > 0 && upperIsCutout ? S.UPPER_CUTOUT_BIT : 0) |
            (lowD > 0 && lowerIsCutout ? S.LOWER_CUTOUT_BIT : 0) |
            (((styleHint & 0x03) << S.STYLE_SHIFT) & S.STYLE_MASK)
        ) & 0xFFFF;
    }

    /**
     * Unpacks a 16-bit `twHighGrass16` word into structured fields.
     */
    function unpackHighGrass16Word(word, depthScale = 1) {
        const S = getSchema();
        const w = (word | 0) & 0xFFFF;
        const dScale = (depthScale === 2 || depthScale === 4) ? depthScale : 1;
        return {
            upperDepthPx: (w & S.UPPER_DEPTH_MASK) * dScale,
            lowerDepthPx: ((w & S.LOWER_DEPTH_MASK) >>> S.LOWER_DEPTH_SHIFT) * dScale,
            upperIsCutout: Boolean(w & S.UPPER_CUTOUT_BIT),
            lowerIsCutout: Boolean(w & S.LOWER_CUTOUT_BIT),
            styleHint: (w & S.STYLE_MASK) >>> S.STYLE_SHIFT
        };
    }

    // =========================================================================
    // SECTION 2: GUTTER-SAFE CANOPY CUTOUT CLASSIFIER & READ-ONLY PALETTE PROBE
    // =========================================================================

    let _probeCanvas = null;
    let _probeCtx = null;
    const _cutoutCache = new Map();
    const _paletteCache = new Map();

    function getScratchProbeContext(w, h) {
        try {
            if (!_probeCanvas) {
                if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
                    const cand = document.createElement('canvas');
                    const ctx = cand && typeof cand.getContext === 'function'
                        ? cand.getContext('2d', { willReadFrequently: true })
                        : null;
                    if (ctx && typeof ctx.getImageData === 'function' && typeof ctx.drawImage === 'function') {
                        _probeCanvas = cand;
                        _probeCtx = ctx;
                    }
                }
                if (!_probeCanvas && typeof require === 'function') {
                    try {
                        const { createCanvas } = require('@napi-rs/canvas');
                        _probeCanvas = createCanvas(Math.max(1, w), Math.max(1, h));
                        _probeCtx = _probeCanvas.getContext('2d');
                    } catch (_) {}
                }
            }
            if (!_probeCanvas || !_probeCtx) return null;
            if (_probeCanvas.width !== w || _probeCanvas.height !== h) {
                _probeCanvas.width = Math.max(1, w);
                _probeCanvas.height = Math.max(1, h);
            }
            return _probeCtx;
        } catch (_) {
            return null;
        }
    }

    function invalidateHighGrassCaches() {
        _cutoutCache.clear();
        _paletteCache.clear();
        _cachedCompileKey = '';
        _cachedCompiledGrid = null;
    }

    /**
     * Inspects whether a tile's upper canopy half (`y = 0 .. floor(th * 0.5)`) contains transparent cutouts
     * between grass blade tips (`>= 15%` pixels with `alpha < 80` and `< 98%` transparent).
     *
     * WHY GUTTER-COMPENSATED & UPPER-HALF SCOPED:
     * - Extruded tilesets (`extruder.js`) pad outer margins and inter-tile gutters (`margin`, `spacing`);
     *   using `sx = margin + tx * (tw + spacing)` avoids sampling gutter pixels (`RT-13`).
     * - Scoping to upper canopy rows rejects solid-top opaque blocks while accepting genuine cutout tufts (`RT-01/07`).
     * - Read-only probe: NEVER modifies `ts.image`!
     */
    function classifyTileCanopyCutout(ts, tx, ty, tileW, tileH) {
        if (!ts) return false;
        const st = getState();
        const tw = Math.max(1, tileW || ts.tilewidth || (st && st.TILE_SIZE) || 32);
        const th = Math.max(1, tileH || ts.tileheight || (st && st.TILE_SIZE) || 32);
        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const rev = (st && st.structureRevision) || 0;
        const cacheKey = `${rev}:${ts.id || ts.name || ''}:${margin}:${spacing}:${tw}x${th}:${tx},${ty}`;
        if (_cutoutCache.has(cacheKey)) {
            return _cutoutCache.get(cacheKey);
        }

        const img = ts.image;
        const imgW = img && (img.naturalWidth || img.width || 0);
        const imgH = img && (img.naturalHeight || img.height || 0);
        const sx = margin + (tx | 0) * (tw + spacing);
        const sy = margin + (ty | 0) * (th + spacing);

        if (!img || imgW <= 0 || imgH <= 0 || sx < 0 || sy < 0 || sx + tw > imgW || sy + th > imgH) {
            _cutoutCache.set(cacheKey, false);
            return false;
        }

        const ctx = getScratchProbeContext(tw, th);
        if (!ctx) {
            _cutoutCache.set(cacheKey, false);
            return false;
        }

        try {
            ctx.clearRect(0, 0, tw, th);
            ctx.drawImage(img, sx, sy, tw, th, 0, 0, tw, th);
            const canopyRows = Math.max(1, Math.floor(th * 0.5));
            const imgData = ctx.getImageData(0, 0, tw, canopyRows);
            const data = imgData && imgData.data;
            if (!data || data.length === 0) {
                _cutoutCache.set(cacheKey, false);
                return false;
            }

            const S = getSchema();
            const totalCanopyPx = tw * canopyRows;
            let transparentCount = 0;
            let opaqueCount = 0;
            for (let i = 3; i < data.length; i += 4) {
                const a = data[i];
                if (a < S.CUTOUT_ALPHA_MAX) transparentCount++;
                else opaqueCount++;
            }

            // Also verify the full tile has some opaque pixels (so an empty transparent air cell isn't Mode A)
            if (opaqueCount === 0) {
                const fullData = ctx.getImageData(0, 0, tw, th).data;
                let anyOpaque = false;
                for (let i = 3; i < fullData.length; i += 4) {
                    if (fullData[i] >= S.CUTOUT_ALPHA_MAX) {
                        anyOpaque = true;
                        break;
                    }
                }
                if (!anyOpaque) {
                    _cutoutCache.set(cacheKey, false);
                    return false;
                }
            }

            const ratio = transparentCount / Math.max(1, totalCanopyPx);
            // Because empty air tiles (`!anyOpaque`) were already rejected above, `ratio === 1.0` in the upper half
            // means a waist-high (`<= th/2`) transparent cutout tuft whose blades sit in the lower half!
            const isCutout = ratio >= S.CUTOUT_MIN_TRANSPARENT_RATIO;
            _cutoutCache.set(cacheKey, isCutout);
            return isCutout;
        } catch (_) {
            _cutoutCache.set(cacheKey, false);
            return false;
        }
    }

    /**
     * Classifies cutout vs opaque consistently at the autotile interior-fill level (`grid_15` / `grid_0` / `center`).
     * WHY (`RT-07`): In `overlay_dualgrid` sheets, border transition tiles have `alpha = 0` on their outer dirt side
     * while the patch center `grid_15` is 100% opaque (`alpha = 255`). Locking the entire autotile to `grid_15`'s
     * classification prevents mid-patch rendering schisms between border and interior cells!
     */
    function classifyAutotileCanopyCutout(at, isMat1Target, tsById, tileSize = 32) {
        if (!at || !at.mapping) return false;
        const ts = (tsById && tsById.get(at.tilesetId)) ||
            ((getState()?.tilesets || []).find(t => t && t.id === at.tilesetId));
        if (!ts) return false;

        const m = at.mapping;
        let interiorRaw = null;
        if (at.mode === 'dualgrid' || at.mode === 'overlay_dualgrid') {
            interiorRaw = isMat1Target ? (m.grid_0 || m.grid_15) : (m.grid_15 || m.grid_0);
        } else {
            interiorRaw = m.center || m.cross || m.grid_15 || m.post;
        }
        const entry = Array.isArray(interiorRaw) ? interiorRaw[0] : interiorRaw;
        if (!entry || typeof entry.tx !== 'number' || typeof entry.ty !== 'number') return false;
        return classifyTileCanopyCutout(ts, entry.tx, entry.ty, ts.tilewidth || tileSize, ts.tileheight || tileSize);
    }

    function rgbToHex(r, g, b) {
        const clamp = (v) => Math.max(0, Math.min(255, v | 0));
        const intVal = (clamp(r) << 16) | (clamp(g) << 8) | clamp(b);
        return {
            intVal,
            hex: '#' + intVal.toString(16).padStart(6, '0')
        };
    }

    /**
     * Read-only palette probe for 100% opaque ground grass tiles (`Mode B`).
     * Samples luminance quartiles (20%, 55%, 88%) to tint procedural blade crowns to match the artist's biome
     * (emerald meadow, autumn wheat, snowy pine, ash grass) WITHOUT modifying a single pixel of the source tile!
     */
    function sampleOpaqueGrassPalette(ts, tx, ty, tileW, tileH) {
        if (!ts || !ts.image) return DEFAULT_GRASS_PALETTE;
        const st = getState();
        const tw = Math.max(1, tileW || ts.tilewidth || (st && st.TILE_SIZE) || 32);
        const th = Math.max(1, tileH || ts.tileheight || (st && st.TILE_SIZE) || 32);
        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const rev = (st && st.structureRevision) || 0;
        const cacheKey = `${rev}:${ts.id || ts.name || ''}:${margin}:${spacing}:${tw}x${th}:${tx},${ty}`;
        if (_paletteCache.has(cacheKey)) {
            return _paletteCache.get(cacheKey);
        }

        const img = ts.image;
        const imgW = img.naturalWidth || img.width || 0;
        const imgH = img.naturalHeight || img.height || 0;
        const sx = margin + (tx | 0) * (tw + spacing);
        const sy = margin + (ty | 0) * (th + spacing);
        if (imgW <= 0 || imgH <= 0 || sx < 0 || sy < 0 || sx + tw > imgW || sy + th > imgH) {
            return DEFAULT_GRASS_PALETTE;
        }

        const ctx = getScratchProbeContext(tw, th);
        if (!ctx) return DEFAULT_GRASS_PALETTE;

        try {
            ctx.clearRect(0, 0, tw, th);
            ctx.drawImage(img, sx, sy, tw, th, 0, 0, tw, th);
            const data = ctx.getImageData(0, 0, tw, th).data;
            const samples = [];
            // Stride by 2px on >=32px tiles to keep sampling < 0.03ms
            const step = tw >= 32 ? 2 : 1;
            for (let y = 0; y < th; y += step) {
                for (let x = 0; x < tw; x += step) {
                    const off = (y * tw + x) * 4;
                    if (data[off + 3] >= 180) {
                        const r = data[off];
                        const g = data[off + 1];
                        const b = data[off + 2];
                        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
                        samples.push({ r, g, b, lum });
                    }
                }
            }
            if (samples.length < 3) {
                _paletteCache.set(cacheKey, DEFAULT_GRASS_PALETTE);
                return DEFAULT_GRASS_PALETTE;
            }
            samples.sort((a, b) => a.lum - b.lum);
            const pRoot = samples[Math.floor((samples.length - 1) * 0.18)];
            const pMid = samples[Math.floor((samples.length - 1) * 0.55)];
            let pTip = samples[Math.floor((samples.length - 1) * 0.90)];

            // If source tile is flat solid color, synthesize natural root-shadow & sunlit-tip contrast
            if (pTip.lum - pRoot.lum < 14) {
                const dark = rgbToHex(pMid.r * 0.58, pMid.g * 0.62, pMid.b * 0.65);
                const mid = rgbToHex(pMid.r, pMid.g, pMid.b);
                const tip = rgbToHex(Math.min(255, pMid.r * 1.28 + 18), Math.min(255, pMid.g * 1.25 + 22), Math.min(255, pMid.b * 1.15 + 10));
                const synth = Object.freeze({
                    rootHex: dark.hex,
                    midHex: mid.hex,
                    tipHex: tip.hex,
                    rootInt: dark.intVal,
                    midInt: mid.intVal,
                    tipInt: tip.intVal
                });
                _paletteCache.set(cacheKey, synth);
                return synth;
            }

            const cRoot = rgbToHex(pRoot.r, pRoot.g, pRoot.b);
            const cMid = rgbToHex(pMid.r, pMid.g, pMid.b);
            const cTip = rgbToHex(pTip.r, pTip.g, pTip.b);
            const pal = Object.freeze({
                rootHex: cRoot.hex,
                midHex: cMid.hex,
                tipHex: cTip.hex,
                rootInt: cRoot.intVal,
                midInt: cMid.intVal,
                tipInt: cTip.intVal
            });
            _paletteCache.set(cacheKey, pal);
            return pal;
        } catch (_) {
            return DEFAULT_GRASS_PALETTE;
        }
    }

    // =========================================================================
    // SECTION 3: CANONICAL PROPERTY PRECEDENCE RESOLVERS
    // =========================================================================

    function readExplicitBoolOrUndefined(obj, key) {
        if (!obj || typeof obj !== 'object') return undefined;
        if (typeof obj[key] === 'boolean') return obj[key];
        if (obj.custom && typeof obj.custom === 'object' && typeof obj.custom[key] === 'boolean') {
            return obj.custom[key];
        }
        return undefined;
    }

    function readExplicitNumberOrUndefined(obj, key) {
        if (!obj || typeof obj !== 'object') return undefined;
        const direct = obj[key];
        if (typeof direct === 'number' && Number.isFinite(direct) && direct > 0) return direct;
        if (obj.custom && typeof obj.custom === 'object') {
            const cust = obj.custom[key];
            if (typeof cust === 'number' && Number.isFinite(cust) && cust > 0) return cust;
        }
        return undefined;
    }

    /**
     * Evaluates High Grass configuration for a Terrain Material Swatch (`mat`), automatically lifting the
     * `63px` depth ceiling up to `252px` when `mat` owns oversized `scatterClumps` (`RT2-04`).
     */
    function resolveMaterialHighGrassConfig(mat, tileHeight = 32, tilesets = null) {
        if (!mat || mat.isCliff || mat.isWall || mat.isWallpaper) {
            return { isBush: false, bushDepthPx: 0 };
        }
        const explicitBush = typeof mat.isBush === 'boolean' ? mat.isBush : undefined;
        const ecoFallback = mat.aiMaterial === 'tall_grass' || mat.aiMaterial === 'bush';
        const isBush = explicitBush !== undefined ? explicitBush : ecoFallback;
        if (!isBush) {
            return { isBush: false, bushDepthPx: 0 };
        }
        const fcs = root.TileWeaver.foliageClumpScatter;
        const hasClumps = Boolean(fcs && typeof fcs.materialHasScatterClumps === 'function' && fcs.materialHasScatterClumps(mat));
        let maxCanopyPx;
        if (hasClumps) {
            maxCanopyPx = fcs.resolveMaterialMaxCanopyPx(mat, tilesets || (getState() && getState().tilesets), tileHeight);
        } else if (typeof mat.canopyHeightPx === 'number' && Number.isFinite(mat.canopyHeightPx) && mat.canopyHeightPx > 63) {
            maxCanopyPx = Math.min(252, Math.round(mat.canopyHeightPx));
        }
        const authoredDepth = (typeof mat.bushDepthPx === 'number' && Number.isFinite(mat.bushDepthPx) && mat.bushDepthPx > 0)
            ? mat.bushDepthPx
            : (hasClumps && maxCanopyPx ? Math.round(maxCanopyPx * 0.82) : undefined);
        return {
            isBush: true,
            bushDepthPx: clampBushDepthPx(authoredDepth, tileHeight, maxCanopyPx)
        };
    }

    /**
     * Evaluates High Grass configuration for a specific Grid Tile `(ts, tx, ty)` with optional fallback Material (`mat`).
     * Precedence: `Specific Tile / Variation tileProperties` > `Material Swatch`.
     */
    function resolveTileHighGrassConfig(ts, tx, ty, fallbackMat = null, tileHeight = 32) {
        const effH = (ts && ts.tileheight) || tileHeight || 32;
        const matCfg = fallbackMat ? resolveMaterialHighGrassConfig(fallbackMat, effH) : { isBush: false, bushDepthPx: 0 };
        const fcs = root.TileWeaver.foliageClumpScatter;
        const matHasClumps = Boolean(fallbackMat && fcs && fcs.materialHasScatterClumps(fallbackMat));
        const maxCanopy = matHasClumps
            ? fcs.resolveMaterialMaxCanopyPx(fallbackMat, null, effH)
            : (matCfg.bushDepthPx > 63 ? matCfg.bushDepthPx : undefined);

        const tp = (ts && ts.tileProperties)
            ? (ts.tileProperties[`${tx}_${ty}`] || ts.tileProperties[`tile_${tx}_${ty}`])
            : null;

        if (tp && typeof tp === 'object') {
            const tileExplicitDepth = readExplicitNumberOrUndefined(tp, 'bushDepthPx');
            const tileIsBush = Boolean(tp.isBush === true || (tp.custom && tp.custom.isBush === true));
            if (tileIsBush) {
                // If `fallbackMat` owns scattered clumps and `tp.bushDepthPx` was merely the 12px anchor default synced earlier,
                // prefer `matCfg.bushDepthPx` when `matCfg.bushDepthPx > effH` unless tile explicit depth is also tall!
                const chosenDepth = (matHasClumps && matCfg.isBush && matCfg.bushDepthPx > effH && (tileExplicitDepth === undefined || tileExplicitDepth <= effH))
                    ? matCfg.bushDepthPx
                    : (tileExplicitDepth !== undefined ? tileExplicitDepth : (matCfg.isBush ? matCfg.bushDepthPx : undefined));
                return {
                    isBush: true,
                    bushDepthPx: clampBushDepthPx(chosenDepth, effH, maxCanopy)
                };
            }
            // Respect explicit uncheck on a specific tile variation if `_bushExplicitlySet === true`
            if (tp._bushExplicitlySet === true && tp.isBush === false) {
                return { isBush: false, bushDepthPx: 0 };
            }
        }

        if (matCfg.isBush) {
            return matCfg;
        }
        return { isBush: false, bushDepthPx: 0 };
    }

    /**
     * Evaluates High Grass configuration for a Collection Object Template (`imgObj`).
     */
    function resolveCollectionTemplateHighGrassConfig(imgObj, ts = null, defaultHeight = 32) {
        if (!imgObj) return { isBush: false, bushDepthPx: 0 };
        const effH = imgObj.height || (imgObj.image && (imgObj.image.naturalHeight || imgObj.image.height)) || defaultHeight || 32;
        const p = imgObj.tileProperties || (ts && ts.tileProperties ? ts.tileProperties[imgObj.id] : null);
        const explicit = readExplicitBoolOrUndefined(imgObj, 'isBush') ?? readExplicitBoolOrUndefined(p, 'isBush');
        const aiMat = imgObj.aiMaterial || (p && (p.aiMaterial || (p.custom && p.custom.aiMaterial))) || '';
        const isBush = explicit !== undefined ? explicit : (aiMat === 'tall_grass' || aiMat === 'bush');
        if (!isBush) return { isBush: false, bushDepthPx: 0 };
        const depth = readExplicitNumberOrUndefined(imgObj, 'bushDepthPx') ?? readExplicitNumberOrUndefined(p, 'bushDepthPx');
        const maxCeil = effH > 63 ? Math.min(252, Math.round(effH)) : undefined;
        return {
            isBush: true,
            bushDepthPx: clampBushDepthPx(depth, effH, maxCeil)
        };
    }

    /**
     * Resolves the backing `{ ts, imgObj, tx, ty }` template or grid tile for a Placed Scene Object (`obj`).
     */
    function resolveObjectSourceRef(obj, tilesets = null) {
        if (!obj) return { ts: null, imgObj: null, tx: 0, ty: 0 };
        const tsList = tilesets || (getState() && getState().tilesets) || [];
        if ((!obj.gid || obj.gid <= 0) && !obj.tilesetId) {
            return { ts: null, imgObj: null, tx: 0, ty: 0 };
        }
        const cleanGid = obj.gid ? ((obj.gid >>> 0) & 0x1FFFFFFF) : 0;
        let ts = obj.tilesetId ? tsList.find(t => t && t.id === obj.tilesetId) : null;
        if (!ts && cleanGid > 0) {
            for (let i = tsList.length - 1; i >= 0; i--) {
                if (tsList[i] && cleanGid >= (tsList[i].firstgid || 1)) {
                    ts = tsList[i];
                    break;
                }
            }
        }
        if (!ts) return { ts: null, imgObj: null, tx: 0, ty: 0 };

        if (ts.isCollection && Array.isArray(ts.images)) {
            const localId = cleanGid > 0 ? Math.max(0, cleanGid - (ts.firstgid || 1)) : 0;
            const hasExplicitTileIds = ts.images.some(im => im && typeof im.tileId === 'number');
            const imgObj = (obj.imageId !== undefined && obj.imageId !== null && obj.imageId !== ''
                ? ts.images.find(im => im && String(im.id) === String(obj.imageId))
                : null) ||
                (obj.localTileId !== undefined ? ts.images.find(im => im && im.tileId === obj.localTileId) : null) ||
                ts.images.find(im => im && im.tileId === localId) ||
                (!hasExplicitTileIds ? ts.images[localId] : null) ||
                ts.images[0] || null;
            return { ts, imgObj, tx: 0, ty: 0 };
        }

        const tw = ts.tilewidth || 32;
        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const imgW = (ts.image && (ts.image.naturalWidth || ts.image.width)) || tw;
        const cols = ts.columns || Math.max(1, Math.floor((imgW - 2 * margin + spacing) / (tw + spacing)));
        const localId = obj.localTileId !== undefined ? obj.localTileId : Math.max(0, cleanGid - (ts.firstgid || 1));
        const tx = obj.tx !== undefined ? obj.tx : (localId % cols);
        const ty = obj.ty !== undefined ? obj.ty : Math.floor(localId / cols);
        return { ts, imgObj: null, tx, ty };
    }

    /**
     * Evaluates ONLY the underlying Collection Template or Grid Tile High Grass configuration for `obj`,
     * ignoring any per-object `obj.custom` / `obj.properties` overrides.
     * WHY: Lets the inspector determine whether unchecking `Is High Grass` on a Placed Object requires an
     * explicit `custom.isBush = false` override (when the source template/tile is a bush) vs sparse deletion
     * (when the source template/tile is not a bush, preserving 0 extra properties on normal objects!).
     */
    function resolveObjectInheritedHighGrassConfig(obj, tilesets = null, defaultTileHeight = 32) {
        if (!obj) return { isBush: false, bushDepthPx: 0 };
        const effH = obj.height || defaultTileHeight || 32;
        const src = resolveObjectSourceRef(obj, tilesets);
        if (!src.ts) return { isBush: false, bushDepthPx: 0 };
        if (src.ts.isCollection) {
            return resolveCollectionTemplateHighGrassConfig(src.imgObj, src.ts, effH);
        }
        return resolveTileHighGrassConfig(src.ts, src.tx, src.ty, null, effH);
    }

    /**
     * Computes exact visual world bounds `{ leftX, topY, bottomY, width, height }` of a Placed Object (`obj`),
     * honoring `obj.alignment || ts.objectalignment || imgObj.anchor || (isGid ? 'bottomleft' : 'topleft')`
     * plus `imgObj.anchorOffsetX` / `imgObj.anchorOffsetY` so compiled `twHighGrass16` sub-cells match
     * `rendering.js` 1:1 even after Tiled `.tmj` export/import round-trips (where `obj.alignment` is omitted).
     */
    function computeObjectVisualFootBounds(obj, tilesets = null, defaultTileSize = 32) {
        const src = resolveObjectSourceRef(obj, tilesets);
        const imgObj = src.imgObj;
        const ts = src.ts;
        const objW = Math.max(4, obj.width || (imgObj && imgObj.width) || (ts && ts.tilewidth) || defaultTileSize);
        const objH = Math.max(4, obj.height || (imgObj && imgObj.height) || (ts && ts.tileheight) || defaultTileSize);
        const isGid = Boolean((obj.gid && obj.gid > 0) || obj.tilesetId || obj.imageId);
        const rawAlign = obj.alignment || (ts && ts.objectalignment) || (imgObj && imgObj.anchor) || (isGid ? 'bottomleft' : 'topleft');
        const align = String(rawAlign).toLowerCase().replace(/[-_\s]/g, '');
        const anchorOffX = (imgObj && Number(imgObj.anchorOffsetX)) || 0;
        const anchorOffY = (imgObj && Number(imgObj.anchorOffsetY)) || 0;

        let leftX = (Number(obj.x) || 0) + anchorOffX;
        let bottomY = (Number(obj.y) || 0) + anchorOffY;
        if (align === 'bottom' || align === 'bottomcenter') {
            leftX -= objW * 0.5;
        } else if (align === 'bottomright') {
            leftX -= objW;
        } else if (align === 'center' || align === 'middle') {
            leftX -= objW * 0.5;
            bottomY += objH * 0.5;
        } else if (align === 'left' || align === 'centerleft' || align === 'middleleft') {
            bottomY += objH * 0.5;
        } else if (align === 'right' || align === 'centerright' || align === 'middleright') {
            leftX -= objW;
            bottomY += objH * 0.5;
        } else if (align === 'topleft' || align === 'unspecified') {
            if (align === 'topleft' || !isGid) bottomY += objH;
        } else if (align === 'top' || align === 'topcenter') {
            leftX -= objW * 0.5;
            bottomY += objH;
        } else if (align === 'topright') {
            leftX -= objW;
            bottomY += objH;
        }
        return {
            leftX,
            topY: bottomY - objH,
            bottomY,
            width: objW,
            height: objH
        };
    }

    /**
     * Evaluates High Grass configuration for a Placed Scene Object (`obj`), enforcing:
     * `Placed Object` > `Collection Template / Grid Tile`.
     */
    function resolveObjectHighGrassConfig(obj, tilesets = null, defaultTileHeight = 32) {
        if (!obj) return { isBush: false, bushDepthPx: 0 };
        const effH = obj.height || defaultTileHeight || 32;

        let propBush;
        let propDepth;
        if (typeof obj.isBush === 'boolean') propBush = obj.isBush;
        if (obj.custom && typeof obj.custom.isBush === 'boolean') propBush = obj.custom.isBush;
        if (typeof obj.bushDepthPx === 'number' && obj.bushDepthPx > 0) propDepth = obj.bushDepthPx;
        if (obj.custom && typeof obj.custom.bushDepthPx === 'number' && obj.custom.bushDepthPx > 0) propDepth = obj.custom.bushDepthPx;

        if (Array.isArray(obj.properties)) {
            for (let i = 0; i < obj.properties.length; i++) {
                const p = obj.properties[i];
                if (!p) continue;
                if (p.name === 'isBush' && propBush === undefined && typeof p.value === 'boolean') propBush = p.value;
                else if (p.name === 'isBush' && propBush === undefined && (p.value === 'true' || p.value === 'false')) propBush = p.value === 'true';
                if (p.name === 'bushDepthPx' && propDepth === undefined && Number(p.value) > 0) propDepth = Number(p.value);
            }
        }

        if (propBush === true) {
            const maxCeil = effH > 63 ? Math.min(252, Math.round(effH)) : undefined;
            return {
                isBush: true,
                bushDepthPx: clampBushDepthPx(propDepth, effH, maxCeil)
            };
        }
        if (propBush === false) {
            return { isBush: false, bushDepthPx: 0 };
        }

        // Fall back to source Collection Template or Grid Tile when Placed Object has no explicit override
        return resolveObjectInheritedHighGrassConfig(obj, tilesets, effH);
    }

    // =========================================================================
    // SECTION 4: QUADRANT TRANSFORM & DUAL-GRID / AUTOTILE SUB-QUADRANT MASKS
    // =========================================================================

    /**
     * Maps destination sub-quadrant `(dx, dy) ∈ {0,1}²` back to source sub-quadrant `(srcDx, srcDy)`
     * matching `rendering.js#drawTileTransformed` (`rotate(rot)` then `scale(flipH, flipV)` around center).
     * Also flags vertical/sideways inversion (`suppressWading = true`) when blade tips no longer point north (`RT-13`).
     */
    function mapSubQuadrantForTransform(dx, dy, flipH = false, flipV = false, rotation = 0) {
        const rot = ((((Math.round((Number(rotation) || 0) / 90) * 90) % 360) + 360) % 360);
        const sx = flipH ? -1 : 1;
        const sy = flipV ? -1 : 1;
        const ud = dx ? 1 : -1;
        const vd = dy ? 1 : -1;

        let u1 = ud;
        let v1 = vd;
        if (rot === 90) {
            u1 = vd;
            v1 = -ud;
        } else if (rot === 180) {
            u1 = -ud;
            v1 = -vd;
        } else if (rot === 270) {
            u1 = -vd;
            v1 = ud;
        }

        const us = sx * u1;
        const vs = sy * v1;
        const uprightNorth = (rot === 0 && !flipV) || (rot === 180 && Boolean(flipV));

        return {
            srcDx: us > 0 ? 1 : 0,
            srcDy: vs > 0 ? 1 : 0,
            suppressWading: !uprightNorth
        };
    }

    /**
     * Builds a lookup map `Map<"${tx}_${ty}", { quadMask: number, depthPx: number }>` for a tileset `ts`
     * so `exportPreExpandedTMJ` (`16x16` sub-quadrant tilesets) tags ONLY grass-occupied `16x16` quadrants
     * (`qBit = 1 << (dy * 2 + dx)`, `TL=1, TR=2, BL=4, BR=8`) and NEVER bleeds `isBush: true` onto dirt corners (`RT-03`)!
     */
    function buildTilesetSubQuadrantGrassMaskMap(ts, stateOverride = null) {
        const st = stateOverride || getState();
        const result = new Map();
        if (!ts || !st) return result;

        const tileH = ts.tileheight || st.TILE_SIZE || 32;
        const matByNameLower = new Map();
        if (Array.isArray(st.materials)) {
            for (let i = 0; i < st.materials.length; i++) {
                const m = st.materials[i];
                if (m && m.name) matByNameLower.set(String(m.name).trim().toLowerCase(), m);
            }
        }

        const autotiles = Array.isArray(st.autotiles) ? st.autotiles : [];
        for (let i = 0; i < autotiles.length; i++) {
            const at = autotiles[i];
            if (!at || at.tilesetId !== ts.id || !at.mapping) continue;
            if (at.mode !== 'dualgrid' && at.mode !== 'overlay_dualgrid') continue;

            const mat1 = at.mat1Name ? matByNameLower.get(String(at.mat1Name).trim().toLowerCase()) : null;
            const mat2 = at.mat2Name ? matByNameLower.get(String(at.mat2Name).trim().toLowerCase()) : null;
            const cfg1 = resolveMaterialHighGrassConfig(mat1, tileH);
            const cfg2 = resolveMaterialHighGrassConfig(mat2, tileH);
            if (!cfg1.isBush && !cfg2.isBush) continue;

            for (let bitmask = 0; bitmask <= 15; bitmask++) {
                const slotKey = 'grid_' + bitmask;
                const raw = at.mapping[slotKey];
                if (!raw) continue;
                let quadMask = 0;
                if (cfg2.isBush) quadMask |= (bitmask & 0x0F);
                if (cfg1.isBush && at.mode !== 'overlay_dualgrid') quadMask |= ((~bitmask) & 0x0F);

                const depthPx = cfg2.isBush ? cfg2.bushDepthPx : cfg1.bushDepthPx;
                const entries = Array.isArray(raw) ? raw : [raw];
                for (let ei = 0; ei < entries.length; ei++) {
                    const e = entries[ei];
                    if (e && typeof e.tx === 'number' && typeof e.ty === 'number') {
                        const coordKey = `${e.tx}_${e.ty}`;
                        // If grid_0 is shared with non-bush base ground on an overlay_dualgrid, quadMask === 0 cleanly suppresses all 4 sub-quads!
                        const prev = result.get(coordKey);
                        result.set(coordKey, {
                            quadMask: prev ? (prev.quadMask | quadMask) : quadMask,
                            depthPx
                        });
                    }
                }
            }
        }
        return result;
    }

    // =========================================================================
    // SECTION 5: TOP-DOWN 16x16 SUB-GRID COMPILER & CACHED ACCESSOR
    // =========================================================================

    let _cachedCompileKey = '';
    let _cachedCompiledGrid = null;

    function fnvMixInt(hash, val) {
        return Math.imul((hash ^ (val | 0)) >>> 0, 16777619) >>> 0;
    }

    function fnvMixStr(hash, str) {
        const s = String(str || '');
        let h = hash >>> 0;
        for (let i = 0; i < s.length; i++) {
            h = Math.imul((h ^ s.charCodeAt(i)) >>> 0, 16777619) >>> 0;
        }
        return h;
    }

    function computeStateCompileSignature(st) {
        if (!st) return 'empty';
        const layers = Array.isArray(st.mapLayers) ? st.mapLayers : [];
        let layerOrderHash = 2166136261 >>> 0;
        let objGeometryHash = 2166136261 >>> 0;
        let objCount = 0;
        for (let i = 0; i < layers.length; i++) {
            const l = layers[i];
            if (!l) continue;
            layerOrderHash = fnvMixStr(layerOrderHash, l.id || l.name || i);
            layerOrderHash = fnvMixInt(layerOrderHash, l.visible !== false ? 1 : 0);
            if (l.type === 'objectgroup' && Array.isArray(l.objects)) {
                objCount += l.objects.length;
                for (let oi = 0; oi < l.objects.length; oi++) {
                    const o = l.objects[oi];
                    if (!o) continue;
                    objGeometryHash = fnvMixInt(objGeometryHash, Number(o.id) || oi);
                    objGeometryHash = fnvMixInt(objGeometryHash, o.visible !== false ? 1 : 0);
                    objGeometryHash = fnvMixInt(objGeometryHash, Math.round(Number(o.x) || 0));
                    objGeometryHash = fnvMixInt(objGeometryHash, Math.round(Number(o.y) || 0));
                    objGeometryHash = fnvMixInt(objGeometryHash, Math.round(Number(o.width) || 0));
                    objGeometryHash = fnvMixInt(objGeometryHash, Math.round(Number(o.height) || 0));
                    objGeometryHash = fnvMixInt(objGeometryHash, Number(o.gid) || 0);
                    objGeometryHash = fnvMixStr(objGeometryHash, o.alignment || '');
                    const cBush = o.custom && typeof o.custom.isBush === 'boolean' ? (o.custom.isBush ? 2 : 1) : (typeof o.isBush === 'boolean' ? (o.isBush ? 2 : 1) : 0);
                    const cDepth = (o.custom && Number(o.custom.bushDepthPx)) || Number(o.bushDepthPx) || 0;
                    objGeometryHash = fnvMixInt(objGeometryHash, cBush);
                    objGeometryHash = fnvMixInt(objGeometryHash, cDepth);
                }
            }
        }
        let matConfigHash = 2166136261 >>> 0;
        if (Array.isArray(st.materials)) {
            for (let mi = 0; mi < st.materials.length; mi++) {
                const m = st.materials[mi];
                if (!m) continue;
                matConfigHash = fnvMixInt(matConfigHash, typeof m.isBush === 'boolean' ? (m.isBush ? 2 : 1) : 0);
                matConfigHash = fnvMixInt(matConfigHash, Number(m.bushDepthPx) || 0);
                matConfigHash = fnvMixInt(matConfigHash, Number(m.canopyHeightPx) || 0);
                matConfigHash = fnvMixInt(matConfigHash, Array.isArray(m.scatterClumps) ? m.scatterClumps.length : 0);
            }
        }
        return [
            st.mapWidth || 0,
            st.mapHeight || 0,
            st.TILE_SIZE || 32,
            st.cliffBrushHeight || 2,
            st.terrainVerticesRevision || 0,
            st.elevationVerticesRevision || 0,
            st.wallpapersRevision || 0,
            st.structureRevision || 0,
            st.highGrassRevision || 0,
            layers.length,
            layerOrderHash,
            objCount,
            objGeometryHash,
            matConfigHash
        ].join(':');
    }

    /**
     * Returns the memoized `compileMapHighGrass16()` buffer when revision counters have not changed.
     */
    function getCachedMapHighGrass16(options = {}) {
        const st = options.stateOverride || getState();
        if (!options.stateOverride && st) {
            const sig = computeStateCompileSignature(st);
            if (_cachedCompiledGrid && _cachedCompileKey === sig) {
                return _cachedCompiledGrid;
            }
            const compiled = compileMapHighGrass16(options);
            _cachedCompileKey = sig;
            _cachedCompiledGrid = compiled;
            return compiled;
        }
        return compileMapHighGrass16(options);
    }

    /**
     * Compiles the full `(2 * mapWidth) x (2 * mapHeight)` `16x16` sub-grid High Grass buffer across all visible layers.
     *
     * Key Architectural Guarantees:
     *  - Exact `16x16` Dual-Grid vertex lookup (`terrainVertices[r + dy][c + dx]` -> zero dirt-border bleed).
     *  - Topmost surface replacement (`RT-06`): painting a non-bush road, rug, or bridge on an upper layer at the
     *    same elevation tier `Z` cancels lower-layer High Grass at tier `Z`.
     *  - 2.5D Cliff Overhang separation (`RT-05`): independently tracks `upperDepthPx` (plateau top `upperZ`) and
     *    `lowerDepthPx` (lowland pocket `lowerZ` behind a cliff overhang).
     *  - Manual `passabilityGrid[r][c] === 2` (`Solid X`) clears High Grass on blocked cells.
     */
    function compileMapHighGrass16(options = {}) {
        const st = options.stateOverride || getState();
        const mapW = Math.max(1, (st && st.mapWidth) || 30);
        const mapH = Math.max(1, (st && st.mapHeight) || 20);
        const tileSize = Math.max(16, (st && st.TILE_SIZE) || 32);
        const subTileSize = Math.max(8, Math.floor(tileSize / 2));
        const subW = mapW * 2;
        const subH = mapH * 2;
        const total = subW * subH;

        if (!st || !Array.isArray(st.mapLayers)) {
            return {
                width: subW,
                height: subH,
                subTileSize,
                depthScale: 1,
                hasAnyHighGrass: false,
                data: new Uint16Array(total)
            };
        }

        const navComp = root.TileWeaver.cliffNavCompiler;
        const cliffElev = root.TileWeaver.cliffElevation;
        const NAV = (root.TileWeaver.constants && root.TileWeaver.constants.NAV16_SCHEMA) || {
            UPPER_Z_MASK: 0x000F,
            LOWER_Z_SHIFT: 4,
            LOWER_Z_MASK: 0x00F0,
            UPPER_BLOCKED_BIT: 1 << 8,
            LOWER_BLOCKED_BIT: 1 << 9
        };

        // Pre-compile final elevation tiers (`upperZ` / `lowerZ`) per sub-cell when elevation exists
        const anyLayerHasElev = Boolean(
            cliffElev &&
            typeof cliffElev.layerHasElevationData === 'function' &&
            st.mapLayers.some(l => l && l.visible !== false && cliffElev.layerHasElevationData(l))
        );
        const compiledNav = (anyLayerHasElev && navComp && typeof navComp.compileMapCliffNav16 === 'function')
            ? (options.compiledNav16 || navComp.compileMapCliffNav16({ stateOverride: st }))
            : null;

        const finalUpperZ = new Uint8Array(total);
        const finalLowerZ = new Uint8Array(total);
        if (compiledNav && compiledNav.data && compiledNav.data.length === total) {
            for (let idx = 0; idx < total; idx++) {
                const nw = compiledNav.data[idx];
                finalUpperZ[idx] = nw & NAV.UPPER_Z_MASK;
                finalLowerZ[idx] = (nw & NAV.LOWER_Z_MASK) >>> NAV.LOWER_Z_SHIFT;
            }
        }

        const upperDepthArr = new Uint8Array(total);
        const lowerDepthArr = new Uint8Array(total);
        const upperCutoutArr = new Uint8Array(total);
        const lowerCutoutArr = new Uint8Array(total);

        const tsById = new Map();
        if (Array.isArray(st.tilesets)) {
            for (let i = 0; i < st.tilesets.length; i++) {
                const t = st.tilesets[i];
                if (t && t.id) tsById.set(t.id, t);
            }
        }
        const defaultTs = (st.tilesets && st.tilesets[0]) || null;

        const atById = new Map();
        if (Array.isArray(st.autotiles)) {
            for (let i = 0; i < st.autotiles.length; i++) {
                const a = st.autotiles[i];
                if (a && a.id) atById.set(a.id, a);
            }
        }

        const fcs = root.TileWeaver.foliageClumpScatter;
        const matByVertexVal = new Map();
        const matCutoutByVertexVal = new Map();
        if (Array.isArray(st.materials)) {
            for (let i = 0; i < st.materials.length; i++) {
                const m = st.materials[i];
                if (!m || typeof m.vertexVal !== 'number') continue;
                matByVertexVal.set(m.vertexVal, m);

                const mCfg = resolveMaterialHighGrassConfig(m, tileSize, st.tilesets);
                if (mCfg.isBush) {
                    let isCutout = false;
                    // WHY (`RT2-01` / Option #2): When a material scatters real transparent-cutout tall foliage clumps,
                    // mark its sub-cells `isCutout = true` (`Mode A`) so 100% opaque `32x32` root-turf bases NEVER spawn
                    // a redundant `16px` procedural ankle blade-crown on top of `104px` scattered clumps!
                    if (fcs && typeof fcs.materialHasScatterClumps === 'function' && fcs.materialHasScatterClumps(m)) {
                        isCutout = true;
                    } else {
                        const linkedAtId = Array.isArray(m.autotileIds) && m.autotileIds.length > 0 ? m.autotileIds[0] : null;
                        const linkedAt = linkedAtId ? atById.get(linkedAtId) : null;
                        if (linkedAt && !m.isStandalone) {
                            const isMat1 = linkedAt.mat1Name && String(linkedAt.mat1Name).trim().toLowerCase() === String(m.name || '').trim().toLowerCase();
                            isCutout = classifyAutotileCanopyCutout(linkedAt, isMat1, tsById, tileSize);
                        } else {
                            const mts = (m.tilesetId && tsById.get(m.tilesetId)) || defaultTs;
                            isCutout = classifyTileCanopyCutout(mts, m.tx || 0, m.ty || 0, tileSize, tileSize);
                        }
                    }
                    matCutoutByVertexVal.set(m.vertexVal, isCutout ? 1 : 0);
                }
            }
        }

        const unitH = Math.max(1, Math.min(8, st.cliffBrushHeight || 2));
        const curLayerElevZ = new Uint8Array(total);

        const writeSurfaceAtTier = (idx, surfaceTierZ, isBush, depthPx, isCutout) => {
            const upZ = finalUpperZ[idx];
            const lowZ = finalLowerZ[idx];
            if (upZ === lowZ) {
                if (surfaceTierZ === upZ) {
                    if (isBush) {
                        upperDepthArr[idx] = depthPx;
                        lowerDepthArr[idx] = depthPx;
                        upperCutoutArr[idx] = isCutout ? 1 : 0;
                        lowerCutoutArr[idx] = isCutout ? 1 : 0;
                    } else {
                        upperDepthArr[idx] = 0;
                        lowerDepthArr[idx] = 0;
                        upperCutoutArr[idx] = 0;
                        lowerCutoutArr[idx] = 0;
                    }
                }
            } else {
                // Walk-behind cliff overhang pocket (`upZ > lowZ`): keep plateau top (`upZ`) and pocket floor (`lowZ`) distinct!
                if (surfaceTierZ === upZ) {
                    upperDepthArr[idx] = isBush ? depthPx : 0;
                    upperCutoutArr[idx] = (isBush && isCutout) ? 1 : 0;
                } else if (surfaceTierZ === lowZ) {
                    lowerDepthArr[idx] = isBush ? depthPx : 0;
                    lowerCutoutArr[idx] = (isBush && isCutout) ? 1 : 0;
                }
            }
        };

        // Pass 1: Composite visible `tilelayer`s bottom-to-top (`l = 0 .. N - 1`)
        for (let lIdx = 0; lIdx < st.mapLayers.length; lIdx++) {
            const layer = st.mapLayers[lIdx];
            if (!layer || layer.visible === false) continue;

            if (layer.type === 'objectgroup') {
                // Placed Scene Objects with `isBush === true` stamp High Grass onto their wading foot sub-cells!
                if (Array.isArray(layer.objects)) {
                    for (let oi = 0; oi < layer.objects.length; oi++) {
                        const obj = layer.objects[oi];
                        if (!obj || obj.visible === false) continue;
                        const oCfg = resolveObjectHighGrassConfig(obj, st.tilesets, tileSize);
                        if (!oCfg.isBush) continue;

                        const bounds = computeObjectVisualFootBounds(obj, st.tilesets, tileSize);
                        const leftX = bounds.leftX;
                        const bottomY = bounds.bottomY;
                        const objW = bounds.width;

                        const objZ = (compiledNav && navComp && typeof navComp.resolveInferredObjectElevationZ === 'function')
                            ? navComp.resolveInferredObjectElevationZ(compiledNav, obj)
                            : 0;
                        const minSx = Math.max(0, Math.floor((leftX + 2) / subTileSize));
                        const maxSx = Math.min(subW - 1, Math.floor((leftX + objW - 2) / subTileSize));
                        const minSy = Math.max(0, Math.floor((bottomY - oCfg.bushDepthPx) / subTileSize));
                        const maxSy = Math.min(subH - 1, Math.floor((bottomY - 1) / subTileSize));
                        for (let sy = minSy; sy <= maxSy; sy++) {
                            for (let sx = minSx; sx <= maxSx; sx++) {
                                // Object props are naturally cutout sprites drawn on objectgroup
                                writeSurfaceAtTier(sy * subW + sx, objZ, true, oCfg.bushDepthPx, true);
                            }
                        }
                    }
                }
                continue;
            }

            const hostsGround = cliffElev && typeof cliffElev.layerHostsGroundTerrain === 'function'
                ? cliffElev.layerHostsGroundTerrain(layer)
                : Boolean(layer.isDualGrid);
            const hasElev = Boolean(anyLayerHasElev && cliffElev.layerHasElevationData(layer));
            const analysis = (hasElev && navComp)
                ? (typeof navComp.getCachedLayerCliffSubGrid === 'function'
                    ? navComp.getCachedLayerCliffSubGrid(layer, mapW, mapH, unitH)
                    : navComp.analyzeLayerCliffSubGrid(layer, mapW, mapH, unitH))
                : null;

            if (analysis) {
                for (let idx = 0; idx < total; idx++) {
                    if (analysis.activeMask[idx] && analysis.localPlateauZ[idx] > curLayerElevZ[idx]) {
                        curLayerElevZ[idx] = analysis.localPlateauZ[idx];
                    }
                }
            }

            const verts = layer.terrainVertices;

            for (let r = 0; r < mapH; r++) {
                const rowData = layer.data && layer.data[r];
                for (let c = 0; c < mapW; c++) {
                    const cell = rowData ? rowData[c] : null;
                    const cellAt = (cell && cell.autotileId) ? atById.get(cell.autotileId) : null;
                    const isDualCell = Boolean(
                        hostsGround && (
                            !cell ||
                            cell.isDualGridComposite ||
                            cell.isOverlayOnly ||
                            (cellAt && (cellAt.mode === 'dualgrid' || cellAt.mode === 'overlay_dualgrid'))
                        )
                    );

                    // 1. Evaluate Dual-Grid vertex sub-quadrants (`(dx, dy) -> terrainVertices[r + dy][c + dx]`)
                    if (isDualCell && Array.isArray(verts) && verts[r] && verts[r + 1]) {
                        const isOverlayModeAt = Boolean(cellAt && (cellAt.mode === 'overlay_dualgrid' || cellAt.isOverlayMode));
                        for (let dy = 0; dy <= 1; dy++) {
                            for (let dx = 0; dx <= 1; dx++) {
                                const vVal = verts[r + dy][c + dx] || 0;
                                // On upper layers (`lIdx > 0`), an unpainted `cell === null && vVal === 0` or transparent `overlay_dualgrid` `vVal === 0` corner is transparent air!
                                if (vVal === 0 && ((lIdx > 0 && !cell) || (lIdx > 0 && isOverlayModeAt))) {
                                    continue;
                                }
                                const idx = ((r << 1) + dy) * subW + ((c << 1) + dx);
                                const tierZ = analysis ? analysis.localPlateauZ[idx] : curLayerElevZ[idx];
                                const mat = matByVertexVal.get(vVal) || null;
                                if (!mat && lIdx > 0 && vVal === 0) continue;

                                const mCfg = resolveMaterialHighGrassConfig(mat, tileSize, st.tilesets);
                                // Also honor per-tile `isBush` if artist checked `Is High Grass` on the material's anchor tile directly in Right Inspector!
                                let isBush = mCfg.isBush;
                                let depthPx = mCfg.bushDepthPx;
                                let isCutout = Boolean(matCutoutByVertexVal.get(vVal));

                                if (!isBush && mat) {
                                    const mts = (mat.tilesetId && tsById.get(mat.tilesetId)) || defaultTs;
                                    const tCfg = resolveTileHighGrassConfig(mts, mat.tx || 0, mat.ty || 0, mat, tileSize);
                                    if (tCfg.isBush) {
                                        isBush = true;
                                        depthPx = tCfg.bushDepthPx;
                                        isCutout = classifyTileCanopyCutout(mts, mat.tx || 0, mat.ty || 0, tileSize, tileSize);
                                    }
                                } else if (!isBush && cell && !cell.isOverlayOnly && vVal === 0 && lIdx === 0) {
                                    const cts = (cell.tilesetId && tsById.get(cell.tilesetId)) || defaultTs;
                                    const tCfg = resolveTileHighGrassConfig(cts, cell.tx || 0, cell.ty || 0, null, tileSize);
                                    if (tCfg.isBush) {
                                        isBush = true;
                                        depthPx = tCfg.bushDepthPx;
                                        isCutout = classifyTileCanopyCutout(cts, cell.tx || 0, cell.ty || 0, tileSize, tileSize);
                                    }
                                }

                                writeSurfaceAtTier(idx, tierZ, isBush, depthPx, isCutout);
                            }
                        }
                    } else if (cell && !cell.isOverlayOnly) {
                        // 2. Evaluate Static Tile or Single-Material Autotile (`9slice`, `47tile`, `16tile`, `25tile`)
                        if (cellAt && (cellAt.isCliff || cellAt.mode === 'cliff_6x5' || cellAt.isWallpaper || cellAt.mode === 'wallpaper')) {
                            // Structural cliff/wallpaper faces are handled via elevation/passability, not ground grass
                        } else {
                            const ts = (cell.tilesetId && tsById.get(cell.tilesetId)) || defaultTs;
                            if (ts && ts.isCollection && Array.isArray(ts.images) && cell.imageId) {
                                const imgObj = ts.images.find(im => im && im.id === cell.imageId);
                                const cCfg = resolveCollectionTemplateHighGrassConfig(imgObj, ts, tileSize);
                                for (let dy = 0; dy <= 1; dy++) {
                                    for (let dx = 0; dx <= 1; dx++) {
                                        const idx = ((r << 1) + dy) * subW + ((c << 1) + dx);
                                        const tierZ = analysis ? analysis.localPlateauZ[idx] : curLayerElevZ[idx];
                                        if (cCfg.isBush) {
                                            writeSurfaceAtTier(idx, tierZ, true, cCfg.bushDepthPx, true);
                                        }
                                    }
                                }
                            } else if (ts) {
                                let linkedMat = null;
                                if (cellAt && Array.isArray(st.materials)) {
                                    linkedMat = st.materials.find(m => m && Array.isArray(m.autotileIds) && m.autotileIds.includes(cellAt.id)) || null;
                                }
                                const tCfg = resolveTileHighGrassConfig(ts, cell.tx || 0, cell.ty || 0, linkedMat, tileSize);
                                const tp = ts.tileProperties && (ts.tileProperties[`${cell.tx || 0}_${cell.ty || 0}`] || ts.tileProperties[`tile_${cell.tx || 0}_${cell.ty || 0}`]);
                                const isOverhangTile = Boolean(tp && tp.passable === 'overhang');

                                const matOwnsClumps = Boolean(linkedMat && fcs && typeof fcs.materialHasScatterClumps === 'function' && fcs.materialHasScatterClumps(linkedMat));
                                const isCutout = tCfg.isBush
                                    ? (matOwnsClumps
                                        ? true
                                        : (cellAt
                                            ? classifyAutotileCanopyCutout(cellAt, true, tsById, tileSize)
                                            : classifyTileCanopyCutout(ts, cell.tx || 0, cell.ty || 0, ts.tilewidth || tileSize, ts.tileheight || tileSize)))
                                    : false;

                                for (let dy = 0; dy <= 1; dy++) {
                                    for (let dx = 0; dx <= 1; dx++) {
                                        const xform = mapSubQuadrantForTransform(dx, dy, cell.flipH, cell.flipV, cell.rotation);
                                        const idx = ((r << 1) + dy) * subW + ((c << 1) + dx);
                                        const tierZ = analysis ? analysis.localPlateauZ[idx] : curLayerElevZ[idx];
                                        if (tCfg.isBush) {
                                            if (!xform.suppressWading) {
                                                writeSurfaceAtTier(idx, tierZ, true, tCfg.bushDepthPx, isCutout);
                                            }
                                        } else if (!isOverhangTile && !cell.isPortalMaskedWall) {
                                            // Non-bush road, floor, stone path, or wall tile replaces lower grass at same Z!
                                            writeSurfaceAtTier(idx, tierZ, false, 0, false);
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // 3. Evaluate Non-Structural Surface Overlays in `cell.overlays[]` (e.g. `overlay_dualgrid` foliage or road overlays)
                    if (cell && Array.isArray(cell.overlays) && cell.overlays.length > 0) {
                        for (let oi = 0; oi < cell.overlays.length; oi++) {
                            const ov = cell.overlays[oi];
                            if (!ov || ov.cliffPass || ov.isWallpaperOverlay || ov.isPortalOverlay || ov.isShadowOverlay || ov.isTransitionOverlay) {
                                continue;
                            }
                            const ovAt = ov.autotileId ? atById.get(ov.autotileId) : null;
                            if (ovAt && (ovAt.mode === 'dualgrid' || ovAt.mode === 'overlay_dualgrid')) {
                                // Already resolved with 16x16 vertex precision in Step 1 above!
                                continue;
                            }
                            const ovTs = (ov.tilesetId && tsById.get(ov.tilesetId)) || defaultTs;
                            if (!ovTs) continue;
                            const ovCfg = resolveTileHighGrassConfig(ovTs, ov.tx || 0, ov.ty || 0, null, tileSize);
                            const ovCutout = ovCfg.isBush
                                ? classifyTileCanopyCutout(ovTs, ov.tx || 0, ov.ty || 0, ovTs.tilewidth || tileSize, ovTs.tileheight || tileSize)
                                : false;
                            for (let dy = 0; dy <= 1; dy++) {
                                for (let dx = 0; dx <= 1; dx++) {
                                    if (ov.halfCrop === 'left' && dx === 1) continue;
                                    if (ov.halfCrop === 'right' && dx === 0) continue;
                                    if (Array.isArray(ov.subQuads) && ov.subQuads.length === 4 && !ov.subQuads[dy * 2 + dx]) continue;
                                    const xform = mapSubQuadrantForTransform(dx, dy, ov.flipH, ov.flipV, ov.rotation);
                                    const idx = ((r << 1) + dy) * subW + ((c << 1) + dx);
                                    const tierZ = analysis ? analysis.localPlateauZ[idx] : curLayerElevZ[idx];
                                    if (ovCfg.isBush && !xform.suppressWading) {
                                        writeSurfaceAtTier(idx, tierZ, true, ovCfg.bushDepthPx, ovCutout);
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Stair treads & solid cliff rock walls clear High Grass on carved staircase corridors / rock faces
            if (analysis) {
                for (let idx = 0; idx < total; idx++) {
                    if (analysis.stairTreadMask[idx]) {
                        upperDepthArr[idx] = 0;
                        lowerDepthArr[idx] = 0;
                    } else if (analysis.wallRockMask[idx] && analysis.pocketUpperZ[idx] === 0) {
                        upperDepthArr[idx] = 0;
                        lowerDepthArr[idx] = 0;
                    }
                }
            }
        }

        // Pass 2: Manual `state.passabilityGrid[r][c] === 2` (`Solid X`) always suppresses wading on blocked cells
        if (Array.isArray(st.passabilityGrid)) {
            for (let r = 0; r < mapH && r < st.passabilityGrid.length; r++) {
                const pRow = st.passabilityGrid[r];
                if (!Array.isArray(pRow)) continue;
                for (let c = 0; c < mapW && c < pRow.length; c++) {
                    if ((pRow[c] | 0) === 2) {
                        for (let dy = 0; dy <= 1; dy++) {
                            for (let dx = 0; dx <= 1; dx++) {
                                const idx = ((r << 1) + dy) * subW + ((c << 1) + dx);
                                upperDepthArr[idx] = 0;
                                lowerDepthArr[idx] = 0;
                            }
                        }
                    }
                }
            }
        }

        // Auto-select `depthScale` (`1` for `<=63px`, `2` for `64..126px`, `4` for `127..252px`) so `twHighGrass16`
        // keeps its 16-bit 5-key word format (`0` extra bytes per sub-cell, `RT2-14`) while supporting `0..252px` canopies!
        let maxRecordedDepthPx = 0;
        for (let idx = 0; idx < total; idx++) {
            if (upperDepthArr[idx] > maxRecordedDepthPx) maxRecordedDepthPx = upperDepthArr[idx];
            if (lowerDepthArr[idx] > maxRecordedDepthPx) maxRecordedDepthPx = lowerDepthArr[idx];
        }
        const depthScale = maxRecordedDepthPx <= 63 ? 1 : (maxRecordedDepthPx <= 126 ? 2 : 4);

        const out = new Uint16Array(total);
        let hasAnyHighGrass = false;
        for (let idx = 0; idx < total; idx++) {
            const upD = upperDepthArr[idx];
            const lowD = lowerDepthArr[idx];
            if (upD > 0 || lowD > 0) {
                hasAnyHighGrass = true;
                const packedUp = upD > 0 ? Math.max(1, Math.min(63, Math.round(upD / depthScale))) : 0;
                const packedLow = lowD > 0 ? Math.max(1, Math.min(63, Math.round(lowD / depthScale))) : 0;
                out[idx] = packHighGrass16Word(packedUp, packedLow, upperCutoutArr[idx], lowerCutoutArr[idx], 0);
            }
        }

        return {
            width: subW,
            height: subH,
            subTileSize,
            depthScale,
            hasAnyHighGrass,
            data: out
        };
    }

    // =========================================================================
    // SECTION 6: RLE16 CODEC & O(1) ENTITY WADING EVALUATOR
    // =========================================================================

    /**
     * Compresses a compiled High Grass buffer into `{ version: 1, width, height, subTileSize, depthScale?, encoding: 'rle16', runs }`.
     */
    function encodeHighGrass16RLE(gridOrArr, width, height, subTileSize = 16) {
        const arr = (gridOrArr && gridOrArr.data) ? gridOrArr.data : gridOrArr;
        const w = (gridOrArr && gridOrArr.width) || width || 0;
        const h = (gridOrArr && gridOrArr.height) || height || 0;
        const stSize = (gridOrArr && gridOrArr.subTileSize) || subTileSize || 16;
        const rawScale = (gridOrArr && gridOrArr.depthScale) || 1;
        const depthScale = (rawScale === 2 || rawScale === 4) ? rawScale : 1;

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

        const payload = {
            version: 1,
            width: w,
            height: h,
            subTileSize: stSize,
            encoding: 'rle16',
            runs
        };
        if (depthScale > 1) {
            payload.depthScale = depthScale;
        }
        return payload;
    }

    /**
     * Decodes a `twHighGrass16` RLE16 payload, `.tmj` map object, or JSON string into `{ width, height, subTileSize, depthScale, data: Uint16Array }`.
     */
    function decodeHighGrass16RLE(mapOrPayload) {
        if (!mapOrPayload) return null;
        if (typeof mapOrPayload === 'object' && mapOrPayload.data instanceof Uint16Array &&
            typeof mapOrPayload.width === 'number' && typeof mapOrPayload.height === 'number') {
            if (!mapOrPayload.depthScale) mapOrPayload.depthScale = 1;
            return mapOrPayload;
        }
        let obj = mapOrPayload;
        if (typeof obj === 'string') {
            try { obj = JSON.parse(obj); } catch (_) { return null; }
        }
        if (obj && typeof obj === 'object' && !Array.isArray(obj.runs)) {
            if (obj.twHighGrass16) {
                obj = typeof obj.twHighGrass16 === 'string' ? JSON.parse(obj.twHighGrass16) : obj.twHighGrass16;
            } else if (Array.isArray(obj.properties)) {
                const p = obj.properties.find(x => x && x.name === 'twHighGrass16' && x.value);
                if (!p) return null;
                obj = typeof p.value === 'string' ? JSON.parse(p.value) : p.value;
            } else if (obj.properties && obj.properties.twHighGrass16) {
                const rawP = obj.properties.twHighGrass16;
                obj = typeof rawP === 'string' ? JSON.parse(rawP) : rawP;
            } else {
                return null;
            }
        }
        if (!obj || typeof obj.width !== 'number' || typeof obj.height !== 'number') return null;

        const depthScale = (obj.depthScale === 2 || obj.depthScale === 4) ? obj.depthScale : 1;
        const total = Math.max(0, (obj.width | 0) * (obj.height | 0));
        const data = new Uint16Array(total);
        const runs = Array.isArray(obj.runs) ? obj.runs : [];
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
            width: obj.width | 0,
            height: obj.height | 0,
            subTileSize: obj.subTileSize || 16,
            depthScale,
            hasAnyHighGrass,
            data
        };
    }

    /**
     * Evaluates continuous `O(1)` entity wading state at foot position `(xFeet, yFeet)` and elevation `entityZ`,
     * including a smooth `4px` sub-cell entry ramp (`RT-14`), `<= 48%` entity height clamp (`RT-04`),
     * and automatic airborne ledge-hop / stair suppression (`RT-13`).
     *
     * @param {{ width: number, height: number, subTileSize: number, data: Uint16Array }|null} hgGrid
     * @param {number} xFeet - Entity center-foot X in world pixels
     * @param {number} yFeet - Entity bottom-foot Y in world pixels
     * @param {Object} [opts]
     * @param {number} [opts.entityZ=0] - Entity logical elevation tier Z
     * @param {number} [opts.spriteWidth=32]
     * @param {number} [opts.spriteHeight=32]
     * @param {number} [opts.arcOffsetY=0] - Ledge hop vertical arc offset (`< -2` suppresses wading mid-air)
     * @param {boolean} [opts.isOnStairs=false]
     * @param {Object|null} [opts.nav=null] - Optional `twCliffNav16` buffer for exact `upperZ` vs `lowerZ` pocket selection
     * @returns {{ inHighGrass: boolean, rawDepthPx: number, depthPx: number, isCutout: boolean, subX: number, subY: number }}
     */
    function resolveEntityWadingState(hgGrid, xFeet, yFeet, opts = {}) {
        const empty = { inHighGrass: false, rawDepthPx: 0, depthPx: 0, isCutout: false, subX: -1, subY: -1 };
        if (!hgGrid || !hgGrid.data || hgGrid.width <= 0 || hgGrid.height <= 0) return empty;

        if (opts.isOnStairs || (typeof opts.arcOffsetY === 'number' && opts.arcOffsetY < -2)) {
            return empty;
        }

        const S = getSchema();
        const stSize = Math.max(1, hgGrid.subTileSize || 16);
        const footY = Number(yFeet) - 1; // Sample 1px inside foot contact baseline
        const footX = Number(xFeet) || 0;
        if (footX < 0 || footY < 0 || footX >= hgGrid.width * stSize || footY >= hgGrid.height * stSize) {
            return empty;
        }

        const sx = Math.max(0, Math.min(hgGrid.width - 1, Math.floor(footX / stSize)));
        const sy = Math.max(0, Math.min(hgGrid.height - 1, Math.floor(footY / stSize)));
        const entityZ = Math.max(0, (opts.entityZ | 0));
        const nav = opts.nav || null;

        const dScale = Math.max(1, hgGrid.depthScale | 0);
        const readSubCellAtZ = (cx, cy) => {
            if (cx < 0 || cy < 0 || cx >= hgGrid.width || cy >= hgGrid.height) return { depth: 0, cutout: false };
            const idx = cy * hgGrid.width + cx;
            const w = hgGrid.data[idx];
            if (!w) return { depth: 0, cutout: false };

            const upD = (w & S.UPPER_DEPTH_MASK) * dScale;
            const lowD = ((w & S.LOWER_DEPTH_MASK) >>> S.LOWER_DEPTH_SHIFT) * dScale;
            const upCut = Boolean(w & S.UPPER_CUTOUT_BIT);
            const lowCut = Boolean(w & S.LOWER_CUTOUT_BIT);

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

        // Sample center foot + left/right ankle offsets (`±4px`) so straddling a sub-cell seam feels continuous
        const ankleHalf = Math.min(5, Math.max(2, ((opts.spriteWidth || 32) * 0.16)));
        const cSample = readSubCellAtZ(sx, sy);
        const lSample = readSubCellAtZ(Math.floor((footX - ankleHalf) / stSize), sy);
        const rSample = readSubCellAtZ(Math.floor((footX + ankleHalf) / stSize), sy);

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

        // Smooth 4px boundary entry feathering (`RT-14`) when stepping across a non-grass -> grass sub-cell edge
        let rampedDepth = best.depth;
        if (cSample.depth > 0) {
            const localX = footX - sx * stSize;
            const localY = footY - sy * stSize;
            const rampPx = 4;
            let edgeFactor = 1.0;
            if (localX < rampPx && readSubCellAtZ(sx - 1, sy).depth === 0) {
                edgeFactor = Math.min(edgeFactor, (localX + 1) / (rampPx + 1));
            }
            if (stSize - localX < rampPx && readSubCellAtZ(sx + 1, sy).depth === 0) {
                edgeFactor = Math.min(edgeFactor, (stSize - localX + 1) / (rampPx + 1));
            }
            if (localY < rampPx && readSubCellAtZ(sx, sy - 1).depth === 0) {
                edgeFactor = Math.min(edgeFactor, (localY + 1) / (rampPx + 1));
            }
            if (stSize - localY < rampPx && readSubCellAtZ(sx, sy + 1).depth === 0) {
                edgeFactor = Math.min(edgeFactor, (stSize - localY + 1) / (rampPx + 1));
            }
            rampedDepth = Math.max(2, Math.round(best.depth * (0.45 + 0.55 * edgeFactor)));
        }

        // Clamp effective occlusion to <= 48% of entity height so short critters never drown completely (`RT-04`)
        const spriteH = Math.max(8, Number(opts.spriteHeight) || 32);
        const maxAllowed = Math.max(2, Math.floor(spriteH * S.MAX_ENTITY_WADE_RATIO));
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
     * 100% DOM-free authoritative foliage cover & stealth evaluator (`RT2-10`):
     * Scans `0..7` `16px` sub-rows South (`yFeet <= subBotY <= yFeet + 128px`) at matching `entityZ`
     * to compute true visual cover height (`visualCoverPx`) and ratio (`coverRatio` in `[0..1]`) —
     * including when a `160px` player stands on bare dirt `1..3` sub-rows North behind a tall grass curtain!
     *
     * WHY SEPARATE FROM `resolveEntityWadingState` (`RT2-10` / `RT2-14`):
     * - `resolveEntityWadingState` enforces `MAX_ENTITY_WADE_RATIO = 0.48` so `16px` critters clamp to `<= 7px` (`Test 8.2`).
     * - `resolveFoliageCoverAt` measures true `0..100%` canopy occlusion for server stealth/aggro checks (`>= 0.50` half-body cover).
     */
    function resolveFoliageCoverAt(hgGrid, xFeet, yFeet, opts = {}) {
        const empty = { inFootGrass: false, footDepthPx: 0, visualCoverPx: 0, coverRatio: 0, subX: -1, subY: -1 };
        if (!hgGrid || !hgGrid.data || hgGrid.width <= 0 || hgGrid.height <= 0) return empty;
        if (opts.isOnStairs || (typeof opts.arcOffsetY === 'number' && opts.arcOffsetY < -2)) return empty;

        const S = getSchema();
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
            const upD = (w & S.UPPER_DEPTH_MASK) * dScale;
            const lowD = ((w & S.LOWER_DEPTH_MASK) >>> S.LOWER_DEPTH_SHIFT) * dScale;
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

    const highGrassEngineApi = {
        getSchema,
        computeDefaultBushDepthPx,
        clampBushDepthPx,
        packHighGrass16Word,
        unpackHighGrass16Word,
        invalidateHighGrassCaches,
        classifyTileCanopyCutout,
        classifyAutotileCanopyCutout,
        sampleOpaqueGrassPalette,
        resolveMaterialHighGrassConfig,
        resolveTileHighGrassConfig,
        resolveCollectionTemplateHighGrassConfig,
        resolveObjectSourceRef,
        resolveObjectInheritedHighGrassConfig,
        computeObjectVisualFootBounds,
        resolveObjectHighGrassConfig,
        mapSubQuadrantForTransform,
        buildTilesetSubQuadrantGrassMaskMap,
        compileMapHighGrass16,
        getCachedMapHighGrass16,
        encodeHighGrass16RLE,
        decodeHighGrass16RLE,
        resolveEntityWadingState,
        resolveFoliageCoverAt
    };

    root.TileWeaver.highGrassEngine = highGrassEngineApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = highGrassEngineApi;
    }
})();
