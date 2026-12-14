/**
 * @fileoverview walkDummyPreview.js - Interactive Map Walk-Dummy Wading & 2.5D Cliff Occlusion Preview + 16px Grass Overlay
 * @subsystem Canvas Rendering & Viewport Engine / Interactive Wading & Depth-Sort Inspector
 * @archetype ZeroChunkInvalidation-ForegroundMicroOverdrawController
 * @frameBudget <= 0.04ms per frame when active (`3x4`-cell clipped Foreground Micro-Overdraw); 0.00ms when idle
 * @coordinateSpace WorldMapPX `(dummy.x, dummy.y)` -> SubGrid16 `(sx, sy)` -> Interleaved Depth Band `Z*100 + 20..55`
 * @stateInvariants Mutates ONLY transient `state.walkDummy` and `state.showHighGrass`; NEVER mutates `state.mapLayers`,
 *                  NEVER invalidates `rendering.js`'s `512x512` `layerChunkCache`, and NEVER pollutes Undo/Redo history!
 * @exportCompatibility Mirrors `TileWeaverPhaser.js` + `TileWeaverHighGrass.js` depth bands and wading styles 1:1.
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * FOREGROUND MICRO-OVERDRAW ARCHITECTURE (`RT-09` — 100% `TileWeaverPhaser` Truth-Parity):
 *
 *   1. `rendering.js` blits its cached `512x512` static tile chunks at 60 FPS (0 chunk rebuilds as dummy moves!).
 *   2. `renderWalkDummyPass(mapCtx)` computes:
 *        • `elev  = resolveDummyElevation(nav, dummy)` (`z`, `renderZ`, `inShadow`, `isBehindOverhang`, `isOnStairs`)
 *        • `depth = computeEntityDepth(dummy.y, elev.renderZ, mapHeightPx)`  (using real `mapHeight * TILE_SIZE`!)
 *        • `wade  = highGrassEngine.resolveEntityWadingState(hgGrid, dummy.x, dummy.y, ...)`
 *   3. Draws the pixel-art Walk-Dummy sprite (with cliff shadow tint `#dbeafe` and Mode B opaque-tile `crown` / `crop` /
 *      `translucent` lower-body occlusion).
 *   4. Clips `mapCtx` strictly to the dummy's bounding box (`[dummyLeft - 4 .. dummyRight + 4]`) and re-blits ONLY
 *      foreground `16x16` sub-quadrants within the `3x4` overlapped cells whose Phaser depth > `dummyDepth`:
 *        • Mode A transparent-cutout High Grass sub-tiles at `z === elev.z` overlapping `[yFeet - wade.depthPx .. yFeet]`
 *        • 2.5D Cliff & Walk-Under Archway overhang sub-passes (`upper_walls +56`, `tops +60`, `tops_decor +65`, or `Z_wall > Z`)
 *        • Y-sorted `objectgroup` GID props whose `objDepth > dummyDepth`
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined'
        ? window
        : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;

    const DUMMY_ARCHETYPES = Object.freeze({
        hero_32x48: Object.freeze({ label: 'Hero (32x48)', width: 28, height: 44, bodyW: 14, bodyH: 10, speedPxPerSec: 132 }),
        tastytails_64x160: Object.freeze({ label: 'TastyTails (64x160)', width: 64, height: 160, bodyW: 26, bodyH: 18, speedPxPerSec: 158, isTastyTails: true }),
        mount_48x64: Object.freeze({ label: 'Mount (48x64)', width: 48, height: 64, bodyW: 22, bodyH: 14, speedPxPerSec: 148 }),
        villager_32x32: Object.freeze({ label: 'Villager (32x32)', width: 24, height: 32, bodyW: 12, bodyH: 10, speedPxPerSec: 118 }),
        critter_16x16: Object.freeze({ label: 'Critter (16x16)', width: 16, height: 16, bodyW: 10, bodyH: 8, speedPxPerSec: 105 })
    });

    // Jagged 16-column blade tip height profile (normalized 0.45..1.00) eliminating RPG Maker flat guillotine lines
    const JAGGED_BLADE_PROFILE_16 = Object.freeze([
        0.58, 0.85, 1.00, 0.64, 0.46, 0.78, 0.96, 0.62,
        0.50, 0.88, 0.98, 0.70, 0.48, 0.82, 0.94, 0.60
    ]);

    const heldMoveKeys = new Set();
    let walkRafId = null;
    let lastTickMs = 0;
    let stepPhase = 0;

    let _cachedNavSig = '';
    let _cachedNavGrid = null;

    function ensureDummyState(st) {
        if (!st) return null;
        if (!st.walkDummy || typeof st.walkDummy !== 'object') {
            st.walkDummy = {
                x: 160,
                y: 160,
                z: 0,
                renderZ: 0,
                arcOffsetY: 0,
                preset: 'hero_32x48',
                wadeStyle: 'crown',
                collideWorld: false,
                isDragging: false,
                facing: 'south',
                hopState: null
            };
        }
        const tileSize = st.TILE_SIZE || 32;
        const maxW = Math.max(tileSize, (st.mapWidth || 30) * tileSize);
        const maxH = Math.max(tileSize, (st.mapHeight || 20) * tileSize);
        st.walkDummy.x = Math.max(6, Math.min(maxW - 6, Number(st.walkDummy.x) || Math.min(160, maxW * 0.5)));
        st.walkDummy.y = Math.max(8, Math.min(maxH - 2, Number(st.walkDummy.y) || Math.min(160, maxH * 0.5)));
        return st.walkDummy;
    }

    function getArchetype(preset) {
        return DUMMY_ARCHETYPES[preset] || DUMMY_ARCHETYPES.hero_32x48;
    }

    function getCachedEditorNav16(st) {
        const navComp = root.TileWeaver.cliffNavCompiler;
        if (!st || !navComp || typeof navComp.compileMapCliffNav16 !== 'function') return null;
        const layers = Array.isArray(st.mapLayers) ? st.mapLayers : [];
        let layerOrderSig = '';
        for (let i = 0; i < layers.length; i++) {
            const l = layers[i];
            if (l) layerOrderSig += `${l.id || i}:${l.visible !== false ? 1 : 0},`;
        }
        const sig = [
            st.mapWidth,
            st.mapHeight,
            st.TILE_SIZE,
            st.cliffBrushHeight,
            st.terrainVerticesRevision || 0,
            st.elevationVerticesRevision || 0,
            st.wallpapersRevision || 0,
            st.structureRevision || 0,
            st.highGrassRevision || 0,
            layerOrderSig
        ].join(':');
        if (_cachedNavGrid && _cachedNavSig === sig) {
            return _cachedNavGrid;
        }
        _cachedNavGrid = navComp.compileMapCliffNav16();
        _cachedNavSig = sig;
        return _cachedNavGrid;
    }

    // =========================================================================
    // SECTION 1: ELEVATION, DEPTH BAND & OPTIONAL 16px SWEPT AABB PHYSICS
    // =========================================================================

    function computeEntityDepthExact(yFeet, renderZ, mapHeightPx) {
        const safeMapH = Math.max(32, Number(mapHeightPx) || 3200);
        const clampedY = Math.max(0, Math.min(safeMapH, Number(yFeet) || 0));
        return renderZ * 100 + 20 + (clampedY / (safeMapH + 1)) * 35;
    }

    function computeCompanionPassDepthExact(elevationZ, cliffPass) {
        const z = Math.max(0, elevationZ | 0);
        if (cliffPass === 'ground_overlay') return 5;
        if (cliffPass === 'walls') return Math.max(0, z - 1) * 100 + 10;
        if (cliffPass === 'lips') return Math.max(0, z - 1) * 100 + 15;
        if (cliffPass === 'upper_walls') return Math.max(0, z - 1) * 100 + 56;
        if (cliffPass === 'tops') return Math.max(0, z - 1) * 100 + 60;
        if (cliffPass === 'tops_decor') return Math.max(0, z - 1) * 100 + 65;
        return z * 100;
    }

    function resolveDummyElevation(nav, dummy, spriteHeight) {
        if (root.TileWeaverCliffNav && typeof root.TileWeaverCliffNav.resolveEntityElevation === 'function' && nav) {
            return root.TileWeaverCliffNav.resolveEntityElevation(nav, dummy.x, dummy.y - 4, dummy.z || 0, spriteHeight);
        }
        if (!nav || !nav.data) {
            return { z: 0, renderZ: 0, inShadow: false, isBehindOverhang: false, isOnStairs: false, isFullyOccluded: false };
        }
        const stSize = Math.max(1, nav.subTileSize || 16);
        const sx = Math.max(0, Math.min(nav.width - 1, Math.floor(dummy.x / stSize)));
        const sy = Math.max(0, Math.min(nav.height - 1, Math.floor(Math.max(0, dummy.y - 2) / stSize)));
        const w = nav.data[sy * nav.width + sx] || 0;
        const upZ = w & 0x0F;
        const lowZ = (w & 0xF0) >>> 4;
        const upBlocked = Boolean(w & (1 << 8));
        const trans = (w & 0x1C00) >>> 10;
        const inShadow = Boolean(w & (1 << 13));
        const isStair = trans === 1 || trans === 2 || trans === 3;

        let z = dummy.z || 0;
        if (!dummy.collideWorld) {
            // In Free Ghost mode, snap naturally to walkable plateau top or behind-cliff pocket under the feet!
            if (upZ > lowZ) {
                z = upBlocked ? lowZ : (Math.abs((dummy.z || 0) - lowZ) <= Math.abs((dummy.z || 0) - upZ) && !upBlocked ? dummy.z : upZ);
                if (upBlocked) z = lowZ;
            } else {
                z = upZ;
            }
        } else if (isStair) {
            z = Math.abs((dummy.z || 0) - upZ) < Math.abs((dummy.z || 0) - lowZ) ? upZ : lowZ;
        } else if (upZ === lowZ) {
            z = upZ;
        } else if (z > lowZ) {
            z = upZ;
        } else {
            z = lowZ;
        }
        const behind = upZ > lowZ && z <= lowZ;
        return {
            z,
            renderZ: isStair ? (lowZ + (upZ - lowZ) * 0.5) : z,
            inShadow: inShadow || behind,
            isBehindOverhang: behind,
            isOnStairs: isStair,
            isFullyOccluded: false
        };
    }

    function isSubCellBlockedForDummy(nav, sx, sy, minAllowedZ, maxAllowedZ) {
        if (!nav || !nav.data) return false;
        if (sx < 0 || sy < 0 || sx >= nav.width || sy >= nav.height) return true;
        const w = nav.data[sy * nav.width + sx] || 0;
        const upZ = w & 0x0F;
        const lowZ = (w & 0xF0) >>> 4;
        const trans = (w & 0x1C00) >>> 10;
        if (trans === 1 || trans === 2 || trans === 3) {
            return maxAllowedZ < lowZ || minAllowedZ > upZ;
        }
        if (upZ > lowZ) {
            if (lowZ >= minAllowedZ && lowZ <= maxAllowedZ && !(w & (1 << 9))) return false;
            if (upZ >= minAllowedZ && upZ <= maxAllowedZ && !(w & (1 << 8))) return false;
            return true;
        }
        if (upZ < minAllowedZ || upZ > maxAllowedZ) return true;
        return Boolean(w & (1 << 8));
    }

    function isFootBoxBlocked(nav, footCenterX, footBottomY, bodyW, bodyH, z) {
        if (!nav || !nav.data) return false;
        const stSize = Math.max(1, nav.subTileSize || 16);
        const x0 = Math.floor((footCenterX - bodyW * 0.5 + 1) / stSize);
        const x1 = Math.floor((footCenterX + bodyW * 0.5 - 1) / stSize);
        const y0 = Math.floor((footBottomY - bodyH + 1) / stSize);
        const y1 = Math.floor((footBottomY - 1) / stSize);

        // Expand allowed Z band across `[lowZ .. upZ]` whenever the foot box overlaps a staircase tread (`trans = 1..3`)
        // so stepping off the top/bottom of stairs onto the adjacent plateau/lowland never snags on `z !== upZ`!
        let minAllowedZ = z;
        let maxAllowedZ = z;
        for (let sy = y0; sy <= y1; sy++) {
            if (sy < 0 || sy >= nav.height) continue;
            for (let sx = x0; sx <= x1; sx++) {
                if (sx < 0 || sx >= nav.width) continue;
                const w = nav.data[sy * nav.width + sx] || 0;
                const trans = (w & 0x1C00) >>> 10;
                if (trans === 1 || trans === 2 || trans === 3) {
                    const upZ = w & 0x0F;
                    const lowZ = (w & 0xF0) >>> 4;
                    if (z >= lowZ && z <= upZ) {
                        minAllowedZ = Math.min(minAllowedZ, lowZ);
                        maxAllowedZ = Math.max(maxAllowedZ, upZ);
                    }
                }
            }
        }

        for (let sy = y0; sy <= y1; sy++) {
            for (let sx = x0; sx <= x1; sx++) {
                if (isSubCellBlockedForDummy(nav, sx, sy, minAllowedZ, maxAllowedZ)) return true;
            }
        }
        return false;
    }

    function evaluateFallbackLedgeHop(nav, dummy, arch, dx, dy, dtMs) {
        if (!nav || !nav.data) return null;
        const stSize = Math.max(1, nav.subTileSize || 16);
        const cx = dummy.x;
        const cy = dummy.y - arch.bodyH * 0.5;
        const sx = Math.max(0, Math.min(nav.width - 1, Math.floor(cx / stSize)));
        const sy = Math.max(0, Math.min(nav.height - 1, Math.floor(cy / stSize)));
        const w = nav.data[sy * nav.width + sx] || 0;
        const trans = (w & 0x1C00) >>> 10;
        const upZ = w & 0x0F;

        let stepX = 0, stepY = 0;
        if (trans === 5 && dy > 0.05) {
            stepY = 1;
        } else if (trans === 6 && dx > 0.05) {
            stepX = 1;
        } else if (trans === 7 && dx < -0.05) {
            stepX = -1;
        } else {
            dummy._ledgeHoldMs = 0;
            return null;
        }
        if ((dummy.z || 0) !== upZ) {
            dummy._ledgeHoldMs = 0;
            return null;
        }

        dummy._ledgeHoldMs = (dummy._ledgeHoldMs || 0) + dtMs;
        if (dummy._ledgeHoldMs < 90) return null;
        dummy._ledgeHoldMs = 0;

        const maxScan = stepX !== 0 ? 3 : Math.min(nav.height, 64);
        for (let dist = 1; dist <= maxScan; dist++) {
            const landSx = sx + stepX * dist;
            const landSy = sy + stepY * dist;
            if (landSx < 0 || landSy < 0 || landSx >= nav.width || landSy >= nav.height) break;
            const lw = nav.data[landSy * nav.width + landSx] || 0;
            const lUpZ = lw & 0x0F;
            const lLowZ = (lw & 0xF0) >>> 4;
            if (stepY > 0 && lUpZ >= upZ) continue;
            const candZ = lUpZ > lLowZ ? lLowZ : lUpZ;
            const candBlocked = lUpZ > lLowZ ? Boolean(lw & (1 << 9)) : Boolean(lw & (1 << 8));
            if (candZ < upZ && !candBlocked) {
                const tx = stepX !== 0
                    ? (stepX > 0 ? landSx * stSize + arch.bodyW * 0.5 + 2 : (landSx + 1) * stSize - arch.bodyW * 0.5 - 2)
                    : dummy.x;
                const ty = stepY !== 0
                    ? (landSy * stSize + arch.bodyH + Math.max(1, (stSize - arch.bodyH) * 0.5))
                    : dummy.y;
                if (!isFootBoxBlocked(nav, tx, ty, arch.bodyW, arch.bodyH, candZ)) {
                    return {
                        startX: dummy.x,
                        startY: dummy.y,
                        targetX: tx,
                        targetY: ty,
                        startZ: upZ,
                        targetZ: candZ,
                        elapsedMs: 0,
                        durationMs: 260,
                        arcHeightPx: 18
                    };
                }
            }
        }
        return null;
    }

    function moveDummyByDelta(dx, dy, dtMs = 16) {
        const st = getState();
        const dummy = ensureDummyState(st);
        if (!dummy) return;

        const arch = getArchetype(dummy.preset);
        const tileSize = st.TILE_SIZE || 32;
        const maxW = Math.max(tileSize, (st.mapWidth || 30) * tileSize);
        const maxH = Math.max(tileSize, (st.mapHeight || 20) * tileSize);

        if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) {
            stepPhase = (stepPhase + Math.hypot(dx, dy) * 0.22) % (Math.PI * 2);
            if (Math.abs(dx) >= Math.abs(dy)) dummy.facing = dx > 0 ? 'east' : 'west';
            else dummy.facing = dy > 0 ? 'south' : 'north';
        }

        const nav = getCachedEditorNav16(st);

        // Handle active airborne cliff ledge hop arc
        if (dummy.hopState) {
            const hop = dummy.hopState;
            hop.elapsedMs = Math.min(hop.durationMs, hop.elapsedMs + dtMs);
            const u = hop.durationMs > 0 ? hop.elapsedMs / hop.durationMs : 1;
            dummy.x = hop.startX + (hop.targetX - hop.startX) * u;
            dummy.y = hop.startY + (hop.targetY - hop.startY) * u;
            dummy.arcOffsetY = -4 * hop.arcHeightPx * u * (1 - u);
            dummy.z = u >= 1 ? hop.targetZ : hop.startZ;
            dummy.renderZ = u >= 1 ? hop.targetZ : (hop.startZ + (hop.targetZ - hop.startZ) * (u * 0.45));
            if (u >= 1) {
                dummy.arcOffsetY = 0;
                dummy.hopState = null;
            }
            syncWalkDummyHudUI();
            return;
        }

        dummy.arcOffsetY = 0;

        if (!dummy.collideWorld || !nav) {
            dummy.x = Math.max(6, Math.min(maxW - 6, dummy.x + dx));
            dummy.y = Math.max(8, Math.min(maxH - 2, dummy.y + dy));
            const elev = resolveDummyElevation(nav, dummy, arch.height);
            dummy.z = elev.z;
            dummy.renderZ = elev.renderZ;
            syncWalkDummyHudUI();
            return;
        }

        // Use full `TileWeaverCliffNav.stepSweptAABB` when loaded, else built-in sub-grid AABB slide + ledge check
        if (root.TileWeaverCliffNav && typeof root.TileWeaverCliffNav.stepSweptAABB === 'function') {
            const body = {
                x: dummy.x - arch.bodyW * 0.5,
                y: dummy.y - arch.bodyH,
                width: arch.bodyW,
                height: arch.bodyH,
                z: dummy.z || 0,
                _ledgeHoldMs: dummy._ledgeHoldMs || 0
            };
            root.TileWeaverCliffNav.stepSweptAABB(nav, body, dx, dy, { spriteHeight: arch.height });
            dummy.x = Math.max(6, Math.min(maxW - 6, body.x + arch.bodyW * 0.5));
            dummy.y = Math.max(8, Math.min(maxH - 2, body.y + arch.bodyH));
            dummy.z = body.z;
            dummy.renderZ = typeof body.renderZ === 'number' ? body.renderZ : body.z;

            if (typeof root.TileWeaverCliffNav.evaluateLedgeHopTrigger === 'function') {
                const hop = root.TileWeaverCliffNav.evaluateLedgeHopTrigger(nav, body, dx, dy, dtMs, { holdThresholdMs: 90 });
                dummy._ledgeHoldMs = body._ledgeHoldMs || 0;
                if (hop) {
                    dummy.hopState = {
                        startX: dummy.x,
                        startY: dummy.y,
                        targetX: hop.targetX + arch.bodyW * 0.5,
                        targetY: hop.targetY + arch.bodyH,
                        startZ: hop.startZ,
                        targetZ: hop.targetZ,
                        elapsedMs: 0,
                        durationMs: hop.durationMs || 260,
                        arcHeightPx: hop.arcHeightPx || 18
                    };
                }
            }
            syncWalkDummyHudUI();
            return;
        }

        const candX = Math.max(6, Math.min(maxW - 6, dummy.x + dx));
        const movedX = !isFootBoxBlocked(nav, candX, dummy.y, arch.bodyW, arch.bodyH, dummy.z || 0);
        if (movedX) {
            dummy.x = candX;
        }
        const candY = Math.max(8, Math.min(maxH - 2, dummy.y + dy));
        const movedY = !isFootBoxBlocked(nav, dummy.x, candY, arch.bodyW, arch.bodyH, dummy.z || 0);
        if (movedY) {
            dummy.y = candY;
        }
        const elev = resolveDummyElevation(nav, dummy, arch.height);
        dummy.z = elev.z;
        dummy.renderZ = elev.renderZ;
        if ((!movedX && Math.abs(dx) > 0.1) || (!movedY && Math.abs(dy) > 0.1)) {
            const hop = evaluateFallbackLedgeHop(nav, dummy, arch, dx, dy, dtMs);
            if (hop) dummy.hopState = hop;
        } else {
            dummy._ledgeHoldMs = 0;
        }
        syncWalkDummyHudUI();
    }

    // =========================================================================
    // SECTION 2: POINTER & KEYBOARD CONTROLLERS (ZERO IDLE CPU)
    // =========================================================================

    function handlePointerDown(pixelX, pixelY, evt) {
        if (evt && evt.button !== undefined && evt.button !== 0) return;
        const st = getState();
        const dummy = ensureDummyState(st);
        if (!dummy) return;
        dummy.isDragging = true;
        dummy.hopState = null;
        dummy.arcOffsetY = 0;
        if (!dummy.collideWorld) {
            const dx = pixelX - dummy.x;
            const dy = pixelY - dummy.y;
            moveDummyByDelta(dx, dy, 16);
        } else {
            const dx = Math.max(-24, Math.min(24, pixelX - dummy.x));
            const dy = Math.max(-24, Math.min(24, pixelY - dummy.y));
            moveDummyByDelta(dx, dy, 16);
        }
    }

    function handlePointerMove(pixelX, pixelY) {
        const st = getState();
        const dummy = ensureDummyState(st);
        if (!dummy || !dummy.isDragging) return;
        if (!dummy.collideWorld) {
            moveDummyByDelta(pixelX - dummy.x, pixelY - dummy.y, 16);
        } else {
            const dx = Math.max(-16, Math.min(16, pixelX - dummy.x));
            const dy = Math.max(-16, Math.min(16, pixelY - dummy.y));
            moveDummyByDelta(dx, dy, 16);
        }
    }

    function handlePointerUp() {
        const st = getState();
        if (st && st.walkDummy) {
            st.walkDummy.isDragging = false;
        }
    }

    function normalizeWalkKey(key) {
        const k = String(key || '').toLowerCase();
        if (k === 'w' || k === 'arrowup') return 'up';
        if (k === 's' || k === 'arrowdown') return 'down';
        if (k === 'a' || k === 'arrowleft') return 'left';
        if (k === 'd' || k === 'arrowright') return 'right';
        return '';
    }

    function scheduleWalkLoop() {
        if (walkRafId !== null) return;
        const raf = typeof requestAnimationFrame === 'function'
            ? requestAnimationFrame
            : (root && typeof root.requestAnimationFrame === 'function' ? root.requestAnimationFrame : null);
        if (!raf) return;

        lastTickMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const stepFn = () => {
            walkRafId = null;
            const st = getState();
            if (!st || st.currentTool !== 'walkDummy') {
                heldMoveKeys.clear();
                return;
            }
            const dummy = ensureDummyState(st);
            const nowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            const dtMs = Math.max(4, Math.min(50, nowMs - lastTickMs));
            lastTickMs = nowMs;

            let ix = 0;
            let iy = 0;
            if (heldMoveKeys.has('left')) ix -= 1;
            if (heldMoveKeys.has('right')) ix += 1;
            if (heldMoveKeys.has('up')) iy -= 1;
            if (heldMoveKeys.has('down')) iy += 1;

            if (ix !== 0 && iy !== 0) {
                ix *= Math.SQRT1_2;
                iy *= Math.SQRT1_2;
            }

            if (ix !== 0 || iy !== 0 || (dummy && dummy.hopState)) {
                const arch = getArchetype(dummy.preset);
                const dist = arch.speedPxPerSec * (dtMs / 1000);
                moveDummyByDelta(ix * dist, iy * dist, dtMs);
                if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.drawMap === 'function') {
                    root.TileWeaver.rendering.drawMap();
                }
                walkRafId = raf(stepFn);
            }
        };
        walkRafId = raf(stepFn);
    }

    /**
     * Handles WASD / Arrow movement keys while `state.currentTool === 'walkDummy'`.
     * Returns `true` when consumed so `tools.js` never triggers `Autotile [A]` or `Wallpaper [W]` (`RT-12`)!
     */
    function handleKeyDown(e) {
        const st = getState();
        if (!st || st.currentTool !== 'walkDummy' || !e) return false;
        if (e.ctrlKey || e.metaKey || e.altKey) return false;
        const dir = normalizeWalkKey(e.key);
        if (!dir) return false;
        if (typeof e.preventDefault === 'function') e.preventDefault();

        const wasEmpty = heldMoveKeys.size === 0;
        heldMoveKeys.add(dir);

        // Apply an immediate crisp step on initial keydown (essential for headless tests & single-tap micro-nudges!)
        if (!e.repeat || wasEmpty) {
            const dummy = ensureDummyState(st);
            const arch = getArchetype(dummy.preset);
            const stepPx = Math.max(2, Math.round(arch.speedPxPerSec * 0.035));
            const dx = dir === 'left' ? -stepPx : (dir === 'right' ? stepPx : 0);
            const dy = dir === 'up' ? -stepPx : (dir === 'down' ? stepPx : 0);
            moveDummyByDelta(dx, dy, 24);
            if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.drawMap === 'function') {
                root.TileWeaver.rendering.drawMap();
            }
        }
        scheduleWalkLoop();
        return true;
    }

    function handleKeyUp(e) {
        if (!e) return false;
        const dir = normalizeWalkKey(e.key);
        if (!dir) return false;
        heldMoveKeys.delete(dir);
        return true;
    }

    function cancelActiveMovement() {
        heldMoveKeys.clear();
        if (walkRafId !== null) {
            const caf = typeof cancelAnimationFrame === 'function'
                ? cancelAnimationFrame
                : (root && typeof root.cancelAnimationFrame === 'function' ? root.cancelAnimationFrame : null);
            if (caf) caf(walkRafId);
            walkRafId = null;
        }
        const st = getState();
        if (st && st.walkDummy) {
            st.walkDummy.isDragging = false;
        }
    }

    // =========================================================================
    // SECTION 3: PIXEL-ART WALK-DUMMY & FOREGROUND MICRO-OVERDRAW RENDERER
    // =========================================================================

    function resolveBiomeGrassPaletteAt(st, subX, subY) {
        const hge = root.TileWeaver.highGrassEngine;
        if (!hge || typeof hge.sampleOpaqueGrassPalette !== 'function' || !st || !Array.isArray(st.mapLayers)) {
            return { rootHex: '#0f4c35', midHex: '#229954', tipHex: '#8ce96a' };
        }
        const col = Math.max(0, Math.min((st.mapWidth || 1) - 1, subX >> 1));
        const row = Math.max(0, Math.min((st.mapHeight || 1) - 1, subY >> 1));
        const dx = subX & 1;
        const dy = subY & 1;
        const tsList = st.tilesets || [];
        const defaultTs = tsList[0] || null;
        const findTs = (id) => (id ? tsList.find(t => t && t.id === id) : null) || defaultTs;

        // Scan top-to-bottom strictly for an ACTUAL High Grass overlay, Dual-Grid material vertex, or High Grass cell
        // (never sampling brown `overlay_dualgrid` base dirt or wooden bridge overhangs!)
        for (let l = st.mapLayers.length - 1; l >= 0; l--) {
            const layer = st.mapLayers[l];
            if (!layer || layer.visible === false || layer.type === 'objectgroup') continue;
            const cell = layer.data && layer.data[row] && layer.data[row][col];

            if (cell && Array.isArray(cell.overlays)) {
                for (let oi = cell.overlays.length - 1; oi >= 0; oi--) {
                    const ov = cell.overlays[oi];
                    if (!ov || ov.cliffPass || ov.isWallpaperOverlay || ov.isPortalOverlay || ov.isShadowOverlay || ov.isTransitionOverlay) continue;
                    const ovTs = findTs(ov.tilesetId);
                    if (ovTs && ovTs.image) {
                        const ovAt = ov.autotileId && Array.isArray(st.autotiles) ? st.autotiles.find(a => a && a.id === ov.autotileId) : null;
                        const ovMat = ovAt && Array.isArray(st.materials)
                            ? st.materials.find(m => m && ((Array.isArray(m.autotileIds) && m.autotileIds.includes(ovAt.id)) || (ovAt.mat2Name && String(m.name || '').toLowerCase() === String(ovAt.mat2Name).toLowerCase())))
                            : null;
                        if (hge.resolveTileHighGrassConfig(ovTs, ov.tx || 0, ov.ty || 0, ovMat, st.TILE_SIZE).isBush) {
                            return hge.sampleOpaqueGrassPalette(ovTs, ov.tx || 0, ov.ty || 0, st.TILE_SIZE, st.TILE_SIZE);
                        }
                    }
                }
            }

            if (Array.isArray(layer.terrainVertices) && layer.terrainVertices[row + dy] && Array.isArray(st.materials)) {
                const vVal = layer.terrainVertices[row + dy][col + dx] || 0;
                const vMat = st.materials.find(m => m && m.vertexVal === vVal) || null;
                if (vMat && hge.resolveMaterialHighGrassConfig(vMat, st.TILE_SIZE).isBush) {
                    const mTs = findTs(vMat.tilesetId);
                    if (mTs && mTs.image) {
                        return hge.sampleOpaqueGrassPalette(mTs, vMat.tx || 0, vMat.ty || 0, st.TILE_SIZE, st.TILE_SIZE);
                    }
                }
            }

            if (cell && !cell.isOverlayOnly) {
                const ts = findTs(cell.tilesetId);
                if (ts && ts.image) {
                    const cellAt = cell.autotileId && Array.isArray(st.autotiles) ? st.autotiles.find(a => a && a.id === cell.autotileId) : null;
                    const linkedMat = cellAt && Array.isArray(st.materials)
                        ? st.materials.find(m => m && Array.isArray(m.autotileIds) && m.autotileIds.includes(cellAt.id))
                        : null;
                    if (hge.resolveTileHighGrassConfig(ts, cell.tx || 0, cell.ty || 0, linkedMat, st.TILE_SIZE).isBush) {
                        return hge.sampleOpaqueGrassPalette(ts, cell.tx || 0, cell.ty || 0, st.TILE_SIZE, st.TILE_SIZE);
                    }
                }
            }
        }
        return { rootHex: '#0f4c35', midHex: '#229954', tipHex: '#8ce96a' };
    }

    function drawAdventurerSpriteBody(ctx, centerX, footY, arch, inShadow, facing) {
        const w = arch.width;
        const h = arch.height;
        const leftX = Math.round(centerX - w * 0.5);
        const topY = Math.round(footY - h);
        const stride = Math.round(Math.sin(stepPhase) * 2);

        // Dedicated 64x160 `tastytails.net` Fox-Eared Character Archetype (`RT2-13`):
        // Features an exact `-80px` (`50%`) Golden Waist Belt + distinct upper/lower color zones so
        // artists & automated `@napi-rs/canvas` pixel proofs verify `>= 50%` (`>= 80px`) half-body occlusion!
        if (arch.isTastyTails) {
            const earOuter = inShadow ? '#c2410c' : '#f97316';
            const earInner = inShadow ? '#cbd5e1' : '#fef3c7';
            const furHead = inShadow ? '#94a3b8' : '#fde68a';
            const coatUpper = inShadow ? '#1d4ed8' : '#38bdf8';
            const beltGold = '#facc15';
            const trouserCrimson = inShadow ? '#9f1239' : '#e11d48';
            const bootSlate = '#1e293b';
            const outline = '#0f172a';

            const earH = 18;
            const headW = 30;
            const headH = 32;
            const torsoW = 34;
            const hy = topY + earH;
            const waistY = Math.round(footY - 80); // Exact 50% (80px) waist horizon!
            const ty = hy + headH;
            const torsoH = Math.max(12, waistY - ty);
            const legW = 11;
            const legH = Math.max(12, Math.round(footY - (waistY + 4)));
            const hx = Math.round(centerX - headW * 0.5);
            const tx = Math.round(centerX - torsoW * 0.5);

            // Fox Ears (`topY .. topY + 18`)
            ctx.fillStyle = outline;
            ctx.fillRect(hx + 1, topY, 9, earH + 1);
            ctx.fillRect(hx + headW - 10, topY, 9, earH + 1);
            ctx.fillStyle = earOuter;
            ctx.fillRect(hx + 2, topY + 1, 7, earH - 1);
            ctx.fillRect(hx + headW - 9, topY + 1, 7, earH - 1);
            ctx.fillStyle = earInner;
            ctx.fillRect(hx + 4, topY + 5, 3, earH - 6);
            ctx.fillRect(hx + headW - 7, topY + 5, 3, earH - 6);

            // Lower Half (`waistY + 4 .. footY`: Crimson Trousers & Dark Boots — target of >= 80px grass occlusion!)
            ctx.fillStyle = outline;
            ctx.fillRect(Math.round(centerX - legW - 4), waistY + 3, legW + 2, Math.max(4, legH + stride));
            ctx.fillRect(Math.round(centerX + 2), waistY + 3, legW + 2, Math.max(4, legH - stride));
            ctx.fillStyle = trouserCrimson;
            ctx.fillRect(Math.round(centerX - legW - 3), waistY + 4, legW, Math.max(4, legH - 14 + stride));
            ctx.fillRect(Math.round(centerX + 3), waistY + 4, legW, Math.max(4, legH - 14 - stride));
            ctx.fillStyle = bootSlate;
            ctx.fillRect(Math.round(centerX - legW - 3), Math.round(footY - 14 + stride), legW, 13);
            ctx.fillRect(Math.round(centerX + 3), Math.round(footY - 14 - stride), legW, 13);

            // Upper Torso & Exact `-80px` (`50%`) Golden Waist Belt
            ctx.fillStyle = outline;
            ctx.fillRect(tx - 1, ty - 1, torsoW + 2, torsoH + 6);
            ctx.fillStyle = coatUpper;
            ctx.fillRect(tx, ty, torsoW, torsoH);
            ctx.fillStyle = beltGold;
            ctx.fillRect(tx, waistY, torsoW, 4);

            // Head & Eyes
            ctx.fillStyle = outline;
            ctx.fillRect(hx - 1, hy - 1, headW + 2, headH + 2);
            ctx.fillStyle = furHead;
            ctx.fillRect(hx, hy, headW, headH);
            if (facing !== 'north') {
                ctx.fillStyle = outline;
                const eyeShift = facing === 'east' ? 3 : (facing === 'west' ? -3 : 0);
                ctx.fillRect(Math.round(centerX - 7 + eyeShift), hy + 15, 3, 4);
                ctx.fillRect(Math.round(centerX + 4 + eyeShift), hy + 15, 3, 4);
            }
            return { leftX, topY, w, h };
        }

        const capColor = inShadow ? '#b45309' : '#f59e0b';
        const skinColor = inShadow ? '#cbd5e1' : '#fde68a';
        const tunicColor = inShadow ? '#1d4ed8' : '#38bdf8';
        const beltColor = '#78350f';
        const bootColor = inShadow ? '#1e293b' : '#334155';
        const outline = '#0f172a';

        const headW = Math.max(8, Math.round(w * 0.56));
        const headH = Math.max(6, Math.round(h * 0.32));
        const torsoW = Math.max(8, Math.round(w * 0.62));
        const torsoH = Math.max(5, Math.round(h * 0.34));
        const legW = Math.max(3, Math.round(w * 0.20));
        const legH = Math.max(3, h - headH - torsoH);

        const hx = Math.round(centerX - headW * 0.5);
        const hy = topY;
        const tx = Math.round(centerX - torsoW * 0.5);
        const ty = hy + headH;
        const ly = ty + torsoH;

        // 1px dark crisp pixel-art outline
        ctx.fillStyle = outline;
        ctx.fillRect(hx - 1, hy - 1, headW + 2, headH + 2);
        ctx.fillRect(tx - 1, ty, torsoW + 2, torsoH + 1);
        ctx.fillRect(Math.round(centerX - legW - 2), ly, legW + 2, Math.max(2, legH + stride));
        ctx.fillRect(Math.round(centerX + 1), ly, legW + 2, Math.max(2, legH - stride));

        // Boots / Legs
        ctx.fillStyle = bootColor;
        ctx.fillRect(Math.round(centerX - legW - 1), ly, legW, Math.max(2, legH + stride - 1));
        ctx.fillRect(Math.round(centerX + 2), ly, legW, Math.max(2, legH - stride - 1));

        // Tunic & Belt
        ctx.fillStyle = tunicColor;
        ctx.fillRect(tx, ty, torsoW, torsoH);
        ctx.fillStyle = beltColor;
        ctx.fillRect(tx, ty + Math.max(2, torsoH - 3), torsoW, 2);

        // Head & Explorer Cap
        ctx.fillStyle = skinColor;
        ctx.fillRect(hx, hy + 3, headW, Math.max(3, headH - 3));
        ctx.fillStyle = capColor;
        ctx.fillRect(hx - 1, hy, headW + 2, Math.max(3, Math.round(headH * 0.42)));

        // Eyes (hidden when facing north)
        if (facing !== 'north' && headW >= 8) {
            ctx.fillStyle = outline;
            const eyeShift = facing === 'east' ? 2 : (facing === 'west' ? -2 : 0);
            ctx.fillRect(Math.round(centerX - 3 + eyeShift), hy + Math.max(4, headH - 4), 2, 2);
            ctx.fillRect(Math.round(centerX + 2 + eyeShift), hy + Math.max(4, headH - 4), 2, 2);
        }
        return { leftX, topY, w, h };
    }

    function drawProceduralBladeCrown(ctx, centerX, footY, widthPx, depthPx, palette, rustleShiftPx) {
        const w = Math.max(12, Math.round(widthPx + 4));
        const startX = Math.round(centerX - w * 0.5);
        const baseFootY = Math.round(footY);

        for (let col = 0; col < w; col++) {
            const prof = JAGGED_BLADE_PROFILE_16[(col + Math.abs(startX)) & 15];
            const bladeH = Math.max(2, Math.round(depthPx * prof));
            const tipSway = bladeH > 4 ? rustleShiftPx : 0;
            const px = startX + col;
            const rootH = Math.max(1, Math.floor(bladeH * 0.38));
            const midH = Math.max(1, bladeH - rootH - 1);

            ctx.fillStyle = palette.rootHex;
            ctx.fillRect(px, baseFootY - rootH, 1, rootH);

            if (midH > 0) {
                ctx.fillStyle = palette.midHex;
                ctx.fillRect(px + Math.trunc(tipSway * 0.5), baseFootY - rootH - midH, 1, midH);
            }
            if (bladeH >= 3) {
                ctx.fillStyle = palette.tipHex;
                ctx.fillRect(px + tipSway, baseFootY - bladeH, 1, 2);
            }
        }
    }

    /**
     * Draws a single `16x16` sub-quadrant `(dx, dy)` of a cell or overlay onto `ctx`,
     * compensating for extruded gutters (`margin`, `spacing`) and cell/overlay transforms (`flipH`, `flipV`, `rotation`).
     */
    function blitSubQuadrant16(ctx, ts, tx, ty, col, row, dx, dy, tileSize, shiftX = 0, flipH = false, flipV = false, rotation = 0, srcQuadX = undefined, srcQuadY = undefined) {
        if (!ts || !ts.image) return;
        const half = Math.floor(tileSize / 2);
        const margin = ts.margin || 0;
        const spacing = ts.spacing || 0;
        const tw = ts.tilewidth || tileSize;
        const th = ts.tileheight || tileSize;
        const halfSrcW = Math.floor(tw / 2);
        const halfSrcH = Math.floor(th / 2);
        const rot = ((((Math.round((Number(rotation) || 0) / 90) * 90) % 360) + 360) % 360);
        const hasTransform = Boolean(flipH || flipV || rot !== 0);

        let qx = srcQuadX !== undefined ? srcQuadX : dx;
        let qy = srcQuadY !== undefined ? srcQuadY : dy;
        if (hasTransform && srcQuadX === undefined && srcQuadY === undefined) {
            const hge = root.TileWeaver.highGrassEngine;
            if (hge && typeof hge.mapSubQuadrantForTransform === 'function') {
                const mapped = hge.mapSubQuadrantForTransform(dx, dy, flipH, flipV, rot);
                qx = mapped.srcDx;
                qy = mapped.srcDy;
            }
        }

        const sx = margin + (tx | 0) * (tw + spacing) + qx * halfSrcW;
        const sy = margin + (ty | 0) * (th + spacing) + qy * halfSrcH;
        const destX = col * tileSize + dx * half + shiftX;
        const destY = row * tileSize + dy * half;

        if (!hasTransform || typeof ctx.translate !== 'function') {
            ctx.drawImage(ts.image, sx, sy, halfSrcW, halfSrcH, destX, destY, half, half);
            return;
        }
        ctx.save();
        ctx.translate(destX + half * 0.5, destY + half * 0.5);
        if (rot !== 0 && typeof ctx.rotate === 'function') {
            ctx.rotate((rot * Math.PI) / 180);
        }
        if ((flipH || flipV) && typeof ctx.scale === 'function') {
            ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
        }
        ctx.drawImage(ts.image, sx, sy, halfSrcW, halfSrcH, -half * 0.5, -half * 0.5, half, half);
        ctx.restore();
    }

    /**
     * Resolves the stitched `16x16` sub-quadrant `{ tx, ty }` for a `9slice` or `47tile` autotile cell,
     * matching `autotile.js#drawAutotileCellSubQuadrants` so foreground Mode A inner corners never desync.
     */
    function resolve9SliceOr47SubQuad(st, layer, cellAt, col, row, cell, dx, dy) {
        if (!cellAt || !cellAt.mapping) return { tx: cell.tx || 0, ty: cell.ty || 0 };
        const mode = cellAt.mode;
        if (mode !== '9slice' && mode !== '47tile' && mode !== 'blob47') {
            return { tx: cell.tx || 0, ty: cell.ty || 0 };
        }
        const m = cellAt.mapping;
        const mapW = st.mapWidth || 0;
        const mapH = st.mapHeight || 0;
        const sameAT = (c, r) => {
            if (c < 0 || c >= mapW || r < 0 || r >= mapH) return true;
            const rRow = layer.data && layer.data[r];
            const tCell = rRow ? rRow[c] : null;
            return Boolean(tCell && tCell.autotileId === cell.autotileId);
        };
        const n = sameAT(col, row - 1);
        const s = sameAT(col, row + 1);
        const w = sameAT(col - 1, row);
        const e = sameAT(col + 1, row);
        let raw = m.center || m.solid;
        if (dy === 0 && dx === 0) {
            const nw = sameAT(col - 1, row - 1);
            if (!n && !w) raw = m.topLeft || raw;
            else if (!n && w) raw = m.top || raw;
            else if (n && !w) raw = m.left || raw;
            else if (n && w && !nw) raw = m.innerTL || m.center || raw;
        } else if (dy === 0 && dx === 1) {
            const ne = sameAT(col + 1, row - 1);
            if (!n && !e) raw = m.topRight || raw;
            else if (!n && e) raw = m.top || raw;
            else if (n && !e) raw = m.right || raw;
            else if (n && e && !ne) raw = m.innerTR || m.center || raw;
        } else if (dy === 1 && dx === 0) {
            const sw = sameAT(col - 1, row + 1);
            if (!s && !w) raw = m.bottomLeft || raw;
            else if (!s && w) raw = m.bottom || raw;
            else if (s && !w) raw = m.left || raw;
            else if (s && w && !sw) raw = m.innerBL || m.center || raw;
        } else {
            const se = sameAT(col + 1, row + 1);
            if (!s && !e) raw = m.bottomRight || raw;
            else if (!s && e) raw = m.bottom || raw;
            else if (s && !e) raw = m.right || raw;
            else if (s && e && !se) raw = m.innerBR || m.center || raw;
        }
        const autotileMod = root.TileWeaver.autotile;
        const resolved = (autotileMod && typeof autotileMod.resolveSlotEntry === 'function')
            ? autotileMod.resolveSlotEntry(raw, col, row)
            : (Array.isArray(raw) ? raw[0] : raw);
        return (resolved && typeof resolved.tx === 'number' && typeof resolved.ty === 'number')
            ? resolved
            : { tx: cell.tx || 0, ty: cell.ty || 0 };
    }

    /**
     * Renders the interactive Walk-Dummy + `< 0.04ms` `3x4`-cell Foreground Micro-Overdraw (`RT-09`).
     */
    function renderWalkDummyPass(mapCtx, tilesetMap, defaultTileset) {
        const st = getState();
        if (!mapCtx || !st || st.currentTool !== 'walkDummy') return;

        if (!tilesetMap && Array.isArray(st.tilesets)) {
            tilesetMap = new Map();
            for (let i = 0; i < st.tilesets.length; i++) {
                const t = st.tilesets[i];
                if (t && t.id) tilesetMap.set(t.id, t);
            }
        }
        if (!defaultTileset && Array.isArray(st.tilesets) && st.tilesets.length > 0) {
            defaultTileset = st.tilesets[st.activeTilesetIndex || 0] || st.tilesets[0];
        }

        const dummy = ensureDummyState(st);
        const arch = getArchetype(dummy.preset);
        const tileSize = Math.max(16, st.TILE_SIZE || 32);
        const subSize = Math.floor(tileSize / 2);
        const mapHeightPx = Math.max(tileSize, (st.mapHeight || 20) * tileSize);

        const nav = getCachedEditorNav16(st);
        const hge = root.TileWeaver.highGrassEngine;
        const hgGrid = (hge && typeof hge.getCachedMapHighGrass16 === 'function')
            ? hge.getCachedMapHighGrass16({ compiledNav16: nav })
            : null;

        const elev = resolveDummyElevation(nav, dummy, arch.height);
        dummy.z = elev.z;
        dummy.renderZ = elev.renderZ;

        const dummyDepth = computeEntityDepthExact(dummy.y, elev.renderZ, mapHeightPx);
        const wade = (hge && typeof hge.resolveEntityWadingState === 'function')
            ? hge.resolveEntityWadingState(hgGrid, dummy.x, dummy.y, {
                entityZ: elev.z,
                spriteWidth: arch.width,
                spriteHeight: arch.height,
                arcOffsetY: dummy.arcOffsetY || 0,
                isOnStairs: elev.isOnStairs,
                nav
            })
            : { inHighGrass: false, depthPx: 0, isCutout: false };
        const cover = (hge && typeof hge.resolveFoliageCoverAt === 'function')
            ? hge.resolveFoliageCoverAt(hgGrid, dummy.x, dummy.y, {
                entityZ: elev.z,
                spriteWidth: arch.width,
                spriteHeight: arch.height,
                arcOffsetY: dummy.arcOffsetY || 0,
                isOnStairs: elev.isOnStairs,
                nav
            })
            : null;

        const visualFootY = Math.round(dummy.y + (dummy.arcOffsetY || 0));
        const centerX = Math.round(dummy.x);
        const wadeStyle = dummy.wadeStyle || 'crown';
        const isOpaqueWade = Boolean(wade.inHighGrass && wade.depthPx > 0 && !wade.isCutout);
        const rustleShift = (heldMoveKeys.size > 0 || dummy.isDragging) ? Math.round(Math.sin(stepPhase * 1.7)) : 0;
        const boxTopY = visualFootY - arch.height;
        const boxLeftX = Math.round(centerX - arch.width * 0.5);

        const fcs = root.TileWeaver.foliageClumpScatter;
        const rendMod = root.TileWeaver.rendering;
        const hasScatterClumps = Boolean(
            fcs && typeof fcs.hasAnyMaterialScatterClumps === 'function' && fcs.hasAnyMaterialScatterClumps(st) &&
            rendMod && typeof rendMod.renderTileLayerRegion === 'function'
        );
        const canClip = typeof mapCtx.clip === 'function' && typeof mapCtx.beginPath === 'function';

        // OPTION #2 CLEAN MICRO-AOI RE-COMPOSITE (`RT2-01` — ZERO GHOST CLONES & ZERO DOUBLE-ALPHA HALOS):
        // When scattered clumps exist, static `512x512` chunks have upright `0°` clumps baked for `0.00ms` idle speed.
        // Inside the dummy's local AOI clip rect, we clear & re-composite clean `32x32` ground (`skipScatteredClumps = true`)
        // + background clumps (`clumpDepth <= dummyDepth`) BEFORE drawing the dummy, so foreground clumps (`clumpDepth > dummyDepth`)
        // can part `±10°` in Pass 3 with ZERO unrotated `0°` ghost copies underneath!
        let aoiBounds = null;
        let preCollectedClumpsByLayer = null;
        const renderClippedObjectGroupPass = (layer, clipL, clipT, clipR, clipB, isForegroundPass) => {
            if (!layer || !Array.isArray(layer.objects)) return;
            const computeAlignedOrigin = rendMod && rendMod.computeAlignedOrigin;
            const drawTileTransformed = rendMod && rendMod.drawTileTransformed;
            const navCompObj = root.TileWeaver.cliffNavCompiler;

            let order = null;
            if (layer.draworder !== 'index' && layer.objects.length > 1) {
                order = new Array(layer.objects.length);
                for (let idx = 0; idx < layer.objects.length; idx++) order[idx] = idx;
                order.sort((ia, ib) => {
                    const oa = layer.objects[ia];
                    const ob = layer.objects[ib];
                    if (!oa || !ob) return ia - ib;
                    const ya = (hge && typeof hge.computeObjectVisualFootBounds === 'function')
                        ? hge.computeObjectVisualFootBounds(oa, st.tilesets, tileSize).bottomY
                        : ((oa.gid && oa.gid > 0) ? (oa.y || 0) : ((oa.y || 0) + (oa.height || 0)));
                    const yb = (hge && typeof hge.computeObjectVisualFootBounds === 'function')
                        ? hge.computeObjectVisualFootBounds(ob, st.tilesets, tileSize).bottomY
                        : ((ob.gid && ob.gid > 0) ? (ob.y || 0) : ((ob.y || 0) + (ob.height || 0)));
                    return (ya - yb) || (ia - ib);
                });
            }

            for (let stepIdx = 0; stepIdx < layer.objects.length; stepIdx++) {
                const oi = order ? order[stepIdx] : stepIdx;
                const obj = layer.objects[oi];
                if (!obj || obj.visible === false || !obj.gid) continue;

                const unsignedGid = obj.gid >>> 0;
                const fhBit = (unsignedGid & 0x80000000) !== 0;
                const fvBit = (unsignedGid & 0x40000000) !== 0;
                const fdBit = (unsignedGid & 0x20000000) !== 0;
                const cleanGid = unsignedGid & 0x1FFFFFFF;
                const ts = (obj.tilesetId && tilesetMap && tilesetMap.get(obj.tilesetId)) ||
                    (root.TileWeaver.stateModule && root.TileWeaver.stateModule.getTilesetForGid ? root.TileWeaver.stateModule.getTilesetForGid(cleanGid) : null);
                if (!ts || ts.isMissing) continue;

                let ow = obj.width || tileSize;
                let oh = obj.height || tileSize;
                let imgEl = ts.image;
                let sx = 0, sy = 0, sw = tileSize, sh = tileSize, imgAnchor = null, anchorOffX = 0, anchorOffY = 0;
                if (ts.isCollection && Array.isArray(ts.images)) {
                    const localId = Math.max(0, cleanGid - (ts.firstgid || 1));
                    const hasExplicitTileIds = ts.images.some(x => x && typeof x.tileId === 'number');
                    const im = (obj.imageId !== undefined && obj.imageId !== null && obj.imageId !== '' ? ts.images.find(x => x && String(x.id) === String(obj.imageId)) : null) ||
                        (obj.localTileId !== undefined ? ts.images.find(x => x && x.tileId === obj.localTileId) : null) ||
                        ts.images.find(x => x && x.tileId === localId) ||
                        (!hasExplicitTileIds ? ts.images[localId] : null) ||
                        ts.images[0];
                    if (!im || !im.image) continue;
                    imgEl = im.image;
                    sw = im.image.naturalWidth || im.image.width || ow;
                    sh = im.image.naturalHeight || im.image.height || oh;
                    ow = obj.width || im.width || sw;
                    oh = obj.height || im.height || sh;
                    imgAnchor = im.anchor;
                    anchorOffX = im.anchorOffsetX || 0;
                    anchorOffY = im.anchorOffsetY || 0;
                } else if (ts.image) {
                    const tw = ts.tilewidth || tileSize;
                    const th = ts.tileheight || tileSize;
                    const m = ts.margin || 0;
                    const sp = ts.spacing || 0;
                    const cols = ts.columns || Math.max(1, Math.floor((ts.image.width - 2 * m + sp) / (tw + sp)));
                    const localId = Math.max(0, cleanGid - (ts.firstgid || 1));
                    const tx = obj.tx !== undefined ? obj.tx : (localId % cols);
                    const ty = obj.ty !== undefined ? obj.ty : Math.floor(localId / cols);
                    sx = m + tx * (tw + sp);
                    sy = m + ty * (th + sp);
                    sw = tw;
                    sh = th;
                    ow = obj.width || tw;
                    oh = obj.height || th;
                }
                if (!imgEl) continue;

                const align = obj.alignment || ts.objectalignment || imgAnchor || 'bottomleft';
                const aligned = typeof computeAlignedOrigin === 'function'
                    ? computeAlignedOrigin(obj.x || 0, obj.y || 0, ow, oh, align)
                    : { x: obj.x || 0, y: (obj.y || 0) - oh };
                const tlX = aligned.x + anchorOffX;
                const tlY = aligned.y + anchorOffY;
                if (tlX + ow < clipL || tlX > clipR || tlY + oh < clipT || tlY > clipB) continue;

                const objFootY = tlY + oh;
                const objZ = (nav && navCompObj && typeof navCompObj.resolveInferredObjectElevationZ === 'function')
                    ? navCompObj.resolveInferredObjectElevationZ(nav, obj)
                    : 0;
                const objDepth = computeEntityDepthExact(objFootY, objZ, mapHeightPx);
                const oCfg = hge ? hge.resolveObjectHighGrassConfig(obj, st.tilesets, tileSize) : { isBush: false, bushDepthPx: 0 };
                const occludesViaBush = Boolean(oCfg.isBush && objZ === elev.z && objFootY >= dummy.y - oCfg.bushDepthPx && tlY < dummy.y);
                const isFg = Boolean(objDepth > dummyDepth || occludesViaBush);
                if (isFg !== isForegroundPass) continue;

                let rot = obj.rotation || 0;
                let flipH = false;
                let flipV = false;
                if (!fdBit) {
                    if (fhBit && fvBit) rot += 180;
                    else if (fhBit) flipH = true;
                    else if (fvBit) flipV = true;
                } else {
                    if (fhBit && !fvBit) rot += 90;
                    else if (!fhBit && fvBit) rot += 270;
                    else if (!fhBit && !fvBit) { rot += 90; flipV = true; }
                    else { rot += 90; flipH = true; }
                }
                if (typeof drawTileTransformed === 'function' && (flipH || flipV || rot)) {
                    drawTileTransformed(mapCtx, imgEl, sx, sy, sw, sh, tlX, tlY, ow, oh, flipH, flipV, rot);
                } else {
                    mapCtx.drawImage(imgEl, sx, sy, sw, sh, tlX, tlY, ow, oh);
                }
            }
        };

        if (hasScatterClumps && canClip && Array.isArray(st.mapLayers)) {
            const clumpPadRows = fcs.resolveMaxCanopyRowsAcrossState(st, tileSize);
            let maxCanopyPx = tileSize;
            let maxClumpW = 64;
            if (Array.isArray(st.materials)) {
                for (let mi = 0; mi < st.materials.length; mi++) {
                    const m = st.materials[mi];
                    if (!m || !fcs.materialHasScatterClumps(m)) continue;
                    const ch = fcs.resolveMaterialMaxCanopyPx(m, st.tilesets, tileSize);
                    if (ch > maxCanopyPx) maxCanopyPx = ch;
                    for (let ci = 0; ci < m.scatterClumps.length; ci++) {
                        const cRef = m.scatterClumps[ci];
                        const cw = Number(cRef && (cRef.width || cRef.sw)) || 64;
                        if (cw > maxClumpW) maxClumpW = cw;
                    }
                }
            }
            // WHY FULL PARTING ENVELOPE (`RT2-01`): Any clump within `partRadius` (`[dummy.y - 6 .. dummy.y + 44]`)
            // can rotate `±10°` (`0.175 rad`) and shift `±3px`. Enclosing the union of the dummy box AND the full
            // rotated canopy/root envelope prevents short dummies (`Hero 32x48`, `Critter 16x16`) or south-reach
            // clumps (`dy = +21..+44px`) from being horizontally or laterally severed at the clip border!
            const partRadius = Math.max(36, Math.round(arch.width * 0.72));
            const southReachPx = 44;
            const latReachPx = partRadius + Math.ceil(maxClumpW * 0.54) + Math.ceil(maxCanopyPx * 0.20) + 10;
            const worldMaxW = Math.max(tileSize, (st.mapWidth || 1) * tileSize);
            const worldMaxH = Math.max(tileSize, (st.mapHeight || 1) * tileSize);
            const aoiLeft = Math.max(0, Math.min(boxLeftX - 12, centerX - latReachPx));
            const aoiTop = Math.max(0, Math.min(boxTopY - 12, Math.round(dummy.y) - 6 - maxCanopyPx - 12));
            const aoiRight = Math.min(worldMaxW, Math.max(boxLeftX + arch.width + 12, centerX + latReachPx));
            const aoiBottom = Math.min(worldMaxH, Math.max(visualFootY + 20, Math.round(dummy.y) + southReachPx + 12));
            const aoiW = Math.max(1, aoiRight - aoiLeft);
            const aoiH = Math.max(1, aoiBottom - aoiTop);
            const aoiMinC = Math.max(0, Math.floor(aoiLeft / tileSize));
            const aoiMaxC = Math.min((st.mapWidth || 1) - 1, Math.floor(aoiRight / tileSize));
            const aoiMinR = Math.max(0, Math.floor(aoiTop / tileSize));
            const aoiMaxR = Math.min((st.mapHeight || 1) - 1, Math.floor(aoiBottom / tileSize));

            aoiBounds = { aoiLeft, aoiTop, aoiW, aoiH, aoiMinC, aoiMaxC, aoiMinR, aoiMaxR, clumpPadRows };
            preCollectedClumpsByLayer = new Array(st.mapLayers.length);

            const animMap = new Map();
            if (Array.isArray(st.animatedTiles)) {
                for (let ai = 0; ai < st.animatedTiles.length; ai++) {
                    const a = st.animatedTiles[ai];
                    if (a && a.id) animMap.set(a.id, a);
                }
            }
            const nowMs = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            const navCompBg = root.TileWeaver.cliffNavCompiler;
            const cliffElevBg = root.TileWeaver.cliffElevation;
            const unitHBg = Math.max(1, st.cliffBrushHeight || 2);

            mapCtx.save();
            mapCtx.beginPath();
            mapCtx.rect(aoiLeft, aoiTop, aoiW, aoiH);
            mapCtx.clip();
            mapCtx.clearRect(aoiLeft, aoiTop, aoiW, aoiH);

            for (let lIdx = 0; lIdx < st.mapLayers.length; lIdx++) {
                const layer = st.mapLayers[lIdx];
                if (!layer || layer.visible === false) continue;
                const layerOpacity = (layer.opacity !== undefined ? layer.opacity : 1.0) *
                    (st.dimInactiveLayers && lIdx !== st.activeLayerIndex ? 0.65 : 1.0);
                mapCtx.globalAlpha = layerOpacity;

                if (layer.type === 'objectgroup' && Array.isArray(layer.objects)) {
                    renderClippedObjectGroupPass(layer, aoiLeft, aoiTop, aoiLeft + aoiW, aoiTop + aoiH, false);
                    continue;
                }

                rendMod.renderTileLayerRegion(
                    mapCtx, lIdx, layer,
                    aoiMinC, aoiMinR, aoiMaxC, aoiMaxR,
                    0, 0,
                    tilesetMap, defaultTileset, animMap, nowMs,
                    true /* skipScatteredClumps */
                );

                const layerClumps = fcs.collectScatteredClumpsInRect({
                    layer,
                    layerIndex: lIdx,
                    minCol: aoiMinC - 2,
                    minRow: aoiMinR - 1,
                    maxCol: aoiMaxC + 2,
                    maxRow: aoiMaxR + clumpPadRows,
                    hgGrid,
                    nav
                });
                preCollectedClumpsByLayer[lIdx] = layerClumps;

                if (layerClumps.length > 0) {
                    const hasElevBg = Boolean(cliffElevBg && cliffElevBg.layerHasElevationData && cliffElevBg.layerHasElevationData(layer));
                    const analysisBg = (hasElevBg && navCompBg && typeof navCompBg.getCachedLayerCliffSubGrid === 'function')
                        ? navCompBg.getCachedLayerCliffSubGrid(layer, st.mapWidth, st.mapHeight, unitHBg)
                        : null;
                    let maxBgTierZ = 0;
                    for (let ci = 0; ci < layerClumps.length; ci++) {
                        if (layerClumps[ci].tierZ > maxBgTierZ) maxBgTierZ = layerClumps[ci].tierZ;
                    }
                    maxBgTierZ = Math.max(maxBgTierZ, elev.z);

                    const bgPartingTarget = ((dummy.arcOffsetY || 0) >= -2 && !elev.isOnStairs)
                        ? {
                            x: dummy.x,
                            y: dummy.y,
                            tierZ: elev.z,
                            radiusPx: partRadius,
                            southReachPx
                        }
                        : null;
                    for (let tz = 0; tz <= maxBgTierZ; tz++) {
                        fcs.renderScatteredClumpsForLayer(
                            mapCtx, lIdx, layer,
                            aoiMinC - 2, aoiMinR - 1, aoiMaxC + 2, aoiMaxR + clumpPadRows,
                            0, 0, tilesetMap,
                            {
                                preCollectedClumps: layerClumps,
                                filterFn: (c) => c.tierZ === tz && computeEntityDepthExact(c.yRoot, c.tierZ, mapHeightPx) <= dummyDepth,
                                partingTarget: bgPartingTarget
                            }
                        );

                        // Re-blit intermediate cliff overhangs `(tz + 1)` (`depth = tz*100 + 56..65 <= dummyDepth`)
                        // ABOVE `tierZ === tz` pocket clumps so lower-tier grass never bleeds over higher cliff rock!
                        if (hasElevBg && (tz * 100 + 56) <= dummyDepth && layer.data) {
                            const bandMinDepth = tz * 100 + 55;
                            const bandMaxDepth = Math.min(dummyDepth, (tz + 1) * 100 + 19);
                            for (let r = aoiMinR; r <= aoiMaxR; r++) {
                                const rData = layer.data[r];
                                if (!rData) continue;
                                for (let c = aoiMinC; c <= aoiMaxC; c++) {
                                    const cell = rData[c];
                                    if (!cell || !Array.isArray(cell.overlays)) continue;
                                    const cliffOvs = cell.overlays.filter(o => o && o.cliffPass);
                                    for (let oi = 0; oi < cell.overlays.length; oi++) {
                                        const ov = cell.overlays[oi];
                                        if (!ov || !ov.cliffPass) continue;
                                        const ovTs = (tilesetMap && tilesetMap.get(ov.tilesetId)) || defaultTileset;
                                        if (!ovTs || !ovTs.image) continue;
                                        let tierZ = Math.max(1, ov.elevationZ || 1);
                                        let clamped = false;
                                        if (ov.cliffPass === 'walls') {
                                            const ci = cliffOvs.indexOf(ov);
                                            for (let cj = ci + 1; cj < cliffOvs.length; cj++) {
                                                const lz = Math.max(1, cliffOvs[cj].elevationZ || 1);
                                                if (lz < tierZ) { tierZ = lz; clamped = true; }
                                            }
                                        }
                                        for (let dy = 0; dy <= 1; dy++) {
                                            for (let dx = 0; dx <= 1; dx++) {
                                                if (ov.halfCrop === 'left' && dx === 1) continue;
                                                if (ov.halfCrop === 'right' && dx === 0) continue;
                                                const sq = (Array.isArray(ov.subQuads) && ov.subQuads.length === 4) ? ov.subQuads[dy * 2 + dx] : null;
                                                if (Array.isArray(ov.subQuads) && ov.subQuads.length === 4 && !sq) continue;
                                                const subPass = (analysisBg && navCompBg && typeof navCompBg.classifyCliffOverlaySubPass === 'function')
                                                    ? navCompBg.classifyCliffOverlaySubPass(analysisBg, ov, c, r, dx, dy, clamped)
                                                    : ov.cliffPass;
                                                const subTierZ = (analysisBg && navCompBg && typeof navCompBg.resolveCliffSubPassTierZ === 'function')
                                                    ? navCompBg.resolveCliffSubPassTierZ(analysisBg, ov, subPass, tierZ, c, r, dx, dy, clamped)
                                                    : tierZ;
                                                const passDepth = computeCompanionPassDepthExact(subTierZ, subPass);
                                                if (passDepth > bandMinDepth && passDepth <= bandMaxDepth) {
                                                    if (sq) {
                                                        const sqTs = (sq.tilesetId && tilesetMap && tilesetMap.get(sq.tilesetId)) || ovTs;
                                                        blitSubQuadrant16(mapCtx, sqTs, sq.tx || 0, sq.ty || 0, c, r, dx, dy, tileSize, 0);
                                                    } else {
                                                        blitSubQuadrant16(mapCtx, ovTs, ov.tx || 0, ov.ty || 0, c, r, dx, dy, tileSize, 0, ov.flipH, ov.flipV, ov.rotation);
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            mapCtx.globalAlpha = 1.0;
            mapCtx.restore();
        }

        // 1. Ground contact shadow ellipse (pinned to ground `dummy.y` even during airborne ledge hops!)
        mapCtx.save();
        mapCtx.fillStyle = 'rgba(2, 6, 23, 0.38)';
        const shadowW = Math.max(8, Math.round(arch.width * 0.64));
        mapCtx.fillRect(Math.round(centerX - shadowW * 0.5), Math.round(dummy.y - 3), shadowW, 4);

        // 1B. Subtle Foot Hitbox Ring on ground plane (drawn before Foreground Micro-Overdraw so grass blades & cliffs naturally cover it!)
        mapCtx.strokeStyle = elev.isBehindOverhang ? 'rgba(56, 189, 248, 0.75)' : 'rgba(52, 211, 153, 0.65)';
        mapCtx.lineWidth = 1;
        mapCtx.strokeRect(Math.round(centerX - arch.bodyW * 0.5), Math.round(dummy.y - arch.bodyH), arch.bodyW, arch.bodyH);

        // 2. Render Dummy Body (applying Mode B opaque-tile occlusion WITHOUT touching ground tiles!)

        if (isOpaqueWade && wadeStyle === 'crop' && typeof mapCtx.clip === 'function' && typeof mapCtx.beginPath === 'function') {
            // Jagged per-column blade-horizon clip above opaque grass (`RT-04`)
            mapCtx.save();
            mapCtx.beginPath();
            const startX = boxLeftX - 2;
            const totalW = arch.width + 4;
            for (let cx = 0; cx < totalW; cx++) {
                const prof = JAGGED_BLADE_PROFILE_16[(cx + Math.abs(startX)) & 15];
                const colCut = Math.max(1, Math.round(wade.depthPx * prof));
                const colMaxY = Math.max(boxTopY + 2, visualFootY - colCut);
                mapCtx.rect(startX + cx, boxTopY - 4, 1, Math.max(1, colMaxY - (boxTopY - 4)));
            }
            mapCtx.clip();
            drawAdventurerSpriteBody(mapCtx, centerX, visualFootY, arch, elev.inShadow, dummy.facing);
            mapCtx.restore();
        } else if (isOpaqueWade && wadeStyle === 'translucent' && typeof mapCtx.clip === 'function' && typeof mapCtx.beginPath === 'function') {
            // Classic RPG Maker split-alpha upper/lower body
            const splitY = Math.max(boxTopY + 2, visualFootY - wade.depthPx);
            mapCtx.save();
            mapCtx.beginPath();
            mapCtx.rect(boxLeftX - 2, boxTopY - 4, arch.width + 4, Math.max(1, splitY - (boxTopY - 4)));
            mapCtx.clip();
            drawAdventurerSpriteBody(mapCtx, centerX, visualFootY, arch, elev.inShadow, dummy.facing);
            mapCtx.restore();

            mapCtx.save();
            mapCtx.globalAlpha = 0.42;
            mapCtx.beginPath();
            mapCtx.rect(boxLeftX - 2, splitY, arch.width + 4, Math.max(1, visualFootY - splitY + 4));
            mapCtx.clip();
            drawAdventurerSpriteBody(mapCtx, centerX, visualFootY, arch, elev.inShadow, dummy.facing);
            mapCtx.restore();
        } else {
            drawAdventurerSpriteBody(mapCtx, centerX, visualFootY, arch, elev.inShadow, dummy.facing);
            if (isOpaqueWade && wadeStyle === 'crown') {
                const footSubX = wade.subX >= 0 ? wade.subX : Math.max(0, Math.floor(centerX / subSize));
                const footSubY = wade.subY >= 0 ? wade.subY : Math.max(0, Math.floor(Math.max(0, dummy.y - 2) / subSize));
                const pal = resolveBiomeGrassPaletteAt(st, footSubX, footSubY);
                drawProceduralBladeCrown(mapCtx, centerX, visualFootY, arch.width, wade.depthPx, pal, rustleShift);
            }
        }

        // 3. `< 0.06ms` Clipped Foreground Micro-Overdraw (`RT-09` & `RT2-01`: Parted Scattered Clumps + Cutout Tufts + Cliffs + Y-Sorted Objects)
        if (canClip && Array.isArray(st.mapLayers)) {
            mapCtx.save();
            mapCtx.beginPath();
            if (aoiBounds) {
                mapCtx.rect(aoiBounds.aoiLeft, aoiBounds.aoiTop, aoiBounds.aoiW, aoiBounds.aoiH);
            } else {
                mapCtx.rect(boxLeftX - 6, boxTopY - 4, arch.width + 12, arch.height + 8);
            }
            mapCtx.clip();

            const minC = aoiBounds ? aoiBounds.aoiMinC : Math.max(0, Math.floor((boxLeftX - 6) / tileSize));
            const maxC = aoiBounds ? aoiBounds.aoiMaxC : Math.min((st.mapWidth || 1) - 1, Math.floor((boxLeftX + arch.width + 6) / tileSize));
            const minR = aoiBounds ? aoiBounds.aoiMinR : Math.max(0, Math.floor((boxTopY - 4) / tileSize));
            const maxR = aoiBounds ? aoiBounds.aoiMaxR : Math.min((st.mapHeight || 1) - 1, Math.floor((visualFootY + 4) / tileSize));

            const navComp = root.TileWeaver.cliffNavCompiler;
            const cliffElev = root.TileWeaver.cliffElevation;
            const autotileMod = root.TileWeaver.autotile;
            const unitH = Math.max(1, st.cliffBrushHeight || 2);
            const S = hge ? hge.getSchema() : null;

            const atById = new Map();
            if (Array.isArray(st.autotiles)) {
                for (let i = 0; i < st.autotiles.length; i++) {
                    const a = st.autotiles[i];
                    if (a && a.id) atById.set(a.id, a);
                }
            }
            const matByVertexVal = new Map();
            const matCutoutByVertexVal = new Map();
            if (Array.isArray(st.materials) && hge) {
                for (let i = 0; i < st.materials.length; i++) {
                    const m = st.materials[i];
                    if (!m || typeof m.vertexVal !== 'number') continue;
                    matByVertexVal.set(m.vertexVal, m);
                    const mCfg = hge.resolveMaterialHighGrassConfig(m, tileSize);
                    const mts = (m.tilesetId && tilesetMap && tilesetMap.get(m.tilesetId)) || defaultTileset;
                    const anchorBush = !mCfg.isBush && mts ? hge.resolveTileHighGrassConfig(mts, m.tx || 0, m.ty || 0, m, tileSize).isBush : false;
                    if (mCfg.isBush || anchorBush) {
                        // Clump-scattered materials occlude via full 64x112 Y-sorted clumps below (skip 16px turf sub-tile re-blit!)
                        if (fcs && typeof fcs.materialHasScatterClumps === 'function' && fcs.materialHasScatterClumps(m)) {
                            matCutoutByVertexVal.set(m.vertexVal, false);
                            continue;
                        }
                        const linkedAtId = Array.isArray(m.autotileIds) && m.autotileIds.length > 0 ? m.autotileIds[0] : null;
                        const linkedAt = linkedAtId ? atById.get(linkedAtId) : null;
                        let isCut = false;
                        if (linkedAt && !m.isStandalone) {
                            const isMat1 = linkedAt.mat1Name && String(linkedAt.mat1Name).trim().toLowerCase() === String(m.name || '').trim().toLowerCase();
                            isCut = hge.classifyAutotileCanopyCutout(linkedAt, isMat1, tilesetMap, tileSize);
                        } else if (mts) {
                            isCut = hge.classifyTileCanopyCutout(mts, m.tx || 0, m.ty || 0, tileSize, tileSize);
                        }
                        matCutoutByVertexVal.set(m.vertexVal, isCut);
                    }
                }
            }

            // Track cumulative layer elevation tiers inside the `3x4` AOI box so multi-layer cutout checks stay Z-exact
            const subStride = (st.mapWidth || 1) * 2;
            const curLayerElevZ = new Map();

            const isSubCellCutoutAtDummyZ = (sx, sy) => {
                if (!hgGrid || !S || sx < 0 || sy < 0 || sx >= hgGrid.width || sy >= hgGrid.height) return false;
                const idx = sy * hgGrid.width + sx;
                const hw = hgGrid.data[idx] || 0;
                if (!hw) return false;
                if (nav && nav.data && idx < nav.data.length) {
                    const nw = nav.data[idx];
                    const upZ = nw & 0x0F;
                    const lowZ = (nw & 0xF0) >>> 4;
                    if (upZ > lowZ) {
                        if (elev.z <= lowZ) return Boolean(hw & S.LOWER_CUTOUT_BIT);
                        if (elev.z >= upZ) return Boolean(hw & S.UPPER_CUTOUT_BIT);
                        return false;
                    }
                    if (elev.z !== upZ) return false;
                }
                return Boolean(hw & S.UPPER_CUTOUT_BIT);
            };

            for (let lIdx = 0; lIdx < st.mapLayers.length; lIdx++) {
                const layer = st.mapLayers[lIdx];
                if (!layer || layer.visible === false) continue;

                // 3A. Y-Sorted `objectgroup` Props (`objDepth > dummyDepth` or `isBush` foreground tuft)
                if (layer.type === 'objectgroup' && Array.isArray(layer.objects)) {
                    const clipCheckL = aoiBounds ? aoiBounds.aoiLeft : (boxLeftX - 4);
                    const clipCheckR = aoiBounds ? (aoiBounds.aoiLeft + aoiBounds.aoiW) : (boxLeftX + arch.width + 4);
                    const clipCheckT = aoiBounds ? aoiBounds.aoiTop : (boxTopY - 4);
                    const clipCheckB = aoiBounds ? (aoiBounds.aoiTop + aoiBounds.aoiH) : (visualFootY + 4);
                    renderClippedObjectGroupPass(layer, clipCheckL, clipCheckT, clipCheckR, clipCheckB, true);
                    continue;
                }

                if (!layer.data) continue;
                const hostsGround = Boolean(cliffElev && typeof cliffElev.layerHostsGroundTerrain === 'function'
                    ? cliffElev.layerHostsGroundTerrain(layer)
                    : layer.isDualGrid);
                const hasElev = Boolean(cliffElev && cliffElev.layerHasElevationData && cliffElev.layerHasElevationData(layer));
                const analysis = (hasElev && navComp && typeof navComp.getCachedLayerCliffSubGrid === 'function')
                    ? navComp.getCachedLayerCliffSubGrid(layer, st.mapWidth, st.mapHeight, unitH)
                    : null;

                if (analysis) {
                    for (let r = minR; r <= maxR; r++) {
                        for (let c = minC; c <= maxC; c++) {
                            for (let dy = 0; dy <= 1; dy++) {
                                for (let dx = 0; dx <= 1; dx++) {
                                    const sIdx = ((r << 1) + dy) * subStride + ((c << 1) + dx);
                                    if (analysis.activeMask[sIdx]) {
                                        const prevZ = curLayerElevZ.get(sIdx) || 0;
                                        if (analysis.localPlateauZ[sIdx] > prevZ) {
                                            curLayerElevZ.set(sIdx, analysis.localPlateauZ[sIdx]);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // 3D-Low. Foreground Scattered Clumps at `c.tierZ <= elev.z` (`depth <= Z*100 + 55`), drawn BEFORE
                // higher-tier cliff overhangs (`upper_walls +56`, `tops +60`) so `Z+1` cliff brows cleanly occlude `Z` pocket grass!
                const partingTargetForLayer = (aoiBounds && ((dummy.arcOffsetY || 0) >= -2 && !elev.isOnStairs))
                    ? {
                        x: dummy.x,
                        y: dummy.y,
                        tierZ: elev.z,
                        radiusPx: Math.max(36, Math.round(arch.width * 0.72)),
                        southReachPx: 44
                    }
                    : null;
                if (aoiBounds && preCollectedClumpsByLayer && Array.isArray(preCollectedClumpsByLayer[lIdx]) && preCollectedClumpsByLayer[lIdx].length > 0) {
                    fcs.renderScatteredClumpsForLayer(
                        mapCtx,
                        lIdx,
                        layer,
                        aoiBounds.aoiMinC - 2,
                        aoiBounds.aoiMinR - 1,
                        aoiBounds.aoiMaxC + 2,
                        aoiBounds.aoiMaxR + aoiBounds.clumpPadRows,
                        0,
                        0,
                        tilesetMap,
                        {
                            state: st,
                            preCollectedClumps: preCollectedClumpsByLayer[lIdx],
                            filterFn: (c) => c.tierZ <= elev.z && computeEntityDepthExact(c.yRoot, c.tierZ, mapHeightPx) > dummyDepth,
                            partingTarget: partingTargetForLayer
                        }
                    );
                }

                for (let r = minR; r <= maxR; r++) {
                    const rowData = layer.data[r];
                    if (!rowData) continue;
                    for (let c = minC; c <= maxC; c++) {
                        const cell = rowData[c];
                        if (!cell) continue;
                        const cellAt = cell.autotileId ? atById.get(cell.autotileId) : null;

                        // 3B. Mode A Transparent Canopy Cutout Grass Sub-Tiles (`[yFeet - wade.depthPx .. yFeet + 2]`)
                        // STRICT PER-LAYER OWNERSHIP & HORIZON CLIP GUARD (`RT-01`):
                        // 1) Only foreground sub-quadrants from `layer` when `layer` ITSELF owns a Mode A cutout High Grass
                        //    tile/vertex at `layerTierZ === elev.z` (NEVER re-blitting a lower layer's opaque floor!).
                        // 2) Clip foreground grass blades to a jagged blade-tip horizon at `visualFootY - wade.depthPx`
                        //    so upper `16x16` sub-row blades NEVER climb onto the character's chest/face!
                        if (wade.inHighGrass && wade.depthPx > 0 && hgGrid && S && hge && (dummy.arcOffsetY || 0) >= -2) {
                            const hasClip = typeof mapCtx.clip === 'function' && typeof mapCtx.beginPath === 'function';
                            if (hasClip) {
                                mapCtx.save();
                                mapCtx.beginPath();
                                const hStartX = boxLeftX - 6;
                                const hWidth = arch.width + 12;
                                const hBotY = visualFootY + 6;
                                for (let cx = 0; cx < hWidth; cx++) {
                                    const prof = JAGGED_BLADE_PROFILE_16[(cx + Math.abs(hStartX)) & 15];
                                    // Natural 2px blade-tip peak variance around `visualFootY - wade.depthPx`
                                    const tipHeadroom = Math.round((prof - 0.75) * 8); // [-1 .. +2] px
                                    const colTopY = Math.max(boxTopY, visualFootY - wade.depthPx - tipHeadroom);
                                    mapCtx.rect(hStartX + cx, colTopY, 1, Math.max(1, hBotY - colTopY));
                                }
                                mapCtx.clip();
                            }
                            const isDualCell = Boolean(
                                hostsGround && (
                                    cell.isDualGridComposite ||
                                    cell.isOverlayOnly ||
                                    (cellAt && (cellAt.mode === 'dualgrid' || cellAt.mode === 'overlay_dualgrid'))
                                )
                            );
                            const isOverlayModeAt = Boolean(cellAt && (cellAt.mode === 'overlay_dualgrid' || cellAt.isOverlayMode));

                            for (let dy = 0; dy <= 1; dy++) {
                                const sy = (r << 1) + dy;
                                const subTopY = sy * subSize;
                                const subBotY = subTopY + subSize;
                                // Only foreground uncut 16x16 tufts anchored inside the entity's lower wading band (`RT-01`)
                                if (subBotY < dummy.y - wade.depthPx || subTopY >= dummy.y + 2) continue;

                                for (let dx = 0; dx <= 1; dx++) {
                                    const sx = (c << 1) + dx;
                                    if (!isSubCellCutoutAtDummyZ(sx, sy)) continue;

                                    const sIdx = sy * subStride + sx;
                                    const layerTierZ = analysis ? analysis.localPlateauZ[sIdx] : (curLayerElevZ.get(sIdx) || 0);
                                    if (layerTierZ !== elev.z) continue;

                                    const partShift = rustleShift;

                                    // 3B-1: Dual-Grid Mode A Cutout Vertex Ownership Check
                                    if (isDualCell && Array.isArray(layer.terrainVertices) && layer.terrainVertices[r] && layer.terrainVertices[r + 1]) {
                                        const vVal = layer.terrainVertices[r + dy][c + dx] || 0;
                                        if (!(vVal === 0 && lIdx > 0 && isOverlayModeAt)) {
                                            if (matCutoutByVertexVal.get(vVal) === true) {
                                                // If this cell carries an `overlay_dualgrid` cutout overlay, blit the overlay (NOT `cell.tx/ty` base dirt!)
                                                const dgOv = Array.isArray(cell.overlays)
                                                    ? cell.overlays.find(o => {
                                                        if (!o || o.cliffPass || o.isWallpaperOverlay || o.isPortalOverlay) return false;
                                                        const oAt = o.autotileId ? atById.get(o.autotileId) : null;
                                                        return Boolean(oAt && (oAt.mode === 'overlay_dualgrid' || oAt.isOverlayMode));
                                                    })
                                                    : null;
                                                if (dgOv) {
                                                    const dgTs = (tilesetMap && tilesetMap.get(dgOv.tilesetId)) || defaultTileset;
                                                    blitSubQuadrant16(mapCtx, dgTs, dgOv.tx || 0, dgOv.ty || 0, c, r, dx, dy, tileSize, partShift);
                                                } else if (autotileMod && typeof autotileMod.resolveDualGridQuadrantTile === 'function') {
                                                    const vTL = layer.terrainVertices[r][c] || 0;
                                                    const vTR = layer.terrainVertices[r][c + 1] || 0;
                                                    const vBL = layer.terrainVertices[r + 1][c] || 0;
                                                    const vBR = layer.terrainVertices[r + 1][c + 1] || 0;
                                                    if (vTL === vVal && vTR === vVal && vBL === vVal && vBR === vVal && !cell.isOverlayOnly && !cell.isDualGridComposite) {
                                                        const cTs = (tilesetMap && tilesetMap.get(cell.tilesetId)) || defaultTileset;
                                                        blitSubQuadrant16(mapCtx, cTs, cell.tx || 0, cell.ty || 0, c, r, dx, dy, tileSize, partShift);
                                                    } else {
                                                        const qSpec = autotileMod.resolveDualGridQuadrantTile(c, r, vTL, vTR, vBL, vBR, dy * 2 + dx);
                                                        if (qSpec) {
                                                            const qTs = (tilesetMap && tilesetMap.get(qSpec.tilesetId)) || defaultTileset;
                                                            blitSubQuadrant16(mapCtx, qTs, qSpec.tx, qSpec.ty, c, r, dx, dy, tileSize, partShift, false, false, 0, qSpec.quadX, qSpec.quadY);
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    } else if (!cell.isOverlayOnly && !(cellAt && (cellAt.isCliff || cellAt.mode === 'cliff_6x5' || cellAt.isWallpaper || cellAt.mode === 'wallpaper'))) {
                                        // 3B-2: Static Grid Tile or Single-Material (`9slice` / `47tile` / `16tile` / `25tile`) Cutout Grass Check
                                        const cTs = (tilesetMap && tilesetMap.get(cell.tilesetId)) || defaultTileset;
                                        if (cTs && !cTs.isCollection) {
                                            const linkedMat = (cellAt && Array.isArray(st.materials))
                                                ? (st.materials.find(m => m && Array.isArray(m.autotileIds) && m.autotileIds.includes(cellAt.id)) || null)
                                                : null;
                                            const matOwnsClumps = Boolean(linkedMat && fcs && typeof fcs.materialHasScatterClumps === 'function' && fcs.materialHasScatterClumps(linkedMat));
                                            const tCfg = !matOwnsClumps ? hge.resolveTileHighGrassConfig(cTs, cell.tx || 0, cell.ty || 0, linkedMat, tileSize) : { isBush: false };
                                            const xform = hge.mapSubQuadrantForTransform(dx, dy, cell.flipH, cell.flipV, cell.rotation);
                                            if (tCfg.isBush && !xform.suppressWading) {
                                                const isCellCutout = cellAt
                                                    ? hge.classifyAutotileCanopyCutout(cellAt, true, tilesetMap, tileSize)
                                                    : hge.classifyTileCanopyCutout(cTs, cell.tx || 0, cell.ty || 0, cTs.tilewidth || tileSize, cTs.tileheight || tileSize);
                                                if (isCellCutout) {
                                                    const qCoord = cellAt ? resolve9SliceOr47SubQuad(st, layer, cellAt, c, r, cell, dx, dy) : cell;
                                                    blitSubQuadrant16(mapCtx, cTs, qCoord.tx || 0, qCoord.ty || 0, c, r, dx, dy, tileSize, partShift, cell.flipH, cell.flipV, cell.rotation);
                                                }
                                            }
                                        }
                                    }

                                    // 3B-3: Non-Structural Surface Cutout Grass Overlays in `cell.overlays[]`
                                    if (Array.isArray(cell.overlays) && cell.overlays.length > 0) {
                                        for (let oi = 0; oi < cell.overlays.length; oi++) {
                                            const ov = cell.overlays[oi];
                                            if (!ov || ov.cliffPass || ov.isWallpaperOverlay || ov.isPortalOverlay || ov.isShadowOverlay || ov.isTransitionOverlay) continue;
                                            const ovAt = ov.autotileId ? atById.get(ov.autotileId) : null;
                                            if (ovAt && (ovAt.mode === 'dualgrid' || ovAt.mode === 'overlay_dualgrid')) continue;
                                            if (ov.halfCrop === 'left' && dx === 1) continue;
                                            if (ov.halfCrop === 'right' && dx === 0) continue;
                                            if (Array.isArray(ov.subQuads) && ov.subQuads.length === 4 && !ov.subQuads[dy * 2 + dx]) continue;
                                            const ovTs = (tilesetMap && tilesetMap.get(ov.tilesetId)) || defaultTileset;
                                            if (!ovTs) continue;
                                            const ovCfg = hge.resolveTileHighGrassConfig(ovTs, ov.tx || 0, ov.ty || 0, null, tileSize);
                                            const ovXform = hge.mapSubQuadrantForTransform(dx, dy, ov.flipH, ov.flipV, ov.rotation);
                                            if (ovCfg.isBush && !ovXform.suppressWading &&
                                                hge.classifyTileCanopyCutout(ovTs, ov.tx || 0, ov.ty || 0, ovTs.tilewidth || tileSize, ovTs.tileheight || tileSize)) {
                                                blitSubQuadrant16(mapCtx, ovTs, ov.tx || 0, ov.ty || 0, c, r, dx, dy, tileSize, partShift, ov.flipH, ov.flipV, ov.rotation);
                                            }
                                        }
                                    }
                                }
                            }
                            if (hasClip) {
                                mapCtx.restore();
                            }
                        }

                        // 3C. 2.5D Cliff Overhangs (`upper_walls +56`, `tops +60`, `tops_decor +65`) & Walk-Under Archway Lintels
                        if (Array.isArray(cell.overlays) && cell.overlays.length > 0) {
                            const cliffOvs = cell.overlays.filter(o => o && o.cliffPass);
                            for (let oi = 0; oi < cell.overlays.length; oi++) {
                                const ov = cell.overlays[oi];
                                if (!ov) continue;
                                const ovTs = (tilesetMap && tilesetMap.get(ov.tilesetId)) || defaultTileset;
                                if (!ovTs || !ovTs.image) continue;

                                if (ov.isPortalOverlay && typeof ov.slotKey === 'string' && ov.slotKey.startsWith('arch_top')) {
                                    const archTierZ = Math.max(1, (ov.elevationZ || 0) + 1);
                                    const archDepth = computeCompanionPassDepthExact(archTierZ, 'tops');
                                    if (archDepth > dummyDepth) {
                                        for (let dy = 0; dy <= 1; dy++) {
                                            for (let dx = 0; dx <= 1; dx++) {
                                                blitSubQuadrant16(mapCtx, ovTs, ov.tx || 0, ov.ty || 0, c, r, dx, dy, tileSize, 0, ov.flipH, ov.flipV, ov.rotation);
                                            }
                                        }
                                    }
                                    continue;
                                }

                                if (!ov.cliffPass) continue;
                                let tierZ = Math.max(1, ov.elevationZ || 1);
                                let clamped = false;
                                if (ov.cliffPass === 'walls') {
                                    const ci = cliffOvs.indexOf(ov);
                                    for (let cj = ci + 1; cj < cliffOvs.length; cj++) {
                                        const lz = Math.max(1, cliffOvs[cj].elevationZ || 1);
                                        if (lz < tierZ) { tierZ = lz; clamped = true; }
                                    }
                                }

                                for (let dy = 0; dy <= 1; dy++) {
                                    for (let dx = 0; dx <= 1; dx++) {
                                        if (ov.halfCrop === 'left' && dx === 1) continue;
                                        if (ov.halfCrop === 'right' && dx === 0) continue;
                                        const subQuadEntry = (Array.isArray(ov.subQuads) && ov.subQuads.length === 4) ? ov.subQuads[dy * 2 + dx] : null;
                                        if (Array.isArray(ov.subQuads) && ov.subQuads.length === 4 && !subQuadEntry) continue;

                                        const subPass = (analysis && navComp && typeof navComp.classifyCliffOverlaySubPass === 'function')
                                            ? navComp.classifyCliffOverlaySubPass(analysis, ov, c, r, dx, dy, clamped)
                                            : ov.cliffPass;
                                        const subTierZ = (analysis && navComp && typeof navComp.resolveCliffSubPassTierZ === 'function')
                                            ? navComp.resolveCliffSubPassTierZ(analysis, ov, subPass, tierZ, c, r, dx, dy, clamped)
                                            : tierZ;
                                        const passDepth = computeCompanionPassDepthExact(subTierZ, subPass);

                                        if (passDepth > dummyDepth) {
                                            if (subQuadEntry) {
                                                const sqTs = (subQuadEntry.tilesetId && tilesetMap && tilesetMap.get(subQuadEntry.tilesetId)) || ovTs;
                                                blitSubQuadrant16(mapCtx, sqTs, subQuadEntry.tx || 0, subQuadEntry.ty || 0, c, r, dx, dy, tileSize, 0);
                                            } else {
                                                blitSubQuadrant16(mapCtx, ovTs, ov.tx || 0, ov.ty || 0, c, r, dx, dy, tileSize, 0, ov.flipH, ov.flipV, ov.rotation);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // 3D-High. Foreground Scattered Clumps on Upper Cliff Plateaus (`c.tierZ > elev.z`, `depth >= (Z+1)*100 + 20`),
                // drawn AFTER `Z+1` plateau `tops` (`+60`) so grass on top of an overhanging cliff renders on top of the plateau!
                if (aoiBounds && preCollectedClumpsByLayer && Array.isArray(preCollectedClumpsByLayer[lIdx]) && preCollectedClumpsByLayer[lIdx].length > 0) {
                    fcs.renderScatteredClumpsForLayer(
                        mapCtx,
                        lIdx,
                        layer,
                        aoiBounds.aoiMinC - 2,
                        aoiBounds.aoiMinR - 1,
                        aoiBounds.aoiMaxC + 2,
                        aoiBounds.aoiMaxR + aoiBounds.clumpPadRows,
                        0,
                        0,
                        tilesetMap,
                        {
                            state: st,
                            preCollectedClumps: preCollectedClumpsByLayer[lIdx],
                            filterFn: (c) => c.tierZ > elev.z && computeEntityDepthExact(c.yRoot, c.tierZ, mapHeightPx) > dummyDepth,
                            partingTarget: partingTargetForLayer
                        }
                    );
                }
            }

            mapCtx.restore();
        }

        // When behind a northern cliff overhang, draw a dashed ghost indicator ring so designer still sees where dummy stands
        if (elev.isBehindOverhang) {
            mapCtx.strokeStyle = 'rgba(56, 189, 248, 0.80)';
            mapCtx.lineWidth = 1;
            mapCtx.strokeRect(Math.round(centerX - arch.bodyW * 0.5), Math.round(dummy.y - arch.bodyH), arch.bodyW, arch.bodyH);
        }
        mapCtx.restore();

        updateTelemetryBadgeText(elev, wade, cover);
    }

    // =========================================================================
    // SECTION 4: 16x16 HIGH GRASS SUB-GRID VIEW OVERLAY (`state.showHighGrass`)
    // =========================================================================

    function renderHighGrassOverlay(mapCtx, minCol, minRow, maxCol, maxRow, tileSize) {
        const st = getState();
        const hge = root.TileWeaver.highGrassEngine;
        if (!mapCtx || !st || !st.showHighGrass || !hge) return;

        const hgGrid = hge.getCachedMapHighGrass16();
        if (!hgGrid || !hgGrid.hasAnyHighGrass || !hgGrid.data) return;

        const S = hge.getSchema();
        const subSize = Math.max(4, Math.floor((tileSize || 32) / 2));
        const minSx = Math.max(0, (minCol | 0) * 2);
        const maxSx = Math.min(hgGrid.width - 1, (maxCol | 0) * 2 + 1);
        const minSy = Math.max(0, (minRow | 0) * 2);
        const maxSy = Math.min(hgGrid.height - 1, (maxRow | 0) * 2 + 1);

        mapCtx.save();
        mapCtx.font = 'bold 8px monospace';
        mapCtx.textAlign = 'center';
        mapCtx.textBaseline = 'bottom';

        const dScale = Math.max(1, hgGrid.depthScale | 0);
        for (let sy = minSy; sy <= maxSy; sy++) {
            const rowOff = sy * hgGrid.width;
            for (let sx = minSx; sx <= maxSx; sx++) {
                const w = hgGrid.data[rowOff + sx];
                if (!w) continue;

                const upD = (w & S.UPPER_DEPTH_MASK) * dScale;
                const lowD = ((w & S.LOWER_DEPTH_MASK) >>> S.LOWER_DEPTH_SHIFT) * dScale;
                const depth = upD > 0 ? upD : lowD;
                if (depth <= 0) continue;

                const isCutout = upD > 0 ? Boolean(w & S.UPPER_CUTOUT_BIT) : Boolean(w & S.LOWER_CUTOUT_BIT);
                const px = sx * subSize;
                const py = sy * subSize;

                mapCtx.fillStyle = isCutout ? 'rgba(52, 211, 153, 0.24)' : 'rgba(16, 185, 129, 0.18)';
                mapCtx.fillRect(px, py, subSize, subSize);

                mapCtx.strokeStyle = isCutout ? 'rgba(110, 231, 183, 0.72)' : 'rgba(16, 185, 129, 0.58)';
                mapCtx.lineWidth = 1;
                mapCtx.strokeRect(px + 0.5, py + 0.5, Math.max(1, subSize - 1), Math.max(1, subSize - 1));

                // Miniature 3-blade tuft glyph at top of 16x16 sub-cell (`fillRect` crisp pixel art)
                mapCtx.fillStyle = '#6ee7b7';
                const gx = px + Math.floor(subSize * 0.5);
                const gy = py + 2;
                mapCtx.fillRect(gx - 3, gy + 1, 1, 3);
                mapCtx.fillRect(gx, gy, 1, 4);
                mapCtx.fillRect(gx + 3, gy + 1, 1, 3);

                if (subSize >= 14 && typeof mapCtx.fillText === 'function') {
                    mapCtx.fillStyle = '#ecfdf5';
                    mapCtx.fillText(String(depth), px + subSize * 0.5, py + subSize - 1);
                }
            }
        }
        mapCtx.restore();
    }

    // =========================================================================
    // SECTION 5: CONTEXTUAL HUD WIRING & TELEMETRY BADGE
    // =========================================================================

    function updateTelemetryBadgeText(elev, wade, cover = null) {
        if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
        const badge = document.getElementById('badge-dummy-telemetry');
        if (!badge) return;

        const parts = [`Z=${elev ? elev.z : 0}`];
        if (elev && elev.isBehindOverhang) parts.push('Behind Cliff');
        else if (elev && elev.isOnStairs) parts.push('Stairs');

        if (wade && wade.inHighGrass && wade.depthPx > 0) {
            parts.push(`Wade: ${wade.depthPx}px (${wade.isCutout ? 'Cutout' : 'Opaque'})`);
        } else {
            parts.push('Wade: 0px');
        }
        if (cover && cover.visualCoverPx > 0) {
            parts.push(`Cover: ${Math.round(cover.coverRatio * 100)}%`);
        }
        const nextText = parts.join(' · ');
        if (badge.textContent !== nextText) {
            badge.textContent = nextText;
        }
    }

    function syncWalkDummyHudUI() {
        if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;
        const st = getState();
        const dummy = ensureDummyState(st);
        if (!dummy) return;

        const collideBtn = document.getElementById('btn-dummy-collide');
        if (collideBtn) {
            if (dummy.collideWorld) {
                collideBtn.className = 'px-2 py-0.5 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold transition-colors flex items-center gap-1 shadow';
                collideBtn.innerHTML = '<i class="ph ph-wall"></i> Collide Cliffs &amp; Walls';
            } else {
                collideBtn.className = 'px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 text-[11px] font-semibold transition-colors flex items-center gap-1';
                collideBtn.innerHTML = '<i class="ph ph-ghost"></i> Ghost Mode';
            }
        }

        const styleSel = document.getElementById('select-dummy-wade-style');
        if (styleSel && styleSel.value !== (dummy.wadeStyle || 'crown')) {
            styleSel.value = dummy.wadeStyle || 'crown';
        }

        const sizeSel = document.getElementById('select-dummy-size');
        if (sizeSel && sizeSel.value !== (dummy.preset || 'hero_32x48')) {
            sizeSel.value = dummy.preset || 'hero_32x48';
        }
    }

    function initWalkDummyPreviewUI() {
        if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return;

        const collideBtn = document.getElementById('btn-dummy-collide');
        if (collideBtn && typeof collideBtn.addEventListener === 'function' && !collideBtn._twDummyBound) {
            collideBtn._twDummyBound = true;
            collideBtn.addEventListener('click', () => {
                const st = getState();
                const dummy = ensureDummyState(st);
                if (!dummy) return;
                dummy.collideWorld = !dummy.collideWorld;
                dummy.hopState = null;
                dummy.arcOffsetY = 0;
                syncWalkDummyHudUI();
                if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.drawMap === 'function') {
                    root.TileWeaver.rendering.drawMap();
                }
            });
        }

        const styleSel = document.getElementById('select-dummy-wade-style');
        if (styleSel && typeof styleSel.addEventListener === 'function' && !styleSel._twDummyBound) {
            styleSel._twDummyBound = true;
            styleSel.addEventListener('change', (e) => {
                const st = getState();
                const dummy = ensureDummyState(st);
                if (!dummy) return;
                dummy.wadeStyle = (e && e.target && e.target.value) || 'crown';
                if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.drawMap === 'function') {
                    root.TileWeaver.rendering.drawMap();
                }
            });
        }

        const sizeSel = document.getElementById('select-dummy-size');
        if (sizeSel && typeof sizeSel.addEventListener === 'function' && !sizeSel._twDummyBound) {
            sizeSel._twDummyBound = true;
            sizeSel.addEventListener('change', (e) => {
                const st = getState();
                const dummy = ensureDummyState(st);
                if (!dummy) return;
                const val = (e && e.target && e.target.value) || 'hero_32x48';
                dummy.preset = DUMMY_ARCHETYPES[val] ? val : 'hero_32x48';
                if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.drawMap === 'function') {
                    root.TileWeaver.rendering.drawMap();
                }
            });
        }

        if (typeof root.addEventListener === 'function' && !root._twWalkDummyBlurBound) {
            root._twWalkDummyBlurBound = true;
            root.addEventListener('blur', cancelActiveMovement);
        }

        syncWalkDummyHudUI();
    }

    const walkDummyPreviewApi = {
        DUMMY_ARCHETYPES,
        initWalkDummyPreviewUI,
        syncWalkDummyHudUI,
        cancelActiveMovement,
        handlePointerDown,
        handlePointerMove,
        handlePointerUp,
        handleKeyDown,
        handleKeyUp,
        moveDummyByDelta,
        renderWalkDummyPass,
        renderHighGrassOverlay
    };

    root.TileWeaver.walkDummyPreview = walkDummyPreviewApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = walkDummyPreviewApi;
    }
})();
