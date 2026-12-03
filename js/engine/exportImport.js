/**
 * @fileoverview TileWeaver - Export & Import System (Tiled JSON & Assets Folder Specification)
 * @subsystem Export, Import & Serialization Engine
 * @archetype Asynchronous-MapSerializationCodec
 * @frameBudget 0.0ms on 60 FPS loop; async toBlob PNG downloads & compact O(N) numeric data serialization
 * @exportCompatibility Tiled TMJ 1.10+, Native JSON v3.3, Phaser 3 Pre-Expanded 16px Sub-Grid, Packed JSON+PNG Atlas
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};
    if (!root.TileWeaver.cliffElevation && typeof require === 'function') {
        try { require('./cliffElevation.js'); } catch (_) {}
    }

    const { state } = root.TileWeaver.stateModule;
    const { showMessage } = root.TileWeaver.toast;
    const { pushHistoryState } = root.TileWeaver.history;

    const MAX_EXPORT_PNG_PX = 8192;
    let _sharedScratchCanvas = null;

    function getScratchCanvas(width, height) {
        if (!_sharedScratchCanvas && typeof document !== 'undefined' && typeof document.createElement === 'function') {
            _sharedScratchCanvas = document.createElement('canvas');
        }
        if (_sharedScratchCanvas) {
            _sharedScratchCanvas.width = Math.max(1, width || 32);
            _sharedScratchCanvas.height = Math.max(1, height || 32);
            const ctx = _sharedScratchCanvas.getContext('2d');
            if (ctx && typeof ctx.clearRect === 'function') {
                ctx.clearRect(0, 0, _sharedScratchCanvas.width, _sharedScratchCanvas.height);
            }
        }
        return _sharedScratchCanvas;
    }

    function imageToDataUrl(img, mimeType = 'image/png') {
        if (!img || img.width <= 0) return '';
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        try {
            const c = getScratchCanvas(w, h) || (typeof document !== 'undefined' && typeof document.createElement === 'function' ? document.createElement('canvas') : null);
            if (!c) return (img.src && !String(img.src).startsWith('blob:')) ? img.src : '';
            c.width = w;
            c.height = h;
            const ctx = c.getContext('2d');
            if (ctx && typeof ctx.drawImage === 'function' && typeof c.toDataURL === 'function') {
                ctx.drawImage(img, 0, 0);
                return c.toDataURL(mimeType);
            }
        } catch (e) {}
        return (img.src && !String(img.src).startsWith('blob:')) ? img.src : '';
    }

    /**
     * Returns a non-ephemeral base64 dataURL for a tileset, caching against `ts.image` identity
     * so repeated exports never re-encode unchanged PNGs on the main thread.
     */
    function resolveTilesetDataUrl(ts) {
        if (!ts) return '';
        if (ts.dataUrl && !String(ts.dataUrl).startsWith('blob:') && ts._cachedImageRef === ts.image) {
            return ts.dataUrl;
        }
        if (ts.image && ts.image.width > 0) {
            const encoded = imageToDataUrl(ts.image, 'image/png');
            if (encoded) {
                ts.dataUrl = encoded;
                ts._cachedImageRef = ts.image;
                return encoded;
            }
        }
        if (ts.dataUrl && !String(ts.dataUrl).startsWith('blob:')) {
            return ts.dataUrl;
        }
        return '';
    }

    /**
     * Returns a non-ephemeral base64 dataURL for a Collection image item (never leaking `blob:` URLs).
     */
    function resolveCollectionImgDataUrl(img) {
        if (!img) return '';
        if (img.dataUrl && !String(img.dataUrl).startsWith('blob:') && img._cachedImageRef === img.image) {
            return img.dataUrl;
        }
        if (img.image && img.image.width > 0) {
            const encoded = imageToDataUrl(img.image, 'image/png');
            if (encoded) {
                img.dataUrl = encoded;
                img._cachedImageRef = img.image;
                return encoded;
            }
        }
        if (img.dataUrl && !String(img.dataUrl).startsWith('blob:')) {
            return img.dataUrl;
        }
        if (img.image && img.image.src && !String(img.image.src).startsWith('blob:')) {
            return img.image.src;
        }
        return '';
    }

    /**
     * Packs an extruded (`margin > 0 || spacing > 0`) spritesheet onto a clean gutterless canvas
     * so 16x16 sub-quadrant exporters sample exact tile halves without gutter bleed.
     */
    function buildGutterlessSheetDataUrl(ts, tileW, tileH, cols, rows) {
        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        if ((margin <= 0 && spacing <= 0) || !ts.image || !ts.image.width || typeof document === 'undefined' || typeof document.createElement !== 'function') {
            return resolveTilesetDataUrl(ts);
        }
        try {
            const outW = Math.max(1, cols * tileW);
            const outH = Math.max(1, rows * tileH);
            const c = document.createElement('canvas');
            c.width = outW;
            c.height = outH;
            const ctx = c.getContext('2d');
            if (!ctx || typeof ctx.drawImage !== 'function' || typeof c.toDataURL !== 'function') {
                return resolveTilesetDataUrl(ts);
            }
            ctx.imageSmoothingEnabled = false;
            for (let r = 0; r < rows; r++) {
                for (let col = 0; col < cols; col++) {
                    const sx = margin + col * (tileW + spacing);
                    const sy = margin + r * (tileH + spacing);
                    ctx.drawImage(ts.image, sx, sy, tileW, tileH, col * tileW, r * tileH, tileW, tileH);
                }
            }
            return c.toDataURL('image/png');
        } catch (e) {
            return resolveTilesetDataUrl(ts);
        }
    }

    function downloadFile(content, fileName, contentType) {
        const a = document.createElement('a');
        const file = new Blob([content], { type: contentType });
        a.href = URL.createObjectURL(file);
        a.download = fileName;
        a.click();
        URL.revokeObjectURL(a.href);
    }

    function downloadCanvasPng(canvas, fileName, onDoneMsg) {
        if (canvas && typeof canvas.toBlob === 'function' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            canvas.toBlob((blob) => {
                if (blob) {
                    const a = document.createElement('a');
                    const url = URL.createObjectURL(blob);
                    a.href = url;
                    a.download = fileName;
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                    if (onDoneMsg) showMessage(onDoneMsg, 'success');
                    return;
                }
                const a = document.createElement('a');
                a.download = fileName;
                a.href = canvas.toDataURL('image/png');
                a.click();
                if (onDoneMsg) showMessage(onDoneMsg, 'success');
            }, 'image/png');
            return;
        }
        const a = document.createElement('a');
        a.download = fileName;
        a.href = canvas.toDataURL('image/png');
        a.click();
        if (onDoneMsg) showMessage(onDoneMsg, 'success');
    }

    function loadImageAsync(src) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            if (typeof window !== 'undefined' && window.location && window.location.protocol && window.location.protocol.startsWith('http') && typeof src === 'string' && !src.startsWith('data:')) {
                img.crossOrigin = 'anonymous';
            }
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error(`Failed to load image: ${src}`));
            img.src = src;
        });
    }

    function createPlaceholderImage(w = 32, h = 32) {
        const c = document.createElement('canvas');
        c.width = Math.max(16, w || 32);
        c.height = Math.max(16, h || 32);
        const ctx = c.getContext('2d');
        if (ctx) {
            ctx.fillStyle = 'rgba(51, 65, 85, 0.4)';
            if (ctx.fillRect) ctx.fillRect(0, 0, c.width, c.height);
            ctx.strokeStyle = '#475569';
            ctx.lineWidth = 1;
            if (ctx.strokeRect) ctx.strokeRect(0, 0, c.width, c.height);
        }
        const img = new Image();
        img.src = c.toDataURL('image/png');
        return img;
    }

    /**
     * Formats Tiled typed custom property `{ name, type, value }`.
     */
    function toTypedProperty(name, value) {
        return {
            name,
            type: typeof value === 'number'
                ? (Number.isInteger(value) ? 'int' : 'float')
                : (typeof value === 'boolean' ? 'bool' : 'string'),
            value
        };
    }

    /**
     * Canonical Tiled 32-bit GID transformation flag encoder.
     */
    function encodeGidTransformFlags(flipH, flipV, rotation) {
        let flags = 0;
        let h = Boolean(flipH);
        let v = Boolean(flipV);
        const r = ((rotation || 0) % 360 + 360) % 360;

        if (r === 90) {
            const temp = h; h = !v; v = temp;
            flags |= 0x20000000;
        } else if (r === 180) {
            h = !h; v = !v;
        } else if (r === 270) {
            const temp = h; h = v; v = !temp;
            flags |= 0x20000000;
        }

        if (h) flags |= 0x80000000;
        if (v) flags |= 0x40000000;
        return flags >>> 0;
    }

    /**
     * Canonical Tiled 32-bit GID transformation flag decoder.
     */
    function decodeGidTransformFlags(rawGidWithFlags) {
        const unsignedGid = rawGidWithFlags >>> 0;
        const h = (unsignedGid & 0x80000000) !== 0;
        const v = (unsignedGid & 0x40000000) !== 0;
        const d = (unsignedGid & 0x20000000) !== 0;
        const gid = unsignedGid & 0x1FFFFFFF;

        let rotation = 0;
        let flipH = false;
        let flipV = false;

        if (!d) {
            if (!h && !v)      { rotation = 0;   flipH = false; flipV = false; }
            else if (h && v)   { rotation = 180; flipH = false; flipV = false; }
            else if (h && !v)  { rotation = 0;   flipH = true;  flipV = false; }
            else if (!h && v)  { rotation = 0;   flipH = false; flipV = true;  }
        } else {
            if (h && !v)       { rotation = 90;  flipH = false; flipV = false; }
            else if (!h && v)  { rotation = 270; flipH = false; flipV = false; }
            else if (!h && !v) { rotation = 90;  flipH = false; flipV = true;  }
            else if (h && v)   { rotation = 90;  flipH = true;  flipV = false; }
        }

        return { gid, flipH, flipV, rotation };
    }

    /**
     * Inverse-maps destination `(isSubRight, isSubBottom)` quadrant `(0..1, 0..1)` back to source
     * `(sx, sy)` quadrant when a 32x32 tile is rotated/flipped into 16x16 sub-quadrants.
     */
    function mapSubQuadrantForTransform(dx, dy, flipH, flipV, rotation) {
        const r = ((rotation || 0) % 360 + 360) % 360;
        let ux = dx;
        let uy = dy;
        if (r === 90) {
            ux = dy;
            uy = 1 - dx;
        } else if (r === 180) {
            ux = 1 - dx;
            uy = 1 - dy;
        } else if (r === 270) {
            ux = 1 - dy;
            uy = dx;
        }
        const sx = flipH ? (1 - ux) : ux;
        const sy = flipV ? (1 - uy) : uy;
        return { sx, sy };
    }

    /**
     * Serializes a Tiled/Native JSON object with readable 2-space metadata indentation while keeping
     * large numeric 1D `layer.data` arrays compact on single lines (75% smaller files & <15ms on 500x500 maps).
     */
    function serializeMapJsonCompact(mapObj) {
        if (!mapObj || !Array.isArray(mapObj.layers)) {
            return JSON.stringify(mapObj, null, 2);
        }
        const dataSlots = [];
        const clonedLayers = mapObj.layers.map((layer, idx) => {
            if (layer && Array.isArray(layer.data) && layer.data.length > 0 && typeof layer.data[0] === 'number') {
                const token = `__TW_FLAT_DATA_${idx}__`;
                dataSlots.push({ token: `"${token}"`, raw: `[${layer.data.join(',')}]` });
                return Object.assign({}, layer, { data: token });
            }
            return layer;
        });
        if (dataSlots.length === 0) {
            return JSON.stringify(mapObj, null, 2);
        }
        const shell = Object.assign({}, mapObj, { layers: clonedLayers });
        let jsonStr = JSON.stringify(shell, null, 2);
        for (let i = 0; i < dataSlots.length; i++) {
            jsonStr = jsonStr.replace(dataSlots[i].token, dataSlots[i].raw);
        }
        return jsonStr;
    }

    /**
     * Shared Collection Tileset builder for `exportTiledTMJ` and `exportPreExpandedTMJ`.
     */
    function buildCollectionTilesetEntry(ts, firstgid) {
        const imageCount = ts.images ? ts.images.length : 0;
        const maxTileId = (ts.images && ts.images.length > 0)
            ? Math.max(...ts.images.map(i => typeof i.tileId === 'number' ? i.tileId : 0))
            : 0;
        const tilecount = (ts.images && ts.images.length > 0)
            ? Math.max(ts.tilecount !== undefined ? ts.tilecount : imageCount, maxTileId + 1)
            : 1;

        let maxW = ts.tilewidth || state.TILE_SIZE;
        let maxH = ts.tileheight || state.TILE_SIZE;
        if (ts.images && ts.images.length > 0) {
            ts.images.forEach(img => {
                if (img.width && img.width > maxW) maxW = img.width;
                if (img.height && img.height > maxH) maxH = img.height;
            });
        }

        const metaKeys = new Set(['imageId', 'name', 'anchor', '__imageData', 'filename', 'imagePath']);
        const tilesArr = ts.images ? ts.images.map((img, idx) => {
            const propList = [
                { name: 'imageId', type: 'string', value: img.id },
                { name: 'name', type: 'string', value: img.name },
                { name: 'anchor', type: 'string', value: img.anchor || 'bottom-center' },
                { name: '__imageData', type: 'string', value: resolveCollectionImgDataUrl(img) }
            ];

            const sourceProps = img.tileProperties || (ts.tileProperties ? ts.tileProperties[img.id] : null) || {};
            if (sourceProps.custom && typeof sourceProps.custom === 'object') {
                Object.entries(sourceProps.custom).forEach(([k, v]) => {
                    if (!metaKeys.has(k) && v !== undefined && !propList.some(p => p.name === k)) {
                        propList.push(toTypedProperty(k, v));
                    }
                });
            }
            Object.entries(sourceProps).forEach(([k, v]) => {
                if (k !== 'custom' && !metaKeys.has(k) && v !== undefined && typeof v !== 'object' && !propList.some(p => p.name === k)) {
                    propList.push(toTypedProperty(k, v));
                }
            });

            return {
                id: img.tileId !== undefined ? img.tileId : idx,
                image: img.imagePath || (img.filename
                    ? (img.filename.startsWith('assets/') || img.filename.includes('/') || img.filename.includes(':') ? img.filename : `assets/${img.filename}`)
                    : `assets/${img.name}.png`),
                imagewidth: img.width,
                imageheight: img.height,
                properties: propList
            };
        }) : [];

        const collEntry = {
            firstgid,
            name: ts.name,
            tilewidth: maxW,
            tileheight: maxH,
            margin: ts.margin || 0,
            spacing: ts.spacing || 0,
            columns: ts.columns !== undefined ? ts.columns : 0,
            tilecount,
            properties: [
                { name: 'tilesetId', type: 'string', value: ts.id },
                { name: 'isCollection', type: 'bool', value: true }
            ],
            tiles: tilesArr
        };

        if (ts.objectalignment) collEntry.objectalignment = ts.objectalignment;
        if (ts.fillmode) collEntry.fillmode = ts.fillmode;
        if (ts.tilerendersize) collEntry.tilerendersize = ts.tilerendersize;
        if (ts.grid) collEntry.grid = ts.grid;

        return { entry: collEntry, nextGid: firstgid + Math.max(1, tilecount) };
    }

    /**
     * Shared `tiles[]` + `wangsets[]` builder for grid tilesets in both TMJ exporters.
     */
    function buildGridTilesetMetadataArrays(ts, exportCols, isSubGrid16 = false) {
        const tilesArr = [];
        const coordFactor = isSubGrid16 ? 2 : 1;

        const animsForTs = (state.animatedTiles || []).filter(a => a.tilesetId === ts.id);
        animsForTs.forEach(anim => {
            if (anim.frames && anim.frames.length > 0) {
                const localId = (anim.frames[0].ty * coordFactor) * exportCols + (anim.frames[0].tx * coordFactor);
                const animFrames = anim.frames.map(f => ({
                    duration: anim.frameDurationMs || 250,
                    tileid: (f.ty * coordFactor) * exportCols + (f.tx * coordFactor)
                }));
                tilesArr.push({
                    id: localId,
                    animation: animFrames,
                    properties: [
                        { name: 'animId', type: 'string', value: anim.id },
                        { name: 'animName', type: 'string', value: anim.name }
                    ]
                });
            }
        });

        // Stamp per-slot cliff `aiMaterial` & `passable` metadata (`grid_15` -> `elevated_terrain`,
        // `wall_mid_*` -> `cliff_wall`, `wall_base_*` -> `''`) prior to serializing `ts.tileProperties`.
        const cliffElev = root.TileWeaver.cliffElevation;
        if (cliffElev && typeof cliffElev.stampCliffAutotileProperties === 'function') {
            (state.autotiles || []).forEach(at => {
                if (at && at.tilesetId === ts.id && (at.isCliff || at.mode === 'cliff_6x5')) {
                    cliffElev.stampCliffAutotileProperties(at, ts);
                }
            });
        }

        if (ts.tileProperties) {
            const processedLocalIds = new Set();
            const internalKeys = new Set(['custom', 'isCollection', 'key', 'tileKey', 'id']);
            Object.entries(ts.tileProperties).forEach(([key, props]) => {
                if (!props || typeof props !== 'object') return;
                const match = key.match(/^(?:tile_)?(\d+)_(\d+)$/);
                if (!match) return;
                const tx = parseInt(match[1], 10);
                const ty = parseInt(match[2], 10);
                if (isNaN(tx) || isNaN(ty)) return;

                const localId = (ty * coordFactor) * exportCols + (tx * coordFactor);
                if (processedLocalIds.has(localId)) return;
                processedLocalIds.add(localId);

                let existing = tilesArr.find(t => t.id === localId);
                if (!existing) {
                    existing = { id: localId, properties: [] };
                    tilesArr.push(existing);
                }
                existing.properties = existing.properties || [];

                if (props.custom && typeof props.custom === 'object') {
                    Object.entries(props.custom).forEach(([k, v]) => {
                        if (v !== undefined && !existing.properties.some(p => p.name === k)) {
                            existing.properties.push(toTypedProperty(k, v));
                        }
                    });
                }

                Object.entries(props).forEach(([pName, pVal]) => {
                    if (pName === 'aiMaterial' && !pVal) return;
                    if (!internalKeys.has(pName) && pVal !== undefined && typeof pVal !== 'object' && !existing.properties.some(p => p.name === pName)) {
                        existing.properties.push(toTypedProperty(pName, pVal));
                    }
                });
            });
        }

        if (Array.isArray(state.materials)) {
            state.materials.forEach(mat => {
                if (!mat || mat.tilesetId !== ts.id || !mat.aiMaterial) return;
                const mtx = typeof mat.tx === 'number' ? mat.tx : 0;
                const mty = typeof mat.ty === 'number' ? mat.ty : 0;
                const localId = (mty * coordFactor) * exportCols + (mtx * coordFactor);
                let existing = tilesArr.find(t => t.id === localId);
                if (!existing) {
                    existing = { id: localId, properties: [] };
                    tilesArr.push(existing);
                }
                existing.properties = existing.properties || [];
                if (!existing.properties.some(p => p.name === 'aiMaterial')) {
                    existing.properties.push({ name: 'aiMaterial', type: 'string', value: mat.aiMaterial });
                }
            });
        }

        if (!isSubGrid16 && ts.tiles && Array.isArray(ts.tiles)) {
            ts.tiles.forEach(t => {
                const existing = tilesArr.find(x => x.id === t.id);
                if (!existing) {
                    tilesArr.push(t);
                } else if (t.probability !== undefined && existing.probability === undefined) {
                    existing.probability = t.probability;
                }
            });
        }

        const wangsets = [];
        const autotilesForTs = (state.autotiles || []).filter(a => a.tilesetId === ts.id);
        autotilesForTs.forEach(at => {
            const wangcolors = [];
            if (at.mat1Name) wangcolors.push({ name: at.mat1Name, color: '#22c55e', tile: 0 });
            if (at.mat2Name) wangcolors.push({ name: at.mat2Name, color: '#d97706', tile: 0 });
            const wsProps = [
                { name: 'autotileId', type: 'string', value: at.id },
                { name: 'mode', type: 'string', value: at.mode || '9slice' },
                { name: 'isCliff', type: 'bool', value: !!at.isCliff },
                { name: 'mat1Name', type: 'string', value: at.mat1Name || '' },
                { name: 'mat2Name', type: 'string', value: at.mat2Name || '' },
                { name: 'mapping', type: 'string', value: JSON.stringify(at.mapping || {}) }
            ];
            if (typeof at.cliffStyleIdx === 'number') {
                wsProps.push({ name: 'cliffStyleIdx', type: 'int', value: at.cliffStyleIdx });
            }
            wangsets.push({
                name: at.name,
                type: (at.mode === 'dualgrid' || at.mode === 'cliff_6x5') ? 'corner' : 'mixed',
                tile: 0,
                wangcolors,
                properties: wsProps
            });
        });

        return { tilesArr, wangsets };
    }

    /**
     * Shared `objectgroup` layer serializer for both `exportTiledTMJ` and `exportPreExpandedTMJ`.
     */
    function serializeObjectGroupLayer(l, idx, metaLookup, isPreExpanded = false) {
        const layerProps = [];
        if (l.locked) layerProps.push({ name: 'locked', type: 'bool', value: true });

        const layerObj = {
            id: l.id && typeof l.id === 'number' ? l.id : (idx + 1),
            name: l.name,
            type: 'objectgroup',
            visible: l.visible !== undefined ? l.visible : true,
            opacity: l.opacity !== undefined ? l.opacity : 1.0,
            x: l.x !== undefined ? l.x : 0,
            y: l.y !== undefined ? l.y : 0,
            draworder: l.draworder || 'topdown',
            objects: (l.objects || []).map(obj => {
                let propList = [];
                if (obj.custom && typeof obj.custom === 'object' && Object.keys(obj.custom).length > 0) {
                    propList = Object.entries(obj.custom).map(([name, value]) => toTypedProperty(name, value));
                } else if (Array.isArray(obj.properties)) {
                    propList = JSON.parse(JSON.stringify(obj.properties));
                }

                let exportedGid = obj.gid || undefined;
                if (obj.gid || obj.tilesetId) {
                    const meta = obj.tilesetId
                        ? metaLookup.get(obj.tilesetId)
                        : (state.tilesets && state.tilesets[0] ? metaLookup.get(state.tilesets[0].id) : null);
                    if (meta) {
                        let localTileId = 0;
                        if (meta.isCollection) {
                            if (meta.imageIndexMap && obj.imageId && meta.imageIndexMap.has(obj.imageId)) {
                                localTileId = meta.imageIndexMap.get(obj.imageId) - 1;
                            } else if (obj.localTileId !== undefined) {
                                localTileId = obj.localTileId;
                            } else if (obj.gid) {
                                const origTs = meta.origTs || state.tilesets.find(t => t.id === obj.tilesetId);
                                localTileId = Math.max(0, (obj.gid & 0x1FFFFFFF) - ((origTs && origTs.firstgid) || meta.firstgid || 1));
                            }
                        } else if (isPreExpanded && meta.isStandardGrid32) {
                            if (obj.tx !== undefined && obj.ty !== undefined) {
                                localTileId = (obj.ty * 2) * meta.columns + (obj.tx * 2);
                            } else if (obj.localTileId !== undefined) {
                                const origCols = (meta.origTs && meta.origTs.columns) || Math.max(1, Math.floor(meta.columns / 2));
                                const origTx = obj.localTileId % origCols;
                                const origTy = Math.floor(obj.localTileId / origCols);
                                localTileId = (origTy * 2) * meta.columns + (origTx * 2);
                            } else if (obj.gid) {
                                const origTs = meta.origTs;
                                const origCols = (origTs && origTs.columns) || Math.max(1, Math.floor(meta.columns / 2));
                                const origDiff = Math.max(0, (obj.gid & 0x1FFFFFFF) - ((origTs && origTs.firstgid) || 1));
                                const origTx = origDiff % origCols;
                                const origTy = Math.floor(origDiff / origCols);
                                localTileId = (origTy * 2) * meta.columns + (origTx * 2);
                            }
                        } else {
                            if (obj.tx !== undefined && obj.ty !== undefined) {
                                localTileId = obj.ty * meta.columns + obj.tx;
                            } else if (obj.localTileId !== undefined) {
                                localTileId = obj.localTileId;
                            } else if (obj.gid) {
                                const origTs = meta.origTs;
                                localTileId = Math.max(0, (obj.gid & 0x1FFFFFFF) - ((origTs && origTs.firstgid) || meta.firstgid || 1));
                            }
                        }
                        const flags = ((obj.gid || 0) >>> 0) & 0xE0000000;
                        exportedGid = ((meta.firstgid + localTileId) | flags) >>> 0;
                    }
                }

                return {
                    id: obj.id,
                    name: obj.name || '',
                    type: obj.type || obj.class || '',
                    x: obj.x,
                    y: obj.y,
                    width: obj.width,
                    height: obj.height,
                    rotation: obj.rotation || 0,
                    gid: exportedGid,
                    alignment: obj.alignment || undefined,
                    ellipse: obj.ellipse || undefined,
                    point: obj.point || undefined,
                    polygon: obj.polygon || undefined,
                    polyline: obj.polyline || undefined,
                    text: obj.text || undefined,
                    visible: obj.visible !== undefined ? obj.visible : true,
                    opacity: obj.opacity !== undefined ? obj.opacity : 1.0,
                    properties: propList
                };
            })
        };

        if (layerProps.length > 0 || isPreExpanded) {
            layerObj.properties = layerProps;
        }
        return layerObj;
    }

    /**
     * Enriches autotiles & materials with `tilesetName` so `TileWeaverPhaser` and external runtimes
     * resolve multi-tileset maps accurately whether matching by `tilesetId` or `tilesetName`.
     */
    function buildEnrichedAutotilesAndMaterials() {
        const tsNameById = new Map((state.tilesets || []).map(t => [t.id, t.name]));
        const autotiles = (state.autotiles || []).map(at => {
            if (!at) return at;
            const tilesetName = at.tilesetName || tsNameById.get(at.tilesetId) || undefined;
            return tilesetName ? Object.assign({}, at, { tilesetName }) : at;
        });
        const materials = (state.materials || []).map(m => {
            if (!m) return m;
            const tilesetName = m.tilesetName || tsNameById.get(m.tilesetId) || undefined;
            return tilesetName ? Object.assign({}, m, { tilesetName }) : m;
        });
        return { autotiles, materials };
    }

    /**
     * Exports full TileWeaver Native JSON v3.3 format.
     */
    function exportNativeJSON() {
        const exportData = {
            version: 3.3,
            projectProfile: state.projectProfile || 'standard',
            tileSize: state.TILE_SIZE,
            mapWidth: state.mapWidth,
            mapHeight: state.mapHeight,
            tilesets: (state.tilesets || []).map(t => ({
                id: t.id,
                name: t.name,
                isCollection: !!t.isCollection,
                activeImageId: t.activeImageId || null,
                filename: t.filename || `${t.name}.png`,
                assetId: t.assetId || null,
                margin: t.margin || 0,
                spacing: t.spacing || 0,
                tilewidth: t.tilewidth || state.TILE_SIZE,
                tileheight: t.tileheight || state.TILE_SIZE,
                columns: t.columns || (t.image ? Math.max(1, Math.floor((t.image.width - 2 * (t.margin || 0) + (t.spacing || 0)) / ((t.tilewidth || state.TILE_SIZE) + (t.spacing || 0)))) : 0),
                tilecount: t.tilecount || 0,
                firstgid: t.firstgid || 1,
                tileProperties: t.tileProperties || {},
                objectalignment: t.objectalignment,
                fillmode: t.fillmode,
                tilerendersize: t.tilerendersize,
                grid: t.grid,
                dataUrl: !t.isCollection && !t.assetId ? resolveTilesetDataUrl(t) : (t.dataUrl || ''),
                images: t.isCollection && t.images ? t.images.map(img => ({
                    id: img.id,
                    tileId: img.tileId,
                    assetId: img.assetId || null,
                    name: img.name,
                    filename: img.filename,
                    width: img.width,
                    height: img.height,
                    colsSpan: img.colsSpan,
                    rowsSpan: img.rowsSpan,
                    anchor: img.anchor,
                    anchorOffsetX: img.anchorOffsetX,
                    anchorOffsetY: img.anchorOffsetY,
                    tileProperties: img.tileProperties || {},
                    dataUrl: resolveCollectionImgDataUrl(img)
                })) : []
            })),
            assets: (state.assets || []).map(a => {
                let dataUrl = (a.dataUrl && !String(a.dataUrl).startsWith('blob:')) ? a.dataUrl : '';
                if (!dataUrl && a.image && a.image.width > 0) {
                    dataUrl = imageToDataUrl(a.image, a.mimeType || 'image/png');
                }
                return {
                    id: a.id,
                    name: a.name,
                    filename: a.filename,
                    relativePath: a.relativePath || `assets/${a.filename}`,
                    width: a.width,
                    height: a.height,
                    sizeBytes: a.sizeBytes || 0,
                    mimeType: a.mimeType || 'image/png',
                    tags: a.tags || [],
                    assignedTilesetIds: a.assignedTilesetIds || [],
                    createdAt: a.createdAt || new Date().toISOString(),
                    updatedAt: a.updatedAt || new Date().toISOString(),
                    dataUrl
                };
            }),
            autotiles: state.autotiles,
            animatedTiles: state.animatedTiles,
            materials: state.materials,
            cliffBrushHeight: state.cliffBrushHeight || 2,
            cliffEdgeMode: state.cliffEdgeMode || 'terrace',
            layers: state.mapLayers,
            passabilityGrid: state.passabilityGrid,
            regionGrid: state.regionGrid
        };
        state.isDirty = false;
        (root.TileWeaver.exportImport.downloadFile || downloadFile)(JSON.stringify(exportData, null, 2), 'map_export.json', 'application/json');
        showMessage('Exported TileWeaver Project File (map_export.json)', 'success');
    }

    /**
     * Exports Universal Game Engine JSON map format (.json / .tmj).
     */
    function exportTiledTMJ(filename = 'map_game_engine.json') {
        let currentGid = 1;
        const tsMetaById = new Map();

        const tilesetMeta = (state.tilesets || []).map(ts => {
            const firstgid = currentGid;

            if (ts.isCollection) {
                const { entry, nextGid } = buildCollectionTilesetEntry(ts, firstgid);
                currentGid = nextGid;
                tsMetaById.set(ts.id, entry);
                return entry;
            }

            const margin = ts.margin || 0;
            const spacing = ts.spacing || 0;
            const tw = ts.tilewidth || state.TILE_SIZE;
            const th = ts.tileheight || state.TILE_SIZE;

            const cols = ts.columns !== undefined ? ts.columns : (ts.image ? Math.max(1, Math.floor((ts.image.width - 2 * margin + spacing) / (tw + spacing))) : 1);
            const rows = ts.image ? Math.max(1, Math.floor((ts.image.height - 2 * margin + spacing) / (th + spacing))) : 1;
            const tilecount = ts.tilecount !== undefined ? ts.tilecount : (cols * rows);
            currentGid = firstgid + Math.max(1, tilecount);

            let imagePath = '';
            if (ts.imagePath) {
                imagePath = ts.imagePath;
            } else {
                const cleanFilename = ts.filename || (ts.name.toLowerCase().replace(/\s+/g, '_') + '.png');
                imagePath = (cleanFilename.startsWith('assets/') || cleanFilename.includes('/') || cleanFilename.includes(':')) ? cleanFilename : `assets/${cleanFilename}`;
            }

            const imageData = resolveTilesetDataUrl(ts);
            const { tilesArr, wangsets } = buildGridTilesetMetadataArrays(ts, cols, false);
            const cleanFilename = ts.filename || imagePath;

            const tsEntry = {
                firstgid,
                name: ts.name,
                image: imagePath,
                imagewidth: ts.imagewidth || (ts.image ? ts.image.width : cols * tw),
                imageheight: ts.imageheight || (ts.image ? ts.image.height : rows * th),
                tilewidth: tw,
                tileheight: th,
                margin,
                spacing,
                columns: cols,
                tilecount,
                properties: [
                    { name: 'tilesetId', type: 'string', value: ts.id },
                    { name: 'filename', type: 'string', value: cleanFilename },
                    { name: '__imageData', type: 'string', value: imageData }
                ],
                tiles: tilesArr,
                wangsets
            };

            if (ts.objectalignment) tsEntry.objectalignment = ts.objectalignment;
            if (ts.fillmode) tsEntry.fillmode = ts.fillmode;
            if (ts.tilerendersize) tsEntry.tilerendersize = ts.tilerendersize;
            if (ts.grid) tsEntry.grid = ts.grid;

            tsMetaById.set(ts.id, tsEntry);
            return tsEntry;
        });

        // Match strictly by tsInState.id (fixes duplicate tileset name collision bug!)
        const metaLookup = new Map();
        (state.tilesets || []).forEach(tsInState => {
            const tsMeta = tsMetaById.get(tsInState.id) || tilesetMeta[0];
            const firstgid = tsMeta ? tsMeta.firstgid : 1;
            let imageIndexMap = null;
            if (tsInState.isCollection && Array.isArray(tsInState.images)) {
                imageIndexMap = new Map();
                tsInState.images.forEach((img, idx) => {
                    const localTileId = typeof img.tileId === 'number' ? img.tileId : idx;
                    imageIndexMap.set(img.id, localTileId + 1);
                });
            }
            metaLookup.set(tsInState.id, {
                firstgid,
                columns: tsMeta ? (tsMeta.columns || 1) : 1,
                isCollection: !!tsInState.isCollection,
                imageIndexMap,
                origTs: tsInState
            });
        });
        const defaultMeta = metaLookup.get(state.tilesets && state.tilesets[0] && state.tilesets[0].id) || {
            firstgid: 1,
            columns: 1,
            isCollection: false,
            imageIndexMap: null
        };

        const cliffElev = root.TileWeaver.cliffElevation;
        const anyLayerHasElev = Boolean(
            cliffElev &&
            typeof cliffElev.layerHasElevationData === 'function' &&
            Array.isArray(state.mapLayers) &&
            state.mapLayers.some(l => cliffElev.layerHasElevationData(l))
        );
        let nextSynthLayerId = Math.max(state.nextlayerid || 1, (state.mapLayers || []).length + 1, 1000);
        const tmjLayers = [];

        (state.mapLayers || []).forEach((l, idx) => {
            if (l.type === 'objectgroup') {
                const objLayer = serializeObjectGroupLayer(l, idx, metaLookup, false);
                tmjLayers.push(objLayer);
                return;
            }

            const flatData = [];
            const cellMetaSparse = [];

            for (let y = 0; y < state.mapHeight; y++) {
                const row = l.data ? l.data[y] : null;
                for (let x = 0; x < state.mapWidth; x++) {
                    const tile = row ? row[x] : null;
                    if (tile) {
                        const isOverlayOnlyCell = Boolean(tile.isOverlayOnly || tile.tx < 0 || tile.ty < 0);
                        if (isOverlayOnlyCell) {
                            flatData.push(0);
                        } else {
                            const meta = metaLookup.get(tile.tilesetId) || defaultMeta;
                            let localGid = 1;
                            if (meta.isCollection && meta.imageIndexMap) {
                                localGid = meta.imageIndexMap.get(tile.imageId) || 1;
                            } else {
                                localGid = (tile.ty || 0) * meta.columns + (tile.tx || 0) + 1;
                            }

                            const rawGid = (meta.firstgid - 1) + localGid;
                            const flags = encodeGidTransformFlags(tile.flipH, tile.flipV, tile.rotation);
                            flatData.push((rawGid | flags) >>> 0);
                        }

                        if (tile.autotileId || tile.animTileId || tile.isDualGridComposite || isOverlayOnlyCell || (tile.overlays && tile.overlays.length > 0)) {
                            const entry = { c: x, r: y };
                            if (tile.autotileId) entry.a = tile.autotileId;
                            if (tile.isStaticAutotile) entry.s = 1;
                            if (tile.animTileId) entry.m = tile.animTileId;
                            if (tile.isDualGridComposite) entry.d = 1;
                            if (isOverlayOnlyCell) entry.io = 1;
                            if (tile.overlays && tile.overlays.length > 0) entry.o = tile.overlays;
                            cellMetaSparse.push(entry);
                        }
                    } else {
                        flatData.push(0);
                    }
                }
            }

            const layerProps = [];
            if (l.locked) layerProps.push({ name: 'locked', type: 'bool', value: true });
            if (l.isDualGrid) layerProps.push({ name: 'isDualGrid', type: 'bool', value: true });
            if (l.terrainVertices && Array.isArray(l.terrainVertices)) {
                layerProps.push({ name: 'terrainVertices', type: 'string', value: JSON.stringify(l.terrainVertices) });
            }
            if (cliffElev && typeof cliffElev.layerHasElevationData === 'function' && cliffElev.layerHasElevationData(l)) {
                layerProps.push({ name: 'elevationVertices', type: 'string', value: JSON.stringify(l.elevationVertices) });
            }
            if (cellMetaSparse.length > 0) {
                layerProps.push({ name: 'twCellMeta', type: 'string', value: JSON.stringify(cellMetaSparse) });
            }

            const layerObj = {
                id: l.id && typeof l.id === 'number' ? l.id : (idx + 1),
                name: l.name,
                type: 'tilelayer',
                visible: l.visible !== undefined ? l.visible : true,
                opacity: l.opacity !== undefined ? l.opacity : 1.0,
                width: state.mapWidth,
                height: state.mapHeight,
                data: flatData
            };
            if (layerProps.length > 0) {
                layerObj.properties = layerProps;
            }
            tmjLayers.push(layerObj);

            // Synthesize multi-tier cliff & alpha-overlay companion sub-layers for zero-shader engine parity
            if (cliffElev && typeof cliffElev.buildSynthesizedCliffLayersForExport === 'function') {
                const synthLayers = cliffElev.buildSynthesizedCliffLayersForExport(l, metaLookup, {
                    isPreExpanded: false,
                    defaultMeta,
                    startLayerId: nextSynthLayerId
                });
                if (synthLayers.length > 0) {
                    tmjLayers.push(...synthLayers);
                    nextSynthLayerId = synthLayers[synthLayers.length - 1].id + 1;
                }
            }
        });

        const { autotiles: enrichedAutotiles, materials: enrichedMaterials } = buildEnrichedAutotilesAndMaterials();
        const customProps = [];
        if (state.projectProfile === 'ecological') {
            customProps.push({ name: 'projectProfile', type: 'string', value: 'ecological' });
        }
        if (anyLayerHasElev || (enrichedAutotiles && enrichedAutotiles.some(a => a && (a.isCliff || a.mode === 'cliff_6x5')))) {
            customProps.push({ name: 'cliffBrushHeight', type: 'int', value: state.cliffBrushHeight || 2 });
            customProps.push({ name: 'cliffEdgeMode', type: 'string', value: state.cliffEdgeMode || 'terrace' });
        }
        if (cliffElev && typeof cliffElev.hasAnyEffectivePassability === 'function' && cliffElev.hasAnyEffectivePassability()) {
            const effPass = cliffElev.buildEffectivePassabilityGrid();
            customProps.push({ name: 'passabilityGrid', type: 'string', value: JSON.stringify(effPass) });
            if (anyLayerHasElev && Array.isArray(state.passabilityGrid)) {
                customProps.push({ name: 'twManualPassabilityGrid', type: 'string', value: JSON.stringify(state.passabilityGrid) });
            }
        } else if (state.passabilityGrid && Array.isArray(state.passabilityGrid) && state.passabilityGrid.some(row => Array.isArray(row) && row.some(cell => cell !== 0))) {
            customProps.push({ name: 'passabilityGrid', type: 'string', value: JSON.stringify(state.passabilityGrid) });
        }
        if (state.regionGrid && Array.isArray(state.regionGrid) && state.regionGrid.some(row => Array.isArray(row) && row.some(cell => cell !== 0))) {
            customProps.push({ name: 'regionGrid', type: 'string', value: JSON.stringify(state.regionGrid) });
        }
        if (enrichedAutotiles.length > 0) {
            customProps.push({ name: 'autotiles', type: 'string', value: JSON.stringify(enrichedAutotiles) });
        }
        if (state.animatedTiles && state.animatedTiles.length > 0) {
            customProps.push({ name: 'animatedTiles', type: 'string', value: JSON.stringify(state.animatedTiles) });
        }
        if (enrichedMaterials.length > 0) {
            customProps.push({ name: 'materials', type: 'string', value: JSON.stringify(enrichedMaterials) });
        }

        let maxExportLayerId = state.nextlayerid || (state.mapLayers.length + 1);
        for (let li = 0; li < tmjLayers.length; li++) {
            if (typeof tmjLayers[li].id === 'number' && tmjLayers[li].id >= maxExportLayerId) {
                maxExportLayerId = tmjLayers[li].id + 1;
            }
        }

        const tmjData = {
            compressionlevel: state.compressionlevel !== undefined ? state.compressionlevel : -1,
            height: state.mapHeight,
            width: state.mapWidth,
            tilewidth: state.TILE_SIZE,
            tileheight: state.TILE_SIZE,
            infinite: !!state.infinite,
            nextlayerid: maxExportLayerId,
            nextobjectid: state.nextobjectid || 1,
            orientation: state.orientation || 'orthogonal',
            renderorder: state.renderorder || 'right-down',
            tiledversion: state.tiledversion || '1.10.0',
            type: 'map',
            version: state.mapVersion || '1.10'
        };
        if (customProps.length > 0) {
            tmjData.properties = customProps;
        }
        tmjData.tilesets = tilesetMeta;
        tmjData.layers = tmjLayers;

        state.isDirty = false;
        (root.TileWeaver.exportImport.downloadFile || downloadFile)(serializeMapJsonCompact(tmjData), filename, 'application/json');
        showMessage(`Exported Game Engine Map (${filename})`, 'success');
    }

    /**
     * Renders all visible Tile Layers (including Dual-Grid, 47-tile, overlays, and Collection tiles)
     * and Object Group Layers onto an offscreen canvas and downloads a PNG image asynchronously via `toBlob()`.
     */
    function exportPNG() {
        const tileSize = state.TILE_SIZE || 32;
        const rawWorldW = Math.max(1, state.mapWidth * tileSize);
        const rawWorldH = Math.max(1, state.mapHeight * tileSize);
        const downscale = Math.min(1, MAX_EXPORT_PNG_PX / Math.max(rawWorldW, rawWorldH));

        const exportCanvas = document.createElement('canvas');
        exportCanvas.width = Math.max(1, Math.round(rawWorldW * downscale));
        exportCanvas.height = Math.max(1, Math.round(rawWorldH * downscale));
        const ctx = exportCanvas.getContext('2d');
        if (!ctx) return;
        ctx.imageSmoothingEnabled = false;
        if (downscale < 1 && typeof ctx.scale === 'function') {
            ctx.scale(downscale, downscale);
        }

        const { drawTileTransformed, drawCellOverlays, computeAlignedOrigin } = root.TileWeaver.rendering;
        const tilesetMap = new Map((state.tilesets || []).map(t => [t.id, t]));
        const animTileMap = new Map((state.animatedTiles || []).map(a => [a.id, a]));
        const exportNow = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now();
        const defaultTileset = (state.tilesets && state.tilesets[0]) || null;
        const drawDualSub = root.TileWeaver.autotile && root.TileWeaver.autotile.drawDualGridCellSubQuadrants;
        const drawAutoSub = root.TileWeaver.autotile && root.TileWeaver.autotile.drawAutotileCellSubQuadrants;

        (state.mapLayers || []).forEach((l, lIdx) => {
            if (!l || l.visible === false) return;
            ctx.globalAlpha = l.opacity !== undefined ? l.opacity : 1.0;

            if (l.type === 'objectgroup') {
                if (!Array.isArray(l.objects)) return;
                for (let oi = 0; oi < l.objects.length; oi++) {
                    const obj = l.objects[oi];
                    if (!obj || obj.visible === false) continue;
                    const isGid = Boolean(obj.gid && obj.gid > 0);
                    let renderedW = obj.width || tileSize;
                    let renderedH = obj.height || tileSize;

                    if (isGid) {
                        const unsigned = obj.gid >>> 0;
                        const decoded = decodeGidTransformFlags(unsigned);
                        let matchedTs = obj.tilesetId ? tilesetMap.get(obj.tilesetId) : null;
                        if (!matchedTs && Array.isArray(state.tilesets)) {
                            for (let s = state.tilesets.length - 1; s >= 0; s--) {
                                if (decoded.gid >= (state.tilesets[s].firstgid || 1)) {
                                    matchedTs = state.tilesets[s];
                                    break;
                                }
                            }
                        }
                        if (!matchedTs || matchedTs.isMissing) continue;

                        let drawImg = null;
                        let srcX = 0, srcY = 0, srcW = tileSize, srcH = tileSize;
                        let imgAnchor = '';
                        let anchorOffX = 0, anchorOffY = 0;

                        if (matchedTs.isCollection && Array.isArray(matchedTs.images)) {
                            const localId = Math.max(0, decoded.gid - (matchedTs.firstgid || 1));
                            const imgObj = (obj.imageId ? matchedTs.images.find(im => im.id === obj.imageId) : null) ||
                                           matchedTs.images.find(im => im.tileId === localId) ||
                                           matchedTs.images[localId];
                            if (imgObj && imgObj.image && imgObj.image.width > 0) {
                                drawImg = imgObj.image;
                                srcW = drawImg.naturalWidth || drawImg.width;
                                srcH = drawImg.naturalHeight || drawImg.height;
                                renderedW = obj.width || imgObj.width || srcW;
                                renderedH = obj.height || imgObj.height || srcH;
                                imgAnchor = imgObj.anchor || '';
                                anchorOffX = imgObj.anchorOffsetX || 0;
                                anchorOffY = imgObj.anchorOffsetY || 0;
                            }
                        } else if (matchedTs.image && matchedTs.image.width > 0) {
                            drawImg = matchedTs.image;
                            const tw = matchedTs.tilewidth || tileSize;
                            const th = matchedTs.tileheight || tileSize;
                            const margin = matchedTs.margin || 0;
                            const spacing = matchedTs.spacing || 0;
                            const cols = matchedTs.columns || Math.max(1, Math.floor((matchedTs.image.width - 2 * margin + spacing) / (tw + spacing)));
                            const localId = Math.max(0, decoded.gid - (matchedTs.firstgid || 1));
                            const tx = obj.tx !== undefined ? obj.tx : (localId % cols);
                            const ty = obj.ty !== undefined ? obj.ty : Math.floor(localId / cols);
                            srcX = margin + tx * (tw + spacing);
                            srcY = margin + ty * (th + spacing);
                            srcW = tw;
                            srcH = th;
                            renderedW = obj.width || tw;
                            renderedH = obj.height || th;
                        }

                        if (drawImg) {
                            const effectiveAlign = obj.alignment || matchedTs.objectalignment || imgAnchor || 'bottomleft';
                            const aligned = typeof computeAlignedOrigin === 'function'
                                ? computeAlignedOrigin(obj.x || 0, obj.y || 0, renderedW, renderedH, effectiveAlign)
                                : { x: obj.x || 0, y: (obj.y || 0) - renderedH };
                            drawTileTransformed(
                                ctx, drawImg, srcX, srcY, srcW, srcH,
                                aligned.x + anchorOffX, aligned.y + anchorOffY, renderedW, renderedH,
                                decoded.flipH, decoded.flipV, decoded.rotation || obj.rotation || 0
                            );
                        }
                    } else if (obj.text && ctx.fillText) {
                        const pxSize = obj.text.pixelsize || 16;
                        const family = obj.text.fontfamily || 'sans-serif';
                        ctx.font = `${obj.text.italic ? 'italic ' : ''}${obj.text.bold ? 'bold ' : ''}${pxSize}px ${family}`;
                        ctx.fillStyle = obj.text.color || '#ffffff';
                        ctx.textBaseline = 'top';
                        ctx.textAlign = 'left';
                        ctx.fillText(obj.text.text || '', obj.x || 0, obj.y || 0);
                    }
                }
                return;
            }

            if (!l.data) return;
            const hasDualGrid = Boolean(l.terrainVertices && typeof drawDualSub === 'function');

            for (let y = 0; y < state.mapHeight; y++) {
                const row = l.data[y];
                if (!row) continue;
                for (let x = 0; x < state.mapWidth; x++) {
                    const tile = row[x];
                    if (!tile) continue;

                    const destX = x * tileSize;
                    const destY = y * tileSize;

                    if (tile.isOverlayOnly || tile.tx < 0 || tile.ty < 0) {
                        if (tile.overlays && typeof drawCellOverlays === 'function') {
                            const fbTs = tilesetMap.get(tile.tilesetId) || defaultTileset;
                            drawCellOverlays(ctx, tile.overlays, destX, destY, tileSize, fbTs, tilesetMap, animTileMap, exportNow);
                        }
                        continue;
                    }

                    if (tile.animTileId) {
                        const anim = animTileMap.get(tile.animTileId);
                        if (anim && anim.frames && anim.frames.length > 0) {
                            const dur = anim.frameDurationMs || 250;
                            const frameIdx = Math.floor(exportNow / dur) % anim.frames.length;
                            const activeFrame = anim.frames[frameIdx];
                            const aTs = (anim.tilesetId ? tilesetMap.get(anim.tilesetId) : null) || defaultTileset;
                            if (aTs && aTs.image) {
                                const aM = aTs.margin || 0;
                                const aS = aTs.spacing || 0;
                                drawTileTransformed(
                                    ctx, aTs.image,
                                    aM + activeFrame.tx * (tileSize + aS), aM + activeFrame.ty * (tileSize + aS),
                                    tileSize, tileSize, destX, destY, tileSize, tileSize,
                                    tile.flipH, tile.flipV, tile.rotation
                                );
                                if (tile.overlays && typeof drawCellOverlays === 'function') {
                                    drawCellOverlays(ctx, tile.overlays, destX, destY, tileSize, aTs, tilesetMap, animTileMap, exportNow);
                                }
                                continue;
                            }
                        }
                    }

                    if (hasDualGrid && drawDualSub(ctx, lIdx, x, y, tile)) {
                        if (tile.overlays && typeof drawCellOverlays === 'function') {
                            const fbTs = tilesetMap.get(tile.tilesetId) || defaultTileset;
                            drawCellOverlays(ctx, tile.overlays, destX, destY, tileSize, fbTs, tilesetMap, animTileMap, exportNow);
                        }
                        continue;
                    }

                    const ts = tilesetMap.get(tile.tilesetId) || defaultTileset;
                    if (!ts || ts.isMissing) continue;

                    if (ts.isCollection && Array.isArray(ts.images)) {
                        const imgObj = ts.images.find(im => im.id === tile.imageId);
                        if (imgObj && imgObj.image && imgObj.image.width > 0) {
                            const destW = imgObj.width || tileSize;
                            const destH = imgObj.height || tileSize;
                            const anchor = String(imgObj.anchor || 'bottom-center').toLowerCase().replace(/[-_\s]/g, '');
                            let drawX = destX + (imgObj.anchorOffsetX || 0);
                            let drawY = destY + (imgObj.anchorOffsetY || 0);
                            if (anchor === 'bottomcenter' || anchor === 'bottom') {
                                drawX += (tileSize - destW) / 2;
                                drawY += tileSize - destH;
                            } else if (anchor === 'bottomleft') {
                                drawY += tileSize - destH;
                            } else if (anchor === 'center' || anchor === 'middle') {
                                drawX += (tileSize - destW) / 2;
                                drawY += (tileSize - destH) / 2;
                            } else if (anchor === 'topcenter' || anchor === 'top') {
                                drawX += (tileSize - destW) / 2;
                            }
                            drawTileTransformed(
                                ctx, imgObj.image, 0, 0, imgObj.image.naturalWidth || imgObj.image.width, imgObj.image.naturalHeight || imgObj.image.height,
                                drawX, drawY, destW, destH, tile.flipH, tile.flipV, tile.rotation
                            );
                            if (tile.overlays && typeof drawCellOverlays === 'function') {
                                drawCellOverlays(ctx, tile.overlays, destX, destY, tileSize, defaultTileset, tilesetMap, animTileMap, exportNow);
                            }
                        }
                        continue;
                    }

                    if (tile.autotileId && !tile.isStaticAutotile && typeof drawAutoSub === 'function') {
                        if (drawAutoSub(ctx, lIdx, x, y, tile, ts)) {
                            if (tile.overlays && typeof drawCellOverlays === 'function') {
                                drawCellOverlays(ctx, tile.overlays, destX, destY, tileSize, ts, tilesetMap, animTileMap, exportNow);
                            }
                            continue;
                        }
                    }

                    if (ts.image) {
                        const margin = ts.margin || 0;
                        const spacing = ts.spacing || 0;
                        const tw = ts.tilewidth || tileSize;
                        const th = ts.tileheight || tileSize;
                        const srcX = margin + (tile.tx || 0) * (tw + spacing);
                        const srcY = margin + (tile.ty || 0) * (th + spacing);

                        drawTileTransformed(
                            ctx, ts.image, srcX, srcY, tw, th,
                            destX, destY, tileSize, tileSize,
                            tile.flipH, tile.flipV, tile.rotation
                        );

                        if (tile.overlays && Array.isArray(tile.overlays)) {
                            if (typeof drawCellOverlays === 'function') {
                                drawCellOverlays(ctx, tile.overlays, destX, destY, tileSize, ts, tilesetMap, animTileMap, exportNow);
                            } else {
                                for (let oi = 0; oi < tile.overlays.length; oi++) {
                                    const ov = tile.overlays[oi];
                                    if (!ov) continue;
                                    const ovTs = (ov.tilesetId ? tilesetMap.get(ov.tilesetId) : null) || ts;
                                    if (ovTs && ovTs.image) {
                                        const ovM = ovTs.margin || 0;
                                        const ovS = ovTs.spacing || 0;
                                        const ovTw = ovTs.tilewidth || tileSize;
                                        const ovTh = ovTs.tileheight || tileSize;
                                        drawTileTransformed(
                                            ctx, ovTs.image,
                                            ovM + ov.tx * (ovTw + ovS), ovM + ov.ty * (ovTh + ovS), ovTw, ovTh,
                                            destX, destY, tileSize, tileSize,
                                            Boolean(ov.flipH), Boolean(ov.flipV), ov.rotation || 0
                                        );
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });

        ctx.globalAlpha = 1.0;
        const msg = downscale < 1
            ? `Exported PNG Render (clamped to ${exportCanvas.width}x${exportCanvas.height}px)`
            : 'Exported PNG Render';
        downloadCanvasPng(exportCanvas, 'map_render.png', msg);
    }

    function createMissingAssetPlaceholder(name, filename, width = 160, height = 160) {
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(width || 160, 160);
        canvas.height = Math.max(height || 160, 160);
        const ctx = canvas.getContext('2d');
        if (!ctx) return canvas;

        ctx.fillStyle = '#0f172a';
        if (ctx.fillRect) ctx.fillRect(0, 0, canvas.width, canvas.height);

        ctx.fillStyle = 'rgba(30, 41, 59, 0.6)';
        const tileSize = 32;
        for (let y = 0; y < canvas.height; y += tileSize) {
            for (let x = 0; x < canvas.width; x += tileSize) {
                if ((Math.floor(x / tileSize) + Math.floor(y / tileSize)) % 2 === 0) {
                    if (ctx.fillRect) ctx.fillRect(x, y, tileSize, tileSize);
                }
            }
        }

        ctx.strokeStyle = 'rgba(239, 68, 68, 0.6)';
        ctx.lineWidth = 2;
        if (ctx.strokeRect) ctx.strokeRect(2, 2, canvas.width - 4, canvas.height - 4);

        const centerX = canvas.width / 2;
        const centerY = canvas.height / 2;
        const boxW = Math.min(canvas.width - 20, 240);
        const boxH = 52;

        ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
        if (ctx.fillRect) ctx.fillRect(centerX - boxW / 2, centerY - boxH / 2, boxW, boxH);
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 1;
        if (ctx.strokeRect) ctx.strokeRect(centerX - boxW / 2, centerY - boxH / 2, boxW, boxH);

        ctx.fillStyle = '#f87171';
        ctx.font = 'bold 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (ctx.fillText) ctx.fillText(`Missing: ${filename}`, centerX, centerY - 10);

        ctx.fillStyle = '#94a3b8';
        ctx.font = '9px sans-serif';
        if (ctx.fillText) ctx.fillText(`Upload '${filename}' to display`, centerX, centerY + 10);

        return canvas;
    }

    /**
     * Collects parent layer IDs/names that retain live TileWeaver metadata so auto-synthesized
     * `.tmj` companion sub-layers (`__twSynthesizedSubLayer: true`) collapse cleanly on import (`[P0-3.1]`).
     */
    function collectParentLayerIdsWithLiveMeta(rawLayers) {
        const parentSet = new Set();
        if (!Array.isArray(rawLayers)) return parentSet;
        for (let i = 0; i < rawLayers.length; i++) {
            const rl = rawLayers[i];
            if (!rl) continue;
            let isSynth = false;
            let hasLiveMeta = Boolean(rl.elevationVertices || rl.terrainVertices);
            if (Array.isArray(rl.properties)) {
                for (let pi = 0; pi < rl.properties.length; pi++) {
                    const p = rl.properties[pi];
                    if (!p) continue;
                    if (p.name === '__twSynthesizedSubLayer' && (p.value === true || p.value === 'true')) {
                        isSynth = true;
                    } else if (
                        (p.name === 'elevationVertices' || p.name === 'twCellMeta' || p.name === 'terrainVertices') &&
                        p.value
                    ) {
                        hasLiveMeta = true;
                    }
                }
            }
            if (!isSynth && hasLiveMeta) {
                if (rl.id !== undefined) {
                    parentSet.add(String(rl.id));
                    parentSet.add('layer_' + rl.id);
                }
                if (rl.name) {
                    parentSet.add(String(rl.name));
                }
            }
        }
        return parentSet;
    }

    /**
     * Analyzes map JSON structure without mutating state, detecting embedded `__imageData` / `dataUrl`
     * so clean-session re-imports know which textures are already self-contained!
     */
    function analyzeMapJSON(data) {
        const w = data.width || data.mapWidth || 30;
        const h = data.height || data.mapHeight || 20;
        const ts = data.tilewidth || data.tileSize || 32;
        const cliffElev = root.TileWeaver.cliffElevation;
        const parentIds = collectParentLayerIdsWithLiveMeta(data.layers);
        const layersCount = Array.isArray(data.layers)
            ? data.layers.filter(l => !(cliffElev && typeof cliffElev.shouldSkipSynthesizedImportLayer === 'function' && cliffElev.shouldSkipSynthesizedImportLayer(l, parentIds))).length
            : 0;

        let autotilesCount = Array.isArray(data.autotiles) ? data.autotiles.length : 0;
        if (autotilesCount === 0 && Array.isArray(data.properties)) {
            const atProp = data.properties.find(p => p && p.name === 'autotiles');
            if (atProp && atProp.value) {
                try {
                    const parsed = typeof atProp.value === 'string' ? JSON.parse(atProp.value) : atProp.value;
                    if (Array.isArray(parsed)) autotilesCount = parsed.length;
                } catch (e) {}
            }
        }

        const embeddedAssetNames = new Set();
        if (Array.isArray(data.assets)) {
            data.assets.forEach(a => {
                if (a && a.dataUrl && a.filename) {
                    embeddedAssetNames.add(String(a.filename).split('/').pop().split('\\').pop().toLowerCase());
                }
            });
        }

        const requiredAssets = [];
        const seen = new Set();

        if (data.tilesets && Array.isArray(data.tilesets)) {
            data.tilesets.forEach((rawTs, idx) => {
                const tsProps = {};
                if (rawTs.properties && Array.isArray(rawTs.properties)) {
                    rawTs.properties.forEach(p => { tsProps[p.name] = p.value; });
                }
                const isCollection = tsProps.isCollection || rawTs.columns === 0 || (rawTs.tiles && rawTs.tiles.some(t => t.image)) || (rawTs.isCollection && Array.isArray(rawTs.images));
                const tsName = rawTs.name || `Tileset ${idx + 1}`;

                if (isCollection) {
                    const entries = (rawTs.tiles && Array.isArray(rawTs.tiles))
                        ? rawTs.tiles
                        : (rawTs.images && Array.isArray(rawTs.images) ? rawTs.images : []);
                    entries.forEach((tileEntry, tIdx) => {
                        const tProps = {};
                        if (tileEntry.properties && Array.isArray(tileEntry.properties)) {
                            tileEntry.properties.forEach(p => { tProps[p.name] = p.value; });
                        }
                        const imgPath = tileEntry.filename || tileEntry.image || tProps.filename || `${tsName}_${tIdx + 1}.png`;
                        const filename = imgPath.split('/').pop().split('\\').pop();
                        const fLower = filename.toLowerCase();
                        const hasEmbeddedData = Boolean(
                            (tileEntry.dataUrl && !String(tileEntry.dataUrl).startsWith('blob:')) ||
                            (tProps.__imageData && !String(tProps.__imageData).startsWith('blob:')) ||
                            embeddedAssetNames.has(fLower)
                        );
                        if (!seen.has(fLower)) {
                            seen.add(fLower);
                            requiredAssets.push({
                                name: tileEntry.name || tProps.name || filename.replace(/\.[^/.]+$/, ''),
                                filename,
                                isCollection: true,
                                hasEmbeddedData,
                                width: tileEntry.width || tileEntry.imagewidth || 32,
                                height: tileEntry.height || tileEntry.imageheight || 32
                            });
                        }
                    });
                } else {
                    const imgPath = rawTs.filename || rawTs.image || tsProps.filename || `${tsName.toLowerCase().replace(/\s+/g, '_')}.png`;
                    const filename = imgPath.split('/').pop().split('\\').pop();
                    const fLower = filename.toLowerCase();
                    const hasEmbeddedData = Boolean(
                        (rawTs.dataUrl && !String(rawTs.dataUrl).startsWith('blob:')) ||
                        (tsProps.__imageData && !String(tsProps.__imageData).startsWith('blob:')) ||
                        embeddedAssetNames.has(fLower)
                    );
                    if (!seen.has(fLower)) {
                        seen.add(fLower);
                        requiredAssets.push({
                            name: tsName,
                            filename,
                            isCollection: false,
                            hasEmbeddedData,
                            width: rawTs.imagewidth || 160,
                            height: rawTs.imageheight || 160
                        });
                    }
                }
            });
        }

        return {
            mapWidth: w,
            mapHeight: h,
            tileSize: ts,
            layersCount,
            autotilesCount,
            requiredAssets
        };
    }

    /**
     * Detects whether raw map JSON contains Ecological AI schema signals (`alpha_ground_set`, `basking_rock`, `aiMaterial`).
     */
    function detectEcologicalMapPayload(data, mapProps) {
        if (!data) return false;
        if (data.projectProfile === 'ecological' || (mapProps && mapProps.projectProfile === 'ecological')) {
            return true;
        }
        if (Array.isArray(data.tilesets)) {
            for (let i = 0; i < data.tilesets.length; i++) {
                const ts = data.tilesets[i];
                const n = String((ts && (ts.name || ts.filename || ts.image)) || '').toLowerCase();
                if (n.includes('alpha_ground_set') || n.includes('basking_rock')) return true;
                if (Array.isArray(ts && ts.tiles)) {
                    for (let j = 0; j < ts.tiles.length; j++) {
                        const t = ts.tiles[j];
                        const tn = String((t && (t.name || t.filename || t.image)) || '').toLowerCase();
                        if (tn.includes('basking_rock')) return true;
                        if (Array.isArray(t && t.properties) && t.properties.some(p => p && p.name === 'aiMaterial' && p.value)) {
                            return true;
                        }
                    }
                }
            }
        }
        return false;
    }

    /**
     * Parses an uploaded project JSON map file (Native JSON v3.3, Tiled TMJ, or Pre-Expanded 16px Sub-Grid).
     */
    async function importMapJSON(fileOrContent, assetFiles = [], onSuccess) {
        if (!fileOrContent) return;

        if (typeof assetFiles === 'function') {
            onSuccess = assetFiles;
            assetFiles = [];
        }

        let data = null;
        if (typeof fileOrContent === 'string') {
            try { data = JSON.parse(fileOrContent); } catch (e) { data = null; }
        } else if (fileOrContent && typeof fileOrContent === 'object') {
            if (fileOrContent.width || fileOrContent.mapWidth || fileOrContent.layers || fileOrContent.tilesets) {
                data = fileOrContent;
            } else if (typeof FileReader !== 'undefined') {
                try {
                    const text = await new Promise((resolve, reject) => {
                        const reader = new FileReader();
                        reader.onload = (e) => {
                            const res = (e && e.target && e.target.result !== undefined) ? e.target.result : (reader.result || e);
                            resolve(res);
                        };
                        reader.onerror = reject;
                        reader.readAsText(fileOrContent);
                    });
                    data = typeof text === 'string' ? JSON.parse(text) : text;
                } catch (e) {
                    if (fileOrContent._content) {
                        data = typeof fileOrContent._content === 'string' ? JSON.parse(fileOrContent._content) : fileOrContent._content;
                    }
                }
            } else if (fileOrContent._content) {
                data = typeof fileOrContent._content === 'string' ? JSON.parse(fileOrContent._content) : fileOrContent._content;
            }
        }

        try {
            if (!data || (!data.width && !data.mapWidth)) throw new Error('Invalid map structure');

            pushHistoryState();

            // 0. Pre-load Digital Asset Vault
            const restoredAssets = [];
            if (data.assets && Array.isArray(data.assets) && data.assets.length > 0) {
                for (let aIdx = 0; aIdx < data.assets.length; aIdx++) {
                    const rawAsset = data.assets[aIdx];
                    let assetImg = null;
                    if (rawAsset.dataUrl && !String(rawAsset.dataUrl).startsWith('blob:')) {
                        try { assetImg = await loadImageAsync(rawAsset.dataUrl); } catch (e) {}
                    }
                    if (!assetImg || assetImg.width === 0) {
                        const assetPath = rawAsset.relativePath || `assets/${rawAsset.filename}`;
                        try { assetImg = await loadImageAsync(assetPath); } catch (e) {}
                    }
                    if (!assetImg || assetImg.width === 0) {
                        assetImg = createPlaceholderImage(rawAsset.width || 32, rawAsset.height || 32);
                    }

                    restoredAssets.push({
                        id: rawAsset.id || `asset_${aIdx + 1}`,
                        name: rawAsset.name,
                        filename: rawAsset.filename,
                        relativePath: rawAsset.relativePath || `assets/${rawAsset.filename}`,
                        width: rawAsset.width || (assetImg ? assetImg.width : 32),
                        height: rawAsset.height || (assetImg ? assetImg.height : 32),
                        sizeBytes: rawAsset.sizeBytes || 0,
                        mimeType: rawAsset.mimeType || 'image/png',
                        tags: rawAsset.tags || [],
                        assignedTilesetIds: rawAsset.assignedTilesetIds || [],
                        createdAt: rawAsset.createdAt || new Date().toISOString(),
                        updatedAt: rawAsset.updatedAt || new Date().toISOString(),
                        dataUrl: rawAsset.dataUrl || '',
                        image: assetImg
                    });
                }
            }

            if (assetFiles && Array.isArray(assetFiles) && assetFiles.length > 0) {
                for (const aFile of assetFiles) {
                    if ((typeof File !== 'undefined' && aFile instanceof File) || (typeof Blob !== 'undefined' && aFile instanceof Blob)) {
                        try {
                            const dataUrl = await new Promise((res, rej) => {
                                const fr = new FileReader();
                                fr.onload = () => res(fr.result);
                                fr.onerror = rej;
                                fr.readAsDataURL(aFile);
                            });
                            const img = await loadImageAsync(dataUrl);
                            const rec = root.TileWeaver.stateModule.createNewAssetRecord(
                                (aFile.name || 'asset').replace(/\.[^/.]+$/, ''),
                                aFile.name || 'asset.png',
                                img,
                                dataUrl,
                                aFile.size,
                                aFile.type,
                                ['imported'],
                                []
                            );
                            const existingIdx = restoredAssets.findIndex(a => (a.filename || '').toLowerCase() === (rec.filename || '').toLowerCase());
                            if (existingIdx >= 0) restoredAssets[existingIdx] = rec;
                            else restoredAssets.push(rec);
                        } catch (e) {
                            console.warn('Failed to pre-load imported asset file:', aFile, e);
                        }
                    } else if (aFile && aFile.image) {
                        const existingIdx = restoredAssets.findIndex(a => a.id === aFile.id || ((a.filename || '').toLowerCase() === (aFile.filename || '').toLowerCase()));
                        if (existingIdx >= 0) restoredAssets[existingIdx] = aFile;
                        else restoredAssets.push(aFile);
                    }
                }
            }

            if (restoredAssets.length > 0) {
                state.assets = restoredAssets;
                state.activeAssetId = state.assets[0].id;
            }

            const assetById = new Map();
            const assetByFilenameLower = new Map();
            const assetByNameLower = new Map();
            const assetByBaseLower = new Map();

            (state.assets || []).forEach(a => {
                if (a.id) assetById.set(a.id, a);
                if (a.filename) {
                    const fLower = a.filename.split('/').pop().split('\\').pop().toLowerCase();
                    assetByFilenameLower.set(fLower, a);
                    assetByBaseLower.set(fLower.replace(/\.[^/.]+$/, ''), a);
                }
                if (a.name) {
                    const nLower = a.name.toLowerCase();
                    assetByNameLower.set(nLower, a);
                    assetByBaseLower.set(nLower, a);
                }
            });

            const mapProps = {};
            if (data.properties && Array.isArray(data.properties)) {
                data.properties.forEach(p => { mapProps[p.name] = p.value; });
            }

            const isEcologicalImport = detectEcologicalMapPayload(data, mapProps);
            if (isEcologicalImport) {
                state.projectProfile = 'ecological';
            } else if (data.projectProfile === 'standard' || mapProps.projectProfile === 'standard') {
                state.projectProfile = 'standard';
            }

            const isPreExpandedSubGrid = !!(mapProps.isPreExpandedSubGrid || (data.properties && data.properties.some(p => p.name === 'isPreExpandedSubGrid' && (p.value === true || p.value === 'true'))));
            const baseTileSize = parseInt(mapProps.baseTileSize, 10) || (isPreExpandedSubGrid ? 32 : (data.tilewidth || data.tileSize || 32));

            if (isPreExpandedSubGrid) {
                state.mapWidth = Math.floor((data.width || data.mapWidth) / 2);
                state.mapHeight = Math.floor((data.height || data.mapHeight) / 2);
                state.TILE_SIZE = baseTileSize;
            } else {
                state.mapWidth = data.width || data.mapWidth;
                state.mapHeight = data.height || data.mapHeight;
                state.TILE_SIZE = data.tilewidth || data.tileSize || 32;
            }
            state.tiledversion = data.tiledversion || '1.10.0';
            state.mapVersion = data.version || '1.10';
            state.orientation = data.orientation || 'orthogonal';
            state.renderorder = data.renderorder || 'right-down';
            state.compressionlevel = data.compressionlevel !== undefined ? data.compressionlevel : -1;
            state.infinite = !!data.infinite;
            state.nextlayerid = data.nextlayerid || 1;
            state.nextobjectid = data.nextobjectid || 1;
            if (mapProps.cliffBrushHeight !== undefined || data.cliffBrushHeight !== undefined) {
                const parsedCliffH = parseInt(mapProps.cliffBrushHeight !== undefined ? mapProps.cliffBrushHeight : data.cliffBrushHeight, 10);
                if (parsedCliffH >= 1 && parsedCliffH <= 8) state.cliffBrushHeight = parsedCliffH;
            }
            if (mapProps.cliffEdgeMode !== undefined || data.cliffEdgeMode !== undefined) {
                const parsedEdge = String(mapProps.cliffEdgeMode !== undefined ? mapProps.cliffEdgeMode : data.cliffEdgeMode);
                if (parsedEdge === 'terrace' || parsedEdge === 'sheer') state.cliffEdgeMode = parsedEdge;
            }
            state._alphaEcologicalSwatchesSeeded = null;
            state.materials = [];
            state.autotiles = [];
            state.animatedTiles = [];

            if (mapProps.twManualPassabilityGrid !== undefined) {
                state.passabilityGrid = typeof mapProps.twManualPassabilityGrid === 'string'
                    ? JSON.parse(mapProps.twManualPassabilityGrid)
                    : mapProps.twManualPassabilityGrid;
            } else if (mapProps.passabilityGrid) {
                state.passabilityGrid = typeof mapProps.passabilityGrid === 'string' ? JSON.parse(mapProps.passabilityGrid) : mapProps.passabilityGrid;
            } else if (data.passabilityGrid) {
                state.passabilityGrid = data.passabilityGrid;
            } else {
                state.passabilityGrid = null;
            }

            if (mapProps.regionGrid) {
                state.regionGrid = typeof mapProps.regionGrid === 'string' ? JSON.parse(mapProps.regionGrid) : mapProps.regionGrid;
            } else if (data.regionGrid) {
                state.regionGrid = data.regionGrid;
            } else {
                state.regionGrid = null;
            }

            if (!state.passabilityGrid || !Array.isArray(state.passabilityGrid) || state.passabilityGrid.length !== state.mapHeight) {
                state.passabilityGrid = Array.from({ length: state.mapHeight }, () => new Array(state.mapWidth).fill(0));
            }
            if (!state.regionGrid || !Array.isArray(state.regionGrid) || state.regionGrid.length !== state.mapHeight) {
                state.regionGrid = Array.from({ length: state.mapHeight }, () => new Array(state.mapWidth).fill(0));
            }

            if (mapProps.autotiles) {
                state.autotiles = typeof mapProps.autotiles === 'string' ? JSON.parse(mapProps.autotiles) : mapProps.autotiles;
            } else if (data.autotiles) {
                state.autotiles = data.autotiles;
            }
            if (root.TileWeaver.stateModule && typeof root.TileWeaver.stateModule.sanitizeAutotileIds === 'function') {
                root.TileWeaver.stateModule.sanitizeAutotileIds();
            }

            if (mapProps.animatedTiles) {
                state.animatedTiles = typeof mapProps.animatedTiles === 'string' ? JSON.parse(mapProps.animatedTiles) : mapProps.animatedTiles;
            } else if (data.animatedTiles) {
                state.animatedTiles = data.animatedTiles;
            }

            if (mapProps.materials) {
                state.materials = typeof mapProps.materials === 'string' ? JSON.parse(mapProps.materials) : mapProps.materials;
            } else if (data.materials) {
                state.materials = data.materials;
            }
            if (Array.isArray(state.materials) && state.materials.some(m => m && m.aiMaterial)) {
                state.projectProfile = 'ecological';
            }

            // 3. Restore Embedded Tilesets & Match Assets Image Files (including __imageData fallback!)
            const loadedTilesets = [];
            let matchedAssetsCount = 0;

            if (data.tilesets && Array.isArray(data.tilesets)) {
                for (let i = 0; i < data.tilesets.length; i++) {
                    const rawTs = data.tilesets[i];
                    const tsProps = {};
                    if (rawTs.properties && Array.isArray(rawTs.properties)) {
                        rawTs.properties.forEach(p => { tsProps[p.name] = p.value; });
                    }

                    const tilesetId = tsProps.tilesetId || rawTs.id || `ts_${i + 1}`;
                    const tsName = rawTs.name || `Tileset ${i + 1}`;
                    const isCollection = tsProps.isCollection || rawTs.columns === 0 || (rawTs.tiles && rawTs.tiles.some(t => t.image)) || (rawTs.isCollection && Array.isArray(rawTs.images));

                    const rawFilename = rawTs.filename || rawTs.image || tsProps.filename || `${tsName.toLowerCase().replace(/\s+/g, '_')}.png`;
                    const filename = rawFilename ? rawFilename.split('/').pop().split('\\').pop() : `${tsName.toLowerCase().replace(/\s+/g, '_')}.png`;
                    const imgPath = rawTs.imagePath || rawTs.image || tsProps.filename || (filename.startsWith('assets/') ? filename : `assets/${filename}`);

                    let loadedImage = null;
                    let matchedAssetId = null;
                    let isMissing = false;
                    let resolvedSheetDataUrl = '';

                    if (!isCollection) {
                        const filenameLower = filename.toLowerCase();
                        const tsNameLower = tsName.toLowerCase();
                        const baseLower = filenameLower.replace(/\.[^/.]+$/, '');

                        const matchedAsset = (rawTs.assetId && assetById.get(rawTs.assetId)) ||
                            (state.assets || []).find(a => a.assignedTilesetIds && a.assignedTilesetIds.includes(tilesetId)) ||
                            assetByFilenameLower.get(filenameLower) ||
                            assetByNameLower.get(tsNameLower) ||
                            assetByBaseLower.get(baseLower);

                        const embeddedDataUrl = (rawTs.dataUrl && !String(rawTs.dataUrl).startsWith('blob:'))
                            ? rawTs.dataUrl
                            : ((tsProps.__imageData && !String(tsProps.__imageData).startsWith('blob:')) ? tsProps.__imageData : '');

                        if (matchedAsset && matchedAsset.image) {
                            loadedImage = matchedAsset.image;
                            matchedAssetId = matchedAsset.id;
                            resolvedSheetDataUrl = matchedAsset.dataUrl || embeddedDataUrl;
                            isMissing = false;
                            matchedAssetsCount++;
                            if (!matchedAsset.assignedTilesetIds) matchedAsset.assignedTilesetIds = [];
                            if (!matchedAsset.assignedTilesetIds.includes(tilesetId)) matchedAsset.assignedTilesetIds.push(tilesetId);
                        } else if (embeddedDataUrl) {
                            try {
                                loadedImage = await loadImageAsync(embeddedDataUrl);
                                resolvedSheetDataUrl = embeddedDataUrl;
                                isMissing = false;
                                matchedAssetsCount++;
                            } catch (e) {
                                loadedImage = createMissingAssetPlaceholder(tsName, filename, rawTs.imagewidth || 160, rawTs.imageheight || 160);
                                isMissing = true;
                            }
                        } else {
                            loadedImage = createMissingAssetPlaceholder(tsName, filename, rawTs.imagewidth || 160, rawTs.imageheight || 160);
                            matchedAssetId = null;
                            isMissing = true;
                        }
                    }

                    const isSubQuadrant16 = !isCollection && (!!tsProps.isSubQuadrant16 || (isPreExpandedSubGrid && (rawTs.tilewidth === Math.floor(baseTileSize / 2) || rawTs.tilewidth === 16)));
                    const nativeTileW = !isCollection ? (tsProps.origTileWidth ? parseInt(tsProps.origTileWidth, 10) : (isSubQuadrant16 ? baseTileSize : (rawTs.tilewidth || rawTs.tileSize || state.TILE_SIZE))) : (rawTs.tilewidth || state.TILE_SIZE);
                    const nativeTileH = !isCollection ? (tsProps.origTileHeight ? parseInt(tsProps.origTileHeight, 10) : (isSubQuadrant16 ? baseTileSize : (rawTs.tileheight || rawTs.tileSize || state.TILE_SIZE))) : (rawTs.tileheight || state.TILE_SIZE);
                    const nativeMargin = !isCollection ? (tsProps.origMargin !== undefined ? parseInt(tsProps.origMargin, 10) : (rawTs.margin || 0)) : (rawTs.margin || 0);
                    const nativeSpacing = !isCollection ? (tsProps.origSpacing !== undefined ? parseInt(tsProps.origSpacing, 10) : (rawTs.spacing || 0)) : (rawTs.spacing || 0);
                    const nativeCols = !isCollection
                        ? (tsProps.origColumns
                            ? parseInt(tsProps.origColumns, 10)
                            : (isSubQuadrant16 && rawTs.columns
                                ? Math.floor(rawTs.columns / 2)
                                : (rawTs.columns !== undefined
                                    ? rawTs.columns
                                    : (loadedImage ? Math.max(1, Math.floor((loadedImage.width - 2 * nativeMargin + nativeSpacing) / (nativeTileW + nativeSpacing))) : 5))))
                        : 0;

                    const tileProperties = Object.assign({}, rawTs.tileProperties || {});
                    if (!isCollection && rawTs.tiles && Array.isArray(rawTs.tiles)) {
                        const rawColsForTiles = rawTs.columns || nativeCols || 5;
                        const divFactor = isSubQuadrant16 ? 2 : 1;
                        rawTs.tiles.forEach(t => {
                            const rawTx = t.id % rawColsForTiles;
                            const rawTy = Math.floor(t.id / rawColsForTiles);
                            const tx = Math.floor(rawTx / divFactor);
                            const ty = Math.floor(rawTy / divFactor);

                            if (t.properties && Array.isArray(t.properties)) {
                                const propObj = {};
                                t.properties.forEach(p => {
                                    if (p.name !== 'animId' && p.name !== 'animName') {
                                        propObj[p.name] = p.value;
                                    }
                                });
                                if (Object.keys(propObj).length > 0) {
                                    tileProperties[`${tx}_${ty}`] = propObj;
                                }
                            }

                            // Reconstruct standard Tiled animations if not already in state.animatedTiles
                            if (Array.isArray(t.animation) && t.animation.length > 0) {
                                const tPropsMap = {};
                                if (Array.isArray(t.properties)) {
                                    t.properties.forEach(p => { tPropsMap[p.name] = p.value; });
                                }
                                const animId = tPropsMap.animId || `anim_${tilesetId}_${tx}_${ty}`;
                                if (!state.animatedTiles.some(a => a.id === animId)) {
                                    const frames = t.animation.map(fr => {
                                        const fRawTx = fr.tileid % rawColsForTiles;
                                        const fRawTy = Math.floor(fr.tileid / rawColsForTiles);
                                        return {
                                            tx: Math.floor(fRawTx / divFactor),
                                            ty: Math.floor(fRawTy / divFactor)
                                        };
                                    });
                                    state.animatedTiles.push({
                                        id: animId,
                                        name: tPropsMap.animName || `${tsName} Anim (${tx},${ty})`,
                                        tilesetId,
                                        frames,
                                        frameDurationMs: t.animation[0].duration || 250
                                    });
                                }
                            }
                        });
                    }

                    if (rawTs.wangsets && Array.isArray(rawTs.wangsets)) {
                        rawTs.wangsets.forEach(w => {
                            const wProps = {};
                            if (w.properties && Array.isArray(w.properties)) {
                                w.properties.forEach(p => { wProps[p.name] = p.value; });
                            }
                            if (wProps.autotileId && wProps.mapping) {
                                const exists = (state.autotiles || []).find(a => a.id === wProps.autotileId);
                                if (!exists) {
                                    state.autotiles.push({
                                        id: wProps.autotileId,
                                        name: w.name,
                                        mode: wProps.mode || '9slice',
                                        tilesetId,
                                        isCliff: !!wProps.isCliff,
                                        mat1Name: wProps.mat1Name || (w.wangcolors && w.wangcolors[0] ? w.wangcolors[0].name : 'Base Material'),
                                        mat2Name: wProps.mat2Name || (w.wangcolors && w.wangcolors[1] ? w.wangcolors[1].name : 'Overlay Material'),
                                        mapping: typeof wProps.mapping === 'string' ? JSON.parse(wProps.mapping) : wProps.mapping
                                    });
                                }
                            }
                        });
                    }

                    if (isCollection) {
                        const collTs = root.TileWeaver.stateModule.createNewCollectionTileset(tsName);
                        collTs.id = tilesetId;
                        collTs.firstgid = rawTs.firstgid !== undefined ? rawTs.firstgid : 1;
                        if (rawTs.tilewidth) collTs.tilewidth = rawTs.tilewidth;
                        if (rawTs.tileheight) collTs.tileheight = rawTs.tileheight;
                        if (rawTs.columns !== undefined) collTs.columns = rawTs.columns;
                        if (rawTs.tilecount !== undefined) collTs.tilecount = rawTs.tilecount;
                        collTs.imagePath = imgPath;

                        const rawImages = (rawTs.images && Array.isArray(rawTs.images))
                            ? rawTs.images
                            : (rawTs.tiles && Array.isArray(rawTs.tiles) ? rawTs.tiles : []);

                        for (let tIdx = 0; tIdx < rawImages.length; tIdx++) {
                            const tileEntry = rawImages[tIdx];
                            const tileEntryProps = {};
                            if (tileEntry.properties && Array.isArray(tileEntry.properties)) {
                                tileEntry.properties.forEach(p => { tileEntryProps[p.name] = p.value; });
                            }

                            const rawImgPath = tileEntry.filename || tileEntry.image || tileEntryProps.filename || `${tsName}_${tIdx}.png`;
                            const collFilename = rawImgPath.split('/').pop().split('\\').pop();
                            const filenameLower = collFilename.toLowerCase();
                            const entryName = tileEntry.name || tileEntryProps.name || collFilename.replace(/\.[^/.]+$/, '');
                            const nameLower = entryName.toLowerCase();
                            const baseLower = filenameLower.replace(/\.[^/.]+$/, '');

                            let loadedCollImage = null;
                            let collAssetId = null;
                            let collMissing = false;

                            const matchedAsset = (tileEntry.assetId && assetById.get(tileEntry.assetId)) ||
                                (tileEntryProps.imageId && assetById.get(tileEntryProps.imageId)) ||
                                (state.assets || []).find(a => a.assignedTilesetIds && a.assignedTilesetIds.includes(tilesetId) && (a.name === entryName || a.filename === collFilename)) ||
                                assetByFilenameLower.get(filenameLower) ||
                                assetByNameLower.get(nameLower) ||
                                assetByBaseLower.get(baseLower);

                            const embeddedCollDataUrl = (tileEntry.dataUrl && !String(tileEntry.dataUrl).startsWith('blob:'))
                                ? tileEntry.dataUrl
                                : ((tileEntryProps.__imageData && !String(tileEntryProps.__imageData).startsWith('blob:')) ? tileEntryProps.__imageData : '');

                            if (matchedAsset && matchedAsset.image) {
                                loadedCollImage = matchedAsset.image;
                                collAssetId = matchedAsset.id;
                                collMissing = false;
                                matchedAssetsCount++;
                                if (!matchedAsset.assignedTilesetIds) matchedAsset.assignedTilesetIds = [];
                                if (!matchedAsset.assignedTilesetIds.includes(tilesetId)) matchedAsset.assignedTilesetIds.push(tilesetId);
                            } else if (embeddedCollDataUrl) {
                                try {
                                    loadedCollImage = await loadImageAsync(embeddedCollDataUrl);
                                    collMissing = false;
                                    matchedAssetsCount++;
                                } catch (e) {
                                    loadedCollImage = createMissingAssetPlaceholder(entryName, collFilename, tileEntry.width || tileEntry.imagewidth || state.TILE_SIZE, tileEntry.height || tileEntry.imageheight || state.TILE_SIZE);
                                    collMissing = true;
                                }
                            } else {
                                loadedCollImage = createMissingAssetPlaceholder(entryName, collFilename, tileEntry.width || tileEntry.imagewidth || state.TILE_SIZE, tileEntry.height || tileEntry.imageheight || state.TILE_SIZE);
                                collAssetId = null;
                                collMissing = true;
                            }

                            const anchor = tileEntry.anchor || tileEntryProps.anchor || 'bottom-center';
                            const imgObj = root.TileWeaver.stateModule.addCollectionImage(
                                collTs,
                                entryName,
                                collFilename,
                                loadedCollImage,
                                matchedAsset ? matchedAsset.dataUrl : embeddedCollDataUrl,
                                anchor
                            );
                            if (imgObj) {
                                imgObj.tileId = typeof tileEntry.tileId === 'number' ? tileEntry.tileId : (typeof tileEntry.id === 'number' ? tileEntry.id : tIdx);
                                imgObj.assetId = collAssetId;
                                imgObj.isMissing = collMissing;
                                if (tileEntry.id || tileEntryProps.imageId) {
                                    imgObj.id = tileEntry.id || tileEntryProps.imageId;
                                }
                                if (tileEntry.anchorOffsetX !== undefined) imgObj.anchorOffsetX = tileEntry.anchorOffsetX;
                                if (tileEntry.anchorOffsetY !== undefined) imgObj.anchorOffsetY = tileEntry.anchorOffsetY;
                                imgObj.imagePath = rawImgPath;

                                const cleanEntryProps = Object.assign({}, tileEntry.tileProperties || tileEntryProps || {});
                                delete cleanEntryProps.__imageData;
                                if (state.projectProfile === 'ecological' && (nameLower === 'basking_rock' || filenameLower.includes('basking_rock'))) {
                                    if (cleanEntryProps.blocked === undefined) cleanEntryProps.blocked = false;
                                    if (cleanEntryProps.sunlit === undefined) cleanEntryProps.sunlit = true;
                                    if (!cleanEntryProps.aiMaterial) cleanEntryProps.aiMaterial = 'sunbathing_spot';
                                }
                                if (Object.keys(cleanEntryProps).length > 0) {
                                    imgObj.tileProperties = JSON.parse(JSON.stringify(cleanEntryProps));
                                }
                            }
                        }
                        collTs.isMissing = collTs.images.length > 0 && collTs.images.every(img => img.isMissing);
                        if (rawTs.objectalignment) collTs.objectalignment = rawTs.objectalignment;
                        if (rawTs.fillmode) collTs.fillmode = rawTs.fillmode;
                        if (rawTs.tilerendersize) collTs.tilerendersize = rawTs.tilerendersize;
                        if (rawTs.grid) collTs.grid = rawTs.grid;
                        loadedTilesets.push(collTs);
                    } else {
                        const nativeTileCount = tsProps.origTileCount
                            ? parseInt(tsProps.origTileCount, 10)
                            : (isSubQuadrant16 && rawTs.tilecount
                                ? Math.floor(rawTs.tilecount / 4)
                                : (rawTs.tilecount !== undefined
                                    ? rawTs.tilecount
                                    : (nativeCols * (loadedImage ? Math.max(1, Math.floor((loadedImage.height - 2 * nativeMargin + nativeSpacing) / (nativeTileH + nativeSpacing))) : 1))));

                        const gridTs = {
                            id: tilesetId,
                            name: tsName,
                            filename,
                            assetId: matchedAssetId,
                            isMissing,
                            imagePath: imgPath,
                            firstgid: rawTs.firstgid !== undefined ? rawTs.firstgid : 1,
                            tilewidth: nativeTileW,
                            tileheight: nativeTileH,
                            imagewidth: rawTs.imagewidth || (loadedImage ? loadedImage.width : 160),
                            imageheight: rawTs.imageheight || (loadedImage ? loadedImage.height : 160),
                            columns: nativeCols,
                            rawColumns: rawTs.columns,
                            tilecount: nativeTileCount,
                            tiles: rawTs.tiles || [],
                            image: loadedImage,
                            dataUrl: resolvedSheetDataUrl,
                            _cachedImageRef: resolvedSheetDataUrl ? loadedImage : undefined,
                            margin: nativeMargin,
                            spacing: nativeSpacing,
                            isSubQuadrant16,
                            tileProperties
                        };
                        if (rawTs.objectalignment) gridTs.objectalignment = rawTs.objectalignment;
                        if (rawTs.fillmode) gridTs.fillmode = rawTs.fillmode;
                        if (rawTs.tilerendersize) gridTs.tilerendersize = rawTs.tilerendersize;
                        if (rawTs.grid) gridTs.grid = rawTs.grid;
                        loadedTilesets.push(gridTs);
                    }
                }
            }

            if (loadedTilesets.length > 0) {
                state.tilesets = loadedTilesets;
                state.activeTilesetIndex = 0;
            }

            if (state.tilesets.length > 0) {
                const defaultGridTs = state.tilesets.find(t => !t.isCollection) || state.tilesets[0];
                const tsByNameLower = new Map(state.tilesets.map(t => [String(t.name || '').toLowerCase(), t]));
                if (state.autotiles && Array.isArray(state.autotiles)) {
                    state.autotiles.forEach(at => {
                        if (!state.tilesets.some(t => t.id === at.tilesetId)) {
                            const byName = at.tilesetName ? tsByNameLower.get(String(at.tilesetName).toLowerCase()) : null;
                            at.tilesetId = byName ? byName.id : defaultGridTs.id;
                        }
                    });
                }
                if (state.materials && Array.isArray(state.materials)) {
                    state.materials.forEach(m => {
                        if (!state.tilesets.some(t => t.id === m.tilesetId)) {
                            const byName = m.tilesetName ? tsByNameLower.get(String(m.tilesetName).toLowerCase()) : null;
                            m.tilesetId = byName ? byName.id : defaultGridTs.id;
                        }
                    });
                }
            }

            // Build lookup from `(tilesetId:tx_ty)` -> `animTileId` for external Tiled animated tiles
            const animByFirstFrame = new Map();
            (state.animatedTiles || []).forEach(anim => {
                if (anim && anim.tilesetId && Array.isArray(anim.frames) && anim.frames.length > 0) {
                    animByFirstFrame.set(`${anim.tilesetId}:${anim.frames[0].tx}_${anim.frames[0].ty}`, anim.id);
                }
            });

            // 4. Restore Layers & Decode Bitwise GIDs
            if (data.layers && Array.isArray(data.layers)) {
                const sortedTilesets = [...state.tilesets].sort((a, b) => (b.firstgid || 1) - (a.firstgid || 1));
                const collectionImageMaps = new Map();
                state.tilesets.forEach(ts => {
                    if (ts.isCollection && Array.isArray(ts.images)) {
                        const imgMap = new Map();
                        ts.images.forEach((img, idx) => {
                            if (img.tileId !== undefined) imgMap.set(`tileId_${img.tileId}`, img);
                            if (img.id !== undefined) imgMap.set(`id_${img.id}`, img);
                            imgMap.set(`idx_${idx}`, img);
                        });
                        collectionImageMaps.set(ts.id, imgMap);
                    }
                });

                const cliffElev = root.TileWeaver.cliffElevation;
                const parentIdsWithLiveMeta = collectParentLayerIdsWithLiveMeta(data.layers);
                const logicalRawLayers = data.layers.filter(rawL => !(
                    cliffElev &&
                    typeof cliffElev.shouldSkipSynthesizedImportLayer === 'function' &&
                    cliffElev.shouldSkipSynthesizedImportLayer(rawL, parentIdsWithLiveMeta)
                ));

                state.mapLayers = logicalRawLayers.map((l, lIdx) => {
                    const layerProps = {};
                    if (l.properties && Array.isArray(l.properties)) {
                        l.properties.forEach(p => { layerProps[p.name] = p.value; });
                    }

                    if (l.type === 'objectgroup') {
                        const layerObj = root.TileWeaver.stateModule.createNewLayerObject(l.name, 'objectgroup');
                        layerObj.id = l.id || 'layer_' + (lIdx + 1);
                        layerObj.visible = l.visible !== undefined ? l.visible : true;
                        layerObj.opacity = l.opacity !== undefined ? l.opacity : 1.0;
                        layerObj.x = l.x !== undefined ? l.x : 0;
                        layerObj.y = l.y !== undefined ? l.y : 0;
                        layerObj.locked = !!layerProps.locked;
                        layerObj.draworder = l.draworder || 'topdown';
                        layerObj.objects = (l.objects || []).map(obj => {
                            const customProps = {};
                            if (obj.custom && typeof obj.custom === 'object') {
                                Object.assign(customProps, obj.custom);
                            }
                            if (Array.isArray(obj.properties)) {
                                obj.properties.forEach(p => {
                                    if (p && p.name && customProps[p.name] === undefined) {
                                        customProps[p.name] = p.value;
                                    }
                                });
                            }

                            let tilesetId = obj.tilesetId || undefined;
                            let imageId = obj.imageId || undefined;
                            let tx = obj.tx !== undefined ? obj.tx : undefined;
                            let ty = obj.ty !== undefined ? obj.ty : undefined;
                            let localTileId = obj.localTileId !== undefined ? obj.localTileId : undefined;

                            if (obj.gid) {
                                const rawGid = (obj.gid >>> 0) & 0x1FFFFFFF;
                                let matchedTs = sortedTilesets[0];
                                for (let tsIdx = 0; tsIdx < sortedTilesets.length; tsIdx++) {
                                    if (rawGid >= (sortedTilesets[tsIdx].firstgid || 1)) {
                                        matchedTs = sortedTilesets[tsIdx];
                                        break;
                                    }
                                }

                                if (matchedTs) {
                                    tilesetId = matchedTs.id;
                                    const diff = Math.max(0, rawGid - (matchedTs.firstgid || 1));
                                    if (matchedTs.isCollection && matchedTs.images) {
                                        const imgMap = collectionImageMaps.get(matchedTs.id);
                                        const imgObj = (imgMap ? (imgMap.get(`tileId_${diff}`) || imgMap.get(`id_${diff}`) || imgMap.get(`idx_${diff}`)) : null) ||
                                                       matchedTs.images[diff] ||
                                                       matchedTs.images[0];
                                        if (imgObj) {
                                            imageId = imgObj.id;
                                            localTileId = typeof imgObj.tileId === 'number' ? imgObj.tileId : matchedTs.images.indexOf(imgObj);
                                        } else {
                                            localTileId = diff;
                                        }
                                    } else if (isPreExpandedSubGrid && (matchedTs.isSubQuadrant16 || matchedTs.tilewidth === 16)) {
                                        const rawCols = matchedTs.rawColumns || ((matchedTs.columns || 1) * 2);
                                        const subTx = diff % rawCols;
                                        const subTy = Math.floor(diff / rawCols);
                                        tx = Math.floor(subTx / 2);
                                        ty = Math.floor(subTy / 2);
                                        localTileId = ty * (matchedTs.columns || 1) + tx;
                                    } else {
                                        const tsCols = matchedTs.columns || 1;
                                        localTileId = diff;
                                        tx = diff % tsCols;
                                        ty = Math.floor(diff / tsCols);
                                    }
                                }
                            }

                            const importedObjProps = obj.properties ? JSON.parse(JSON.stringify(obj.properties)) : [];
                            const lowerObjName = String(obj.name || '').trim().toLowerCase();
                            if (state.projectProfile === 'ecological' && (lowerObjName === 'basking_rock' || lowerObjName.includes('basking_rock'))) {
                                if (customProps.blocked === undefined) customProps.blocked = false;
                                if (customProps.sunlit === undefined) customProps.sunlit = true;
                                if (!customProps.aiMaterial) customProps.aiMaterial = 'sunbathing_spot';
                                [['blocked', 'bool', customProps.blocked], ['sunlit', 'bool', customProps.sunlit], ['aiMaterial', 'string', customProps.aiMaterial]].forEach(([k, t, v]) => {
                                    if (!importedObjProps.some(p => p && p.name === k)) {
                                        importedObjProps.push({ name: k, type: t, value: v });
                                    }
                                });
                            }

                            return {
                                id: obj.id,
                                name: obj.name || '',
                                type: obj.type || obj.class || '',
                                x: obj.x || 0,
                                y: obj.y || 0,
                                width: obj.width || 0,
                                height: obj.height || 0,
                                rotation: obj.rotation || 0,
                                gid: obj.gid || null,
                                alignment: obj.alignment || undefined,
                                tilesetId,
                                imageId,
                                tx,
                                ty,
                                localTileId,
                                ellipse: obj.ellipse || undefined,
                                point: obj.point || undefined,
                                polygon: obj.polygon || undefined,
                                polyline: obj.polyline || undefined,
                                text: obj.text || undefined,
                                visible: obj.visible !== undefined ? obj.visible : true,
                                opacity: obj.opacity !== undefined ? obj.opacity : 1.0,
                                custom: customProps,
                                properties: importedObjProps
                            };
                        });
                        return layerObj;
                    }

                    let terrainVerts = [];
                    let hasExplicitVerts = false;
                    if (layerProps.terrainVertices) {
                        try {
                            terrainVerts = typeof layerProps.terrainVertices === 'string' ? JSON.parse(layerProps.terrainVertices) : layerProps.terrainVertices;
                            hasExplicitVerts = Array.isArray(terrainVerts) && terrainVerts.some(r => Array.isArray(r) && r.some(v => v !== 0));
                        } catch (e) {
                            terrainVerts = [];
                        }
                    } else if (l.terrainVertices) {
                        terrainVerts = l.terrainVertices;
                        hasExplicitVerts = Array.isArray(terrainVerts) && terrainVerts.some(r => Array.isArray(r) && r.some(v => v !== 0));
                    }
                    if (!Array.isArray(terrainVerts) || terrainVerts.length === 0) {
                        terrainVerts = Array.from({ length: state.mapHeight + 1 }, () => new Array(state.mapWidth + 1).fill(0));
                    }

                    let elevVerts = [];
                    let hasExplicitElevVerts = false;
                    if (layerProps.elevationVertices) {
                        try {
                            elevVerts = typeof layerProps.elevationVertices === 'string' ? JSON.parse(layerProps.elevationVertices) : layerProps.elevationVertices;
                            hasExplicitElevVerts = Array.isArray(elevVerts) && elevVerts.some(r => Array.isArray(r) && r.some(v => v !== 0));
                        } catch (e) {
                            elevVerts = [];
                        }
                    } else if (l.elevationVertices) {
                        elevVerts = l.elevationVertices;
                        hasExplicitElevVerts = Array.isArray(elevVerts) && elevVerts.some(r => Array.isArray(r) && r.some(v => v !== 0));
                    }
                    if (!Array.isArray(elevVerts) || elevVerts.length !== state.mapHeight + 1) {
                        const reshaped = Array.from({ length: state.mapHeight + 1 }, () => new Array(state.mapWidth + 1).fill(0));
                        if (Array.isArray(elevVerts)) {
                            const maxVy = Math.min(elevVerts.length, state.mapHeight + 1);
                            for (let vy = 0; vy < maxVy; vy++) {
                                if (!Array.isArray(elevVerts[vy])) continue;
                                const maxVx = Math.min(elevVerts[vy].length, state.mapWidth + 1);
                                for (let vx = 0; vx < maxVx; vx++) {
                                    reshaped[vy][vx] = elevVerts[vy][vx] | 0;
                                }
                            }
                        }
                        elevVerts = reshaped;
                    }

                    let dataGrid = [];
                    if (Array.isArray(l.data) && l.data.length > 0 && Array.isArray(l.data[0])) {
                        dataGrid = l.data;
                    } else if (Array.isArray(l.data)) {
                        dataGrid = [];
                        const subW = isPreExpandedSubGrid ? (data.width || (state.mapWidth * 2)) : state.mapWidth;
                        for (let y = 0; y < state.mapHeight; y++) {
                            const row = [];
                            for (let x = 0; x < state.mapWidth; x++) {
                                const idx = isPreExpandedSubGrid ? ((y * 2) * subW + (x * 2)) : (y * state.mapWidth + x);
                                const rawGidWithFlags = l.data[idx] || 0;
                                if (rawGidWithFlags === 0) {
                                    row.push(null);
                                } else {
                                    const { gid, flipH, flipV, rotation } = decodeGidTransformFlags(rawGidWithFlags);
                                    let matchedTs = sortedTilesets[0];
                                    for (let tsIdx = 0; tsIdx < sortedTilesets.length; tsIdx++) {
                                        if (gid >= (sortedTilesets[tsIdx].firstgid || 1)) {
                                            matchedTs = sortedTilesets[tsIdx];
                                            break;
                                        }
                                    }

                                    if (matchedTs && matchedTs.isCollection && matchedTs.images) {
                                        const localId = gid - (matchedTs.firstgid || 1);
                                        const imgMap = collectionImageMaps.get(matchedTs.id);
                                        const imgObj = (imgMap ? (imgMap.get(`tileId_${localId}`) || imgMap.get(`id_${localId}`) || imgMap.get(`idx_${localId}`)) : null) ||
                                                       matchedTs.images[localId] ||
                                                       matchedTs.images[0];
                                        row.push({
                                            tilesetId: matchedTs.id,
                                            imageId: imgObj ? imgObj.id : null,
                                            flipH, flipV, rotation
                                        });
                                    } else if (matchedTs) {
                                        let tx = 0;
                                        let ty = 0;
                                        if (isPreExpandedSubGrid && (matchedTs.isSubQuadrant16 || matchedTs.tilewidth === 16)) {
                                            const cols16 = matchedTs.rawColumns || ((matchedTs.columns || 1) * 2);
                                            const localId16 = gid - (matchedTs.firstgid || 1);
                                            tx = Math.floor((localId16 % cols16) / 2);
                                            ty = Math.floor(Math.floor(localId16 / cols16) / 2);
                                        } else {
                                            const tw = matchedTs.tilewidth || state.TILE_SIZE;
                                            const tsCols = matchedTs.columns || (matchedTs.imagewidth ? Math.max(1, Math.floor(matchedTs.imagewidth / tw)) : 1);
                                            const localId = gid - (matchedTs.firstgid !== undefined ? matchedTs.firstgid : 1);
                                            tx = localId % tsCols;
                                            ty = Math.floor(localId / tsCols);
                                        }
                                        const cellObj = {
                                            tilesetId: matchedTs.id,
                                            tx, ty,
                                            flipH, flipV, rotation
                                        };
                                        const inferredAnimId = animByFirstFrame.get(`${matchedTs.id}:${tx}_${ty}`);
                                        if (inferredAnimId) {
                                            cellObj.animTileId = inferredAnimId;
                                        }
                                        row.push(cellObj);
                                    } else {
                                        row.push(null);
                                    }
                                }
                            }
                            dataGrid.push(row);
                        }

                        // Restore exact sparse autotile/animation/overlay metadata when saved by TileWeaver
                        if (layerProps.twCellMeta) {
                            try {
                                const sparse = typeof layerProps.twCellMeta === 'string' ? JSON.parse(layerProps.twCellMeta) : layerProps.twCellMeta;
                                if (Array.isArray(sparse)) {
                                    for (let si = 0; si < sparse.length; si++) {
                                        const sm = sparse[si];
                                        if (!sm || !dataGrid[sm.r]) continue;
                                        if (!dataGrid[sm.r][sm.c] && sm.io && sm.o) {
                                            dataGrid[sm.r][sm.c] = {
                                                tx: -1,
                                                ty: -1,
                                                isOverlayOnly: true,
                                                tilesetId: (sm.o[0] && sm.o[0].tilesetId) || (sortedTilesets[0] && sortedTilesets[0].id) || '',
                                                overlays: sm.o
                                            };
                                        }
                                        const cell = dataGrid[sm.r][sm.c];
                                        if (!cell) continue;
                                        if (sm.a) cell.autotileId = sm.a;
                                        if (sm.s) cell.isStaticAutotile = true;
                                        if (sm.m) cell.animTileId = sm.m;
                                        if (sm.d) cell.isDualGridComposite = true;
                                        if (sm.io) cell.isOverlayOnly = true;
                                        if (sm.o) cell.overlays = sm.o;
                                    }
                                }
                            } catch (e) {}
                        }
                    } else {
                        dataGrid = Array.from({ length: state.mapHeight }, () => new Array(state.mapWidth).fill(null));
                    }

                    const isDualGridLayer = Boolean(l.isDualGrid || layerProps.isDualGrid || hasExplicitVerts);

                    return {
                        id: l.id ? (String(l.id).startsWith('layer_') ? l.id : 'layer_' + l.id) : 'layer_' + (lIdx + 1),
                        name: l.name,
                        type: 'tilelayer',
                        visible: l.visible !== undefined ? l.visible : true,
                        locked: !!layerProps.locked,
                        opacity: l.opacity !== undefined ? l.opacity : 1.0,
                        isDualGrid: isDualGridLayer,
                        _needsElevHydration: Boolean(hasExplicitElevVerts && !layerProps.twCellMeta),
                        data: dataGrid,
                        terrainVertices: terrainVerts,
                        elevationVertices: elevVerts
                    };
                });

                if (root.TileWeaver.stateModule && typeof root.TileWeaver.stateModule.recomputeTilesetGids === 'function') {
                    root.TileWeaver.stateModule.recomputeTilesetGids();
                }
            }

            state.structureRevision = (state.structureRevision || 0) + 1;
            state.terrainVerticesRevision = (state.terrainVerticesRevision || 0) + 1;
            state.elevationVerticesRevision = (state.elevationVerticesRevision || 0) + 1;
            state.isDirty = false;

            if (root.TileWeaver.terrainSwatches && typeof root.TileWeaver.terrainSwatches.syncMaterialsFromAutotiles === 'function') {
                root.TileWeaver.terrainSwatches.syncMaterialsFromAutotiles();
            }

            // Re-hydrate live 2.5D cliff overlays on pre-expanded / raw-elevation layers that lacked `twCellMeta`
            const cliffElevHydrate = root.TileWeaver.cliffElevation;
            if (cliffElevHydrate && typeof cliffElevHydrate.refreshLayerElevationCells === 'function' && Array.isArray(state.mapLayers)) {
                state.mapLayers.forEach((lyr, lIdx) => {
                    if (!lyr || !lyr._needsElevHydration) return;
                    delete lyr._needsElevHydration;
                    cliffElevHydrate.refreshLayerElevationCells(lyr, lIdx, { hydrateRawDualGridGround: true });
                });
            }

            if (state.autotiles && state.autotiles.length > 0) state.activeAutotileId = state.autotiles[0].id;
            if (state.animatedTiles && state.animatedTiles.length > 0) state.activeAnimTileId = state.animatedTiles[0].id;

            if (root.TileWeaver.stateModule && typeof root.TileWeaver.stateModule.syncAssetsFromExistingTilesets === 'function') {
                root.TileWeaver.stateModule.syncAssetsFromExistingTilesets();
            }

            if (root.TileWeaver.dom && typeof root.TileWeaver.dom.syncProjectProfileUI === 'function') {
                root.TileWeaver.dom.syncProjectProfileUI();
            }

            if (root.TileWeaver.assetManager && typeof root.TileWeaver.assetManager.updateAssetCountBadge === 'function') {
                root.TileWeaver.assetManager.updateAssetCountBadge();
                if (state.isAssetManagerOpen) {
                    if (typeof root.TileWeaver.assetManager.renderAssetGallery === 'function') {
                        root.TileWeaver.assetManager.renderAssetGallery();
                    }
                    if (typeof root.TileWeaver.assetManager.renderAssetInspector === 'function') {
                        root.TileWeaver.assetManager.renderAssetInspector(state.activeAssetId);
                    }
                }
            }

            synchronizeAppAfterMapImport();

            if (onSuccess) onSuccess();
            showMessage(`Imported map with ${matchedAssetsCount} matched asset images from assets/`, 'success');
        } catch (err) {
            console.error('Map import error:', err);
            showMessage('Failed to import map file.', 'error');
        }
    }

    function synchronizeAppAfterMapImport() {
        if (typeof document === 'undefined') return;
        const inputW = document.getElementById('map-width-input');
        const inputH = document.getElementById('map-height-input');
        const inputSize = document.getElementById('tile-size-input');
        if (inputW) inputW.value = state.mapWidth;
        if (inputH) inputH.value = state.mapHeight;
        if (inputSize) inputSize.value = state.TILE_SIZE;

        state.activeTilesetIndex = 0;
        const activeTs = state.tilesets ? state.tilesets[0] : null;
        if (activeTs) {
            ['tileset-margin-input', 'tileset-margin-dock', 'tileset-margin-popout'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.value = activeTs.margin || 0;
            });
            ['tileset-spacing-input', 'tileset-spacing-dock', 'tileset-spacing-popout'].forEach(id => {
                const el = document.getElementById(id);
                if (el) el.value = activeTs.spacing || 0;
            });
        }
        state.selectedStamp = { col: 0, row: 0, width: 1, height: 1 };

        if (root.TileWeaver.dom && typeof root.TileWeaver.dom.syncProjectProfileUI === 'function') {
            root.TileWeaver.dom.syncProjectProfileUI();
        }
        state.zoomLevel = 1.0;
        state.panX = 0;
        state.panY = 0;
        if (root.TileWeaver.viewport && typeof root.TileWeaver.viewport.updateZoomUI === 'function') {
            root.TileWeaver.viewport.updateZoomUI();
        }
        if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.resizeCanvases === 'function') {
            root.TileWeaver.rendering.resizeCanvases();
        }
        if (root.TileWeaver.layerManager && typeof root.TileWeaver.layerManager.renderLayerUI === 'function') {
            root.TileWeaver.layerManager.renderLayerUI();
        }
        if (root.TileWeaver.tilesetManager) {
            if (typeof root.TileWeaver.tilesetManager.renderTilesetSelect === 'function') {
                root.TileWeaver.tilesetManager.renderTilesetSelect();
            }
            if (typeof root.TileWeaver.tilesetManager.renderAutotileSelect === 'function') {
                root.TileWeaver.tilesetManager.renderAutotileSelect();
            }
            if (typeof root.TileWeaver.tilesetManager.renderAnimSelect === 'function') {
                root.TileWeaver.tilesetManager.renderAnimSelect();
            }
            if (typeof root.TileWeaver.tilesetManager.updateTransformUI === 'function') {
                root.TileWeaver.tilesetManager.updateTransformUI();
            }
        }
        if (root.TileWeaver.terrainSwatches) {
            if (typeof root.TileWeaver.terrainSwatches.syncMaterialsFromAutotiles === 'function') {
                root.TileWeaver.terrainSwatches.syncMaterialsFromAutotiles();
            }
            if (typeof root.TileWeaver.terrainSwatches.renderTerrainSwatchesUI === 'function') {
                root.TileWeaver.terrainSwatches.renderTerrainSwatchesUI();
            }
        }
        if (root.TileWeaver.stateModule && typeof root.TileWeaver.stateModule.syncAssetsFromExistingTilesets === 'function') {
            root.TileWeaver.stateModule.syncAssetsFromExistingTilesets();
        }
        if (root.TileWeaver.assetManager && typeof root.TileWeaver.assetManager.updateAssetCountBadge === 'function') {
            root.TileWeaver.assetManager.updateAssetCountBadge();
            if (state.isAssetManagerOpen && typeof root.TileWeaver.assetManager.renderAssetGallery === 'function') {
                root.TileWeaver.assetManager.renderAssetGallery();
                if (typeof root.TileWeaver.assetManager.renderAssetInspector === 'function') {
                    root.TileWeaver.assetManager.renderAssetInspector(state.activeAssetId);
                }
            }
        }
        if (root.TileWeaver.rendering) {
            if (typeof root.TileWeaver.rendering.drawTileset === 'function') {
                root.TileWeaver.rendering.drawTileset();
            }
            if (typeof root.TileWeaver.rendering.drawMap === 'function') {
                root.TileWeaver.rendering.drawMap();
            }
            if (typeof root.TileWeaver.rendering.startAnimationLoop === 'function') {
                root.TileWeaver.rendering.startAnimationLoop();
            }
        }
        if (root.TileWeaver.history && typeof root.TileWeaver.history.updateHistoryButtons === 'function') {
            root.TileWeaver.history.updateHistoryButtons();
        }
        if (root.TileWeaver.tileProperties && typeof root.TileWeaver.tileProperties.updateLiveTilePropertiesPanel === 'function') {
            root.TileWeaver.tileProperties.updateLiveTilePropertiesPanel();
        }
    }

    /**
     * Packs all images of a Collection Tileset into a Spritesheet Atlas PNG **plus** a companion
     * Phaser 3 / TexturePacker JSON Hash coordinate manifest (`<name>_atlas.json`).
     */
    function exportPackedAtlas(tsIdx = state.activeTilesetIndex) {
        const ts = state.tilesets ? state.tilesets[tsIdx] : null;
        if (!ts || !ts.isCollection || !ts.images || ts.images.length === 0) {
            showMessage('Select a non-empty Collection Tileset to export a packed atlas.', 'error');
            return;
        }

        let totalWidth = 0;
        let totalHeight = 0;
        let maxRowHeight = 0;
        let currentX = 0;
        let currentY = 0;
        const maxAtlasWidth = 512;

        const positions = [];
        ts.images.forEach(imgObj => {
            const w = imgObj.width || state.TILE_SIZE;
            const h = imgObj.height || state.TILE_SIZE;

            if (currentX + w > maxAtlasWidth && currentX > 0) {
                currentX = 0;
                currentY += maxRowHeight;
                maxRowHeight = 0;
            }

            positions.push({ imgObj, x: currentX, y: currentY, w, h });
            currentX += w;
            maxRowHeight = Math.max(maxRowHeight, h);
            totalWidth = Math.max(totalWidth, currentX);
            totalHeight = Math.max(totalHeight, currentY + maxRowHeight);
        });

        const atlasCanvas = document.createElement('canvas');
        atlasCanvas.width = Math.max(1, totalWidth);
        atlasCanvas.height = Math.max(1, totalHeight);
        const ctx = atlasCanvas.getContext('2d');
        if (ctx) {
            ctx.imageSmoothingEnabled = false;
            positions.forEach(pos => {
                const imgEl = pos.imgObj.image;
                if (imgEl && imgEl.width > 0 && typeof ctx.drawImage === 'function') {
                    ctx.drawImage(imgEl, 0, 0, imgEl.naturalWidth || imgEl.width, imgEl.naturalHeight || imgEl.height, pos.x, pos.y, pos.w, pos.h);
                }
            });
        }

        const baseSlug = ts.name.toLowerCase().replace(/\s+/g, '_');
        const cleanPngName = `${baseSlug}_atlas.png`;
        const cleanJsonName = `${baseSlug}_atlas.json`;

        const frames = {};
        positions.forEach((pos, idx) => {
            const frameKey = pos.imgObj.filename || pos.imgObj.name || `frame_${idx}`;
            frames[frameKey] = {
                frame: { x: pos.x, y: pos.y, w: pos.w, h: pos.h },
                rotated: false,
                trimmed: false,
                spriteSourceSize: { x: 0, y: 0, w: pos.w, h: pos.h },
                sourceSize: { w: pos.w, h: pos.h },
                anchor: pos.imgObj.anchor || 'bottom-center'
            };
        });

        const atlasManifest = {
            frames,
            meta: {
                app: 'https://www.tileweaver.net',
                version: '3.3.3',
                image: cleanPngName,
                format: 'RGBA8888',
                size: { w: atlasCanvas.width, h: atlasCanvas.height },
                scale: '1'
            }
        };

        (root.TileWeaver.exportImport.downloadFile || downloadFile)(
            JSON.stringify(atlasManifest, null, 2),
            cleanJsonName,
            'application/json'
        );
        downloadCanvasPng(
            atlasCanvas,
            cleanPngName,
            `Exported Packed Atlas (${cleanPngName} + ${cleanJsonName}, ${atlasCanvas.width}x${atlasCanvas.height}px)`
        );
    }

    /**
     * Checks whether a layer named `'ground'` or `'grass'` only contains hand-painted static tiles
     * with zero Dual-Grid vertex edits and zero autotile cells (so static hand-painted ground layers aren't erased!).
     */
    function isPurelyStaticHandPaintedLayer(l) {
        if (!l || l.isDualGrid || l.mode === 'dualgrid') return false;
        const verts = l.terrainVertices;
        if (Array.isArray(verts)) {
            for (let r = 0; r < verts.length; r++) {
                const row = verts[r];
                if (Array.isArray(row)) {
                    for (let c = 0; c < row.length; c++) {
                        if (row[c] !== 0) return false;
                    }
                }
            }
        }
        let hasStaticCell = false;
        if (Array.isArray(l.data)) {
            for (let r = 0; r < l.data.length; r++) {
                const row = l.data[r];
                if (!Array.isArray(row)) continue;
                for (let c = 0; c < row.length; c++) {
                    const cell = row[c];
                    if (!cell) continue;
                    if (cell.autotileId || cell.isDualGridComposite) return false;
                    hasStaticCell = true;
                }
            }
        }
        return hasStaticCell;
    }

    /**
     * Exports Pre-Expanded Dual-Grid Sub-Quadrant TMJ level format for Phaser & vanilla game engines.
     */
    function exportPreExpandedTMJ(filename = 'map_phaser_preexpanded.json') {
        const subTileSize = Math.floor(state.TILE_SIZE / 2);
        const subWidth = state.mapWidth * 2;
        const subHeight = state.mapHeight * 2;

        let currentGid = 1;
        const metaList = [];
        const metaById = new Map();
        const metaByName = new Map();

        const tilesetMeta = (state.tilesets || []).map(ts => {
            const firstgid = currentGid;

            if (ts.isCollection) {
                const { entry, nextGid } = buildCollectionTilesetEntry(ts, firstgid);
                currentGid = nextGid;
                metaList.push(entry);
                metaById.set(ts.id, entry);
                metaByName.set(ts.name.toLowerCase(), entry);
                return entry;
            }

            const isStandardGrid32 = (ts.tilewidth === undefined || ts.tilewidth === state.TILE_SIZE) &&
                                     (ts.tileheight === undefined || ts.tileheight === state.TILE_SIZE);

            let exportTileW = subTileSize;
            let exportTileH = subTileSize;
            let exportMargin = 0;
            let exportSpacing = 0;
            let exportCols = 1;
            let exportRows = 1;
            let tilecount = 1;
            let baseCols = 1;
            let baseRows = 1;

            if (isStandardGrid32) {
                const origMargin = ts.margin || 0;
                const origSpacing = ts.spacing || 0;
                baseCols = ts.columns !== undefined ? ts.columns : (ts.image ? Math.max(1, Math.floor((ts.image.width - 2 * origMargin + origSpacing) / (state.TILE_SIZE + origSpacing))) : 1);
                baseRows = ts.image ? Math.max(1, Math.floor((ts.image.height - 2 * origMargin + origSpacing) / (state.TILE_SIZE + origSpacing))) : 1;

                exportCols = baseCols * 2;
                exportRows = baseRows * 2;
                tilecount = exportCols * exportRows;
                exportTileW = subTileSize;
                exportTileH = subTileSize;
                exportMargin = 0;
                exportSpacing = 0;
            } else {
                exportCols = ts.columns || (ts.image ? Math.max(1, Math.floor((ts.image.width - 2 * (ts.margin || 0) + (ts.spacing || 0)) / (ts.tilewidth + (ts.spacing || 0)))) : 1);
                exportRows = ts.image ? Math.max(1, Math.floor((ts.image.height - 2 * (ts.margin || 0) + (ts.spacing || 0)) / (ts.tileheight + (ts.spacing || 0)))) : (ts.tilecount ? Math.ceil(ts.tilecount / exportCols) : 1);
                tilecount = ts.tilecount !== undefined ? ts.tilecount : (exportCols * exportRows);
                exportTileW = ts.tilewidth;
                exportTileH = ts.tileheight;
                exportMargin = ts.margin || 0;
                exportSpacing = ts.spacing || 0;
            }

            currentGid = firstgid + Math.max(1, tilecount);

            let imagePath = ts.imagePath || ts.filename || `${ts.name.toLowerCase().replace(/\s+/g, '_')}.png`;
            if (!imagePath.startsWith('assets/') && !imagePath.includes('/') && !imagePath.includes(':')) {
                imagePath = `assets/${imagePath}`;
            }

            const imageData = isStandardGrid32
                ? buildGutterlessSheetDataUrl(ts, state.TILE_SIZE, state.TILE_SIZE, baseCols, baseRows)
                : resolveTilesetDataUrl(ts);
            const { tilesArr, wangsets } = buildGridTilesetMetadataArrays(ts, exportCols, isStandardGrid32);
            const cleanFilename = ts.filename || imagePath;

            const metaEntry = {
                firstgid,
                id: ts.id,
                name: ts.name,
                image: imagePath,
                imagewidth: isStandardGrid32 ? (baseCols * state.TILE_SIZE) : (ts.imagewidth || (ts.image ? ts.image.width : exportCols * exportTileW)),
                imageheight: isStandardGrid32 ? (baseRows * state.TILE_SIZE) : (ts.imageheight || (ts.image ? ts.image.height : exportRows * exportTileH)),
                tilewidth: exportTileW,
                tileheight: exportTileH,
                margin: exportMargin,
                spacing: exportSpacing,
                columns: exportCols,
                rows: exportRows,
                tilecount,
                properties: [
                    { name: 'tilesetId', type: 'string', value: ts.id },
                    { name: 'filename', type: 'string', value: cleanFilename },
                    { name: '__imageData', type: 'string', value: imageData },
                    { name: 'isSubQuadrant16', type: 'bool', value: isStandardGrid32 },
                    { name: 'origTileWidth', type: 'int', value: ts.tilewidth || state.TILE_SIZE },
                    { name: 'origTileHeight', type: 'int', value: ts.tileheight || state.TILE_SIZE },
                    { name: 'origMargin', type: 'int', value: ts.margin || 0 },
                    { name: 'origSpacing', type: 'int', value: ts.spacing || 0 },
                    { name: 'origColumns', type: 'int', value: ts.columns || baseCols },
                    { name: 'origTileCount', type: 'int', value: ts.tilecount || (baseCols * baseRows) }
                ],
                tiles: tilesArr,
                wangsets
            };

            if (ts.objectalignment) metaEntry.objectalignment = ts.objectalignment;
            if (ts.fillmode) metaEntry.fillmode = ts.fillmode;
            if (ts.tilerendersize) metaEntry.tilerendersize = ts.tilerendersize;
            if (ts.grid) metaEntry.grid = ts.grid;

            metaList.push(metaEntry);
            metaById.set(ts.id, metaEntry);
            metaByName.set(ts.name.toLowerCase(), metaEntry);
            return metaEntry;
        });

        const defaultGroundMeta = metaList.find(m => m.name.toLowerCase().includes('ground')) || metaList[0] || { firstgid: 1, columns: 90 };

        const resolveTsMeta = (tsNameOrId) => {
            if (tsNameOrId) {
                if (metaById.has(tsNameOrId)) return metaById.get(tsNameOrId);
                const lower = String(tsNameOrId).toLowerCase();
                if (metaByName.has(lower)) return metaByName.get(lower);
            }
            return defaultGroundMeta;
        };

        const metaLookup = new Map();
        (state.tilesets || []).forEach(tsInState => {
            const tsMeta = metaById.get(tsInState.id) || tilesetMeta[0];
            const firstgid = tsMeta ? tsMeta.firstgid : 1;
            let imageIndexMap = null;
            if (tsInState.isCollection && Array.isArray(tsInState.images)) {
                imageIndexMap = new Map();
                tsInState.images.forEach((img, idx) => {
                    const localTileId = typeof img.tileId === 'number' ? img.tileId : idx;
                    imageIndexMap.set(img.id, localTileId + 1);
                });
            }
            metaLookup.set(tsInState.id, {
                firstgid,
                columns: tsMeta ? (tsMeta.columns || 1) : 1,
                isCollection: !!tsInState.isCollection,
                isStandardGrid32: (tsInState.tilewidth === undefined || tsInState.tilewidth === state.TILE_SIZE) &&
                                  (tsInState.tileheight === undefined || tsInState.tileheight === state.TILE_SIZE),
                imageIndexMap,
                meta: tsMeta,
                origTs: tsInState
            });
        });

        const encodeStaticCellSubQuadrant = (cell, isSubRight, isSubBottom) => {
            const lookup = cell.tilesetId ? metaLookup.get(cell.tilesetId) : null;
            if (lookup && lookup.isCollection) {
                if (!isSubRight && isSubBottom && lookup.imageIndexMap) {
                    const localGid = lookup.imageIndexMap.get(cell.imageId) || 1;
                    const flags = encodeGidTransformFlags(cell.flipH, cell.flipV, cell.rotation);
                    return (((lookup.firstgid - 1) + localGid) | flags) >>> 0;
                }
                return 0;
            }
            const targetMeta = resolveTsMeta(cell.tilesetId);
            const dx = isSubRight ? 1 : 0;
            const dy = isSubBottom ? 1 : 0;
            const { sx, sy } = mapSubQuadrantForTransform(dx, dy, cell.flipH, cell.flipV, cell.rotation);
            const localBaseTx = (cell.tx || 0) * 2 + sx;
            const localBaseTy = (cell.ty || 0) * 2 + sy;
            const baseGid = targetMeta.firstgid + (localBaseTy * targetMeta.columns + localBaseTx);
            const flags = encodeGidTransformFlags(cell.flipH, cell.flipV, cell.rotation);
            return (baseGid | flags) >>> 0;
        };

        const cliffElev = root.TileWeaver.cliffElevation;
        const anyLayerHasElev = Boolean(
            cliffElev &&
            typeof cliffElev.layerHasElevationData === 'function' &&
            Array.isArray(state.mapLayers) &&
            state.mapLayers.some(l => cliffElev.layerHasElevationData(l))
        );
        let nextSynthLayerId = Math.max(state.nextlayerid || 1, (state.mapLayers || []).length + 1, 1000);
        const layers = [];

        (state.mapLayers || []).forEach((l, idx) => {
            if (l.type === 'objectgroup') {
                layers.push(serializeObjectGroupLayer(l, idx, metaLookup, true));
                return;
            }

            const lowerName = String(l.name || '').toLowerCase();
            const layerHasElev = Boolean(cliffElev && typeof cliffElev.layerHasElevationData === 'function' && cliffElev.layerHasElevationData(l));
            const hostsGround = cliffElev && typeof cliffElev.layerHostsGroundTerrain === 'function'
                ? cliffElev.layerHostsGroundTerrain(l)
                : Boolean(l.isDualGrid);
            const isDualGrid = Boolean(
                hostsGround &&
                ((l.isDualGrid || l.mode === 'dualgrid' || lowerName === 'ground' || lowerName === 'grass') &&
                !isPurelyStaticHandPaintedLayer(l) &&
                Array.isArray(l.terrainVertices) &&
                l.terrainVertices.length > 0)
            );
            const flatData = [];
            const verts = l.terrainVertices || [];

            const dualGridCellTiles = isDualGrid ? [] : null;
            if (isDualGrid) {
                const getTileFn = root.TileWeaver && root.TileWeaver.autotile && root.TileWeaver.autotile.getDualGridTileForCell;
                for (let r = 0; r < state.mapHeight; r++) {
                    const cellRow = [];
                    for (let c = 0; c < state.mapWidth; c++) {
                        const rawCell = (l.data && l.data[r]) ? l.data[r][c] : null;
                        if (rawCell === null) {
                            cellRow.push(layerHasElev && typeof getTileFn === 'function' ? getTileFn(l, c, r, null) : null);
                        } else if (!rawCell.autotileId && !rawCell.isDualGridComposite && !rawCell.isOverlayOnly) {
                            // Preserve static hand-painted tile placed on a Dual-Grid layer!
                            cellRow.push({ _isStaticCell: true, cell: rawCell });
                        } else if (typeof getTileFn === 'function') {
                            cellRow.push(getTileFn(l, c, r, null) || rawCell);
                        } else {
                            cellRow.push(rawCell);
                        }
                    }
                    dualGridCellTiles.push(cellRow);
                }
            }

            const resolveQuadFn = root.TileWeaver && root.TileWeaver.autotile && root.TileWeaver.autotile.resolveDualGridQuadrantTile;

            for (let subR = 0; subR < subHeight; subR++) {
                const r = Math.floor(subR / 2);
                const isSubBottom = (subR % 2 === 1);

                for (let subC = 0; subC < subWidth; subC++) {
                    const c = Math.floor(subC / 2);
                    const isSubRight = (subC % 2 === 1);
                    const quadIndex = (isSubBottom ? 2 : 0) + (isSubRight ? 1 : 0);

                    if (isDualGrid && dualGridCellTiles) {
                        const cellTile = dualGridCellTiles[r] ? dualGridCellTiles[r][c] : null;
                        if (!cellTile || cellTile.isOverlayOnly || cellTile.tx < 0 || cellTile.ty < 0) {
                            flatData.push(0);
                        } else if (cellTile._isStaticCell) {
                            flatData.push(encodeStaticCellSubQuadrant(cellTile.cell, isSubRight, isSubBottom));
                        } else if (cellTile.isDualGridComposite && verts.length > 0 && typeof resolveQuadFn === 'function') {
                            const vTL = (r < verts.length && c < verts[r].length) ? verts[r][c] : 0;
                            const vTR = (r < verts.length && c + 1 < verts[r].length) ? verts[r][c + 1] : 0;
                            const vBL = (r + 1 < verts.length && c < verts[r + 1].length) ? verts[r + 1][c] : 0;
                            const vBR = (r + 1 < verts.length && c + 1 < verts[r + 1].length) ? verts[r + 1][c + 1] : 0;
                            const quadTile = resolveQuadFn(c, r, vTL, vTR, vBL, vBR, quadIndex);
                            const targetMeta = resolveTsMeta((quadTile && quadTile.tilesetId) || cellTile.tilesetId);
                            const subTx = (quadTile ? quadTile.tx : cellTile.tx) * 2 + (isSubRight ? 1 : 0);
                            const subTy = (quadTile ? quadTile.ty : cellTile.ty) * 2 + (isSubBottom ? 1 : 0);
                            flatData.push(targetMeta.firstgid + (subTy * targetMeta.columns + subTx));
                        } else {
                            const targetMeta = resolveTsMeta(cellTile.tilesetId);
                            const subTx = (cellTile.tx || 0) * 2 + (isSubRight ? 1 : 0);
                            const subTy = (cellTile.ty || 0) * 2 + (isSubBottom ? 1 : 0);
                            flatData.push(targetMeta.firstgid + (subTy * targetMeta.columns + subTx));
                        }
                    } else {
                        const cell = (l.data && l.data[r]) ? l.data[r][c] : null;
                        if (cell && !cell.isOverlayOnly && cell.tx >= 0 && cell.ty >= 0) {
                            flatData.push(encodeStaticCellSubQuadrant(cell, isSubRight, isSubBottom));
                        } else {
                            flatData.push(0);
                        }
                    }
                }
            }

            const cellMetaSparse = [];
            if (l.data) {
                for (let y = 0; y < state.mapHeight; y++) {
                    const row = l.data[y];
                    if (!row) continue;
                    for (let x = 0; x < state.mapWidth; x++) {
                        const tile = row[x];
                        if (!tile) continue;
                        const isOverlayOnlyCell = Boolean(tile.isOverlayOnly || tile.tx < 0 || tile.ty < 0);
                        if (tile.autotileId || tile.animTileId || tile.isDualGridComposite || isOverlayOnlyCell || (tile.overlays && tile.overlays.length > 0)) {
                            const entry = { c: x, r: y };
                            if (tile.autotileId) entry.a = tile.autotileId;
                            if (tile.isStaticAutotile) entry.s = 1;
                            if (tile.animTileId) entry.m = tile.animTileId;
                            if (tile.isDualGridComposite) entry.d = 1;
                            if (isOverlayOnlyCell) entry.io = 1;
                            if (tile.overlays && tile.overlays.length > 0) entry.o = tile.overlays;
                            cellMetaSparse.push(entry);
                        }
                    }
                }
            }

            const layerProps = [];
            if (l.locked) layerProps.push({ name: 'locked', type: 'bool', value: true });
            if (l.terrainVertices && Array.isArray(l.terrainVertices)) {
                layerProps.push({ name: 'terrainVertices', type: 'string', value: JSON.stringify(l.terrainVertices) });
            }
            if (layerHasElev) {
                layerProps.push({ name: 'elevationVertices', type: 'string', value: JSON.stringify(l.elevationVertices) });
            }
            if (cellMetaSparse.length > 0) {
                layerProps.push({ name: 'twCellMeta', type: 'string', value: JSON.stringify(cellMetaSparse) });
            }
            if (isDualGrid) {
                layerProps.push({ name: 'isDualGrid', type: 'bool', value: true });
            }
            if (l.mode) {
                layerProps.push({ name: 'mode', type: 'string', value: l.mode });
            }

            layers.push({
                id: l.id && typeof l.id === 'number' ? l.id : (idx + 1),
                name: l.name,
                type: 'tilelayer',
                visible: l.visible !== undefined ? l.visible : true,
                opacity: l.opacity !== undefined ? l.opacity : 1.0,
                width: subWidth,
                height: subHeight,
                properties: layerProps,
                data: flatData
            });

            // Synthesize 16x16 pre-expanded companion cliff & alpha-overlay sub-layers
            if (cliffElev && typeof cliffElev.buildSynthesizedCliffLayersForExport === 'function') {
                const synthLayers = cliffElev.buildSynthesizedCliffLayersForExport(l, metaLookup, {
                    isPreExpanded: true,
                    resolveTsMeta,
                    defaultMeta: defaultGroundMeta,
                    startLayerId: nextSynthLayerId
                });
                if (synthLayers.length > 0) {
                    layers.push(...synthLayers);
                    nextSynthLayerId = synthLayers[synthLayers.length - 1].id + 1;
                }
            }
        });

        const { autotiles: enrichedAutotiles, materials: enrichedMaterials } = buildEnrichedAutotilesAndMaterials();
        const exportProps = [
            { name: 'isPreExpandedSubGrid', type: 'bool', value: true },
            { name: 'baseTileSize', type: 'int', value: state.TILE_SIZE },
            { name: 'materials', type: 'string', value: JSON.stringify(enrichedMaterials) },
            { name: 'autotiles', type: 'string', value: JSON.stringify(enrichedAutotiles) },
            { name: 'animatedTiles', type: 'string', value: JSON.stringify(state.animatedTiles || []) }
        ];
        if (state.projectProfile === 'ecological') {
            exportProps.push({ name: 'projectProfile', type: 'string', value: 'ecological' });
        }
        if (anyLayerHasElev || (enrichedAutotiles && enrichedAutotiles.some(a => a && (a.isCliff || a.mode === 'cliff_6x5')))) {
            exportProps.push({ name: 'cliffBrushHeight', type: 'int', value: state.cliffBrushHeight || 2 });
            exportProps.push({ name: 'cliffEdgeMode', type: 'string', value: state.cliffEdgeMode || 'terrace' });
        }
        if (cliffElev && typeof cliffElev.hasAnyEffectivePassability === 'function' && cliffElev.hasAnyEffectivePassability()) {
            const effPass = cliffElev.buildEffectivePassabilityGrid();
            exportProps.push({ name: 'passabilityGrid', type: 'string', value: JSON.stringify(effPass) });
            if (anyLayerHasElev && Array.isArray(state.passabilityGrid)) {
                exportProps.push({ name: 'twManualPassabilityGrid', type: 'string', value: JSON.stringify(state.passabilityGrid) });
            }
        } else if (state.passabilityGrid && Array.isArray(state.passabilityGrid) && state.passabilityGrid.some(row => Array.isArray(row) && row.some(cell => cell !== 0))) {
            exportProps.push({ name: 'passabilityGrid', type: 'string', value: JSON.stringify(state.passabilityGrid) });
        }
        if (state.regionGrid && Array.isArray(state.regionGrid) && state.regionGrid.some(row => Array.isArray(row) && row.some(cell => cell !== 0))) {
            exportProps.push({ name: 'regionGrid', type: 'string', value: JSON.stringify(state.regionGrid) });
        }

        let maxPreLayerId = state.nextlayerid || (layers.length + 1);
        for (let li = 0; li < layers.length; li++) {
            if (typeof layers[li].id === 'number' && layers[li].id >= maxPreLayerId) {
                maxPreLayerId = layers[li].id + 1;
            }
        }

        const exportObj = {
            compressionlevel: -1,
            height: subHeight,
            width: subWidth,
            tilewidth: subTileSize,
            tileheight: subTileSize,
            infinite: false,
            nextlayerid: maxPreLayerId,
            nextobjectid: state.nextobjectid || 1,
            orientation: 'orthogonal',
            renderorder: 'right-down',
            tiledversion: '1.10.0',
            type: 'map',
            version: '1.10',
            tilesets: tilesetMeta,
            layers,
            properties: exportProps
        };

        state.isDirty = false;
        (root.TileWeaver.exportImport.downloadFile || downloadFile)(serializeMapJsonCompact(exportObj), filename, 'application/json');
        showMessage(`Exported Phaser Pre-Expanded Sub-Grid Map (${filename})`, 'success');
    }

    /**
     * Downloads the standalone `TileWeaverPhaser.js` runtime plugin for Phaser 3 projects.
     */
    async function exportPhaserPlugin() {
        try {
            if (typeof fetch === 'function') {
                const resp = await fetch('./plugins/phaser/TileWeaverPhaser.js');
                if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
                const source = await resp.text();
                (root.TileWeaver.exportImport.downloadFile || downloadFile)(source, 'TileWeaverPhaser.js', 'text/javascript');
                showMessage('Downloaded TileWeaverPhaser.js runtime plugin!', 'success');
                return;
            }
        } catch (err) {
            console.error('Failed to download Phaser plugin:', err);
            showMessage('Could not fetch TileWeaverPhaser.js — check plugins/phaser/TileWeaverPhaser.js.', 'error');
        }
    }

    root.TileWeaver.exportImport = {
        downloadFile,
        exportNativeJSON,
        exportTiledTMJ,
        exportPreExpandedTMJ,
        exportPNG,
        exportPackedAtlas,
        exportPhaserPlugin,
        importMapJSON,
        analyzeMapJSON,
        createMissingAssetPlaceholder,
        synchronizeAppAfterMapImport,
        encodeGidTransformFlags,
        decodeGidTransformFlags
    };
})();
