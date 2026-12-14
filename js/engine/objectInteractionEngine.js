/**
 * @fileoverview objectInteractionEngine.js - Pure Isomorphic Object Placement, Ghost Gate & Alpha Hit-Test Engine
 * @subsystem Object Layer & Entity Interaction Engine
 * @archetype Pure-IsomorphicStatePredicateAndSpatialHitTester
 * @frameBudget <= 0.001ms O(1) ghost/arming predicates; <= 0.02ms WeakMap-cached 1-bit Uint32Array alpha hit-testing
 * @coordinateSpace WorldMapPX (pixelX, pixelY) -> VisualCenter (cx, cy) -> InverseRotFlip -> LocalSpriteUV -> 1-Bit AlphaMask
 * @stateInvariants Single source of armed Collection truth is `Boolean(resolveArmedCollectionImage(ts))`; zero DOM mutations
 * @historyTracked Provides clean pre-commit mid-drag rollback (`abortActiveObjectDrag`) without polluting `historyStack`
 * @exportCompatibility Tiled TMJ 1.10+ unsigned 32-bit GID bitflags (`0x80000000` H, `0x40000000` V, `0x20000000` D) & Native JSON v3.3
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * ARCHITECTURAL INVARIANTS & DEVELOPER GUIDE
 * ==========================================
 *
 * 1. SEPARATION OF TOOL SELECTION vs. ARMED STAMP STATE (`RT-01`, `RT-06`):
 *    - `state.currentTool === 'objectPlace'` ("Tile Obj") represents the *tool mode*, NOT whether a ghost is on the cursor.
 *    - For a Collection-of-Images tileset (`ts.isCollection === true`), a ghost renders and clicks instantiate an object
 *      IF AND ONLY IF `ts.activeImageId` explicitly resolves to a valid entry in `ts.images` (NEVER falling back to `ts.images[0]`).
 *    - When `ts.activeImageId === null`, the Collection Dock is **Disarmed**: "Tile Obj" may remain selected while awaiting
 *      a dock pick, or the user may manipulate existing map objects in `objectSelect` / vector shape tools with zero ghost noise.
 *
 * 2. ZERO GHOST FALL-THROUGH INVARIANT (`RT-05`):
 *    - Whenever `Boolean(state.objectDragState)` is truthy (translating an object, resizing a handle, or drag-sizing a new
 *      `shapeRect` / `shapeEllipse` / `shapeText`), ALL hover ghosts are suppressed at the top of the preview pipeline.
 *    - Vector shape tools (`VECTOR_SHAPE_TOOLS`) NEVER fall through into the Collection/Grid tileset stamp ghost renderer.
 *
 * 3. WEAKMAP 1-BIT ALPHA OCCUPANCY HIT-TESTING (`RT-09`):
 *    - Calling `ctx.getImageData()` on every pointer move stalls the 60 FPS GPU pipeline (12-40ms readback sync).
 *    - Instead, each sprite frame `(imageRef, srcX, srcY, srcW, srcH)` is rasterized AT MOST ONCE onto a tiny shared
 *      `{ willReadFrequently: true }` probe canvas and packed into a 1-bit `Uint32Array` (`alpha >= 16` => bit 1).
 *    - A `64x96` tree consumes just `192` uint32 words (`768 bytes`), GC'd automatically via `WeakMap` when images unload.
 *    - DEFENSIVE FALLBACKS:
 *      (a) `file://` cross-origin tainted canvases catch `SecurityError` cleanly and fall back to AABB (`hasAnyOpaque: false`).
 *      (b) Unpainted headless mock canvases (`@napi-rs/canvas` `new Image(32, 32)` in unit tests where every pixel has `alpha === 0`)
 *          have `hasAnyOpaque === false` and fall back to AABB so automated tests never treat mock props as empty air!
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined'
        ? window
        : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    // =========================================================================
    // 1. FROZEN CANONICAL TOOL SETS & 32-BIT UNSIGNED GID BITFLAGS
    // =========================================================================

    /** All tools belonging to the 'Object' category tab in `tools.js` */
    const OBJECT_TAB_TOOLS = Object.freeze(new Set([
        'objectSelect',
        'objectPlace',
        'shapeRect',
        'shapeEllipse',
        'shapePoint',
        'shapePolyline',
        'shapePolygon',
        'shapeText'
    ]));

    /** Vector / geometric & text creation tools on Object Layers (never display tile/collection ghosts) */
    const VECTOR_SHAPE_TOOLS = Object.freeze(new Set([
        'shapeRect',
        'shapeEllipse',
        'shapePoint',
        'shapePolyline',
        'shapePolygon',
        'shapeText'
    ]));

    /** Tools permitted to display a standard Grid Tileset tile stamp preview on Tile Layers */
    const TILE_LAYER_STAMP_TOOLS = Object.freeze(new Set([
        'paint',
        'bucket',
        'line',
        'rect',
        'objectPlace'
    ]));

    /** Tiled TMJ 32-bit unsigned GID transformation bitflags */
    const GID_FLIP_H = 0x80000000;
    const GID_FLIP_V = 0x40000000;
    const GID_FLIP_D = 0x20000000;
    const GID_MASK   = 0x1FFFFFFF;

    /** Minimum alpha channel value `[0..255]` considered clickable opaque sprite matter (ignores transparent padding) */
    const ALPHA_HIT_THRESHOLD = 16;

    /**
     * WeakMap cache mapping live `HTMLImageElement` / Canvas objects to per-slice 1-bit occupancy masks:
     * `WeakMap<object, Map<string, { w: number, h: number, hasAnyOpaque: boolean, bits: Uint32Array|null }>>`
     */
    let alphaMaskCache = new WeakMap();

    /** Shared offscreen `{ willReadFrequently: true }` probe canvas used only once per uncached sprite slice */
    let sharedAlphaProbeCanvas = null;
    let sharedAlphaProbeCtx = null;

    // =========================================================================
    // 2. TOOL & STAMP ARMING PREDICATES (SINGLE SOURCE OF TRUTH)
    // =========================================================================

    /**
     * Returns true if `toolName` belongs to the Object tool tab (`Select`, `Tile Obj`, or any `shape*` tool).
     * @param {string} toolName
     * @returns {boolean}
     */
    function isObjectTabTool(toolName) {
        return OBJECT_TAB_TOOLS.has(toolName);
    }

    /**
     * Returns true if `toolName` is a non-tile vector shape or text label tool (`Rect`, `Ellipse`, `Point`, `Polyline`, `Polygon`, `Text`).
     * @param {string} toolName
     * @returns {boolean}
     */
    function isVectorShapeTool(toolName) {
        return VECTOR_SHAPE_TOOLS.has(toolName);
    }

    /**
     * Returns true when a Collection Tileset has an explicit, non-empty `activeImageId` assigned.
     * @param {Object|null} ts - Tileset descriptor from `state.tilesets`.
     * @returns {boolean}
     */
    function hasExplicitCollectionImageId(ts) {
        return Boolean(
            ts &&
            ts.isCollection &&
            ts.activeImageId !== null &&
            ts.activeImageId !== undefined &&
            ts.activeImageId !== ''
        );
    }

    /**
     * Strictly resolves the currently armed Collection image object matching `ts.activeImageId`.
     * INVARIANT (`RT-01` / `RT-03`): NEVER falls back to `ts.images[0]` when `ts.activeImageId` is `null` or unmatched!
     *
     * @param {Object|null} ts - Collection tileset object.
     * @returns {Object|null} Matching collection image entry or `null` when disarmed.
     */
    function resolveArmedCollectionImage(ts) {
        if (!hasExplicitCollectionImageId(ts) || !Array.isArray(ts.images) || ts.images.length === 0) {
            return null;
        }
        const targetStr = String(ts.activeImageId);
        for (let i = 0; i < ts.images.length; i++) {
            const img = ts.images[i];
            if (img && (img.id === ts.activeImageId || String(img.id) === targetStr)) {
                return img;
            }
        }
        return null;
    }

    /**
     * Evaluates whether an unplaced object stamp is actively armed on the user's cursor in `'objectPlace'` ("Tile Obj") mode.
     * - For Collection Tilesets: requires `currentTool === 'objectPlace'` AND a valid resolved `ts.activeImageId`.
     * - For Standard Grid Tilesets: requires `currentTool === 'objectPlace'` AND a loaded `ts.image`.
     *
     * @param {Object} state - Master reactive state object.
     * @returns {boolean}
     */
    function isObjectStampArmed(state) {
        if (!state || state.currentTool !== 'objectPlace') return false;
        const ts = Array.isArray(state.tilesets) ? state.tilesets[state.activeTilesetIndex] : null;
        if (!ts || ts.isMissing) return false;
        if (ts.isCollection) {
            const armedImg = resolveArmedCollectionImage(ts);
            return Boolean(armedImg && !armedImg.isMissing);
        }
        return Boolean(ts.image);
    }

    /**
     * Master 60 FPS hover-preview gate determining whether `rendering.drawMap()` should render a tileset/collection stamp ghost.
     * Enforces:
     * 1. Zero stamp ghosts during any active object/shape drag (`Boolean(state.objectDragState)`).
     * 2. Zero stamp ghosts on `objectSelect`, `picker`, or any `VECTOR_SHAPE_TOOLS` (`RT-05` fall-through fix).
     * 3. On Collection Tilesets: ONLY renders when `currentTool === 'objectPlace'` AND a dock card is explicitly armed.
     * 4. On Object Layers with a Standard Grid Tileset: ONLY renders when `currentTool === 'objectPlace'`.
     * 5. On Tile Layers with a Standard Grid Tileset: renders only for `TILE_LAYER_STAMP_TOOLS`.
     *
     * @param {Object} state - Master reactive state object.
     * @returns {boolean}
     */
    function shouldRenderStampGhost(state) {
        if (!state || state.objectDragState) return false;
        const tool = state.currentTool;
        if (tool === 'objectSelect' || tool === 'picker' || VECTOR_SHAPE_TOOLS.has(tool)) {
            return false;
        }
        const ts = Array.isArray(state.tilesets) ? state.tilesets[state.activeTilesetIndex] : null;
        if (!ts || ts.isMissing) return false;

        const activeLayer = Array.isArray(state.mapLayers) ? state.mapLayers[state.activeLayerIndex] : null;
        const isObjLayer = Boolean(activeLayer && activeLayer.type === 'objectgroup');

        if (ts.isCollection) {
            if (tool !== 'objectPlace') return false;
            const armedImg = resolveArmedCollectionImage(ts);
            return Boolean(armedImg && armedImg.image && armedImg.image.width > 0);
        }

        if (isObjLayer) {
            return tool === 'objectPlace' && Boolean(ts.image);
        }

        return TILE_LAYER_STAMP_TOOLS.has(tool) && Boolean(ts.image);
    }

    /**
     * Determines whether the 8 resize handles should be drawn and hit-tested for `obj`.
     * WHY (`RT-08`): `createObjectOnActiveLayer` keeps `state.selectedObjectId = newObj.id` for inspector & test contracts,
     * but showing/hit-testing 8 corner handles while an unplaced stamp ghost is still armed causes rapid adjacent clicks
     * to accidentally grab the previous prop's `br` resize handle instead of placing the next prop!
     *
     * @param {Object} state - Master reactive state object.
     * @param {Object} obj - Map object entity.
     * @returns {boolean}
     */
    function shouldRenderObjectResizeHandles(state, obj) {
        if (!state || !obj || state.selectedObjectId !== obj.id) return false;
        if (isObjectStampArmed(state) && !state.objectDragState) return false;
        return true;
    }

    // =========================================================================
    // 3. 32-BIT UNSIGNED GID TRANSFORMATION BITFLAG CODEC (`RT-12`)
    // =========================================================================

    /**
     * Normalizes an arbitrary degree angle into an integer in `[0, 359]`.
     * @param {number|string} deg
     * @returns {number}
     */
    function normalizeRotationDeg(deg) {
        const parsed = parseFloat(deg) || 0;
        return Math.round(((parsed % 360) + 360) % 360);
    }

    /**
     * Encodes `stampTransform` (`flipH`, `flipV`, `rotation`) onto an unsigned 32-bit Tiled GID and object rotation.
     * WHY (`RT-12`): Always uses `>>> 0` unsigned shift so setting bit 31 (`0x80000000`) never coerces to a negative JS int32.
     *
     * @param {number} baseGid - Raw positive GID (`firstgid + localTileId`).
     * @param {{ flipH?: boolean, flipV?: boolean, rotation?: number }|null} stampTransform - Active HUD stamp transform.
     * @param {number} [baseRotation=0] - Optional starting rotation in degrees.
     * @returns {{ gid: number, cleanGid: number, flipH: boolean, flipV: boolean, rotation: number }}
     */
    function encodeObjectGidTransform(baseGid, stampTransform, baseRotation = 0) {
        const cleanGid = (Number(baseGid) >>> 0) & GID_MASK;
        const flipH = Boolean(stampTransform && stampTransform.flipH);
        const flipV = Boolean(stampTransform && stampTransform.flipV);
        const rotation = normalizeRotationDeg((Number(baseRotation) || 0) + (Number(stampTransform && stampTransform.rotation) || 0));
        const gid = ((cleanGid | (flipH ? GID_FLIP_H : 0) | (flipV ? GID_FLIP_V : 0)) >>> 0);
        return { gid, cleanGid, flipH, flipV, rotation };
    }

    /**
     * Decodes a placed object's 32-bit Tiled GID transformation bitflags (`H`, `V`, `D`) and `obj.rotation`
     * into unified `{ cleanGid, flipH, flipV, rotation }` matching `rendering.drawMap()` 1:1.
     *
     * @param {Object} obj - Map object entity.
     * @returns {{ cleanGid: number, flipH: boolean, flipV: boolean, rotation: number }}
     */
    function decodeObjectGidTransform(obj) {
        const unsignedGid = (obj && obj.gid) ? (obj.gid >>> 0) : 0;
        const h = (unsignedGid & GID_FLIP_H) !== 0;
        const v = (unsignedGid & GID_FLIP_V) !== 0;
        const d = (unsignedGid & GID_FLIP_D) !== 0;
        const cleanGid = unsignedGid & GID_MASK;

        let rotation = Number(obj && obj.rotation) || 0;
        let flipH = false;
        let flipV = false;
        if (!d) {
            if (h && v) rotation += 180;
            else if (h) flipH = true;
            else if (v) flipV = true;
        } else {
            if (h && !v) rotation += 90;
            else if (!h && v) rotation += 270;
            else if (!h && !v) { rotation += 90; flipV = true; }
            else { rotation += 90; flipH = true; }
        }
        return {
            cleanGid,
            flipH,
            flipV,
            rotation: normalizeRotationDeg(rotation)
        };
    }

    // =========================================================================
    // 4. ALIGNMENT, VISUAL BOUNDS & WEAKMAP 1-BIT ALPHA HIT-TESTING (`RT-09`)
    // =========================================================================

    /**
     * Computes top-left `(x, y)` visual bounding origin from `(originX, originY, destW, destH, rawAlign)`.
     * Mirrors `rendering.computeAlignedOrigin` so engine hit-testing has zero circular dependency on `rendering.js`.
     */
    function computeAlignedTopLeft(originX, originY, destW, destH, rawAlign) {
        if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.computeAlignedOrigin === 'function') {
            return root.TileWeaver.rendering.computeAlignedOrigin(originX, originY, destW, destH, rawAlign);
        }
        const clean = String(rawAlign || 'bottomleft').toLowerCase().replace(/[-_\s]/g, '');
        if (clean === 'bottom' || clean === 'bottomcenter') return { x: originX - destW / 2, y: originY - destH };
        if (clean === 'bottomright') return { x: originX - destW, y: originY - destH };
        if (clean === 'left' || clean === 'centerleft' || clean === 'middleleft') return { x: originX, y: originY - destH / 2 };
        if (clean === 'center' || clean === 'middle') return { x: originX - destW / 2, y: originY - destH / 2 };
        if (clean === 'right' || clean === 'centerright' || clean === 'middleright') return { x: originX - destW, y: originY - destH / 2 };
        if (clean === 'topleft') return { x: originX, y: originY };
        if (clean === 'top' || clean === 'topcenter') return { x: originX - destW / 2, y: originY };
        if (clean === 'topright') return { x: originX - destW, y: originY };
        return { x: originX, y: originY - destH };
    }

    /**
     * Resolves an object's backing tileset, source sprite slice `(image, srcX, srcY, srcW, srcH)`,
     * alignment metadata, and unrotated visual bounding box `{ x, y, w, h }`.
     *
     * @param {Object} obj - Placed object entity.
     * @param {Object} state - Master reactive state object.
     * @returns {{ x: number, y: number, w: number, h: number, isGid: boolean, image: Object|null, srcX: number, srcY: number, srcW: number, srcH: number }}
     */
    function resolveObjectSpriteAndBounds(obj, state) {
        const tileSize = (state && state.TILE_SIZE) || 32;
        const objW = (obj && obj.width) || tileSize;
        const objH = (obj && obj.height) || tileSize;
        const isGid = Boolean(obj && obj.gid && obj.gid > 0);

        if (!isGid) {
            return {
                x: (obj && obj.x) || 0,
                y: (obj && obj.y) || 0,
                w: objW,
                h: objH,
                isGid: false,
                image: null,
                srcX: 0,
                srcY: 0,
                srcW: objW,
                srcH: objH
            };
        }

        const tilesets = (state && Array.isArray(state.tilesets)) ? state.tilesets : [];
        const cleanGid = (obj.gid >>> 0) & GID_MASK;
        let matchedTs = obj.tilesetId ? tilesets.find(t => t && t.id === obj.tilesetId) : null;
        if (!matchedTs) {
            for (let i = tilesets.length - 1; i >= 0; i--) {
                if (tilesets[i] && cleanGid >= (tilesets[i].firstgid || 1)) {
                    matchedTs = tilesets[i];
                    break;
                }
            }
        }

        let drawImg = null;
        let srcX = 0;
        let srcY = 0;
        let srcW = tileSize;
        let srcH = tileSize;
        let renderedW = objW;
        let renderedH = objH;
        let imgAnchor = '';
        let anchorOffX = 0;
        let anchorOffY = 0;

        if (matchedTs && !matchedTs.isMissing) {
            const localId = Math.max(0, cleanGid - (matchedTs.firstgid || 1));
            if (matchedTs.isCollection && Array.isArray(matchedTs.images)) {
                const hasObjImgId = obj.imageId !== undefined && obj.imageId !== null && obj.imageId !== '';
                const hasExplicitTileIds = matchedTs.images.some(im => im && typeof im.tileId === 'number');
                const imgObj = (hasObjImgId ? matchedTs.images.find(im => im && (im.id === obj.imageId || String(im.id) === String(obj.imageId))) : null) ||
                               (obj.localTileId !== undefined ? matchedTs.images.find(im => im && im.tileId === obj.localTileId) : null) ||
                               matchedTs.images.find(im => im && im.tileId === localId) ||
                               (!hasExplicitTileIds ? matchedTs.images[localId] : null) ||
                               matchedTs.images[0];
                if (imgObj) {
                    imgAnchor = imgObj.anchor || '';
                    anchorOffX = imgObj.anchorOffsetX || 0;
                    anchorOffY = imgObj.anchorOffsetY || 0;
                    renderedW = obj.width || imgObj.width || tileSize;
                    renderedH = obj.height || imgObj.height || tileSize;
                    if (!imgObj.isMissing && imgObj.image && (imgObj.image.naturalWidth || imgObj.image.width) > 0) {
                        drawImg = imgObj.image;
                        srcW = imgObj.image.naturalWidth || imgObj.image.width;
                        srcH = imgObj.image.naturalHeight || imgObj.image.height;
                    }
                }
            } else if (matchedTs.image && (matchedTs.image.naturalWidth || matchedTs.image.width) > 0) {
                drawImg = matchedTs.image;
                const tw = matchedTs.tilewidth || tileSize;
                const th = matchedTs.tileheight || tileSize;
                const margin = matchedTs.margin || 0;
                const spacing = matchedTs.spacing || 0;
                const imgW = matchedTs.image.naturalWidth || matchedTs.image.width;
                const cols = matchedTs.columns || Math.max(1, Math.floor((imgW - 2 * margin + spacing) / (tw + spacing)));
                const tx = obj.tx !== undefined ? obj.tx : (localId % cols);
                const ty = obj.ty !== undefined ? obj.ty : Math.floor(localId / cols);
                srcX = margin + tx * (tw + spacing);
                srcY = margin + ty * (th + spacing);
                srcW = tw;
                srcH = th;
                renderedW = obj.width || tw;
                renderedH = obj.height || th;
            }
        }

        const effectiveAlign = obj.alignment || (matchedTs && matchedTs.objectalignment) || imgAnchor || 'bottomleft';
        const aligned = computeAlignedTopLeft(obj.x || 0, obj.y || 0, renderedW, renderedH, effectiveAlign);

        return {
            x: aligned.x + anchorOffX,
            y: aligned.y + anchorOffY,
            w: renderedW,
            h: renderedH,
            isGid: true,
            image: drawImg,
            srcX,
            srcY,
            srcW,
            srcH
        };
    }

    /**
     * Lazily computes and caches a compact 1-bit `Uint32Array` alpha occupancy mask (`alpha >= 16`)
     * for `(image, srcX, srcY, srcW, srcH)` inside `alphaMaskCache`.
     *
     * @param {Object} image - `HTMLImageElement` or Canvas source.
     * @param {number} srcX
     * @param {number} srcY
     * @param {number} srcW
     * @param {number} srcH
     * @returns {{ w: number, h: number, hasAnyOpaque: boolean, bits: Uint32Array|null }|null}
     */
    function getOrBuildSpriteAlphaMask(image, srcX, srcY, srcW, srcH) {
        if (!image || typeof image !== 'object' || srcW <= 0 || srcH <= 0) return null;

        // Cap mask sampling resolution at 256x256 so ultra-large parallax props stay <= 8 KB & < 0.2ms bake time
        const maskW = Math.max(1, Math.min(256, Math.round(srcW)));
        const maskH = Math.max(1, Math.min(256, Math.round(srcH)));
        const sliceKey = `${srcX | 0}_${srcY | 0}_${srcW | 0}_${srcH | 0}`;

        let sliceMap = alphaMaskCache.get(image);
        if (sliceMap && sliceMap.has(sliceKey)) {
            return sliceMap.get(sliceKey);
        }

        const fallbackEntry = { w: maskW, h: maskH, hasAnyOpaque: false, bits: null };

        try {
            if (!sharedAlphaProbeCanvas && typeof document !== 'undefined' && typeof document.createElement === 'function') {
                const candidate = document.createElement('canvas');
                if (candidate && typeof candidate.getContext === 'function') {
                    const ctx = candidate.getContext('2d', { willReadFrequently: true });
                    if (ctx && typeof ctx.drawImage === 'function' && typeof ctx.getImageData === 'function') {
                        sharedAlphaProbeCanvas = candidate;
                        sharedAlphaProbeCtx = ctx;
                    }
                }
            }

            if (!sharedAlphaProbeCanvas || !sharedAlphaProbeCtx) {
                return fallbackEntry;
            }

            if (sharedAlphaProbeCanvas.width < maskW) sharedAlphaProbeCanvas.width = maskW;
            if (sharedAlphaProbeCanvas.height < maskH) sharedAlphaProbeCanvas.height = maskH;
            sharedAlphaProbeCtx.imageSmoothingEnabled = false;
            sharedAlphaProbeCtx.clearRect(0, 0, maskW, maskH);
            sharedAlphaProbeCtx.drawImage(image, srcX, srcY, srcW, srcH, 0, 0, maskW, maskH);

            const imgData = sharedAlphaProbeCtx.getImageData(0, 0, maskW, maskH);
            if (!imgData || !imgData.data || imgData.data.length < maskW * maskH * 4) {
                return fallbackEntry;
            }

            const rgba = imgData.data;
            const totalPixels = maskW * maskH;
            const bits = new Uint32Array(Math.ceil(totalPixels / 32));
            let hasAnyOpaque = false;

            for (let i = 0; i < totalPixels; i++) {
                if (rgba[(i << 2) + 3] >= ALPHA_HIT_THRESHOLD) {
                    bits[i >>> 5] |= (1 << (i & 31));
                    hasAnyOpaque = true;
                }
            }

            const entry = { w: maskW, h: maskH, hasAnyOpaque, bits };
            if (!sliceMap) {
                sliceMap = new Map();
                alphaMaskCache.set(image, sliceMap);
            }
            sliceMap.set(sliceKey, entry);
            return entry;
        } catch (_) {
            // WHY (`RT-09`): `file://` cross-origin PNGs taint canvas readback with `SecurityError`; cache graceful AABB fallback!
            if (!sliceMap) {
                sliceMap = new Map();
                alphaMaskCache.set(image, sliceMap);
            }
            sliceMap.set(sliceKey, fallbackEntry);
            return fallbackEntry;
        }
    }

    /**
     * Clears the WeakMap alpha mask cache (useful when an image asset is replaced in-place or in unit tests).
     */
    function clearSpriteAlphaMaskCache() {
        alphaMaskCache = new WeakMap();
    }

    /**
     * Tests whether world coordinate `(pixelX, pixelY)` hits `obj`, accounting for:
     * 1. Point marker circular hit radius, Polygon/Polyline relative vertex bounds, and Ellipse geometry.
     * 2. Center-pivoted rotation & 32-bit GID H/V/D flips (`decodeObjectGidTransform`).
     * 3. 1-bit `Uint32Array` alpha-channel click-through (`alpha >= 16`) on GID tile/collection sprites (`RT-09`).
     *
     * @param {Object} obj - Map object entity.
     * @param {number} pixelX - World X pixel coordinate.
     * @param {number} pixelY - World Y pixel coordinate.
     * @param {Object} state - Master reactive state object.
     * @param {{ ignoreAlpha?: boolean }} [options] - Set `ignoreAlpha: true` for pure bounding-box hit tests.
     * @returns {boolean}
     */
    function hitTestSingleObject(obj, pixelX, pixelY, state, options = null) {
        if (!obj || obj.visible === false) return false;

        // 1. Point Marker: centered at (obj.x, obj.y) with comfortable 8px minimum pick radius
        if (obj.point) {
            const r = Math.max(8, ((obj.width || 16) * 0.5));
            const dx = pixelX - (obj.x || 0);
            const dy = pixelY - (obj.y || 0);
            return (dx * dx + dy * dy) <= (r * r);
        }

        // 2. Polygon / Polyline: compute true vertex bounding envelope relative to (obj.x, obj.y)
        const polyPts = Array.isArray(obj.polygon) && obj.polygon.length > 0
            ? obj.polygon
            : (Array.isArray(obj.polyline) && obj.polyline.length > 0 ? obj.polyline : null);
        if (polyPts && !obj.gid) {
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            const ox = obj.x || 0;
            const oy = obj.y || 0;
            for (let i = 0; i < polyPts.length; i++) {
                const px = ox + (polyPts[i].x || 0);
                const py = oy + (polyPts[i].y || 0);
                if (px < minX) minX = px;
                if (py < minY) minY = py;
                if (px > maxX) maxX = px;
                if (py > maxY) maxY = py;
            }
            const pad = 6;
            return pixelX >= (minX - pad) && pixelX <= (maxX + pad) && pixelY >= (minY - pad) && pixelY <= (maxY + pad);
        }

        const resolved = resolveObjectSpriteAndBounds(obj, state);
        const bw = Math.max(1, resolved.w);
        const bh = Math.max(1, resolved.h);
        const decoded = resolved.isGid
            ? decodeObjectGidTransform(obj)
            : { cleanGid: 0, flipH: false, flipV: false, rotation: normalizeRotationDeg(obj.rotation || 0) };

        // 3. Inverse-rotate & inverse-flip world `(pixelX, pixelY)` around visual center `(cx, cy)`
        let localX = pixelX - resolved.x;
        let localY = pixelY - resolved.y;

        if (decoded.rotation !== 0 || decoded.flipH || decoded.flipV) {
            const cx = resolved.x + bw * 0.5;
            const cy = resolved.y + bh * 0.5;
            const dx = pixelX - cx;
            const dy = pixelY - cy;
            let rx = dx;
            let ry = dy;
            if (decoded.rotation !== 0) {
                const rad = (decoded.rotation * Math.PI) / 180;
                const cos = Math.cos(rad);
                const sin = Math.sin(rad);
                rx = dx * cos + dy * sin;
                ry = -dx * sin + dy * cos;
            }
            const lx = decoded.flipH ? -rx : rx;
            const ly = decoded.flipV ? -ry : ry;
            localX = lx + bw * 0.5;
            localY = ly + bh * 0.5;
        }

        if (localX < 0 || localX > bw || localY < 0 || localY > bh) {
            return false;
        }

        // 4. Ellipse geometric check inside normalized ellipse equation
        if (obj.ellipse && !resolved.isGid) {
            const nx = (localX - bw * 0.5) / (bw * 0.5);
            const ny = (localY - bh * 0.5) / (bh * 0.5);
            return (nx * nx + ny * ny) <= 1.05;
        }

        // 5. 1-Bit Alpha Occupancy Check for GID Sprite Objects (`alpha >= 16`)
        if (resolved.isGid && resolved.image && !(options && options.ignoreAlpha)) {
            const mask = getOrBuildSpriteAlphaMask(
                resolved.image,
                resolved.srcX,
                resolved.srcY,
                resolved.srcW,
                resolved.srcH
            );
            // WHY (`RT-09`): Only reject transparent pixels when `mask.hasAnyOpaque` is true so blank headless mock canvases still pass!
            if (mask && mask.hasAnyOpaque && mask.bits) {
                const u = Math.min(mask.w - 1, Math.max(0, Math.floor((localX / bw) * mask.w)));
                const v = Math.min(mask.h - 1, Math.max(0, Math.floor((localY / bh) * mask.h)));
                const bitIdx = v * mask.w + u;
                return ((mask.bits[bitIdx >>> 5] >>> (bitIdx & 31)) & 1) !== 0;
            }
        }

        return true;
    }

    /**
     * Returns object indices for `layer` sorted in exact visual front-to-back picking order
     * (exact reverse of `rendering.drawMap()`'s back-to-front Y-sort order!).
     *
     * @param {Object} layer - `objectgroup` layer.
     * @param {Object} state - Master reactive state object.
     * @returns {Array<number>} Indices from topmost drawn object down to bottommost drawn object.
     */
    function getReverseVisualDrawIndices(layer, state) {
        const objs = (layer && Array.isArray(layer.objects)) ? layer.objects : [];
        const len = objs.length;
        const indices = new Array(len);
        for (let i = 0; i < len; i++) indices[i] = i;

        if (len <= 1) return indices;

        if (layer.draworder !== 'index') {
            const tileSize = (state && state.TILE_SIZE) || 32;
            const hgeSort = root.TileWeaver.highGrassEngine;
            indices.sort((ia, ib) => {
                const oa = objs[ia];
                const ob = objs[ib];
                if (!oa || !ob) return ia - ib;
                const ya = (hgeSort && typeof hgeSort.computeObjectVisualFootBounds === 'function')
                    ? hgeSort.computeObjectVisualFootBounds(oa, state.tilesets, tileSize).bottomY
                    : ((oa.gid && oa.gid > 0) ? (oa.y || 0) : ((oa.y || 0) + (oa.height || 0)));
                const yb = (hgeSort && typeof hgeSort.computeObjectVisualFootBounds === 'function')
                    ? hgeSort.computeObjectVisualFootBounds(ob, state.tilesets, tileSize).bottomY
                    : ((ob.gid && ob.gid > 0) ? (ob.y || 0) : ((ob.y || 0) + (ob.height || 0)));
                return (ya - yb) || (ia - ib);
            });
        }

        indices.reverse();
        return indices;
    }

    /**
     * Collects all hit objects at world `(pixelX, pixelY)` ordered strictly from topmost visual hit to bottommost hit.
     *
     * @param {Object} state - Master reactive state object.
     * @param {number} pixelX - World X coordinate in pixels.
     * @param {number} pixelY - World Y coordinate in pixels.
     * @param {{ activeLayerOnly?: boolean, excludeLocked?: boolean, ignoreAlpha?: boolean, stopAtFirst?: boolean }} [options]
     * @returns {Array<{ obj: Object, layer: Object, layerIndex: number }>}
     */
    function hitTestObjectsAtPixel(state, pixelX, pixelY, options = null) {
        const hits = [];
        if (!state || !Array.isArray(state.mapLayers)) return hits;

        const activeLayerOnly = Boolean(options && options.activeLayerOnly);
        const excludeLocked = Boolean(options && options.excludeLocked);
        const stopAtFirst = Boolean(options && options.stopAtFirst);

        const candidateLayerIndices = [];
        const activeIdx = state.activeLayerIndex;
        const activeLayer = state.mapLayers[activeIdx];
        if (activeLayer && activeLayer.type === 'objectgroup' && activeLayer.visible !== false) {
            if (!(excludeLocked && activeLayer.locked)) {
                candidateLayerIndices.push(activeIdx);
            }
        }

        if (!activeLayerOnly) {
            // Search remaining visible objectgroup layers from topmost stack layer downward
            for (let li = state.mapLayers.length - 1; li >= 0; li--) {
                if (li === activeIdx) continue;
                const l = state.mapLayers[li];
                if (l && l.type === 'objectgroup' && l.visible !== false) {
                    if (!(excludeLocked && l.locked)) {
                        candidateLayerIndices.push(li);
                    }
                }
            }
        }

        for (let ci = 0; ci < candidateLayerIndices.length; ci++) {
            const layerIndex = candidateLayerIndices[ci];
            const layer = state.mapLayers[layerIndex];
            if (!layer || !Array.isArray(layer.objects) || layer.objects.length === 0) continue;

            const pickOrder = getReverseVisualDrawIndices(layer, state);
            for (let pi = 0; pi < pickOrder.length; pi++) {
                const obj = layer.objects[pickOrder[pi]];
                if (hitTestSingleObject(obj, pixelX, pixelY, state, options)) {
                    hits.push({ obj, layer, layerIndex });
                    if (stopAtFirst) return hits;
                }
            }
        }

        return hits;
    }

    /**
     * Convenience wrapper returning the single topmost visual object hit at `(pixelX, pixelY)`, or `null`.
     */
    function findTopObjectAtPixel(state, pixelX, pixelY, options = null) {
        const hits = hitTestObjectsAtPixel(state, pixelX, pixelY, Object.assign({}, options, { stopAtFirst: true }));
        return hits.length > 0 ? hits[0] : null;
    }

    /**
     * Cycles selection through overlapping objects underneath `(pixelX, pixelY)` (`Tab` / `Shift+Tab` Construct 3 UX pattern).
     * Returns `{ nextHit, totalOverlapping }` when `>= 2` objects overlap under cursor, or `null` otherwise.
     *
     * @param {Object} state - Master reactive state object.
     * @param {number} pixelX
     * @param {number} pixelY
     * @param {boolean} [reverse=false] - True when `Shift+Tab` is pressed.
     * @returns {{ nextHit: { obj: Object, layer: Object, layerIndex: number }, totalOverlapping: number }|null}
     */
    function cycleOverlappingObjectAtPixel(state, pixelX, pixelY, reverse = false) {
        const hits = hitTestObjectsAtPixel(state, pixelX, pixelY, { activeLayerOnly: false, excludeLocked: false });
        if (hits.length < 2) return null;

        const currentIdx = hits.findIndex(h => h.obj && h.obj.id === state.selectedObjectId);
        let nextIdx;
        if (currentIdx < 0) {
            nextIdx = 0;
        } else if (reverse) {
            nextIdx = (currentIdx - 1 + hits.length) % hits.length;
        } else {
            nextIdx = (currentIdx + 1) % hits.length;
        }

        return {
            nextHit: hits[nextIdx],
            totalOverlapping: hits.length
        };
    }

    /**
     * Safely aborts an in-progress `state.objectDragState` transaction when `Escape` is pressed mid-drag (`RT-10`):
     * - If drag-sizing a freshly spawned shape (`ds.isNewShape`), removes the uncommitted shape and pops its pre-create snapshot.
     * - If translating or resizing an existing object, restores `(origX, origY, origW, origH)` cleanly with zero history pollution.
     *
     * @param {Object} state - Master reactive state object.
     * @returns {boolean} True if an active drag was aborted.
     */
    function abortActiveObjectDrag(state) {
        if (!state || !state.objectDragState) return false;
        const ds = state.objectDragState;
        state.objectDragState = null;

        if (ds.isNewShape && ds.obj) {
            if (root.TileWeaver.history && typeof root.TileWeaver.history.undo === 'function') {
                root.TileWeaver.history.undo();
            } else if (Array.isArray(state.mapLayers)) {
                state.mapLayers.forEach(l => {
                    if (l && l.type === 'objectgroup' && Array.isArray(l.objects)) {
                        l.objects = l.objects.filter(o => o && o.id !== ds.obj.id);
                    }
                });
                if (state.selectedObjectId === ds.obj.id) state.selectedObjectId = null;
            }
            return true;
        }

        if (ds.obj) {
            if (typeof ds.origX === 'number') ds.obj.x = ds.origX;
            if (typeof ds.origY === 'number') ds.obj.y = ds.origY;
            if (typeof ds.origW === 'number') ds.obj.width = ds.origW;
            if (typeof ds.origH === 'number') ds.obj.height = ds.origH;
            state.highGrassRevision = (state.highGrassRevision || 0) + 1;
        }
        return true;
    }

    // Expose pure Object Interaction Engine on `root.TileWeaver.objectInteraction`
    root.TileWeaver.objectInteraction = {
        OBJECT_TAB_TOOLS,
        VECTOR_SHAPE_TOOLS,
        TILE_LAYER_STAMP_TOOLS,
        GID_FLIP_H,
        GID_FLIP_V,
        GID_FLIP_D,
        GID_MASK,
        ALPHA_HIT_THRESHOLD,
        isObjectTabTool,
        isVectorShapeTool,
        hasExplicitCollectionImageId,
        resolveArmedCollectionImage,
        isObjectStampArmed,
        shouldRenderStampGhost,
        shouldRenderObjectResizeHandles,
        normalizeRotationDeg,
        encodeObjectGidTransform,
        decodeObjectGidTransform,
        resolveObjectSpriteAndBounds,
        getOrBuildSpriteAlphaMask,
        clearSpriteAlphaMaskCache,
        hitTestSingleObject,
        getReverseVisualDrawIndices,
        hitTestObjectsAtPixel,
        findTopObjectAtPixel,
        cycleOverlappingObjectAtPixel,
        abortActiveObjectDrag
    };
})();
