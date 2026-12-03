/**
 * @fileoverview Procedural 16-Bit Pixel-Art 6x5 Standing Diorama Cliff Tileset Generator
 * @subsystem Asset Generation & 6x5 Cliff Diorama Verification
 *
 * Generates `assets/highland_cliff_6x5.png` (192x160px = 6 cols x 5 rows @ 32x32px, 0 margin/spacing),
 * formatted 1:1 for TileWeaver's `CLIFF_DIORAMA_6X5_MATRIX` ("Auto 6x5 Diorama" 1-click wizard preset).
 *
 * Architectural & Pixel-Art Guarantees:
 *  1. 100% Integer Pixel-Buffer Rendering (`ImageData` RGBA writes — zero blurry Canvas2D anti-aliasing).
 *  2. Authentic 16-Bit Vertical Crag & Stratified Limestone Anatomy (non-brick columnar crags with
 *     staggered shelves, NW directional bevel lighting, and calm hand-clustered meadow turf).
 *  3. True Standing Diorama Island in Cols 0..2, Rows 0..4: unbroken vertical rock fissures & bevels
 *     flow continuously from Row 2 (`grid_2, grid_3, grid_1`) -> Row 3 (`wall_mid_l/c/r`) -> Row 4 (`wall_base_l/c/r`)
 *     across `1x`, `2x`, and `3x` wall heights with zero horizontal mortar seams.
 *  4. Strict 16px Half-Column & Sub-Quadrant Alpha Discipline:
 *     - `grid_0` (5,2) is 100% transparent (`alpha = 0`).
 *     - `grid_8`, `grid_10`, `grid_2`, `wall_mid_l`, `wall_mid_in_l`, `wall_base_l`, `wall_base_in_l` keep `x = 0..15` 100% transparent.
 *     - `grid_4`, `grid_5`, `grid_1`, `wall_mid_r`, `wall_mid_in_r`, `wall_base_r`, `wall_base_in_r` keep `x = 16..31` 100% transparent.
 *  5. Translucent Contact Shadow (`y = 16..21`, `alpha = 110 -> 24`; `y = 22..31` `alpha = 0`) on Row 4 base tiles
 *     so underlying Grass, Sand, Dirt, and Animated Water remain visible at the foot of every cliff.
 *  6. Populated Optional Variations in Col 5 (`var_top_1` wildflowers, `var_lip_1` hanging ivy,
 *     `var_wall_1` crevice fern/fissure, `var_base_1` basal talus & grass tuft).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { createCanvas } = require('@napi-rs/canvas');

const TILE = 32;
const COLS = 6;
const ROWS = 5;
const SHEET_W = COLS * TILE; // 192px
const SHEET_H = ROWS * TILE; // 160px

// Curated 16-Bit SNES Highland Meadow & Vertical Crag Limestone Palette (RGBA)
const PAL = Object.freeze({
    TRANSPARENT:   [0, 0, 0, 0],

    // Plateau Highland Meadow Ramp (calm unified emerald turf + crisp tuft clusters)
    GRASS_DEEP:    [20, 92, 48, 255],    // #145c30 - deep blade root shadow
    GRASS_SHADE:   [24, 125, 60, 255],   // #187d3c - subtle velvet turf variation
    GRASS_BASE:    [26, 133, 64, 255],   // #1a8540 - primary restful meadow fill
    GRASS_MID:     [38, 168, 82, 255],   // #26a852 - mid grass blade
    GRASS_LIGHT:   [78, 220, 124, 255],  // #4edc7c - sunlit tuft tip
    GRASS_SUN:     [163, 230, 53, 255],  // #a3e635 - NW/N/W sunlit rim crest

    // Subsoil Root Line (under South Brow Lip)
    SOIL_DARK:     [58, 35, 24, 255],    // #3a2318
    SOIL_WARM:     [112, 67, 40, 255],   // #704328

    // Sculpted Vertical Crag Limestone Ramp (NW directional light)
    STONE_OUTLINE: [25, 22, 26, 255],    // #19161a - crisp exterior silhouette & deep crease AO
    STONE_DEEP:    [45, 41, 48, 255],    // #2d2930 - vertical fissure shadow & under-lip AO
    STONE_SHADOW:  [69, 64, 72, 255],    // #454048 - cool-shaded east crag facet
    STONE_MID:     [99, 93, 94, 255],    // #635d5e - primary limestone body
    STONE_WARM:    [126, 118, 113, 255], // #7e7671 - sunlit vertical crag face
    STONE_LIT:     [156, 147, 138, 255], // #9c938a - sunlit rock shelf & west crag
    STONE_HIGH:    [188, 180, 169, 255], // #bcb4a9 - bright ridge bevel
    STONE_SPEC:    [220, 214, 203, 255], // #dcd6cb - crisp NW specular highlight

    // Flora & Variation Accents (Col 5 optional tiles)
    FLOWER_WHITE:  [254, 249, 195, 255], // #fef9c3 - highland daisy petals
    FLOWER_GOLD:   [250, 204, 21, 255],  // #facc15 - daisy center / buttercup
    FLOWER_BLUE:   [147, 197, 253, 255], // #93c5fd - alpine bluebell
    MOSS_DARK:     [20, 108, 50, 255],   // #146c32 - cliff-crevice vine/moss shadow
    MOSS_MID:      [36, 176, 82, 255],   // #24b052 - cliff-crevice vine/moss body
    MOSS_BRIGHT:   [110, 231, 140, 255]  // #6ee78c - sunlit vine tip
});

/**
 * Calm, hand-clustered 32x32 seamless meadow texture (`wx & 31, wy & 31`).
 * Zero mathematical sine-stripes — uses broad organic clover pockets and sparse pixel tufts.
 */
const MEADOW_MAP = (() => {
    const grid = Array.from({ length: 32 }, () => new Array(32).fill(PAL.GRASS_BASE));
    const setWrap = (x, y, col) => {
        grid[((y % 32) + 32) % 32][((x % 32) + 32) % 32] = col;
    };

    // Soft asymmetric darker turf pockets (3 subtle patches per 32x32 so large plateaus look velvety, never polka-dotted)
    const shadePatches = [
        [7, 8, 4, 2], [23, 16, 4, 2], [13, 26, 4, 2]
    ];
    for (const [cx, cy, rx, ry] of shadePatches) {
        for (let dy = -ry; dy <= ry; dy++) {
            for (let dx = -rx; dx <= rx; dx++) {
                if ((dx * dx) / (rx * rx + 0.5) + (dy * dy) / (ry * ry + 0.5) <= 1.0) {
                    setWrap(cx + dx, cy + dy, PAL.GRASS_SHADE);
                }
            }
        }
    }

    // Sparse, asymmetric 16-bit grass blade tufts
    const tufts = [
        [4, 5, 0],  [18, 3, 1],  [28, 8, 1],
        [10, 12, 1],[23, 13, 0], [3, 18, 1],
        [15, 21, 0],[26, 24, 1], [8, 28, 1], [20, 29, 2]
    ];
    for (const [tx, ty, kind] of tufts) {
        if (kind === 0) {
            // 3px classic RPG tuft
            setWrap(tx, ty + 1, PAL.GRASS_DEEP);
            setWrap(tx + 1, ty + 1, PAL.GRASS_DEEP);
            setWrap(tx, ty, PAL.GRASS_MID);
            setWrap(tx + 1, ty, PAL.GRASS_LIGHT);
            setWrap(tx + 2, ty, PAL.GRASS_MID);
        } else if (kind === 1) {
            // Delicate 2px blade flick
            setWrap(tx, ty + 1, PAL.GRASS_DEEP);
            setWrap(tx, ty, PAL.GRASS_MID);
            setWrap(tx + 1, ty, PAL.GRASS_LIGHT);
        } else {
            // Subtle root dimple
            setWrap(tx, ty, PAL.GRASS_DEEP);
            setWrap(tx + 1, ty, PAL.GRASS_MID);
        }
    }
    return grid;
})();

function sampleMeadow(wx, wy) {
    return MEADOW_MAP[((wy % 32) + 32) % 32][((wx % 32) + 32) % 32];
}

/**
 * Natural Vertical Crag & Stratified Cliff Wall Generator (32px wide, seamless vertically across
 * 16px upper lip, 32px repeating mid wall, and 16px base footing!).
 *
 * HOW ZERO-BRICK VERTICAL CONTINUITY WORKS:
 * Instead of horizontal mortar lines across all 32px, the cliff face is divided into 4 asymmetric
 * vertical crag columns separated by chiseled vertical crevices at `x = 8`, `x = 19`, and `x = 27`:
 *   - Crag A (`x = 0..7`)   : Broad central-left granite rib
 *   - Crag B (`x = 9..18`)  : Wide prominent sunlit limestone buttress
 *   - Crag C (`x = 20..26`) : Narrower recessed vertical spire
 *   - Crag D (`x = 28..31`) : Wrap-around rib joining Crag A across `x = 31 -> 0`
 *
 * At the vertical tile-join seam (`seamPhase`: `y = 0` and `y = 15/31`), each column holds its clean
 * vertical ridge lighting (NO horizontal line!). Inside `y = 2..13` (and `y = 18..29` on 32px `wall_mid`),
 * individual crags have staggered, diagonal rock shelf overhangs & weathering cracks so stacked cliffs
 * (`1x`, `2x`, `3x`) read as tall, organic chiseled mountain rock!
 */
function buildCragColumnBaseColor(x) {
    // Base vertical ridge shading across 4 crag columns (NW directional light: left side of each crag lit, right side shaded!)
    // Crevices at x = 8, x = 19, x = 27
    if (x === 8 || x === 19 || x === 27) return PAL.STONE_DEEP;
    // Left sunlit ridge of each crag (immediately right of a crevice!)
    if (x === 9 || x === 20 || x === 28) return PAL.STONE_LIT;
    if (x === 10 || x === 21 || x === 29) return PAL.STONE_WARM;
    // Broad lit interior of Crag B (`x = 11..15`) and Crag A (`x = 0..4`)
    if ((x >= 0 && x <= 3) || (x >= 11 && x <= 14) || x === 30) return PAL.STONE_WARM;
    if (x === 4 || x === 5 || x === 15 || x === 16 || x === 22 || x === 23 || x === 31) return PAL.STONE_MID;
    // Right-hand shaded bevel approaching next crevice (`x = 6..7`, `x = 17..18`, `x = 24..26`)
    return PAL.STONE_SHADOW;
}

const CRAG_UPPER_16 = (() => {
    const grid = Array.from({ length: 16 }, () => new Array(32));
    for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 32; x++) {
            grid[y][x] = buildCragColumnBaseColor(x);
        }
    }

    const set = (x, y, col) => {
        if (y >= 0 && y < 16) grid[y][((x % 32) + 32) % 32] = col;
    };

    // Organic slight 1px jog in vertical crevices inside y = 4..11 (returns to exact x=8,19,27 at y=0..2 and y=13..15!)
    for (let y = 4; y <= 10; y++) {
        set(8, y, PAL.STONE_SHADOW);
        set(7, y, PAL.STONE_DEEP);
        set(9, y, PAL.STONE_HIGH);

        if (y >= 5 && y <= 11) {
            set(19, y, PAL.STONE_SHADOW);
            set(20, y, PAL.STONE_DEEP);
            set(21, y, PAL.STONE_HIGH);
        }
    }

    // Staggered diagonal rock shelf overhangs WITHIN individual crags (never crossing all 32px!)
    // Shelf 1 inside Crag A (`x = 0..6` around `y = 6..8`)
    const shelfA = [[0, 6], [1, 6], [2, 7], [3, 7], [4, 7], [5, 8], [6, 8]];
    for (const [sx, sy] of shelfA) {
        set(sx, sy - 1, PAL.STONE_HIGH);
        set(sx, sy, PAL.STONE_DEEP);
        set(sx, sy + 1, PAL.STONE_LIT);
    }

    // Shelf 2 inside Crag B (`x = 10..17` around `y = 10..12`)
    const shelfB = [[10, 11], [11, 10], [12, 10], [13, 10], [14, 11], [15, 11], [16, 12], [17, 12]];
    for (const [sx, sy] of shelfB) {
        set(sx, sy - 1, PAL.STONE_HIGH);
        set(sx, sy, PAL.STONE_OUTLINE);
        set(sx, sy + 1, PAL.STONE_DEEP);
        set(sx, sy + 2, PAL.STONE_LIT);
    }
    set(12, 9, PAL.STONE_SPEC);
    set(13, 9, PAL.STONE_SPEC);

    // Shelf 3 inside Crag C (`x = 21..25` around `y = 4..5`)
    for (let sx = 21; sx <= 25; sx++) {
        const sy = sx <= 23 ? 4 : 5;
        set(sx, sy - 1, PAL.STONE_LIT);
        set(sx, sy, PAL.STONE_DEEP);
        set(sx, sy + 1, PAL.STONE_MID);
    }

    // Subtle vertical surface striations so stone feels weathered, not flat plastic
    set(2, 3, PAL.STONE_LIT); set(2, 4, PAL.STONE_LIT);
    set(13, 3, PAL.STONE_LIT); set(13, 4, PAL.STONE_HIGH); set(14, 4, PAL.STONE_LIT);
    set(24, 9, PAL.STONE_DEEP); set(24, 10, PAL.STONE_DEEP);
    set(30, 5, PAL.STONE_LIT); set(30, 6, PAL.STONE_LIT);
    set(29, 11, PAL.STONE_DEEP); set(30, 11, PAL.STONE_DEEP); set(30, 12, PAL.STONE_LIT);

    return grid;
})();

const CRAG_MID_32 = (() => {
    const grid = Array.from({ length: 32 }, () => new Array(32));
    for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
            grid[y][x] = buildCragColumnBaseColor(x);
        }
    }

    const set = (x, y, col) => {
        if (y >= 0 && y < 32) grid[y][((x % 32) + 32) % 32] = col;
    };

    // Upper half (`y = 0..14`) + Lower half (`y = 15..31`) use DIFFERENT shelf heights so `wall_mid_c`
    // is a true 32px tall master rock texture (zero 16px brick repeat!) while `y = 0` and `y = 31`
    // preserve exact `buildCragColumnBaseColor(x)` seam lock!
    for (let y = 3; y <= 13; y++) {
        set(8, y, PAL.STONE_SHADOW);
        set(9, y, PAL.STONE_DEEP);
        set(10, y, PAL.STONE_HIGH);
    }
    for (let y = 17; y <= 27; y++) {
        set(19, y, PAL.STONE_SHADOW);
        set(18, y, PAL.STONE_DEEP);
        set(20, y, PAL.STONE_HIGH);

        if (y >= 19 && y <= 26) {
            set(27, y, PAL.STONE_SHADOW);
            set(28, y, PAL.STONE_DEEP);
            set(29, y, PAL.STONE_LIT);
        }
    }

    // Dramatic stepped crag ledge in Crag B (`x = 10..17`, `y = 7..9`)
    const ledgeB1 = [[10, 8], [11, 7], [12, 7], [13, 7], [14, 8], [15, 8], [16, 9], [17, 9]];
    for (const [sx, sy] of ledgeB1) {
        set(sx, sy - 1, PAL.STONE_HIGH);
        set(sx, sy, PAL.STONE_OUTLINE);
        set(sx, sy + 1, PAL.STONE_DEEP);
        set(sx, sy + 2, PAL.STONE_LIT);
    }
    set(11, 6, PAL.STONE_SPEC); set(12, 6, PAL.STONE_SPEC);

    // Stepped crag ledge in Crag A & D (`x = 29..31, 0..6`, `y = 14..16`)
    const ledgeAD = [[29, 15], [30, 14], [31, 14], [0, 14], [1, 15], [2, 15], [3, 15], [4, 16], [5, 16]];
    for (const [sx, sy] of ledgeAD) {
        set(sx, sy - 1, PAL.STONE_HIGH);
        set(sx, sy, PAL.STONE_OUTLINE);
        set(sx, sy + 1, PAL.STONE_DEEP);
        set(sx, sy + 2, PAL.STONE_LIT);
    }
    set(31, 13, PAL.STONE_SPEC); set(0, 13, PAL.STONE_SPEC);

    // Lower crag shelf in Crag C (`x = 20..26`, `y = 12..13`)
    for (let sx = 20; sx <= 25; sx++) {
        const sy = sx <= 22 ? 12 : 13;
        set(sx, sy - 1, PAL.STONE_LIT);
        set(sx, sy, PAL.STONE_DEEP);
        set(sx, sy + 1, PAL.STONE_WARM);
    }

    // Lower crag shelf in Crag B (`x = 9..16`, `y = 23..25`)
    const ledgeB2 = [[9, 24], [10, 23], [11, 23], [12, 24], [13, 24], [14, 25], [15, 25]];
    for (const [sx, sy] of ledgeB2) {
        set(sx, sy - 1, PAL.STONE_LIT);
        set(sx, sy, PAL.STONE_DEEP);
        set(sx, sy + 1, PAL.STONE_WARM);
    }

    // Fine vertical rock fracture & specular accents
    set(3, 4, PAL.STONE_LIT); set(3, 5, PAL.STONE_LIT); set(3, 6, PAL.STONE_HIGH);
    set(14, 16, PAL.STONE_LIT); set(14, 17, PAL.STONE_LIT); set(13, 18, PAL.STONE_LIT);
    set(4, 22, PAL.STONE_DEEP); set(4, 23, PAL.STONE_DEEP); set(5, 23, PAL.STONE_LIT);
    set(23, 22, PAL.STONE_LIT); set(23, 23, PAL.STONE_HIGH); set(22, 26, PAL.STONE_DEEP);

    return grid;
})();

/**
 * Samples sculpted rock pixel at `(x, ry)` under the requested horizontal profile & tier (`'lip16' | 'mid32' | 'base16'`).
 */
function sampleRockProfile(x, ry, profile, tier = 'mid32') {
    const px = ((x % 32) + 32) % 32;
    const base = tier === 'mid32'
        ? CRAG_MID_32[((ry % 32) + 32) % 32][px]
        : CRAG_UPPER_16[((ry % 16) + 16) % 16][px];

    // Local vertical coordinate keeping `ry = 0` and bottom seam (`15` or `31`) pinned at `edgeX = 16 / 15`
    const maxR = tier === 'mid32' ? 31 : 15;
    const isInteriorRow = ry >= 3 && ry <= maxR - 3;

    if (profile === 'center') {
        return base;
    }

    if (profile === 'outer_l') {
        if (x < 16) return PAL.TRANSPARENT;
        // Organic chiseled west silhouette: steps in 1px across middle crag waist while staying locked at x=16 on top/bottom seams!
        const edgeX = (isInteriorRow && ((tier === 'mid32' && ry >= 11 && ry <= 19) || (tier !== 'mid32' && ry >= 6 && ry <= 10))) ? 17 : 16;
        if (x < edgeX) return PAL.TRANSPARENT;
        if (x === edgeX) return PAL.STONE_OUTLINE;
        if (x === edgeX + 1) return (base === PAL.STONE_OUTLINE || base === PAL.STONE_DEEP) ? PAL.STONE_LIT : PAL.STONE_SPEC;
        if (x === edgeX + 2) return (base === PAL.STONE_OUTLINE || base === PAL.STONE_DEEP) ? PAL.STONE_WARM : PAL.STONE_HIGH;
        if (x === edgeX + 3) return (base === PAL.STONE_OUTLINE || base === PAL.STONE_DEEP) ? PAL.STONE_MID : PAL.STONE_LIT;
        return base;
    }

    if (profile === 'outer_r') {
        if (x > 15) return PAL.TRANSPARENT;
        const edgeX = (isInteriorRow && ((tier === 'mid32' && ry >= 10 && ry <= 18) || (tier !== 'mid32' && ry >= 5 && ry <= 9))) ? 14 : 15;
        if (x > edgeX) return PAL.TRANSPARENT;
        if (x === edgeX) return PAL.STONE_OUTLINE;
        if (x === edgeX - 1) return PAL.STONE_DEEP;
        if (x === edgeX - 2) return PAL.STONE_SHADOW;
        if (x === edgeX - 3 && (base === PAL.STONE_HIGH || base === PAL.STONE_SPEC || base === PAL.STONE_LIT)) return PAL.STONE_MID;
        return base;
    }

    if (profile === 'inner_l') {
        if (x < 16) return PAL.TRANSPARENT;
        if (x === 16) return PAL.STONE_OUTLINE;
        if (x === 17) return PAL.STONE_DEEP;
        if (x === 18) return PAL.STONE_DEEP;
        if (x === 19) return PAL.STONE_SHADOW;
        if (x === 20 && (base === PAL.STONE_LIT || base === PAL.STONE_HIGH || base === PAL.STONE_SPEC)) return PAL.STONE_MID;
        return base;
    }

    if (profile === 'inner_r') {
        if (x > 15) return PAL.TRANSPARENT;
        if (x === 15) return PAL.STONE_OUTLINE;
        if (x === 14) return PAL.STONE_DEEP;
        if (x === 13) return PAL.STONE_DEEP;
        if (x === 12) return PAL.STONE_SHADOW;
        if (x === 11 && (base === PAL.STONE_LIT || base === PAL.STONE_HIGH || base === PAL.STONE_SPEC)) return PAL.STONE_MID;
        return base;
    }

    return base;
}

/**
 * Renders Row 4 Base Footing & Translucent Contact Shadow (`y = 0..31`).
 */
function sampleBaseFooting(x, y, profile, isVariant = false) {
    if ((profile === 'outer_l' || profile === 'inner_l') && x < 16) return PAL.TRANSPARENT;
    if ((profile === 'outer_r' || profile === 'inner_r') && x > 15) return PAL.TRANSPARENT;

    // Organic scalloped boulder footing along `y = 13..15` (pinned to `15` near seams)
    let baseBotY = 15;
    if (profile === 'outer_l' && x >= 16 && x <= 18) baseBotY = 13 + (x - 16);
    else if (profile === 'outer_r' && x >= 13 && x <= 15) baseBotY = 13 + (15 - x);
    else if ((x >= 5 && x <= 8) || (x >= 18 && x <= 21)) baseBotY = 14;

    if (y <= baseBotY) {
        const rock = sampleRockProfile(x, y, profile, 'base16');
        if (rock[3] === 0) return PAL.TRANSPARENT;

        // Basal boulder bevels & grounding shadow at foot of cliff (`y = 10..baseBotY`)
        if (y === baseBotY) return PAL.STONE_OUTLINE;
        if (y === baseBotY - 1) {
            if (isVariant && ((x >= 10 && x <= 14) || (x >= 23 && x <= 26))) return PAL.MOSS_DARK;
            return PAL.STONE_DEEP;
        }
        if (y === baseBotY - 2) {
            if (isVariant && (x === 11 || x === 13 || x === 24 || x === 25)) return PAL.MOSS_MID;
            return PAL.STONE_SHADOW;
        }
        if (isVariant && y === baseBotY - 3 && (x === 12 || x === 24)) {
            return PAL.MOSS_BRIGHT;
        }
        // Sunlit basal talus boulder top around y = 10..11!
        if (y === 10 && ((x >= 11 && x <= 15) || (x >= 22 && x <= 25)) && profile === 'center') {
            return PAL.STONE_LIT;
        }
        return rock;
    }

    // Translucent Contact Shadow (`y = baseBotY + 1 .. 21`, `y >= 22` strictly `alpha = 0`)
    const dy = y - baseBotY;
    let maxShadowSpan = 6;
    if (profile === 'outer_l' && x === 16) maxShadowSpan = 2;
    else if (profile === 'outer_l' && x === 17) maxShadowSpan = 4;
    else if (profile === 'outer_r' && x === 15) maxShadowSpan = 2;
    else if (profile === 'outer_r' && x === 14) maxShadowSpan = 4;

    if (dy >= 1 && dy <= maxShadowSpan && y <= 21) {
        const innerBoost = ((profile === 'inner_l' && x <= 20) || (profile === 'inner_r' && x >= 11)) ? 22 : 0;
        const alphaTable = [0, 108, 86, 66, 48, 32, 20];
        const a = Math.min(145, (alphaTable[dy] || 0) + innerBoost);
        return [12, 18, 30, a];
    }

    return PAL.TRANSPARENT;
}

/**
 * Maps inward distance `d` (`>= 0`) from an elevated rim edge to a crisp stone + grass bevel.
 */
function colorForRimDistance(x, y, d, lightDir) {
    if (d < 0) return PAL.TRANSPARENT;
    if (d === 0) return PAL.STONE_OUTLINE;

    if (lightDir === 'sunlit') {
        if (d === 1) return ((x + y) % 5 === 0) ? PAL.STONE_HIGH : PAL.STONE_SPEC;
        if (d === 2) return ((x + y) % 3 === 0) ? PAL.STONE_HIGH : PAL.STONE_LIT;
        if (d === 3) return ((x * 3 + y) % 4 === 0) ? PAL.GRASS_LIGHT : PAL.GRASS_SUN;
        if (d === 4) return ((x + y) % 2 === 0) ? PAL.GRASS_LIGHT : PAL.GRASS_MID;
        return sampleMeadow(x, y);
    }

    if (d === 1) return PAL.STONE_SHADOW;
    if (d === 2) return ((x + y) % 3 === 0) ? PAL.STONE_MID : PAL.STONE_WARM;
    if (d === 3) return PAL.GRASS_DEEP;
    if (d === 4) return ((x + y) % 2 === 0) ? PAL.GRASS_MID : PAL.GRASS_BASE;
    return sampleMeadow(x, y);
}

function southLipLineY(x) {
    if (x <= 2 || x >= 29) return 14;
    const pattern = [
        14, 14, 14, 14, 15, 15, 14, 13,
        13, 14, 15, 15, 14, 14, 13, 14,
        14, 15, 15, 14, 13, 13, 14, 15,
        15, 14, 14, 13, 14, 14, 14, 14
    ];
    return pattern[x & 31];
}

function sampleSouthLipColumn(x, y, lipY, profile, isIvyVariant = false) {
    if (y <= lipY - 4) {
        return sampleMeadow(x, y);
    }
    if (y === lipY - 3) {
        return ((x % 3) === 0) ? PAL.GRASS_SUN : PAL.GRASS_LIGHT;
    }
    if (y === lipY - 2) {
        return ((x % 2) === 0) ? PAL.GRASS_LIGHT : PAL.GRASS_MID;
    }
    if (y === lipY - 1) {
        return ((x % 4) === 0) ? PAL.SOIL_WARM : PAL.GRASS_DEEP;
    }
    if (y === lipY) {
        return PAL.STONE_OUTLINE;
    }

    if (isIvyVariant) {
        const vineLen1 = [0, 5, 9, 7, 3][x - 7] || 0;
        const vineLen2 = [0, 4, 8, 10, 5][x - 20] || 0;
        const vLen = Math.max(vineLen1, vineLen2);
        const dy = y - lipY;
        if (vLen > 0 && dy >= 0 && dy <= vLen) {
            if (dy === vLen) return PAL.STONE_DEEP;
            if (dy === vLen - 1) return PAL.MOSS_BRIGHT;
            return ((x + y) % 2 === 0) ? PAL.MOSS_MID : PAL.MOSS_DARK;
        }
    }

    const rock = sampleRockProfile(x, y - 16, profile, 'lip16');
    if (rock[3] === 0) return PAL.TRANSPARENT;

    if (y === lipY + 1) return PAL.STONE_OUTLINE;
    if (y === lipY + 2) return rock === PAL.STONE_OUTLINE ? PAL.STONE_OUTLINE : PAL.STONE_DEEP;
    return rock;
}

function renderSlotPixel(slotKey, x, y) {
    const wN = (x >= 4 && x <= 27 && ((x >> 2) % 3 === 1)) ? 1 : 0;
    const wW = (y >= 4 && y <= 27 && ((y >> 2) % 3 === 1)) ? 1 : 0;
    const wE = (y >= 4 && y <= 27 && ((y >> 2) % 3 === 2)) ? 1 : 0;

    switch (slotKey) {
        case 'grid_0':
            return PAL.TRANSPARENT;

        case 'grid_15':
            return sampleMeadow(x, y);

        case 'var_top_1': {
            if (x >= 2 && x <= 29 && y >= 2 && y <= 29) {
                if (x === 9 && y === 8) return PAL.FLOWER_GOLD;
                if ((x === 8 && y === 8) || (x === 10 && y === 8) || (x === 9 && y === 7) || (x === 9 && y === 9)) return PAL.FLOWER_WHITE;
                if (x === 9 && y === 10) return PAL.GRASS_DEEP;

                if (x === 22 && y === 20) return PAL.FLOWER_GOLD;
                if ((x === 21 && y === 20) || (x === 23 && y === 20) || (x === 22 && y === 19) || (x === 22 && y === 21)) return PAL.FLOWER_WHITE;
                if (x === 22 && y === 22) return PAL.GRASS_DEEP;

                if ((x === 15 && y === 24) || (x === 16 && y === 23)) return PAL.FLOWER_BLUE;
                if (x === 15 && y === 25) return PAL.GRASS_DEEP;
            }
            return sampleMeadow(x, y);
        }

        case 'grid_12': {
            if (y < 16) return PAL.TRANSPARENT;
            return colorForRimDistance(x, y, y - (16 + wN), 'sunlit');
        }

        case 'grid_10': {
            if (x < 16) return PAL.TRANSPARENT;
            return colorForRimDistance(x, y, x - (16 + wW), 'sunlit');
        }

        case 'grid_5': {
            if (x > 15) return PAL.TRANSPARENT;
            return colorForRimDistance(x, y, (15 - wE) - x, 'shaded');
        }

        case 'grid_8': {
            if (x < 16 || y < 16) return PAL.TRANSPARENT;
            let d;
            if (x < 24 && y < 24) d = Math.floor(8.35 - Math.hypot(24 - x, 24 - y));
            else if (x >= 24 && y < 24) d = y - 16;
            else if (y >= 24 && x < 24) d = x - 16;
            else d = Math.min(x - 16, y - 16);
            return colorForRimDistance(x, y, d, 'sunlit');
        }

        case 'grid_4': {
            if (x > 15 || y < 16) return PAL.TRANSPARENT;
            let d;
            if (x > 7 && y < 24) d = Math.floor(8.35 - Math.hypot(x - 7, 24 - y));
            else if (x <= 7 && y < 24) d = y - 16;
            else if (y >= 24 && x > 7) d = 15 - x;
            else d = Math.min(15 - x, y - 16);
            const mode = (x - 7) > (24 - y) ? 'shaded' : 'sunlit';
            return colorForRimDistance(x, y, d, mode);
        }

        case 'grid_13': {
            if (x >= 16 && y <= 15) return PAL.TRANSPARENT;
            let d;
            let mode = 'shaded';
            if (x <= 15 && y <= 15) {
                d = (15 - (y <= 11 ? wE : 0)) - x;
            } else if (x >= 16 && y >= 16) {
                d = y - (16 + (x >= 20 ? wN : 0));
                mode = 'sunlit';
            } else {
                d = Math.floor(Math.hypot(15.5 - x, y - 15.5) - 0.5);
                mode = (15 - x) < (y - 16) ? 'shaded' : 'sunlit';
            }
            return colorForRimDistance(x, y, d, mode);
        }

        case 'grid_14': {
            if (x <= 15 && y <= 15) return PAL.TRANSPARENT;
            let d;
            if (x >= 16 && y <= 15) d = x - (16 + (y <= 11 ? wW : 0));
            else if (x <= 15 && y >= 16) d = y - (16 + (x <= 11 ? wN : 0));
            else d = Math.floor(Math.hypot(x - 15.5, y - 15.5) - 0.5);
            return colorForRimDistance(x, y, d, 'sunlit');
        }

        case 'grid_3':
            return sampleSouthLipColumn(x, y, southLipLineY(x), 'center', false);

        case 'var_lip_1':
            return sampleSouthLipColumn(x, y, southLipLineY(x), 'center', true);

        case 'grid_2': {
            if (x < 16) return PAL.TRANSPARENT;
            let lipY = southLipLineY(x);
            if (x === 16) lipY = 11;
            else if (x === 17) lipY = 12;
            else if (x === 18 || x === 19) lipY = 13;

            if (y <= lipY) {
                const dWest = x - (16 + (y <= 6 ? wW : 0));
                const dSouth = lipY - y;
                if (dWest < 0 || dSouth < 0) return PAL.TRANSPARENT;
                if (dWest === 0 || dSouth === 0) return PAL.STONE_OUTLINE;
                if (dWest <= dSouth && dWest <= 4) return colorForRimDistance(x, y, dWest, 'sunlit');
            }
            return sampleSouthLipColumn(x, y, lipY, 'outer_l', false);
        }

        case 'grid_1': {
            if (x > 15) return PAL.TRANSPARENT;
            let lipY = southLipLineY(x);
            if (x === 15) lipY = 11;
            else if (x === 14) lipY = 12;
            else if (x === 13 || x === 12) lipY = 13;

            if (y <= lipY) {
                const dEast = (15 - (y <= 6 ? wE : 0)) - x;
                const dSouth = lipY - y;
                if (dEast < 0 || dSouth < 0) return PAL.TRANSPARENT;
                if (dEast === 0 || dSouth === 0) return PAL.STONE_OUTLINE;
                if (dEast <= dSouth && dEast <= 4) return colorForRimDistance(x, y, dEast, 'shaded');
            }
            return sampleSouthLipColumn(x, y, lipY, 'outer_r', false);
        }

        case 'grid_7': {
            if (x >= 16) {
                const lipY = x <= 18 ? 14 : southLipLineY(x);
                return sampleSouthLipColumn(x, y, lipY, 'inner_l', false);
            }
            if (y <= 10) return sampleMeadow(x, y);
            const dToCorner = y < 16
                ? Math.floor(Math.hypot(15.5 - x, 15.5 - y) - 0.3)
                : ((15 - (y >= 20 ? wE : 0)) - x);
            return colorForRimDistance(x, y, dToCorner, 'shaded');
        }

        case 'grid_11': {
            if (x <= 15) {
                const lipY = x >= 13 ? 14 : southLipLineY(x);
                return sampleSouthLipColumn(x, y, lipY, 'inner_r', false);
            }
            if (y <= 10) return sampleMeadow(x, y);
            const dToCorner = y < 16
                ? Math.floor(Math.hypot(x - 15.5, 15.5 - y) - 0.3)
                : (x - (16 + (y >= 20 ? wW : 0)));
            return colorForRimDistance(x, y, dToCorner, 'sunlit');
        }

        // ---------------------------------------------------------------------
        // TRUE 45° CONNECTED DIAGONAL SADDLES (`grid_9` TL->BR, `grid_6` TR->BL)
        // ---------------------------------------------------------------------
        case 'grid_9': { // [1, 0, 0, 1] Smooth 45° diagonal plateau bridge TL -> BR + rock drop under SW diagonal!
            // Upper-Right NE rim boundary `neEdgeX(y)`: starts at `x = 15` for `y = 0..4` (locks to `grid_5`),
            // slopes diagonally at 45° across the center (`y = 5..15`), and locks to `y = 16` for `x = 27..31` (locks to `grid_12`)!
            let dNE;
            let neMode = 'shaded';
            if (y <= 4) {
                dNE = 15 - x;
            } else if (x >= 27) {
                dNE = y - 16;
                neMode = 'sunlit';
            } else {
                // Smooth 45° diagonal line passing through (15, 4) -> (27, 16): `x - y <= 11` is inside plateau!
                dNE = Math.floor((11 - (x - y)) * 0.72);
                neMode = x >= 20 ? 'sunlit' : 'shaded';
            }
            if (dNE < 0) return PAL.TRANSPARENT;

            // Lower-Left SW brow lip / West rim boundary:
            // At `x = 0..4`, `lipY = 14` (locks to `grid_3`); slopes diagonally from `(4, 14)` -> `(16, 26)`,
            // then locks to `x = 16` for `y = 26..31` (locks to `grid_10`!)
            if (x >= 16) {
                const dSW = (y >= 26) ? (x - 16) : Math.floor(((x - y) - (-10)) * 0.72);
                const d = Math.min(dNE, dSW);
                const mode = dNE <= dSW ? neMode : 'sunlit';
                return colorForRimDistance(x, y, d, mode);
            }

            // Left half (`x = 0..15`): Diagonal south lip `diagLipY(x)` descends from `14` at `x=0..4` to `25` at `x=15`!
            const diagLipY = x <= 4 ? 14 : Math.min(25, 14 + (x - 4));
            if (y <= diagLipY) {
                if (dNE <= 4 && dNE <= (diagLipY - y)) {
                    return colorForRimDistance(x, y, dNE, neMode);
                }
                return sampleSouthLipColumn(x, y, diagLipY, 'outer_r', false);
            }
            // Below `diagLipY` in `x = 0..15`: shaded upper-right rock wall seamlessly joining `wall_mid_r` at `y = 31`!
            return sampleSouthLipColumn(x, y, diagLipY, 'outer_r', false);
        }

        case 'grid_6': { // [0, 1, 1, 0] Mirror 45° diagonal plateau bridge TR -> BL + rock drop under SE diagonal!
            const mx = 31 - x;
            let dNW;
            if (y <= 4) {
                dNW = 15 - mx; // `x - 16` (locks to `grid_10`)
            } else if (mx >= 27) {
                dNW = y - 16;  // `x <= 4` (locks to `grid_12`)
            } else {
                dNW = Math.floor((11 - (mx - y)) * 0.72);
            }
            if (dNW < 0) return PAL.TRANSPARENT;

            if (x <= 15) {
                const dSE = (y >= 26) ? (15 - x) : Math.floor(((mx - y) - (-10)) * 0.72);
                const d = Math.min(dNW, dSE);
                const mode = dSE < dNW ? 'shaded' : 'sunlit';
                return colorForRimDistance(x, y, d, mode);
            }

            // Right half (`x = 16..31`): Diagonal south lip `diagLipY` descends from `14` at `x=27..31` to `25` at `x=16`!
            const diagLipY = mx <= 4 ? 14 : Math.min(25, 14 + (mx - 4));
            if (y <= diagLipY) {
                if (dNW <= 4 && dNW <= (diagLipY - y)) {
                    return colorForRimDistance(x, y, dNW, 'sunlit');
                }
                return sampleSouthLipColumn(x, y, diagLipY, 'outer_l', false);
            }
            return sampleSouthLipColumn(x, y, diagLipY, 'outer_l', false);
        }

        // ---------------------------------------------------------------------
        // ROW 3: REPEATING MIDDLE WALL SHAFTS (`wall_mid_*`, `var_wall_1`)
        // ---------------------------------------------------------------------
        case 'wall_mid_l':
            return sampleRockProfile(x, y, 'outer_l', 'mid32');

        case 'wall_mid_c':
            return sampleRockProfile(x, y, 'center', 'mid32');

        case 'wall_mid_r':
            return sampleRockProfile(x, y, 'outer_r', 'mid32');

        case 'wall_mid_in_l':
            return sampleRockProfile(x, y, 'inner_l', 'mid32');

        case 'wall_mid_in_r':
            return sampleRockProfile(x, y, 'inner_r', 'mid32');

        case 'var_wall_1': {
            if (x >= 3 && x <= 28 && y >= 3 && y <= 28) {
                // Cliff-crevice emerald fern & weathered fissure nestled onto Crag B's shelf (`12..17, 16..20`)
                if ((x === 13 && y === 19) || (x === 14 && y === 19) || (x === 15 && y === 19)) return PAL.STONE_OUTLINE;
                if ((x === 12 && y === 18) || (x === 16 && y === 18)) return PAL.MOSS_DARK;
                if ((x === 13 && y === 18) || (x === 14 && y === 18) || (x === 15 && y === 18)) return PAL.MOSS_MID;
                if ((x === 13 && y === 17) || (x === 15 && y === 17)) return PAL.MOSS_BRIGHT;
                if (x === 14 && y === 16) return PAL.MOSS_BRIGHT;

                // Secondary weathered rock fracture on Crag C (`22..24, 6..9`)
                if ((x === 22 && y === 6) || (x === 23 && y === 7) || (x === 23 && y === 8)) return PAL.STONE_OUTLINE;
                if ((x === 23 && y === 6) || (x === 24 && y === 7)) return PAL.STONE_HIGH;
            }
            return sampleRockProfile(x, y, 'center', 'mid32');
        }

        // ---------------------------------------------------------------------
        // ROW 4: CLIFF BASE FOOTINGS & CONTACT SHADOW (`wall_base_*`, `var_base_1`)
        // ---------------------------------------------------------------------
        case 'wall_base_l':
            return sampleBaseFooting(x, y, 'outer_l', false);

        case 'wall_base_c':
            return sampleBaseFooting(x, y, 'center', false);

        case 'wall_base_r':
            return sampleBaseFooting(x, y, 'outer_r', false);

        case 'wall_base_in_l':
            return sampleBaseFooting(x, y, 'inner_l', false);

        case 'wall_base_in_r':
            return sampleBaseFooting(x, y, 'inner_r', false);

        case 'var_base_1':
            return sampleBaseFooting(x, y, 'center', true);

        default:
            return PAL.TRANSPARENT;
    }
}

const CLIFF_DIORAMA_6X5_MATRIX = [
    ['grid_8',      'grid_12',     'grid_4',      'grid_7',        'grid_11',       'var_top_1' ],
    ['grid_10',     'grid_15',     'grid_5',      'grid_13',       'grid_14',       'var_lip_1' ],
    ['grid_2',      'grid_3',      'grid_1',      'grid_9',        'grid_6',        'grid_0'    ],
    ['wall_mid_l',  'wall_mid_c',  'wall_mid_r',  'wall_mid_in_l', 'wall_mid_in_r', 'var_wall_1'],
    ['wall_base_l', 'wall_base_c', 'wall_base_r', 'wall_base_in_l','wall_base_in_r','var_base_1']
];

function createHighlandCliff6x5Canvas() {
    const canvas = createCanvas(SHEET_W, SHEET_H);
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(SHEET_W, SHEET_H);
    const buf = imgData.data;

    for (let row = 0; row < ROWS; row++) {
        for (let col = 0; col < COLS; col++) {
            const slotKey = CLIFF_DIORAMA_6X5_MATRIX[row][col];
            const ox = col * TILE;
            const oy = row * TILE;

            for (let y = 0; y < TILE; y++) {
                for (let x = 0; x < TILE; x++) {
                    const rgba = renderSlotPixel(slotKey, x, y);
                    const idx = ((oy + y) * SHEET_W + (ox + x)) * 4;
                    buf[idx]     = rgba[0];
                    buf[idx + 1] = rgba[1];
                    buf[idx + 2] = rgba[2];
                    buf[idx + 3] = rgba[3];
                }
            }
        }
    }

    ctx.putImageData(imgData, 0, 0);
    return canvas;
}

function generateHighlandCliff6x5PngBuffer() {
    return createHighlandCliff6x5Canvas().toBuffer('image/png');
}

function verifyHighlandCliff6x5Canvas(canvas) {
    assert.strictEqual(canvas.width, 192, 'Sheet width must be 192px (6 cols * 32px)');
    assert.strictEqual(canvas.height, 160, 'Sheet height must be 160px (5 rows * 32px)');

    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, SHEET_W, SHEET_H).data;

    const getPx = (col, row, x, y) => {
        const idx = ((row * TILE + y) * SHEET_W + (col * TILE + x)) * 4;
        return [data[idx], data[idx + 1], data[idx + 2], data[idx + 3]];
    };

    // 1. `grid_0` at (col=5, row=2) MUST be 100% transparent
    for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
            assert.strictEqual(getPx(5, 2, x, y)[3], 0, `grid_0 (5,2) pixel (${x},${y}) must be transparent`);
        }
    }

    // 2. Right-half-only slots MUST have `alpha === 0` across `x = 0..15`
    const rightHalfOnly = [
        [0, 0, 'grid_8'], [0, 1, 'grid_10'], [0, 2, 'grid_2'],
        [0, 3, 'wall_mid_l'], [3, 3, 'wall_mid_in_l'],
        [0, 4, 'wall_base_l'], [3, 4, 'wall_base_in_l']
    ];
    for (const [c, r, name] of rightHalfOnly) {
        for (let y = 0; y < 32; y++) {
            for (let x = 0; x < 16; x++) {
                assert.strictEqual(getPx(c, r, x, y)[3], 0, `${name} (${c},${r}) left half (${x},${y}) MUST be transparent`);
            }
        }
    }

    // 3. Left-half-only slots MUST have `alpha === 0` across `x = 16..31`
    const leftHalfOnly = [
        [2, 0, 'grid_4'], [2, 1, 'grid_5'], [2, 2, 'grid_1'],
        [2, 3, 'wall_mid_r'], [4, 3, 'wall_mid_in_r'],
        [2, 4, 'wall_base_r'], [4, 4, 'wall_base_in_r']
    ];
    for (const [c, r, name] of leftHalfOnly) {
        for (let y = 0; y < 32; y++) {
            for (let x = 16; x < 32; x++) {
                assert.strictEqual(getPx(c, r, x, y)[3], 0, `${name} (${c},${r}) right half (${x},${y}) MUST be transparent`);
            }
        }
    }

    // 4. Row 4 Base Footings MUST have translucent shadow (`0 < alpha < 160`) at `y = 17` and `alpha === 0` at `y = 22..31`
    for (let c = 0; c < 6; c++) {
        const probeX = (c === 0 || c === 3) ? 24 : 8;
        const shadowAlpha = getPx(c, 4, probeX, 17)[3];
        assert.ok(shadowAlpha > 20 && shadowAlpha < 160, `Row 4 col ${c} base contact shadow at y=17 must be translucent (got alpha=${shadowAlpha})`);
        for (let y = 22; y < 32; y++) {
            for (let x = 0; x < 32; x++) {
                assert.strictEqual(getPx(c, 4, x, y)[3], 0, `Row 4 col ${c} lower ground area (${x},${y}) must be transparent`);
            }
        }
    }

    // 5. All 29 non-empty slots MUST pass `tileHasVisiblePixels` (`>= 103` pixels with `alpha > 16`)
    for (let r = 0; r < ROWS; r++) {
        for (let c = 0; c < COLS; c++) {
            if (r === 2 && c === 5) continue;
            let vis = 0;
            for (let y = 0; y < 32; y++) {
                for (let x = 0; x < 32; x++) {
                    if (getPx(c, r, x, y)[3] > 16) vis++;
                }
            }
            assert.ok(vis >= 103, `Slot (${c},${r}) ${CLIFF_DIORAMA_6X5_MATRIX[r][c]} must have >= 103 visible pixels (got ${vis})`);
        }
    }

    // 6. Exact Vertical & Horizontal Seam Continuity Checks across Standing Diorama Tiers!
    for (let i = 0; i < 32; i++) {
        // Vertical wall tier joins (`grid_3` y=31 == `wall_mid_c` y=0 == `wall_mid_c` y=31 == `wall_base_c` y=0)
        assert.deepStrictEqual(getPx(1, 2, i, 31), getPx(1, 3, i, 0), `grid_3 bottom must match wall_mid_c top at x=${i}`);
        assert.deepStrictEqual(getPx(1, 3, i, 31), getPx(1, 3, i, 0), `wall_mid_c bottom must match wall_mid_c top at x=${i}`);
        assert.deepStrictEqual(getPx(1, 2, i, 31), getPx(1, 4, i, 0), `grid_3 bottom must match wall_base_c top (H=1) at x=${i}`);
        assert.deepStrictEqual(getPx(0, 2, i, 31), getPx(0, 3, i, 0), `grid_2 bottom must match wall_mid_l top at x=${i}`);
        assert.deepStrictEqual(getPx(2, 2, i, 31), getPx(2, 3, i, 0), `grid_1 bottom must match wall_mid_r top at x=${i}`);
        // Variation perimeter locks
        assert.deepStrictEqual(getPx(1, 1, i, 0), getPx(5, 0, i, 0), 'var_top_1 top edge must match grid_15');
        assert.deepStrictEqual(getPx(1, 1, i, 31), getPx(5, 0, i, 31), 'var_top_1 bottom edge must match grid_15');
        assert.deepStrictEqual(getPx(1, 3, i, 0), getPx(5, 3, i, 0), 'var_wall_1 top edge must match wall_mid_c');
        assert.deepStrictEqual(getPx(1, 3, i, 31), getPx(5, 3, i, 31), 'var_wall_1 bottom edge must match wall_mid_c');
    }
}

if (require.main === module) {
    const assetsDir = path.join(__dirname, '..', 'assets');
    if (!fs.existsSync(assetsDir)) {
        fs.mkdirSync(assetsDir, { recursive: true });
    }
    const canvas = createHighlandCliff6x5Canvas();
    verifyHighlandCliff6x5Canvas(canvas);
    const outPath = path.join(assetsDir, 'highland_cliff_6x5.png');
    fs.writeFileSync(outPath, canvas.toBuffer('image/png'));
    console.log(`Saved ${path.relative(path.join(__dirname, '..'), outPath)} (${canvas.width}x${canvas.height}px, 30-slot Standing Diorama verified!)`);
}

module.exports = {
    createHighlandCliff6x5Canvas,
    generateHighlandCliff6x5PngBuffer,
    verifyHighlandCliff6x5Canvas
};
