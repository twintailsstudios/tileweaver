/**
 * @fileoverview TileWeaver - Live Contextual Tile & Object Properties Right Side Panel Module
 * @subsystem Modals, Wizards & Material Studio / Live Properties Inspector
 * @archetype Polymorphic-InspectorController
 * @tickBudget <= 0.2ms off-tick DOM & 64x64 preview canvas updates per inspection event
 * @spatialAOI Active selected Grid Tile, Collection Template, or Object Group entity
 * @databaseResilience N/A (Client-side browser & headless Node editor state)
 * @memoryGC Frozen `COLLECTION_META_KEYS` and `TILE_KNOWN_KEYS` Sets eliminate per-inspection allocations
 * @authors TastyTails & TileWeaver Engineering
 * @frameBudget Off-tick DOM & Canvas updates (< 0.2ms per inspection event)
 * @coordinateSpace ScreenPX -> GridCell(col, row) -> SourcePixel(srcX, srcY) -> MiniPreview(64x64px)
 * @stateInvariants Single-source-of-truth in window.TileWeaver.state; synchronous object & tileset properties sync (including ecological aiMaterial)
 * @historyTracked UI state changes integrated with history snapshots; non-destructive custom properties CRUD
 * @exportCompatibility Native JSON v3.3 specification, Tiled TMJ 1.10+ typed property arrays, and NPC_Alpha WorldMap.fromTiledJSON
 * ---------------------------------------------------------------------------------------------------------------
 * Provides a live, real-time, non-modal inspector side panel for tile & object attributes:
 * 1. Live 64x64 pixel-art tile preview (`#live-prop-preview-canvas`).
 * 2. Tile naming & terrain category dropdown.
 * 3. Interactive Collision Passability Pill Buttons (Passable, Solid, Overhang).
 * 4. Speed multiplier & gameplay flags (isLadder, isDamage, isBush).
 * 5. Dynamic Custom Key-Value Attributes Table with live CRUD & TMJ schema sync.
 * 6. Collapsible right sidebar drawer navigation with responsive canvas resize triggers.
 */

(function() {
    'use strict';

    window.TileWeaver = window.TileWeaver || {};

    const { state } = window.TileWeaver.stateModule;
    const { showMessage } = window.TileWeaver.toast;
    const { drawTileset, drawMap } = window.TileWeaver.rendering;

    let activePropCol = 0;
    let activePropRow = 0;
    let activeImageIndex = 0;
    let lastInspectedObjectId = null;
    let lastPropHistoryKey = null;
    let lastPropHistoryTime = 0;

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

    function recordCoalescedPropertyHistory(refKey) {
        if (!window.TileWeaver.history || typeof window.TileWeaver.history.pushHistoryState !== 'function') return;
        const now = Date.now();
        if (refKey !== lastPropHistoryKey || (now - lastPropHistoryTime) > 1200) {
            window.TileWeaver.history.pushHistoryState();
            lastPropHistoryKey = refKey;
            lastPropHistoryTime = now;
        }
    }

    /**
     * Static Set of reserved collection item metadata keys excluded from custom attributes table.
     * Frozen to eliminate per-call heap micro-allocations.
     * @constant {Readonly<Set<string>>}
     */
    const COLLECTION_META_KEYS = Object.freeze(new Set([
        'imageId', 'name', 'anchor', '__imageData', 'filename', 'imagePath', 'type', 'class', 'aiMaterial', 'isBush', 'bushDepthPx', 'custom'
    ]));

    /**
     * Static Set of reserved standard grid tile properties excluded from custom attributes table.
     * Frozen to eliminate per-call heap micro-allocations.
     * @constant {Readonly<Set<string>>}
     */
    const TILE_KNOWN_KEYS = Object.freeze(new Set([
        'name', 'terrainType', 'passable', 'speedMult', 'isLadder', 'isDamage', 'isBush', 'bushDepthPx', '_bushExplicitlySet', 'aiMaterial', 'custom'
    ]));

    /**
     * Computes approved default wading depth (`37.5%` of sprite/tile height: `12px` @ `32px`, `6px` @ `16px`).
     * @param {number} [targetH=32]
     * @returns {number}
     */
    function computeDefaultBushDepthForHeight(targetH = 32) {
        if (window.TileWeaver.highGrassEngine && typeof window.TileWeaver.highGrassEngine.computeDefaultBushDepthPx === 'function') {
            return window.TileWeaver.highGrassEngine.computeDefaultBushDepthPx(targetH);
        }
        return Math.max(1, Math.min(63, Math.round((Number(targetH) || 32) * 0.375)));
    }

    /**
     * Returns a fresh default tile properties object.
     * @returns {{name: string, terrainType: string, passable: string, speedMult: number, isLadder: boolean, isDamage: boolean, isBush: boolean, aiMaterial: string, custom: Object}}
     */
    function getDefaultTileProperties() {
        return {
            name: '',
            terrainType: 'Meadow',
            passable: 'passable',
            speedMult: 1.0,
            isLadder: false,
            isDamage: false,
            isBush: false,
            aiMaterial: '',
            custom: {}
        };
    }

    /**
     * Returns active tile, collection image, or Object Group object property reference.
     * Resolves the polymorphic target (Placed Scene Object -> Collection Item Template -> Grid Tile).
     * 
     * @param {{ hydrateLegacy?: boolean }} [options] - When `hydrateLegacy` is false (during save), skips re-copying backing flat/TMJ properties into an already-initialized `custom` dictionary so deleted or renamed keys are never resurrected.
     * @returns {Object|null} Property reference descriptor or null if no target is active
     */
    function getActivePropRef(options = {}) {
        const hydrateLegacy = options.hydrateLegacy !== false;
        const activeLayer = state.mapLayers[state.activeLayerIndex];

        if (state.selectedObjectId && state.selectedObjectId !== lastInspectedObjectId) {
            lastInspectedObjectId = state.selectedObjectId;
            state.inspectorTargetMode = 'object';
        } else if (!state.selectedObjectId) {
            lastInspectedObjectId = null;
        }
        
        // 1. Placed Scene Object Target (unless user explicitly clicked a palette tile to inspect)
        if (state.inspectorTargetMode !== 'tile' && activeLayer && activeLayer.type === 'objectgroup' && state.selectedObjectId && activeLayer.objects && activeLayer.objects.length > 0) {
            const obj = activeLayer.objects.find(o => o.id === state.selectedObjectId);
            if (obj) {
                const hadObjCustom = Boolean(obj.custom && typeof obj.custom === 'object');
                if (!hadObjCustom) obj.custom = {};
                if ((hydrateLegacy || !hadObjCustom) && Array.isArray(obj.properties)) {
                    obj.properties.forEach(p => {
                        if (p && p.name && obj.custom[p.name] === undefined) {
                            obj.custom[p.name] = p.value;
                        }
                    });
                }
                const objH = obj.height || state.TILE_SIZE || 32;
                const hge = window.TileWeaver.highGrassEngine;
                const resolvedObjGrass = (hge && typeof hge.resolveObjectHighGrassConfig === 'function')
                    ? hge.resolveObjectHighGrassConfig(obj, state.tilesets, objH)
                    : {
                        isBush: Boolean(obj.isBush === true || obj.custom.isBush === true),
                        bushDepthPx: obj.bushDepthPx || obj.custom.bushDepthPx || computeDefaultBushDepthForHeight(objH)
                    };
                return {
                    isObject: true,
                    isPlacedObject: true,
                    obj: obj,
                    targetHeight: objH,
                    props: {
                        name: obj.name || '',
                        type: obj.type || obj.class || '',
                        aiMaterial: obj.aiMaterial || obj.custom.aiMaterial || '',
                        isBush: resolvedObjGrass.isBush,
                        bushDepthPx: resolvedObjGrass.isBush ? resolvedObjGrass.bushDepthPx : (obj.custom.bushDepthPx || computeDefaultBushDepthForHeight(objH)),
                        custom: obj.custom
                    },
                    key: 'obj_' + obj.id
                };
            }
        }

        const ts = state.tilesets[state.activeTilesetIndex];
        if (!ts) return null;

        // 2. Collection Tileset Item Template Target
        if (ts.isCollection && ts.images && ts.images.length > 0) {
            // WHY (RT-02): Distinguish explicit `ts.activeImageId === null` (disarmed Collection Dock -> clean Neutral Empty State)
            // from `ts.activeImageId === undefined` (legacy/headless unit-test literal in `test_tile_properties.js` TEST 4).
            if (ts.activeImageId === null) {
                return null;
            }
            let imgObj = null;
            if (ts.activeImageId !== undefined && ts.activeImageId !== '') {
                const targetIdStr = String(ts.activeImageId);
                const matchedIdx = ts.images.findIndex(im => im && (im.id === ts.activeImageId || String(im.id) === targetIdStr));
                if (matchedIdx < 0) return null;
                activeImageIndex = matchedIdx;
                imgObj = ts.images[matchedIdx];
            } else {
                imgObj = ts.images[activeImageIndex] || ts.images[0];
            }
            if (!imgObj) return null;

            if (!imgObj.tileProperties) imgObj.tileProperties = {};
            const p = imgObj.tileProperties;
            const hadCustomDict = Boolean(p.custom && typeof p.custom === 'object');
            if (!hadCustomDict) p.custom = {};

            if (hydrateLegacy || !hadCustomDict) {
                const fallbackTsProps = (ts.tileProperties && ts.tileProperties[imgObj.id] && typeof ts.tileProperties[imgObj.id] === 'object' && ts.tileProperties[imgObj.id] !== p)
                    ? ts.tileProperties[imgObj.id]
                    : null;
                if (fallbackTsProps) {
                    if (fallbackTsProps.custom && typeof fallbackTsProps.custom === 'object') {
                        Object.keys(fallbackTsProps.custom).forEach(k => {
                            if (!COLLECTION_META_KEYS.has(k) && fallbackTsProps.custom[k] !== undefined && p.custom[k] === undefined) {
                                p.custom[k] = fallbackTsProps.custom[k];
                            }
                        });
                    }
                    Object.keys(fallbackTsProps).forEach(k => {
                        if (!COLLECTION_META_KEYS.has(k) && fallbackTsProps[k] !== undefined && p.custom[k] === undefined) {
                            p.custom[k] = fallbackTsProps[k];
                        }
                    });
                }
                // OPTIMIZATION: Use frozen COLLECTION_META_KEYS constant instead of allocating a Set per call
                Object.keys(p).forEach(k => {
                    if (!COLLECTION_META_KEYS.has(k) && p[k] !== undefined && p.custom[k] === undefined) {
                        p.custom[k] = p[k];
                    }
                });
            }

            const imgH = imgObj.height || state.TILE_SIZE || 32;
            const tplIsBush = Boolean(imgObj.isBush === true || p.isBush === true || p.custom.isBush === true);
            const tplDepthPx = imgObj.bushDepthPx || p.bushDepthPx || p.custom.bushDepthPx || computeDefaultBushDepthForHeight(imgH);
            return {
                isCollection: true,
                isObjectTemplate: true,
                imgObj: imgObj,
                targetHeight: imgH,
                props: {
                    name: imgObj.name || p.name || '',
                    type: imgObj.type || p.type || p.class || '',
                    anchor: imgObj.anchor || 'bottom-center',
                    aiMaterial: imgObj.aiMaterial || p.aiMaterial || p.custom.aiMaterial || '',
                    isBush: tplIsBush,
                    bushDepthPx: tplDepthPx,
                    custom: p.custom
                },
                key: imgObj.id
            };
        } else if (ts.image) {
            // 3. Standard Grid Tileset Tile Target
            if (!ts.tileProperties) ts.tileProperties = {};
            const rawKey = `${activePropCol}_${activePropRow}`;
            const tileKey = `tile_${activePropCol}_${activePropRow}`;

            let p = ts.tileProperties[rawKey] || ts.tileProperties[tileKey];
            if (!p) {
                p = getDefaultTileProperties();
            }

            const hadCustomDict = Boolean(p.custom && typeof p.custom === 'object');
            if (!hadCustomDict) p.custom = {};
            if (p.aiMaterial === undefined) {
                p.aiMaterial = (p.custom && typeof p.custom.aiMaterial === 'string') ? p.custom.aiMaterial : '';
            }

            if (hydrateLegacy || !hadCustomDict) {
                // OPTIMIZATION: Use frozen TILE_KNOWN_KEYS constant instead of allocating a Set per call
                Object.keys(p).forEach(k => {
                    if (!TILE_KNOWN_KEYS.has(k) && p[k] !== undefined && p.custom[k] === undefined) {
                        p.custom[k] = p[k];
                    }
                });
            }

            // INVARIANT: Maintain both rawKey and tileKey formats for universal format interoperability
            ts.tileProperties[rawKey] = p;
            ts.tileProperties[tileKey] = p;

            return {
                isCollection: false,
                col: activePropCol,
                row: activePropRow,
                targetHeight: ts.tileheight || state.TILE_SIZE || 32,
                props: p,
                key: rawKey,
                tileKey: tileKey
            };
        }
        return null;
    }

    /**
     * Toggles right inspector panel collapse state.
     * Updates DOM classes, caret icons, and triggers a canvas redraw.
     */
    function toggleRightSidebarCollapse() {
        state.isRightInspectorCollapsed = !state.isRightInspectorCollapsed;
        const panel = document.getElementById('right-inspector-panel');
        const icon = document.getElementById('right-sidebar-toggle-icon');
        const btn = document.getElementById('btn-toggle-right-sidebar');
        const body = document.getElementById('right-inspector-body');

        if (!panel) return;
        if (state.isRightInspectorCollapsed) {
            panel.classList.add('right-sidebar-collapsed');
            if (body) body.classList.add('hidden');
            if (icon) icon.className = 'ph ph-caret-left';
            if (btn) btn.title = 'Expand Live Properties Inspector';
        } else {
            panel.classList.remove('right-sidebar-collapsed');
            if (body) body.classList.remove('hidden');
            if (icon) icon.className = 'ph ph-caret-right';
            if (btn) btn.title = 'Collapse Live Properties Inspector';
            renderLiveTilePropertiesForm();
        }

        if (window.TileWeaver.rendering && window.TileWeaver.rendering.drawMap) {
            window.TileWeaver.rendering.drawMap();
        }
    }

    /**
     * Binds right sidebar panel event listeners for navigation, form inputs, and custom properties.
     */
    function initTilePropertiesUI() {
        // Toggle Collapse button
        document.getElementById('btn-toggle-right-sidebar')?.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleRightSidebarCollapse();
        });

        // Clicking collapsed header bar expands the inspector
        document.getElementById('right-inspector-header')?.addEventListener('click', (e) => {
            if (state.isRightInspectorCollapsed && !e.target.closest('button, input, select, textarea, label')) {
                toggleRightSidebarCollapse();
            }
        });

        // Previous tile/object button
        document.getElementById('btn-live-prop-prev')?.addEventListener('click', () => {
            const activeLayer = state.mapLayers[state.activeLayerIndex];
            if (activeLayer && activeLayer.type === 'objectgroup' && state.selectedObjectId && activeLayer.objects && activeLayer.objects.length > 0) {
                const currentIdx = activeLayer.objects.findIndex(o => o.id === state.selectedObjectId);
                if (currentIdx > 0) {
                    state.selectedObjectId = activeLayer.objects[currentIdx - 1].id;
                    renderLiveTilePropertiesForm();
                    drawMap();
                }
                return;
            }

            const ts = state.tilesets[state.activeTilesetIndex];
            if (!ts) return;

            if (ts.isCollection && ts.images && ts.images.length > 0) {
                // WHY (RT-02): Do not silently re-arm a disarmed Collection Dock via `<` button!
                if (ts.activeImageId === null) return;
                if (activeImageIndex > 0) {
                    activeImageIndex--;
                    ts.activeImageId = ts.images[activeImageIndex].id;
                    if (window.TileWeaver.tilesetManager && window.TileWeaver.tilesetManager.renderCollectionGallery) {
                        window.TileWeaver.tilesetManager.renderCollectionGallery(ts);
                    }
                }
            } else if (ts.image) {
                const tw = ts.tilewidth || state.TILE_SIZE;
                const th = ts.tileheight || state.TILE_SIZE;
                const spacing = ts.spacing || 0;
                const margin = ts.margin || 0;
                const cols = Math.max(1, Math.floor((ts.image.width - 2 * margin + spacing) / (tw + spacing)));

                if (activePropCol > 0) activePropCol--;
                else if (activePropRow > 0) { activePropRow--; activePropCol = cols - 1; }
            }
            renderLiveTilePropertiesForm();
        });

        // Next tile/object button
        document.getElementById('btn-live-prop-next')?.addEventListener('click', () => {
            const activeLayer = state.mapLayers[state.activeLayerIndex];
            if (activeLayer && activeLayer.type === 'objectgroup' && state.selectedObjectId && activeLayer.objects && activeLayer.objects.length > 0) {
                const currentIdx = activeLayer.objects.findIndex(o => o.id === state.selectedObjectId);
                if (currentIdx >= 0 && currentIdx < activeLayer.objects.length - 1) {
                    state.selectedObjectId = activeLayer.objects[currentIdx + 1].id;
                    renderLiveTilePropertiesForm();
                    drawMap();
                }
                return;
            }

            const ts = state.tilesets[state.activeTilesetIndex];
            if (!ts) return;

            if (ts.isCollection && ts.images && ts.images.length > 0) {
                // WHY (RT-02): Do not silently re-arm a disarmed Collection Dock via `>` button!
                if (ts.activeImageId === null) return;
                if (activeImageIndex < ts.images.length - 1) {
                    activeImageIndex++;
                    ts.activeImageId = ts.images[activeImageIndex].id;
                    if (window.TileWeaver.tilesetManager && window.TileWeaver.tilesetManager.renderCollectionGallery) {
                        window.TileWeaver.tilesetManager.renderCollectionGallery(ts);
                    }
                }
            } else if (ts.image) {
                const tw = ts.tilewidth || state.TILE_SIZE;
                const th = ts.tileheight || state.TILE_SIZE;
                const spacing = ts.spacing || 0;
                const margin = ts.margin || 0;
                const cols = Math.max(1, Math.floor((ts.image.width - 2 * margin + spacing) / (tw + spacing)));
                const rows = Math.max(1, Math.floor((ts.image.height - 2 * margin + spacing) / (th + spacing)));

                if (activePropCol < cols - 1) activePropCol++;
                else if (activePropRow < rows - 1) { activePropRow++; activePropCol = 0; }
            }
            renderLiveTilePropertiesForm();
        });

        // Form change listeners
        ['live-prop-name', 'live-prop-object-type', 'live-prop-ai-material', 'live-prop-terrain-type', 'live-prop-speed-mult', 'live-prop-chk-ladder', 'live-prop-chk-damage', 'live-prop-chk-bush', 'live-prop-bush-depth'].forEach(id => {
            document.getElementById(id)?.addEventListener('input', () => {
                saveCurrentTileProperties();
                renderLiveTilePropertiesForm();
            });
            document.getElementById(id)?.addEventListener('change', () => {
                saveCurrentTileProperties();
                renderLiveTilePropertiesForm();
            });
        });

        if (window.TileWeaver.horizonPreviewWidget && typeof window.TileWeaver.horizonPreviewWidget.initHorizonPreviewWidgetUI === 'function') {
            window.TileWeaver.horizonPreviewWidget.initHorizonPreviewWidgetUI();
        }

        // Collision Passability Pill Toggles
        document.getElementById('btn-pass-passable')?.addEventListener('click', () => {
            setPassableState('passable');
        });
        document.getElementById('btn-pass-solid')?.addEventListener('click', () => {
            setPassableState('solid');
        });
        document.getElementById('btn-pass-overhang')?.addEventListener('click', () => {
            setPassableState('overhang');
        });

        // Add custom property button
        document.getElementById('btn-add-live-custom-prop')?.addEventListener('click', () => {
            const ref = getActivePropRef();
            if (!ref) return;

            recordCoalescedPropertyHistory('add_prop_' + ref.key + '_' + Date.now());
            if (!ref.props.custom) ref.props.custom = {};
            const custom = ref.props.custom;
            const propCount = Object.keys(custom).length + 1;
            custom[`property_${propCount}`] = 'value';

            saveCurrentTileProperties(true);
            renderCustomPropsRows(custom);
        });
    }

    /**
     * Sets passability state ('passable', 'solid', 'overhang').
     * @param {'passable'|'solid'|'overhang'} mode - Collision passability mode
     */
    function setPassableState(mode) {
        const ref = getActivePropRef();
        if (!ref || ref.isObject || ref.isObjectTemplate) return;
        recordCoalescedPropertyHistory('pass_' + ref.key + '_' + Date.now());
        ref.props.passable = mode;
        saveCurrentTileProperties(true);
        updatePassabilityPills(mode);
    }

    /**
     * Updates UI styling for passability pill toggle buttons.
     * @param {'passable'|'solid'|'overhang'} mode - Active passability mode
     */
    function updatePassabilityPills(mode) {
        const btnP = document.getElementById('btn-pass-passable');
        const btnS = document.getElementById('btn-pass-solid');
        const btnO = document.getElementById('btn-pass-overhang');

        if (btnP) {
            btnP.className = `py-1 px-1.5 rounded text-[11px] font-semibold border transition-all text-center ${
                mode === 'passable' ? 'border-emerald-500 bg-emerald-950/80 text-emerald-300 ring-1 ring-emerald-500/50' : 'border-slate-700 bg-slate-800 text-slate-300 hover:border-emerald-500'
            }`;
        }
        if (btnS) {
            btnS.className = `py-1 px-1.5 rounded text-[11px] font-semibold border transition-all text-center ${
                mode === 'solid' ? 'border-red-500 bg-red-950/80 text-red-300 ring-1 ring-red-500/50' : 'border-slate-700 bg-slate-800 text-slate-300 hover:border-red-500'
            }`;
        }
        if (btnO) {
            btnO.className = `py-1 px-1.5 rounded text-[11px] font-semibold border transition-all text-center ${
                mode === 'overhang' ? 'border-amber-500 bg-amber-950/80 text-amber-300 ring-1 ring-amber-500/50' : 'border-slate-700 bg-slate-800 text-slate-300 hover:border-amber-500'
            }`;
        }
    }

    /**
     * Syncs live tile selection coordinates and updates right panel UI.
     * @param {number} [col] - Selected tile column
     * @param {number} [row] - Selected tile row
     */
    function updateLiveTilePropertiesPanel(col, row) {
        if (col !== undefined || row !== undefined) {
            state.inspectorTargetMode = 'tile';
        }
        const ts = state.tilesets[state.activeTilesetIndex];
        if (ts && ts.isCollection && ts.images && ts.images.length > 0) {
            const idx = ts.images.findIndex(img => img.id === ts.activeImageId);
            if (idx >= 0) activeImageIndex = idx;
        } else {
            if (col !== undefined && col >= 0) activePropCol = col;
            else if (state.selectedStamp) activePropCol = state.selectedStamp.col;

            if (row !== undefined && row >= 0) activePropRow = row;
            else if (state.selectedStamp) activePropRow = state.selectedStamp.row;
        }

        renderLiveTilePropertiesForm();
    }

    /**
     * Compatibility modal trigger that ensures the right sidebar inspector dock is open.
     */
    function openTilesetPropertiesModal() {
        if (state.isRightInspectorCollapsed) {
            toggleRightSidebarCollapse();
        }
        updateLiveTilePropertiesPanel();
    }

    /**
     * Compatibility modal close handler (no-op for live non-modal dock).
     */
    function closeTilePropsModal() {
        // No-op for non-modal live panel
    }

    /**
     * Draws an HTMLImageElement scaled proportionally to fit within 64x64 preview canvas.
     * 
     * @param {CanvasRenderingContext2D} ctx - 2D canvas rendering context
     * @param {HTMLImageElement|HTMLCanvasElement} imgEl - Source image element
     * @param {number} [origW] - Original source width
     * @param {number} [origH] - Original source height
     */
    function drawImageScaledToFit(ctx, imgEl, origW, origH) {
        if (!imgEl) return;
        const w = origW || imgEl.naturalWidth || imgEl.width || 32;
        const h = origH || imgEl.naturalHeight || imgEl.height || 32;
        if (w <= 0 || h <= 0) return;
        
        const scale = Math.min(64 / w, 64 / h);
        const drawW = Math.max(1, Math.round(w * scale));
        const drawH = Math.max(1, Math.round(h * scale));
        
        // OPTIMIZATION: Zero-blur integer coordinate snapping for crisp 64x64 pixel art previews
        const drawX = Math.round((64 - drawW) / 2);
        const drawY = Math.round((64 - drawH) / 2);
        
        ctx.drawImage(imgEl, 0, 0, w, h, drawX, drawY, drawW, drawH);
    }

    /**
     * Resolves a Tall Foliage Clump-backed Material owning `(ts.id, col, row)` (either by direct
     * material anchor `(m.tx, m.ty)`, material variations, or `grid_15` of an owned Dual-Grid autotile).
     */
    function findLinkedClumpMaterialForTile(ts, col, row) {
        const fcs = window.TileWeaver.foliageClumpScatter;
        if (!ts || !fcs || !Array.isArray(state.materials)) return null;
        for (let i = 0; i < state.materials.length; i++) {
            const m = state.materials[i];
            if (!m || !fcs.materialHasScatterClumps(m) || m.tilesetId !== ts.id) continue;
            if (m.tx === col && m.ty === row) return m;
            if (Array.isArray(m.variations) && m.variations.some(v => v && v.tx === col && v.ty === row)) {
                return m;
            }
        }
        return null;
    }

    /**
     * Tears down any stale `#object-inspector-transform` closures and renders a clean, unambiguous
     * Neutral Empty State in the Right Inspector when no placed map object or dock template is selected (`RT-02`).
     */
    function renderInspectorNeutralEmptyState() {
        document.getElementById('object-inspector-transform')?.remove();

        const titleEl = document.getElementById('right-inspector-title');
        const iconEl = document.getElementById('right-inspector-icon');
        const coordsBadge = document.getElementById('live-prop-coords-badge');
        const pixelBadge = document.getElementById('live-prop-pixel-badge');
        const nameInput = document.getElementById('live-prop-name');
        const previewCanvas = document.getElementById('live-prop-preview-canvas');

        if (titleEl) titleEl.textContent = 'Inspector';
        if (iconEl) iconEl.className = 'ph ph-cursor text-slate-400';
        if (coordsBadge) coordsBadge.textContent = 'No Object Selected';
        if (pixelBadge) pixelBadge.textContent = '—';
        if (nameInput) {
            nameInput.value = '';
            nameInput.disabled = true;
        }
        if (previewCanvas) {
            const ctx = previewCanvas.getContext('2d');
            if (ctx && typeof ctx.clearRect === 'function') {
                ctx.clearRect(0, 0, 64, 64);
            }
            if (previewCanvas.style) {
                previewCanvas.style.cursor = 'default';
            }
        }

        [
            'prop-section-object-class',
            'prop-section-ai-material',
            'prop-section-high-grass',
            'prop-section-tile-terrain',
            'prop-section-tile-movement',
            'prop-section-custom',
            'btn-live-prop-replace-badge',
            'live-prop-coll-actions'
        ].forEach(id => {
            document.getElementById(id)?.classList?.add('hidden');
        });
    }

    /**
     * Populates live inspector form inputs with current tile/object's property attributes.
     */
    function renderLiveTilePropertiesForm() {
        const ref = getActivePropRef();
        if (!ref) {
            renderInspectorNeutralEmptyState();
            return;
        }

        const nameInputEl = document.getElementById('live-prop-name');
        if (nameInputEl) nameInputEl.disabled = false;
        document.getElementById('prop-section-high-grass')?.classList?.remove('hidden');
        document.getElementById('prop-section-custom')?.classList?.remove('hidden');
        const isEcoActive = (window.TileWeaver.dom && typeof window.TileWeaver.dom.isEcologicalProfileActive === 'function')
            ? window.TileWeaver.dom.isEcologicalProfileActive()
            : (state.projectProfile === 'ecological');
        if (isEcoActive) {
            document.getElementById('prop-section-ai-material')?.classList?.remove('hidden');
        }

        const props = ref.props;
        const previewCanvas = document.getElementById('live-prop-preview-canvas');
        const titleEl = document.getElementById('right-inspector-title');
        const iconEl = document.getElementById('right-inspector-icon');
        const objClassSection = document.getElementById('prop-section-object-class');
        const tileTerrainSection = document.getElementById('prop-section-tile-terrain');
        const tileMovementSection = document.getElementById('prop-section-tile-movement');
        const replaceBadge = document.getElementById('btn-live-prop-replace-badge');
        const collActions = document.getElementById('live-prop-coll-actions');
        let previewSrcW = state.TILE_SIZE || 32;
        let previewSrcH = ref.targetHeight || state.TILE_SIZE || 32;
        let previewStretched = false;
        let linkedClumpMat = null;
        let linkedClumpMaxCanopy = 0;

        if (ref.isPlacedObject) {
            const obj = ref.obj;
            previewSrcW = obj.width || state.TILE_SIZE || 32;
            previewSrcH = obj.height || state.TILE_SIZE || 32;
            if (titleEl) titleEl.textContent = 'Object Properties';
            if (iconEl) iconEl.className = 'ph ph-bounding-box text-blue-400';

            objClassSection?.classList.remove('hidden');
            tileTerrainSection?.classList.add('hidden');
            tileMovementSection?.classList.add('hidden');
            replaceBadge?.classList.add('hidden');
            collActions?.classList.add('hidden');

            const coordsBadge = document.getElementById('live-prop-coords-badge');
            const pixelBadge = document.getElementById('live-prop-pixel-badge');
            if (coordsBadge) coordsBadge.textContent = `Object ID #${obj.id} (${obj.name || obj.type || 'Object'})`;
            if (pixelBadge) pixelBadge.textContent = `${obj.width || 32}x${obj.height || 32}px @ (${obj.x}, ${obj.y})`;

            if (previewCanvas) {
                const ctx = previewCanvas.getContext('2d');
                ctx.imageSmoothingEnabled = false;
                ctx.clearRect(0, 0, 64, 64);

                let renderedImage = false;

                // 1. GID-based Tile Object (placed tileset/collection prop)
                if (obj.gid && obj.gid > 0) {
                    const rawGid = obj.gid >>> 0;
                    const gid = rawGid & 0x1FFFFFFF;
                    let matchedTs = (obj.tilesetId && state.tilesets) 
                        ? state.tilesets.find(t => t.id === obj.tilesetId) 
                        : null;
                    if (!matchedTs && !obj.tilesetId) {
                        matchedTs = window.TileWeaver.stateModule ? window.TileWeaver.stateModule.getTilesetForGid(obj.gid) : (state.tilesets ? state.tilesets[0] : null);
                    }

                    if (matchedTs) {
                        const localId = gid - (matchedTs.firstgid || 1);
                        if (matchedTs.isCollection && matchedTs.images) {
                            const hasObjImgId = obj.imageId !== undefined && obj.imageId !== null && obj.imageId !== '';
                            const hasExplicitTileIds = matchedTs.images.some(img => img && typeof img.tileId === 'number');
                            const imgObj = (hasObjImgId ? matchedTs.images.find(img => img && (img.id === obj.imageId || String(img.id) === String(obj.imageId))) : null) ||
                                           (obj.localTileId !== undefined ? matchedTs.images.find(img => img && img.tileId === obj.localTileId) : null) ||
                                           matchedTs.images.find(img => img && img.tileId === localId) ||
                                           matchedTs.images.find(img => img && (img.id === localId || String(img.id) === String(localId))) ||
                                           (!hasExplicitTileIds ? matchedTs.images[localId] : null) ||
                                           matchedTs.images[0];
                            if (imgObj && imgObj.image && (imgObj.image.naturalWidth || imgObj.image.width)) {
                                drawImageScaledToFit(ctx, imgObj.image, previewSrcW, previewSrcH);
                                renderedImage = true;
                            } else if (imgObj && imgObj.dataUrl) {
                                const tmp = new Image();
                                tmp.onload = () => {
                                    imgObj.image = tmp;
                                    const curRef = getActivePropRef();
                                    if (curRef && curRef.isPlacedObject && curRef.obj && curRef.obj.id === obj.id) {
                                        renderLiveTilePropertiesForm();
                                    }
                                };
                                tmp.src = imgObj.dataUrl;
                                renderedImage = true;
                            }
                        } else if (matchedTs.image && matchedTs.image.width > 0) {
                            const tw = matchedTs.tilewidth || state.TILE_SIZE;
                            const th = matchedTs.tileheight || state.TILE_SIZE;
                            const margin = matchedTs.margin || 0;
                            const spacing = matchedTs.spacing || 0;
                            const tsCols = matchedTs.columns || Math.max(1, Math.floor((matchedTs.image.width - 2 * margin + spacing) / (tw + spacing)));
                            let tx = obj.tx;
                            let ty = obj.ty;
                            if (tx === undefined || ty === undefined) {
                                const localTileId = obj.localTileId !== undefined ? obj.localTileId : localId;
                                tx = localTileId % tsCols;
                                ty = Math.floor(localTileId / tsCols);
                            }
                            const srcX = margin + tx * (tw + spacing);
                            const srcY = margin + ty * (th + spacing);
                            ctx.drawImage(matchedTs.image, srcX, srcY, tw, th, 0, 0, 64, 64);
                            previewStretched = true;
                            renderedImage = true;
                        }
                    }
                }

                // 2. Direct Tileset ID / Image ID reference
                if (!renderedImage && obj.tilesetId) {
                    const ts = state.tilesets.find(t => t.id === obj.tilesetId);
                    if (ts) {
                        if (ts.isCollection && ts.images) {
                            const hasObjImgId = obj.imageId !== undefined && obj.imageId !== null && obj.imageId !== '';
                            const imgObj = (hasObjImgId ? ts.images.find(img => img && (img.id === obj.imageId || String(img.id) === String(obj.imageId))) : null) || ts.images[0];
                            if (imgObj && imgObj.image && (imgObj.image.naturalWidth || imgObj.image.width)) {
                                drawImageScaledToFit(ctx, imgObj.image, previewSrcW, previewSrcH);
                                renderedImage = true;
                            }
                        } else if (ts.image && ts.image.width > 0) {
                            const margin = ts.margin || 0;
                            const spacing = ts.spacing || 0;
                            const srcX = margin + (obj.tx || 0) * (state.TILE_SIZE + spacing);
                            const srcY = margin + (obj.ty || 0) * (state.TILE_SIZE + spacing);
                            ctx.drawImage(ts.image, srcX, srcY, state.TILE_SIZE, state.TILE_SIZE, 0, 0, 64, 64);
                            previewStretched = true;
                            renderedImage = true;
                        }
                    }
                }

                // 3. Fallback for non-image shape/trigger objects
                if (!renderedImage) {
                    ctx.fillStyle = '#38bdf8';
                    ctx.fillRect(12, 12, 40, 40);
                    ctx.strokeStyle = '#0284c7';
                    ctx.lineWidth = 2;
                    ctx.strokeRect(12, 12, 40, 40);
                }
            }

            // Render dedicated Object Transform Fields panel (X, Y, W, H, text content, Delete button)
            const inspectorBody = document.getElementById('right-inspector-body');
            if (inspectorBody && window.TileWeaver.objectInspector && window.TileWeaver.objectInspector.renderObjectTransformFields) {
                window.TileWeaver.objectInspector.renderObjectTransformFields(inspectorBody, obj);
            }
        } else if (ref.isObjectTemplate) {
            // Collection Tileset Item Template
            if (titleEl) titleEl.textContent = 'Object Template Properties';
            if (iconEl) iconEl.className = 'ph ph-shapes text-cyan-400';

            objClassSection?.classList.remove('hidden');
            tileTerrainSection?.classList.add('hidden');
            tileMovementSection?.classList.add('hidden');
            replaceBadge?.classList.remove('hidden');
            collActions?.classList.remove('hidden');
            document.getElementById('object-inspector-transform')?.remove();

            const ts = state.tilesets[state.activeTilesetIndex];
            const imgObj = ref.imgObj;
            if (imgObj) {
                previewSrcW = imgObj.width || (imgObj.image && (imgObj.image.naturalWidth || imgObj.image.width)) || state.TILE_SIZE || 32;
                previewSrcH = imgObj.height || (imgObj.image && (imgObj.image.naturalHeight || imgObj.image.height)) || state.TILE_SIZE || 32;
            }
            if (previewCanvas && imgObj) {
                const ctx = previewCanvas.getContext('2d');
                ctx.imageSmoothingEnabled = false;
                ctx.clearRect(0, 0, 64, 64);

                const imgEl = imgObj.image;
                if (imgEl && (imgEl.naturalWidth || imgEl.width)) {
                    drawImageScaledToFit(ctx, imgEl, imgObj.width, imgObj.height);
                } else if (imgObj.dataUrl) {
                    const tmp = new Image();
                    const targetImageId = imgObj.id;
                    tmp.onload = () => {
                        // OPTIMIZATION: Cache Image instance on object for instant future synchronous rendering
                        imgObj.image = tmp;
                        const curRef = getActivePropRef();
                        if (curRef && curRef.isObjectTemplate && curRef.imgObj && curRef.imgObj.id === targetImageId) {
                            renderLiveTilePropertiesForm();
                        }
                    };
                    tmp.src = imgObj.dataUrl;
                }
            }

            const coordsBadge = document.getElementById('live-prop-coords-badge');
            const pixelBadge = document.getElementById('live-prop-pixel-badge');
            if (coordsBadge) coordsBadge.textContent = `Template (${activeImageIndex + 1}/${ts ? ts.images.length : 1}): ${imgObj.name}`;
            if (pixelBadge) pixelBadge.textContent = `${imgObj.width}x${imgObj.height}px`;
        } else {
            // Standard Grid Tileset Tile
            if (titleEl) titleEl.textContent = 'Tile Properties';
            if (iconEl) iconEl.className = 'ph ph-sliders text-indigo-400';

            objClassSection?.classList.add('hidden');
            tileTerrainSection?.classList.remove('hidden');
            tileMovementSection?.classList.remove('hidden');
            replaceBadge?.classList.add('hidden');
            collActions?.classList.add('hidden');
            document.getElementById('object-inspector-transform')?.remove();

            const ts = state.tilesets[state.activeTilesetIndex];
            const fcs = window.TileWeaver.foliageClumpScatter;
            linkedClumpMat = findLinkedClumpMaterialForTile(ts, activePropCol, activePropRow);
            linkedClumpMaxCanopy = linkedClumpMat
                ? fcs.resolveMaterialMaxCanopyPx(linkedClumpMat, state.tilesets, state.TILE_SIZE || 32)
                : 0;
            previewSrcW = (ts && ts.tilewidth) || state.TILE_SIZE || 32;
            previewSrcH = linkedClumpMaxCanopy > 0
                ? Math.max(160, linkedClumpMaxCanopy)
                : ((ts && ts.tileheight) || state.TILE_SIZE || 32);
            if (linkedClumpMaxCanopy > 0) {
                previewSrcW = previewSrcH;
            }
            previewStretched = !linkedClumpMat;
            if (previewCanvas && ts && ts.image) {
                const ctx = previewCanvas.getContext('2d');
                ctx.imageSmoothingEnabled = false;
                ctx.clearRect(0, 0, 64, 64);
                const margin = ts.margin || 0;
                const spacing = ts.spacing || 0;
                const srcX = margin + activePropCol * (state.TILE_SIZE + spacing);
                const srcY = margin + activePropRow * (state.TILE_SIZE + spacing);
                if (linkedClumpMat) {
                    const refFrameH = previewSrcH;
                    const sc = 64 / refFrameH;
                    const turfH = Math.max(8, Math.round((state.TILE_SIZE || 32) * sc));
                    ctx.drawImage(ts.image, srcX, srcY, state.TILE_SIZE, state.TILE_SIZE, 0, 64 - turfH, 64, turfH);
                    const cFrame = fcs.resolveClumpDrawableFrame(linkedClumpMat.scatterClumps[0], null, state.tilesets);
                    if (cFrame && cFrame.image) {
                        const cw = Math.max(8, Math.round(cFrame.width * sc));
                        const ch = Math.max(8, Math.round(cFrame.height * sc));
                        ctx.drawImage(cFrame.image, cFrame.sx, cFrame.sy, cFrame.sw, cFrame.sh, Math.round(32 - cw * 0.5), 64 - ch, cw, ch);
                    }
                } else {
                    ctx.drawImage(ts.image, srcX, srcY, state.TILE_SIZE, state.TILE_SIZE, 0, 0, 64, 64);
                }
            }

            const coordsBadge = document.getElementById('live-prop-coords-badge');
            const pixelBadge = document.getElementById('live-prop-pixel-badge');
            if (coordsBadge) coordsBadge.textContent = `Col ${activePropCol}, Row ${activePropRow}`;
            if (pixelBadge) pixelBadge.textContent = `${state.TILE_SIZE}x${state.TILE_SIZE}px`;
        }

        const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
        const setChk = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };

        setVal('live-prop-name', props.name || '');
        setVal('live-prop-object-type', props.type || '');
        setVal('live-prop-ai-material', props.aiMaterial || '');

        const effTargetH = Math.max(
            4,
            Math.round(linkedClumpMaxCanopy > 0 ? linkedClumpMaxCanopy : (previewSrcH || ref.targetHeight || state.TILE_SIZE || 32))
        );
        const maxInspectorDepth = linkedClumpMaxCanopy > 0
            ? Math.min(252, linkedClumpMaxCanopy)
            : (effTargetH > 64 ? Math.min(252, effTargetH) : Math.min(63, effTargetH));
        const effIsBush = (linkedClumpMat && typeof linkedClumpMat.isBush === 'boolean')
            ? linkedClumpMat.isBush
            : Boolean(props.isBush);
        const rawBushDepth = (linkedClumpMat && typeof linkedClumpMat.bushDepthPx === 'number' && linkedClumpMat.bushDepthPx > 0)
            ? linkedClumpMat.bushDepthPx
            : props.bushDepthPx;
        const effBushDepth = rawBushDepth
            ? Math.max(1, Math.min(maxInspectorDepth, Math.round(rawBushDepth)))
            : computeDefaultBushDepthForHeight(effTargetH);
        setChk('live-prop-chk-bush', effIsBush);
        const bushDepthInput = document.getElementById('live-prop-bush-depth');
        if (bushDepthInput) {
            bushDepthInput.max = String(maxInspectorDepth);
            bushDepthInput.value = String(Math.min(maxInspectorDepth, effBushDepth));
        }
        const bushDepthBadge = document.getElementById('live-prop-bush-depth-badge');
        if (bushDepthBadge) {
            bushDepthBadge.textContent = `${Math.min(maxInspectorDepth, effBushDepth)}px`;
        }
        const bushDepthControls = document.getElementById('live-prop-bush-depth-controls');
        if (bushDepthControls && bushDepthControls.classList) {
            if (effIsBush) bushDepthControls.classList.remove('hidden');
            else bushDepthControls.classList.add('hidden');
        }

        if (previewCanvas && previewCanvas.style) {
            previewCanvas.style.cursor = effIsBush ? 'ns-resize' : 'default';
        }
        if (previewCanvas && window.TileWeaver.horizonPreviewWidget && typeof window.TileWeaver.horizonPreviewWidget.renderOverlay === 'function') {
            const pCtx = previewCanvas.getContext('2d');
            if (pCtx) {
                window.TileWeaver.horizonPreviewWidget.renderOverlay(pCtx, {
                    isBush: effIsBush,
                    bushDepthPx: Math.min(maxInspectorDepth, effBushDepth),
                    maxDepthPx: maxInspectorDepth,
                    referenceDummyHeightPx: effTargetH > 64 ? 160 : 0,
                    srcW: previewSrcW,
                    srcH: previewSrcH,
                    stretched: previewStretched
                });
            }
        }

        if (!ref.isPlacedObject && !ref.isObjectTemplate) {
            setVal('live-prop-terrain-type', props.terrainType || 'Meadow');
            setVal('live-prop-speed-mult', props.speedMult !== undefined ? props.speedMult : 1.0);
            setChk('live-prop-chk-ladder', props.isLadder);
            setChk('live-prop-chk-damage', props.isDamage);
            updatePassabilityPills(props.passable || 'passable');
        }

        renderCustomPropsRows(props.custom || {});
    }

    /**
     * Saves current form inputs into active tileset or object's property storage.
     * Synchronizes `obj.properties` array and purges stale flat duplicate keys for Tiled TMJ & Native JSON compatibility.
     */
    function saveCurrentTileProperties(skipHistory = false) {
        const ts = state.tilesets[state.activeTilesetIndex];
        const ref = getActivePropRef({ hydrateLegacy: false });
        if (!ref) return;

        if (!skipHistory) {
            recordCoalescedPropertyHistory('edit_' + ref.key);
        }

        const nameEl = document.getElementById('live-prop-name');
        const objTypeEl = document.getElementById('live-prop-object-type');
        const newName = nameEl ? (nameEl.value || '') : (ref.props.name || '');
        const aiMatEl = document.getElementById('live-prop-ai-material');
        const bushEl = document.getElementById('live-prop-chk-bush');
        const bushDepthEl = document.getElementById('live-prop-bush-depth');
        let targetH = Math.max(4, ref.targetHeight || state.TILE_SIZE || 32);
        const fcsSave = window.TileWeaver.foliageClumpScatter;
        const linkedSaveMat = (!ref.isCollection && !ref.isPlacedObject && ts && fcsSave)
            ? findLinkedClumpMaterialForTile(ts, ref.col !== undefined ? ref.col : activePropCol, ref.row !== undefined ? ref.row : activePropRow)
            : null;
        if (linkedSaveMat) {
            targetH = fcsSave.resolveMaterialMaxCanopyPx(linkedSaveMat, state.tilesets, targetH);
        }
        const maxDepthForTarget = targetH > 64 ? Math.min(252, targetH) : Math.min(63, targetH);
        const isBushChecked = bushEl ? !!bushEl.checked : !!ref.props.isBush;
        const parsedDepth = (bushDepthEl && bushDepthEl.value !== '') ? parseInt(bushDepthEl.value, 10) : NaN;
        const clampedDepthPx = Math.max(
            1,
            Math.min(
                maxDepthForTarget,
                !Number.isNaN(parsedDepth)
                    ? parsedDepth
                    : (ref.props.bushDepthPx || computeDefaultBushDepthForHeight(targetH))
            )
        );

        if (ref.isPlacedObject && ref.obj) {
            ref.obj.name = newName;
            ref.obj.type = objTypeEl ? (objTypeEl.value || '') : (ref.props.type || '');
            ref.obj.custom = ref.props.custom || {};
            if (aiMatEl) {
                const newAiMat = aiMatEl.value || '';
                if (newAiMat) {
                    ref.obj.custom.aiMaterial = newAiMat;
                } else {
                    delete ref.obj.custom.aiMaterial;
                    delete ref.obj.aiMaterial;
                }
            }
            // Sparse persistence (`RT-11`) + `Placed Object > Template/Tile` precedence (`RT-08`):
            // - When enabled: write `isBush = true` and `bushDepthPx`.
            // - When unchecked on an object whose backing template/tile HAS `isBush === true`: persist explicit
            //   `custom.isBush = false` override so the object does NOT snap back to the template's `isBush: true`!
            // - When unchecked on a normal non-bush object (`!inheritedBush`): delete `isBush`/`bushDepthPx` so
            //   non-bush Placed Objects emit 0 extra properties (`TEST 5` & `TEST 8` schema parity).
            if (bushEl) {
                if (isBushChecked) {
                    ref.obj.custom.isBush = true;
                    ref.obj.custom.bushDepthPx = clampedDepthPx;
                } else {
                    const hge = window.TileWeaver.highGrassEngine;
                    const inheritedCfg = (hge && typeof hge.resolveObjectInheritedHighGrassConfig === 'function')
                        ? hge.resolveObjectInheritedHighGrassConfig(ref.obj, state.tilesets, targetH)
                        : { isBush: false };
                    if (inheritedCfg && inheritedCfg.isBush) {
                        ref.obj.custom.isBush = false;
                    } else {
                        delete ref.obj.custom.isBush;
                    }
                    delete ref.obj.custom.bushDepthPx;
                    delete ref.obj.isBush;
                    delete ref.obj.bushDepthPx;
                }
            }
            ref.obj.properties = Object.entries(ref.obj.custom).map(([name, value]) => ({
                name,
                type: typeof value === 'number' ? (Number.isInteger(value) ? 'int' : 'float') : typeof value === 'boolean' ? 'bool' : 'string',
                value
            }));
            state.highGrassRevision = (state.highGrassRevision || 0) + 1;
            drawMap();
        } else if (ref.isObjectTemplate && ref.imgObj) {
            ref.imgObj.name = newName;
            ref.imgObj.type = objTypeEl ? (objTypeEl.value || '') : (ref.props.type || '');
            if (!ref.imgObj.tileProperties) ref.imgObj.tileProperties = {};
            const tp = ref.imgObj.tileProperties;
            tp.name = newName;
            tp.type = ref.imgObj.type;
            tp.custom = ref.props.custom || {};

            // Purge flat non-reserved duplicate keys so deleted/renamed/edited custom attributes never resurrect
            Object.keys(tp).forEach(k => {
                if (!COLLECTION_META_KEYS.has(k)) {
                    delete tp[k];
                }
            });

            if (aiMatEl) {
                const newAiMat = aiMatEl.value || '';
                if (newAiMat) {
                    ref.imgObj.aiMaterial = newAiMat;
                    tp.aiMaterial = newAiMat;
                    delete tp.custom.aiMaterial;
                } else {
                    delete ref.imgObj.aiMaterial;
                    delete tp.aiMaterial;
                    delete tp.custom.aiMaterial;
                }
            }
            if (bushEl) {
                if (isBushChecked) {
                    ref.imgObj.isBush = true;
                    ref.imgObj.bushDepthPx = clampedDepthPx;
                    tp.isBush = true;
                    tp.bushDepthPx = clampedDepthPx;
                } else {
                    delete ref.imgObj.isBush;
                    delete ref.imgObj.bushDepthPx;
                    delete tp.isBush;
                    delete tp.bushDepthPx;
                }
                delete tp.custom.isBush;
                delete tp.custom.bushDepthPx;
            }
            if (ts) {
                if (!ts.tileProperties) ts.tileProperties = {};
                const prevTsEntry = ts.tileProperties[ref.key];
                if (prevTsEntry && typeof prevTsEntry === 'object' && prevTsEntry !== tp) {
                    Object.keys(prevTsEntry).forEach(k => {
                        if (!COLLECTION_META_KEYS.has(k)) {
                            delete prevTsEntry[k];
                        }
                    });
                }
                ts.tileProperties[ref.key] = tp;
            }
            state.highGrassRevision = (state.highGrassRevision || 0) + 1;
            if (window.TileWeaver.tilesetManager && window.TileWeaver.tilesetManager.renderCollectionGallery) {
                window.TileWeaver.tilesetManager.renderCollectionGallery(ts);
            }
            if (state.showHighGrass || state.currentTool === 'walkDummy') {
                drawMap();
            }
        } else if (!ref.isCollection && ts) {
            const props = ref.props;
            const terrainEl = document.getElementById('live-prop-terrain-type');
            const speedEl = document.getElementById('live-prop-speed-mult');
            const ladderEl = document.getElementById('live-prop-chk-ladder');
            const damageEl = document.getElementById('live-prop-chk-damage');

            props.name = newName;
            if (terrainEl) props.terrainType = terrainEl.value || 'Meadow';
            else if (!props.terrainType) props.terrainType = 'Meadow';
            if (speedEl) props.speedMult = parseFloat(speedEl.value) || 1.0;
            else if (props.speedMult === undefined) props.speedMult = 1.0;
            if (ladderEl) props.isLadder = !!ladderEl.checked;
            if (damageEl) props.isDamage = !!damageEl.checked;
            if (bushEl) {
                props.isBush = isBushChecked;
                props._bushExplicitlySet = true;
            }
            if (props.isBush) {
                props.bushDepthPx = clampedDepthPx;
            } else {
                delete props.bushDepthPx;
            }
            if (!props.custom) props.custom = {};

            // Purge flat non-reserved duplicate keys so deleted/renamed/edited custom attributes never resurrect
            Object.keys(props).forEach(k => {
                if (!TILE_KNOWN_KEYS.has(k)) {
                    delete props[k];
                }
            });

            if (aiMatEl) {
                const newAiMat = aiMatEl.value || '';
                props.aiMaterial = newAiMat;
                if (!newAiMat && props.custom) {
                    delete props.custom.aiMaterial;
                }
            }

            if (!ts.tileProperties) ts.tileProperties = {};
            ts.tileProperties[ref.key] = props;
            if (ref.tileKey) ts.tileProperties[ref.tileKey] = props;
            if (linkedSaveMat) {
                linkedSaveMat.isBush = Boolean(props.isBush);
                if (props.isBush) linkedSaveMat.bushDepthPx = clampedDepthPx;
                else delete linkedSaveMat.bushDepthPx;
                if (window.TileWeaver.terrainSwatches && typeof window.TileWeaver.terrainSwatches.syncMaterialAnchorTileAiProperty === 'function') {
                    window.TileWeaver.terrainSwatches.syncMaterialAnchorTileAiProperty(linkedSaveMat);
                }
                if (window.TileWeaver.rendering && typeof window.TileWeaver.rendering.markAllChunksDirty === 'function') {
                    window.TileWeaver.rendering.markAllChunksDirty();
                }
            }
            state.highGrassRevision = (state.highGrassRevision || 0) + 1;
            if (state.showHighGrass || state.currentTool === 'walkDummy' || linkedSaveMat) {
                drawMap();
            }
        }
    }

    /**
     * Renders custom key-value property rows in the attribute table.
     * @param {Object<string, *>} customObj - Custom key-value dictionary
     */
    function renderCustomPropsRows(customObj) {
        const container = document.getElementById('live-custom-props-container');
        if (!container) return;
        container.innerHTML = '';

        const keys = Object.keys(customObj).filter(k => k !== 'isBush' && k !== 'bushDepthPx' && k !== 'aiMaterial');
        if (keys.length === 0) {
            container.innerHTML = '<span class="text-[11px] text-slate-500 italic p-1">No custom attributes added yet. Click "+ Add Key" above.</span>';
            return;
        }

        keys.forEach(k => {
            const row = document.createElement('div');
            row.className = "flex items-center gap-1.5 text-xs bg-slate-950 p-1 rounded border border-slate-800";
            const safeKey = escapeHtml(k);
            const safeVal = escapeHtml(customObj[k]);
            row.innerHTML = `
                <input type="text" value="${safeKey}" class="key-input flex-1 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-xs text-white font-mono focus:outline-none">
                <span class="text-slate-500">:</span>
                <input type="text" value="${safeVal}" class="val-input flex-1 bg-slate-900 border border-slate-700 rounded px-1.5 py-0.5 text-xs text-indigo-300 font-mono focus:outline-none">
                <button type="button" class="btn-del-prop p-1 text-slate-400 hover:text-red-400 transition-colors"><i class="ph ph-x"></i></button>
            `;

            const keyInput = row.querySelector('.key-input');
            const valInput = row.querySelector('.val-input');
            const delBtn = row.querySelector('.btn-del-prop');

            if (keyInput) {
                keyInput.addEventListener('change', (e) => {
                    const newKey = e.target.value.trim();
                    if (!newKey) {
                        e.target.value = k;
                        return;
                    }
                    if (newKey !== k) {
                        recordCoalescedPropertyHistory('rename_prop_' + k + '_' + Date.now());
                        const val = customObj[k];
                        delete customObj[k];
                        customObj[newKey] = val;
                        saveCurrentTileProperties(true);
                        renderCustomPropsRows(customObj);
                    }
                });
            }

            if (valInput) {
                valInput.addEventListener('change', (e) => {
                    recordCoalescedPropertyHistory('val_prop_' + k);
                    let val = e.target.value;
                    if (!isNaN(val) && val.trim() !== '') {
                        val = Number(val);
                    } else if (val.toLowerCase() === 'true') {
                        val = true;
                    } else if (val.toLowerCase() === 'false') {
                        val = false;
                    }
                    customObj[k] = val;
                    saveCurrentTileProperties(true);
                });
            }

            if (delBtn) {
                delBtn.addEventListener('click', () => {
                    recordCoalescedPropertyHistory('del_prop_' + k + '_' + Date.now());
                    delete customObj[k];
                    saveCurrentTileProperties(true);
                    renderCustomPropsRows(customObj);
                });
            }

            container.appendChild(row);
        });
    }

    /**
     * Ensures the right inspector panel is expanded and visible.
     */
    function ensureInspectorOpen() {
        if (state.isRightInspectorCollapsed) {
            toggleRightSidebarCollapse();
        }
    }

    // Expose live tile properties inspector on window.TileWeaver namespace
    window.TileWeaver.tileProperties = {
        initTilePropertiesUI,
        toggleRightSidebarCollapse,
        ensureInspectorOpen,
        openTilesetPropertiesModal,
        closeTilePropsModal,
        renderTilePropertiesForm: renderLiveTilePropertiesForm,
        saveCurrentTileProperties,
        updateLiveTilePropertiesPanel
    };
})();
