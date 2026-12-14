/**
 * @fileoverview TileWeaver - Global Unique Material Terrain Swatch Subsystem (V2 Studio)
 * @subsystem Modals, Wizards & Material Studio
 * @archetype Interactive-DOMStudioController
 * @tickBudget <= 0.05ms Viewport HUD hotkeys; sub-16.6ms studio panel rendering with precalculated frequencies
 * @spatialAOI Viewport-local canvas HUD ribbon + map-wide terrainVertices frequency scan on panel refresh
 * @databaseResilience N/A (Client-side browser & headless Node editor state)
 * @memoryGC Batched DocumentFragment DOM assembly; zero per-frame allocations during idle/brush strokes
 * @authors TastyTails & TileWeaver Engineering
 * @frameBudget 0.05ms Viewport HUD hotkeys, sub-16.6ms studio panel rendering with precalculated frequencies
 * @coordinateSpace 2D Vertex Array [y][x] to Dual-Grid Corner Indices (0..15)
 * @stateInvariants Single-source-of-truth state.materials (including ecological aiMaterial), state.terrainStrokeValue, state.activeMaterialId
 * @historyTracked pushHistoryState() recorded on priority reorder, swap, duplicate, deletion, property save
 * @exportCompatibility Native JSON v3.3 / Tiled TMJ 1.10+ / NPC_Alpha WorldMap.fromTiledJSON
 * --------------------------------------------------------------------------------------
 * Handles:
 * 1. Synchronizing unique materials from registered autotiles (`state.autotiles`).
 * 2. Rendering Categorized Accordion Groups (🌿 Ground, 🏔️ Cliffs, 🧱 Walls).
 * 3. 3-Way View Density Modes (⊞ Rich, ☰ Compact List, 🔲 Visual Chips).
 * 4. Fluid Drag-and-Drop Visual Priority Reordering Stack with live map update and undo/redo.
 * 5. Procedural Composite Thumbnails (2-tier vertical cliff elevation slices, 16-tile wall connection profiles, ground transition corners).
 * 6. Floating Canvas Viewport "Active Swatch Ribbon" (HUD Hotkeys 1–5, auto-fade on painting, eyedropper auto-sync, pin/unpin).
 * 7. Real-time Fuzzy Search & Tag Filtering ('/', 'Escape' shortcuts).
 * 8. Clean, tactile swatch cards with zero button clutter on card face.
 * 9. Frictionless Right-Click & Hover [•••] Context Menu + Inline Quick Properties Drawer.
 * 10. Material selection, tool auto-switching ([T] for Terrain/Cliffs, [A] for Walls), and eyedropper handoff.
 */

(function() {
    window.TileWeaver = window.TileWeaver || {};

    const { state } = window.TileWeaver.stateModule;
    const { showMessage } = window.TileWeaver.toast;

    /**
     * Color palette generator for material visual accent badges if no color specified.
     */
    const MATERIAL_COLORS = ['#22c55e', '#d97706', '#06b6d4', '#a855f7', '#ec4899', '#eab308', '#3b82f6', '#14b8a6'];

    /** Active context menu target material ID */
    let activeContextMenuMaterialId = null;

    /** Active dragged material ID during drag-and-drop reordering */
    let draggedMaterialId = null;

    /** Active material ID inside inline quick properties drawer */
    let activeQuickDrawerMaterialId = null;

    /** Memoized UI transition frequencies cache keyed by terrainVerticesRevision */
    let cachedUiFreqsKey = '';
    let cachedUiFreqsValue = null;
    let swatchSearchRaf = null;

    function escapeHtml(val) {
        if (window.TileWeaver.dom && typeof window.TileWeaver.dom.escapeHtml === 'function') {
            return window.TileWeaver.dom.escapeHtml(val);
        }
        return String(val ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    /**
     * Authoritative ecological terrain presets provisioned on `alpha_ground_set` so designers
     * can paint NPC stealth cover, grazing flora, reptile basking stones, and plateau ramps out-of-the-box.
     */
    const ALPHA_ECOLOGICAL_SWATCH_PRESETS = Object.freeze([
        Object.freeze({ id: 'mat_tall_grass', name: 'Tall Grass', color: '#16a34a', tx: 19, ty: 1, aiMaterial: 'tall_grass' }),
        Object.freeze({ id: 'mat_clover_patch', name: 'Clover Patch', color: '#4ade80', tx: 20, ty: 1, aiMaterial: 'edible_vegetation' }),
        Object.freeze({ id: 'mat_sunlit_basking_stone', name: 'Sunlit Basking Stone', color: '#f59e0b', tx: 2, ty: 2, aiMaterial: 'sunbathing_spot' }),
        Object.freeze({ id: 'mat_plateau_ramp', name: 'Plateau Ramp', color: '#a8a29e', tx: 21, ty: 1, aiMaterial: 'elevated_terrain' })
    ]);

    /**
     * Infers a sensible canonical `aiMaterial` default from a material's display name and structural flags
     * when no explicit `aiMaterial` has been authored yet.
     *
     * @param {string} name - Human-readable material name
     * @param {boolean} isCliff - Whether the material is a 3D cliff autotile
     * @param {boolean} isWall - Whether the material is a 16-tile wall/fence autotile
     * @returns {string} Canonical `aiMaterial` string or `''`
     */
    function inferDefaultAiMaterial(name, isCliff, isWall) {
        if (isCliff) return 'elevated_terrain';
        if (isWall) return 'boulder';
        const lower = String(name || '').trim().toLowerCase();
        if (!lower) return '';
        if (lower.includes('water') || lower.includes('river') || lower.includes('lake') || lower.includes('pond')) return 'water_source';
        if (lower.includes('tall grass') || lower.includes('tall_grass')) return 'tall_grass';
        if (lower.includes('clover') || lower.includes('edible') || lower.includes('flora')) return 'edible_vegetation';
        if (lower.includes('basking') || lower.includes('sunlit') || lower.includes('sunbath')) return 'sunbathing_spot';
        if (lower.includes('ramp') || lower.includes('plateau') || lower.includes('elevat')) return 'elevated_terrain';
        if (lower.includes('sanctuary') || lower.includes('indoor')) return 'indoor_sanctuary';
        if (lower.includes('tree')) return 'tree';
        if (lower.includes('bush')) return 'bush';
        if (lower.includes('grass') || lower.includes('dirt') || lower.includes('sand') || lower.includes('meadow')) return 'ground';
        return '';
    }

    /**
     * Synchronizes a material's `aiMaterial` and `isBush` / `bushDepthPx` tags onto its anchor & variation
     * tile entries in `tileset.tileProperties` so Tiled TMJ exports emit accurate per-GID properties
     * without ever polluting a shared `mat1` (`grid_0`) base ground tile when `mat` is `mat2` (`RT-07/RT-08`).
     *
     * @param {Object} mat - Material swatch object
     */
    /**
     * Deep-clones optional pure-JSON foliage clump scatter properties (`RT2-03` / `RT2-12`).
     * Includes an inline JSON fallback so isolated unit tests that load `terrainSwatches.js`
     * without `foliageClumpScatter.js` (`test_material_properties.js`) still preserve scatter configs!
     */
    function cloneScatterProps(meta) {
        if (!meta || typeof meta !== 'object') return {};
        const fcs = window.TileWeaver && window.TileWeaver.foliageClumpScatter;
        if (fcs && typeof fcs.cloneMaterialScatterConfig === 'function') {
            return fcs.cloneMaterialScatterConfig(meta);
        }
        const out = {};
        if (Array.isArray(meta.scatterClumps) && meta.scatterClumps.length > 0) {
            out.scatterClumps = JSON.parse(JSON.stringify(meta.scatterClumps));
        }
        if (typeof meta.canopyHeightPx === 'number' && meta.canopyHeightPx > 0) {
            out.canopyHeightPx = Math.round(meta.canopyHeightPx);
        }
        if (meta.scatterDensity === 'sparse' || meta.scatterDensity === 'normal' || meta.scatterDensity === 'lush') {
            out.scatterDensity = meta.scatterDensity;
        }
        if (typeof meta.edgeTaper === 'boolean') {
            out.edgeTaper = meta.edgeTaper;
        }
        return out;
    }

    function resolveMaxDepthForMaterial(mat, baseTileH) {
        const th = Math.max(4, Number(baseTileH) || (state && state.TILE_SIZE) || 32);
        const fcs = window.TileWeaver && window.TileWeaver.foliageClumpScatter;
        if (fcs && typeof fcs.materialHasScatterClumps === 'function' && fcs.materialHasScatterClumps(mat)) {
            return fcs.resolveMaterialMaxCanopyPx(mat, state && state.tilesets, th);
        }
        if (mat && typeof mat.canopyHeightPx === 'number' && mat.canopyHeightPx > 63) {
            return Math.min(252, Math.round(mat.canopyHeightPx));
        }
        return Math.min(63, th);
    }

    function syncMaterialAnchorTileAiProperty(mat) {
        if (!mat || !state.tilesets) return;
        const ts = state.tilesets.find(t => t.id === mat.tilesetId);
        if (!ts || ts.isCollection) return;

        const hasExplicitBush = typeof mat.isBush === 'boolean';
        const inferredBush = hasExplicitBush ? mat.isBush : (mat.aiMaterial === 'tall_grass' || mat.aiMaterial === 'bush');
        const maxMatDepth = Math.max(63, resolveMaxDepthForMaterial(mat, ts.tileheight || state.TILE_SIZE || 32));
        const defaultDepth = Math.max(1, Math.min(63, Math.round(((ts.tileheight || state.TILE_SIZE || 32) * 0.375))));
        const effDepth = Math.max(1, Math.min(maxMatDepth, Math.round(Number(mat.bushDepthPx) || defaultDepth)));

        // Collect anchor + owned interior variation coordinates (STRICTLY excluding shared `grid_0` when `mat` is `mat2`!)
        const targetCoords = [];
        const seenCoords = new Set();
        const pushCoord = (cx, cy) => {
            if (typeof cx !== 'number' || typeof cy !== 'number') return;
            const k = `${cx}_${cy}`;
            if (!seenCoords.has(k)) {
                seenCoords.add(k);
                targetCoords.push({ tx: cx, ty: cy });
            }
        };
        pushCoord(typeof mat.tx === 'number' ? mat.tx : 0, typeof mat.ty === 'number' ? mat.ty : 0);
        if (Array.isArray(mat.variations)) {
            mat.variations.forEach(v => { if (v) pushCoord(v.tx, v.ty); });
        }

        const matNameLower = String(mat.name || '').trim().toLowerCase();
        const ownedAtIds = Array.isArray(mat.autotileIds) ? mat.autotileIds : [];
        if (Array.isArray(state.autotiles)) {
            state.autotiles.forEach(at => {
                if (!at || at.tilesetId !== ts.id || !at.mapping) return;
                if (at.isCliff || at.mode === 'cliff_6x5' || at.isWall || at.isWallpaper || at.mode === 'wallpaper') return;
                if (at.mode === 'dualgrid' || at.mode === 'overlay_dualgrid') {
                    if (!matNameLower) return;
                    const isMat1 = at.mat1Name && String(at.mat1Name).trim().toLowerCase() === matNameLower;
                    const isMat2 = at.mat2Name && String(at.mat2Name).trim().toLowerCase() === matNameLower;
                    if (isMat2) {
                        const raw15 = at.mapping.grid_15;
                        const arr15 = Array.isArray(raw15) ? raw15 : (raw15 ? [raw15] : []);
                        arr15.forEach(c => { if (c) pushCoord(c.tx, c.ty); });
                    } else if (isMat1 && at.mode !== 'overlay_dualgrid') {
                        const raw0 = at.mapping.grid_0;
                        const arr0 = Array.isArray(raw0) ? raw0 : (raw0 ? [raw0] : []);
                        arr0.forEach(c => { if (c) pushCoord(c.tx, c.ty); });
                    }
                } else if (ownedAtIds.includes(at.id) || (matNameLower && at.mat1Name && String(at.mat1Name).trim().toLowerCase() === matNameLower)) {
                    // Single-material autotiles (`9slice`, `47tile`, `16tile`, `25tile`): propagate across all owned patch slots
                    Object.values(at.mapping).forEach(rawSlot => {
                        const arr = Array.isArray(rawSlot) ? rawSlot : (rawSlot ? [rawSlot] : []);
                        arr.forEach(c => { if (c) pushCoord(c.tx, c.ty); });
                    });
                }
            });
        }

        ts.tileProperties = ts.tileProperties || {};

        if (!mat.aiMaterial && !hasExplicitBush) {
            targetCoords.forEach(({ tx, ty }) => {
                const existing = ts.tileProperties[`${tx}_${ty}`] || ts.tileProperties[`tile_${tx}_${ty}`];
                if (existing && existing.aiMaterial) {
                    existing.aiMaterial = '';
                }
            });
            return;
        }

        targetCoords.forEach(({ tx, ty }) => {
            const rawKey = `${tx}_${ty}`;
            const tileKey = `tile_${tx}_${ty}`;
            const existing = ts.tileProperties[rawKey] || ts.tileProperties[tileKey];
            const baseProps = existing || {
                name: mat.name || '',
                terrainType: 'Meadow',
                passable: (mat.aiMaterial === 'water_source' || mat.aiMaterial === 'cliff_wall' || mat.aiMaterial === 'boulder') ? 'solid' : 'passable',
                speedMult: 1.0,
                isLadder: false,
                isDamage: false,
                isBush: inferredBush,
                aiMaterial: mat.aiMaterial || '',
                custom: {}
            };
            if (mat.aiMaterial !== undefined) {
                baseProps.aiMaterial = mat.aiMaterial || '';
            }
            if (hasExplicitBush || mat.aiMaterial === 'tall_grass' || mat.aiMaterial === 'bush') {
                baseProps.isBush = inferredBush;
                if (inferredBush) {
                    baseProps.bushDepthPx = effDepth;
                } else {
                    delete baseProps.bushDepthPx;
                }
            }
            ts.tileProperties[rawKey] = baseProps;
            ts.tileProperties[tileKey] = baseProps;
        });

        state.highGrassRevision = (state.highGrassRevision || 0) + 1;
    }

    /**
     * Provisions the 4 canonical ecological terrain swatches (`Tall Grass`, `Clover Patch`,
     * `Sunlit Basking Stone`, `Plateau Ramp`) whenever an `alpha_ground_set` tileset is loaded.
     * WHY: Guarantees designers opening `alpha_map.json` in TileWeaver immediately see paintable
     * NPC ecological swatches without perturbing synthetic unit-test tilesets.
     *
     * @param {boolean} [force=false] - Re-seed missing ecological swatches even if already seeded once
     * @returns {number} Count of newly added ecological swatches
     */
    function ensureAlphaGroundEcologicalSwatches(force = false) {
        if (!Array.isArray(state.tilesets) || state.tilesets.length === 0) return 0;
        const alphaTs = state.tilesets.find(t => {
            const n = String(t.name || '').toLowerCase();
            const f = String(t.filename || t.imagePath || '').toLowerCase();
            return n === 'alpha_ground_set' || f.includes('alpha_ground_set');
        });
        if (!alphaTs) return 0;
        if (state.projectProfile !== 'ecological') {
            state.projectProfile = 'ecological';
            if (window.TileWeaver.dom && typeof window.TileWeaver.dom.syncProjectProfileUI === 'function') {
                window.TileWeaver.dom.syncProjectProfileUI();
            }
        }
        if (!force && state._alphaEcologicalSwatchesSeeded === alphaTs.id) return 0;

        state.materials = state.materials || [];
        state.autotiles = state.autotiles || [];
        let added = 0;

        for (let i = 0; i < ALPHA_ECOLOGICAL_SWATCH_PRESETS.length; i++) {
            const preset = ALPHA_ECOLOGICAL_SWATCH_PRESETS[i];
            const alreadyExists = state.materials.some(m =>
                m && (m.id === preset.id || String(m.name || '').toLowerCase() === preset.name.toLowerCase())
            );
            if (alreadyExists) continue;

            const autoId = `at_eco_${preset.aiMaterial}`;
            let ecoAt = state.autotiles.find(a => a && a.id === autoId);
            if (!ecoAt) {
                ecoAt = {
                    id: autoId,
                    name: `${preset.name} (Ecological)`,
                    mode: 'dualgrid',
                    tilesetId: alphaTs.id,
                    mat1Name: preset.name,
                    mat2Name: preset.name,
                    mapping: {
                        grid_0: { tx: preset.tx, ty: preset.ty },
                        grid_15: { tx: preset.tx, ty: preset.ty }
                    }
                };
                state.autotiles.push(ecoAt);
            }

            const vertexVal = state.materials.length;
            const newMat = {
                id: preset.id,
                name: preset.name,
                color: preset.color,
                priority: vertexVal,
                vertexVal: vertexVal,
                tilesetId: alphaTs.id,
                tx: preset.tx,
                ty: preset.ty,
                aiMaterial: preset.aiMaterial,
                isCliff: false,
                isWall: false,
                isStandalone: true,
                autotileIds: [ecoAt.id]
            };
            state.materials.push(newMat);
            syncMaterialAnchorTileAiProperty(newMat);
            added++;
        }

        state._alphaEcologicalSwatchesSeeded = alphaTs.id;
        return added;
    }

    /**
     * Scans state.autotiles (dualgrid autotiles) to build/update state.materials map.
     * Deduplicates materials by name (case-insensitive) so that 'Grass' is a single global swatch.
     * 
     * @OPTIMIZATION Single-pass bucket classification loop over state.autotiles to eliminate 3 intermediate array allocations.
     * @returns {void}
     */
    function syncMaterialsFromAutotiles() {
        if (window.TileWeaver.stateModule && typeof window.TileWeaver.stateModule.sanitizeAutotileIds === 'function') {
            window.TileWeaver.stateModule.sanitizeAutotileIds();
        }

        state.materials = state.materials || [];
        const existingMetaMap = new Map();
        const existingSurfaceMaterials = [];
        state.materials.forEach(m => {
            if (!m) return;
            if (m.isSurface) {
                existingSurfaceMaterials.push(m);
            } else if (m.name) {
                existingMetaMap.set(m.name.toLowerCase(), m);
            }
        });

        const matMap = new Map();
        let colorIdx = 0;

        // Single-pass bucket classification for ground, cliff, wall, and wallpaper facade autotiles
        const groundAutotiles = [];
        const cliffAutotiles = [];
        const wallAutotiles = [];
        const wallpaperAutotiles = [];

        for (const at of (state.autotiles || [])) {
            if (!at) continue;
            if (at.isWallpaper || at.mode === 'wallpaper') {
                wallpaperAutotiles.push(at);
            } else if (at.isWall || at.mode === '16tile' || at.mode === 'wall_9x3' || at.mode === 'wall') {
                wallAutotiles.push(at);
            } else if (at.isCliff || at.mode === 'cliff_6x5') {
                cliffAutotiles.push(at);
            } else if (at.mode === 'dualgrid' || at.mode === 'overlay_dualgrid') {
                groundAutotiles.push(at);
            }
        }

        const defaultTsId = (state.tilesets.find(t => !t.isCollection) || state.tilesets[0] || {}).id;

        // Step 1: Register Ground Autotiles FIRST (mat1Name -> grid_0, mat2Name -> grid_15)
        groundAutotiles.forEach(at => {
            const m = at.mapping || {};
            const name1 = (at.mat1Name || 'Base Material').trim();
            const key1 = name1.toLowerCase();
            const raw1 = m['grid_0'] || Object.values(m)[0];
            const tile1 = Array.isArray(raw1) ? raw1[0] : raw1;
            const meta1 = existingMetaMap.get(key1);
            const tsId = (state.tilesets.some(t => t.id === at.tilesetId) ? at.tilesetId : defaultTsId) || at.tilesetId;

            if (!matMap.has(key1)) {
                matMap.set(key1, {
                    id: meta1 ? meta1.id : 'mat_' + key1.replace(/\s+/g, '_'),
                    name: name1,
                    color: (meta1 && meta1.color) ? meta1.color : (at.mat1Color || MATERIAL_COLORS[colorIdx++ % MATERIAL_COLORS.length]),
                    priority: (meta1 && typeof meta1.priority === 'number') ? meta1.priority : undefined,
                    aiMaterial: (meta1 && meta1.aiMaterial !== undefined) ? meta1.aiMaterial : inferDefaultAiMaterial(name1, false, false),
                    isBush: (meta1 && typeof meta1.isBush === 'boolean') ? meta1.isBush : undefined,
                    bushDepthPx: (meta1 && typeof meta1.bushDepthPx === 'number') ? meta1.bushDepthPx : undefined,
                    ...cloneScatterProps(meta1),
                    isStandalone: !!(meta1 && meta1.isStandalone),
                    tilesetId: tsId,
                    tx: tile1 ? tile1.tx : 0,
                    ty: tile1 ? tile1.ty : 0,
                    autotileIds: [at.id],
                    isCliff: false,
                    isWall: false
                });
            } else {
                const existing = matMap.get(key1);
                if (!existing.autotileIds.includes(at.id)) {
                    existing.autotileIds.push(at.id);
                }
                if (!existing.tilesetId && tsId) existing.tilesetId = tsId;
                if (!meta1 && at.mat1Color) existing.color = at.mat1Color;
            }

            const name2 = (at.mat2Name || 'Overlay Material').trim();
            const key2 = name2.toLowerCase();
            const raw2 = m['grid_15'] || Object.values(m)[0];
            const tile2 = Array.isArray(raw2) ? raw2[0] : raw2;
            const meta2 = existingMetaMap.get(key2);

            if (!matMap.has(key2)) {
                matMap.set(key2, {
                    id: meta2 ? meta2.id : 'mat_' + key2.replace(/\s+/g, '_'),
                    name: name2,
                    color: (meta2 && meta2.color) ? meta2.color : (at.mat2Color || MATERIAL_COLORS[colorIdx++ % MATERIAL_COLORS.length]),
                    priority: (meta2 && typeof meta2.priority === 'number')
                        ? meta2.priority
                        : (typeof at.mat2Priority === 'number' ? at.mat2Priority : undefined),
                    aiMaterial: (meta2 && meta2.aiMaterial !== undefined) ? meta2.aiMaterial : inferDefaultAiMaterial(name2, false, false),
                    isBush: (meta2 && typeof meta2.isBush === 'boolean') ? meta2.isBush : undefined,
                    bushDepthPx: (meta2 && typeof meta2.bushDepthPx === 'number') ? meta2.bushDepthPx : undefined,
                    ...cloneScatterProps(meta2),
                    isStandalone: !!(meta2 && meta2.isStandalone),
                    tilesetId: tsId,
                    tx: tile2 ? tile2.tx : 0,
                    ty: tile2 ? tile2.ty : 0,
                    autotileIds: [at.id],
                    isCliff: false,
                    isWall: false
                });
            } else {
                const existing = matMap.get(key2);
                if (!existing.autotileIds.includes(at.id)) {
                    existing.autotileIds.push(at.id);
                }
                if (!existing.tilesetId && tsId) existing.tilesetId = tsId;
                if (!meta2 && at.mat2Color) existing.color = at.mat2Color;
            }
        });

        // Step 2: Register Cliff Autotiles SECOND
        // IMPORTANT: `cliff_6x5` 2.5D autotiles MUST NEVER overwrite an existing ground material (`isCliff === false`,
        // e.g. when `1. Cliff Top` is `'Grass'`) or merge two distinct `cliff_6x5` rock styles into one swatch!
        const cliffElev = window.TileWeaver.cliffElevation;
        cliffAutotiles.forEach(at => {
            if (cliffElev) {
                if (typeof cliffElev.getStyleIdxForAutotile === 'function') cliffElev.getStyleIdxForAutotile(at.id);
                if (typeof cliffElev.stampCliffAutotileProperties === 'function') cliffElev.stampCliffAutotileProperties(at);
            }
            const m = at.mapping || {};
            const is6x5 = at.mode === 'cliff_6x5';
            let name1 = (at.mat1Name || 'Cliffs').trim();
            let key1 = name1.toLowerCase();
            const raw1 = m['grid_15'] || m['grid_0'] || m['cliff_surface'];
            const tile1 = Array.isArray(raw1) ? raw1[0] : raw1;
            const tsId = (state.tilesets.some(t => t.id === at.tilesetId) ? at.tilesetId : defaultTsId) || at.tilesetId;

            if (is6x5 && matMap.has(key1)) {
                const candidateWall = (at.mat2Name || '').trim();
                const candidateName = (at.name && !matMap.has(at.name.trim().toLowerCase()))
                    ? at.name.trim()
                    : (candidateWall ? `${name1} (${candidateWall})` : `${name1} (${at.id})`);
                name1 = candidateName;
                key1 = name1.toLowerCase();
                let suffix = 2;
                while (matMap.has(key1)) {
                    name1 = `${candidateName} ${suffix++}`;
                    key1 = name1.toLowerCase();
                }
            }

            const meta1 = existingMetaMap.get(key1) || (is6x5
                ? (state.materials || []).find(em => em && em.isCliff && Array.isArray(em.autotileIds) && em.autotileIds.includes(at.id))
                : null);

            if (!matMap.has(key1)) {
                matMap.set(key1, {
                    id: meta1 ? meta1.id : 'mat_' + key1.replace(/[^a-z0-9_]+/g, '_'),
                    name: name1,
                    color: meta1 ? meta1.color : MATERIAL_COLORS[colorIdx++ % MATERIAL_COLORS.length],
                    priority: (meta1 && typeof meta1.priority === 'number') ? meta1.priority : undefined,
                    aiMaterial: (meta1 && meta1.aiMaterial !== undefined) ? meta1.aiMaterial : inferDefaultAiMaterial(name1, true, false),
                    tilesetId: tsId,
                    tx: tile1 ? tile1.tx : 0,
                    ty: tile1 ? tile1.ty : 0,
                    autotileIds: [at.id],
                    isCliff: true,
                    isWall: false
                });
            } else {
                const existing = matMap.get(key1);
                if (!existing.autotileIds.includes(at.id)) {
                    existing.autotileIds.push(at.id);
                }
                existing.isCliff = true;
                if (!existing.tilesetId && tsId) existing.tilesetId = tsId;
            }
        });

        // Step 3: Register Wall Autotiles THIRD (Single Unified Wall/Fence Swatch from mat1Name or name)
        wallAutotiles.forEach(at => {
            const m = at.mapping || {};
            const name1 = (at.mat1Name || at.name || 'Wall Material').trim();
            const key1 = name1.toLowerCase();
            const raw1 = m['post'] || m['solid'] || m['pipeH'] || m['cross'] || m['cornerTL'] || Object.values(m)[0];
            const tile1 = Array.isArray(raw1) ? raw1[0] : raw1;
            const meta1 = existingMetaMap.get(key1);
            const tsId = (state.tilesets.some(t => t.id === at.tilesetId) ? at.tilesetId : defaultTsId) || at.tilesetId;

            if (!matMap.has(key1)) {
                matMap.set(key1, {
                    id: meta1 ? meta1.id : 'mat_' + key1.replace(/\s+/g, '_'),
                    name: name1,
                    color: meta1 ? meta1.color : '#3b82f6',
                    priority: (meta1 && typeof meta1.priority === 'number') ? meta1.priority : undefined,
                    aiMaterial: (meta1 && meta1.aiMaterial !== undefined) ? meta1.aiMaterial : inferDefaultAiMaterial(name1, false, true),
                    tilesetId: tsId,
                    tx: tile1 ? tile1.tx : 0,
                    ty: tile1 ? tile1.ty : 0,
                    autotileIds: [at.id],
                    isCliff: false,
                    isWall: true,
                    type: 'wall'
                });
            } else {
                const existing = matMap.get(key1);
                if (!existing.autotileIds.includes(at.id)) {
                    existing.autotileIds.unshift(at.id);
                }
                existing.isWall = true;
                if (tile1) {
                    existing.tx = tile1.tx;
                    existing.ty = tile1.ty;
                }
                if (tsId) existing.tilesetId = tsId;
            }
        });

        // Step 3B: Register 2.5D Interior Wallpaper Facade Autotiles inside unified `🧱 Walls` category (`isWall: true, isWallpaper: true`)
        const wpMod = window.TileWeaver.wallpaperFacade;
        wallpaperAutotiles.forEach(at => {
            if (wpMod && typeof wpMod.stampWallpaperAutotileProperties === 'function') {
                wpMod.stampWallpaperAutotileProperties(at);
            }
            const m = at.mapping || {};
            let name1 = (at.mat1Name || at.name || 'Wallpaper Facade').trim();
            let key1 = 'wp::' + at.id;
            if (matMap.has(name1.toLowerCase())) {
                const collide = matMap.get(name1.toLowerCase());
                if (collide && !collide.isWallpaper) {
                    name1 = `${name1} (Facade)`;
                }
            }
            const raw1 = m['top_c'] || m['mid_c'] || m['bot_c'] || m['h1_c'] || Object.values(m)[0];
            const tile1 = Array.isArray(raw1) ? raw1[0] : raw1;
            const meta1 = (state.materials || []).find(em => em && em.isWallpaper && (
                em.id === `wall_${at.id}` || (Array.isArray(em.autotileIds) && em.autotileIds.includes(at.id))
            )) || existingMetaMap.get(name1.toLowerCase());
            const tsId = (state.tilesets.some(t => t.id === at.tilesetId) ? at.tilesetId : defaultTsId) || at.tilesetId;

            matMap.set(key1, {
                id: (meta1 && meta1.isWallpaper) ? meta1.id : `wall_${at.id}`,
                name: name1,
                color: (meta1 && meta1.isWallpaper && meta1.color) ? meta1.color : '#a855f7',
                priority: (meta1 && typeof meta1.priority === 'number') ? meta1.priority : undefined,
                aiMaterial: (meta1 && meta1.aiMaterial !== undefined)
                    ? meta1.aiMaterial
                    : ((typeof at.aiMaterial === 'string' && at.aiMaterial) ? at.aiMaterial : inferDefaultAiMaterial(name1, false, true)),
                tilesetId: tsId,
                tx: tile1 ? tile1.tx : 0,
                ty: tile1 ? tile1.ty : 0,
                autotileIds: [at.id],
                isCliff: false,
                isWall: true,
                isWallpaper: true,
                type: 'wallpaper'
            });
        });

        // Step 4: Preserve pure standalone ecological swatches not backed by an autotile
        const activeAtIds = new Set((state.autotiles || []).filter(Boolean).map(a => a.id));
        existingMetaMap.forEach((meta, key) => {
            if (!matMap.has(key) && meta && meta.isStandalone) {
                const hasLinkedAt = Array.isArray(meta.autotileIds) && meta.autotileIds.length > 0;
                if (!hasLinkedAt || meta.autotileIds.some(id => activeAtIds.has(id))) {
                    matMap.set(key, {
                        ...meta,
                        ...cloneScatterProps(meta),
                        aiMaterial: meta.aiMaterial !== undefined ? meta.aiMaterial : inferDefaultAiMaterial(meta.name, !!meta.isCliff, !!meta.isWall),
                        autotileIds: Array.isArray(meta.autotileIds) ? meta.autotileIds.filter(id => activeAtIds.has(id)) : []
                    });
                }
            }
        });

        // Step 4B: Preserve cell-exact Floor & Surface Variation Swatches (`isSurface: true`, zero dummy Dual-Grid autotiles!)
        const activeTsIds = new Set((state.tilesets || []).filter(Boolean).map(t => t.id));
        const normVarsFn = window.TileWeaver.stateModule && window.TileWeaver.stateModule.normalizeSurfaceVariations;
        existingSurfaceMaterials.forEach((surf, sIdx) => {
            if (!surf) return;
            const resolvedTsId = (surf.tilesetId && (activeTsIds.size === 0 || activeTsIds.has(surf.tilesetId)))
                ? surf.tilesetId
                : (defaultTsId || surf.tilesetId || 'ts_1');
            const normVars = typeof normVarsFn === 'function'
                ? normVarsFn(surf.variations, { tx: surf.tx || 0, ty: surf.ty || 0 })
                : (Array.isArray(surf.variations) && surf.variations.length > 0
                    ? surf.variations
                    : [{ tx: surf.tx || 0, ty: surf.ty || 0, rate: 100, weight: 100, locked: false, isBase: true, phaseGroup: 'A' }]);
            const surfId = surf.id || ('mat_surface_' + (sIdx + 1));
            matMap.set('surface::' + surfId, {
                ...surf,
                id: surfId,
                name: surf.name || `Floor Swatch ${sIdx + 1}`,
                color: surf.color || '#d97706',
                tilesetId: resolvedTsId,
                tx: normVars[0] ? normVars[0].tx : (surf.tx || 0),
                ty: normVars[0] ? normVars[0].ty : (surf.ty || 0),
                isSurface: true,
                isStandalone: false,
                isCliff: false,
                isWall: false,
                isWallpaper: false,
                type: 'surface',
                tags: Array.isArray(surf.tags) && surf.tags.length > 0 ? surf.tags.slice() : ['floor'],
                autotileIds: [],
                distributionMode: surf.distributionMode === 'organic' ? 'organic' : 'uniform',
                patternMode: (surf.patternMode === 'checkerboard' || surf.patternMode === 'running_bond') ? surf.patternMode : 'free',
                avoidAdjacentDuplicates: surf.avoidAdjacentDuplicates !== false,
                allowFlipH: Boolean(surf.allowFlipH),
                allowFlipV: Boolean(surf.allowFlipV),
                allowRotate90: Boolean(surf.allowRotate90),
                variations: normVars,
                aiMaterial: surf.aiMaterial !== undefined ? surf.aiMaterial : '',
                ...cloneScatterProps(surf)
            });
        });

        // Convert Map to array and assign integer vertex values (0, 1, 2, ...) and priorities
        state.materials = Array.from(matMap.values()).map((mat, idx) => {
            mat.vertexVal = idx;
            if (typeof mat.priority !== 'number') {
                mat.priority = idx;
            }
            if (typeof mat.aiMaterial !== 'string') {
                mat.aiMaterial = mat.isSurface ? '' : inferDefaultAiMaterial(mat.name, !!mat.isCliff, !!mat.isWall);
            }
            return mat;
        });

        // Initialize UI search, density mode, ribbon state, and accordion defaults if unset
        state.swatchSearchQuery = state.swatchSearchQuery || '';
        state.swatchDensityMode = state.swatchDensityMode || 'rich';
        state.materialCategoryFilter = state.materialCategoryFilter || 'all';
        state.swatchAccordionState = state.swatchAccordionState || { ground: true, floor: true, cliff: true, wall: true };
        if (state.swatchAccordionState.floor === undefined) {
            state.swatchAccordionState.floor = true;
        }
        state.pinnedMaterialIds = state.pinnedMaterialIds || [];
        state.recentMaterialIds = state.recentMaterialIds || [];

        if (state.activeSurfaceMaterialId && !state.materials.some(m => m && m.isSurface && m.id === state.activeSurfaceMaterialId)) {
            state.activeSurfaceMaterialId = null;
        }

        // Set default activeMaterialId if unset or invalid
        if (state.materials.length > 0 && (!state.activeMaterialId || !state.materials.some(m => m.id === state.activeMaterialId))) {
            state.activeMaterialId = state.materials[0].id;
            state.terrainStrokeValue = state.materials[0].vertexVal;
            if (state.materials[0].autotileIds && state.materials[0].autotileIds.length > 0) {
                state.activeAutotileId = state.materials[0].autotileIds[0];
            }
        }
    }

    /**
     * Swaps left sidebar panels between [Tileset Manager] and [Terrain Swatches].
     */
    function setSidebarTab(tabName) {
        state.activeSidebarTab = tabName;
        const tabTilesetBtn = document.getElementById('tab-sidebar-tileset');
        const tabTerrainBtn = document.getElementById('tab-sidebar-terrain');
        const panelTileset = document.getElementById('panel-tileset-manager');
        const panelTerrain = document.getElementById('panel-terrain-swatches');

        if (tabName === 'swatches') {
            if (tabTilesetBtn) tabTilesetBtn.className = "flex-1 py-2 px-3 flex items-center justify-center gap-1.5 border-b-2 border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-850 transition-colors";
            if (tabTerrainBtn) tabTerrainBtn.className = "flex-1 py-2 px-3 flex items-center justify-center gap-1.5 border-b-2 border-teal-500 text-white bg-slate-800 transition-colors font-bold";
            if (panelTileset) panelTileset.classList.add('hidden');
            if (panelTerrain) panelTerrain.classList.remove('hidden');
        } else {
            if (tabTilesetBtn) tabTilesetBtn.className = "flex-1 py-2 px-3 flex items-center justify-center gap-1.5 border-b-2 border-blue-500 text-white bg-slate-800 transition-colors font-bold";
            if (tabTerrainBtn) tabTerrainBtn.className = "flex-1 py-2 px-3 flex items-center justify-center gap-1.5 border-b-2 border-transparent text-slate-400 hover:text-slate-200 hover:bg-slate-850 transition-colors";
            if (panelTileset) panelTileset.classList.remove('hidden');
            if (panelTerrain) panelTerrain.classList.add('hidden');
        }
    }

    /**
     * Selects a material swatch, updates UI active highlights, updates HUD ribbon, and switches to the appropriate drawing tool.
     */
    function selectMaterialSwatch(materialId) {
        state.activeMaterialId = materialId;
        state.selectedTerrainMaterialId = materialId;
        const mat = state.materials ? state.materials.find(m => m.id === materialId) : null;

        if (mat) {
            // Update Recent Material Stack for HUD ribbon
            state.recentMaterialIds = state.recentMaterialIds || [];
            state.recentMaterialIds = state.recentMaterialIds.filter(id => id !== materialId);
            state.recentMaterialIds.unshift(materialId);
            if (state.recentMaterialIds.length > 8) {
                state.recentMaterialIds = state.recentMaterialIds.slice(0, 8);
            }

            if (mat.isSurface) {
                state.activeSurfaceMaterialId = mat.id;
                if (mat.tilesetId && Array.isArray(state.tilesets)) {
                    const tsIdx = state.tilesets.findIndex(t => t && t.id === mat.tilesetId);
                    if (tsIdx !== -1) {
                        state.activeTilesetIndex = tsIdx;
                        if (window.TileWeaver.tilesetManager && typeof window.TileWeaver.tilesetManager.renderTilesetSelect === 'function') {
                            window.TileWeaver.tilesetManager.renderTilesetSelect();
                        }
                    }
                }
                if (Array.isArray(mat.variations) && mat.variations.length > 0) {
                    mat.tx = mat.variations[0].tx;
                    mat.ty = mat.variations[0].ty;
                }
                state.selectedStamp = { col: mat.tx || 0, row: mat.ty || 0, width: 1, height: 1 };
                const varCount = Array.isArray(mat.variations) && mat.variations.length > 0 ? mat.variations.length : 1;
                showMessage(`Selected '${mat.name}' Floor Swatch (${varCount} ${varCount === 1 ? 'tile' : 'variations'}) — paint with Brush [P], Bucket [B], Rect [R], or Line [L]!`, 'success');

                renderTerrainSwatchesUI();
                renderSwatchRibbonHUD();

                if (!['paint', 'bucket', 'rect', 'line'].includes(state.currentTool)) {
                    if (window.TileWeaver.tools && typeof window.TileWeaver.tools.selectTool === 'function') {
                        window.TileWeaver.tools.selectTool('paint');
                    }
                } else {
                    if (window.TileWeaver.viewport && typeof window.TileWeaver.viewport.updateContextualHUD === 'function') {
                        window.TileWeaver.viewport.updateContextualHUD(state.currentTool);
                    }
                    if (window.TileWeaver.rendering) {
                        if (typeof window.TileWeaver.rendering.drawTileset === 'function') window.TileWeaver.rendering.drawTileset();
                        if (typeof window.TileWeaver.rendering.drawMap === 'function') window.TileWeaver.rendering.drawMap();
                    }
                }
                return;
            }

            state.activeSurfaceMaterialId = null;

            if (mat.autotileIds && mat.autotileIds.length > 0) {
                state.activeAutotileId = mat.autotileIds[0];
                const at = state.autotiles.find(a => a.id === state.activeAutotileId);

                if (at) {
                    if (at.tilesetId) {
                        const tsIdx = state.tilesets.findIndex(t => t.id === at.tilesetId);
                        if (tsIdx !== -1) {
                            state.activeTilesetIndex = tsIdx;
                            if (window.TileWeaver.tilesetManager) {
                                window.TileWeaver.tilesetManager.renderTilesetSelect();
                            }
                            if (window.TileWeaver.rendering) {
                                window.TileWeaver.rendering.drawTileset();
                            }
                        }
                    }

                    if (at.mapping) {
                        if (at.isWallpaper || at.mode === 'wallpaper') {
                            const raw = at.mapping['top_c'] || at.mapping['mid_c'] || at.mapping['bot_c'] || at.mapping['h1_c'] || Object.values(at.mapping)[0];
                            const tile = Array.isArray(raw) ? raw[0] : raw;
                            if (tile) {
                                mat.tx = tile.tx;
                                mat.ty = tile.ty;
                                mat.tilesetId = at.tilesetId;
                            }
                        } else if (at.isWall || at.mode === '16tile' || at.mode === 'wall_9x3' || at.mode === 'wall') {
                            const raw = at.mapping['post'] || at.mapping['solid'] || at.mapping['pipeH'] || at.mapping['cross'] || Object.values(at.mapping)[0];
                            const tile = Array.isArray(raw) ? raw[0] : raw;
                            if (tile) {
                                mat.tx = tile.tx;
                                mat.ty = tile.ty;
                                mat.tilesetId = at.tilesetId;
                            }
                        } else if (at.isCliff || at.mode === 'cliff_6x5') {
                            const raw = at.mapping['grid_15'] || Object.values(at.mapping)[0];
                            const tile = Array.isArray(raw) ? raw[0] : raw;
                            if (tile) {
                                mat.tx = tile.tx;
                                mat.ty = tile.ty;
                                mat.tilesetId = at.tilesetId;
                            }
                        } else {
                            const isMat1 = at.mat1Name && at.mat1Name.toLowerCase() === mat.name.toLowerCase();
                            const slotKey = isMat1 ? 'grid_0' : 'grid_15';
                            const raw = at.mapping[slotKey] || Object.values(at.mapping)[0];
                            const tile = Array.isArray(raw) ? raw[0] : raw;
                            if (tile) {
                                mat.tx = tile.tx;
                                mat.ty = tile.ty;
                                mat.tilesetId = at.tilesetId;
                            }
                        }
                    }
                }
            }

            if (window.TileWeaver.tilesetManager && typeof window.TileWeaver.tilesetManager.renderAutotileSelect === 'function') {
                window.TileWeaver.tilesetManager.renderAutotileSelect();
            }

            state.terrainStrokeValue = mat.vertexVal;

            if (mat.isWallpaper) {
                showMessage(`Selected '${mat.name}' Wallpaper Facade! Selected Wallpaper Tool [W] — drag along walls or Room Fill.`, "success");
            } else if (mat.isWall) {
                showMessage(`Selected '${mat.name}' Wall Swatch! Selected Autotile Tool [A] — paint on map.`, "success");
            } else {
                showMessage(`Selected '${mat.name}' Terrain Swatch (Priority ${mat.priority})!`, "info");
            }
        }

        renderTerrainSwatchesUI();
        renderSwatchRibbonHUD();

        // Switch tool: Wallpaper [W] for Facades, Autotile [A] for Wall Caps, Cliff Sculpt [C] for 6x5 Cliffs, Terrain [T] for Ground
        const primaryAt = (mat && Array.isArray(mat.autotileIds) && mat.autotileIds.length > 0 && Array.isArray(state.autotiles))
            ? state.autotiles.find(a => a && a.id === mat.autotileIds[0])
            : null;
        const isCliff6x5 = Boolean(mat && mat.isCliff && primaryAt && primaryAt.mode === 'cliff_6x5');
        const isWallpaperMat = Boolean(mat && (mat.isWallpaper || (primaryAt && (primaryAt.isWallpaper || primaryAt.mode === 'wallpaper'))));

        if (isWallpaperMat) {
            if (state.currentTool !== 'wallpaper') {
                window.TileWeaver.tools.selectTool('wallpaper');
            }
        } else if (mat && mat.isWall) {
            window.TileWeaver.tools.selectTool('autotile');
        } else if (isCliff6x5) {
            if (state.currentTool !== 'cliff') {
                window.TileWeaver.tools.selectTool('cliff');
            }
        } else {
            if (state.currentTool !== 'terrain' && state.currentTool !== 'terrainBucket') {
                window.TileWeaver.tools.selectTool('terrain');
            }
        }
    }

    /**
     * Sets material category filter ('all', 'ground', 'cliff', 'wall') and re-renders swatches.
     */
    function setMaterialCategoryFilter(category) {
        state.materialCategoryFilter = category;
        updateCategoryFilterButtonStyles();
        renderTerrainSwatchesUI();
    }

    /**
     * Sets swatch density mode ('rich', 'compact', 'chips') and re-renders swatches.
     */
    function setSwatchDensityMode(mode) {
        state.swatchDensityMode = mode;
        updateDensityModeButtonStyles();
        renderTerrainSwatchesUI();
    }

    /**
     * Updates active visual styling on 3-way density toggle buttons.
     */
    function updateDensityModeButtonStyles() {
        const mode = state.swatchDensityMode || 'rich';
        const activeClass = "p-1 rounded text-[10px] bg-slate-800 text-teal-300 font-bold transition-colors";
        const inactiveClass = "p-1 rounded text-[10px] hover:text-white text-slate-400 transition-colors";

        const btnRich = document.getElementById('btn-swatch-density-rich');
        const btnCompact = document.getElementById('btn-swatch-density-compact');
        const btnChips = document.getElementById('btn-swatch-density-chips');

        if (btnRich) btnRich.className = (mode === 'rich') ? activeClass : inactiveClass;
        if (btnCompact) btnCompact.className = (mode === 'compact') ? activeClass : inactiveClass;
        if (btnChips) btnChips.className = (mode === 'chips') ? activeClass : inactiveClass;
    }

    /**
     * Updates active visual styling on category filter buttons and counts.
     */
    function updateCategoryFilterButtonStyles() {
        const cat = state.materialCategoryFilter || 'all';
        const activeClass = "px-2 py-0.5 rounded-full font-bold bg-teal-600 text-white transition-all shadow-sm flex items-center gap-0.5 shrink-0";
        const inactiveClass = "px-2 py-0.5 rounded-full font-bold bg-slate-800 hover:bg-slate-700 text-slate-300 transition-all flex items-center gap-0.5 shrink-0";

        const btnAll = document.getElementById('btn-swatch-filter-all');
        const btnGround = document.getElementById('btn-swatch-filter-ground');
        const btnFloor = document.getElementById('btn-swatch-filter-floor');
        const btnCliff = document.getElementById('btn-swatch-filter-cliff');
        const btnWall = document.getElementById('btn-swatch-filter-wall');

        if (btnAll) btnAll.className = (cat === 'all') ? activeClass : inactiveClass;
        if (btnGround) btnGround.className = (cat === 'ground') ? activeClass : inactiveClass;
        if (btnFloor) btnFloor.className = (cat === 'floor') ? activeClass : inactiveClass;
        if (btnCliff) btnCliff.className = (cat === 'cliff') ? activeClass : inactiveClass;
        if (btnWall) btnWall.className = (cat === 'wall') ? activeClass : inactiveClass;

        // Update live counts
        const allMats = state.materials || [];
        const groundCount = allMats.filter(m => !m.isCliff && !m.isWall && !m.isSurface).length;
        const floorCount = allMats.filter(m => !!m.isSurface).length;
        const cliffCount = allMats.filter(m => !!m.isCliff).length;
        const wallCount = allMats.filter(m => !!m.isWall).length;

        const elTotal = document.getElementById('swatch-total-count-badge');
        const elAll = document.getElementById('count-swatch-filter-all');
        const elGround = document.getElementById('count-swatch-filter-ground');
        const elFloor = document.getElementById('count-swatch-filter-floor');
        const elCliff = document.getElementById('count-swatch-filter-cliff');
        const elWall = document.getElementById('count-swatch-filter-wall');

        if (elTotal) elTotal.textContent = allMats.length;
        if (elAll) elAll.textContent = `(${allMats.length})`;
        if (elGround) elGround.textContent = `(${groundCount})`;
        if (elFloor) elFloor.textContent = `(${floorCount})`;
        if (elCliff) elCliff.textContent = `(${cliffCount})`;
        if (elWall) elWall.textContent = `(${wallCount})`;
    }

    /**
     * Resolves live tile coordinate, tileset, and transition partner metadata for a material.
     */
    function resolveMaterialThumbnailInfo(mat) {
        let thumbTx = mat.tx || 0;
        let thumbTy = mat.ty || 0;
        let thumbTsId = mat.tilesetId;
        const transitionPartners = new Set();
        let primaryAT = null;

        if (mat.autotileIds && mat.autotileIds.length > 0) {
            mat.autotileIds.forEach(atId => {
                const at = state.autotiles.find(a => a.id === atId);
                if (at) {
                    if (at.mat1Name && at.mat1Name.toLowerCase() !== mat.name.toLowerCase()) {
                        transitionPartners.add(at.mat1Name);
                    }
                    if (at.mat2Name && at.mat2Name.toLowerCase() !== mat.name.toLowerCase()) {
                        transitionPartners.add(at.mat2Name);
                    }
                }
            });

            primaryAT = state.autotiles.find(a => a.id === mat.autotileIds[0]);
            if (primaryAT && primaryAT.mapping) {
                thumbTsId = primaryAT.tilesetId || thumbTsId;
                if (primaryAT.isWallpaper || primaryAT.mode === 'wallpaper') {
                    const raw = primaryAT.mapping['top_c'] || primaryAT.mapping['mid_c'] || primaryAT.mapping['bot_c'] || Object.values(primaryAT.mapping)[0];
                    const t = Array.isArray(raw) ? raw[0] : raw;
                    if (t) { thumbTx = t.tx; thumbTy = t.ty; }
                } else if (primaryAT.isWall || primaryAT.mode === '16tile' || primaryAT.mode === 'wall_9x3' || primaryAT.mode === 'wall') {
                    const raw = primaryAT.mapping['post'] || primaryAT.mapping['solid'] || primaryAT.mapping['pipeH'] || primaryAT.mapping['cross'] || Object.values(primaryAT.mapping)[0];
                    const t = Array.isArray(raw) ? raw[0] : raw;
                    if (t) { thumbTx = t.tx; thumbTy = t.ty; }
                } else if (primaryAT.isCliff || primaryAT.mode === 'cliff_6x5') {
                    const raw = primaryAT.mapping['grid_15'] || primaryAT.mapping['grid_0'] || Object.values(primaryAT.mapping)[0];
                    const t = Array.isArray(raw) ? raw[0] : raw;
                    if (t) { thumbTx = t.tx; thumbTy = t.ty; }
                } else {
                    const isMat1 = primaryAT.mat1Name && primaryAT.mat1Name.toLowerCase() === mat.name.toLowerCase();
                    const slotKey = isMat1 ? 'grid_0' : 'grid_15';
                    const raw = primaryAT.mapping[slotKey] || Object.values(primaryAT.mapping)[0];
                    const t = Array.isArray(raw) ? raw[0] : raw;
                    if (t) { thumbTx = t.tx; thumbTy = t.ty; }
                }
            }
        }

        const ts = state.tilesets.find(t => t.id === thumbTsId) || state.tilesets.find(t => t.id === mat.tilesetId) || state.tilesets[0];
        return { thumbTx, thumbTy, ts, transitionPartners, primaryAT };
    }

    /**
     * Scans the current active map layers' terrainVertices to compute real-time
     * transition frequency counts between every pair of materials.
     * 
     * @OPTIMIZATION Pre-indexes materials by vertex value in a Map for O(1) inner loop lookup.
     * @OPTIMIZATION Allocation-free 4-variable uniqueness extraction to prevent GC churn in 2x2 cells.
     * @returns {Object.<string, Object.<string, number>>} transition frequency matrix
     */
    function calculateMapTransitionFrequencies() {
        const frequencies = {};
        if (!state.mapLayers || !state.materials || state.materials.length === 0) return frequencies;

        // Pre-index materials by integer vertex value for O(1) inner loop resolution
        const vertexToMatMap = new Map();
        for (let i = 0; i < state.materials.length; i++) {
            const m = state.materials[i];
            if (m && typeof m.vertexVal === 'number') {
                vertexToMatMap.set(m.vertexVal, m);
            }
        }

        const mapW = state.mapWidth || 0;
        const mapH = state.mapHeight || 0;

        for (let l = 0; l < state.mapLayers.length; l++) {
            const layer = state.mapLayers[l];
            if (!layer || !layer.terrainVertices || !Array.isArray(layer.terrainVertices)) continue;
            const verts = layer.terrainVertices;
            const maxR = Math.min(mapH, verts.length - 1);

            for (let r = 0; r < maxR; r++) {
                const row0 = verts[r];
                const row1 = verts[r + 1];
                if (!row0 || !row1) continue;
                const maxC = Math.min(mapW, Math.min(row0.length, row1.length) - 1);

                for (let c = 0; c < maxC; c++) {
                    const v00 = row0[c];
                    const v01 = row0[c + 1];
                    const v10 = row1[c];
                    const v11 = row1[c + 1];

                    if (v00 === undefined || v01 === undefined || v10 === undefined || v11 === undefined) continue;

                    // Fast check for uniform cell (Zero allocations / comparisons)
                    if (v00 === v01 && v00 === v10 && v00 === v11) continue;

                    // Zero-allocation uniqueness extract (up to 4 unique values)
                    let uCount = 1;
                    const u0 = v00;
                    let u1 = -1, u2 = -1, u3 = -1;
                    if (v01 !== u0) { u1 = v01; uCount++; }
                    if (v10 !== u0 && v10 !== u1) { if (uCount === 1) u1 = v10; else u2 = v10; uCount++; }
                    if (v11 !== u0 && v11 !== u1 && v11 !== u2) { if (uCount === 1) u1 = v11; else if (uCount === 2) u2 = v11; else u3 = v11; uCount++; }

                    if (uCount <= 1) continue;
                    const uniqueVals = [u0, u1, u2, u3];

                    for (let i = 0; i < uCount; i++) {
                        for (let j = i + 1; j < uCount; j++) {
                            const valA = uniqueVals[i];
                            const valB = uniqueVals[j];
                            const matA = vertexToMatMap.get(valA) || getMaterialByVertexValue(valA);
                            const matB = vertexToMatMap.get(valB) || getMaterialByVertexValue(valB);
                            if (matA && matB && matA.id !== matB.id) {
                                frequencies[matA.id] = frequencies[matA.id] || {};
                                frequencies[matA.id][matB.id] = (frequencies[matA.id][matB.id] || 0) + 1;

                                frequencies[matB.id] = frequencies[matB.id] || {};
                                frequencies[matB.id][matA.id] = (frequencies[matB.id][matA.id] || 0) + 1;
                            }
                        }
                    }
                }
            }
        }

        return frequencies;
    }

    /**
     * Determines the dominant transition blend partner material for a given material.
     * Prioritizes the most frequent transition partner painted on the active map.
     * Falls back to registered autotile definition if no map transitions exist yet.
     * 
     * @param {Object} mat - Target material object
     * @param {Object.<string, Object.<string, number>>|null} [precalculatedFrequencies=null] - Optional cached frequency table
     * @returns {{ partner: Object|null, count: number, isFromMap: boolean }}
     */
    function getDominantTransitionPartner(mat, precalculatedFrequencies = null) {
        if (!mat) return { partner: null, count: 0, isFromMap: false };

        const frequencies = precalculatedFrequencies || calculateMapTransitionFrequencies();
        const partnerCounts = frequencies[mat.id] || {};

        let dominantPartnerId = null;
        let maxCount = 0;

        Object.entries(partnerCounts).forEach(([pId, count]) => {
            if (count > maxCount) {
                maxCount = count;
                dominantPartnerId = pId;
            }
        });

        if (dominantPartnerId && maxCount > 0) {
            const partnerMat = getMaterialById(dominantPartnerId);
            if (partnerMat) {
                return { partner: partnerMat, count: maxCount, isFromMap: true };
            }
        }

        // Fallback: Use first registered autotile transition partner
        if (mat.autotileIds && mat.autotileIds.length > 0) {
            const primaryAT = state.autotiles.find(a => a.id === mat.autotileIds[0]);
            if (primaryAT) {
                const partnerName = (primaryAT.mat1Name && primaryAT.mat1Name.toLowerCase() === mat.name.toLowerCase())
                    ? primaryAT.mat2Name
                    : primaryAT.mat1Name;
                if (partnerName) {
                    const fallbackMat = state.materials.find(m => m.name.toLowerCase() === partnerName.toLowerCase());
                    if (fallbackMat && fallbackMat.id !== mat.id) {
                        return { partner: fallbackMat, count: 0, isFromMap: false };
                    }
                }
            }
        }

        return { partner: null, count: 0, isFromMap: false };
    }

    /**
     * Procedural Composite Thumbnail Rendering Engine (Map-Adaptive Dynamic Blending).
     * Generates intelligent, tactile preview slices:
     * - Ground: Primary base tile with diagonal transition preview slice blending the
     *           dominant transitioning material on the active map!
     * - Cliff: 2-Tier vertical elevation slice (Top Cap + Shaded Face).
     * - Wall: Connected 16-tile cross/profile segment instead of solitary post dot.
     * 
     * @param {HTMLCanvasElement} canvas - Target thumbnail canvas element
     * @param {Object} mat - Material object
     * @param {number} [width=26] - Target width in CSS px
     * @param {number} [height=26] - Target height in CSS px
     * @param {Object|null} [precalculatedFrequencies=null] - Optional precalculated frequency cache
     * @returns {void}
     */
    function renderCompositeThumbnail(canvas, mat, width = 26, height = 26, precalculatedFrequencies = null) {
        if (!canvas || !mat) return;
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.clearRect(0, 0, width, height);
        ctx.imageSmoothingEnabled = false;

        const { thumbTx, thumbTy, ts, primaryAT } = resolveMaterialThumbnailInfo(mat);
        if (!ts || !ts.image) return;

        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const step = state.TILE_SIZE + spacing;

        // --- 0. 2.5D WALLPAPER FACADE 2-TILE COMPOSITE (Crown Molding + Wainscot/Baseboard) ---
        if ((mat.isWallpaper || (primaryAT && (primaryAT.isWallpaper || primaryAT.mode === 'wallpaper'))) && primaryAT && primaryAT.mapping) {
            const m = primaryAT.mapping;
            const crownRaw = m['top_c'] || m['h1_c'] || m['mid_c'] || { tx: thumbTx, ty: thumbTy };
            const baseRaw = m['bot_c'] || m['mid_c'] || m['h1_c'] || { tx: thumbTx, ty: thumbTy };
            const crownTile = Array.isArray(crownRaw) ? crownRaw[0] : crownRaw;
            const baseTile = Array.isArray(baseRaw) ? baseRaw[0] : baseRaw;
            const halfH = Math.floor(height / 2);
            const halfTile = Math.floor(state.TILE_SIZE / 2);

            if (crownTile) {
                const cSx = margin + crownTile.tx * step;
                const cSy = margin + crownTile.ty * step;
                ctx.drawImage(ts.image, cSx, cSy, state.TILE_SIZE, halfTile, 0, 0, width, halfH);
            }
            if (baseTile) {
                const bSx = margin + baseTile.tx * step;
                const bSy = margin + baseTile.ty * step + halfTile;
                ctx.drawImage(ts.image, bSx, bSy, state.TILE_SIZE, state.TILE_SIZE - halfTile, 0, halfH, width, height - halfH);
            }
            ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
            ctx.fillRect(0, halfH - 1, width, 1);
            return;
        }

        // --- 0B. FLOOR / SURFACE VARIATION SWATCH 2x2 MOSAIC ---
        if (mat.isSurface) {
            const vars = Array.isArray(mat.variations) && mat.variations.length > 0
                ? mat.variations
                : [{ tx: thumbTx, ty: thumbTy }];
            if (vars.length >= 2) {
                const halfW = Math.floor(width / 2);
                const halfH = Math.floor(height / 2);
                const quads = [
                    { v: vars[0], dx: 0, dy: 0, dw: halfW, dh: halfH },
                    { v: vars[1 % vars.length], dx: halfW, dy: 0, dw: width - halfW, dh: halfH },
                    { v: vars[2 % vars.length], dx: 0, dy: halfH, dw: halfW, dh: height - halfH },
                    { v: vars[(vars.length >= 4 ? 3 : 0)], dx: halfW, dy: halfH, dw: width - halfW, dh: height - halfH }
                ];
                for (let qi = 0; qi < 4; qi++) {
                    const q = quads[qi];
                    const qSx = margin + (q.v.tx || 0) * step;
                    const qSy = margin + (q.v.ty || 0) * step;
                    ctx.drawImage(ts.image, qSx, qSy, state.TILE_SIZE, state.TILE_SIZE, q.dx, q.dy, q.dw, q.dh);
                }
                ctx.fillStyle = 'rgba(0, 0, 0, 0.35)';
                ctx.fillRect(halfW, 0, 1, height);
                ctx.fillRect(0, halfH, width, 1);
            } else {
                const fSx = margin + (vars[0].tx || 0) * step;
                const fSy = margin + (vars[0].ty || 0) * step;
                ctx.drawImage(ts.image, fSx, fSy, state.TILE_SIZE, state.TILE_SIZE, 0, 0, width, height);
            }
            return;
        }

        // --- 1. WALL MATERIAL COMPOSITE ---
        if (mat.isWall && primaryAT && primaryAT.mapping) {
            const m = primaryAT.mapping;
            const solidRaw = m['solid'] || m['cross'] || m['pipeH'] || m['post'] || Object.values(m)[0];
            const solidTile = Array.isArray(solidRaw) ? solidRaw[0] : solidRaw;

            if (solidTile) {
                const sx = margin + solidTile.tx * step;
                const sy = margin + solidTile.ty * step;
                ctx.drawImage(ts.image, sx, sy, state.TILE_SIZE, state.TILE_SIZE, 0, 0, width, height);
                return;
            }
        }

        // --- 2. CLIFF ELEVATION 2-TIER COMPOSITE ---
        if (mat.isCliff && primaryAT && primaryAT.mapping) {
            const m = primaryAT.mapping;
            // Material 1: Elevated Top Plateau / Cliff Surface Cap
            const capRaw = m['grid_15'] || m['cliff_surface'] || m['cliff_top'] || { tx: thumbTx, ty: thumbTy };
            // Material 2: Cliff Side Wall Face / Vertical Rock (`wall_mid_c`, `wall_mid_l`, `grid_3`, etc.)
            const faceRaw = m['wall_mid_c'] || m['wall_mid_l'] || m['grid_3'] || { tx: thumbTx, ty: thumbTy };

            const capTile = Array.isArray(capRaw) ? capRaw[0] : capRaw;
            const faceTile = Array.isArray(faceRaw) ? faceRaw[0] : faceRaw;

            const halfH = Math.floor(height / 2);
            const halfTile = Math.floor(state.TILE_SIZE / 2);

            // Draw Upper Half (Material 1: Top Plateau Grass / Cap Surface)
            if (capTile) {
                const capSx = margin + capTile.tx * step;
                const capSy = margin + capTile.ty * step;
                ctx.drawImage(ts.image, capSx, capSy, state.TILE_SIZE, halfTile, 0, 0, width, halfH);
            }

            // Draw Lower Half (Material 2: Vertical Shaded Cliff Face / Side Wall)
            if (faceTile) {
                const faceSx = margin + faceTile.tx * step;
                const faceSy = margin + faceTile.ty * step;
                ctx.drawImage(ts.image, faceSx, faceSy, state.TILE_SIZE, halfTile, 0, halfH, width, height - halfH);
            }

            // 1px Subtle depth separator line
            ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
            ctx.fillRect(0, halfH - 1, width, 1);
            return;
        }

        // --- 3. GROUND TERRAIN BASE WITH DYNAMIC MAP-AWARE CORNER BLEND ---
        const sx = margin + thumbTx * step;
        const sy = margin + thumbTy * step;
        ctx.drawImage(ts.image, sx, sy, state.TILE_SIZE, state.TILE_SIZE, 0, 0, width, height);

        // Dynamically resolve the most prominent transition partner on current map
        if (!mat.isCliff && !mat.isWall) {
            const { partner: dominantPartner } = getDominantTransitionPartner(mat, precalculatedFrequencies);

            if (dominantPartner) {
                // Check if there is an explicit autotile connecting mat and dominantPartner
                const blendAT = state.autotiles.find(a => 
                    (!a.isCliff && !a.isWall) && (
                        (a.mat1Name && a.mat1Name.toLowerCase() === mat.name.toLowerCase() && a.mat2Name && a.mat2Name.toLowerCase() === dominantPartner.name.toLowerCase()) ||
                        (a.mat2Name && a.mat2Name.toLowerCase() === mat.name.toLowerCase() && a.mat1Name && a.mat1Name.toLowerCase() === dominantPartner.name.toLowerCase())
                    )
                );

                let overlayTx = dominantPartner.tx || 0;
                let overlayTy = dominantPartner.ty || 0;
                let overlayTs = state.tilesets.find(t => t.id === dominantPartner.tilesetId) || ts;

                if (blendAT && blendAT.mapping) {
                    overlayTs = state.tilesets.find(t => t.id === blendAT.tilesetId) || overlayTs;
                    const isMat1 = blendAT.mat1Name && blendAT.mat1Name.toLowerCase() === mat.name.toLowerCase();
                    const slot = isMat1 ? 'grid_15' : 'grid_0';
                    const raw = blendAT.mapping[slot] || Object.values(blendAT.mapping)[0];
                    const t = Array.isArray(raw) ? raw[0] : raw;
                    if (t) {
                        overlayTx = t.tx;
                        overlayTy = t.ty;
                    }
                }

                if (overlayTs && overlayTs.image && (overlayTx !== thumbTx || overlayTy !== thumbTy || overlayTs !== ts)) {
                    const overMargin = overlayTs.margin || 0;
                    const overSpacing = overlayTs.spacing || 0;
                    const overStep = state.TILE_SIZE + overSpacing;
                    const overSx = overMargin + overlayTx * overStep;
                    const overSy = overMargin + overlayTy * overStep;

                    if (ctx.save && ctx.beginPath && ctx.clip) {
                        ctx.save();
                        ctx.beginPath();
                        ctx.moveTo(width * 0.45, height);
                        ctx.lineTo(width, height * 0.45);
                        ctx.lineTo(width, height);
                        ctx.closePath();
                        ctx.clip();

                        ctx.drawImage(overlayTs.image, overSx, overSy, state.TILE_SIZE, state.TILE_SIZE, 0, 0, width, height);
                        ctx.restore();

                        // Subtle diagonal divider line
                        if (ctx.stroke) {
                            ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)';
                            ctx.lineWidth = 1;
                            ctx.beginPath();
                            ctx.moveTo(width * 0.45, height);
                            ctx.lineTo(width, height * 0.45);
                            ctx.stroke();
                        }
                    }
                }
            }
        }
    }

    /**
     * Attaches drag-and-drop priority stack reordering listeners to a swatch element.
     */
    function attachDragAndDropListeners(el, mat) {
        el.setAttribute('draggable', 'true');

        el.addEventListener('dragstart', (e) => {
            draggedMaterialId = mat.id;
            el.classList.add('dragging');
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', mat.id);
        });

        el.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            if (!draggedMaterialId || draggedMaterialId === mat.id) return;

            const rect = el.getBoundingClientRect();
            const isTop = (e.clientY - rect.top) < (rect.height / 2);

            el.classList.toggle('swatch-drag-over-top', isTop);
            el.classList.toggle('swatch-drag-over-bottom', !isTop);
        });

        el.addEventListener('dragleave', () => {
            el.classList.remove('swatch-drag-over-top', 'swatch-drag-over-bottom');
        });

        el.addEventListener('drop', (e) => {
            e.preventDefault();
            el.classList.remove('swatch-drag-over-top', 'swatch-drag-over-bottom');
            if (draggedMaterialId && draggedMaterialId !== mat.id) {
                const rect = el.getBoundingClientRect();
                const position = (e.clientY - rect.top) < (rect.height / 2) ? 'before' : 'after';
                reorderMaterialPriority(draggedMaterialId, mat.id, position);
            }
        });

        el.addEventListener('dragend', () => {
            el.classList.remove('dragging', 'swatch-drag-over-top', 'swatch-drag-over-bottom');
            draggedMaterialId = null;
        });
    }

    /**
     * Fluid Drag-and-Drop Visual Priority Stack Reorder Engine.
     * Reorders materials, recomputes priority integers, triggers drawMap(), and records history.
     */
    function reorderMaterialPriority(sourceMatId, targetMatId, position) {
        if (!state.materials || state.materials.length <= 1) return;

        const srcMat = state.materials.find(m => m.id === sourceMatId);
        const tgtMat = state.materials.find(m => m.id === targetMatId);
        if (!srcMat || !tgtMat || srcMat === tgtMat) return;

        if (window.TileWeaver.history && window.TileWeaver.history.pushHistoryState) {
            window.TileWeaver.history.pushHistoryState();
        }

        // Ground Material Priority Reordering
        if (!srcMat.isCliff && !srcMat.isWall && !srcMat.isSurface && !tgtMat.isCliff && !tgtMat.isWall && !tgtMat.isSurface) {
            const groundMats = state.materials.filter(m => !m.isCliff && !m.isWall && !m.isSurface).sort((a, b) => (b.priority || 0) - (a.priority || 0));
            const srcIdx = groundMats.findIndex(m => m.id === sourceMatId);
            if (srcIdx === -1) return;

            // Remove source
            groundMats.splice(srcIdx, 1);
            let tgtIdx = groundMats.findIndex(m => m.id === targetMatId);
            if (tgtIdx === -1) tgtIdx = groundMats.length;

            const insertIdx = position === 'before' ? tgtIdx : tgtIdx + 1;
            groundMats.splice(insertIdx, 0, srcMat);

            // Reassign monotonic priorities (Top = highest priority)
            const count = groundMats.length;
            groundMats.forEach((m, idx) => {
                m.priority = count - 1 - idx;
            });
        } else {
            // General reorder in state.materials array
            const srcIdx = state.materials.findIndex(m => m.id === sourceMatId);
            state.materials.splice(srcIdx, 1);
            let tgtIdx = state.materials.findIndex(m => m.id === targetMatId);
            if (tgtIdx === -1) tgtIdx = state.materials.length;
            const insertIdx = position === 'before' ? tgtIdx : tgtIdx + 1;
            state.materials.splice(insertIdx, 0, srcMat);
        }

        state.structureRevision = (state.structureRevision || 0) + 1;
        renderTerrainSwatchesUI();
        renderSwatchRibbonHUD();

        if (window.TileWeaver.rendering) {
            if (typeof window.TileWeaver.rendering.markAllChunksDirty === 'function') {
                window.TileWeaver.rendering.markAllChunksDirty();
            }
            if (window.TileWeaver.rendering.drawMap) {
                window.TileWeaver.rendering.drawMap();
            }
        }

        showMessage(`Priority Stack Updated: '${srcMat.name}' is now Priority ${srcMat.priority}`, "info");
    }

    /**
     * Resolves up to 5 material slots for the Active Swatch Ribbon HUD (Pinned first, then Recent).
     */
    function getRibbonSlots() {
        state.materials = state.materials || [];
        state.pinnedMaterialIds = state.pinnedMaterialIds || [];
        state.recentMaterialIds = state.recentMaterialIds || [];

        const slots = [];
        const seenIds = new Set();

        // 1. Add Pinned materials
        state.pinnedMaterialIds.forEach(id => {
            const m = state.materials.find(mat => mat.id === id);
            if (m && !seenIds.has(m.id)) {
                slots.push(m);
                seenIds.add(m.id);
            }
        });

        // 2. Add Recent materials
        state.recentMaterialIds.forEach(id => {
            if (slots.length >= 5) return;
            const m = state.materials.find(mat => mat.id === id);
            if (m && !seenIds.has(m.id)) {
                slots.push(m);
                seenIds.add(m.id);
            }
        });

        // 3. Fill remaining slots from state.materials
        for (let i = 0; i < state.materials.length && slots.length < 5; i++) {
            const m = state.materials[i];
            if (m && !seenIds.has(m.id)) {
                slots.push(m);
                seenIds.add(m.id);
            }
        }

        return slots;
    }

    /**
     * Selects the material at specified ribbon slot index (0..4).
     */
    function selectRibbonSlot(slotIndex) {
        const slots = getRibbonSlots();
        if (slotIndex >= 0 && slotIndex < slots.length && slots[slotIndex]) {
            selectMaterialSwatch(slots[slotIndex].id);
        }
    }

    /**
     * Toggles pinned status for a material swatch.
     */
    function togglePinMaterial(materialId) {
        state.pinnedMaterialIds = state.pinnedMaterialIds || [];
        const idx = state.pinnedMaterialIds.indexOf(materialId);
        const mat = getMaterialById(materialId);

        if (idx !== -1) {
            state.pinnedMaterialIds.splice(idx, 1);
            showMessage(`Unpinned '${mat ? mat.name : 'Material'}' from HUD ribbon.`, "info");
        } else {
            if (state.pinnedMaterialIds.length >= 5) {
                state.pinnedMaterialIds.shift();
            }
            state.pinnedMaterialIds.push(materialId);
            showMessage(`Pinned '${mat ? mat.name : 'Material'}' to HUD ribbon (Hotkeys 1-5)!`, "success");
        }

        renderTerrainSwatchesUI();
        renderSwatchRibbonHUD();
    }

    /**
     * Sets drawing opacity fade on the floating HUD stack to avoid canvas obstruction.
     */
    function setRibbonDrawingFade(isDrawing) {
        const stack = document.getElementById('viewport-hud-stack') || document.getElementById('active-swatch-ribbon');
        if (stack) {
            stack.classList.toggle('ribbon-fade', !!isDrawing);
        }
    }

    /**
     * Renders the Active Swatch Ribbon HUD inside the viewport.
     */
    function renderSwatchRibbonHUD() {
        const ribbon = document.getElementById('active-swatch-ribbon');
        if (!ribbon) return;

        const slots = getRibbonSlots();
        if (slots.length === 0) {
            ribbon.classList.add('hidden');
            return;
        }

        ribbon.classList.remove('hidden');
        ribbon.innerHTML = '';

        slots.forEach((mat, idx) => {
            const isActive = mat.id === state.activeMaterialId;
            const isPinned = (state.pinnedMaterialIds || []).includes(mat.id);

            const slotEl = document.createElement('div');
            let activeClass = '';
            if (isActive) {
                activeClass = mat.isWallpaper ? 'active-wallpaper' : (mat.isWall ? 'active-wall' : ((mat.isCliff || mat.isSurface) ? 'active-cliff' : 'active-ground'));
            }
            slotEl.className = `ribbon-slot ${activeClass}`;
            slotEl.title = `[${idx + 1}] ${mat.name} (${mat.isSurface ? 'Floor' : (mat.isWallpaper ? 'Facade' : (mat.isWall ? 'Wall' : (mat.isCliff ? 'Cliff' : 'Ground')))}) - Click or press '${idx + 1}'`;

            // Hotkey Badge [1]
            const hotkeyBadge = document.createElement('span');
            hotkeyBadge.className = "ribbon-hotkey-badge";
            hotkeyBadge.textContent = `${idx + 1}`;

            // Mini Composite Thumbnail (18x18px)
            const thumbCanvas = document.createElement('canvas');
            thumbCanvas.width = 18;
            thumbCanvas.height = 18;
            thumbCanvas.className = "w-[18px] h-[18px] rounded border border-slate-700 checkerboard bg-slate-950 shrink-0";
            renderCompositeThumbnail(thumbCanvas, mat, 18, 18);

            // Name + Color Dot
            const nameEl = document.createElement('div');
            nameEl.className = "flex items-center gap-1 min-w-0";
            nameEl.innerHTML = `
                <span class="w-1.5 h-1.5 rounded-full shrink-0 shadow-sm" style="background-color: ${escapeHtml(mat.color || '#22c55e')}"></span>
                <span class="text-[10px] font-bold text-slate-100 truncate max-w-[65px] leading-none">${escapeHtml(mat.name)}</span>
                ${isPinned ? '<i class="ph-fill ph-star text-[8.5px] text-yellow-400 shrink-0"></i>' : ''}
            `;

            slotEl.appendChild(hotkeyBadge);
            slotEl.appendChild(thumbCanvas);
            slotEl.appendChild(nameEl);

            slotEl.addEventListener('click', () => selectMaterialSwatch(mat.id));

            ribbon.appendChild(slotEl);
        });
    }

    /**
     * Renders a Rich Swatch Card (Density Mode: 'rich').
     * 
     * @param {Object} mat - Material swatch definition
     * @param {Object.<string, Object.<string, number>>|null} [transitionFreqs=null] - Precalculated map transition frequencies
     * @returns {HTMLDivElement}
     */
    function createRichCardElement(mat, transitionFreqs = null) {
        const isActive = mat.id === state.activeMaterialId;
        const isPinned = (state.pinnedMaterialIds || []).includes(mat.id);
        const { transitionPartners } = resolveMaterialThumbnailInfo(mat);

        const card = document.createElement('div');
        let activeClass = '';
        if (isActive) {
            activeClass = mat.isWallpaper ? 'active-wallpaper' : (mat.isWall ? 'active-wall' : ((mat.isCliff || mat.isSurface) ? 'active-cliff' : 'active-ground'));
        }
        card.className = `swatch-card-v2 group ${activeClass}`;

        // Drag Handle
        const dragHandle = document.createElement('i');
        dragHandle.className = "ph ph-dots-six-vertical swatch-drag-handle text-slate-500 hover:text-slate-300 text-xs shrink-0";
        dragHandle.title = "Drag to reorder hierarchy priority";

        // Procedural Composite Mini Thumbnail Canvas (26x26px)
        const thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = 26;
        thumbCanvas.height = 26;
        thumbCanvas.className = "w-[26px] h-[26px] rounded border border-slate-700 checkerboard bg-slate-950 shrink-0 shadow-inner";
        renderCompositeThumbnail(thumbCanvas, mat, 26, 26, transitionFreqs);

        // Info container (Title + Badges)
        const infoContainer = document.createElement('div');
        infoContainer.className = "flex-1 min-w-0 flex flex-col gap-0.5";

        let badgeHTML = '';
        const showEco = state.projectProfile === 'ecological';
        const aiPillHTML = (showEco && mat.aiMaterial)
            ? `<span class="px-1 py-0.5 rounded bg-emerald-950/90 text-emerald-300 font-bold border border-emerald-500/40 text-[9px]" title="NPC AI Material: ${escapeHtml(mat.aiMaterial)}">AI:${escapeHtml(mat.aiMaterial)}</span>`
            : '';
        if (mat.isSurface) {
            const varCount = Array.isArray(mat.variations) && mat.variations.length > 0 ? mat.variations.length : 1;
            const phaseLabel = mat.patternMode === 'checkerboard'
                ? '· Checker'
                : (mat.patternMode === 'running_bond' ? '· Stagger' : '');
            badgeHTML = `
                <div class="flex items-center gap-1 text-[9px] text-slate-400 font-mono flex-wrap leading-none">
                    <span class="px-1 py-0.5 rounded bg-amber-950 text-amber-300 font-bold border border-amber-500/40 flex items-center gap-0.5 text-[9px]">
                        <i class="ph ph-squares-four text-[9px]"></i> Floor · ${varCount} ${varCount === 1 ? 'Tile' : 'Vars'}
                    </span>
                    <span class="text-amber-400/90 font-mono text-[9px]">[P/B/R]${phaseLabel}</span>
                    ${aiPillHTML}
                </div>
            `;
        } else if (mat.isWallpaper) {
            badgeHTML = `
                <div class="flex items-center gap-1 text-[9px] text-slate-400 font-mono flex-wrap leading-none">
                    <span class="px-1 py-0.5 rounded bg-purple-950 text-purple-300 font-bold border border-purple-500/40 flex items-center gap-0.5 text-[9px]">
                        <i class="ph ph-paint-roller text-[9px]"></i> Facade
                    </span>
                    <span class="text-purple-400/90 font-mono text-[9px]">[W] Tool</span>
                    ${aiPillHTML}
                </div>
            `;
        } else if (mat.isWall) {
            badgeHTML = `
                <div class="flex items-center gap-1 text-[9px] text-slate-400 font-mono flex-wrap leading-none">
                    <span class="px-1 py-0.5 rounded bg-blue-950 text-blue-300 font-bold border border-blue-500/30 flex items-center gap-0.5 text-[9px]">
                        <i class="ph ph-wall text-[9px]"></i> 16-Tile Wall
                    </span>
                    <span class="text-blue-400/80 font-mono text-[9px]">[A] Tool</span>
                    ${aiPillHTML}
                </div>
            `;
        } else if (mat.isCliff) {
            badgeHTML = `
                <div class="flex items-center gap-1 text-[9px] text-slate-400 font-mono flex-wrap leading-none">
                    <span class="px-1 py-0.5 rounded bg-amber-950 text-amber-300 font-bold border border-amber-500/30 flex items-center gap-0.5 text-[9px]">
                        <i class="ph ph-mountains text-[9px]"></i> 3D Cliff
                    </span>
                    <span class="text-amber-400/80 font-mono text-[9px]">Pri: ${mat.priority || 0}</span>
                    ${aiPillHTML}
                </div>
            `;
        } else {
            const partnersArr = Array.from(transitionPartners).map(p => escapeHtml(p));
            const partnersSnippet = partnersArr.length > 0
                ? `<span class="text-[9px] text-slate-400 truncate max-w-[95px]" title="Blends with: ${partnersArr.join(', ')}">↔ ${partnersArr.slice(0, 2).join(', ')}${partnersArr.length > 2 ? '…' : ''}</span>`
                : '';

            badgeHTML = `
                <div class="flex items-center gap-1 text-[9px] text-slate-400 font-mono flex-wrap leading-none">
                    <span class="px-1 py-0.5 rounded bg-teal-950 text-teal-300 font-bold border border-teal-500/30 flex items-center gap-0.5 text-[9px]">
                        <i class="ph ph-plant text-[9px]"></i> Pri: ${mat.priority || 0}
                    </span>
                    ${aiPillHTML}
                    ${partnersSnippet}
                </div>
            `;
        }

        infoContainer.innerHTML = `
            <div class="flex items-center justify-between gap-1 leading-tight">
                <div class="flex items-center gap-1 min-w-0">
                    <span class="w-2 h-2 rounded-full shrink-0 shadow-sm" style="background-color: ${escapeHtml(mat.color || '#22c55e')}"></span>
                    <span class="text-[11px] font-bold truncate text-slate-100">${escapeHtml(mat.name)}</span>
                    ${isPinned ? '<i class="ph-fill ph-star text-[9px] text-yellow-400 shrink-0" title="Pinned to Ribbon"></i>' : ''}
                </div>
                ${isActive ? '<span class="w-1.5 h-1.5 rounded-full bg-teal-400 animate-pulse shrink-0" title="Active Material"></span>' : ''}
            </div>
            ${badgeHTML}
        `;

        // Right Hover Quick-Action Buttons: 1-Click Terrain Wizard + Options Menu [•••]
        const actionsGroup = document.createElement('div');
        actionsGroup.className = "flex items-center gap-0.5 shrink-0";

        const editWizBtn = document.createElement('button');
        editWizBtn.type = 'button';
        if (mat.isSurface) {
            editWizBtn.title = `Tune '${mat.name}' Variations, Anti-Clumping & Pattern Rules`;
            editWizBtn.className = "swatch-hover-action p-0.5 rounded bg-slate-800 hover:bg-amber-900/80 text-amber-300 hover:text-white border border-slate-700 hover:border-amber-500 transition-all text-[11px] shrink-0";
            editWizBtn.innerHTML = `<i class="ph ph-sliders"></i>`;
            editWizBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (window.TileWeaver.materialProperties && typeof window.TileWeaver.materialProperties.openMaterialPropertiesModal === 'function') {
                    window.TileWeaver.materialProperties.openMaterialPropertiesModal(mat.id);
                }
            });
        } else {
            editWizBtn.title = `Edit '${mat.name}' Transitions in Terrain Wizard`;
            editWizBtn.className = "swatch-hover-action p-0.5 rounded bg-slate-800 hover:bg-teal-900/80 text-teal-300 hover:text-white border border-slate-700 hover:border-teal-500 transition-all text-[11px] shrink-0";
            editWizBtn.innerHTML = `<i class="ph ph-magic-wand"></i>`;
            editWizBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (window.TileWeaver.autotileWizard && typeof window.TileWeaver.autotileWizard.openTerrainWizardForMaterial === 'function') {
                    window.TileWeaver.autotileWizard.openTerrainWizardForMaterial(mat.id);
                }
            });
        }

        const actionBtn = document.createElement('button');
        actionBtn.type = 'button';
        actionBtn.title = "Material Options (Properties, Pin, Swap, Duplicate, Delete)";
        actionBtn.className = "swatch-hover-action p-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white border border-slate-700 transition-all text-[11px] shrink-0";
        actionBtn.innerHTML = `<i class="ph ph-dots-three-vertical"></i>`;
        actionBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openSwatchContextMenu(e, mat);
        });

        actionsGroup.appendChild(editWizBtn);
        actionsGroup.appendChild(actionBtn);

        card.appendChild(dragHandle);
        card.appendChild(thumbCanvas);
        card.appendChild(infoContainer);
        card.appendChild(actionsGroup);

        attachDragAndDropListeners(card, mat);

        card.addEventListener('click', () => selectMaterialSwatch(mat.id));
        card.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openSwatchContextMenu(e, mat);
        });

        return card;
    }

    /**
     * Renders a Compact List Row (Density Mode: 'compact').
     * 
     * @param {Object} mat - Material swatch definition
     * @param {Object.<string, Object.<string, number>>|null} [transitionFreqs=null] - Precalculated map transition frequencies
     * @returns {HTMLDivElement}
     */
    function createCompactRowElement(mat, transitionFreqs = null) {
        const isActive = mat.id === state.activeMaterialId;
        const isPinned = (state.pinnedMaterialIds || []).includes(mat.id);

        const row = document.createElement('div');
        let activeClass = '';
        if (isActive) {
            activeClass = mat.isWallpaper ? 'active-wallpaper' : (mat.isWall ? 'active-wall' : (mat.isCliff ? 'active-cliff' : 'active-ground'));
        }
        row.className = `swatch-card-compact group ${activeClass}`;

        const dragHandle = document.createElement('i');
        dragHandle.className = "ph ph-dots-six-vertical swatch-drag-handle text-slate-500 hover:text-slate-300 text-[10px] shrink-0";

        const thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = 18;
        thumbCanvas.height = 18;
        thumbCanvas.className = "w-[18px] h-[18px] rounded border border-slate-700 checkerboard bg-slate-950 shrink-0";
        renderCompositeThumbnail(thumbCanvas, mat, 18, 18, transitionFreqs);

        const info = document.createElement('div');
        info.className = "flex-1 min-w-0 flex items-center justify-between gap-1 leading-none";
        info.innerHTML = `
            <div class="flex items-center gap-1 min-w-0">
                <span class="w-1.5 h-1.5 rounded-full shrink-0" style="background-color: ${escapeHtml(mat.color || '#22c55e')}"></span>
                <span class="text-[10px] font-bold text-slate-200 truncate">${escapeHtml(mat.name)}</span>
                ${isPinned ? '<i class="ph-fill ph-star text-[8px] text-yellow-400 shrink-0"></i>' : ''}
            </div>
            <span class="text-[9px] font-mono text-slate-400 shrink-0">P:${mat.priority || 0}</span>
        `;

        const actionBtn = document.createElement('button');
        actionBtn.type = 'button';
        actionBtn.className = "swatch-hover-action p-0.5 rounded bg-slate-800 text-slate-300 hover:text-white text-[10px] shrink-0";
        actionBtn.innerHTML = `<i class="ph ph-dots-three-vertical"></i>`;
        actionBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            openSwatchContextMenu(e, mat);
        });

        row.appendChild(dragHandle);
        row.appendChild(thumbCanvas);
        row.appendChild(info);
        row.appendChild(actionBtn);

        attachDragAndDropListeners(row, mat);

        row.addEventListener('click', () => selectMaterialSwatch(mat.id));
        row.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openSwatchContextMenu(e, mat);
        });

        return row;
    }

    /**
     * Renders a Visual Swatch Chip (Density Mode: 'chips').
     * 
     * @param {Object} mat - Material swatch definition
     * @param {Object.<string, Object.<string, number>>|null} [transitionFreqs=null] - Precalculated map transition frequencies
     * @returns {HTMLDivElement}
     */
    function createChipElement(mat, transitionFreqs = null) {
        const isActive = mat.id === state.activeMaterialId;
        const isPinned = (state.pinnedMaterialIds || []).includes(mat.id);

        const chip = document.createElement('div');
        let activeClass = '';
        if (isActive) {
            activeClass = mat.isWallpaper ? 'active-wallpaper' : (mat.isWall ? 'active-wall' : (mat.isCliff ? 'active-cliff' : 'active-ground'));
        }
        chip.className = `swatch-chip group ${activeClass}`;
        chip.title = `${mat.name} (Priority ${mat.priority || 0})`;

        const thumbCanvas = document.createElement('canvas');
        thumbCanvas.width = 28;
        thumbCanvas.height = 28;
        thumbCanvas.className = "w-7 h-7 rounded border border-slate-700 checkerboard bg-slate-950 shrink-0 shadow-inner";
        renderCompositeThumbnail(thumbCanvas, mat, 28, 28, transitionFreqs);

        const label = document.createElement('div');
        label.className = "w-full flex items-center justify-center gap-0.5 text-[9px] font-bold text-slate-200 truncate";
        label.innerHTML = `
            <span class="w-1.5 h-1.5 rounded-full shrink-0" style="background-color: ${escapeHtml(mat.color || '#22c55e')}"></span>
            <span class="truncate">${escapeHtml(mat.name)}</span>
            ${isPinned ? '<i class="ph-fill ph-star text-[7px] text-yellow-400 shrink-0"></i>' : ''}
        `;

        chip.appendChild(thumbCanvas);
        chip.appendChild(label);

        chip.addEventListener('click', () => selectMaterialSwatch(mat.id));
        chip.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            e.stopPropagation();
            openSwatchContextMenu(e, mat);
        });

        return chip;
    }

    /**
     * Dispatches item creation based on current active density view mode.
     * 
     * @param {Object} mat - Material swatch definition
     * @param {Object.<string, Object.<string, number>>|null} [transitionFreqs=null] - Precalculated transition frequencies
     * @returns {HTMLDivElement}
     */
    function createSwatchItemElement(mat, transitionFreqs = null) {
        const mode = state.swatchDensityMode || 'rich';
        if (mode === 'compact') return createCompactRowElement(mat, transitionFreqs);
        if (mode === 'chips') return createChipElement(mat, transitionFreqs);
        return createRichCardElement(mat, transitionFreqs);
    }

    /**
     * Renders categorized accordion groups, density modes, and search results in `#terrain-swatches-grid`.
     * 
     * @OPTIMIZATION Pre-calculates map transition frequency table once per render pass to eliminate O(M*L*H*W) redundant map scans.
     * @OPTIMIZATION Batches DOM node mutations using DocumentFragment to prevent layout thrashing.
     * @returns {void}
     */
    function renderTerrainSwatchesUI() {
        const grid = document.getElementById('terrain-swatches-grid');
        if (!grid) return;
        grid.innerHTML = '';
        updateCategoryFilterButtonStyles();
        updateDensityModeButtonStyles();

        const searchInput = document.getElementById('input-swatch-search');
        const clearSearchBtn = document.getElementById('btn-clear-swatch-search');
        const searchQuery = (searchInput ? searchInput.value : (state.swatchSearchQuery || '')).trim().toLowerCase();

        if (clearSearchBtn) {
            clearSearchBtn.classList.toggle('hidden', searchQuery.length === 0);
        }

        if (!state.materials || state.materials.length === 0) {
            grid.innerHTML = `
                <div class="p-3 text-center text-slate-400 text-xs bg-slate-900/60 rounded-xl border border-slate-700/60 flex flex-col items-center gap-1.5">
                    <i class="ph ph-paint-brush-broad text-xl text-teal-400/60"></i>
                    <p class="font-medium text-slate-300">No material swatches found.</p>
                    <p class="text-[10px] text-slate-500">Create ground, cliff, or wall materials in the wizard.</p>
                    <button id="btn-swatch-open-wizard" class="mt-1 px-2.5 py-1 bg-teal-600 hover:bg-teal-500 text-white rounded text-xs font-bold transition-colors shadow-sm">
                        Create Terrain in Wizard
                    </button>
                </div>
            `;
            document.getElementById('btn-swatch-open-wizard')?.addEventListener('click', () => {
                window.TileWeaver.autotileWizard.openTerrainWizard();
            });
            return;
        }

        // Precalculate map transition frequencies (memoized across search/filter/density toggles until terrainVerticesRevision changes)
        const freqsKey = `${state.terrainVerticesRevision || 0}:${state.structureRevision || 0}:${state.materials.length}:${state.mapWidth || 0}x${state.mapHeight || 0}`;
        if (cachedUiFreqsKey !== freqsKey || !cachedUiFreqsValue) {
            cachedUiFreqsValue = calculateMapTransitionFrequencies();
            cachedUiFreqsKey = freqsKey;
        }
        const transitionFreqs = cachedUiFreqsValue;

        // Apply Search Filter
        const matchingMaterials = state.materials.filter(mat => {
            if (!searchQuery) return true;
            const nameMatch = (mat.name || '').toLowerCase().includes(searchQuery);
            const idMatch = (mat.id || '').toLowerCase().includes(searchQuery);
            const aiMatch = (mat.aiMaterial || '').toLowerCase().includes(searchQuery);
            const ts = state.tilesets.find(t => t.id === mat.tilesetId);
            const tsMatch = ts && ts.name ? ts.name.toLowerCase().includes(searchQuery) : false;
            const typeMatch = (mat.isSurface && 'floor floors surface indoor wood plank stone checker variation'.includes(searchQuery)) ||
                              (mat.isWallpaper && 'wallpaper facade interior 2.5d wall'.includes(searchQuery)) ||
                              (mat.isWall && 'wall fence'.includes(searchQuery)) ||
                              (mat.isCliff && 'cliff mountain 3d'.includes(searchQuery)) ||
                              (!mat.isWall && !mat.isCliff && !mat.isSurface && 'ground terrain dualgrid'.includes(searchQuery));
            return nameMatch || idMatch || aiMatch || tsMatch || typeMatch;
        });

        // Apply Category Tab Filter ('all' | 'ground' | 'floor' | 'cliff' | 'wall')
        const catFilter = state.materialCategoryFilter || 'all';
        const filteredMaterials = matchingMaterials.filter(mat => {
            if (catFilter === 'ground') return !mat.isCliff && !mat.isWall && !mat.isSurface;
            if (catFilter === 'floor') return !!mat.isSurface;
            if (catFilter === 'cliff') return !!mat.isCliff;
            if (catFilter === 'wall') return !!mat.isWall;
            return true;
        });

        if (filteredMaterials.length === 0) {
            grid.innerHTML = `
                <div class="p-2.5 text-center text-slate-400 text-xs bg-slate-900/40 rounded-lg border border-slate-800 flex flex-col items-center gap-1">
                    <i class="ph ph-funnel text-base text-slate-500"></i>
                    <p class="font-semibold text-slate-300">No matching materials found.</p>
                    <p class="text-[10px] text-slate-500">${searchQuery ? `No results for "${escapeHtml(searchQuery)}"` : `None in '${escapeHtml(catFilter.toUpperCase())}' category`}</p>
                    <button id="btn-swatch-reset-filter" class="mt-0.5 text-[10px] text-teal-400 hover:underline font-semibold">Reset Filters</button>
                </div>
            `;
            document.getElementById('btn-swatch-reset-filter')?.addEventListener('click', () => {
                if (searchInput) searchInput.value = '';
                state.swatchSearchQuery = '';
                setMaterialCategoryFilter('all');
            });
            return;
        }

        // Group into 4 Categories (Ground, Floors & Surfaces, Cliffs, Walls)
        const groundMats = filteredMaterials.filter(m => !m.isCliff && !m.isWall && !m.isSurface).sort((a, b) => (b.priority || 0) - (a.priority || 0));
        const floorMats = filteredMaterials.filter(m => !!m.isSurface);
        const cliffMats = filteredMaterials.filter(m => !!m.isCliff);
        const wallMats = filteredMaterials.filter(m => !!m.isWall);

        state.swatchAccordionState = state.swatchAccordionState || { ground: true, floor: true, cliff: true, wall: true };
        if (state.swatchAccordionState.floor === undefined) state.swatchAccordionState.floor = true;
        const mode = state.swatchDensityMode || 'rich';

        // DocumentFragment for batched DOM attachment if supported in runtime/environment
        const container = (typeof document.createDocumentFragment === 'function') 
            ? document.createDocumentFragment() 
            : grid;

        // Helper to construct categorized accordion group
        const createAccordionSection = (key, iconClass, titleText, count, items, iconColorClass) => {
            if (items.length === 0 && catFilter !== 'all' && catFilter !== key) return null;
            if (items.length === 0 && searchQuery) return null;

            const isCollapsed = !state.swatchAccordionState[key];
            const groupEl = document.createElement('div');
            groupEl.className = `swatch-accordion-group ${isCollapsed ? 'swatch-accordion-collapsed' : ''}`;

            const headerEl = document.createElement('div');
            headerEl.className = "swatch-accordion-header";
            headerEl.innerHTML = `
                <div class="flex items-center gap-1.5 min-w-0">
                    <i class="${iconClass} ${iconColorClass} text-xs"></i>
                    <span class="text-[10px] font-bold text-slate-200 uppercase tracking-wide truncate">${titleText}</span>
                    <span class="px-1.5 py-0.2 rounded-full bg-slate-950 text-slate-400 font-mono text-[8.5px] border border-slate-700">${count}</span>
                </div>
                <div class="flex items-center gap-1">
                    <i class="ph ph-caret-down text-slate-400 text-[10px] swatch-accordion-caret"></i>
                </div>
            `;

            headerEl.addEventListener('click', () => {
                state.swatchAccordionState[key] = !state.swatchAccordionState[key];
                groupEl.classList.toggle('swatch-accordion-collapsed', !state.swatchAccordionState[key]);
            });

            const bodyEl = document.createElement('div');
            bodyEl.className = (mode === 'chips') 
                ? "swatch-accordion-body p-1.5 swatch-chips-container bg-slate-950/40"
                : "swatch-accordion-body p-1.5 flex flex-col gap-1 bg-slate-950/40";

            if (items.length === 0) {
                bodyEl.innerHTML = `<div class="text-center text-slate-500 text-[9px] py-0.5 italic">No ${titleText.toLowerCase()} registered.</div>`;
            } else {
                items.forEach(mat => {
                    bodyEl.appendChild(createSwatchItemElement(mat, transitionFreqs));
                });
            }

            groupEl.appendChild(headerEl);
            groupEl.appendChild(bodyEl);
            return groupEl;
        };

        // Render Ground Group
        if (catFilter === 'all' || catFilter === 'ground') {
            const groundSection = createAccordionSection('ground', 'ph ph-plant', 'Ground Terrains', groundMats.length, groundMats, 'text-teal-400');
            if (groundSection) container.appendChild(groundSection);
        }

        // Render Floors & Surfaces Group (Only shown when floor swatches exist or 'floor' filter is explicitly active)
        if ((catFilter === 'all' && floorMats.length > 0) || catFilter === 'floor') {
            const floorSection = createAccordionSection('floor', 'ph ph-squares-four', '🪵 Floors & Surfaces', floorMats.length, floorMats, 'text-amber-300');
            if (floorSection) container.appendChild(floorSection);
        }

        // Render Cliff Group
        if (catFilter === 'all' || catFilter === 'cliff') {
            const cliffSection = createAccordionSection('cliff', 'ph ph-mountains', 'Cliffside Elevations', cliffMats.length, cliffMats, 'text-amber-400');
            if (cliffSection) container.appendChild(cliffSection);
        }

        // Render Wall Group
        if (catFilter === 'all' || catFilter === 'wall') {
            const wallSection = createAccordionSection('wall', 'ph ph-wall', 'Walls & Fences', wallMats.length, wallMats, 'text-blue-400');
            if (wallSection) container.appendChild(wallSection);
        }

        if (container !== grid) {
            grid.appendChild(container);
        }
    }

    /**
     * Opens the Swatch Context Menu Popover anchored to mouse event or button.
     */
    function openSwatchContextMenu(e, mat) {
        const menu = document.getElementById('swatch-context-menu');
        if (!menu || !mat) return;

        activeContextMenuMaterialId = mat.id;

        const nameEl = document.getElementById('swatch-ctx-name');
        const typeEl = document.getElementById('swatch-ctx-type');
        const editWizItem = document.getElementById('btn-ctx-edit-wizard');
        if (nameEl) nameEl.textContent = mat.name;
        if (typeEl) {
            const varCount = Array.isArray(mat.variations) && mat.variations.length > 0 ? mat.variations.length : 1;
            typeEl.textContent = mat.isSurface
                ? `Floor (${varCount} ${varCount === 1 ? 'Tile' : 'Vars'})`
                : (mat.isWallpaper ? '2.5D Facade' : (mat.isWall ? '16-Tile Wall' : (mat.isCliff ? '3D Cliff' : `Ground (Pri ${mat.priority || 0})`)));
            typeEl.className = mat.isSurface
                ? 'text-amber-300 font-mono text-[9px]'
                : (mat.isWallpaper ? 'text-purple-400 font-mono text-[9px]' : (mat.isWall ? 'text-blue-400 font-mono text-[9px]' : (mat.isCliff ? 'text-amber-400 font-mono text-[9px]' : 'text-teal-400 font-mono text-[9px]')));
        }
        if (editWizItem && editWizItem.classList) {
            if (mat.isSurface) editWizItem.classList.add('hidden');
            else editWizItem.classList.remove('hidden');
        }

        // Update Pin/Unpin Label in Context Menu
        const pinLabel = document.getElementById('label-ctx-pin-ribbon');
        const isPinned = (state.pinnedMaterialIds || []).includes(mat.id);
        if (pinLabel) {
            pinLabel.textContent = isPinned ? 'Unpin from HUD Ribbon' : 'Pin to HUD Ribbon';
        }

        // Calculate Position on Screen
        menu.classList.remove('hidden');
        const menuWidth = 200;
        const menuHeight = 180;
        let posX = e.clientX || 100;
        let posY = e.clientY || 100;

        if (posX + menuWidth > window.innerWidth) posX = window.innerWidth - menuWidth - 12;
        if (posY + menuHeight > window.innerHeight) posY = window.innerHeight - menuHeight - 12;

        menu.style.left = `${posX}px`;
        menu.style.top = `${posY}px`;
    }

    /**
     * Closes the Swatch Context Menu.
     */
    function closeSwatchContextMenu() {
        const menu = document.getElementById('swatch-context-menu');
        if (menu) menu.classList.add('hidden');
        activeContextMenuMaterialId = null;
    }

    /**
     * Opens the Inline Quick Properties Drawer.
     */
    function openQuickPropertiesDrawer(materialId) {
        closeSwatchContextMenu();
        const mat = getMaterialById(materialId);
        if (!mat) return;

        activeQuickDrawerMaterialId = mat.id;
        const drawer = document.getElementById('swatch-quick-drawer');
        const nameInput = document.getElementById('quick-mat-name');
        const colorInput = document.getElementById('quick-mat-color');
        const priInput = document.getElementById('quick-mat-priority');
        const aiSelect = document.getElementById('quick-mat-ai-material');
        const bushChk = document.getElementById('quick-mat-chk-bush');
        const bushDepthInput = document.getElementById('quick-mat-bush-depth');

        if (nameInput) nameInput.value = mat.name || '';
        if (colorInput) colorInput.value = mat.color || '#22c55e';
        if (priInput) priInput.value = mat.priority || 0;
        if (aiSelect) aiSelect.value = mat.aiMaterial || '';
        const maxQuickDepth = Math.max(63, resolveMaxDepthForMaterial(mat, state.TILE_SIZE || 32));
        const defaultDepth = Math.max(1, Math.min(63, Math.round((state.TILE_SIZE || 32) * 0.375)));
        if (bushChk) {
            bushChk.checked = typeof mat.isBush === 'boolean'
                ? mat.isBush
                : (mat.aiMaterial === 'tall_grass' || mat.aiMaterial === 'bush');
        }
        if (bushDepthInput) {
            bushDepthInput.max = String(maxQuickDepth);
            bushDepthInput.value = String(mat.bushDepthPx || defaultDepth);
        }

        if (drawer) drawer.classList.remove('hidden');
    }

    /**
     * Closes the Inline Quick Properties Drawer.
     */
    function closeQuickPropertiesDrawer() {
        const drawer = document.getElementById('swatch-quick-drawer');
        if (drawer) drawer.classList.add('hidden');
        activeQuickDrawerMaterialId = null;
    }

    /**
     * Saves changes made in the Quick Properties Drawer.
     */
    function saveQuickProperties() {
        if (!activeQuickDrawerMaterialId) {
            closeQuickPropertiesDrawer();
            return;
        }

        const mat = getMaterialById(activeQuickDrawerMaterialId);
        if (!mat) {
            closeQuickPropertiesDrawer();
            return;
        }

        const nameInput = document.getElementById('quick-mat-name');
        const colorInput = document.getElementById('quick-mat-color');
        const priInput = document.getElementById('quick-mat-priority');
        const aiSelect = document.getElementById('quick-mat-ai-material');
        const bushChk = document.getElementById('quick-mat-chk-bush');
        const bushDepthInput = document.getElementById('quick-mat-bush-depth');

        const newName = (nameInput ? nameInput.value : '').trim();
        const newColor = colorInput ? colorInput.value : mat.color;
        const newPri = parseInt(priInput ? priInput.value : mat.priority) || 0;

        // Capture pre-mutation snapshot for lossless 1-step Undo
        if (window.TileWeaver.history && window.TileWeaver.history.pushHistoryState) {
            window.TileWeaver.history.pushHistoryState();
        }

        if (newName && newName !== mat.name) {
            const oldName = mat.name;
            mat.name = newName;
            // Update autotile material names if linked (scoped strictly to `mat.autotileIds` for standalone Wallpaper facades!)
            if (state.autotiles) {
                if (mat.isWallpaper) {
                    const wpIdSet = new Set(Array.isArray(mat.autotileIds) ? mat.autotileIds : []);
                    state.autotiles.forEach(at => {
                        if (at && wpIdSet.has(at.id)) {
                            at.name = newName;
                            at.mat1Name = newName;
                        }
                    });
                } else {
                    state.autotiles.forEach(at => {
                        if (!at || at.isWallpaper || at.mode === 'wallpaper') return;
                        if (at.mat1Name && at.mat1Name.toLowerCase() === oldName.toLowerCase()) at.mat1Name = newName;
                        if (at.mat2Name && at.mat2Name.toLowerCase() === oldName.toLowerCase()) at.mat2Name = newName;
                    });
                }
            }
        }

        mat.color = newColor;
        mat.priority = newPri;
        if (aiSelect) {
            mat.aiMaterial = aiSelect.value || '';
            if (mat.isWallpaper && Array.isArray(mat.autotileIds) && window.TileWeaver.wallpaperFacade) {
                mat.autotileIds.forEach(atId => {
                    const at = (state.autotiles || []).find(a => a && a.id === atId);
                    if (at) {
                        at.aiMaterial = mat.aiMaterial;
                        window.TileWeaver.wallpaperFacade.stampWallpaperAutotileProperties(at);
                    }
                });
            } else {
                syncMaterialAnchorTileAiProperty(mat);
            }
            if (mat.aiMaterial && window.TileWeaver.dom && typeof window.TileWeaver.dom.autoDetectEcologicalProfile === 'function') {
                window.TileWeaver.dom.autoDetectEcologicalProfile();
            }
        }

        if (bushChk && !mat.isCliff && !mat.isWall && !mat.isWallpaper) {
            const maxQuickDepth = Math.max(63, resolveMaxDepthForMaterial(mat, state.TILE_SIZE || 32));
            const defaultDepth = Math.max(1, Math.min(63, Math.round((state.TILE_SIZE || 32) * 0.375)));
            const parsedDepth = (bushDepthInput && bushDepthInput.value !== '') ? parseInt(bushDepthInput.value, 10) : NaN;
            mat.isBush = Boolean(bushChk.checked);
            if (mat.isBush) {
                mat.bushDepthPx = Math.max(1, Math.min(maxQuickDepth, !Number.isNaN(parsedDepth) ? parsedDepth : (mat.bushDepthPx || defaultDepth)));
            } else {
                delete mat.bushDepthPx;
            }
            syncMaterialAnchorTileAiProperty(mat);
        }

        state.terrainVerticesRevision = (state.terrainVerticesRevision || 0) + 1;
        state.structureRevision = (state.structureRevision || 0) + 1;
        state.highGrassRevision = (state.highGrassRevision || 0) + 1;

        closeQuickPropertiesDrawer();
        renderTerrainSwatchesUI();
        renderSwatchRibbonHUD();

        if (window.TileWeaver.rendering) {
            if (typeof window.TileWeaver.rendering.markAllChunksDirty === 'function') {
                window.TileWeaver.rendering.markAllChunksDirty();
            }
            if (typeof window.TileWeaver.rendering.drawMap === 'function') {
                window.TileWeaver.rendering.drawMap();
            }
        }

        showMessage(`Saved properties for '${mat.name}'!`, "success");
    }

    /**
     * Duplicates a material swatch definition.
     */
    function duplicateMaterial(materialId) {
        const mat = getMaterialById(materialId);
        if (!mat) return;

        // Capture pre-mutation snapshot for lossless 1-step Undo
        if (window.TileWeaver.history && window.TileWeaver.history.pushHistoryState) {
            window.TileWeaver.history.pushHistoryState();
        }

        const cloneId = 'mat_' + mat.name.toLowerCase().replace(/\s+/g, '_') + '_' + Date.now();
        const cloneName = `${mat.name} (Copy)`;
        const nextVertexVal = state.materials.length;

        const cloneMat = {
            id: cloneId,
            name: cloneName,
            color: mat.color || (mat.isSurface ? '#d97706' : '#22c55e'),
            priority: (mat.priority || 0) + 1,
            vertexVal: nextVertexVal,
            tilesetId: mat.tilesetId,
            tx: mat.tx || 0,
            ty: mat.ty || 0,
            aiMaterial: mat.aiMaterial || '',
            isBush: typeof mat.isBush === 'boolean' ? mat.isBush : undefined,
            bushDepthPx: typeof mat.bushDepthPx === 'number' ? mat.bushDepthPx : undefined,
            ...cloneScatterProps(mat),
            isCliff: !!mat.isCliff,
            isWall: !!mat.isWall,
            isWallpaper: !!mat.isWallpaper,
            isSurface: !!mat.isSurface,
            isStandalone: !mat.isSurface,
            autotileIds: []
        };

        if (mat.isSurface) {
            cloneMat.type = 'surface';
            cloneMat.tags = Array.isArray(mat.tags) ? mat.tags.slice() : ['floor'];
            cloneMat.distributionMode = mat.distributionMode || 'uniform';
            cloneMat.patternMode = mat.patternMode || 'free';
            cloneMat.avoidAdjacentDuplicates = mat.avoidAdjacentDuplicates !== false;
            cloneMat.allowFlipH = Boolean(mat.allowFlipH);
            cloneMat.allowFlipV = Boolean(mat.allowFlipV);
            cloneMat.allowRotate90 = Boolean(mat.allowRotate90);
            cloneMat.variations = Array.isArray(mat.variations)
                ? JSON.parse(JSON.stringify(mat.variations))
                : [{ tx: mat.tx || 0, ty: mat.ty || 0, rate: 100, weight: 100, locked: false, isBase: true, phaseGroup: 'A' }];
        }

        // Clone underlying autotile if standalone non-surface material
        if (!mat.isSurface && mat.autotileIds && mat.autotileIds.length > 0) {
            const originalAT = state.autotiles.find(a => a.id === mat.autotileIds[0]);
            if (originalAT) {
                const cloneAtId = (window.TileWeaver.stateModule && typeof window.TileWeaver.stateModule.generateUniqueAutotileId === 'function')
                    ? window.TileWeaver.stateModule.generateUniqueAutotileId()
                    : ('at_' + (state.autotileCounter ? (state.autotileCounter++) : Date.now()));
                const cloneAT = {
                    id: cloneAtId,
                    name: mat.isWallpaper ? cloneName : `${cloneName} Autotile`,
                    mode: originalAT.mode,
                    tilesetId: originalAT.tilesetId,
                    mat1Name: cloneName,
                    mat2Name: originalAT.mat2Name,
                    aiMaterial: originalAT.aiMaterial || mat.aiMaterial || '',
                    isWall: !!originalAT.isWall,
                    isWallpaper: !!originalAT.isWallpaper,
                    isCliff: !!originalAT.isCliff,
                    mapping: JSON.parse(JSON.stringify(originalAT.mapping || {}))
                };
                state.autotiles.push(cloneAT);
                cloneMat.autotileIds.push(cloneAT.id);
                if (cloneAT.isWallpaper) {
                    cloneMat.id = `wall_${cloneAT.id}`;
                    if (window.TileWeaver.wallpaperFacade && typeof window.TileWeaver.wallpaperFacade.stampWallpaperAutotileProperties === 'function') {
                        window.TileWeaver.wallpaperFacade.stampWallpaperAutotileProperties(cloneAT);
                    }
                }
            }
        }

        state.materials.push(cloneMat);
        syncMaterialAnchorTileAiProperty(cloneMat);
        state.structureRevision = (state.structureRevision || 0) + 1;
        state.highGrassRevision = (state.highGrassRevision || 0) + 1;
        renderTerrainSwatchesUI();
        renderSwatchRibbonHUD();
        selectMaterialSwatch(cloneMat.id);

        showMessage(`Duplicated material: '${cloneName}'!`, "success");
    }

    let activeDeleteModalMaterialId = null;

    /**
     * Opens the Safe Terrain Material Deletion & Reassignment Modal with dependency impact analysis.
     * @param {string} materialId - ID of material to delete.
     */
    function openSafeDeleteMaterialModal(materialId) {
        const mat = getMaterialById(materialId);
        if (!mat) return;

        if (state.materials.length <= 1) {
            showMessage("Cannot delete the only remaining material.", "warning");
            return;
        }

        activeDeleteModalMaterialId = materialId;
        const modal = document.getElementById('modal-safe-delete-material');
        if (!modal) return;
        modal.classList.remove('hidden');

        // Populate Target Material Details
        const nameEl = document.getElementById('safe-delete-mat-name');
        const colorDot = document.getElementById('safe-delete-mat-color-dot');
        const badgeEl = document.getElementById('safe-delete-mat-type-badge');
        const summaryEl = document.getElementById('safe-delete-mat-impact-summary');
        const canvas = document.getElementById('safe-delete-mat-preview');

        if (nameEl) nameEl.textContent = mat.name;
        if (colorDot) colorDot.style.backgroundColor = mat.color || '#22c55e';
        if (badgeEl) {
            const isSurf = !!mat.isSurface;
            const isWp = !!mat.isWallpaper;
            const isCliff = !!mat.isCliff;
            const isWall = !!mat.isWall;
            badgeEl.textContent = isSurf ? 'Floor' : (isWp ? 'Facade' : (isWall ? 'Wall' : (isCliff ? 'Cliff' : 'Ground')));
            badgeEl.className = isSurf
                ? 'text-[9px] px-1.5 py-0.2 rounded bg-amber-950 text-amber-300 font-mono border border-amber-700'
                : (isWp
                    ? 'text-[9px] px-1.5 py-0.2 rounded bg-purple-950 text-purple-300 font-mono border border-purple-700'
                    : (isWall ? 'text-[9px] px-1.5 py-0.2 rounded bg-blue-950 text-blue-300 font-mono border border-blue-700' :
                        (isCliff ? 'text-[9px] px-1.5 py-0.2 rounded bg-amber-950 text-amber-300 font-mono border border-amber-700' :
                        'text-[9px] px-1.5 py-0.2 rounded bg-teal-950 text-teal-300 font-mono border border-teal-700')));
        }

        // Draw preview thumbnail
        if (canvas && typeof canvas.getContext === 'function') {
            const ctx = canvas.getContext('2d');
            if (ctx) {
                const w = canvas.width || 32;
                const h = canvas.height || 32;
                ctx.clearRect(0, 0, w, h);
                renderCompositeThumbnail(canvas, mat, w, h);
            }
        }

        // Dependency Telemetry Analysis
        const matNameLower = mat.name.toLowerCase();
        const matAtSet = new Set(Array.isArray(mat.autotileIds) ? mat.autotileIds : []);
        const linkedAutotiles = mat.isWallpaper
            ? (state.autotiles || []).filter(at => at && matAtSet.has(at.id))
            : (state.autotiles || []).filter(at => {
                if (!at || at.isWallpaper) return false;
                const m1Match = at.mat1Name && at.mat1Name.toLowerCase() === matNameLower;
                const m2Match = at.mat2Name && at.mat2Name.toLowerCase() === matNameLower;
                return m1Match || m2Match;
            });

        let paintedVertexCount = 0;
        let paintedWallpaperCount = 0;
        let paintedSurfaceCellsCount = 0;
        let affectedLayersCount = 0;
        const targetVal = mat.vertexVal;

        (state.mapLayers || []).forEach(layer => {
            if (!layer) return;
            if (mat.isSurface) {
                let layerSurfHits = 0;
                if (Array.isArray(layer.data)) {
                    for (let r = 0; r < layer.data.length; r++) {
                        const rowArr = layer.data[r];
                        if (!Array.isArray(rowArr)) continue;
                        for (let c = 0; c < rowArr.length; c++) {
                            if (rowArr[c] && rowArr[c].surfaceMaterialId === mat.id) layerSurfHits++;
                        }
                    }
                }
                if (layerSurfHits > 0) {
                    paintedSurfaceCellsCount += layerSurfHits;
                    affectedLayersCount++;
                }
            } else if (mat.isWallpaper) {
                let layerWpHits = 0;
                if (Array.isArray(layer.wallpapers)) {
                    for (let i = 0; i < layer.wallpapers.length; i++) {
                        const wp = layer.wallpapers[i];
                        if (wp && matAtSet.has(wp.autotileId)) layerWpHits++;
                    }
                }
                if (layerWpHits > 0) {
                    paintedWallpaperCount += layerWpHits;
                    affectedLayersCount++;
                }
            } else if (layer.terrainVertices && Array.isArray(layer.terrainVertices)) {
                let layerHasVertex = false;
                for (let r = 0; r < layer.terrainVertices.length; r++) {
                    const row = layer.terrainVertices[r];
                    if (!row || !Array.isArray(row)) continue;
                    for (let c = 0; c < row.length; c++) {
                        if (row[c] === targetVal) {
                            paintedVertexCount++;
                            layerHasVertex = true;
                        }
                    }
                }
                if (layerHasVertex) affectedLayersCount++;
            }
        });

        if (summaryEl) {
            if (mat.isSurface) {
                const varCount = Array.isArray(mat.variations) && mat.variations.length > 0 ? mat.variations.length : 1;
                summaryEl.innerHTML = `Configured with <strong class="text-white">${varCount} tile variation${varCount === 1 ? '' : 's'}</strong> and painted across <strong class="text-white">${paintedSurfaceCellsCount} floor cell${paintedSurfaceCellsCount === 1 ? '' : 's'}</strong> on ${affectedLayersCount} layer${affectedLayersCount === 1 ? '' : 's'}.`;
            } else if (mat.isWallpaper) {
                summaryEl.innerHTML = `Linked to <strong class="text-white">${linkedAutotiles.length} wallpaper facade${linkedAutotiles.length === 1 ? '' : 's'}</strong> and painted across <strong class="text-white">${paintedWallpaperCount} wall column${paintedWallpaperCount === 1 ? '' : 's'}</strong> on ${affectedLayersCount} layer${affectedLayersCount === 1 ? '' : 's'}.`;
            } else {
                summaryEl.innerHTML = `Linked to <strong class="text-white">${linkedAutotiles.length} autotile transition${linkedAutotiles.length === 1 ? '' : 's'}</strong> and painted on <strong class="text-white">${paintedVertexCount} map ${paintedVertexCount === 1 ? 'vertex' : 'vertices'}</strong> across ${affectedLayersCount} layer${affectedLayersCount === 1 ? '' : 's'}.`;
            }
        }

        // Populate Replacement Materials Select (preferring matching material category first!)
        const reassignSelect = document.getElementById('select-delete-replacement-material');
        if (reassignSelect) {
            reassignSelect.innerHTML = '';
            const rawOthers = state.materials.filter(m => m.id !== materialId);
            const otherMaterials = mat.isSurface
                ? rawOthers.filter(m => m && m.isSurface).concat(rawOthers.filter(m => m && !m.isSurface))
                : (mat.isWallpaper
                    ? rawOthers.filter(m => m && m.isWallpaper).concat(rawOthers.filter(m => m && !m.isWallpaper))
                    : rawOthers);
            otherMaterials.forEach(m => {
                const opt = document.createElement('option');
                opt.value = m.id;
                opt.textContent = m.isSurface
                    ? `${m.name} (Floor Swatch · ${(m.variations && m.variations.length) || 1} Vars)`
                    : (m.isWallpaper
                        ? `${m.name} (Wallpaper Facade)`
                        : `${m.name} (Vertex: ${m.vertexVal}, Priority: ${m.priority})`);
                reassignSelect.appendChild(opt);
            });
            if (otherMaterials.length > 0) {
                reassignSelect.value = otherMaterials[0].id;
            }
        }

        // Reset radio buttons to reassign by default
        const radioReassign = document.getElementById('radio-delete-strategy-reassign');
        if (radioReassign) radioReassign.checked = true;
        updateSafeDeleteStrategyUI();
    }

    /**
     * Updates visual styling of strategy cards based on checked radio button.
     */
    function updateSafeDeleteStrategyUI() {
        const isReassign = document.getElementById('radio-delete-strategy-reassign')?.checked;
        const cardReassign = document.getElementById('label-delete-strategy-reassign');
        const cardClear = document.getElementById('label-delete-strategy-clear');
        const reassignContainer = document.getElementById('container-delete-reassign-select');

        if (cardReassign) {
            cardReassign.className = isReassign
                ? "flex items-start gap-3 p-3 bg-slate-950 hover:bg-slate-850 rounded-lg border border-teal-500/80 ring-1 ring-teal-500/40 cursor-pointer transition-all"
                : "flex items-start gap-3 p-3 bg-slate-950 hover:bg-slate-850 rounded-lg border border-slate-800 cursor-pointer transition-all";
        }
        if (cardClear) {
            cardClear.className = !isReassign
                ? "flex items-start gap-3 p-3 bg-slate-950 hover:bg-slate-850 rounded-lg border border-red-500/80 ring-1 ring-red-500/40 cursor-pointer transition-all"
                : "flex items-start gap-3 p-3 bg-slate-950 hover:bg-slate-850 rounded-lg border border-slate-800 cursor-pointer transition-all";
        }
        if (reassignContainer) {
            reassignContainer.style.opacity = isReassign ? '1' : '0.4';
            reassignContainer.style.pointerEvents = isReassign ? 'auto' : 'none';
        }
    }

    /** Closes Safe Material Deletion Modal */
    function closeSafeDeleteModal() {
        activeDeleteModalMaterialId = null;
        document.getElementById('modal-safe-delete-material')?.classList.add('hidden');
    }

    /**
     * Confirms and executes material deletion with vertex reassignment or clearing, and autotile pruning.
     */
    function confirmExecuteSafeDelete() {
        const materialId = activeDeleteModalMaterialId;
        if (!materialId) {
            closeSafeDeleteModal();
            return;
        }

        const mat = getMaterialById(materialId);
        if (!mat) {
            closeSafeDeleteModal();
            return;
        }

        const isReassign = document.getElementById('radio-delete-strategy-reassign')?.checked;
        const strategy = isReassign ? 'reassign' : 'clear';
        const replacementMatId = document.getElementById('select-delete-replacement-material')?.value;

        executeMaterialDeletion(materialId, strategy, replacementMatId);
        closeSafeDeleteModal();
    }

    /**
     * Executes the deletion transaction: vertex sweep, autotile pruning, material removal, and state resync.
     */
    function executeMaterialDeletion(materialId, strategy, replacementMaterialId) {
        const mat = getMaterialById(materialId);
        if (!mat) return;

        // Capture pre-mutation snapshot for lossless 1-step Undo
        if (window.TileWeaver.history && window.TileWeaver.history.pushHistoryState) {
            window.TileWeaver.history.pushHistoryState();
        }

        const deletedVal = mat.vertexVal;
        const matNameLower = mat.name.toLowerCase();

        let replacementMat = null;
        let replacementVal = 0;
        if (strategy === 'reassign' && replacementMaterialId) {
            replacementMat = getMaterialById(replacementMaterialId);
            if (replacementMat) {
                replacementVal = replacementMat.vertexVal;
            }
        }

        // 1. Vertex Sweep across all map layers (accounting for contiguous vertexVal downward shift when row[c] > deletedVal!)
        // Note: Floor Swatches (`mat.isSurface`) never paint `terrainVertices`, so we ONLY shift `row[c] > deletedVal` for them!
        let modifiedVerticesCount = 0;
        let modifiedSurfaceCellsCount = 0;
        const adjustedReplacementVal = (strategy === 'reassign' && replacementMat && !mat.isSurface)
            ? (replacementVal > deletedVal ? replacementVal - 1 : replacementVal)
            : 0;

        (state.mapLayers || []).forEach(layer => {
            if (layer && layer.terrainVertices && Array.isArray(layer.terrainVertices)) {
                for (let r = 0; r < layer.terrainVertices.length; r++) {
                    const row = layer.terrainVertices[r];
                    if (!row || !Array.isArray(row)) continue;
                    for (let c = 0; c < row.length; c++) {
                        if (!mat.isSurface && row[c] === deletedVal) {
                            row[c] = adjustedReplacementVal;
                            modifiedVerticesCount++;
                        } else if (typeof row[c] === 'number' && row[c] > deletedVal) {
                            row[c] = row[c] - 1;
                        }
                    }
                }
            }
        });

        // 1B. Cell-Exact Floor Swatch Reassignment or Clearing across `layer.data`
        if (mat.isSurface && Array.isArray(state.mapLayers)) {
            const surfEng = window.TileWeaver.surfaceVariationEngine;
            const compositor = window.TileWeaver.overlayCompositor;
            state.surfaceStrokeSalt = ((state.surfaceStrokeSalt || 0) + 1) >>> 0;
            const nextSalt = state.surfaceStrokeSalt;

            state.mapLayers.forEach(layer => {
                if (!layer || layer.type === 'objectgroup' || !Array.isArray(layer.data)) return;
                const hits = [];
                for (let r = 0; r < layer.data.length; r++) {
                    const rowArr = layer.data[r];
                    if (!Array.isArray(rowArr)) continue;
                    for (let c = 0; c < rowArr.length; c++) {
                        if (rowArr[c] && rowArr[c].surfaceMaterialId === materialId) {
                            hits.push(c, r);
                        }
                    }
                }
                if (hits.length === 0) return;

                if (strategy === 'reassign' && replacementMat && replacementMat.isSurface) {
                    for (let i = 0; i < hits.length; i += 2) {
                        const c = hits[i], r = hits[i + 1];
                        layer.data[r][c] = Object.assign({}, layer.data[r][c], { tx: -9999, ty: -9999 });
                    }
                    for (let i = 0; i < hits.length; i += 2) {
                        const c = hits[i], r = hits[i + 1];
                        layer.data[r][c] = (surfEng && typeof surfEng.buildSurfaceCellForLayer === 'function')
                            ? surfEng.buildSurfaceCellForLayer(layer, c, r, replacementMat, nextSalt)
                            : { tx: replacementMat.tx || 0, ty: replacementMat.ty || 0, tilesetId: replacementMat.tilesetId, surfaceMaterialId: replacementMat.id };
                        modifiedSurfaceCellsCount++;
                    }
                } else {
                    for (let i = 0; i < hits.length; i += 2) {
                        const c = hits[i], r = hits[i + 1];
                        const remOvs = (compositor && typeof compositor.composeCellOverlays === 'function')
                            ? compositor.composeCellOverlays(layer, c, r, null)
                            : [];
                        layer.data[r][c] = remOvs.length > 0 ? {
                            tx: -1,
                            ty: -1,
                            isOverlayOnly: true,
                            tilesetId: remOvs[0].tilesetId,
                            autotileId: remOvs[0].autotileId,
                            overlays: remOvs
                        } : null;
                        modifiedSurfaceCellsCount++;
                    }
                }
            });
        }

        // 2. Surgical Autotile Pruning (Only remove autotiles referencing this material; leave partner & independent transitions intact!)
        const deletedAtIdSet = new Set(Array.isArray(mat.autotileIds) ? mat.autotileIds : []);
        const initialAutotileCount = (state.autotiles || []).length;
        if (!mat.isSurface) {
            state.autotiles = (state.autotiles || []).filter(at => {
                if (!at) return false;
                if (mat.isWallpaper && deletedAtIdSet.has(at.id)) return false;
                const m1Match = !mat.isWallpaper && at.mat1Name && at.mat1Name.toLowerCase() === matNameLower && !at.isWallpaper;
                const m2Match = !mat.isWallpaper && at.mat2Name && at.mat2Name.toLowerCase() === matNameLower && !at.isWallpaper;
                return !(m1Match || m2Match);
            });
        }
        const prunedAutotilesCount = initialAutotileCount - state.autotiles.length;

        // 2B. Prune or reassign `layer.wallpapers` & `layer.wallPortals` referencing a deleted wallpaper autotile
        if (mat.isWallpaper && deletedAtIdSet.size > 0 && Array.isArray(state.mapLayers)) {
            const replacementWpAtId = (strategy === 'reassign' && replacementMat && replacementMat.isWallpaper && Array.isArray(replacementMat.autotileIds))
                ? replacementMat.autotileIds[0]
                : '';
            state.mapLayers.forEach((layer, lIdx) => {
                if (!layer || layer.type === 'objectgroup') return;
                let touchedLayer = false;
                if (Array.isArray(layer.wallpapers) && layer.wallpapers.length > 0) {
                    if (replacementWpAtId) {
                        layer.wallpapers.forEach(wp => {
                            if (wp && deletedAtIdSet.has(wp.autotileId)) {
                                wp.autotileId = replacementWpAtId;
                                touchedLayer = true;
                            }
                        });
                    } else {
                        const prevLen = layer.wallpapers.length;
                        layer.wallpapers = layer.wallpapers.filter(wp => wp && !deletedAtIdSet.has(wp.autotileId));
                        if (layer.wallpapers.length !== prevLen) touchedLayer = true;
                    }
                }
                if (Array.isArray(layer.wallPortals) && layer.wallPortals.length > 0) {
                    layer.wallPortals.forEach(pt => {
                        if (pt && deletedAtIdSet.has(pt.autotileId)) {
                            pt.autotileId = replacementWpAtId;
                            touchedLayer = true;
                        }
                    });
                }
                if (touchedLayer && window.TileWeaver.wallpaperFacade && typeof window.TileWeaver.wallpaperFacade.refreshLayerWallpaperCells === 'function') {
                    window.TileWeaver.wallpaperFacade.refreshLayerWallpaperCells(layer, lIdx);
                }
            });
            state.wallpapersRevision = (state.wallpapersRevision || 0) + 1;
        }

        // 3. Remove from state.materials and compact contiguous vertexVal indices
        const matIdx = state.materials.findIndex(m => m.id === materialId);
        if (matIdx !== -1) {
            state.materials.splice(matIdx, 1);
        }
        state.materials.forEach((m, idx) => {
            if (m) m.vertexVal = idx;
        });

        // 4. Remove from pinned & recent lists
        if (state.pinnedMaterialIds) {
            state.pinnedMaterialIds = state.pinnedMaterialIds.filter(id => id !== materialId);
        }
        if (state.recentMaterialIds) {
            state.recentMaterialIds = state.recentMaterialIds.filter(id => id !== materialId);
        }

        // 5. Resync materials from autotiles first so compacted vertexVal indices are authoritative
        if (window.TileWeaver.tilesetManager && typeof window.TileWeaver.tilesetManager.renderAutotileSelect === 'function') {
            window.TileWeaver.tilesetManager.renderAutotileSelect();
        }
        syncMaterialsFromAutotiles();

        // 6. Re-sync active material & terrainStrokeValue after vertexVal compaction
        const desiredActiveId = state.activeMaterialId === materialId
            ? (replacementMat ? replacementMat.id : (state.materials[0] ? state.materials[0].id : null))
            : state.activeMaterialId;
        const nextActiveMat = (desiredActiveId ? getMaterialById(desiredActiveId) : null) || state.materials[0] || null;
        if (nextActiveMat) {
            state.activeMaterialId = nextActiveMat.id;
            state.terrainStrokeValue = nextActiveMat.vertexVal;
            if (nextActiveMat.autotileIds && nextActiveMat.autotileIds.length > 0) {
                state.activeAutotileId = nextActiveMat.autotileIds[0];
            }
        } else {
            state.activeMaterialId = null;
            state.terrainStrokeValue = 0;
        }

        if (state.activeSurfaceMaterialId === materialId) {
            state.activeSurfaceMaterialId = (strategy === 'reassign' && replacementMat && replacementMat.isSurface)
                ? replacementMat.id
                : null;
        }
        if (window.TileWeaver.viewport && typeof window.TileWeaver.viewport.updateContextualHUD === 'function') {
            window.TileWeaver.viewport.updateContextualHUD(state.currentTool);
        }

        state.terrainVerticesRevision = (state.terrainVerticesRevision || 0) + 1;
        state.structureRevision = (state.structureRevision || 0) + 1;
        state.highGrassRevision = (state.highGrassRevision || 0) + 1;

        renderTerrainSwatchesUI();
        renderSwatchRibbonHUD();

        // 7. Invalidate render chunks and redraw map canvas
        if (window.TileWeaver.rendering) {
            if (typeof window.TileWeaver.rendering.markAllChunksDirty === 'function') {
                window.TileWeaver.rendering.markAllChunksDirty();
            }
            if (typeof window.TileWeaver.rendering.drawMap === 'function') {
                window.TileWeaver.rendering.drawMap();
            }
        }

        if (mat.isSurface) {
            if (strategy === 'reassign' && replacementMat && replacementMat.isSurface) {
                showMessage(`Deleted Floor Swatch '${mat.name}'. Reassigned ${modifiedSurfaceCellsCount} floor cells to '${replacementMat.name}'.`, 'success');
            } else {
                showMessage(`Deleted Floor Swatch '${mat.name}'. Cleared ${modifiedSurfaceCellsCount} painted floor cells.`, 'info');
            }
        } else if (strategy === 'reassign' && replacementMat) {
            showMessage(`Deleted material '${mat.name}'. Reassigned ${modifiedVerticesCount} vertices to '${replacementMat.name}' and pruned ${prunedAutotilesCount} linked transitions.`, "success");
        } else {
            showMessage(`Deleted material '${mat.name}'. Cleared ${modifiedVerticesCount} vertices and pruned ${prunedAutotilesCount} linked transitions.`, "info");
        }
    }

    function deleteMaterial(materialId, strategy = 'clear', replacementMatId = null) {
        executeMaterialDeletion(materialId, strategy, replacementMatId);
    }

    /** Active creation mode inside `#modal-new-material` ('surface' | 'ground') */
    let newMaterialCreatorMode = 'surface';
    /** Ordered array of `{ tx, ty }` tiles selected inside `#modal-new-material` */
    let newMaterialSelectedTiles = [];
    let isDraggingNewMatPicker = false;
    let newMatDragStartCol = -1;
    let newMatDragStartRow = -1;
    let newMatHoverCol = -1;
    let newMatHoverRow = -1;

    /**
     * Switches `#modal-new-material` between `'surface'` (Floor Variation Swatch) and `'ground'` (Dual-Grid Ground).
     * @param {'surface' | 'ground'} mode
     */
    function setNewMaterialCreatorMode(mode) {
        newMaterialCreatorMode = mode === 'ground' ? 'ground' : 'surface';
        const isSurf = newMaterialCreatorMode === 'surface';

        const titleEl = document.getElementById('new-mat-modal-title');
        const btnSurf = document.getElementById('btn-new-mat-mode-surface');
        const btnGround = document.getElementById('btn-new-mat-mode-ground');
        const priGroup = document.getElementById('new-mat-priority-group');
        const surfPanel = document.getElementById('new-mat-surface-variations-panel');
        const confirmBtn = document.getElementById('btn-confirm-new-mat');
        const nameInput = document.getElementById('new-mat-name');
        const previewHelp = document.getElementById('new-mat-preview-help');

        if (titleEl) {
            titleEl.className = isSurf
                ? 'text-sm font-bold text-amber-400 flex items-center gap-2'
                : 'text-sm font-bold text-emerald-400 flex items-center gap-2';
            titleEl.innerHTML = isSurf
                ? '<i class="ph ph-squares-four text-lg"></i> Create Floor Variation Swatch'
                : '<i class="ph ph-plus-circle text-lg"></i> Create Standalone Dual-Grid Material';
        }
        if (btnSurf) {
            btnSurf.className = isSurf
                ? 'text-left p-2.5 rounded-lg border-2 border-amber-500 bg-amber-950/30 transition-all flex flex-col gap-0.5 shadow-sm'
                : 'text-left p-2.5 rounded-lg border border-slate-700 bg-slate-950 hover:border-slate-600 transition-all flex flex-col gap-0.5';
        }
        if (btnGround) {
            btnGround.className = !isSurf
                ? 'text-left p-2.5 rounded-lg border-2 border-emerald-500 bg-emerald-950/30 transition-all flex flex-col gap-0.5 shadow-sm'
                : 'text-left p-2.5 rounded-lg border border-slate-700 bg-slate-950 hover:border-slate-600 transition-all flex flex-col gap-0.5';
        }
        if (priGroup && priGroup.classList) {
            if (isSurf) priGroup.classList.add('hidden');
            else priGroup.classList.remove('hidden');
        }
        if (surfPanel && surfPanel.classList) {
            if (isSurf) surfPanel.classList.remove('hidden');
            else surfPanel.classList.add('hidden');
        }
        if (confirmBtn) {
            confirmBtn.className = isSurf
                ? 'px-4 py-1.5 bg-amber-600 hover:bg-amber-500 text-white rounded font-bold transition-colors shadow'
                : 'px-4 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded font-bold transition-colors shadow';
            confirmBtn.textContent = isSurf ? 'Create Floor Swatch' : 'Create Ground Material';
        }
        if (nameInput && (/^(Floor Swatch|Material) \d+$/.test(nameInput.value.trim()) || !nameInput.value.trim())) {
            const floorCount = (state.materials || []).filter(m => m && m.isSurface).length;
            nameInput.value = isSurf ? `Floor Swatch ${floorCount + 1}` : `Material ${(state.materials || []).length + 1}`;
        }
        if (previewHelp) {
            previewHelp.textContent = isSurf
                ? 'Paint rooms with Brush [P], Bucket [B], Rect [R], or Line [L]—randomized variations & anti-clumping apply automatically with zero wall bleed!'
                : 'Uses currently selected tile stamp as a 4-corner Dual-Grid outdoor ground material.';
        }

        renderNewMaterialPickerAndPreview();
    }

    /**
     * Renders the interactive tileset variation picker and 2x2 preview mosaic inside `#modal-new-material`.
     */
    function renderNewMaterialPickerAndPreview() {
        const activeTs = state.tilesets[state.activeTilesetIndex] || state.tilesets.find(t => !t.isCollection) || state.tilesets[0];
        const coordsSpan = document.getElementById('new-mat-tile-coords');
        const countBadge = document.getElementById('new-mat-var-count-badge');
        const previewCanvas = document.getElementById('new-mat-preview-canvas');
        const pickerCanvas = document.getElementById('new-mat-tileset-picker-canvas');

        const stamp = state.selectedStamp || { col: 0, row: 0, width: 1, height: 1 };
        if (newMaterialSelectedTiles.length === 0) {
            newMaterialSelectedTiles.push({ tx: stamp.col || 0, ty: stamp.row || 0 });
        }

        const count = newMaterialCreatorMode === 'surface' ? newMaterialSelectedTiles.length : 1;
        if (countBadge) {
            countBadge.textContent = `${count} ${count === 1 ? 'Tile' : 'Variations'}`;
        }
        if (coordsSpan) {
            const first = newMaterialSelectedTiles[0] || { tx: 0, ty: 0 };
            coordsSpan.textContent = count > 1
                ? `${count} Variations (Anchor ${first.tx}, ${first.ty}) on ${activeTs ? activeTs.name : 'Tileset'}`
                : `Tile (${first.tx}, ${first.ty}) on ${activeTs ? activeTs.name : 'Tileset'}`;
        }

        if (!activeTs || !activeTs.image) return;
        const margin = activeTs.margin || 0;
        const spacing = activeTs.spacing || 0;
        const tileSize = state.TILE_SIZE || 32;
        const step = tileSize + spacing;

        // 1. Render 32x32 Preview Mosaic
        if (previewCanvas && typeof previewCanvas.getContext === 'function') {
            const ctx = previewCanvas.getContext('2d');
            if (ctx) {
                ctx.clearRect(0, 0, 32, 32);
                ctx.imageSmoothingEnabled = false;
                if (newMaterialCreatorMode === 'surface' && newMaterialSelectedTiles.length >= 2) {
                    const tiles = newMaterialSelectedTiles;
                    const qList = [
                        { t: tiles[0], dx: 0, dy: 0 },
                        { t: tiles[1 % tiles.length], dx: 16, dy: 0 },
                        { t: tiles[2 % tiles.length], dx: 0, dy: 16 },
                        { t: tiles[tiles.length >= 4 ? 3 : 0], dx: 16, dy: 16 }
                    ];
                    qList.forEach(q => {
                        ctx.drawImage(activeTs.image, margin + q.t.tx * step, margin + q.t.ty * step, tileSize, tileSize, q.dx, q.dy, 16, 16);
                    });
                    ctx.fillStyle = 'rgba(0,0,0,0.35)';
                    ctx.fillRect(16, 0, 1, 32);
                    ctx.fillRect(0, 16, 32, 1);
                } else {
                    const t0 = newMaterialSelectedTiles[0] || { tx: stamp.col || 0, ty: stamp.row || 0 };
                    ctx.drawImage(activeTs.image, margin + t0.tx * step, margin + t0.ty * step, tileSize, tileSize, 0, 0, 32, 32);
                }
            }
        }

        // 2. Render Interactive Multi-Tile Picker Canvas
        if (pickerCanvas && typeof pickerCanvas.getContext === 'function' && newMaterialCreatorMode === 'surface' && activeTs.image.width > 0) {
            if (pickerCanvas.width !== activeTs.image.width || pickerCanvas.height !== activeTs.image.height) {
                pickerCanvas.width = activeTs.image.width;
                pickerCanvas.height = activeTs.image.height;
            }
            const pCtx = pickerCanvas.getContext('2d');
            if (pCtx) {
                pCtx.clearRect(0, 0, pickerCanvas.width, pickerCanvas.height);
                pCtx.imageSmoothingEnabled = false;
                pCtx.drawImage(activeTs.image, 0, 0);

                newMaterialSelectedTiles.forEach((t, idx) => {
                    const sx = margin + t.tx * step;
                    const sy = margin + t.ty * step;
                    pCtx.fillStyle = idx === 0 ? 'rgba(245, 158, 11, 0.36)' : 'rgba(20, 184, 166, 0.34)';
                    pCtx.fillRect(sx, sy, tileSize, tileSize);
                    pCtx.strokeStyle = idx === 0 ? '#fbbf24' : '#2dd4bf';
                    pCtx.lineWidth = 2;
                    pCtx.strokeRect(sx + 1, sy + 1, tileSize - 2, tileSize - 2);
                });

                if (isDraggingNewMatPicker && newMatDragStartCol >= 0 && newMatHoverCol >= 0) {
                    const minC = Math.max(0, Math.min(newMatDragStartCol, newMatHoverCol));
                    const maxC = Math.max(0, Math.max(newMatDragStartCol, newMatHoverCol));
                    const minR = Math.max(0, Math.min(newMatDragStartRow, newMatHoverRow));
                    const maxR = Math.max(0, Math.max(newMatDragStartRow, newMatHoverRow));
                    pCtx.fillStyle = 'rgba(245, 158, 11, 0.25)';
                    pCtx.fillRect(margin + minC * step, margin + minR * step, (maxC - minC + 1) * step - spacing, (maxR - minR + 1) * step - spacing);
                    pCtx.strokeStyle = '#f59e0b';
                    pCtx.lineWidth = 2;
                    pCtx.strokeRect(margin + minC * step, margin + minR * step, (maxC - minC + 1) * step - spacing, (maxR - minR + 1) * step - spacing);
                }
            }
        }
    }

    /**
     * Wires click-to-toggle & box-drag listeners on `#new-mat-tileset-picker-canvas` once.
     */
    function bindNewMaterialPickerCanvas() {
        const pickerCanvas = document.getElementById('new-mat-tileset-picker-canvas');
        if (!pickerCanvas || pickerCanvas._twBound) return;
        pickerCanvas._twBound = true;

        const getCoords = (e) => {
            const activeTs = state.tilesets[state.activeTilesetIndex] || state.tilesets.find(t => !t.isCollection) || state.tilesets[0];
            if (!activeTs || !activeTs.image) return { tx: -1, ty: -1 };
            const rect = pickerCanvas.getBoundingClientRect();
            const margin = activeTs.margin || 0;
            const spacing = activeTs.spacing || 0;
            const tileSize = state.TILE_SIZE || 32;
            const step = tileSize + spacing;
            const maxCols = activeTs.columns || Math.max(1, Math.floor((activeTs.image.width - 2 * margin + spacing) / step));
            const maxRows = Math.max(1, Math.floor((activeTs.image.height - 2 * margin + spacing) / step));
            const tx = Math.floor((e.clientX - rect.left - margin) / step);
            const ty = Math.floor((e.clientY - rect.top - margin) / step);
            if (tx < 0 || ty < 0 || tx >= maxCols || ty >= maxRows) return { tx: -1, ty: -1 };
            return { tx, ty };
        };

        pickerCanvas.addEventListener('mousedown', (e) => {
            const { tx, ty } = getCoords(e);
            if (tx < 0 || ty < 0) return;
            isDraggingNewMatPicker = true;
            newMatDragStartCol = tx;
            newMatDragStartRow = ty;
            newMatHoverCol = tx;
            newMatHoverRow = ty;
            renderNewMaterialPickerAndPreview();
        });

        pickerCanvas.addEventListener('mousemove', (e) => {
            if (!isDraggingNewMatPicker) return;
            const { tx, ty } = getCoords(e);
            if (tx >= 0 && ty >= 0 && (tx !== newMatHoverCol || ty !== newMatHoverRow)) {
                newMatHoverCol = tx;
                newMatHoverRow = ty;
                renderNewMaterialPickerAndPreview();
            }
        });

        pickerCanvas.addEventListener('mouseup', (e) => {
            if (!isDraggingNewMatPicker) return;
            const { tx, ty } = getCoords(e);
            const endCol = tx >= 0 ? tx : newMatHoverCol;
            const endRow = ty >= 0 ? ty : newMatHoverRow;
            const minC = Math.max(0, Math.min(newMatDragStartCol, endCol));
            const maxC = Math.max(0, Math.max(newMatDragStartCol, endCol));
            const minR = Math.max(0, Math.min(newMatDragStartRow, endRow));
            const maxR = Math.max(0, Math.max(newMatDragStartRow, endRow));

            if (minC === maxC && minR === maxR) {
                const existingIdx = newMaterialSelectedTiles.findIndex(t => t.tx === minC && t.ty === minR);
                if (existingIdx >= 0) {
                    if (newMaterialSelectedTiles.length > 1) {
                        newMaterialSelectedTiles.splice(existingIdx, 1);
                    }
                } else {
                    newMaterialSelectedTiles.push({ tx: minC, ty: minR });
                }
            } else {
                for (let r = minR; r <= maxR; r++) {
                    for (let c = minC; c <= maxC; c++) {
                        if (!newMaterialSelectedTiles.some(t => t.tx === c && t.ty === r)) {
                            newMaterialSelectedTiles.push({ tx: c, ty: r });
                        }
                    }
                }
            }

            isDraggingNewMatPicker = false;
            newMatHoverCol = -1;
            newMatHoverRow = -1;
            renderNewMaterialPickerAndPreview();
        });

        pickerCanvas.addEventListener('mouseleave', () => {
            if (isDraggingNewMatPicker) {
                isDraggingNewMatPicker = false;
                newMatHoverCol = -1;
                newMatHoverRow = -1;
                renderNewMaterialPickerAndPreview();
            }
        });
    }

    /**
     * Opens the Floor Variation Swatch & Standalone Material Creator Modal,
     * pre-populating all tiles inside the active `state.selectedStamp` selection rectangle.
     *
     * @param {'surface' | 'ground'} [defaultMode='surface']
     */
    function openNewMaterialModal(defaultMode = 'surface') {
        const modal = document.getElementById('modal-new-material');
        if (!modal) return;

        const nameInput = document.getElementById('new-mat-name');
        const priorityInput = document.getElementById('new-mat-priority');
        const colorInput = document.getElementById('new-mat-color');
        const aiSelect = document.getElementById('new-mat-ai-material');
        const presetSelect = document.getElementById('select-new-mat-weight-preset');

        const stamp = state.selectedStamp || { col: 0, row: 0, width: 1, height: 1 };
        const sw = Math.max(1, Math.min(16, stamp.width || 1));
        const sh = Math.max(1, Math.min(16, stamp.height || 1));
        newMaterialSelectedTiles = [];
        for (let dr = 0; dr < sh; dr++) {
            for (let dc = 0; dc < sw; dc++) {
                newMaterialSelectedTiles.push({ tx: (stamp.col || 0) + dc, ty: (stamp.row || 0) + dr });
            }
        }

        const modeToUse = (defaultMode === 'ground') ? 'ground' : 'surface';
        const floorCount = (state.materials || []).filter(m => m && m.isSurface).length;
        if (nameInput) {
            nameInput.value = modeToUse === 'surface'
                ? `Floor Swatch ${floorCount + 1}`
                : `Material ${(state.materials || []).length + 1}`;
        }
        if (priorityInput) priorityInput.value = (state.materials || []).length;
        if (aiSelect) aiSelect.value = '';
        if (presetSelect) presetSelect.value = 'equal';
        if (colorInput) {
            const colors = ['#d97706', '#b45309', '#22c55e', '#06b6d4', '#a855f7', '#ec4899', '#eab308', '#3b82f6'];
            colorInput.value = colors[(state.materials || []).length % colors.length];
        }

        bindNewMaterialPickerCanvas();
        setNewMaterialCreatorMode(modeToUse);
        modal.classList.remove('hidden');
    }

    /**
     * Closes the Material Creator Modal.
     */
    function closeNewMaterialModal() {
        document.getElementById('modal-new-material')?.classList.add('hidden');
    }

    /**
     * Confirms creation of either a cell-exact Floor Variation Swatch (`isSurface: true`)
     * or a Standalone Dual-Grid Ground Material.
     */
    function confirmCreateNewMaterial() {
        const nameInput = document.getElementById('new-mat-name');
        const priorityInput = document.getElementById('new-mat-priority');
        const colorInput = document.getElementById('new-mat-color');
        const aiSelect = document.getElementById('new-mat-ai-material');
        const presetSelect = document.getElementById('select-new-mat-weight-preset');

        const isSurf = newMaterialCreatorMode !== 'ground';
        const floorCount = (state.materials || []).filter(m => m && m.isSurface).length;
        const defaultName = isSurf ? `Floor Swatch ${floorCount + 1}` : `Material ${(state.materials || []).length + 1}`;
        const name = (nameInput ? nameInput.value : '').trim() || defaultName;
        const priority = parseInt(priorityInput ? priorityInput.value : '0', 10) || 0;
        const color = (colorInput ? colorInput.value : '') || (isSurf ? '#d97706' : '#22c55e');
        const explicitAi = aiSelect ? (aiSelect.value || '') : '';
        const weightPreset = presetSelect ? (presetSelect.value || 'equal') : 'equal';

        // Capture pre-mutation snapshot for lossless 1-step Undo
        if (window.TileWeaver.history && window.TileWeaver.history.pushHistoryState) {
            window.TileWeaver.history.pushHistoryState();
        }

        const activeTs = state.tilesets[state.activeTilesetIndex] || state.tilesets.find(t => !t.isCollection) || state.tilesets[0];
        const tsId = activeTs ? activeTs.id : 'ts_1';
        const stamp = state.selectedStamp || { col: 0, row: 0, width: 1, height: 1 };

        if (isSurf) {
            // Build multi-tile variation list from picker (or directly from `state.selectedStamp` if invoked headless!)
            let picked = newMaterialSelectedTiles.length > 0 ? newMaterialSelectedTiles.slice() : [];
            if (picked.length === 0) {
                const sw = Math.max(1, Math.min(16, stamp.width || 1));
                const sh = Math.max(1, Math.min(16, stamp.height || 1));
                for (let dr = 0; dr < sh; dr++) {
                    for (let dc = 0; dc < sw; dc++) {
                        picked.push({ tx: (stamp.col || 0) + dc, ty: (stamp.row || 0) + dr });
                    }
                }
            }

            const total = picked.length;
            const rawVariations = picked.map((pt, idx) => {
                let rate = 100;
                if (total > 1) {
                    if (weightPreset === 'anchor') {
                        const decShare = parseFloat((30 / (total - 1)).toFixed(2));
                        rate = idx === 0 ? Math.max(0, 100 - decShare * (total - 1)) : decShare;
                    } else {
                        const eqShare = parseFloat((100 / total).toFixed(2));
                        rate = idx === 0 ? Math.max(0, 100 - eqShare * (total - 1)) : eqShare;
                    }
                }
                return {
                    tx: pt.tx,
                    ty: pt.ty,
                    rate,
                    weight: rate,
                    locked: false,
                    isBase: idx === 0,
                    phaseGroup: 'A'
                };
            });

            const normFn = window.TileWeaver.stateModule && window.TileWeaver.stateModule.normalizeSurfaceVariations;
            const variations = typeof normFn === 'function' ? normFn(rawVariations, picked[0]) : rawVariations;
            const matKey = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'floor';

            const newFloorMat = {
                id: 'mat_' + matKey + '_' + Date.now(),
                name,
                color,
                priority,
                vertexVal: state.materials.length,
                tilesetId: tsId,
                tx: variations[0].tx,
                ty: variations[0].ty,
                isSurface: true,
                isStandalone: false,
                isCliff: false,
                isWall: false,
                isWallpaper: false,
                type: 'surface',
                tags: ['floor'],
                autotileIds: [],
                distributionMode: 'uniform',
                patternMode: 'free',
                avoidAdjacentDuplicates: true,
                allowFlipH: false,
                allowFlipV: false,
                allowRotate90: false,
                variations,
                aiMaterial: explicitAi
            };

            state.materials.push(newFloorMat);
            newMaterialSelectedTiles = [];
            state.structureRevision = (state.structureRevision || 0) + 1;
            syncMaterialAnchorTileAiProperty(newFloorMat);
            if (explicitAi && window.TileWeaver.dom && typeof window.TileWeaver.dom.autoDetectEcologicalProfile === 'function') {
                window.TileWeaver.dom.autoDetectEcologicalProfile();
            }
            closeNewMaterialModal();
            renderTerrainSwatchesUI();
            renderSwatchRibbonHUD();
            selectMaterialSwatch(newFloorMat.id);
            showMessage(`Created Floor Swatch '${name}' with ${variations.length} variation${variations.length === 1 ? '' : 's'}!`, 'success');
            return;
        }

        const tx = stamp.col || 0;
        const ty = stamp.row || 0;
        const aiMaterial = explicitAi || inferDefaultAiMaterial(name, false, false);
        const matKey = name.toLowerCase().replace(/\s+/g, '_');
        const nextVertexVal = state.materials.length;

        const autoAT = {
            id: 'at_standalone_' + Date.now(),
            name: `${name} (Standalone)`,
            mode: 'dualgrid',
            tilesetId: tsId,
            mat1Name: name,
            mat2Name: name,
            mapping: {
                grid_0: { tx, ty },
                grid_15: { tx, ty }
            }
        };
        state.autotiles.push(autoAT);

        const newMat = {
            id: 'mat_' + matKey + '_' + Date.now(),
            name: name,
            color: color,
            priority: priority,
            vertexVal: nextVertexVal,
            tilesetId: tsId,
            tx: tx,
            ty: ty,
            aiMaterial: aiMaterial,
            isStandalone: true,
            autotileIds: [autoAT.id]
        };

        state.materials.push(newMat);
        newMaterialSelectedTiles = [];
        state.structureRevision = (state.structureRevision || 0) + 1;
        syncMaterialAnchorTileAiProperty(newMat);
        if (explicitAi && window.TileWeaver.dom && typeof window.TileWeaver.dom.autoDetectEcologicalProfile === 'function') {
            window.TileWeaver.dom.autoDetectEcologicalProfile();
        }
        closeNewMaterialModal();
        renderTerrainSwatchesUI();
        renderSwatchRibbonHUD();
        selectMaterialSwatch(newMat.id);

        showMessage(`Created standalone terrain material '${name}'!`, "success");
    }

    /**
     * Opens the Global Material Swap / Replace Modal.
     */
    function openSwapMaterialModal(initialSourceMatId) {
        closeSwatchContextMenu();
        const modal = document.getElementById('modal-swap-material');
        if (!modal || !state.materials || state.materials.length < 2) {
            showMessage("Need at least 2 materials registered to perform a swap.", "warning");
            return;
        }

        const srcSelect = document.getElementById('swap-source-mat-select');
        const tgtSelect = document.getElementById('swap-target-mat-select');

        if (srcSelect && tgtSelect) {
            srcSelect.innerHTML = '';
            tgtSelect.innerHTML = '';

            state.materials.forEach(m => {
                const opt1 = document.createElement('option');
                opt1.value = m.id;
                opt1.textContent = `${m.name} (Priority ${m.priority || 0})`;
                srcSelect.appendChild(opt1);

                const opt2 = document.createElement('option');
                opt2.value = m.id;
                opt2.textContent = `${m.name} (Priority ${m.priority || 0})`;
                tgtSelect.appendChild(opt2);
            });

            if (initialSourceMatId && state.materials.some(m => m.id === initialSourceMatId)) {
                srcSelect.value = initialSourceMatId;
            }

            const diffMat = state.materials.find(m => m.id !== srcSelect.value);
            if (diffMat) tgtSelect.value = diffMat.id;
        }

        modal.classList.remove('hidden');
    }

    /**
     * Closes the Global Material Swap Modal.
     */
    function closeSwapMaterialModal() {
        document.getElementById('modal-swap-material')?.classList.add('hidden');
    }

    /**
     * Confirms and performs global material replacement across layers & autotile definitions.
     */
    function confirmPerformMaterialSwap() {
        const srcSelect = document.getElementById('swap-source-mat-select');
        const tgtSelect = document.getElementById('swap-target-mat-select');
        const scopeSelect = document.getElementById('swap-scope-select');
        const updateAutotilesChk = document.getElementById('swap-update-autotiles');

        const srcId = srcSelect ? srcSelect.value : null;
        const tgtId = tgtSelect ? tgtSelect.value : null;
        const scope = scopeSelect ? scopeSelect.value : 'active_layer';
        const updateAutotiles = updateAutotilesChk ? updateAutotilesChk.checked : true;

        if (!srcId || !tgtId || srcId === tgtId) {
            showMessage("Please select two different materials to swap.", "warning");
            return;
        }

        const srcMat = state.materials.find(m => m.id === srcId);
        const tgtMat = state.materials.find(m => m.id === tgtId);
        if (!srcMat || !tgtMat) return;

        if (Boolean(srcMat.isWallpaper) !== Boolean(tgtMat.isWallpaper)) {
            showMessage("Wallpaper Facade materials can only be swapped with another Wallpaper Facade material.", "warning");
            return;
        }
        if (Boolean(srcMat.isSurface) !== Boolean(tgtMat.isSurface)) {
            showMessage("Floor / Surface Swatches can only be swapped with another Floor / Surface Swatch.", "warning");
            return;
        }

        if (window.TileWeaver.history && window.TileWeaver.history.pushHistoryState) {
            window.TileWeaver.history.pushHistoryState();
        }

        const srcVal = srcMat.vertexVal;
        const tgtVal = tgtMat.vertexVal;
        let replaceCount = 0;

        const layersToUpdate = scope === 'all_layers' ? state.mapLayers : [state.mapLayers[state.activeLayerIndex]];
        if (srcMat.isSurface && tgtMat.isSurface) {
            const surfEng = window.TileWeaver.surfaceVariationEngine;
            state.surfaceStrokeSalt = ((state.surfaceStrokeSalt || 0) + 1) >>> 0;
            const nextSalt = state.surfaceStrokeSalt;
            layersToUpdate.forEach(layer => {
                if (!layer || layer.type === 'objectgroup' || !Array.isArray(layer.data)) return;
                const hits = [];
                for (let r = 0; r < layer.data.length; r++) {
                    const rowArr = layer.data[r];
                    if (!Array.isArray(rowArr)) continue;
                    for (let c = 0; c < rowArr.length; c++) {
                        if (rowArr[c] && rowArr[c].surfaceMaterialId === srcMat.id) {
                            hits.push(c, r);
                        }
                    }
                }
                for (let i = 0; i < hits.length; i += 2) {
                    const c = hits[i], r = hits[i + 1];
                    layer.data[r][c] = Object.assign({}, layer.data[r][c], { tx: -9999, ty: -9999 });
                }
                for (let i = 0; i < hits.length; i += 2) {
                    const c = hits[i], r = hits[i + 1];
                    layer.data[r][c] = (surfEng && typeof surfEng.buildSurfaceCellForLayer === 'function')
                        ? surfEng.buildSurfaceCellForLayer(layer, c, r, tgtMat, nextSalt)
                        : { tx: tgtMat.tx || 0, ty: tgtMat.ty || 0, tilesetId: tgtMat.tilesetId, surfaceMaterialId: tgtMat.id };
                    replaceCount++;
                }
            });
        } else if (srcMat.isWallpaper && tgtMat.isWallpaper) {
            const srcAtIdSet = new Set(Array.isArray(srcMat.autotileIds) ? srcMat.autotileIds : []);
            const tgtWpAtId = (Array.isArray(tgtMat.autotileIds) && tgtMat.autotileIds[0]) || '';
            if (srcAtIdSet.size > 0 && tgtWpAtId) {
                layersToUpdate.forEach(layer => {
                    if (!layer || layer.type === 'objectgroup') return;
                    let layerMutated = false;
                    if (Array.isArray(layer.wallpapers)) {
                        for (let i = 0; i < layer.wallpapers.length; i++) {
                            const wp = layer.wallpapers[i];
                            if (wp && srcAtIdSet.has(wp.autotileId)) {
                                wp.autotileId = tgtWpAtId;
                                replaceCount++;
                                layerMutated = true;
                            }
                        }
                    }
                    if (Array.isArray(layer.wallPortals)) {
                        for (let i = 0; i < layer.wallPortals.length; i++) {
                            const pt = layer.wallPortals[i];
                            if (pt && srcAtIdSet.has(pt.autotileId)) {
                                pt.autotileId = tgtWpAtId;
                                layerMutated = true;
                            }
                        }
                    }
                    if (layerMutated && window.TileWeaver.wallpaperFacade && typeof window.TileWeaver.wallpaperFacade.refreshLayerWallpaperCells === 'function') {
                        const lIdx = Array.isArray(state.mapLayers) ? state.mapLayers.indexOf(layer) : -1;
                        window.TileWeaver.wallpaperFacade.refreshLayerWallpaperCells(layer, lIdx);
                    }
                });
                state.wallpapersRevision = (state.wallpapersRevision || 0) + 1;
            }
        } else {
            layersToUpdate.forEach(layer => {
                if (layer && layer.terrainVertices && Array.isArray(layer.terrainVertices)) {
                    for (let r = 0; r < layer.terrainVertices.length; r++) {
                        const row = layer.terrainVertices[r];
                        if (!row || !Array.isArray(row)) continue;
                        for (let c = 0; c < row.length; c++) {
                            if (row[c] === srcVal) {
                                row[c] = tgtVal;
                                replaceCount++;
                            }
                        }
                    }
                }
            });

            if (updateAutotiles && state.autotiles) {
                const srcNameLower = srcMat.name.toLowerCase();
                state.autotiles.forEach(at => {
                    if (!at || at.isWallpaper || at.mode === 'wallpaper') return;
                    if (at.mat1Name && at.mat1Name.toLowerCase() === srcNameLower) {
                        at.mat1Name = tgtMat.name;
                    }
                    if (at.mat2Name && at.mat2Name.toLowerCase() === srcNameLower) {
                        at.mat2Name = tgtMat.name;
                    }
                });
                syncMaterialsFromAutotiles();
            }
        }

        if (state.activeSurfaceMaterialId === srcId) {
            state.activeSurfaceMaterialId = tgtMat.isSurface ? tgtMat.id : null;
        }
        if (window.TileWeaver.viewport && typeof window.TileWeaver.viewport.updateContextualHUD === 'function') {
            window.TileWeaver.viewport.updateContextualHUD(state.currentTool);
        }

        state.terrainVerticesRevision = (state.terrainVerticesRevision || 0) + 1;
        state.structureRevision = (state.structureRevision || 0) + 1;
        state.highGrassRevision = (state.highGrassRevision || 0) + 1;

        closeSwapMaterialModal();
        renderTerrainSwatchesUI();
        renderSwatchRibbonHUD();

        if (window.TileWeaver.rendering) {
            if (typeof window.TileWeaver.rendering.markAllChunksDirty === 'function') {
                window.TileWeaver.rendering.markAllChunksDirty();
            }
            if (typeof window.TileWeaver.rendering.drawMap === 'function') {
                window.TileWeaver.rendering.drawMap();
            }
        }

        const unitLabel = srcMat.isSurface
            ? `floor cell${replaceCount === 1 ? '' : 's'}`
            : (srcMat.isWallpaper
                ? `wall column${replaceCount === 1 ? '' : 's'}`
                : `${replaceCount === 1 ? 'vertex' : 'vertices'}`);
        showMessage(`Swapped '${srcMat.name}' with '${tgtMat.name}' across ${replaceCount} ${unitLabel}!`, "success");
    }

    /**
     * Initializes UI event listeners for sidebar tabs, search input, density toggles, drawer, context menus, and modals.
     */
    function initTerrainSwatchesUI() {
        document.getElementById('tab-sidebar-tileset')?.addEventListener('click', () => setSidebarTab('tileset'));
        document.getElementById('tab-sidebar-terrain')?.addEventListener('click', () => setSidebarTab('swatches'));
        document.getElementById('btn-swatch-add-terrain')?.addEventListener('click', () => {
            window.TileWeaver.autotileWizard.openTerrainWizard();
        });

        // Search Input Listeners (debounced via rAF in live browsers; synchronous in headless Node tests)
        const searchInput = document.getElementById('input-swatch-search');
        const clearSearchBtn = document.getElementById('btn-clear-swatch-search');
        let swatchSearchRaf = 0;

        if (searchInput) {
            searchInput.addEventListener('input', (e) => {
                state.swatchSearchQuery = e.target.value;
                if (typeof requestAnimationFrame === 'function') {
                    if (swatchSearchRaf) cancelAnimationFrame(swatchSearchRaf);
                    swatchSearchRaf = requestAnimationFrame(() => {
                        swatchSearchRaf = 0;
                        renderTerrainSwatchesUI();
                    });
                } else {
                    renderTerrainSwatchesUI();
                }
            });
            searchInput.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') {
                    if (swatchSearchRaf && typeof cancelAnimationFrame === 'function') {
                        cancelAnimationFrame(swatchSearchRaf);
                        swatchSearchRaf = 0;
                    }
                    searchInput.value = '';
                    state.swatchSearchQuery = '';
                    searchInput.blur();
                    renderTerrainSwatchesUI();
                }
            });
        }

        if (clearSearchBtn) {
            clearSearchBtn.addEventListener('click', () => {
                if (searchInput) {
                    searchInput.value = '';
                    searchInput.focus();
                }
                state.swatchSearchQuery = '';
                renderTerrainSwatchesUI();
            });
        }

        // 3-Way Density Toggle Buttons
        document.getElementById('btn-swatch-density-rich')?.addEventListener('click', () => setSwatchDensityMode('rich'));
        document.getElementById('btn-swatch-density-compact')?.addEventListener('click', () => setSwatchDensityMode('compact'));
        document.getElementById('btn-swatch-density-chips')?.addEventListener('click', () => setSwatchDensityMode('chips'));

        // Quick Properties Drawer Listeners
        document.getElementById('btn-close-quick-drawer')?.addEventListener('click', closeQuickPropertiesDrawer);
        document.getElementById('btn-quick-save-props')?.addEventListener('click', saveQuickProperties);
        document.getElementById('btn-quick-open-advanced-props')?.addEventListener('click', () => {
            const matId = activeQuickDrawerMaterialId;
            closeQuickPropertiesDrawer();
            if (matId && window.TileWeaver.materialProperties) {
                window.TileWeaver.materialProperties.openMaterialPropertiesModal(matId);
            }
        });

        // Global Shortcut: '/' to focus material search
        window.addEventListener('keydown', (e) => {
            if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
                e.preventDefault();
                if (state.activeSidebarTab !== 'swatches') {
                    setSidebarTab('swatches');
                }
                searchInput?.focus();
                searchInput?.select();
            }
        });

        // Context Menu Item Click Listeners
        document.getElementById('btn-ctx-edit-wizard')?.addEventListener('click', () => {
            const matId = activeContextMenuMaterialId;
            closeSwatchContextMenu();
            if (matId && window.TileWeaver.autotileWizard) {
                window.TileWeaver.autotileWizard.openTerrainWizardForMaterial(matId);
            }
        });

        document.getElementById('btn-ctx-props')?.addEventListener('click', () => {
            const matId = activeContextMenuMaterialId;
            closeSwatchContextMenu();
            if (matId) {
                const mat = getMaterialById(matId);
                if (mat && mat.isSurface && window.TileWeaver.materialProperties && typeof window.TileWeaver.materialProperties.openMaterialPropertiesModal === 'function') {
                    window.TileWeaver.materialProperties.openMaterialPropertiesModal(matId);
                } else {
                    openQuickPropertiesDrawer(matId);
                }
            }
        });

        document.getElementById('btn-ctx-swap')?.addEventListener('click', () => {
            const matId = activeContextMenuMaterialId;
            closeSwatchContextMenu();
            if (matId) openSwapMaterialModal(matId);
        });

        document.getElementById('btn-ctx-duplicate')?.addEventListener('click', () => {
            const matId = activeContextMenuMaterialId;
            closeSwatchContextMenu();
            if (matId) duplicateMaterial(matId);
        });

        document.getElementById('btn-ctx-pin-ribbon')?.addEventListener('click', () => {
            const matId = activeContextMenuMaterialId;
            closeSwatchContextMenu();
            if (matId) togglePinMaterial(matId);
        });

        document.getElementById('btn-ctx-delete')?.addEventListener('click', () => {
            const matId = activeContextMenuMaterialId;
            closeSwatchContextMenu();
            if (matId) openSafeDeleteMaterialModal(matId);
        });

        // Global dismiss on click outside context menu
        window.addEventListener('click', (e) => {
            const menu = document.getElementById('swatch-context-menu');
            if (menu && !menu.classList.contains('hidden')) {
                if (!menu.contains(e.target)) {
                    closeSwatchContextMenu();
                }
            }
        });

        // New Material Button & Modal Listeners
        document.getElementById('btn-swatch-add-material')?.addEventListener('click', () => openNewMaterialModal('surface'));
        document.getElementById('btn-new-mat-mode-surface')?.addEventListener('click', () => setNewMaterialCreatorMode('surface'));
        document.getElementById('btn-new-mat-mode-ground')?.addEventListener('click', () => setNewMaterialCreatorMode('ground'));
        document.getElementById('btn-close-new-mat')?.addEventListener('click', closeNewMaterialModal);
        document.getElementById('btn-cancel-new-mat')?.addEventListener('click', closeNewMaterialModal);
        document.getElementById('btn-confirm-new-mat')?.addEventListener('click', confirmCreateNewMaterial);

        // Global Swap Material Modal Listeners
        document.getElementById('btn-close-swap-mat')?.addEventListener('click', closeSwapMaterialModal);
        document.getElementById('btn-cancel-swap-mat')?.addEventListener('click', closeSwapMaterialModal);
        document.getElementById('btn-confirm-swap-mat')?.addEventListener('click', confirmPerformMaterialSwap);

        // Safe Material Deletion Modal Listeners
        document.getElementById('btn-close-safe-delete-mat')?.addEventListener('click', closeSafeDeleteModal);
        document.getElementById('btn-cancel-safe-delete-mat')?.addEventListener('click', closeSafeDeleteModal);
        document.getElementById('btn-confirm-safe-delete-mat')?.addEventListener('click', confirmExecuteSafeDelete);
        document.getElementById('radio-delete-strategy-reassign')?.addEventListener('change', updateSafeDeleteStrategyUI);
        document.getElementById('radio-delete-strategy-clear')?.addEventListener('change', updateSafeDeleteStrategyUI);

        // Category Filter Buttons
        document.getElementById('btn-swatch-filter-all')?.addEventListener('click', () => setMaterialCategoryFilter('all'));
        document.getElementById('btn-swatch-filter-ground')?.addEventListener('click', () => setMaterialCategoryFilter('ground'));
        document.getElementById('btn-swatch-filter-floor')?.addEventListener('click', () => setMaterialCategoryFilter('floor'));
        document.getElementById('btn-swatch-filter-cliff')?.addEventListener('click', () => setMaterialCategoryFilter('cliff'));
        document.getElementById('btn-swatch-filter-wall')?.addEventListener('click', () => setMaterialCategoryFilter('wall'));

        syncMaterialsFromAutotiles();
        renderTerrainSwatchesUI();
        renderSwatchRibbonHUD();
    }

    /** Helper: Resolves material object by its string ID */
    function getMaterialById(id) {
        if (!state.materials) return null;
        return state.materials.find(m => m.id === id) || null;
    }

    /** Helper: Resolves material object by its vertex integer value */
    function getMaterialByVertexValue(val) {
        if (!state.materials) return null;
        return state.materials.find(m => m.vertexVal === val) || state.materials[0] || null;
    }

    // Expose terrainSwatches subsystem on window.TileWeaver namespace
    window.TileWeaver.terrainSwatches = {
        initTerrainSwatchesUI,
        syncMaterialsFromAutotiles,
        inferDefaultAiMaterial,
        syncMaterialAnchorTileAiProperty,
        ensureAlphaGroundEcologicalSwatches,
        renderTerrainSwatchesUI,
        renderMaterialSwatches: renderTerrainSwatchesUI,
        renderSwatchRibbonHUD,
        selectRibbonSlot,
        togglePinMaterial,
        setRibbonDrawingFade,
        getRibbonSlots,
        renderCompositeThumbnail,
        calculateMapTransitionFrequencies,
        getDominantTransitionPartner,
        selectMaterialSwatch,
        setMaterialCategoryFilter,
        setSwatchDensityMode,
        reorderMaterialPriority,
        openQuickPropertiesDrawer,
        closeQuickPropertiesDrawer,
        saveQuickProperties,
        setSidebarTab,
        switchSidebarTab: setSidebarTab,
        getMaterialById,
        getMaterialByVertexValue,
        openNewMaterialModal,
        setNewMaterialCreatorMode,
        confirmCreateNewMaterial,
        openSwapMaterialModal,
        confirmPerformMaterialSwap,
        duplicateMaterial,
        deleteMaterial,
        openSafeDeleteMaterialModal,
        closeSafeDeleteModal,
        executeMaterialDeletion,
        openSwatchContextMenu,
        closeSwatchContextMenu
    };
})();
