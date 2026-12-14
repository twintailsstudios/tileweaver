/**
 * @fileoverview generate_tall_grass_clumps_strip.js - Procedural 16-Bit Pixel-Art 4x (64x112) Tall Foliage Clump Strip Generator
 * @subsystem Asset Generation & Option #2 Scattered Clump Occlusion (`160px+` TastyTails Character Support)
 * @frameBudget Offline deterministic build-time asset generator (< 35ms in Node.js)
 * @coordinateSpace SheetPX [256 x 112] = 4 Horizontal Frames of [64 x 112] (`margin = 0`, `spacing = 0`), bottom-center root `(32, 111)`
 * @exportCompatibility Single-file horizontal strip PNG (`assets/tall_grass_clumps_64x112.png`) loadable via 1-click `+ Slice Strip`
 *                      in TileWeaver Material Properties AND `this.load.image()` in Phaser 3 (`tastytails.net`).
 * ---------------------------------------------------------------------------------------------------------------------
 *
 * STRIP FRAME ANATOMY (`256 x 112 px`, 4 Frames @ `64 x 112 px`):
 *   - Frame 0 `(x:   0..63,  104px tall)`: Sweeping Highland Meadow Clump (dense `54px` dark-emerald root cushion + V-notched upper blades)
 *   - Frame 1 `(x:  64..127, 110px tall)`: Wind-Arched Tall Spire Clump (reaches `~69%` of a `160px` character sprite)
 *   - Frame 2 `(x: 128..191,  98px tall)`: Highland Blossom Tall Clump (cream-and-gold wildflowers woven at waist-to-chest height)
 *   - Frame 3 `(x: 192..255, 106px tall)`: Golden Prairie Seed-Plume Clump (tall swaying amber/gold seed plumes)
 *
 * Palette matches `assets/tall_grass_overlay_6x3.png` 1:1 so scattered clumps fuse seamlessly into Dual-Grid `32x32` root turf!
 */

'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { createCanvas } = require('@napi-rs/canvas');

const FRAME_W = 64;
const FRAME_H = 112;
const FRAME_COUNT = 4;
const SHEET_W = FRAME_W * FRAME_COUNT; // 256px
const SHEET_H = FRAME_H;               // 112px

// Exact 16-Bit Highland Emerald -> Chartreuse Palette harmonized with `generate_tall_grass_6x3_tileset.js`
const PAL = Object.freeze({
    ROOT_AO:      [12, 58,  34, 255],  // #0c3a22 - deep forest root crease
    STALK_DEEP:   [16, 82,  46, 255],  // #10522e - interlocking lower-bed emerald shadow
    BLADE_DARK:   [23, 108, 59, 255],  // #176c3b - shaded lower-mid leaf body
    BLADE_MID:    [36, 144, 76, 255],  // #24904c - saturated emerald mid-blade
    BLADE_LIT:    [72, 192, 100, 255], // #48c064 - upper NW-lit sweeping leaf
    BLADE_TIP:    [152, 228, 72, 255], // #98e448 - warm chartreuse sunlit tip
    BLADE_SPEC:   [214, 248, 128, 255],// #d6f880 - crisp NW crest highlight

    SHADOW_NEAR:  [8,  32,  18, 92],   // soft ground contact ambient occlusion
    SHADOW_FAR:   [8,  32,  18, 38],

    // Frame 2 Wildflower Blossom Accents
    PETAL_CREAM:  [255, 251, 228, 255],
    PETAL_SHADE:  [214, 228, 198, 255],
    POLLEN_GOLD:  [250, 196, 36,  255],

    // Frame 3 Prairie Seed-Plume Accents
    PLUME_DARK:   [161, 98,  20,  255],
    PLUME_GOLD:   [230, 170, 44,  255],
    PLUME_BRIGHT: [253, 226, 108, 255]
});

/**
 * Alpha-over integer pixel writer inside `[frameOx .. frameOx + 63] x [0 .. 111]`.
 * When `preserveBrighter` is `true`, existing opaque pixels with equal/higher green luminance
 * (such as foreground `BLADE_SPEC` / `BLADE_TIP` leaf sheaths) are never darkened.
 */
function putPixelInFrame(buf, frameIdx, lx, ly, rgba, preserveBrighter = false) {
    const ix = Math.round(lx);
    const iy = Math.round(ly);
    if (ix < 0 || ix >= FRAME_W || iy < 0 || iy >= FRAME_H) return;
    const gx = frameIdx * FRAME_W + ix;
    const off = (iy * SHEET_W + gx) * 4;
    if (preserveBrighter && buf[off + 3] >= 255 && buf[off + 1] >= rgba[1]) {
        return;
    }
    const sa = rgba[3];
    if (sa >= 255 || buf[off + 3] === 0) {
        buf[off] = rgba[0];
        buf[off + 1] = rgba[1];
        buf[off + 2] = rgba[2];
        buf[off + 3] = sa;
        return;
    }
    const inv = (255 - sa) / 255;
    const da = buf[off + 3] / 255;
    const outA = (sa / 255) + da * inv;
    if (outA <= 0) return;
    buf[off] = Math.round(((rgba[0] * (sa / 255)) + buf[off] * da * inv) / outA);
    buf[off + 1] = Math.round(((rgba[1] * (sa / 255)) + buf[off + 1] * da * inv) / outA);
    buf[off + 2] = Math.round(((rgba[2] * (sa / 255)) + buf[off + 2] * da * inv) / outA);
    buf[off + 3] = Math.min(255, Math.round(outA * 255));
}

/**
 * Renders a softly feathered elliptical ground contact shadow at the root base (`y = 104..111`).
 */
function paintGroundShadow(buf, frameIdx) {
    const cx = 31.5;
    const cy = 107.5;
    for (let y = 102; y < FRAME_H; y++) {
        for (let x = 4; x < FRAME_W - 4; x++) {
            const nx = (x - cx) / 25.0;
            const ny = (y - cy) / 4.2;
            const d2 = nx * nx + ny * ny;
            if (d2 <= 0.58) {
                putPixelInFrame(buf, frameIdx, x, y, PAL.SHADOW_NEAR);
            } else if (d2 <= 1.0) {
                putPixelInFrame(buf, frameIdx, x, y, PAL.SHADOW_FAR);
            }
        }
    }
}

/**
 * Renders a single tapered, wind-curved 16-bit pixel-art grass blade from `(rootX, rootY)` up by `heightPx`
 * with quadratic curvature `bendPx` and base half-width `baseHalfW`.
 *
 * WHY BACK-TO-FRONT LAYERED BLADES:
 * - Painting back-layer dark blades first and front-layer NW-lit blades second builds a dense, zero-hole
 *   lower `52px` cushion while preserving crisp V-notched upper silhouettes (`RT2-15`).
 */
function paintCurvedBlade(buf, frameIdx, spec) {
    const {
        rootX,
        rootY,
        heightPx,
        bendPx,
        sCurvePx = 0,
        baseHalfW = 2.6,
        depthTier = 1 // 0 = deep back shadow, 1 = mid body, 2 = front sunlit hero blade
    } = spec;

    const steps = Math.max(8, Math.round(heightPx));
    for (let s = 0; s <= steps; s++) {
        const t = s / steps; // 0 = root, 1 = tip
        const y = Math.round(rootY - t * heightPx);
        const curveOffset = bendPx * (t * t) + sCurvePx * Math.sin(t * Math.PI);
        const centerX = rootX + curveOffset;

        // Smooth leaf taper: broad base cushion, slender pointed tip
        const halfW = Math.max(0.35, baseHalfW * Math.pow(1 - t, 0.72));
        const minX = Math.floor(centerX - halfW);
        const maxX = Math.ceil(centerX + halfW);

        for (let px = minX; px <= maxX; px++) {
            const relEdge = halfW > 0.6 ? (px - centerX) / halfW : 0; // -1 = NW lit edge, +1 = SE shaded edge
            let col;

            if (t < 0.14) {
                col = relEdge < -0.25 && depthTier >= 1 ? PAL.STALK_DEEP : PAL.ROOT_AO;
            } else if (t < 0.36) {
                if (depthTier === 0) col = PAL.STALK_DEEP;
                else col = relEdge < -0.15 ? PAL.BLADE_DARK : PAL.STALK_DEEP;
            } else if (t < 0.62) {
                if (depthTier === 0) col = PAL.BLADE_DARK;
                else if (depthTier === 1) col = relEdge < 0.1 ? PAL.BLADE_MID : PAL.BLADE_DARK;
                else col = relEdge < -0.2 ? PAL.BLADE_LIT : (relEdge > 0.45 ? PAL.BLADE_DARK : PAL.BLADE_MID);
            } else if (t < 0.86) {
                if (depthTier === 0) col = PAL.BLADE_MID;
                else if (depthTier === 1) col = relEdge < 0.15 ? PAL.BLADE_LIT : PAL.BLADE_MID;
                else col = relEdge < 0.0 ? PAL.BLADE_TIP : PAL.BLADE_LIT;
            } else {
                if (depthTier === 0) col = PAL.BLADE_LIT;
                else if (depthTier === 1) col = PAL.BLADE_TIP;
                else col = (t > 0.93 || relEdge <= 0) ? PAL.BLADE_SPEC : PAL.BLADE_TIP;
            }

            // Crisp dark-emerald outline crease on SE edge of hero foreground blades for 16-bit readability
            if (depthTier === 2 && maxX - minX >= 3 && px === maxX && t > 0.18 && t < 0.78) {
                col = t < 0.48 ? PAL.STALK_DEEP : PAL.BLADE_DARK;
            }
            putPixelInFrame(buf, frameIdx, px, y, col);
        }
    }
}

/**
 * Stamps a crisp 5x5 pixel-art wildflower blossom with NW cream highlight & golden pollen core.
 */
function paintWildflowerBlossom(buf, frameIdx, cx, cy, large = false) {
    const offsets = large
        ? [
            [-1, -2, PAL.PETAL_CREAM], [0, -2, PAL.PETAL_CREAM], [1, -2, PAL.PETAL_SHADE],
            [-2, -1, PAL.PETAL_CREAM], [-1, -1, PAL.PETAL_CREAM], [1, -1, PAL.PETAL_CREAM], [2, -1, PAL.PETAL_SHADE],
            [-2,  0, PAL.PETAL_CREAM], [2,  0, PAL.PETAL_SHADE],
            [-2,  1, PAL.PETAL_SHADE], [-1,  1, PAL.PETAL_SHADE], [1,  1, PAL.PETAL_SHADE], [2,  1, PAL.PETAL_SHADE],
            [-1,  2, PAL.PETAL_SHADE], [0,  2, PAL.PETAL_SHADE], [1,  2, PAL.BLADE_DARK],
            [-1,  0, PAL.POLLEN_GOLD], [0,  0, PAL.POLLEN_GOLD], [1,  0, PAL.POLLEN_GOLD], [0, -1, PAL.POLLEN_GOLD], [0, 1, PAL.PLUME_DARK]
        ]
        : [
            [0, -2, PAL.PETAL_CREAM], [-1, -1, PAL.PETAL_CREAM], [1, -1, PAL.PETAL_CREAM],
            [-2, 0, PAL.PETAL_CREAM], [2,  0, PAL.PETAL_SHADE],
            [-1, 1, PAL.PETAL_SHADE], [1,  1, PAL.PETAL_SHADE], [0, 2, PAL.PETAL_SHADE],
            [0,  0, PAL.POLLEN_GOLD], [-1, 0, PAL.POLLEN_GOLD]
        ];
    for (let i = 0; i < offsets.length; i++) {
        const [dx, dy, rgba] = offsets[i];
        putPixelInFrame(buf, frameIdx, cx + dx, cy + dy, rgba);
    }
}

/**
 * Stamps a slender, tapered 16-bit pixel-art wheat/foxtail seed-plume panicle emerging upward from
 * a `2px` NW-lit culm stalk at `(baseX, baseY)` and arching gently in `leanDir` (`-1` = West, `+1` = East).
 *
 * Botanical & 16-Bit Pixel-Art Anatomy (`1..3px` cross-section, 100% 4-connected, NW sunlight, `0.50x`-safe):
 *  - `2px` NW-lit + SE-shaded slender culm stalk (`[BLADE_TIP, BLADE_LIT]`, `s = -6..-1`) tucking cleanly
 *    behind brighter leaf sheaths (`preserveBrighter = true`, `0` dark pinholes) while surviving `0.50x..0.60x`
 *    nearest-neighbor downscaling (`100%` Pigeonhole column retention for all `drawW >= 32`).
 *  - Continuous `1px` toasted-amber central rachis spine (`PAL.PLUME_DARK`, `#`, `s = 0..10` large / `s = 0..7` small)
 *    stepping `<= 1px` in `leanDir` every `3-4` rows.
 *  - Staggered herringbone `1-2px` tapered grain florets flanking BOTH sides of the `1px` amber rachis with
 *    consistent world-space NW sunlight for BOTH East-leaning (`+1`) and West-leaning (`-1`) panicles:
 *      * West (NW-sunlit) florets ALWAYS in `PAL.PLUME_BRIGHT` (`#fde26c`, `0` exposed dark-rachis NW borders).
 *      * East (SE-shaded) florets in `PAL.PLUME_GOLD` (`#e6aa2c`) with alternating `1px` herringbone notches.
 *      * Tapered `2px` golden sub-apex (`PAL.PLUME_BRIGHT` + `PAL.PLUME_GOLD`) -> `1px` terminal sunlit awn tip.
 *
 *   East-leaning (`dir = +1`, Large):         West-leaning (`dir = -1`, Large):
 *     s=12:      *                              s=12:   *
 *     s=11:     *o                              s=11:   *o
 *     s=10:     *#o                             s=10:   *#
 *     s= 9:     *#                              s= 9:   *#o
 *     s= 8:    *#o                              s= 8:    *#
 *     s= 7:    *#                               s= 7:    *#o
 *     s= 6:    *#o                              s= 6:    *#
 *     s= 5:    *#                               s= 5:    *#o
 *     s= 4:   *#o                               s= 4:     *#o
 *     s= 3:   *#                                s= 3:     *#
 *     s= 2:   *#o                               s= 2:     *#o
 *     s= 1:   *#                                s= 1:     *#
 *     s= 0:   o#                                s= 0:     o#
 *     s=-1..-6: tl / ll (2px culm)              s=-1..-6: tl / ll (2px culm)
 */
function paintSeedPlumeHead(buf, frameIdx, baseX, baseY, leanDir, large = true) {
    const dir = leanDir >= 0 ? 1 : -1;
    // Row descriptors `[s, [[dx, rgba], ...], isCulm]` where screen X = `baseX + dx` (world West->East)
    // and screen Y = `baseY - s`. Every row `s >= 1` places `PAL.PLUME_BRIGHT` strictly on the NW/West
    // flank of the continuous `1px` `PAL.PLUME_DARK` rachis and staggered `PAL.PLUME_GOLD` florets on SE.
    const rows = dir > 0
        ? (large
            ? [
                [-6, [[0, PAL.BLADE_LIT],    [1, PAL.BLADE_LIT]],                        true],
                [-5, [[0, PAL.BLADE_TIP],    [1, PAL.BLADE_LIT]],                        true],
                [-4, [[0, PAL.BLADE_TIP],    [1, PAL.BLADE_LIT]],                        true],
                [-3, [[0, PAL.BLADE_TIP],    [1, PAL.BLADE_LIT]],                        true],
                [-2, [[0, PAL.BLADE_TIP],    [1, PAL.BLADE_LIT]],                        true],
                [-1, [[0, PAL.BLADE_TIP],    [1, PAL.BLADE_LIT]],                        true],
                [ 0, [[0, PAL.PLUME_GOLD],   [1, PAL.PLUME_DARK]],                       false],
                [ 1, [[0, PAL.PLUME_BRIGHT], [1, PAL.PLUME_DARK]],                       false],
                [ 2, [[0, PAL.PLUME_BRIGHT], [1, PAL.PLUME_DARK], [2, PAL.PLUME_GOLD]],  false],
                [ 3, [[0, PAL.PLUME_BRIGHT], [1, PAL.PLUME_DARK]],                       false],
                [ 4, [[0, PAL.PLUME_BRIGHT], [1, PAL.PLUME_DARK], [2, PAL.PLUME_GOLD]],  false],
                [ 5, [[1, PAL.PLUME_BRIGHT], [2, PAL.PLUME_DARK]],                       false],
                [ 6, [[1, PAL.PLUME_BRIGHT], [2, PAL.PLUME_DARK], [3, PAL.PLUME_GOLD]],  false],
                [ 7, [[1, PAL.PLUME_BRIGHT], [2, PAL.PLUME_DARK]],                       false],
                [ 8, [[1, PAL.PLUME_BRIGHT], [2, PAL.PLUME_DARK], [3, PAL.PLUME_GOLD]],  false],
                [ 9, [[2, PAL.PLUME_BRIGHT], [3, PAL.PLUME_DARK]],                       false],
                [10, [[2, PAL.PLUME_BRIGHT], [3, PAL.PLUME_DARK], [4, PAL.PLUME_GOLD]],  false],
                [11, [[2, PAL.PLUME_BRIGHT], [3, PAL.PLUME_GOLD]],                       false],
                [12, [[3, PAL.PLUME_BRIGHT]],                                            false]
            ]
            : [
                [-6, [[0, PAL.BLADE_LIT],    [1, PAL.BLADE_LIT]],                        true],
                [-5, [[0, PAL.BLADE_TIP],    [1, PAL.BLADE_LIT]],                        true],
                [-4, [[0, PAL.BLADE_TIP],    [1, PAL.BLADE_LIT]],                        true],
                [-3, [[0, PAL.BLADE_TIP],    [1, PAL.BLADE_LIT]],                        true],
                [-2, [[0, PAL.BLADE_TIP],    [1, PAL.BLADE_LIT]],                        true],
                [-1, [[0, PAL.BLADE_TIP],    [1, PAL.BLADE_LIT]],                        true],
                [ 0, [[0, PAL.PLUME_GOLD],   [1, PAL.PLUME_DARK]],                       false],
                [ 1, [[0, PAL.PLUME_BRIGHT], [1, PAL.PLUME_DARK]],                       false],
                [ 2, [[0, PAL.PLUME_BRIGHT], [1, PAL.PLUME_DARK], [2, PAL.PLUME_GOLD]],  false],
                [ 3, [[0, PAL.PLUME_BRIGHT], [1, PAL.PLUME_DARK]],                       false],
                [ 4, [[0, PAL.PLUME_BRIGHT], [1, PAL.PLUME_DARK], [2, PAL.PLUME_GOLD]],  false],
                [ 5, [[1, PAL.PLUME_BRIGHT], [2, PAL.PLUME_DARK]],                       false],
                [ 6, [[1, PAL.PLUME_BRIGHT], [2, PAL.PLUME_DARK], [3, PAL.PLUME_GOLD]],  false],
                [ 7, [[1, PAL.PLUME_BRIGHT], [2, PAL.PLUME_DARK]],                       false],
                [ 8, [[1, PAL.PLUME_BRIGHT], [2, PAL.PLUME_GOLD]],                       false],
                [ 9, [[2, PAL.PLUME_BRIGHT]],                                            false]
            ])
        : (large
            ? [
                [-6, [[-1, PAL.BLADE_LIT],    [0, PAL.BLADE_LIT]],                        true],
                [-5, [[-1, PAL.BLADE_TIP],    [0, PAL.BLADE_LIT]],                        true],
                [-4, [[-1, PAL.BLADE_TIP],    [0, PAL.BLADE_LIT]],                        true],
                [-3, [[-1, PAL.BLADE_TIP],    [0, PAL.BLADE_LIT]],                        true],
                [-2, [[-1, PAL.BLADE_TIP],    [0, PAL.BLADE_LIT]],                        true],
                [-1, [[-1, PAL.BLADE_TIP],    [0, PAL.BLADE_LIT]],                        true],
                [ 0, [[-1, PAL.PLUME_GOLD],   [0, PAL.PLUME_DARK]],                       false],
                [ 1, [[-1, PAL.PLUME_BRIGHT], [0, PAL.PLUME_DARK]],                       false],
                [ 2, [[-1, PAL.PLUME_BRIGHT], [0, PAL.PLUME_DARK], [1, PAL.PLUME_GOLD]],  false],
                [ 3, [[-1, PAL.PLUME_BRIGHT], [0, PAL.PLUME_DARK]],                       false],
                [ 4, [[-1, PAL.PLUME_BRIGHT], [0, PAL.PLUME_DARK], [1, PAL.PLUME_GOLD]],  false],
                [ 5, [[-2, PAL.PLUME_BRIGHT], [-1, PAL.PLUME_DARK], [0, PAL.PLUME_GOLD]], false],
                [ 6, [[-2, PAL.PLUME_BRIGHT], [-1, PAL.PLUME_DARK]],                      false],
                [ 7, [[-2, PAL.PLUME_BRIGHT], [-1, PAL.PLUME_DARK], [0, PAL.PLUME_GOLD]], false],
                [ 8, [[-2, PAL.PLUME_BRIGHT], [-1, PAL.PLUME_DARK]],                      false],
                [ 9, [[-3, PAL.PLUME_BRIGHT], [-2, PAL.PLUME_DARK], [-1, PAL.PLUME_GOLD]],false],
                [10, [[-3, PAL.PLUME_BRIGHT], [-2, PAL.PLUME_DARK]],                      false],
                [11, [[-3, PAL.PLUME_BRIGHT], [-2, PAL.PLUME_GOLD]],                      false],
                [12, [[-3, PAL.PLUME_BRIGHT]],                                            false]
            ]
            : [
                [-6, [[-1, PAL.BLADE_LIT],    [0, PAL.BLADE_LIT]],                        true],
                [-5, [[-1, PAL.BLADE_TIP],    [0, PAL.BLADE_LIT]],                        true],
                [-4, [[-1, PAL.BLADE_TIP],    [0, PAL.BLADE_LIT]],                        true],
                [-3, [[-1, PAL.BLADE_TIP],    [0, PAL.BLADE_LIT]],                        true],
                [-2, [[-1, PAL.BLADE_TIP],    [0, PAL.BLADE_LIT]],                        true],
                [-1, [[-1, PAL.BLADE_TIP],    [0, PAL.BLADE_LIT]],                        true],
                [ 0, [[-1, PAL.PLUME_GOLD],   [0, PAL.PLUME_DARK]],                       false],
                [ 1, [[-1, PAL.PLUME_BRIGHT], [0, PAL.PLUME_DARK]],                       false],
                [ 2, [[-1, PAL.PLUME_BRIGHT], [0, PAL.PLUME_DARK], [1, PAL.PLUME_GOLD]],  false],
                [ 3, [[-1, PAL.PLUME_BRIGHT], [0, PAL.PLUME_DARK]],                       false],
                [ 4, [[-1, PAL.PLUME_BRIGHT], [0, PAL.PLUME_DARK], [1, PAL.PLUME_GOLD]],  false],
                [ 5, [[-2, PAL.PLUME_BRIGHT], [-1, PAL.PLUME_DARK], [0, PAL.PLUME_GOLD]], false],
                [ 6, [[-2, PAL.PLUME_BRIGHT], [-1, PAL.PLUME_DARK]],                      false],
                [ 7, [[-2, PAL.PLUME_BRIGHT], [-1, PAL.PLUME_DARK], [0, PAL.PLUME_GOLD]], false],
                [ 8, [[-2, PAL.PLUME_BRIGHT], [-1, PAL.PLUME_GOLD]],                      false],
                [ 9, [[-2, PAL.PLUME_BRIGHT]],                                            false]
            ]);

    for (let r = 0; r < rows.length; r++) {
        const [s, pixelPairs, isCulm] = rows[r];
        const py = baseY - s;
        for (let i = 0; i < pixelPairs.length; i++) {
            const [dx, col] = pixelPairs[i];
            putPixelInFrame(buf, frameIdx, baseX + dx, py, col, isCulm);
        }
    }
}

/**
 * Deterministic blade layout generator for each of the 4 `64x112` frames.
 */
function buildFrameBladeSpecs(variantIdx) {
    const maxHeights = [103, 109, 97, 105];
    const peakH = maxHeights[variantIdx];
    const windBias = [2.5, 5.5, -2.0, 4.0][variantIdx];
    const specs = [];

    // 1. Dense Back-Cushion Understory (`depthTier = 0`, 13 broad overlapping blades `44..72px` tall)
    for (let i = 0; i < 13; i++) {
        const u = i / 12; // 0..1 across root bed [13..51]
        const rootX = 13 + u * 38 + (((i * 7 + variantIdx * 3) % 5) - 2) * 0.8;
        const rootY = 106 + ((i * 5 + variantIdx) % 4);
        const archProfile = Math.sin(u * Math.PI); // tallest near center, domed at edges
        const h = Math.round(38 + archProfile * 34 + ((i * 11 + variantIdx * 7) % 9));
        const bend = (u - 0.5) * 20 + windBias * 0.8;
        specs.push({
            rootX,
            rootY,
            heightPx: h,
            bendPx: bend,
            sCurvePx: ((i % 2 === 0) ? 1.8 : -1.8),
            baseHalfW: 3.2,
            depthTier: 0
        });
    }

    // 2. Mid-Canopy Interlocking Sheaves (`depthTier = 1`, 11 sweeping blades `58..92px` tall with V-notches)
    const midAnchors = [14, 18, 22, 26, 29, 32, 35, 39, 43, 47, 50];
    for (let i = 0; i < midAnchors.length; i++) {
        const u = i / (midAnchors.length - 1);
        const arch = Math.pow(Math.sin(u * Math.PI), 0.75);
        // Deliberate rhythmic height modulation creates natural V-notches between upper sheaves (`RT2-15`)
        const notchMod = (i % 3 === 1) ? -11 : ((i % 2 === 0) ? 4 : -3);
        const h = Math.max(42, Math.min(peakH - 4, Math.round(52 + arch * (peakH - 54) + notchMod)));
        const fanOut = (u - 0.5) * 24 + windBias;
        specs.push({
            rootX: midAnchors[i] + ((variantIdx + i) % 3 - 1),
            rootY: 108 + (i % 3),
            heightPx: h,
            bendPx: fanOut,
            sCurvePx: (i % 2 === 0 ? 2.4 : -2.2),
            baseHalfW: 2.8,
            depthTier: 1
        });
    }

    // 3. Foreground Sunlit Hero Spires & Sweeping Side Fronds (`depthTier = 2`, 9 crisp hero blades up to `peakH`)
    const heroLayout = [
        { rx: 16, ry: 109, hRatio: 0.56, bend: -12 + windBias * 0.5, sc: -1.5, hw: 2.4 },
        { rx: 21, ry: 110, hRatio: 0.78, bend: -9 + windBias * 0.8,  sc:  2.2, hw: 2.6 },
        { rx: 26, ry: 110, hRatio: 0.94, bend: -4 + windBias,        sc: -2.4, hw: 2.8 },
        { rx: 30, ry: 111, hRatio: 0.72, bend:  1 + windBias * 0.7,  sc:  1.6, hw: 2.5 }, // central V-window dip!
        { rx: 34, ry: 111, hRatio: 1.00, bend:  5 + windBias * 1.1,  sc:  2.8, hw: 2.9 }, // tallest hero spire!
        { rx: 38, ry: 110, hRatio: 0.85, bend:  9 + windBias,        sc: -2.0, hw: 2.7 },
        { rx: 43, ry: 110, hRatio: 0.74, bend: 12 + windBias * 0.8,  sc:  2.0, hw: 2.5 },
        { rx: 48, ry: 109, hRatio: 0.54, bend: 14 + windBias * 0.5,  sc:  1.4, hw: 2.3 },
        { rx: 28, ry: 111, hRatio: 0.48, bend: -6,                   sc:  1.0, hw: 3.1 }  // lush foreground root leaf
    ];

    for (let i = 0; i < heroLayout.length; i++) {
        const hl = heroLayout[i];
        const jitterX = ((variantIdx * 5 + i * 3) % 3) - 1;
        specs.push({
            rootX: hl.rx + jitterX,
            rootY: hl.ry,
            heightPx: Math.round(peakH * hl.hRatio),
            bendPx: hl.bend,
            sCurvePx: hl.sc,
            baseHalfW: hl.hw,
            depthTier: 2
        });
    }

    // In Frame 3 (Golden Prairie Seed-Plume Clump), trim the 5 supporting leaf sheaths where the 4 slender
    // seed-bearing culms emerge so each wheat/foxtail panicle rises cleanly into open air (`0` leaf-tip collisions).
    if (variantIdx === 3) {
        specs[15].heightPx = 81; // mid-left sheath supporting culm at (20, 25)
        specs[17].heightPx = 84; // center V-window sheath supporting culm at (30, 20)
        specs[20].heightPx = 77; // mid-right sheath clearing east V-window
        specs[25].heightPx = 73; // west hero sheath supporting culm at (15, 33)
        specs[25].bendPx = -5.5; // 2px sheath taper (avoids 3px integer T-shelf at t=1.0)
        specs[29].heightPx = 79; // east hero sheath supporting culm at (49, 26)
    }

    // Keep every wind-curved outer frond strictly inside `[2 .. FRAME_W - 3]` so zero blade tips ever get
    // flat-guillotined at `x = 0` / `x = 63` (`>= 1px` transparent WebGL/strip gutter on both vertical borders).
    for (let si = 0; si < specs.length; si++) {
        const sp = specs[si];
        const scPad = Math.max(0, (sp.sCurvePx || 0) * 0.5);
        const scNegPad = Math.min(0, (sp.sCurvePx || 0) * 0.5);
        const maxBendRight = (FRAME_W - 3.2) - sp.rootX - scPad;
        const minBendLeft = 2.2 - sp.rootX - scNegPad;
        if (sp.bendPx > maxBendRight) sp.bendPx = maxBendRight;
        if (sp.bendPx < minBendLeft) sp.bendPx = minBendLeft;
    }

    return specs;
}

/**
 * Generates the `256 x 112` 4-clump pixel-art strip canvas.
 */
function createTallGrassClumpsStripCanvas() {
    const canvas = createCanvas(SHEET_W, SHEET_H);
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(SHEET_W, SHEET_H);
    const buf = imgData.data;

    for (let f = 0; f < FRAME_COUNT; f++) {
        paintGroundShadow(buf, f);

        const blades = buildFrameBladeSpecs(f);
        for (let bi = 0; bi < blades.length; bi++) {
            paintCurvedBlade(buf, f, blades[bi]);
        }

        // Frame 2: Highland Wildflower Blossoms woven at waist-to-chest height (`y = 24..58`)
        if (f === 2) {
            paintWildflowerBlossom(buf, f, 21, 36, true);
            paintWildflowerBlossom(buf, f, 36, 26, true);
            paintWildflowerBlossom(buf, f, 45, 44, false);
            paintWildflowerBlossom(buf, f, 28, 52, false);
            paintWildflowerBlossom(buf, f, 15, 58, false);
        }

        // Frame 3: Slender Golden Prairie Wheat/Foxtail Panicles rising on 1px culms into open V-notches (`y = 8..33`)
        if (f === 3) {
            paintSeedPlumeHead(buf, f, 15, 33, -1, false);
            paintSeedPlumeHead(buf, f, 20, 25, -1, true);
            paintSeedPlumeHead(buf, f, 30, 20,  1, true);
            paintSeedPlumeHead(buf, f, 49, 26,  1, false);
        }
    }

    ctx.putImageData(imgData, 0, 0);
    return canvas;
}

/**
 * Automated pixel-level quality & geometry verification for `tall_grass_clumps_64x112.png`.
 */
function verifyTallGrassClumpsStripCanvas(canvas) {
    assert.strictEqual(canvas.width, 256, 'Clump strip width must be 256px (4 x 64px)');
    assert.strictEqual(canvas.height, 112, 'Clump strip height must be 112px');
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, SHEET_W, SHEET_H).data;

    for (let f = 0; f < FRAME_COUNT; f++) {
        const ox = f * FRAME_W;
        let minOpaqueY = FRAME_H;
        let maxOpaqueY = -1;
        let lowerCushionOpaque = 0;
        let upperCanopyTransparent = 0;
        let upperCanopyOpaque = 0;
        let plumePixelCount = 0;
        let plumeDarkRachisCount = 0;
        let maxPlumeHorizontalRun = 0;
        let plumeLateralGreenCollisions = 0;
        let exposedNwDarkRachisPixels = 0;
        let darkCulmPinholeScars = 0;
        let frameBorderClipPixels = 0;

        for (let y = 0; y < FRAME_H; y++) {
            let currentPlumeRun = 0;
            for (let x = 0; x < FRAME_W; x++) {
                const idx = (y * SHEET_W + (ox + x)) * 4;
                const r = data[idx];
                const g = data[idx + 1];
                const b = data[idx + 2];
                const a = data[idx + 3];
                if (a > 0 && (x === 0 || x === FRAME_W - 1 || y === 0)) {
                    frameBorderClipPixels++;
                }
                if (a >= 180) {
                    if (y < minOpaqueY) minOpaqueY = y;
                    if (y > maxOpaqueY) maxOpaqueY = y;
                    if (y >= 72 && y <= 106 && x >= 18 && x <= 45) lowerCushionOpaque++;
                }
                if (y >= 10 && y < 56) {
                    if (a < 80) upperCanopyTransparent++;
                    else upperCanopyOpaque++;
                }
                // Guard against dark `BLADE_MID` pinholes stamped onto bright `BLADE_TIP` / `BLADE_SPEC` hero tips (`y < 40`)
                if (y < 40 && a === 255 && r === PAL.BLADE_MID[0] && g === PAL.BLADE_MID[1] && b === PAL.BLADE_MID[2] && x > 0 && x + 1 < FRAME_W) {
                    const wOff = (y * SHEET_W + (ox + x - 1)) * 4;
                    const eOff = (y * SHEET_W + (ox + x + 1)) * 4;
                    if (data[wOff + 3] === 255 && data[eOff + 3] === 255 && data[wOff + 1] >= 220 && data[eOff + 1] >= 220) {
                        darkCulmPinholeScars++;
                    }
                }
                // Detect golden/amber seed-plume palette pixels (`PLUME_DARK`, `PLUME_GOLD`, `PLUME_BRIGHT`)
                const isPlumeDark = (r === PAL.PLUME_DARK[0] && g === PAL.PLUME_DARK[1] && b === PAL.PLUME_DARK[2] && a === 255);
                const isPlumeGold = (r === PAL.PLUME_GOLD[0] && g === PAL.PLUME_GOLD[1] && b === PAL.PLUME_GOLD[2] && a === 255);
                const isPlumeBright = (r === PAL.PLUME_BRIGHT[0] && g === PAL.PLUME_BRIGHT[1] && b === PAL.PLUME_BRIGHT[2] && a === 255);
                if (isPlumeDark || isPlumeGold || isPlumeBright) {
                    plumePixelCount++;
                    if (isPlumeDark) {
                        plumeDarkRachisCount++;
                        if (currentPlumeRun === 0) {
                            exposedNwDarkRachisPixels++;
                        }
                    }
                    currentPlumeRun++;
                    if (currentPlumeRun > maxPlumeHorizontalRun) maxPlumeHorizontalRun = currentPlumeRun;
                    for (const dx of [-1, 1]) {
                        if (x + dx >= 0 && x + dx < FRAME_W) {
                            const nIdx = (y * SHEET_W + (ox + x + dx)) * 4;
                            if (data[nIdx + 3] === 255 && data[nIdx + 1] > data[nIdx] + 15) {
                                plumeLateralGreenCollisions++;
                            }
                        }
                    }
                } else {
                    currentPlumeRun = 0;
                }
            }
        }

        const effectiveHeightPx = maxOpaqueY - minOpaqueY + 1;
        assert.ok(
            effectiveHeightPx >= 94 && effectiveHeightPx <= 112,
            `Frame ${f} clump height (${effectiveHeightPx}px) must be >= 94px to cover >= 50% of 160px TastyTails sprites`
        );
        assert.ok(
            lowerCushionOpaque >= 550,
            `Frame ${f} lower root cushion must be dense (${lowerCushionOpaque} opaque px) to hide wading legs`
        );
        assert.ok(
            upperCanopyOpaque >= 400 && upperCanopyTransparent >= 900,
            `Frame ${f} upper canopy must preserve V-notched transparency (${upperCanopyOpaque} opaque / ${upperCanopyTransparent} transparent)`
        );
        assert.strictEqual(
            frameBorderClipPixels,
            0,
            `Frame ${f} must keep a >= 1px transparent margin on x=0, x=63 & y=0 so outer blades never guillotine (got ${frameBorderClipPixels} border px)`
        );
        if (f === 3) {
            assert.ok(
                plumePixelCount >= 80 && plumePixelCount <= 130 && plumeDarkRachisCount >= 34,
                `Frame 3 seed-plume panicles must have crisp 16-bit grain & continuous 1px amber rachis detail (total=${plumePixelCount}, rachis=${plumeDarkRachisCount})`
            );
            assert.ok(
                maxPlumeHorizontalRun <= 3,
                `Frame 3 seed-plume cross-section must stay slender (<= 3px wide, got ${maxPlumeHorizontalRun}px) — zero solid yellow blobs`
            );
            assert.strictEqual(
                exposedNwDarkRachisPixels,
                0,
                `Every Frame 3 panicle row (both West- and East-leaning) must flank its dark rachis with a sunlit NW floret/collar (got ${exposedNwDarkRachisPixels} exposed NW dark-rachis px)`
            );
            assert.strictEqual(
                darkCulmPinholeScars,
                0,
                `Frame 3 culms must tuck behind sunlit blade tips without punching dark BLADE_MID pinholes (got ${darkCulmPinholeScars})`
            );
            assert.strictEqual(
                plumeLateralGreenCollisions,
                0,
                `Frame 3 seed-plume grain florets must rise cleanly on culms without colliding sideways into green leaf tips (got ${plumeLateralGreenCollisions})`
            );

            // Flood-fill 4-connectivity proof from the root cushion `(32, 105)` to verify zero floating panicle/rachis pixels
            const visited = new Uint8Array(FRAME_W * FRAME_H);
            const queue = [105 * FRAME_W + 32];
            visited[105 * FRAME_W + 32] = 1;
            while (queue.length > 0) {
                const cur = queue.pop();
                const cx = cur % FRAME_W;
                const cy = (cur / FRAME_W) | 0;
                const neighbors = [
                    cx > 0 ? cur - 1 : -1,
                    cx + 1 < FRAME_W ? cur + 1 : -1,
                    cy > 0 ? cur - FRAME_W : -1,
                    cy + 1 < FRAME_H ? cur + FRAME_W : -1
                ];
                for (let ni = 0; ni < 4; ni++) {
                    const nPos = neighbors[ni];
                    if (nPos < 0 || visited[nPos]) continue;
                    const nx = nPos % FRAME_W;
                    const ny = (nPos / FRAME_W) | 0;
                    const pOff = (ny * SHEET_W + (ox + nx)) * 4;
                    if (data[pOff + 3] >= 180) {
                        visited[nPos] = 1;
                        queue.push(nPos);
                    }
                }
            }
            let floatingPlumePixels = 0;
            for (let y = 0; y < FRAME_H; y++) {
                for (let x = 0; x < FRAME_W; x++) {
                    const pOff = (y * SHEET_W + (ox + x)) * 4;
                    if (data[pOff + 3] === 255 && !visited[y * FRAME_W + x]) {
                        const r = data[pOff];
                        if (r === PAL.PLUME_DARK[0] || r === PAL.PLUME_GOLD[0] || r === PAL.PLUME_BRIGHT[0]) {
                            floatingPlumePixels++;
                        }
                    }
                }
            }
            assert.strictEqual(
                floatingPlumePixels,
                0,
                `Every Frame 3 seed-plume pixel must be 4-connected via its culm stem to the grass root cushion (floating=${floatingPlumePixels})`
            );

            // Downscaled nearest-neighbor survival proof (`0.60x` outer-corner feather `38x67` & `0.50x` cliff-foot taper `40x54`):
            // Ensures culm stalks never drop out between sampled columns and sever panicles into floating mid-air confetti!
            for (const [scaleLabel, dw, dh] of [['0.60x feather (38x67)', 38, 67], ['0.50x cliff-foot (40x54)', 40, 54]]) {
                const scCanvas = createCanvas(dw, dh);
                const scCtx = scCanvas.getContext('2d');
                scCtx.imageSmoothingEnabled = false;
                scCtx.drawImage(canvas, ox, 0, FRAME_W, FRAME_H, 0, 0, dw, dh);
                const scData = scCtx.getImageData(0, 0, dw, dh).data;
                const vis8 = new Uint8Array(dw * dh);
                const q8 = [];
                for (let sy = Math.max(0, dh - 14); sy < dh; sy++) {
                    for (let sx = 0; sx < dw; sx++) {
                        const pos = sy * dw + sx;
                        if (scData[pos * 4 + 3] >= 180) {
                            vis8[pos] = 1;
                            q8.push(pos);
                        }
                    }
                }
                while (q8.length > 0) {
                    const cur = q8.pop();
                    const cx = cur % dw;
                    const cy = (cur / dw) | 0;
                    for (let dy = -1; dy <= 1; dy++) {
                        for (let dx = -1; dx <= 1; dx++) {
                            if (dx === 0 && dy === 0) continue;
                            const nx = cx + dx;
                            const ny = cy + dy;
                            if (nx < 0 || nx >= dw || ny < 0 || ny >= dh) continue;
                            const nPos = ny * dw + nx;
                            if (!vis8[nPos] && scData[nPos * 4 + 3] >= 180) {
                                vis8[nPos] = 1;
                                q8.push(nPos);
                            }
                        }
                    }
                }
                let downscaledFloatingPlumePx = 0;
                for (let i = 0; i < dw * dh; i++) {
                    if (scData[i * 4 + 3] === 255 && !vis8[i]) {
                        const r = scData[i * 4];
                        if (r === PAL.PLUME_DARK[0] || r === PAL.PLUME_GOLD[0] || r === PAL.PLUME_BRIGHT[0]) {
                            downscaledFloatingPlumePx++;
                        }
                    }
                }
                assert.strictEqual(
                    downscaledFloatingPlumePx,
                    0,
                    `Frame 3 downscaled to ${scaleLabel} must retain 100% panicle-to-cushion connectivity (got ${downscaledFloatingPlumePx} floating px)`
                );
            }
        }
    }
}

if (require.main === module) {
    const assetsDir = path.join(__dirname, '..', 'assets');
    if (!fs.existsSync(assetsDir)) {
        fs.mkdirSync(assetsDir, { recursive: true });
    }
    const canvas = createTallGrassClumpsStripCanvas();
    verifyTallGrassClumpsStripCanvas(canvas);
    const outPath = path.join(assetsDir, 'tall_grass_clumps_64x112.png');
    fs.writeFileSync(outPath, canvas.toBuffer('image/png'));
    console.log(`✔ Generated & verified ${outPath} (${canvas.width}x${canvas.height}px, 4 x 64x112 tall foliage clumps)`);
}

module.exports = {
    FRAME_W,
    FRAME_H,
    FRAME_COUNT,
    createTallGrassClumpsStripCanvas,
    verifyTallGrassClumpsStripCanvas
};
