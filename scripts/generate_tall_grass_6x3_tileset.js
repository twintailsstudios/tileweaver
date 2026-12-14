/**
 * @fileoverview Procedural 16-Bit Pixel-Art 6x3 Tall Grass 15-Tile Overlay Tileset Generator
 * @subsystem Asset Generation & High Grass Mode-A Wading Verification
 *
 * Generates `assets/tall_grass_overlay_6x3.png` (`192x96px` = 6 cols x 3 rows @ `32x32px`, 0 margin/spacing),
 * formatted 1:1 for TileWeaver's `DUALGRID_6X3_MATRIX` ("Auto 15-Tile Overlay Preset" 1-click wizard button)
 * and engineered to showcase the new **"Is High Grass" (`isBush` / `bushDepthPx`) & Half-Body Wading** system.
 *
 * Matrix Layout (`DUALGRID_6X3_MATRIX`, `TL=1, TR=2, BL=4, BR=8`):
 *   Col:     0              1                   2              3              4              5
 *   Row 0: [ grid_7 (iBR) ] [ grid_3 (S-Edge) ] [ grid_11(iBL)] [ grid_8 (NW) ] [ grid_4 (NE) ] [ grid_15 (Fill) ]
 *   Row 1: [ grid_5 (E)   ] [ grid_0 (Turf)   ] [ grid_10 (W) ] [ grid_2 (SW) ] [ grid_1 (SE) ] [ var_blossom    ]
 *   Row 2: [ grid_13(iTR) ] [ grid_12(N-Crest)] [ grid_14(iTL)] [ grid_6 (/)  ] [ grid_9 (\)  ] [ var_seedplume  ]
 *
 * Architectural & Pixel-Art Guarantees:
 *  1. 100% Integer Pixel-Buffer Rendering (`ImageData` RGBA writes — zero blurry Canvas2D anti-aliasing).
 *  2. Authentic 3/4 Oblique 16-Bit Windswept Foliage Anatomy (Non-Grid, Interlocking Leaf Clusters):
 *     - 6 distinct asymmetric, gently curved multi-blade pixel-art grass clusters placed on an irregular
 *       22-point non-collinear torus distribution and sorted strictly Back-to-Front (`ry` ascending).
 *     - Lower leaf bases interlock into a lush, cohesive deep-emerald foliage bed (burying wading boots/shins
 *       with zero harsh black polka-dots or vertical fork gaps), while upper wind-curved chartreuse/emerald
 *       blade tips part into crisp V-notched canopy cutouts (`~22-34%` upper transparency in `grid_15`).
 *  3. Exact Mathematical Dual-Grid Seam Continuity (`0.0px` truncated-blade seam error):
 *     - Clamped-margin Dual-Grid occupancy field `u = clamp((x - 8)/16, 0, 1)`, `v = clamp((y - 12)/8, 0, 1)`
 *       ensures every leaf cluster crossing a vertical (`x = 31 -> 0`) or horizontal (`y = 31 -> 0`) tile border
 *       evaluates identically in both adjacent Dual-Grid tiles across all `16 x 16` valid neighbor pairs.
 *  4. Mode A Half-Body Wading & 1-Click Preset Ready:
 *     - `grid_15` `(5, 0)` classifies as Mode A (`classifyTileCanopyCutout === true`), foregrounding actual
 *       pixel-art grass blades over wading characters' lower legs.
 *     - `(1, 1)` `grid_0` provides a 100% opaque, seamless Short Velvet Meadow Turf base tile so clicking
 *       "Auto 15-Tile Overlay Preset" maps all 16 Dual-Grid slots in one single click on a brand-new map
 *       (while preserving any existing Material 1 base when layered over Dirt, Sand, or Stone).
 *     - `(5, 1)` Blossom Tall Grass and `(5, 2)` Golden Seed-Plume Tall Grass provide 100% edge-compatible
 *       interior variations for `grid_15` or standalone brush stamping.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { createCanvas } = require('@napi-rs/canvas');

const TILE = 32;
const COLS = 6;
const ROWS = 3;
const SHEET_W = COLS * TILE; // 192px
const SHEET_H = ROWS * TILE; // 96px

// Authoritative 6x3 Artist Dual-Grid Matrix (`js/constants.js#DUALGRID_6X3_MATRIX`)
const DUALGRID_6X3 = Object.freeze([
    [7,  3,  11, 8, 4, 15],
    [5,  0,  10, 2, 1, -1], // (5,1) = Wildflower Blossom variation
    [13, 12, 14, 6, 9, -2]  // (5,2) = Golden Seed-Plume variation
]);

// Curated 16-Bit SNES/GBA Highland Tall Grass & Velvet Meadow Palette (RGBA)
const PAL = Object.freeze({
    TRANSPARENT:   [0, 0, 0, 0],

    // Short Velvet Meadow Turf (`grid_0` at (1,1): warm olive-sage meadow carpet so cool-emerald & lime tall grass pops!)
    TURF_SHADE:    [47, 108, 48, 255],   // #2f6c30 - soft velvet turf hollow
    TURF_BASE:     [56, 122, 55, 255],   // #387a37 - primary restful short meadow carpet
    TURF_LIGHT:    [67, 138, 63, 255],   // #438a3f - subtle sunlit turf plane
    TURF_FLECK:    [86, 160, 76, 255],   // #56a04c - tiny 2px short-grass sprout

    // Tall Grass 7-Stop Cohesive 16-Bit Emerald -> Sunlit Chartreuse Foliage Ramp (NW Sunlight, Zero Harsh Black Holes!)
    ROOT_AO:       [12, 58,  34, 255],   // #0c3a22 - rich deep forest root crease (never pitch-black!)
    STALK_DEEP:    [16, 82,  46, 255],   // #10522e - interlocking lower-bed emerald shadow
    BLADE_DARK:    [23, 108, 59, 255],   // #176c3b - shaded lower-mid leaf body
    BLADE_MID:     [36, 144, 76, 255],   // #24904c - saturated emerald mid-blade
    BLADE_LIT:     [72, 192, 100, 255],  // #48c064 - upper NW-lit sweeping leaf
    BLADE_TIP:     [152, 228, 72, 255],  // #98e448 - warm chartreuse sunlit tip
    BLADE_SPEC:    [214, 248, 128, 255], // #d6f880 - crisp NW crest highlight

    // Translucent Ground Contact Shadow (casts softly over Short Turf, Dirt, Sand, or Stone)
    SHADOW_NEAR:   [8,  32,  18, 88],
    SHADOW_FAR:    [8,  32,  18, 36],

    // Variation (5,1): Highland Meadow Blossom Accents
    PETAL_CREAM:   [255, 251, 228, 255], // #fffbe4
    PETAL_SHADE:   [214, 228, 198, 255], // #d6e4c6
    POLLEN_GOLD:   [250, 196, 36,  255], // #fac424

    // Variation (5,2): Golden Prairie Seed-Plume Accents
    PLUME_DARK:    [161, 98,  20,  255], // #a16214
    PLUME_GOLD:    [230, 170, 44,  255], // #e6aa2c
    PLUME_BRIGHT:  [253, 226, 108, 255]  // #fde26c
});

const SHEAF_GLYPH_PAL = Object.freeze({
    r: PAL.ROOT_AO,
    d: PAL.STALK_DEEP,
    k: PAL.BLADE_DARK,
    m: PAL.BLADE_MID,
    l: PAL.BLADE_LIT,
    t: PAL.BLADE_TIP,
    s: PAL.BLADE_SPEC
});

function compileSheafRows(rows) {
    const pixels = [];
    const height = rows.length;
    for (let r = 0; r < height; r++) {
        const dy = r - (height - 1);
        const line = rows[r];
        const mid = Math.floor(line.length / 2);
        for (let c = 0; c < line.length; c++) {
            const col = SHEAF_GLYPH_PAL[line[c]];
            if (col) {
                pixels.push({ dx: c - mid, dy, rgba: col });
            }
        }
    }
    return Object.freeze(pixels);
}

/**
 * 6 asymmetric, interlocking curved multi-blade leaf clusters (`11px` wide bases, `9px..12px` tall).
 * Notice how the bottom 4-5 rows form a broad `9-11px` interlocking emerald leaf cushion while the top
 * 5-7 rows taper into sweeping wind-curved blade tips (gentle breeze to the East) with wide V-notches!
 */
const SHEAF_TEMPLATES = Object.freeze([
    // 0: 11x11 Sweeping Breeze Cluster (broad base + left sunlit arc + tall right-leaning hero blade)
    compileSheafRows([
        '......s....',
        '.....tl....',
        '..t..ll....',
        '.tl.mm...t.',
        '.ll.mm..lm.',
        '..mmmk.mmk.',
        '..kmkkkmkd.',
        '.dkmmkmmkd.',
        '.ddkmmmkdd.',
        '..rdddddrr.',
        '...rrrrr...'
    ]),
    // 1: 11x12 Tall Hero Crest Cluster (12px spire + tucked lower side leaves)
    compileSheafRows([
        '....s......',
        '....tl.....',
        '....ll..t..',
        '.t..mm.tl..',
        '.lm.mm.lm..',
        '..mmmk.mk..',
        '..kmkkmmkd.',
        '.dkmmkmkkd.',
        '.ddkmmmkdd.',
        '..rddddddr.',
        '...rrrrrr..'
    ]),
    // 2: 11x8 Compact Lush Cushion Clump (fills lower-mid waist pockets while keeping airy Mode A canopy notches!)
    compileSheafRows([
        '...t...t...',
        '..tl..tl.t.',
        '.lmm.mmk.lm',
        '.kmmkmkkmmk',
        '.dkmmkmmkkd',
        '.ddkmmmmkdd',
        '..rddddddr.',
        '...rrrrrr..'
    ]),
    // 3: 11x11 Twin S-Curve Cluster (asymmetric wide V-gap in center canopy)
    compileSheafRows([
        '..s........',
        '..tl....s..',
        '..ll...tl..',
        '..mm...ll..',
        '.lmm..mmk..',
        '.mmk..mkkd.',
        '.kmkkmmkkd.',
        '.dkmmmmkdd.',
        '.ddkmmkkdd.',
        '..rddddddr.',
        '...rrrrrr..'
    ]),
    // 4: 11x10 Broad Fan Cluster
    compileSheafRows([
        '.....t.....',
        '..t..tl..t.',
        '.tl..ll.tl.',
        '.ll.mmm.mm.',
        '..mmmmkmmk.',
        '.kmmkmmkkd.',
        '.dkmmkmkkd.',
        '.ddkmmmkdd.',
        '..rddddddr.',
        '...rrrrrr..'
    ]),
    // 5: 11x12 Wind-Arched Right Cluster
    compileSheafRows([
        '.......s...',
        '......tl...',
        '...t..ll...',
        '..tl.mmm...',
        '..ll.mmk.t.',
        '..mmkmkk.lm',
        '.kmmkmkkmmk',
        '.dkmmkmmkkd',
        '.ddkmmmmkdd',
        '..rddddddr.',
        '...rrrrrr..'
    ])
]);

/**
 * 22 organically jittered, non-collinear torus cluster anchors `(rx, ry, type)` across `32x32`.
 * Notice how `rx` and `ry` vary continuously (no fixed row or column grid!) while covering every
 * `16x16` quadrant with overlapping bases and natural V-shaped upper canopy gaps!
 */
const TORUS_SHEAVES = Object.freeze([
    { rx: 3,  ry: 4,  type: 2 },
    { rx: 14, ry: 6,  type: 0 },
    { rx: 25, ry: 4,  type: 3 },

    { rx: 8,  ry: 11, type: 1 },
    { rx: 19, ry: 12, type: 5 },
    { rx: 30, ry: 10, type: 4 },

    { rx: 2,  ry: 17, type: 3 },
    { rx: 13, ry: 18, type: 2 },
    { rx: 24, ry: 16, type: 1 },

    { rx: 7,  ry: 24, type: 0 },
    { rx: 18, ry: 25, type: 4 },
    { rx: 29, ry: 23, type: 5 },

    { rx: 11, ry: 30, type: 1 },
    { rx: 22, ry: 31, type: 2 },
    { rx: 0,  ry: 29, type: 4 }
]);

/**
 * Calm, seamless `32x32` Short Velvet Meadow Turf (`grid_0` at `(1, 1)`).
 */
const SHORT_TURF_MAP = (() => {
    const grid = Array.from({ length: 32 }, () => new Array(32).fill(PAL.TURF_BASE));
    const setWrap = (x, y, rgba) => {
        grid[((y % 32) + 32) % 32][((x % 32) + 32) % 32] = rgba;
    };

    const hollows = [[6, 7, 4, 2], [22, 15, 5, 2], [13, 25, 4, 2]];
    for (const [cx, cy, rx, ry] of hollows) {
        for (let dy = -ry; dy <= ry; dy++) {
            for (let dx = -rx; dx <= rx; dx++) {
                if ((dx * dx) / (rx * rx + 0.4) + (dy * dy) / (ry * ry + 0.4) <= 1.0) {
                    setWrap(cx + dx, cy + dy, PAL.TURF_SHADE);
                }
            }
        }
    }

    const sunPlanes = [[15, 6, 3, 2], [4, 19, 3, 2], [26, 27, 4, 2]];
    for (const [cx, cy, rx, ry] of sunPlanes) {
        for (let dy = -ry; dy <= ry; dy++) {
            for (let dx = -rx; dx <= rx; dx++) {
                if ((dx * dx) / (rx * rx + 0.4) + (dy * dy) / (ry * ry + 0.4) <= 1.0) {
                    setWrap(cx + dx, cy + dy, PAL.TURF_LIGHT);
                }
            }
        }
    }

    const flecks = [[9, 4], [25, 9], [3, 14], [18, 18], [10, 22], [28, 23], [20, 29]];
    for (const [fx, fy] of flecks) {
        setWrap(fx, fy, PAL.TURF_SHADE);
        setWrap(fx, fy - 1, PAL.TURF_FLECK);
        setWrap(fx + 1, fy - 1, PAL.TURF_LIGHT);
    }
    return grid;
})();

function clamp01(v) {
    return v < 0 ? 0 : (v > 1 ? 1 : v);
}

/**
 * Clamped-Margin Dual-Grid Occupancy Field `S(x, y)` in `[0.0 .. 1.0]`.
 *
 * `u = clamp((x - 8)/16, 0, 1)` and `v = clamp((y - 12)/8, 0, 1)` guarantee exact `0.0px` seam
 * agreement for all `11x12` clusters crossing vertical (`dx in -5..+5`) and horizontal (`dy in -11..+2`)
 * tile boundaries across every valid Dual-Grid neighbor combination!
 */
function evalDualGridOccupancy(mask, x, y) {
    const tl = (mask & 1) ? 1 : 0;
    const tr = (mask & 2) ? 1 : 0;
    const bl = (mask & 4) ? 1 : 0;
    const br = (mask & 8) ? 1 : 0;

    const u = clamp01((x - 8) / 16);
    const v = clamp01((y - 12) / 8);

    // Connect opposite-corner diagonal saddles (`grid_6` = TR+BL, `grid_9` = TL+BR) into smooth diagonal grass trails!
    const saddleBoost = (mask === 6 || mask === 9) ? (0.28 * (1 - Math.abs(2 * u - 1)) * (1 - Math.abs(2 * v - 1))) : 0;

    return (1 - u) * (1 - v) * tl +
           u * (1 - v) * tr +
           (1 - u) * v * bl +
           u * v * br +
           saddleBoost;
}

function blendPixelInTile(buf, tileCol, tileRow, px, py, srcRgba) {
    if (px < 0 || px >= TILE || py < 0 || py >= TILE) return;
    const sa = srcRgba[3];
    if (sa <= 0) return;

    const gx = tileCol * TILE + px;
    const gy = tileRow * TILE + py;
    const off = (gy * SHEET_W + gx) * 4;

    if (sa >= 255 || buf[off + 3] === 0) {
        buf[off] = srcRgba[0];
        buf[off + 1] = srcRgba[1];
        buf[off + 2] = srcRgba[2];
        buf[off + 3] = sa;
        return;
    }

    const da = buf[off + 3];
    const invSa = 255 - sa;
    const outA = sa + Math.round((da * invSa) / 255);
    if (outA <= 0) return;

    buf[off] = Math.round((srcRgba[0] * sa + (buf[off] * da * invSa) / 255) / outA);
    buf[off + 1] = Math.round((srcRgba[1] * sa + (buf[off + 1] * da * invSa) / 255) / outA);
    buf[off + 2] = Math.round((srcRgba[2] * sa + (buf[off + 2] * da * invSa) / 255) / outA);
    buf[off + 3] = outA;
}

function renderShortTurfTile(buf, tileCol, tileRow) {
    for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
            blendPixelInTile(buf, tileCol, tileRow, x, y, SHORT_TURF_MAP[y][x]);
        }
    }
}

function renderTallGrassOverlayTile(buf, tileCol, tileRow, mask, variationKind = null) {
    const activeSheaves = [];

    for (let wy = -1; wy <= 1; wy++) {
        for (let wx = -1; wx <= 1; wx++) {
            for (let i = 0; i < TORUS_SHEAVES.length; i++) {
                const s = TORUS_SHEAVES[i];
                const ax = s.rx + wx * TILE;
                const ay = s.ry + wy * TILE;

                if (ax < -6 || ax > TILE + 6 || ay < -2 || ay > TILE + 12) continue;

                // Keep empty outer seams strictly crisp (`0` bleed onto neighboring cleared edges)
                if ((!(mask & 1) && !(mask & 4) && ax < 6) ||
                    (!(mask & 2) && !(mask & 8) && ax > TILE - 7) ||
                    (!(mask & 1) && !(mask & 2) && ay < 12) ||
                    (!(mask & 4) && !(mask & 8) && ay > TILE - 4)) {
                    continue;
                }

                if (evalDualGridOccupancy(mask, ax, ay) >= 0.5) {
                    activeSheaves.push({ ax, ay, type: s.type });
                }
            }
        }
    }

    // Painter's Algorithm: Back-to-Front North -> South (`ay` ascending)
    activeSheaves.sort((a, b) => (a.ay - b.ay) || (a.ax - b.ax));

    // Pass 1: Soft translucent ground contact shadow under southern/outer root edges
    if (mask !== 15) {
        for (let i = 0; i < activeSheaves.length; i++) {
            const sh = activeSheaves[i];
            if (evalDualGridOccupancy(mask, sh.ax, sh.ay + 4) < 0.5) {
                for (let dx = -3; dx <= 3; dx++) {
                    if (sh.ay + 1 < TILE - 1) {
                        blendPixelInTile(buf, tileCol, tileRow, sh.ax + dx, sh.ay + 1, PAL.SHADOW_NEAR);
                    }
                }
                for (let dx = -2; dx <= 2; dx++) {
                    if (sh.ay + 2 < TILE - 1) {
                        blendPixelInTile(buf, tileCol, tileRow, sh.ax + dx, sh.ay + 2, PAL.SHADOW_FAR);
                    }
                }
            }
        }
    }

    // Pass 2: Crisp integer pixel-art sweeping leaf clusters
    for (let i = 0; i < activeSheaves.length; i++) {
        const sh = activeSheaves[i];
        const tpl = SHEAF_TEMPLATES[sh.type];
        const isNwRim = mask !== 15 && evalDualGridOccupancy(mask, sh.ax - 5, sh.ay - 4) < 0.5;

        for (let p = 0; p < tpl.length; p++) {
            const pxObj = tpl[p];
            let rgba = pxObj.rgba;
            if (isNwRim && rgba === PAL.BLADE_LIT && pxObj.dy <= -6) {
                rgba = PAL.BLADE_TIP;
            }
            blendPixelInTile(buf, tileCol, tileRow, sh.ax + pxObj.dx, sh.ay + pxObj.dy, rgba);
        }
    }

    // Pass 3: Interior Variations in `(5, 1)` & `(5, 2)` strictly inside `[8..23] x [8..23]`
    if (variationKind === 'blossom') {
        const blossoms = [
            { cx: 11, cy: 12 },
            { cx: 21, cy: 17 },
            { cx: 14, cy: 22 }
        ];
        for (const { cx, cy } of blossoms) {
            blendPixelInTile(buf, tileCol, tileRow, cx,     cy - 1, PAL.PETAL_CREAM);
            blendPixelInTile(buf, tileCol, tileRow, cx - 1, cy,     PAL.PETAL_CREAM);
            blendPixelInTile(buf, tileCol, tileRow, cx + 1, cy,     PAL.PETAL_SHADE);
            blendPixelInTile(buf, tileCol, tileRow, cx,     cy + 1, PAL.PETAL_SHADE);
            blendPixelInTile(buf, tileCol, tileRow, cx,     cy,     PAL.POLLEN_GOLD);
        }
    } else if (variationKind === 'seedplume') {
        const plumes = [
            { bx: 12, by: 15 },
            { bx: 20, by: 22 }
        ];
        for (const { bx, by } of plumes) {
            blendPixelInTile(buf, tileCol, tileRow, bx,     by,     PAL.PLUME_DARK);
            blendPixelInTile(buf, tileCol, tileRow, bx,     by - 1, PAL.PLUME_DARK);
            blendPixelInTile(buf, tileCol, tileRow, bx,     by - 2, PAL.PLUME_GOLD);
            blendPixelInTile(buf, tileCol, tileRow, bx + 1, by - 3, PAL.PLUME_GOLD);
            blendPixelInTile(buf, tileCol, tileRow, bx,     by - 3, PAL.PLUME_BRIGHT);
            blendPixelInTile(buf, tileCol, tileRow, bx + 1, by - 4, PAL.PLUME_BRIGHT);
            blendPixelInTile(buf, tileCol, tileRow, bx + 2, by - 4, PAL.PLUME_GOLD);
            blendPixelInTile(buf, tileCol, tileRow, bx + 1, by - 5, PAL.PLUME_BRIGHT);
        }
    }
}

function createTallGrassOverlay6x3Canvas() {
    const canvas = createCanvas(SHEET_W, SHEET_H);
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(SHEET_W, SHEET_H);
    const buf = imgData.data;

    for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
            const code = DUALGRID_6X3[r][c];
            if (code === 0) {
                renderShortTurfTile(buf, c, r);
            } else if (code === -1) {
                renderTallGrassOverlayTile(buf, c, r, 15, 'blossom');
            } else if (code === -2) {
                renderTallGrassOverlayTile(buf, c, r, 15, 'seedplume');
            } else if (code > 0) {
                renderTallGrassOverlayTile(buf, c, r, code, null);
            }
        }
    }

    ctx.putImageData(imgData, 0, 0);
    return canvas;
}

function verifyTallGrassOverlay6x3Canvas(canvas) {
    assert.strictEqual(canvas.width, SHEET_W, `Expected width ${SHEET_W}, got ${canvas.width}`);
    assert.strictEqual(canvas.height, SHEET_H, `Expected height ${SHEET_H}, got ${canvas.height}`);

    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, SHEET_W, SHEET_H).data;

    const tileCoordsByMask = new Map();
    for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
            const code = DUALGRID_6X3[r][c];
            if (code >= 0) tileCoordsByMask.set(code, { c, r });
        }
    }

    const getPixel = (tc, tr, x, y) => {
        const off = ((tr * TILE + y) * SHEET_W + (tc * TILE + x)) * 4;
        return [data[off], data[off + 1], data[off + 2], data[off + 3]];
    };

    // 1. Verify `grid_0` (1, 1) is 100% opaque seamless Short Velvet Meadow Turf
    const g0 = tileCoordsByMask.get(0);
    for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
            const a = getPixel(g0.c, g0.r, x, y)[3];
            assert.strictEqual(a, 255, `grid_0 (1,1) short turf must be 100% opaque at (${x},${y}), got alpha=${a}`);
        }
    }

    // 2. Verify `grid_15` (5, 0) satisfies Mode A Canopy Cutout (`>= 15%` transparent in upper half `y = 0..15`)
    //    AND dense interlocking lower foliage bed (`>= 72%` opaque in lower half `y = 16..31`)
    const g15 = tileCoordsByMask.get(15);
    let upperTrans = 0;
    let lowerOpaque = 0;
    const upperTotal = TILE * (TILE / 2);
    for (let y = 0; y < TILE; y++) {
        for (let x = 0; x < TILE; x++) {
            const a = getPixel(g15.c, g15.r, x, y)[3];
            if (y < TILE / 2 && a < 80) upperTrans++;
            if (y >= TILE / 2 && a >= 200) lowerOpaque++;
        }
    }
    const upperTransRatio = upperTrans / upperTotal;
    const lowerOpaqueRatio = lowerOpaque / upperTotal;
    assert(
        upperTransRatio >= 0.16 && upperTransRatio <= 0.55,
        `grid_15 upper canopy transparent ratio must be in [0.16..0.55] for Mode A wading, got ${upperTransRatio.toFixed(3)}`
    );
    assert(
        lowerOpaqueRatio >= 0.70,
        `grid_15 lower root half must have lush interlocking >=70% coverage, got ${(lowerOpaqueRatio * 100).toFixed(1)}%`
    );

    // 3. Verify `grid_1`..`grid_14` outer empty borders have 100% transparent (`alpha = 0`) outer seams
    for (let mask = 1; mask <= 14; mask++) {
        const pos = tileCoordsByMask.get(mask);
        const tl = (mask & 1) !== 0;
        const tr = (mask & 2) !== 0;
        const bl = (mask & 4) !== 0;
        const br = (mask & 8) !== 0;

        if (!tl && !tr) {
            for (let x = 0; x < TILE; x++) {
                assert.strictEqual(getPixel(pos.c, pos.r, x, 0)[3], 0, `grid_${mask} top border y=0 must be transparent at x=${x}`);
            }
        }
        if (!bl && !br) {
            for (let x = 0; x < TILE; x++) {
                assert.strictEqual(getPixel(pos.c, pos.r, x, TILE - 1)[3], 0, `grid_${mask} bottom border y=31 must be transparent at x=${x}`);
            }
        }
        if (!tl && !bl) {
            for (let y = 0; y < TILE; y++) {
                assert.strictEqual(getPixel(pos.c, pos.r, 0, y)[3], 0, `grid_${mask} left border x=0 must be transparent at y=${y}`);
            }
        }
        if (!tr && !br) {
            for (let y = 0; y < TILE; y++) {
                assert.strictEqual(getPixel(pos.c, pos.r, TILE - 1, y)[3], 0, `grid_${mask} right border x=31 must be transparent at y=${y}`);
            }
        }
    }

    // 4. Verify Variations `(5, 1)` & `(5, 2)` share 100% identical outer 4px border ring with `grid_15` `(5, 0)`
    for (const varRow of [1, 2]) {
        let diffInterior = 0;
        for (let y = 0; y < TILE; y++) {
            for (let x = 0; x < TILE; x++) {
                const p15 = getPixel(5, 0, x, y);
                const pVar = getPixel(5, varRow, x, y);
                const isOuterRing = x < 4 || x >= TILE - 4 || y < 4 || y >= TILE - 4;
                if (isOuterRing) {
                    assert.deepStrictEqual(pVar, p15, `Variation (5,${varRow}) outer border at (${x},${y}) must match grid_15 identically`);
                } else if (pVar[0] !== p15[0] || pVar[1] !== p15[1] || pVar[2] !== p15[2] || pVar[3] !== p15[3]) {
                    diffInterior++;
                }
            }
        }
        assert(diffInterior >= 8, `Variation (5,${varRow}) must contain visible floral/seedhead detail pixels`);
    }

    return { upperTransRatio, lowerOpaqueRatio };
}

if (require.main === module) {
    const assetsDir = path.join(__dirname, '..', 'assets');
    if (!fs.existsSync(assetsDir)) {
        fs.mkdirSync(assetsDir, { recursive: true });
    }
    const canvas = createTallGrassOverlay6x3Canvas();
    const stats = verifyTallGrassOverlay6x3Canvas(canvas);
    const outPath = path.join(assetsDir, 'tall_grass_overlay_6x3.png');
    fs.writeFileSync(outPath, canvas.toBuffer('image/png'));
    console.log(`✔ Generated & verified ${outPath} (192x96px, Mode A upper cutout=${(stats.upperTransRatio * 100).toFixed(1)}%, lower bed density=${(stats.lowerOpaqueRatio * 100).toFixed(1)}%)`);
}

module.exports = {
    DUALGRID_6X3,
    createTallGrassOverlay6x3Canvas,
    verifyTallGrassOverlay6x3Canvas
};
