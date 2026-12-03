/**
 * @fileoverview TileWeaverPhaser.js - Standalone Dual-Layer & 4-Quadrant Autotiling Plugin for Phaser 3
 * @subsystem Phaser 3 Runtime Dual-Grid Tilemap Adapter
 * @archetype SceneInit-TilemapLayerBuilder
 * @tickBudget <= 0.0ms per server/client simulation tick (one-time scene bootstrap expansion)
 * @spatialAOI Expands W*H 32px dual-grid `terrainVertices` into (2W)*(2H) 16px Phaser sub-quadrant layer
 * @authors TastyTails & TileWeaver Engineering
 *
 * Compatible with: Phaser 3.50+ through 3.87+ (WebGL & Canvas), ES Modules & `<script>` globals.
 */

export class TileWeaverPhaser {
    /**
     * Initializes and expands a TileWeaver dual-grid layer into a high-performance
     * 16x16 sub-quadrant Phaser TilemapLayer.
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

        if (rawMapData.tilewidth === subTileSize || rawMapData.properties?.some?.(p => p.name === 'isPreExpandedSubGrid' && (p.value === true || p.value === 'true'))) {
            const layer = map.createLayer(layerName, tilesets, 0, 0);
            if (layer) {
                if (typeof layer.setDepth === 'function') layer.setDepth(depth);
                layer.companionCliffLayers = this._mountCompanionCliffLayers(map, rawMapData, layerName, tilesets, depth, options);
            }
            return layer;
        }

        const terrainVertices = this._extractTerrainVertices(rawLayer, rawMapData, map);
        if (!terrainVertices) {
            const layer = map.createLayer(layerName, tilesets, 0, 0);
            if (layer) {
                if (typeof layer.setDepth === 'function') layer.setDepth(depth);
                layer.companionCliffLayers = this._mountCompanionCliffLayers(map, rawMapData, layerName, tilesets, depth, options);
            }
            return layer;
        }

        const autotiles = this._extractAutotileDefs(rawMapData);
        const materials = this._extractMaterialDefs(rawMapData);
        const tilesetList = Array.isArray(tilesets) ? tilesets : [tilesets];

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

        const subTilesets = [];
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

        const subLayer = subMap.createLayer(0, subTilesets, 0, 0);
        if (subLayer) {
            subLayer.setDepth(depth);
            subLayer.setScale(1.0);
            subLayer.name = layerName;
            subLayer.companionCliffLayers = this._mountCompanionCliffLayers(map, rawMapData, layerName, tilesets, depth, options);
        }

        return subLayer;
    }

    /**
     * Automatically mounts synthesized TileWeaver 2.5D cliff & alpha-overlay companion sub-layers
     * (`__twSynthesizedSubLayer: true`) above `layerName` with per-tier `elevationZ` depth stepping
     * so game entities can Y-sort cleanly between elevation tiers (`depth + z * elevationDepthStep`).
     *
     * @private
     */
    static _mountCompanionCliffLayers(map, rawMapData, layerName, tilesets, baseDepth, options = {}) {
        if (options.mountCompanionLayers === false || !rawMapData || !Array.isArray(rawMapData.layers) || !map || typeof map.createLayer !== 'function') {
            return [];
        }

        const step = options.elevationDepthStep !== undefined ? options.elevationDepthStep : 0.1;
        const mounted = [];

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

            const created = map.createLayer(l.name, tilesets, 0, 0);
            if (created) {
                const passOffset = cliffPass === 'walls'
                    ? 0.02 * step
                    : (cliffPass === 'tops' ? 0.05 * step : (cliffPass === 'tops_decor' ? 0.07 * step : 0.01 * step));
                const compDepth = baseDepth + (elevationZ > 0
                    ? ((elevationZ - 1) * step + passOffset + 0.01 * step * (mounted.length + 1) * 0.1)
                    : (0.005 * step * (mounted.length + 1)));
                if (typeof created.setDepth === 'function') {
                    created.setDepth(compDepth);
                }
                created.elevationZ = elevationZ;
                created.cliffPass = cliffPass;
                mounted.push(created);
            }
        }

        return mounted;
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
        return null;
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

            let imgW = ts.image ? ts.image.width : 0;
            let imgH = ts.image ? ts.image.height : 0;
            if (!imgW && ts.columns) {
                imgW = ts.columns * baseTileSize;
            }

            const baseCols = ts.columns || (imgW ? Math.max(1, Math.floor((imgW - 2 * margin + spacing) / (baseTileSize + spacing))) : 1);
            const baseRows = ts.rows || (imgH ? Math.max(1, Math.floor((imgH - 2 * margin + spacing) / (baseTileSize + spacing))) : 1);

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
                ? rawLayer.properties.find(p => p.name === 'terrainVertices')
                : rawLayer.properties.terrainVertices;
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

if (typeof window !== 'undefined') {
    window.TileWeaverPhaser = TileWeaverPhaser;
}
