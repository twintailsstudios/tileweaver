/**
 * @fileoverview Drawing Tools & Global Keyboard Input Dispatcher for TileWeaver.
 * @subsystem Drawing Tools & Input Dispatcher / UI Control Manager
 * @frameBudget <0.05ms per discrete tool transition; zero frame budget impact on 60 FPS loop
 * @coordinateSpace ScreenPX -> CanvasDPR -> ViewportPanZoom -> GridTileXY (Operative Mode Dispatch)
 * @stateInvariants Mutates state.currentTool, state.terrainBrushRadius, state.isSpacePressed, state.isPanning, state.isShiftPressed
 * @historyTracked Routes global Ctrl+Z / Ctrl+Y to history.undo() / history.redo()
 * @exportCompatibility Full compatibility with standard tile layers and object group vector modes
 */

(function() {
    window.TileWeaver = window.TileWeaver || {};

    const { state } = window.TileWeaver.stateModule;
    const { drawMap, drawTileset } = window.TileWeaver.rendering;
    const { undo, redo } = window.TileWeaver.history;

    /**
     * Immutable static tool button configuration dictionary.
     * Maps tool identifiers to DOM element IDs, badge display labels, and category groups.
     * @constant {Object.<string, {id: string, name: string, group: string}>}
     */
    const TOOL_BUTTON_MAP = Object.freeze({
        'paint': { id: 'tool-paint', name: 'Brush [P]', group: 'draw' },
        'autotile': { id: 'tool-autotile', name: 'Autotile [A]', group: 'draw' },
        'animtile': { id: 'tool-animtile', name: 'Anim [N]', group: 'draw' },
        'erase': { id: 'tool-erase', name: 'Eraser [E]', group: 'draw' },
        'picker': { id: 'tool-picker', name: 'Picker [I]', group: 'draw' },
        'bucket': { id: 'tool-bucket', name: 'Bucket Fill [B]', group: 'shape' },
        'line': { id: 'tool-line', name: 'Line [L]', group: 'shape' },
        'rect': { id: 'tool-rect', name: 'Rectangle [R]', group: 'shape' },
        'terrain': { id: 'tool-terrain', name: 'Terrain Brush [T]', group: 'world' },
        'terrainBucket': { id: 'tool-terrain-bucket', name: 'Terrain Fill', group: 'world' },
        'cliff': { id: 'tool-cliff', name: 'Cliff Sculpt [C]', group: 'world' },
        'wallpaper': Object.freeze({ id: 'tool-wallpaper', name: 'Wallpaper [W]', group: 'world' }),
        'passability': { id: 'tool-passability', name: 'Passability (O/X)', group: 'world' },
        'region': { id: 'tool-region', name: 'Region IDs', group: 'world' },
        'walkDummy': Object.freeze({ id: 'tool-walk-dummy', name: 'Walk Dummy [D]', group: 'world' }),
        'objectSelect': { id: 'tool-object-select', name: 'Object Select [O]', group: 'object' },
        'objectPlace': { id: 'tool-object-place', name: 'Place Object', group: 'object' },
        'shapeRect': { id: 'tool-shape-rect', name: 'Rect Shape', group: 'object' },
        'shapeEllipse': { id: 'tool-shape-ellipse', name: 'Ellipse Shape', group: 'object' },
        'shapePoint': { id: 'tool-shape-point', name: 'Point Marker', group: 'object' },
        'shapePolyline': { id: 'tool-shape-polyline', name: 'Polyline', group: 'object' },
        'shapePolygon': { id: 'tool-shape-polygon', name: 'Polygon', group: 'object' },
        'shapeText': { id: 'tool-shape-text', name: 'Text Object', group: 'object' }
    });

    /** Set of tools that use toggle button styling (.btn-toggle-active) */
    const WORLD_TOGGLE_TOOLS = new Set(['terrain', 'terrainBucket', 'cliff', 'wallpaper', 'passability', 'region', 'walkDummy']);

    /** Tool category tab identifier list */
    const CATEGORY_TABS = ['draw', 'shape', 'object', 'world'];

    /** Primary fallback tool per category tab */
    const PRIMARY_TAB_TOOL = Object.freeze({
        draw: 'paint',
        shape: 'bucket',
        object: 'objectSelect',
        world: 'terrain'
    });

    /** Remembers the most recently selected tool in each category tab */
    const lastToolPerTab = {
        draw: 'paint',
        shape: 'bucket',
        object: 'objectSelect',
        world: 'terrain'
    };

    /** Coalescing window tracker for Arrow-key object nudging (prevents 60Hz OS key-repeat from flooding MAX_HISTORY = 50) */
    let lastArrowNudgeObjectId = null;
    let lastArrowNudgeTimestamp = 0;

    /**
     * Checks if any modal dialog overlay is currently visible in the DOM.
     * @returns {boolean} True if a modal dialog is open.
     */
    function isModalOpen() {
        return !!document.querySelector('.modal-overlay:not(.hidden), .fixed.inset-0:not(.hidden):not(#map-container)');
    }

    /**
     * Activates a drawing tool and updates active button CSS highlights, badge, and HUD context.
     * @param {string} toolName - Name of tool to select.
     */
    function selectTool(toolName) {
        if (state.currentTool === 'walkDummy' && toolName !== 'walkDummy' &&
            window.TileWeaver.walkDummyPreview && typeof window.TileWeaver.walkDummyPreview.cancelActiveMovement === 'function') {
            window.TileWeaver.walkDummyPreview.cancelActiveMovement();
        }
        // Exit active Floor Swatch mode when switching to dedicated non-surface autotile/world brushes
        if (['terrain', 'terrainBucket', 'autotile', 'animtile', 'cliff', 'wallpaper'].includes(toolName) && state.activeSurfaceMaterialId) {
            state.activeSurfaceMaterialId = null;
        }
        state.currentTool = toolName;

        // WHY (RT-06): Switching to ANY tool other than `objectPlace` ("Tile Obj") immediately disarms the Collection Dock
        // so no ghost outline follows the cursor across `Select`, `Rect`, `Ellipse`, `Point`, `Text`, or tile brushes—
        // while keeping programmatic `collTs.activeImageId = id; selectTool('objectPlace')` intact!
        if (toolName !== 'objectPlace' &&
            window.TileWeaver.tilesetManager &&
            typeof window.TileWeaver.tilesetManager.disarmCollectionSelection === 'function') {
            window.TileWeaver.tilesetManager.disarmCollectionSelection({ skipRedraw: true });
        }

        // Clear active highlights from all tool buttons
        document.querySelectorAll('.btn-tool-active').forEach(b => b.classList.remove('btn-tool-active'));
        document.querySelectorAll('.btn-toggle-active').forEach(b => b.classList.remove('btn-toggle-active'));

        const config = TOOL_BUTTON_MAP[toolName];
        if (config) {
            const btn = document.getElementById(config.id);
            if (btn) {
                if (WORLD_TOGGLE_TOOLS.has(toolName)) {
                    btn.classList.add('btn-toggle-active');
                } else {
                    btn.classList.add('btn-tool-active');
                }
            }

            // Update Active Tool Badge text
            const badge = document.getElementById('active-tool-badge');
            if (badge) badge.textContent = config.name;

            // Automatically switch tool category tab if needed (switchToolTab updates tab states)
            if (config.group) {
                lastToolPerTab[config.group] = toolName;
                switchToolTab(config.group, false);
            } else {
                updateToolTabStates();
            }
        } else {
            updateToolTabStates();
        }

        // Update Viewport Contextual HUD
        if (window.TileWeaver.viewport && typeof window.TileWeaver.viewport.updateContextualHUD === 'function') {
            window.TileWeaver.viewport.updateContextualHUD(toolName);
        }

        // Automatic Handoff: Switch sidebar tab to Terrain Swatches when Terrain, Cliff Sculpt, or Wallpaper tool selected
        if (toolName === 'terrain' || toolName === 'cliff' || toolName === 'wallpaper') {
            if (window.TileWeaver.terrainSwatches) {
                const ts = window.TileWeaver.terrainSwatches;
                if (typeof ts.setSidebarTab === 'function') {
                    ts.setSidebarTab('swatches');
                } else if (typeof ts.switchSidebarTab === 'function') {
                    ts.switchSidebarTab('swatches');
                }
            }
        }
        if (toolName === 'wallpaper' && window.TileWeaver.wallpaperBrushHud && typeof window.TileWeaver.wallpaperBrushHud.syncWallpaperBrushHudUI === 'function') {
            window.TileWeaver.wallpaperBrushHud.syncWallpaperBrushHudUI();
        }

        drawTileset();
        drawMap();
    }

    /**
     * Evaluates current active layer type & active tileset type,
     * updating enabled/disabled and opacity styles for 'Draw' vs 'Object' category tabs.
     */
    function updateToolTabStates() {
        const activeLayer = state.mapLayers[state.activeLayerIndex];
        const activeTs = state.tilesets[state.activeTilesetIndex];
        const isObjectContext = (activeLayer && activeLayer.type === 'objectgroup') || (activeTs && activeTs.isCollection);

        const drawTab = document.getElementById('tool-tab-draw');
        const objectTab = document.getElementById('tool-tab-object');

        if (isObjectContext) {
            // Object Context: Disable "Draw" tab, Enable "Object" tab
            if (drawTab) {
                drawTab.classList.add('opacity-40', 'pointer-events-none', 'cursor-not-allowed');
                drawTab.setAttribute('disabled', 'true');
            }
            if (objectTab) {
                objectTab.classList.remove('opacity-40', 'pointer-events-none', 'cursor-not-allowed');
                objectTab.removeAttribute('disabled');
            }
        } else {
            // Tile Context: Disable "Object" tab, Enable "Draw" tab
            if (objectTab) {
                objectTab.classList.add('opacity-40', 'pointer-events-none', 'cursor-not-allowed');
                objectTab.setAttribute('disabled', 'true');
            }
            if (drawTab) {
                drawTab.classList.remove('opacity-40', 'pointer-events-none', 'cursor-not-allowed');
                drawTab.removeAttribute('disabled');
            }
        }
    }

    /**
     * Switches active drawing tools category tab ('draw', 'shape', 'object', 'world').
     * @param {string} tabName - Category tab identifier to activate.
     * @param {boolean} [autoSelectGroupTool=false] - When true (user tab click), ensures an active tool from that tab is selected.
     */
    function switchToolTab(tabName, autoSelectGroupTool = false) {
        updateToolTabStates();
        const tabBtn = document.getElementById(`tool-tab-${tabName}`);
        if (tabBtn && tabBtn.hasAttribute('disabled')) return;

        CATEGORY_TABS.forEach(t => {
            const btn = document.getElementById(`tool-tab-${t}`);
            const group = document.getElementById(`tool-group-${t}`);
            if (btn && group) {
                const isDisabled = btn.hasAttribute('disabled');
                if (t === tabName) {
                    btn.className = `flex-1 py-1.5 px-1 text-center text-slate-200 bg-slate-800 border-b-2 border-blue-500 font-bold transition-colors ${isDisabled ? 'opacity-40 pointer-events-none cursor-not-allowed' : ''}`;
                    group.classList.remove('hidden');
                } else {
                    btn.className = `flex-1 py-1.5 px-1 text-center text-slate-400 hover:text-slate-200 transition-colors ${isDisabled ? 'opacity-40 pointer-events-none cursor-not-allowed' : ''}`;
                    group.classList.add('hidden');
                }
            }
        });

        if (autoSelectGroupTool) {
            const currentCfg = TOOL_BUTTON_MAP[state.currentTool];
            if (!currentCfg || currentCfg.group !== tabName) {
                const targetTool = lastToolPerTab[tabName] || PRIMARY_TAB_TOOL[tabName];
                if (targetTool && TOOL_BUTTON_MAP[targetTool]) {
                    selectTool(targetTool);
                }
            }
        }
    }

    /**
     * Sets active terrain brush radius (1, 2, or 3) and updates radius button UI.
     * @param {number|string} radius - Desired radius index (1 for 1x1, 2 for 3x3, 3 for 5x5).
     */
    function setTerrainBrushRadius(radius) {
        const validRadius = Math.max(1, Math.min(3, parseInt(radius, 10) || 1));
        state.terrainBrushRadius = validRadius;

        [1, 2, 3].forEach(r => {
            const btn = document.getElementById(`btn-radius-${r}`);
            if (btn) {
                if (r === validRadius) {
                    btn.className = "px-2 py-0.5 rounded bg-teal-600 text-white font-bold text-[11px] transition-colors shadow";
                } else {
                    btn.className = "px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] transition-colors";
                }
            }
        });

        if (window.TileWeaver.cliffBrushHud && typeof window.TileWeaver.cliffBrushHud.syncCliffBrushHudUI === 'function') {
            window.TileWeaver.cliffBrushHud.syncCliffBrushHudUI();
        }

        if (window.TileWeaver.toast && typeof window.TileWeaver.toast.showMessage === 'function') {
            window.TileWeaver.toast.showMessage(`Terrain brush radius set to ${validRadius === 1 ? '1x1' : validRadius === 2 ? '3x3' : '5x5'}!`, "info");
        }
    }

    /**
     * Sets active Floor / Surface Variation Swatch brush radius (1 = 1x1, 2 = 3x3, 3 = 5x5)
     * and synchronizes the Contextual Viewport HUD buttons.
     *
     * @param {number|string} radius - Desired radius index (1, 2, or 3).
     */
    function setSurfaceBrushRadius(radius) {
        const validRadius = Math.max(1, Math.min(3, parseInt(radius, 10) || 1));
        state.surfaceBrushRadius = validRadius;

        [1, 2, 3].forEach(r => {
            const btn = document.getElementById(`btn-surface-radius-${r}`);
            if (btn) {
                btn.className = (r === validRadius)
                    ? 'px-2 py-0.5 rounded bg-amber-600 text-white font-bold text-[11px] transition-colors shadow'
                    : 'px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] transition-colors';
            }
        });

        drawMap();
        if (window.TileWeaver.toast && typeof window.TileWeaver.toast.showMessage === 'function') {
            window.TileWeaver.toast.showMessage(`Floor brush size set to ${validRadius === 1 ? '1x1' : validRadius === 2 ? '3x3' : '5x5'}!`, 'info');
        }
    }

    /**
     * Exits active Floor Swatch painting mode and returns to raw single/multi-tile stamp painting.
     */
    function exitActiveSurfaceSwatch() {
        if (!state.activeSurfaceMaterialId) return;
        const exitedId = state.activeSurfaceMaterialId;
        state.activeSurfaceMaterialId = null;
        if (state.activeMaterialId === exitedId) {
            state.activeMaterialId = null;
        }
        if (window.TileWeaver.terrainSwatches && typeof window.TileWeaver.terrainSwatches.renderTerrainSwatchesUI === 'function') {
            window.TileWeaver.terrainSwatches.renderTerrainSwatchesUI();
        }
        if (window.TileWeaver.viewport && typeof window.TileWeaver.viewport.updateContextualHUD === 'function') {
            window.TileWeaver.viewport.updateContextualHUD(state.currentTool);
        }
        drawTileset();
        drawMap();
    }

    /**
     * Registers click listeners on tool buttons and global keyboard shortcut listeners.
     */
    function initToolsUI() {
        // Register click listeners for all mapped tools
        Object.keys(TOOL_BUTTON_MAP).forEach(tool => {
            const config = TOOL_BUTTON_MAP[tool];
            const btn = document.getElementById(config.id);
            if (btn) {
                btn.addEventListener('click', () => selectTool(tool));
            }
        });

        // Category Tab click listeners
        CATEGORY_TABS.forEach(tab => {
            document.getElementById(`tool-tab-${tab}`)?.addEventListener('click', () => switchToolTab(tab, true));
        });

        // Terrain Brush Radius listeners
        [1, 2, 3].forEach(r => {
            document.getElementById(`btn-radius-${r}`)?.addEventListener('click', () => setTerrainBrushRadius(r));
            document.getElementById(`btn-surface-radius-${r}`)?.addEventListener('click', () => setSurfaceBrushRadius(r));
        });

        document.getElementById('btn-hud-surface-props')?.addEventListener('click', () => {
            const surfMat = typeof state.getActiveSurfaceMaterial === 'function' ? state.getActiveSurfaceMaterial() : null;
            if (surfMat && window.TileWeaver.materialProperties && typeof window.TileWeaver.materialProperties.openMaterialPropertiesModal === 'function') {
                window.TileWeaver.materialProperties.openMaterialPropertiesModal(surfMat);
            }
        });

        document.getElementById('btn-hud-surface-exit')?.addEventListener('click', () => {
            exitActiveSurfaceSwatch();
        });

        // Global Keyboard Hotkey Event Listener
        window.addEventListener('keydown', (e) => {
            // Guard: Ignore hotkeys while user is typing in text inputs or editable elements
            const activeTag = document.activeElement?.tagName;
            if (['INPUT', 'SELECT', 'TEXTAREA'].includes(activeTag) || document.activeElement?.isContentEditable) {
                return;
            }

            // Guard: Suppress editor tool shortcuts if any modal dialog overlay is currently visible
            if (isModalOpen()) {
                return;
            }

            // Undo / Redo Hotkeys
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                if (e.shiftKey) redo(); else undo();
                return;
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
                e.preventDefault();
                redo();
                return;
            }

            // Ctrl/Cmd + D: Duplicate currently selected map object
            if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd' && state.selectedObjectId) {
                if (window.TileWeaver.objectInspector && typeof window.TileWeaver.objectInspector.duplicateSelectedObject === 'function') {
                    e.preventDefault();
                    window.TileWeaver.objectInspector.duplicateSelectedObject();
                    return;
                }
            }

            // Viewport Zoom Hotkeys (Ctrl/Cmd + Plus, Minus, 0)
            if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+' || e.key === 'Add')) {
                e.preventDefault();
                if (window.TileWeaver.viewport && window.TileWeaver.viewport.setZoomLevel) {
                    window.TileWeaver.viewport.setZoomLevel(state.zoomLevel + 0.25);
                }
                return;
            }
            if ((e.ctrlKey || e.metaKey) && (e.key === '-' || e.key === '_' || e.key === 'Subtract')) {
                e.preventDefault();
                if (window.TileWeaver.viewport && window.TileWeaver.viewport.setZoomLevel) {
                    window.TileWeaver.viewport.setZoomLevel(state.zoomLevel - 0.25);
                }
                return;
            }
            if ((e.ctrlKey || e.metaKey) && (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0')) {
                e.preventDefault();
                if (window.TileWeaver.viewport && window.TileWeaver.viewport.resetZoom) {
                    window.TileWeaver.viewport.resetZoom();
                }
                return;
            }

            // Numeric Swatch HUD Ribbon Hotkeys 1-5
            if (['1', '2', '3', '4', '5'].includes(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
                if (window.TileWeaver.terrainSwatches && typeof window.TileWeaver.terrainSwatches.selectRibbonSlot === 'function') {
                    e.preventDefault();
                    window.TileWeaver.terrainSwatches.selectRibbonSlot(parseInt(e.key, 10) - 1);
                    return;
                }
            }

            // Bare +/- Zoom Hotkeys (without modifiers)
            if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '=' || e.key === '+')) {
                e.preventDefault();
                if (window.TileWeaver.viewport && window.TileWeaver.viewport.setZoomLevel) {
                    window.TileWeaver.viewport.setZoomLevel(state.zoomLevel + 0.25);
                }
                return;
            }
            if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '-' || e.key === '_')) {
                e.preventDefault();
                if (window.TileWeaver.viewport && window.TileWeaver.viewport.setZoomLevel) {
                    window.TileWeaver.viewport.setZoomLevel(state.zoomLevel - 0.25);
                }
                return;
            }

            // Walk-Dummy WASD / Arrow movement shield (`RT-12`): when `'walkDummy'` is active, route WASD & Arrow keys
            // to `walkDummyPreview` so pressing `A` or `W` walks the test character instead of switching tools!
            if (state.currentTool === 'walkDummy' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                if (e.key === 'Escape') {
                    selectTool('paint');
                    return;
                }
                if (window.TileWeaver.walkDummyPreview && typeof window.TileWeaver.walkDummyPreview.handleKeyDown === 'function') {
                    if (window.TileWeaver.walkDummyPreview.handleKeyDown(e)) {
                        return;
                    }
                }
            }

            // 2-Stage Escape Flow (`RT-10`):
            // Stage 0: Safely abort & roll back any mid-flight object translate/resize/shape drag without history pollution.
            // Stage 1: Disarm active object placement ghost and drop cleanly into `Select [O]` (`objectSelect`).
            // Stage 2: Clear `state.selectedObjectId` when already disarmed in object context.
            if (e.key === 'Escape' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                const objEngEsc = window.TileWeaver.objectInteraction;
                if (state.objectDragState && objEngEsc && typeof objEngEsc.abortActiveObjectDrag === 'function') {
                    e.preventDefault();
                    objEngEsc.abortActiveObjectDrag(state);
                    if (window.TileWeaver.tileProperties && typeof window.TileWeaver.tileProperties.renderTilePropertiesForm === 'function') {
                        window.TileWeaver.tileProperties.renderTilePropertiesForm();
                    }
                    drawMap();
                    return;
                }
                const activeTsEsc = state.tilesets && state.tilesets[state.activeTilesetIndex];
                const isArmedEsc = objEngEsc && typeof objEngEsc.isObjectStampArmed === 'function'
                    ? objEngEsc.isObjectStampArmed(state)
                    : Boolean(state.currentTool === 'objectPlace' && activeTsEsc && activeTsEsc.activeImageId);
                if (isArmedEsc || (state.currentTool === 'objectPlace' && activeTsEsc && activeTsEsc.isCollection)) {
                    e.preventDefault();
                    if (window.TileWeaver.tilesetManager && typeof window.TileWeaver.tilesetManager.disarmCollectionSelection === 'function') {
                        window.TileWeaver.tilesetManager.disarmCollectionSelection({ skipRedraw: true });
                    }
                    selectTool('objectSelect');
                    return;
                }
                if (state.selectedObjectId !== null && state.selectedObjectId !== undefined) {
                    e.preventDefault();
                    state.selectedObjectId = null;
                    if (window.TileWeaver.tileProperties && typeof window.TileWeaver.tileProperties.renderTilePropertiesForm === 'function') {
                        window.TileWeaver.tileProperties.renderTilePropertiesForm();
                    }
                    drawMap();
                    return;
                }
            }

            // Focus-Gated `Tab` / `Shift+Tab` Overlapping Object Cycling (`RT-10` — preserves WCAG keyboard focus traversal on UI controls)
            if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
                const mapCanvasEl = document.getElementById('map-canvas');
                const isCanvasFocus = !activeTag || activeTag === 'BODY' || document.activeElement === mapCanvasEl;
                const objEngTab = window.TileWeaver.objectInteraction;
                if (isCanvasFocus && state.hoverCol >= 0 && objEngTab && typeof objEngTab.cycleOverlappingObjectAtPixel === 'function') {
                    const cycled = objEngTab.cycleOverlappingObjectAtPixel(state, state.hoverPixelX, state.hoverPixelY, Boolean(e.shiftKey));
                    if (cycled && cycled.nextHit) {
                        e.preventDefault();
                        if (window.TileWeaver.tilesetManager && typeof window.TileWeaver.tilesetManager.disarmCollectionSelection === 'function') {
                            window.TileWeaver.tilesetManager.disarmCollectionSelection({ skipInspector: true, skipRedraw: true });
                        }
                        state.selectedObjectId = cycled.nextHit.obj.id;
                        state.inspectorTargetMode = 'object';
                        state.activeLayerIndex = cycled.nextHit.layerIndex;
                        if (state.currentTool === 'objectPlace') {
                            selectTool('objectSelect');
                        }
                        if (window.TileWeaver.layerManager && typeof window.TileWeaver.layerManager.renderLayersList === 'function') {
                            window.TileWeaver.layerManager.renderLayersList();
                        }
                        if (window.TileWeaver.tileProperties && typeof window.TileWeaver.tileProperties.renderTilePropertiesForm === 'function') {
                            window.TileWeaver.tileProperties.renderTilePropertiesForm();
                        }
                        drawMap();
                        return;
                    }
                }
            }

            // Coalesced Arrow-Key Selected Object Nudging (`1px` fine nudge, `Shift + Arrow` grid-step nudge, `600ms` undo coalescing)
            if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key) &&
                !e.ctrlKey && !e.metaKey && !e.altKey &&
                state.selectedObjectId && state.currentTool !== 'walkDummy') {
                const selRef = window.TileWeaver.objectInspector && typeof window.TileWeaver.objectInspector.getSelectedObjectRef === 'function'
                    ? window.TileWeaver.objectInspector.getSelectedObjectRef()
                    : null;
                if (selRef && selRef.obj && (!selRef.layer || !selRef.layer.locked)) {
                    e.preventDefault();
                    const now = Date.now();
                    if (lastArrowNudgeObjectId !== selRef.obj.id || (now - lastArrowNudgeTimestamp) > 600) {
                        if (window.TileWeaver.history && typeof window.TileWeaver.history.pushHistoryState === 'function') {
                            window.TileWeaver.history.pushHistoryState();
                        }
                    }
                    lastArrowNudgeObjectId = selRef.obj.id;
                    lastArrowNudgeTimestamp = now;

                    const step = e.shiftKey
                        ? ((window.TileWeaver.rendering && typeof window.TileWeaver.rendering.getObjectSnapStep === 'function')
                            ? window.TileWeaver.rendering.getObjectSnapStep()
                            : (state.TILE_SIZE || 32))
                        : 1;
                    if (e.key === 'ArrowLeft') selRef.obj.x = Math.round((selRef.obj.x || 0) - step);
                    else if (e.key === 'ArrowRight') selRef.obj.x = Math.round((selRef.obj.x || 0) + step);
                    else if (e.key === 'ArrowUp') selRef.obj.y = Math.round((selRef.obj.y || 0) - step);
                    else if (e.key === 'ArrowDown') selRef.obj.y = Math.round((selRef.obj.y || 0) + step);

                    state.isDirty = true;
                    state.highGrassRevision = (state.highGrassRevision || 0) + 1;
                    if (window.TileWeaver.tileProperties && typeof window.TileWeaver.tileProperties.renderTilePropertiesForm === 'function') {
                        window.TileWeaver.tileProperties.renderTilePropertiesForm();
                    }
                    drawMap();
                    return;
                }
            }

            // Convenience Shift+W shortcut for Walk Dummy (preserves bare [W] for Wallpaper [W]!)
            if (!e.ctrlKey && !e.metaKey && !e.altKey && e.shiftKey && e.key.toLowerCase() === 'w') {
                e.preventDefault();
                selectTool('walkDummy');
                return;
            }

            // Tool Shortcuts (strictly unmodified single keys so Ctrl+A / Ctrl+R / Ctrl+P are never hijacked)
            if (!e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
                switch (e.key.toLowerCase()) {
                    case 'p': selectTool('paint'); break;
                    case 'a': selectTool('autotile'); break;
                    case 'n': selectTool('animtile'); break;
                    case 'm': selectTool('animtile'); break;
                    case 'b': selectTool('bucket'); break;
                    case 'l': selectTool('line'); break;
                    case 'r': selectTool('rect'); break;
                    case 'e': selectTool('erase'); break;
                    case 'i': selectTool('picker'); break;
                    case 't': selectTool('terrain'); break;
                    case 'c': selectTool('cliff'); break;
                    case 'w': selectTool('wallpaper'); break;
                    case 'd': selectTool('walkDummy'); break;
                    case 'o': selectTool('objectSelect'); break;
                    case 'g':
                        if (window.TileWeaver.viewport && typeof window.TileWeaver.viewport.toggleObjectSnapToGrid === 'function') {
                            window.TileWeaver.viewport.toggleObjectSnapToGrid();
                        } else {
                            state.objectSnapToGrid = !state.objectSnapToGrid;
                            drawMap();
                        }
                        break;
                    case '[': {
                        const surfMat = typeof state.getActiveSurfaceMaterial === 'function' ? state.getActiveSurfaceMaterial() : null;
                        if (surfMat && state.currentTool === 'paint') {
                            setSurfaceBrushRadius((state.surfaceBrushRadius || 1) - 1);
                        } else if (state.currentTool === 'terrain' || state.currentTool === 'cliff') {
                            setTerrainBrushRadius((state.terrainBrushRadius || 1) - 1);
                        }
                        break;
                    }
                    case ']': {
                        const surfMat = typeof state.getActiveSurfaceMaterial === 'function' ? state.getActiveSurfaceMaterial() : null;
                        if (surfMat && state.currentTool === 'paint') {
                            setSurfaceBrushRadius((state.surfaceBrushRadius || 1) + 1);
                        } else if (state.currentTool === 'terrain' || state.currentTool === 'cliff') {
                            setTerrainBrushRadius((state.terrainBrushRadius || 1) + 1);
                        }
                        break;
                    }
                }
            }

            // Momentary Alt-key Lower/Erase modifier for 2.5D Cliff Sculpt & Wallpaper Brushes
            if ((state.currentTool === 'cliff' || state.currentTool === 'wallpaper') && e.key === 'Alt') {
                e.preventDefault();
            }
            if ((e.altKey || e.key === 'Alt') && !state.isAltPressed) {
                state.isAltPressed = true;
                if (window.TileWeaver.cliffBrushHud && typeof window.TileWeaver.cliffBrushHud.syncCliffBrushHudUI === 'function') {
                    window.TileWeaver.cliffBrushHud.syncCliffBrushHudUI();
                }
                if (window.TileWeaver.wallpaperBrushHud && typeof window.TileWeaver.wallpaperBrushHud.syncWallpaperBrushHudUI === 'function') {
                    window.TileWeaver.wallpaperBrushHud.syncWallpaperBrushHudUI();
                }
                drawMap();
            }

            // Delete / Backspace key to remove selected object
            if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedObjectId) {
                if (window.TileWeaver.objectInspector && window.TileWeaver.objectInspector.deleteSelectedObject) {
                    window.TileWeaver.objectInspector.deleteSelectedObject();
                }
            }

            // Spacebar Pan Mode Keydown (Prevent page scroll + guard against OS auto-repeat)
            if (e.code === 'Space') {
                e.preventDefault();
                if (e.repeat) return;
                state.isSpacePressed = true;
                document.getElementById('map-container')?.classList.add('cursor-grab');
            }
            if ((e.shiftKey || e.key === 'Shift') && !state.isShiftPressed) {
                state.isShiftPressed = true;
                if (window.TileWeaver.viewport && typeof window.TileWeaver.viewport.onSnapModifierChanged === 'function') {
                    window.TileWeaver.viewport.onSnapModifierChanged();
                } else {
                    drawMap();
                }
            }
            if (e.ctrlKey || e.metaKey || e.key === 'Control' || e.key === 'Meta') {
                state.isCtrlPressed = true;
                if (state.isDrawing && state.strokeAnchorCol === -1 && state.hoverCol >= 0) {
                    state.strokeAnchorCol = state.hoverCol;
                    state.strokeAnchorRow = state.hoverRow;
                }
            }
        });

        window.addEventListener('keyup', (e) => {
            if (window.TileWeaver.walkDummyPreview && typeof window.TileWeaver.walkDummyPreview.handleKeyUp === 'function') {
                window.TileWeaver.walkDummyPreview.handleKeyUp(e);
            }
            if (e.code === 'Space') {
                state.isSpacePressed = false;
                state.isPanning = false;
                const container = document.getElementById('map-container');
                if (container) {
                    container.classList.remove('cursor-grab', 'cursor-grabbing');
                }
            }
            if ((e.key === 'Shift' || !e.shiftKey) && state.isShiftPressed) {
                state.isShiftPressed = false;
                if (window.TileWeaver.viewport && typeof window.TileWeaver.viewport.onSnapModifierChanged === 'function') {
                    window.TileWeaver.viewport.onSnapModifierChanged();
                } else {
                    drawMap();
                }
            }
            if ((e.key === 'Alt' || !e.altKey) && state.isAltPressed) {
                state.isAltPressed = false;
                if (window.TileWeaver.cliffBrushHud && typeof window.TileWeaver.cliffBrushHud.syncCliffBrushHudUI === 'function') {
                    window.TileWeaver.cliffBrushHud.syncCliffBrushHudUI();
                }
                if (window.TileWeaver.wallpaperBrushHud && typeof window.TileWeaver.wallpaperBrushHud.syncWallpaperBrushHudUI === 'function') {
                    window.TileWeaver.wallpaperBrushHud.syncWallpaperBrushHudUI();
                }
                drawMap();
            }
            if (e.key === 'Control' || e.key === 'Meta' || (!e.ctrlKey && !e.metaKey)) {
                state.isCtrlPressed = false;
                if (state.isDrawing) {
                    state.strokeAxisLock = null;
                    if (state.hoverCol >= 0) {
                        state.strokeAnchorCol = state.hoverCol;
                        state.strokeAnchorRow = state.hoverRow;
                    }
                }
            }
        });

        window.addEventListener('blur', () => {
            const hadShift = state.isShiftPressed;
            state.isSpacePressed = false;
            state.isPanning = false;
            state.isShiftPressed = false;
            state.isCtrlPressed = false;
            state.isAltPressed = false;
            if (hadShift && window.TileWeaver.viewport && typeof window.TileWeaver.viewport.syncObjectSnapHudUI === 'function') {
                window.TileWeaver.viewport.syncObjectSnapHudUI();
            }
            if (window.TileWeaver.cliffBrushHud && typeof window.TileWeaver.cliffBrushHud.syncCliffBrushHudUI === 'function') {
                window.TileWeaver.cliffBrushHud.syncCliffBrushHudUI();
            }
            if (window.TileWeaver.wallpaperBrushHud && typeof window.TileWeaver.wallpaperBrushHud.syncWallpaperBrushHudUI === 'function') {
                window.TileWeaver.wallpaperBrushHud.syncWallpaperBrushHudUI();
            }
            const container = document.getElementById('map-container');
            if (container) {
                container.classList.remove('cursor-grab', 'cursor-grabbing');
            }
        });

        updateToolTabStates();
    }

    // Expose tools manager on window.TileWeaver namespace
    window.TileWeaver.tools = {
        selectTool,
        switchToolTab,
        updateToolTabStates,
        setTerrainBrushRadius,
        setSurfaceBrushRadius,
        exitActiveSurfaceSwatch,
        TOOL_BUTTON_MAP,
        initToolsUI
    };
})();
