/**
 * @fileoverview TileWeaverPhaser.js - Standalone Dual-Layer & 4-Quadrant Autotiling Plugin for Phaser 3
 * 
 * @description
 * Enables seamless rendering of TileWeaver dual-grid vertex maps, multi-material terrain
 * transitions, and 4-quadrant junction tiles in Phaser 3 projects.
 * 
 * Compatible with: Phaser 3.50+ through 3.87+ (WebGL & Canvas)
 * Reference project: tastytails.net
 */

export class TileWeaverPhaser {
    /**
     * Initializes and expands a TileWeaver dual-grid layer into a high-performance
     * 16x16 sub-quadrant Phaser TilemapLayer.
     * 
     * @param {Phaser.Scene} scene - Active Phaser GameScene.
     * @param {Phaser.Tilemaps.Tilemap} map - Instantiated Phaser Tilemap.
     * @param {string} layerName - Name of layer containing dual-grid terrain (e.g. 'ground' or 'grass').
     * @param {Array<Phaser.Tilemaps.Tileset>|Phaser.Tilemaps.Tileset} tilesets - Loaded tileset(s).
     * @param {Object} [options] - Configuration options.
     * @param {number} [options.depth=0] - Render depth of the layer.
     * @param {number} [options.baseTileSize=32] - Base world tile size in pixels.
     * @returns {Phaser.Tilemaps.TilemapLayer} The instantiated sub-quadrant layer.
     */
    static createDualGridLayer(scene, map, layerName, tilesets, options = {}) {
        const baseTileSize = options.baseTileSize || map.tileWidth || 32;
        const subTileSize = baseTileSize / 2; // 16px
        const depth = options.depth !== undefined ? options.depth : 0;

        // 1. Locate layer data and TileWeaver metadata
        const rawMapData = scene.cache.tilemap.get(map.key)?.data || map;
        const rawLayer = (rawMapData.layers || []).find(l => l.name === layerName);
        if (!rawLayer) {
            console.warn(`[TileWeaverPhaser] Layer '${layerName}' not found in map data.`);
            return map.createLayer(layerName, tilesets, 0, 0);
        }

        // 2. Extract terrainVertices & autotile mapping definitions
        const terrainVertices = this._extractTerrainVertices(rawLayer, rawMapData, map);
        if (!terrainVertices) {
            // Fallback to standard layer if no dual-grid terrain vertices are present
            const layer = map.createLayer(layerName, tilesets, 0, 0);
            if (layer) layer.setDepth(depth);
            return layer;
        }

        const autotiles = this._extractAutotileDefs(rawMapData);
        const materials = this._extractMaterialDefs(rawMapData);
        const tilesetList = Array.isArray(tilesets) ? tilesets : [tilesets];

        // 3. Create a high-resolution sub-grid Tilemap (2x width, 2x height, 16x16 tile size)
        const subWidth = map.width * 2;
        const subHeight = map.height * 2;

        // Construct 2D array of GIDs for the sub-grid (each cell = 4 sub-quadrants)
        const subData = this._buildSubQuadrantData({
            mapWidth: map.width,
            mapHeight: map.height,
            terrainVertices,
            autotiles,
            materials,
            tileset: tilesetList[0],
            baseTileSize,
            subTileSize
        });

        // 4. Instantiate Dynamic Phaser Tilemap Layer for Sub-Quadrants
        const subMap = scene.make.tilemap({
            data: subData,
            tileWidth: subTileSize,
            tileHeight: subTileSize,
            width: subWidth,
            height: subHeight
        });

        // Add matching tileset configured with 16x16 sub-tile metrics
        const subTilesets = tilesetList.map(ts => {
            return subMap.addTilesetImage(
                ts.name,
                ts.name,
                subTileSize,
                subTileSize,
                ts.tileMargin || 0,
                ts.tileSpacing || 0,
                ts.firstgid
            );
        });

        const subLayer = subMap.createLayer(0, subTilesets, 0, 0);
        if (subLayer) {
            subLayer.setDepth(depth);
            subLayer.setScale(1.0);
            subLayer.name = layerName;
        }

        console.log(`[TileWeaverPhaser] Successfully instantiated Dual-Grid 4-Quadrant Layer '${layerName}' (${subWidth}x${subHeight} @ 16px).`);
        return subLayer;
    }

    /**
     * Extracts 2D terrainVertices matrix from layer custom properties.
     * @private
     */
    static _extractTerrainVertices(rawLayer, rawMapData, map) {
        let vertices = null;

        // Check layer properties array
        if (rawLayer.properties) {
            const prop = Array.isArray(rawLayer.properties)
                ? rawLayer.properties.find(p => p.name === 'terrainVertices')
                : rawLayer.properties.terrainVertices;
            if (prop) {
                const val = typeof prop === 'object' ? prop.value : prop;
                vertices = typeof val === 'string' ? JSON.parse(val) : val;
            }
        }

        // Check map-level properties fallback
        if (!vertices && rawMapData.properties) {
            const prop = Array.isArray(rawMapData.properties)
                ? rawMapData.properties.find(p => p.name === `terrainVertices_${rawLayer.name}`)
                : rawMapData.properties[`terrainVertices_${rawLayer.name}`];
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

        // Check tileset wangsets (standard Tiled TMJ dual-grid export)
        if (rawMapData.tilesets) {
            rawMapData.tilesets.forEach(ts => {
                if (ts.wangsets) {
                    ts.wangsets.forEach(ws => {
                        let mapping = {};
                        let mode = 'dualgrid';
                        let isCliff = false;

                        if (ws.properties) {
                            ws.properties.forEach(p => {
                                if (p.name === 'mapping') {
                                    try { mapping = typeof p.value === 'string' ? JSON.parse(p.value) : p.value; } catch(e) {}
                                } else if (p.name === 'mode') {
                                    mode = p.value;
                                } else if (p.name === 'isCliff') {
                                    isCliff = !!p.value;
                                }
                            });
                        }

                        autotiles.push({
                            id: ws.name,
                            name: ws.name,
                            mode,
                            isCliff,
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
        return materials;
    }

    /**
     * Computes the 2x resolution sub-quadrant GID matrix.
     * @private
     */
    static _buildSubQuadrantData(params) {
        const { mapWidth, mapHeight, terrainVertices, autotiles, materials, tileset, baseTileSize, subTileSize } = params;
        const subW = mapWidth * 2;
        const subH = mapHeight * 2;
        const firstgid = tileset ? tileset.firstgid : 1;
        const cols = tileset ? (tileset.columns || (tileset.image ? Math.floor(tileset.image.width / subTileSize) : 1)) : 1;

        // Initialize 2D array [row][col]
        const data = Array.from({ length: subH }, () => new Array(subW).fill(0));

        const verts = terrainVertices;
        const vRows = verts.length;
        const vCols = verts[0]?.length || 0;

        for (let r = 0; r < mapHeight; r++) {
            for (let c = 0; c < mapWidth; c++) {
                // Fetch 4 corner vertices
                const vTL = (r < vRows && c < vCols) ? verts[r][c] : 0;
                const vTR = (r < vRows && c + 1 < vCols) ? verts[r][c + 1] : 0;
                const vBL = (r + 1 < vRows && c < vCols) ? verts[r + 1][c] : 0;
                const vBR = (r + 1 < vRows && c + 1 < vCols) ? verts[r + 1][c + 1] : 0;

                // Resolve 4 sub-quadrants: 0: TL, 1: TR, 2: BL, 3: BR
                const q0 = this._resolveQuadrantGID(c, r, vTL, vTR, vBL, vBR, 0, autotiles, materials, firstgid, cols);
                const q1 = this._resolveQuadrantGID(c, r, vTL, vTR, vBL, vBR, 1, autotiles, materials, firstgid, cols);
                const q2 = this._resolveQuadrantGID(c, r, vTL, vTR, vBL, vBR, 2, autotiles, materials, firstgid, cols);
                const q3 = this._resolveQuadrantGID(c, r, vTL, vTR, vBL, vBR, 3, autotiles, materials, firstgid, cols);

                // Place into 2x resolution grid
                data[r * 2][c * 2]         = q0; // Top-Left
                data[r * 2][c * 2 + 1]     = q1; // Top-Right
                data[r * 2 + 1][c * 2]     = q2; // Bottom-Left
                data[r * 2 + 1][c * 2 + 1] = q3; // Bottom-Right
            }
        }

        return data;
    }

    /**
     * Evaluates local vertex relationships and resolves the 16x16 tileset GID for a quadrant.
     * @private
     */
    static _resolveQuadrantGID(col, row, vTL, vTR, vBL, vBR, quadIndex, autotiles, materials, firstgid, columns) {
        const anchorVal = (quadIndex === 0) ? vTL : (quadIndex === 1 ? vTR : (quadIndex === 2 ? vBL : vBR));

        let vHoriz, vVert, vDiag;
        if (quadIndex === 0) { // TL
            vHoriz = vTR; vVert = vBL; vDiag = vBR;
        } else if (quadIndex === 1) { // TR
            vHoriz = vTL; vVert = vBR; vDiag = vBL;
        } else if (quadIndex === 2) { // BL
            vHoriz = vBR; vVert = vTL; vDiag = vTR;
        } else { // BR
            vHoriz = vBL; vVert = vTR; vDiag = vTL;
        }

        let partnerVal = null;
        let isHoriz = false;
        let isVert = false;

        if (vHoriz === anchorVal && vVert === anchorVal && vDiag === anchorVal) {
            partnerVal = null; // Pure solid quadrant
        } else if (vHoriz === anchorVal && vVert !== anchorVal) {
            partnerVal = vVert;
            isVert = true;
        } else if (vVert === anchorVal && vHoriz !== anchorVal) {
            partnerVal = vHoriz;
            isHoriz = true;
        } else if (vHoriz !== anchorVal && vVert !== anchorVal) {
            partnerVal = (vHoriz === vVert) ? vHoriz : (vVert === vDiag ? vHoriz : vVert);
            if (vVert === vDiag) isHoriz = true;
            else isVert = true;
        } else if (vDiag !== anchorVal) {
            partnerVal = vDiag;
        }

        // 1. Uniform solid quadrant
        if (partnerVal === null) {
            const mat = materials.get(anchorVal);
            const tx = mat ? (mat.tx * 2) + (quadIndex % 2) : (quadIndex % 2);
            const ty = mat ? (mat.ty * 2) + Math.floor(quadIndex / 2) : Math.floor(quadIndex / 2);
            return firstgid + (ty * columns + tx);
        }

        // 2. Multi-material transition quadrant
        const at = autotiles[0]; // Active dualgrid autotile
        if (!at || !at.mapping) {
            return firstgid + ((quadIndex % 2) + (Math.floor(quadIndex / 2) * columns));
        }

        let bitmask = 0;
        const overlayVal = partnerVal;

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

        const slot = at.mapping[`grid_${bitmask}`] || at.mapping['grid_0'] || { tx: 0, ty: 0 };
        const baseTx = Array.isArray(slot) ? slot[0].tx : (slot.tx || 0);
        const baseTy = Array.isArray(slot) ? slot[0].ty : (slot.ty || 0);

        // Sub-tile 16x16 offset within the 32x32 autotile slot
        const subTx = (baseTx * 2) + (quadIndex % 2);
        const subTy = (baseTy * 2) + Math.floor(quadIndex / 2);

        return firstgid + (subTy * columns + subTx);
    }
}
