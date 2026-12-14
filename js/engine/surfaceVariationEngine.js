/**
 * @fileoverview TileWeaver - Cell-Exact Floor & Surface Variation Sampler Engine
 * @subsystem Engine / Procedural Surface Variation, Blue-Noise Anti-Clumping & Wear Zones
 * @archetype ZeroGC-SpatialSurfaceSampler
 * @tickBudget <= 0.002ms per sampled cell; zero render-loop overhead (baked into `layer.data`)
 * -------------------------------------------------------------------------------------------
 * Powers `isSurface: true` Floor & Surface Variation Swatches (`🪵 Floors`), delivering:
 * 1. Cross-platform deterministic 32-bit Murmur3 spatial hashing (`hashUint32`, `hashCoords2D`)
 *    with stroke-salt support (zero mid-drag flicker + 1-click dab-to-reroll on new strokes).
 * 2. Variance-compensated smooth bilinear 2D Value Noise (`sampleSmoothWearNoise`) for coherent
 *    `'organic'` room wear zones (also shared with Dual-Grid `autotile.resolveSlotEntry`).
 * 3. Pattern-Phase Modes (`'free'`, `'checkerboard'` `(col + row) & 1`, `'running_bond'` `row & 1`).
 * 4. Radius-scaled Taboo Anti-Clumping: `3x3` Moore (8-neighbor) exclusion for standard variants
 *    plus `5x5` Chebyshev (`R = 2`) exclusion for rare accent/hero tiles (`rate <= 10%`), with
 *    graceful multi-tier fallback so small 2-tile pools never deadlock.
 * 5. Opt-in axis-specific safe transform multipliers (`allowFlipH`, `allowFlipV`, `allowRotate90`
 *    — all `false` by default to protect directional wood grain and oblique 3/4 bevel lighting).
 * 6. One-click `rerollSurfaceMaterialOnMap()` scanline map re-sampler with full Undo/Redo support.
 *
 * @developerExtensibility
 * - **Adding New Pattern-Phase Modes**: Extend `filterByPatternPhase()` (e.g., `'col_stripes'` or `' herringbone'`)
 *   and add the corresponding `<option>` to `#mat-prop-pattern-mode` in `index.html`.
 * - **Adding Multi-Tile (`2x1` / `2x2`) Hero Stamp Domino Packing**: Run a non-overlapping domino pre-pass
 *   over the sorted BFS `queue` in `viewport.floodFill()` (or `rerollSurfaceMaterialOnMap()`) before the `1x1`
 *   scanline loop, stamping constituent `{ tx + dc, ty + dr, surfaceMaterialId }` cells.
 * - **Export Schema Extension**: Per-cell provenance is persisted sparsely as `fm` inside `twCellMeta`
 *   in `js/engine/exportImport.js` while `layer.data` emits 100% standard `1x1` Tiled GIDs + flip bitmasks.
 */

(function() {
    'use strict';

    const root = typeof window !== 'undefined' ? window : (typeof global !== 'undefined' ? global : (typeof globalThis !== 'undefined' ? globalThis : {}));
    root.TileWeaver = root.TileWeaver || {};

    const getState = () => (root.TileWeaver.stateModule && root.TileWeaver.stateModule.state) || root.TileWeaver.state;

    /** Rare-accent rate ceiling (%) triggering `5x5` Chebyshev radius-2 taboo spacing */
    const RARE_ACCENT_RATE_THRESHOLD = 10.0;

    /**
     * Fast, cross-platform deterministic 32-bit unsigned avalanche hash for `(col, row, salt)`.
     * Avoids `Math.sin` transcendental precision drift across CPU/GPU implementations.
     *
     * @param {number} col - Grid column coordinate.
     * @param {number} row - Grid row coordinate.
     * @param {number} [salt=0] - Stroke or channel salt.
     * @returns {number} Unsigned 32-bit integer `[0, 4294967295]`.
     */
    function hashUint32(col, row, salt = 0) {
        let h = (
            Math.imul(col | 0, 0x27d4eb2d) ^
            Math.imul(row | 0, 0x165667b1) ^
            Math.imul(salt | 0, 0x9e3779b9)
        ) >>> 0;
        h ^= h >>> 15;
        h = Math.imul(h, 0x85ebca6b) >>> 0;
        h ^= h >>> 13;
        h = Math.imul(h, 0xc2b2ae35) >>> 0;
        h ^= h >>> 16;
        return h >>> 0;
    }

    /**
     * Deterministic uniform spatial hash in `[0, 1)`.
     *
     * @param {number} col - Grid column coordinate.
     * @param {number} row - Grid row coordinate.
     * @param {number} [salt=0] - Stroke or channel salt.
     * @returns {number} Normalized float in `[0, 1)`.
     */
    function hashCoords2D(col, row, salt = 0) {
        return hashUint32(col, row, salt) / 4294967296.0;
    }

    /**
     * Evaluates a single variance-compensated smoothstep bilinear 2D value-noise octave in `[0, 1)`.
     * Compensates for Irwin-Hall variance shrinkage at cell interiors so rare `1%..10%` thresholds
     * remain reachable across the entire field.
     *
     * @param {number} col - Grid column coordinate.
     * @param {number} row - Grid row coordinate.
     * @param {number} scale - Feature wavelength in cells (`>= 2`).
     * @param {number} salt - Deterministic noise seed/salt.
     * @returns {number} Smoothly varying float in `[0, 1)`.
     */
    function evalValueNoiseOctave(col, row, scale, salt) {
        const inv = 1.0 / Math.max(1.0, scale);
        const gx = col * inv;
        const gy = row * inv;
        const x0 = Math.floor(gx);
        const y0 = Math.floor(gy);
        const fx = gx - x0;
        const fy = gy - y0;

        // Cubic Hermite smoothstep
        const ux = fx * fx * (3.0 - 2.0 * fx);
        const uy = fy * fy * (3.0 - 2.0 * fy);

        const n00 = hashCoords2D(x0, y0, salt);
        const n10 = hashCoords2D(x0 + 1, y0, salt);
        const n01 = hashCoords2D(x0, y0 + 1, salt);
        const n11 = hashCoords2D(x0 + 1, y0 + 1, salt);

        const nx0 = n00 + (n10 - n00) * ux;
        const nx1 = n01 + (n11 - n01) * ux;
        const raw = nx0 + (nx1 - nx0) * uy;

        // Variance restoration factor for convex combination of 4 independent uniform [0,1) corners
        const w00 = (1.0 - ux) * (1.0 - uy);
        const w10 = ux * (1.0 - uy);
        const w01 = (1.0 - ux) * uy;
        const w11 = ux * uy;
        const sigma = Math.sqrt(w00 * w00 + w10 * w10 + w01 * w01 + w11 * w11);
        const stretched = 0.5 + (raw - 0.5) / Math.max(0.56, sigma);

        if (stretched <= 0) return 0;
        if (stretched >= 0.999999) return 0.999999;
        return stretched;
    }

    /**
     * Multi-octave smooth 2D organic wear-zone noise in `[0, 1)` (`~6-tile` primary wavelength).
     * Produces coherent clusters of worn/scuffed/mossy floor or ground variations while avoiding
     * periodic grid artifacts.
     *
     * @param {number} col - Grid column coordinate.
     * @param {number} row - Grid row coordinate.
     * @param {number} [salt=0] - Optional stroke/seed salt.
     * @param {number} [wavelength=6] - Macro wear-patch wavelength in tiles.
     * @returns {number} Normalized organic noise value in `[0, 1)`.
     */
    function sampleSmoothWearNoise(col, row, salt = 0, wavelength = 6) {
        const baseScale = Math.max(2, wavelength || 6);
        const macro = evalValueNoiseOctave(col, row, baseScale, (salt ^ 0x517cc1b7) >>> 0);
        const detail = evalValueNoiseOctave(col, row, Math.max(2, baseScale * 0.5), (salt ^ 0x1b873593) >>> 0);
        const jitter = hashCoords2D(col, row, (salt ^ 0x7f4a7c15) >>> 0);

        // Blend macro wear zone (80%) + medium detail (15%) + subtle edge dither (5%) and preserve full [0,1) span
        const blended = macro * 0.80 + detail * 0.15 + jitter * 0.05;
        const stretched = 0.5 + (blended - 0.5) * 1.18;
        if (stretched <= 0) return 0;
        if (stretched >= 0.999999) return 0.999999;
        return stretched;
    }

    /**
     * Returns normalized variation entries for a surface material, falling back to `material.tx/ty`.
     *
     * @param {Object} material - Surface material definition from `state.materials`.
     * @returns {Array<Object>} Normalized variation array `[{ tx, ty, rate, weight, locked, isBase, phaseGroup }, ...]`.
     */
    function getNormalizedMaterialVariations(material) {
        if (!material) return [];
        const stateMod = root.TileWeaver.stateModule;
        if (stateMod && typeof stateMod.normalizeSurfaceVariations === 'function') {
            return stateMod.normalizeSurfaceVariations(material.variations, {
                tx: typeof material.tx === 'number' ? material.tx : 0,
                ty: typeof material.ty === 'number' ? material.ty : 0
            });
        }
        if (Array.isArray(material.variations) && material.variations.length > 0) {
            return material.variations;
        }
        if (typeof material.tx === 'number' && typeof material.ty === 'number') {
            return [{ tx: material.tx, ty: material.ty, rate: 100, weight: 100, locked: false, isBase: true, phaseGroup: 'A' }];
        }
        return [];
    }

    /**
     * Filters variation candidates according to `material.patternMode` (`'free'`, `'checkerboard'`, `'running_bond'`).
     * Falls back gracefully to the full pool if the active phase group has no assigned variations.
     *
     * @param {Array<Object>} variations - Normalized variation list.
     * @param {string} patternMode - `'free'` | `'checkerboard'` | `'running_bond'`.
     * @param {number} col - Grid column.
     * @param {number} row - Grid row.
     * @returns {Array<Object>} Phase-eligible variation subset.
     */
    function filterByPatternPhase(variations, patternMode, col, row) {
        if (!patternMode || patternMode === 'free' || variations.length <= 1) {
            return variations;
        }
        let targetGroup = 'A';
        if (patternMode === 'checkerboard') {
            targetGroup = (((col + row) & 1) === 0) ? 'A' : 'B';
        } else if (patternMode === 'running_bond') {
            targetGroup = ((row & 1) === 0) ? 'A' : 'B';
        } else {
            return variations;
        }

        const matched = [];
        for (let i = 0; i < variations.length; i++) {
            const v = variations[i];
            const grp = v.phaseGroup === 'B' ? 'B' : 'A';
            if (grp === targetGroup) matched.push(v);
        }
        return matched.length > 0 ? matched : variations;
    }

    /**
     * Applies radius-scaled taboo anti-clumping against `layerData` neighbors:
     * - Tier 1 (Strict): Excludes any candidate appearing in `3x3` Moore neighborhood (`Chebyshev == 1`),
     *   AND excludes rare accents (`!isBase && rate <= 10%`) appearing in `5x5` (`Chebyshev <= 2`).
     * - Tier 2 (Relaxed `3x3` Moore): Relaxes `5x5` rare exclusion if Tier 1 emptied the pool.
     * - Tier 3 (Relaxed 4-Way Cardinal): Checks only `(N, S, E, W)` orthogonal neighbors (ideal for 2-tile pools).
     * - Tier 4 (Deadlock-Free Fallback): Returns `pool` unmodified if even 4-way neighbors exhaust all tiles.
     *
     * @param {Array<Object>} pool - Phase-filtered candidate variations.
     * @param {Object} material - Surface material definition.
     * @param {Array<Array<Object|null>>|null} layerData - 2D `layer.data` array.
     * @param {number} col - Target cell column.
     * @param {number} row - Target cell row.
     * @returns {Array<Object>} Surviving anti-clumped candidate variations.
     */
    function filterByAntiClump(pool, material, layerData, col, row) {
        if (!pool || pool.length <= 1) return pool;
        if (!material || material.avoidAdjacentDuplicates === false) return pool;
        if (!Array.isArray(layerData) || layerData.length === 0) return pool;

        const mapH = layerData.length;
        const tsId = material.tilesetId || null;

        // Collect neighbor tile coordinates by proximity ring (zero Map/Set string allocation for tiny rings)
        const orthoCoords = [];   // |dc| + |dr| === 1 (max 4)
        const mooreCoords = [];   // max(|dc|, |dr|) === 1 (max 8)
        const radius2Coords = []; // max(|dc|, |dr|) <= 2 (max 24)

        const rMin = Math.max(0, row - 2);
        const rMax = Math.min(mapH - 1, row + 2);

        for (let nr = rMin; nr <= rMax; nr++) {
            const rowArr = layerData[nr];
            if (!Array.isArray(rowArr)) continue;
            const cMin = Math.max(0, col - 2);
            const cMax = Math.min(rowArr.length - 1, col + 2);
            for (let nc = cMin; nc <= cMax; nc++) {
                if (nc === col && nr === row) continue;
                const cell = rowArr[nc];
                if (!cell || cell.isOverlayOnly || typeof cell.tx !== 'number' || typeof cell.ty !== 'number') continue;
                if (tsId && cell.tilesetId && cell.tilesetId !== tsId) continue;

                const adc = nc > col ? (nc - col) : (col - nc);
                const adr = nr > row ? (nr - row) : (row - nr);
                const cheb = adc > adr ? adc : adr;

                radius2Coords.push(cell.tx, cell.ty);
                if (cheb === 1) {
                    mooreCoords.push(cell.tx, cell.ty);
                    if (adc + adr === 1) {
                        orthoCoords.push(cell.tx, cell.ty);
                    }
                }
            }
        }

        if (radius2Coords.length === 0) return pool;

        const hasCoord = (flatPairs, tx, ty) => {
            for (let i = 0; i < flatPairs.length; i += 2) {
                if (flatPairs[i] === tx && flatPairs[i + 1] === ty) return true;
            }
            return false;
        };

        const isRareAccent = (v) => Boolean(
            !v.isBase &&
            typeof v.rate === 'number' &&
            v.rate > 0 &&
            v.rate <= RARE_ACCENT_RATE_THRESHOLD &&
            pool.length >= 2
        );

        const poolHasNonRare = pool.some(v => !isRareAccent(v) && (v.rate || 0) > 0);

        const hasViableCandidate = (arr) => {
            if (arr.length === 0) return false;
            if (poolHasNonRare) {
                // Never allow a 4-clique diagonal pinch of common planks to leave ONLY a rare accent
                // (which would force a 4% knot-hole to spawn at 100% probability on pinched cells!)
                for (let i = 0; i < arr.length; i++) {
                    if (!isRareAccent(arr[i]) && (arr[i].rate || 0) > 0) return true;
                }
                return false;
            }
            for (let i = 0; i < arr.length; i++) {
                if ((arr[i].rate || 0) > 0) return true;
            }
            return true;
        };

        // Tier 1: 3x3 Moore (8-way) for common tiles + 5x5 Chebyshev R=2 for rare accents (rate <= 10%)
        const tier1 = [];
        for (let i = 0; i < pool.length; i++) {
            const v = pool[i];
            const blocked = isRareAccent(v)
                ? hasCoord(radius2Coords, v.tx, v.ty)
                : hasCoord(mooreCoords, v.tx, v.ty);
            if (!blocked) tier1.push(v);
        }
        if (hasViableCandidate(tier1)) return tier1;

        // Tier 2: Relax common tiles to 4-way orthogonal (N,S,E,W) while STRICTLY preserving 5x5 rare-accent spacing!
        const tier2 = [];
        for (let i = 0; i < pool.length; i++) {
            const v = pool[i];
            const blocked = isRareAccent(v)
                ? hasCoord(radius2Coords, v.tx, v.ty)
                : hasCoord(orthoCoords, v.tx, v.ty);
            if (!blocked) tier2.push(v);
        }
        if (hasViableCandidate(tier2)) return tier2;

        // Tier 3: Tight 2-tile pool fallback (still protecting 5x5 rare accents if any non-rare tile exists)
        if (poolHasNonRare) {
            const tier3 = [];
            for (let i = 0; i < pool.length; i++) {
                const v = pool[i];
                if (!isRareAccent(v) || !hasCoord(radius2Coords, v.tx, v.ty)) {
                    tier3.push(v);
                }
            }
            if (tier3.length > 0) return tier3;
        }

        return pool;
    }

    /**
     * Picks a single variation entry from `candidates` according to `distributionMode` (`'uniform'` | `'organic'`).
     *
     * @param {Array<Object>} candidates - Surviving candidate variations.
     * @param {string} distributionMode - `'uniform'` | `'organic'`.
     * @param {number} col - Target cell column.
     * @param {number} row - Target cell row.
     * @param {number} strokeSalt - Deterministic stroke salt.
     * @returns {Object} Chosen variation `{ tx, ty, ... }`.
     */
    function pickWeightedCandidate(candidates, distributionMode, col, row, strokeSalt) {
        if (candidates.length === 1) return candidates[0];

        let totalRate = 0;
        for (let i = 0; i < candidates.length; i++) {
            totalRate += Math.max(0, parseFloat(candidates[i].rate) || 0);
        }

        // Equal-weight fallback if all surviving candidates had 0% rate
        if (totalRate <= 0) {
            const idx = hashUint32(col, row, strokeSalt) % candidates.length;
            return candidates[idx];
        }

        if (distributionMode === 'organic') {
            // Identify primary clean anchor candidate vs. secondary wear/accent candidates
            let primaryIdx = 0;
            let bestRate = -1;
            for (let i = 0; i < candidates.length; i++) {
                if (candidates[i].isBase) {
                    primaryIdx = i;
                    break;
                }
                const r = Math.max(0, parseFloat(candidates[i].rate) || 0);
                if (r > bestRate) {
                    bestRate = r;
                    primaryIdx = i;
                }
            }

            const primary = candidates[primaryIdx];
            const primaryRate = Math.max(0, parseFloat(primary.rate) || 0);
            const decorRateSum = Math.max(0, totalRate - primaryRate);

            if (decorRateSum <= 0) return primary;

            const baseThreshold = primaryRate / totalRate;
            const wearNoise = sampleSmoothWearNoise(col, row, strokeSalt, 6);
            if (wearNoise < baseThreshold) {
                return primary;
            }

            // Inside an organic wear patch: mix secondary decorators cleanly without concentric bullseye rings
            const detailRoll = hashCoords2D(col, row, (strokeSalt ^ 0x2c1b3c6d) >>> 0) * decorRateSum;
            let accum = 0;
            for (let i = 0; i < candidates.length; i++) {
                if (i === primaryIdx) continue;
                accum += Math.max(0, parseFloat(candidates[i].rate) || 0);
                if (detailRoll <= accum) return candidates[i];
            }
            return candidates[candidates.length - 1];
        }

        // Standard 'uniform' spatial hash weighted roll
        const roll = hashCoords2D(col, row, strokeSalt) * totalRate;
        let accum = 0;
        for (let i = 0; i < candidates.length; i++) {
            accum += Math.max(0, parseFloat(candidates[i].rate) || 0);
            if (roll <= accum) return candidates[i];
        }
        return candidates[0];
    }

    /**
     * Resolves opt-in safe axis-specific transforms (`allowFlipH`, `allowFlipV`, `allowRotate90`).
     * All transform flags default to `false / 0` to protect directional wood grain and oblique bevels.
     * When enabled and anti-clumping is active, prefers transform orientations distinct from adjacent
     * neighbors using the same `(tx, ty)` tile.
     *
     * @param {Object} material - Surface material definition.
     * @param {Object} chosenVar - Selected variation entry `{ tx, ty }`.
     * @param {Array<Array<Object|null>>|null} layerData - Optional `layer.data` for neighbor orientation diversity.
     * @param {number} col - Grid column.
     * @param {number} row - Grid row.
     * @param {number} strokeSalt - Deterministic stroke salt.
     * @returns {{ flipH: boolean, flipV: boolean, rotation: number }}
     */
    function rollSafeTransforms(material, chosenVar, layerData, col, row, strokeSalt) {
        const allowH = Boolean(material && material.allowFlipH);
        const allowV = Boolean(material && material.allowFlipV);
        const allowRot = Boolean(material && material.allowRotate90);

        if (!allowH && !allowV && !allowRot) {
            return { flipH: false, flipV: false, rotation: 0 };
        }

        const hOpts = allowH ? [false, true] : [false];
        const vOpts = allowV ? [false, true] : [false];
        const rOpts = allowRot ? [0, 90, 180, 270] : [0];

        const combos = [];
        for (let ri = 0; ri < rOpts.length; ri++) {
            for (let hi = 0; hi < hOpts.length; hi++) {
                for (let vi = 0; vi < vOpts.length; vi++) {
                    combos.push({ flipH: hOpts[hi], flipV: vOpts[vi], rotation: rOpts[ri] });
                }
            }
        }
        if (combos.length <= 1) return combos[0] || { flipH: false, flipV: false, rotation: 0 };

        let filtered = combos;
        if (material && material.avoidAdjacentDuplicates !== false && Array.isArray(layerData) && chosenVar) {
            const mapH = layerData.length;
            const rMin = Math.max(0, row - 1);
            const rMax = Math.min(mapH - 1, row + 1);
            const nonMatching = combos.filter(cand => {
                for (let nr = rMin; nr <= rMax; nr++) {
                    const rowArr = layerData[nr];
                    if (!Array.isArray(rowArr)) continue;
                    const cMin = Math.max(0, col - 1);
                    const cMax = Math.min(rowArr.length - 1, col + 1);
                    for (let nc = cMin; nc <= cMax; nc++) {
                        if (nc === col && nr === row) continue;
                        const nb = rowArr[nc];
                        if (!nb || nb.tx !== chosenVar.tx || nb.ty !== chosenVar.ty) continue;
                        if (Boolean(nb.flipH) === cand.flipH &&
                            Boolean(nb.flipV) === cand.flipV &&
                            (nb.rotation || 0) === cand.rotation) {
                            return false;
                        }
                    }
                }
                return true;
            });
            if (nonMatching.length > 0) filtered = nonMatching;
        }

        const idx = hashUint32(col, row, (strokeSalt ^ 0x6a09e667) >>> 0) % filtered.length;
        return filtered[idx];
    }

    /**
     * Samples a single `1x1` cell-exact variation tile from an `isSurface: true` Floor Swatch.
     *
     * @param {Object} material - Surface material definition from `state.materials`.
     * @param {Object} [options]
     * @param {number} [options.col=0] - Target grid column.
     * @param {number} [options.row=0] - Target grid row.
     * @param {Array<Array<Object|null>>|null} [options.layerData=null] - Target layer's 2D `data` grid for neighbor anti-clumping.
     * @param {number} [options.strokeSalt=0] - Stroke salt (`state.surfaceStrokeSalt`).
     * @returns {{ tx: number, ty: number, tilesetId: string, flipH: boolean, flipV: boolean, rotation: number, surfaceMaterialId: string }|null}
     */
    function sampleSurfaceVariation(material, options = {}) {
        if (!material) return null;
        const variations = getNormalizedMaterialVariations(material);
        if (variations.length === 0) return null;

        const col = options.col | 0;
        const row = options.row | 0;
        const layerData = options.layerData || null;
        const strokeSalt = (options.strokeSalt | 0);
        const patternMode = material.patternMode || 'free';
        const distributionMode = material.distributionMode || 'uniform';

        // 1. Pattern-Phase selection ('free' | 'checkerboard' | 'running_bond')
        const phasePool = filterByPatternPhase(variations, patternMode, col, row);

        // 2. Radius-scaled 3x3 Moore + 5x5 rare-accent anti-clumping
        const antiClumpedPool = filterByAntiClump(phasePool, material, layerData, col, row);

        // 3. Weighted uniform or smooth bilinear 2D organic wear-zone roll
        // In running_bond fallback (when all tiles share Group A), offset odd-row hash salt so plank joints still stagger
        const effectiveSalt = (patternMode === 'running_bond' && (row & 1) === 1 && phasePool.length === variations.length)
            ? ((strokeSalt ^ Math.imul((col + 17) | 0, 0x45d9f3b)) >>> 0)
            : strokeSalt;
        const chosen = pickWeightedCandidate(antiClumpedPool, distributionMode, col, row, effectiveSalt);

        // 4. Opt-in safe axis-specific transform roll
        const xform = rollSafeTransforms(material, chosen, layerData, col, row, effectiveSalt);

        return {
            tx: chosen.tx,
            ty: chosen.ty,
            tilesetId: material.tilesetId,
            flipH: xform.flipH,
            flipV: xform.flipV,
            rotation: xform.rotation,
            surfaceMaterialId: material.id
        };
    }

    /**
     * Samples a Floor Swatch cell for `(col, row)` on `layer` and attaches any live 2.5D
     * cliff, interior wallpaper, contact-shadow, or portal overlays (`overBase`) at that coordinate.
     *
     * @param {Object} layer - Target `tilelayer` object.
     * @param {number} col - Grid column.
     * @param {number} row - Grid row.
     * @param {Object} material - Surface material definition (`isSurface: true`).
     * @param {number} [strokeSalt=0] - Active stroke salt.
     * @returns {Object|null} Ready-to-write `layer.data[row][col]` cell object.
     */
    function buildSurfaceCellForLayer(layer, col, row, material, strokeSalt = 0) {
        if (!layer || !material) return null;
        const sampled = sampleSurfaceVariation(material, {
            col,
            row,
            layerData: layer.data || null,
            strokeSalt
        });
        if (!sampled) return null;

        const compositor = root.TileWeaver.overlayCompositor;
        const existingCell = (layer.data && layer.data[row]) ? layer.data[row][col] : null;
        if (compositor && typeof compositor.composeCellOverlays === 'function') {
            const ovs = compositor.composeCellOverlays(layer, col, row, existingCell);
            if (Array.isArray(ovs) && ovs.length > 0) {
                sampled.overlays = ovs;
            }
        } else if (existingCell && Array.isArray(existingCell.overlays) && existingCell.overlays.length > 0) {
            sampled.overlays = existingCell.overlays.slice();
        }

        return sampled;
    }

    /**
     * Counts how many painted cells across `state.mapLayers` (or a specific layer) reference `materialId`.
     *
     * @param {string} materialId - Surface material ID (`mat_...`).
     * @param {Object} [options]
     * @param {number|null} [options.layerIndex=null] - Optional single layer index (`null` scans all tile layers).
     * @returns {number} Total painted cell count matching `cell.surfaceMaterialId === materialId`.
     */
    function countPaintedSurfaceCells(materialId, options = {}) {
        const st = getState();
        if (!st || !materialId || !Array.isArray(st.mapLayers)) return 0;
        const onlyIdx = typeof options.layerIndex === 'number' ? options.layerIndex : null;
        let count = 0;

        for (let li = 0; li < st.mapLayers.length; li++) {
            if (onlyIdx !== null && li !== onlyIdx) continue;
            const layer = st.mapLayers[li];
            if (!layer || layer.type === 'objectgroup' || !Array.isArray(layer.data)) continue;
            for (let r = 0; r < layer.data.length; r++) {
                const rowArr = layer.data[r];
                if (!Array.isArray(rowArr)) continue;
                for (let c = 0; c < rowArr.length; c++) {
                    const cell = rowArr[c];
                    if (cell && cell.surfaceMaterialId === materialId) {
                        count++;
                    }
                }
            }
        }
        return count;
    }

    /**
     * Re-rolls all painted cells belonging to `materialId` across the map (or active layer) in scanline
     * order within a single transactional Undo/Redo history entry, invalidating dirty render chunks.
     *
     * @param {string} materialId - Target `isSurface` material ID.
     * @param {Object} [options]
     * @param {number|null} [options.layerIndex=null] - Optional single layer index (`null` = all unlocked tile layers).
     * @param {boolean} [options.recordHistory=true] - Record an Undo/Redo transaction before mutating cells.
     * @returns {{ rerolledCount: number, affectedLayers: number }}
     */
    function rerollSurfaceMaterialOnMap(materialId, options = {}) {
        const st = getState();
        if (!st || !materialId || !Array.isArray(st.materials) || !Array.isArray(st.mapLayers)) {
            return { rerolledCount: 0, affectedLayers: 0 };
        }
        const mat = st.materials.find(m => m && m.isSurface && m.id === materialId);
        if (!mat) return { rerolledCount: 0, affectedLayers: 0 };

        const onlyIdx = typeof options.layerIndex === 'number' ? options.layerIndex : null;
        const recordHistory = options.recordHistory !== false;
        const hist = root.TileWeaver.history;

        st.surfaceStrokeSalt = ((st.surfaceStrokeSalt || 0) + 1) >>> 0;
        const nextSalt = st.surfaceStrokeSalt;

        let startedTx = false;
        if (recordHistory && hist) {
            if (typeof hist.beginHistoryTransaction === 'function') {
                hist.beginHistoryTransaction('reroll-surface-swatch');
                startedTx = true;
            } else if (typeof hist.pushHistoryState === 'function') {
                hist.pushHistoryState();
            }
        }

        let rerolledCount = 0;
        let affectedLayers = 0;

        for (let li = 0; li < st.mapLayers.length; li++) {
            if (onlyIdx !== null && li !== onlyIdx) continue;
            const layer = st.mapLayers[li];
            if (!layer || layer.type === 'objectgroup' || layer.locked || !Array.isArray(layer.data)) continue;

            // Two-pass per layer: clear stale neighbor bias on target cells' variations only as scanline advances,
            // by nulling `tx/ty` sentinel on cells slated for re-roll so scanline neighbors reflect fresh rolls!
            const targetCoords = [];
            for (let r = 0; r < layer.data.length; r++) {
                const rowArr = layer.data[r];
                if (!Array.isArray(rowArr)) continue;
                for (let c = 0; c < rowArr.length; c++) {
                    const cell = rowArr[c];
                    if (cell && cell.surfaceMaterialId === materialId) {
                        if (startedTx && hist && typeof hist.recordCellDelta === 'function') {
                            hist.recordCellDelta(li, c, r, cell);
                        }
                        targetCoords.push(c, r);
                    }
                }
            }

            if (targetCoords.length === 0) continue;
            affectedLayers++;

            // Reset tx/ty on queued cells before scanline pass so old tiles down-right don't over-constrain new rolls
            for (let ti = 0; ti < targetCoords.length; ti += 2) {
                const tc = targetCoords[ti];
                const tr = targetCoords[ti + 1];
                const prev = layer.data[tr][tc];
                layer.data[tr][tc] = prev ? Object.assign({}, prev, { tx: -9999, ty: -9999 }) : null;
            }

            for (let ti = 0; ti < targetCoords.length; ti += 2) {
                const tc = targetCoords[ti];
                const tr = targetCoords[ti + 1];
                layer.data[tr][tc] = buildSurfaceCellForLayer(layer, tc, tr, mat, nextSalt);
                rerolledCount++;
            }
        }

        if (startedTx && hist && typeof hist.commitHistoryTransaction === 'function') {
            hist.commitHistoryTransaction();
        }

        if (rerolledCount > 0) {
            st.isDirty = true;
            if (root.TileWeaver.rendering && typeof root.TileWeaver.rendering.markAllChunksDirty === 'function') {
                root.TileWeaver.rendering.markAllChunksDirty();
            }
        }

        return { rerolledCount, affectedLayers };
    }

    const surfaceVariationEngineApi = {
        RARE_ACCENT_RATE_THRESHOLD,
        hashUint32,
        hashCoords2D,
        sampleSmoothWearNoise,
        getNormalizedMaterialVariations,
        filterByPatternPhase,
        filterByAntiClump,
        sampleSurfaceVariation,
        buildSurfaceCellForLayer,
        countPaintedSurfaceCells,
        rerollSurfaceMaterialOnMap
    };

    root.TileWeaver.surfaceVariationEngine = surfaceVariationEngineApi;

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = surfaceVariationEngineApi;
    }
})();
