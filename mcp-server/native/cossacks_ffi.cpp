#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <ctype.h>
#include <vector>
#include <algorithm>

#ifdef _WIN32
#define FFI_EXPORT extern "C" __declspec(dllexport)
#else
#define FFI_EXPORT extern "C" __attribute__((visibility("default")))
#endif

// ============================================================================
// 1. GSC Archive Hash & Encryption (exact match to Arc/isiMasks.cpp & GSCarch.cpp)
// ============================================================================

FFI_EXPORT uint32_t cossacks_gsc_hash(const char* filename) {
    uint8_t buf[64];
    memset(buf, 0, 64);
    for (int i = 0; i < 63 && filename[i]; i++) {
        unsigned char c = (unsigned char)filename[i];
        if (c == '/') c = '\\';
        buf[i] = (uint8_t)toupper(c);
    }
    uint32_t hash = 0;
    for (int k = 0; k < 16; k++) {
        uint32_t d = ((uint32_t)buf[k * 4] << 24) |
                     ((uint32_t)buf[k * 4 + 1] << 16) |
                     ((uint32_t)buf[k * 4 + 2] << 8) |
                     ((uint32_t)buf[k * 4 + 3]);
        hash += d;
    }
    return hash;
}

FFI_EXPORT void cossacks_gsc_decrypt(uint8_t* buf, uint32_t size, uint16_t crypt_key) {
    uint8_t key = (uint8_t)(~((crypt_key >> 8) & 0xFF));
    for (uint32_t i = 0; i < size; i++) {
        buf[i] = (uint8_t)((~buf[i]) ^ key);
    }
}

FFI_EXPORT void cossacks_gsc_encrypt(uint8_t* buf, uint32_t size, uint16_t crypt_key) {
    uint8_t key = (uint8_t)(~((crypt_key >> 8) & 0xFF));
    for (uint32_t i = 0; i < size; i++) {
        buf[i] = (uint8_t)(~(buf[i] ^ key));
    }
}

// ============================================================================
// 2. Procedural Terrain, Biome Tiles & Water Generator
// ============================================================================

static inline uint32_t hash2d(int x, int y, uint32_t seed) {
    uint32_t h = seed ^ ((uint32_t)x * 374761393u) ^ ((uint32_t)y * 668265263u);
    h = (h ^ (h >> 13)) * 1274126177u;
    return h ^ (h >> 16);
}

static inline float smooth_noise(float x, float y, uint32_t seed) {
    int x0 = (int)floorf(x);
    int y0 = (int)floorf(y);
    float fx = x - (float)x0;
    float fy = y - (float)y0;
    float ux = fx * fx * (3.0f - 2.0f * fx);
    float uy = fy * fy * (3.0f - 2.0f * fy);

    float n00 = (float)(hash2d(x0, y0, seed) & 0xFFFF) / 65535.0f;
    float n10 = (float)(hash2d(x0 + 1, y0, seed) & 0xFFFF) / 65535.0f;
    float n01 = (float)(hash2d(x0, y0 + 1, seed) & 0xFFFF) / 65535.0f;
    float n11 = (float)(hash2d(x0 + 1, y0 + 1, seed) & 0xFFFF) / 65535.0f;

    float nx0 = n00 + ux * (n10 - n00);
    float nx1 = n01 + ux * (n11 - n01);
    return (nx0 + uy * (nx1 - nx0)) * 2.0f - 1.0f;
}

static float fbm2d(float x, float y, uint32_t seed, int octaves) {
    float sum = 0.0f;
    float amp = 0.5f;
    float freq = 1.0f;
    for (int i = 0; i < octaves; i++) {
        sum += amp * smooth_noise(x * freq, y * freq, seed + (uint32_t)(i * 1013));
        freq *= 2.03f;
        amp *= 0.5f;
    }
    return sum;
}

static void recompute_tiles_and_water(
    const int16_t* th_map,
    uint8_t* tex_map,
    uint8_t* water_deep,
    uint8_t* water_bright,
    int addsh,
    uint32_t seed
) {
    const int max_sector = 128 << addsh;
    const int max_th = max_sector * 2;
    const int vert_in_line = max_th + 1;
    const int msx = 240 << addsh;
    const int msy = 240 << addsh;
    const int wlx = msx + 2;
    const int wly = msy + 2;

    // Cossacks terrain texture IDs:
    // 0: water/seabed sand, 1..4: grass/meadow, 5..7: dry earth/road/sand, 12..16: rocky cliff/hill
    for (int vy = 0; vy < max_th; vy++) {
        for (int vx = 0; vx < vert_in_line; vx++) {
            int idx = vy * vert_in_line + vx;
            int16_t h = th_map[idx];
            int slope = 0;
            if (vx + 1 < vert_in_line && vy + 1 < max_th) {
                int dhx = abs((int)th_map[idx + 1] - (int)h);
                int dhy = abs((int)th_map[idx + vert_in_line] - (int)h);
                slope = dhx > dhy ? dhx : dhy;
            }
            uint32_t jitter = hash2d(vx, vy, seed ^ 0x9E3779B9u) & 3u;
            if (h < -2) {
                tex_map[idx] = 0; // seabed/sand
            } else if (h < 10) {
                tex_map[idx] = (jitter == 0) ? 5 : 0; // shoreline sand
            } else if (slope > 22 || h > 135) {
                tex_map[idx] = (uint8_t)(12 + (jitter % 3)); // rocky slope / mountain
            } else if (h > 85) {
                tex_map[idx] = (uint8_t)(4 + (jitter % 2)); // highland meadow / earth
            } else {
                tex_map[idx] = (uint8_t)(1 + (jitter % 3)); // lush grass
            }
        }
    }

    // WaterDeep & WaterBright grid: (msx+2) x (msy+2), 1 water cell = 32 world pixels
    for (int wy = 0; wy < wly; wy++) {
        int vy = (wy * max_th) / wly;
        if (vy >= max_th) vy = max_th - 1;
        for (int wx = 0; wx < wlx; wx++) {
            int vx = (wx * max_th) / wlx;
            if (vx >= vert_in_line) vx = vert_in_line - 1;
            int16_t h = th_map[vy * vert_in_line + vx];
            int widx = wy * wlx + wx;
            if (h < 0) {
                // In Cossacks SEA2, WaterDeep > 128 means navigable water (128 = shoreline, 200+ = deep sea)
                int depth = 128 + (-h) * 2;
                if (depth > 250) depth = 250;
                water_deep[widx] = (uint8_t)depth;
                water_bright[widx] = (uint8_t)(110 + (depth - 128) / 4);
            } else {
                int near_shore = 120 - h * 3;
                if (near_shore < 0) near_shore = 0;
                water_deep[widx] = (uint8_t)near_shore;
                water_bright[widx] = 120;
            }
        }
    }
}

/*
 * Presets:
 * 0 = land_plains (gentle rolling hills, dry land)
 * 1 = strait_bosphorus (Constantinople / Golden Horn peninsula on west, Bosphorus strait NS, Anatolia on east, Sea of Marmara south)
 * 2 = coastal_bay (land north/west/east, sweeping southern sea bay for amphibious landings)
 * 3 = river_crossing (meandering wide navigable river / strait bisecting the map with 2 shallow fordable crossings)
 * 4 = mountain_pass (high rocky ridges flanking a central strategic valley pass)
 * 5 = islands (central & corner islands surrounded by navigable sea)
 */
FFI_EXPORT void cossacks_generate_terrain(
    int addsh,
    uint32_t seed,
    int preset,
    float roughness,
    int16_t* th_map,
    uint8_t* tex_map,
    uint8_t* water_deep,
    uint8_t* water_bright
) {
    if (addsh < 1) addsh = 1;
    if (addsh > 3) addsh = 3;
    const int max_sector = 128 << addsh;
    const int max_th = max_sector * 2;
    const int vert_in_line = max_th + 1;

    for (int vy = 0; vy < max_th; vy++) {
        float ny = (float)vy / (float)max_th; // 0..1
        for (int vx = 0; vx < vert_in_line; vx++) {
            float nx = (float)vx / (float)max_th; // 0..1
            float n_low = fbm2d(nx * 4.5f, ny * 4.5f, seed, 4);
            float n_detail = fbm2d(nx * 14.0f, ny * 14.0f, seed ^ 0x1234567u, 3);
            float h = 28.0f + (n_low * 38.0f + n_detail * 10.0f) * roughness;

            if (preset == 1) {
                // Bosphorus & Golden Horn (Siege of Constantinople layout):
                // - Bosphorus runs vertically around nx ~ 0.66 + gentle S-curve
                // - Sea of Marmara opens in south-east / south (ny > 0.78, nx > 0.35)
                // - Golden Horn carves west-northwest from Bosphorus at ny ~ 0.42..0.50 into nx ~ 0.36..0.66
                // - Constantinople triangular peninsula lies at nx ~ 0.35..0.63, ny ~ 0.50..0.78!
                float bosph_center = 0.67f + 0.04f * sinf(ny * 6.28318f) + 0.025f * n_low;
                float dist_bosph = fabsf(nx - bosph_center);
                if (dist_bosph < 0.085f) {
                    float t = dist_bosph / 0.085f;
                    h = -65.0f * (1.0f - t * t) + 8.0f * t;
                }
                // Sea of Marmara in south
                if (ny > 0.76f && nx > 0.28f) {
                    float sy = (ny - 0.76f) / 0.24f;
                    float sx = std::min(1.0f, (nx - 0.28f) / 0.14f);
                    float sea_f = sy * sx;
                    if (sea_f > 0.15f) {
                        float sea_h = 20.0f - 95.0f * sea_f;
                        if (sea_h < h) h = sea_h;
                    }
                }
                // Golden Horn inlet separating Galata/Pera (north) from Constantinople (south)
                if (nx > 0.34f && nx < bosph_center + 0.02f) {
                    float horn_y = 0.43f - 0.07f * ((bosph_center - nx) / 0.33f) + 0.015f * n_detail;
                    float horn_half_w = 0.042f * (0.4f + 0.6f * ((nx - 0.34f) / 0.33f));
                    float d_horn = fabsf(ny - horn_y);
                    if (d_horn < horn_half_w) {
                        float t = d_horn / horn_half_w;
                        float horn_h = -48.0f * (1.0f - t * t);
                        if (horn_h < h) h = horn_h;
                    }
                }
                // Flatten Constantinople peninsula & Thracian siege plain slightly so walls & camps sit cleanly
                if (nx > 0.15f && nx < 0.62f && ny > 0.48f && ny < 0.74f && h > 12.0f) {
                    h = 24.0f + (h - 24.0f) * 0.35f;
                }
            } else if (preset == 2) {
                // Coastal Bay (southern sea bay)
                float coast_y = 0.72f + 0.10f * cosf((nx - 0.5f) * 4.5f) + 0.04f * n_low;
                float dy = ny - coast_y;
                if (dy > -0.05f) {
                    h = -70.0f * std::min(1.0f, (dy + 0.05f) * 4.5f) + 8.0f;
                }
            } else if (preset == 3) {
                // River Crossing with 2 shallow tactical fords
                float riv_x = 0.50f + 0.09f * sinf(ny * 5.2f) + 0.03f * n_low;
                float dx = fabsf(nx - riv_x);
                float ford1 = expf(-((ny - 0.30f) * (ny - 0.30f)) / 0.0025f);
                float ford2 = expf(-((ny - 0.70f) * (ny - 0.70f)) / 0.0025f);
                float ford = std::max(ford1, ford2);
                if (dx < 0.065f) {
                    float t = dx / 0.065f;
                    float depth = (-52.0f * (1.0f - ford * 1.18f)) * (1.0f - t * t);
                    h = depth + 6.0f * ford;
                }
            } else if (preset == 4) {
                // Mountain Pass
                float pass_y = 0.50f + 0.12f * sinf(nx * 3.8f) + 0.04f * n_low;
                float d_pass = fabsf(ny - pass_y);
                if (d_pass > 0.14f) {
                    float ridge = std::min(1.0f, (d_pass - 0.14f) / 0.22f);
                    h += ridge * ridge * 135.0f;
                } else {
                    h = 22.0f + n_detail * 6.0f;
                }
            } else if (preset == 5) {
                // Archipelago / Islands
                float d0 = hypotf(nx - 0.50f, ny - 0.50f);
                float d1 = hypotf(nx - 0.22f, ny - 0.24f);
                float d2 = hypotf(nx - 0.78f, ny - 0.24f);
                float d3 = hypotf(nx - 0.24f, ny - 0.78f);
                float d4 = hypotf(nx - 0.76f, ny - 0.76f);
                float island = std::max({
                    0.24f - d0,
                    0.17f - d1,
                    0.17f - d2,
                    0.17f - d3,
                    0.17f - d4
                }) + 0.045f * n_low;
                h = island * 380.0f;
                if (h < -75.0f) h = -75.0f;
                if (h > 65.0f) h = 65.0f + (h - 65.0f) * 0.2f;
            }

            if (h < -90.0f) h = -90.0f;
            if (h > 220.0f) h = 220.0f;
            th_map[vy * vert_in_line + vx] = (int16_t)lrintf(h);
        }
    }

    recompute_tiles_and_water(th_map, tex_map, water_deep, water_bright, addsh, seed);
}

FFI_EXPORT void cossacks_sculpt_elevation(
    int16_t* th_map,
    uint8_t* tex_map,
    uint8_t* water_deep,
    uint8_t* water_bright,
    int addsh,
    int cx_px,
    int cy_px,
    int radius_px,
    int target_height,
    int falloff_px,
    uint32_t seed
) {
    const int max_sector = 128 << addsh;
    const int max_th = max_sector * 2;
    const int vert_in_line = max_th + 1;
    const int map_px = (480 << (addsh - 1)) * 32; // 15360, 30720, 61440

    int total_r = radius_px + (falloff_px > 0 ? falloff_px : 1);
    int vx0 = std::max(0, ((cx_px - total_r) * max_th) / map_px);
    int vx1 = std::min(vert_in_line - 1, ((cx_px + total_r) * max_th) / map_px);
    int vy0 = std::max(0, ((cy_px - total_r) * max_th) / map_px);
    int vy1 = std::min(max_th - 1, ((cy_px + total_r) * max_th) / map_px);

    for (int vy = vy0; vy <= vy1; vy++) {
        int py = (vy * map_px) / max_th;
        for (int vx = vx0; vx <= vx1; vx++) {
            int px = (vx * map_px) / max_th;
            float d = hypotf((float)(px - cx_px), (float)(py - cy_px));
            if (d <= (float)total_r) {
                float w = 1.0f;
                if (d > (float)radius_px && falloff_px > 0) {
                    float t = (d - (float)radius_px) / (float)falloff_px;
                    w = 1.0f - (t * t * (3.0f - 2.0f * t));
                }
                int idx = vy * vert_in_line + vx;
                float cur = (float)th_map[idx];
                th_map[idx] = (int16_t)lrintf(cur + w * ((float)target_height - cur));
            }
        }
    }
    recompute_tiles_and_water(th_map, tex_map, water_deep, water_bright, addsh, seed);
}

// ============================================================================
// 3. Topology Builder (TOP1 & TOPW — exact binary match to TopoGraf.cpp / SaveTopology)
// ============================================================================

#pragma pack(push, 1)
struct PackedStrategyInfo {
    uint16_t BuildInfo;
    uint8_t  NPeasants;
    uint8_t  NShortRange;
    uint8_t  NLongRange;
    uint8_t  NMortir;
    uint8_t  NTowers;
    uint8_t  NPushek;
};

struct PackedAreaDisk {
    int16_t  x;
    int16_t  y;
    uint8_t  Importance;
    uint8_t  NTrees;
    uint8_t  NStones;
    uint16_t NMines;
    uint32_t MinesIdxPtr32;
    uint16_t NLinks;
    uint32_t LinkPtr32;
    uint16_t MaxLink;
    PackedStrategyInfo SINF[8];
};
#pragma pack(pop)

static_assert(sizeof(PackedAreaDisk) == 85, "PackedAreaDisk must be exactly 85 bytes");

struct TempArea {
    int16_t x;
    int16_t y;
    std::vector<uint16_t> links; // pairs: [neighbor_id, dist]
};

FFI_EXPORT uint32_t cossacks_build_topology(
    const int16_t* th_map,
    const uint8_t* water_deep,
    int addsh,
    int is_water,
    uint8_t* out_buf,
    uint32_t out_cap
) {
    const int top_lx = 128 << addsh;
    const int top_ly = 128 << addsh;
    const int max_top = top_lx * top_ly;
    const int max_th = 256 << addsh;
    const int vert_in_line = max_th + 1;
    const int msx = 240 << addsh;
    const int wlx = msx + 2;
    const int mmx = msx >> 1; // usable topology bounds (240, 480, 960)
    const int mmy = msx >> 1;

    std::vector<uint16_t> top_ref(max_top, 0xFFFF);

    // 1. Mark passable cells as 0xFFFE, impassable (steep cliffs or wrong medium) as 0xFFFF
    for (int ty = 1; ty < mmy - 1; ty++) {
        int wy = std::min(wlx - 1, ty * 2);
        int vy = std::min(max_th - 1, (ty * max_th) / top_ly);
        for (int tx = 1; tx < mmx - 1; tx++) {
            int wx = std::min(wlx - 1, tx * 2);
            int vx = std::min(vert_in_line - 2, (tx * max_th) / top_lx);
            bool deep_water = water_deep[wy * wlx + wx] > 128;
            if (is_water) {
                if (deep_water) {
                    top_ref[ty * top_lx + tx] = 0xFFFE;
                }
            } else {
                if (!deep_water) {
                    int idx = vy * vert_in_line + vx;
                    int dhx = abs((int)th_map[idx + 1] - (int)th_map[idx]);
                    int dhy = abs((int)th_map[idx + vert_in_line] - (int)th_map[idx]);
                    if (dhx < 42 && dhy < 42) {
                        top_ref[ty * top_lx + tx] = 0xFFFE;
                    }
                }
            }
        }
    }

    // 2. Seed Voronoi area centers on a regular stride (matching AddArea spacing: 10, 14, 20)
    const int step = (addsh == 1) ? 12 : ((addsh == 2) ? 18 : 28);
    std::vector<TempArea> areas;
    areas.reserve(600);
    std::vector<int> bfs_queue;
    bfs_queue.reserve(max_top);

    for (int ty = step / 2; ty < mmy - 2 && areas.size() < 900; ty += step) {
        for (int tx = step / 2; tx < mmx - 2 && areas.size() < 900; tx += step) {
            // Find nearest open 0xFFFE cell within +/-3
            int best_x = -1, best_y = -1;
            for (int dy = -2; dy <= 2 && best_x == -1; dy++) {
                for (int dx = -2; dx <= 2; dx++) {
                    int cx = tx + dx, cy = ty + dy;
                    if (cx > 0 && cy > 0 && cx < mmx && cy < mmy && top_ref[cy * top_lx + cx] == 0xFFFE) {
                        best_x = cx;
                        best_y = cy;
                        break;
                    }
                }
            }
            if (best_x != -1) {
                uint16_t id = (uint16_t)areas.size();
                areas.push_back({(int16_t)best_x, (int16_t)best_y, {}});
                top_ref[best_y * top_lx + best_x] = id;
                bfs_queue.push_back(best_y * top_lx + best_x);
            }
        }
    }

    // Multi-source BFS flood-fill to assign every 0xFFFE cell to its nearest Area seed
    const int dx8[8] = {-1, 1, 0, 0, -1, 1, -1, 1};
    const int dy8[8] = {0, 0, -1, 1, -1, -1, 1, 1};
    size_t head = 0;
    while (head < bfs_queue.size()) {
        int cur = bfs_queue[head++];
        uint16_t id = top_ref[cur];
        int cx = cur % top_lx;
        int cy = cur / top_lx;
        for (int d = 0; d < 8; d++) {
            int nx = cx + dx8[d];
            int ny = cy + dy8[d];
            if (nx > 0 && ny > 0 && nx < mmx && ny < mmy) {
                int nidx = ny * top_lx + nx;
                if (top_ref[nidx] == 0xFFFE) {
                    top_ref[nidx] = id;
                    bfs_queue.push_back(nidx);
                }
            }
        }
    }

    // Any disconnected tiny pockets still 0xFFFE get their own seed if < 1000 areas, else 0xFFFF
    for (int ty = 1; ty < mmy - 1; ty++) {
        for (int tx = 1; tx < mmx - 1; tx++) {
            int idx = ty * top_lx + tx;
            if (top_ref[idx] == 0xFFFE) {
                if (areas.size() < 1000) {
                    uint16_t id = (uint16_t)areas.size();
                    areas.push_back({(int16_t)tx, (int16_t)ty, {}});
                    top_ref[idx] = id;
                    bfs_queue.clear();
                    bfs_queue.push_back(idx);
                    size_t h2 = 0;
                    while (h2 < bfs_queue.size()) {
                        int c = bfs_queue[h2++];
                        int cx = c % top_lx, cy = c / top_lx;
                        for (int d = 0; d < 8; d++) {
                            int nx = cx + dx8[d], ny = cy + dy8[d];
                            if (nx > 0 && ny > 0 && nx < mmx && ny < mmy) {
                                int ni = ny * top_lx + nx;
                                if (top_ref[ni] == 0xFFFE) {
                                    top_ref[ni] = id;
                                    bfs_queue.push_back(ni);
                                }
                            }
                        }
                    }
                } else {
                    top_ref[idx] = 0xFFFF;
                }
            }
        }
    }

    const int n_areas = (int)areas.size();

    // 3. Build undirected adjacency list between touching Voronoi cells
    auto add_link = [&](uint16_t a, uint16_t b) {
        if (a == b || a >= n_areas || b >= n_areas) return;
        auto& lv = areas[a].links;
        for (size_t k = 0; k < lv.size(); k += 2) {
            if (lv[k] == b) return;
        }
        int dx = (int)areas[a].x - (int)areas[b].x;
        int dy = (int)areas[a].y - (int)areas[b].y;
        uint16_t dist = (uint16_t)std::max(1, (int)lrintf(hypotf((float)dx, (float)dy)));
        lv.push_back(b);
        lv.push_back(dist);
    };

    for (int ty = 1; ty < mmy - 1; ty++) {
        for (int tx = 1; tx < mmx - 1; tx++) {
            int idx = ty * top_lx + tx;
            uint16_t z = top_ref[idx];
            if (z < 0xFFFE) {
                uint16_t zr = top_ref[idx + 1];
                uint16_t zd = top_ref[idx + top_lx];
                if (zr < 0xFFFE && zr != z) { add_link(z, zr); add_link(zr, z); }
                if (zd < 0xFFFE && zd != z) { add_link(z, zd); add_link(zd, z); }
            }
        }
    }

    // 4. Compute MotionLinks & LinksDist via multi-source Dijkstra per area (exact optimal next-hop)
    std::vector<uint16_t> motion_links((size_t)n_areas * n_areas, 0xFFFF);
    std::vector<uint16_t> links_dist((size_t)n_areas * n_areas, 0xFFFF);

    if (n_areas > 0) {
        // Initialize direct neighbors and run relaxation (exact CreateLinkInfo semantics, converged!)
        for (int i = 0; i < n_areas; i++) {
            const auto& lv = areas[i].links;
            for (size_t k = 0; k < lv.size(); k += 2) {
                uint16_t nb = lv[k];
                uint16_t d = lv[k + 1];
                size_t ofs = (size_t)i * n_areas + nb;
                motion_links[ofs] = nb;
                links_dist[ofs] = d;
            }
        }
        for (int iter = 0; iter < 12; iter++) {
            int changes = 0;
            for (int i = 0; i < n_areas; i++) {
                const auto& lv = areas[i].links;
                if (lv.empty()) continue;
                size_t row_i = (size_t)i * n_areas;
                for (size_t k = 0; k < lv.size(); k += 2) {
                    uint16_t n2 = lv[k];
                    uint16_t adds = lv[k + 1];
                    size_t row_n2 = (size_t)n2 * n_areas;
                    for (int j = 0; j < n_areas; j++) {
                        if (i == j || n2 == j) continue;
                        uint16_t dst = links_dist[row_n2 + j];
                        if (dst != 0xFFFF) {
                            uint32_t cand = (uint32_t)dst + (uint32_t)adds;
                            if (cand < links_dist[row_i + j]) {
                                links_dist[row_i + j] = (uint16_t)std::min<uint32_t>(cand, 0xFFFE);
                                motion_links[row_i + j] = n2;
                                changes++;
                            }
                        }
                    }
                }
            }
            if (!changes) break;
        }
    }

    // 5. Compute serialized payload size
    uint32_t total_link_bytes = 0;
    for (int i = 0; i < n_areas; i++) {
        total_link_bytes += (uint32_t)(areas[i].links.size() * sizeof(uint16_t));
    }
    uint32_t payload_size = 4u
        + (uint32_t)n_areas * 85u
        + total_link_bytes
        + (uint32_t)(n_areas * n_areas * 2) * 2u
        + (uint32_t)(max_top * 2);

    if (!out_buf || out_cap < payload_size) {
        return payload_size; // Caller can query required size by passing out_cap=0
    }

    uint8_t* p = out_buf;
    int32_t na32 = n_areas;
    memcpy(p, &na32, 4); p += 4;

    for (int i = 0; i < n_areas; i++) {
        PackedAreaDisk disk;
        memset(&disk, 0, sizeof(disk));
        disk.x = areas[i].x;
        disk.y = areas[i].y;
        uint16_t nlinks = (uint16_t)(areas[i].links.size() / 2);
        disk.NLinks = nlinks;
        disk.MaxLink = nlinks; // Critical: LoadTopology1 allocates new word[MaxLink << 1]!
        memcpy(p, &disk, 85); p += 85;
        if (nlinks > 0) {
            uint32_t lb = (uint32_t)nlinks * 4u;
            memcpy(p, areas[i].links.data(), lb);
            p += lb;
        }
    }

    uint32_t mat_bytes = (uint32_t)n_areas * (uint32_t)n_areas * 2u;
    if (mat_bytes > 0) {
        memcpy(p, motion_links.data(), mat_bytes); p += mat_bytes;
        memcpy(p, links_dist.data(), mat_bytes);   p += mat_bytes;
    }
    memcpy(p, top_ref.data(), (uint32_t)max_top * 2u);

    return payload_size;
}

// ============================================================================
// 4. Palette Quantizer (with Floyd-Steinberg dithering) & RLC Sprite Encoder
// ============================================================================

static inline uint8_t nearest_palette_index(
    int r, int g, int b,
    const uint8_t* pal768,
    int start_idx = 1
) {
    int best_idx = start_idx;
    int best_dist = 0x7FFFFFFF;
    for (int i = start_idx; i < 256; i++) {
        int dr = r - (int)pal768[i * 3 + 0];
        int dg = g - (int)pal768[i * 3 + 1];
        int db = b - (int)pal768[i * 3 + 2];
        // Perceptual RGB weights (2, 4, 3)
        int dist = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
        if (dist < best_dist) {
            best_dist = dist;
            best_idx = i;
            if (dist == 0) break;
        }
    }
    return (uint8_t)best_idx;
}

static void quantize_rgba_to_indices(
    const uint8_t* rgba,
    uint32_t w,
    uint32_t h,
    const uint8_t* pal768,
    int dither,
    uint8_t* out_indices,
    uint8_t* out_opaque
) {
    // Build a 32x32x32 15-bit RGB LUT for instant nearest-color lookup!
    uint8_t lut[32 * 32 * 32];
    for (int r5 = 0; r5 < 32; r5++) {
        int r = (r5 << 3) | (r5 >> 2);
        for (int g5 = 0; g5 < 32; g5++) {
            int g = (g5 << 3) | (g5 >> 2);
            for (int b5 = 0; b5 < 32; b5++) {
                int b = (b5 << 3) | (b5 >> 2);
                lut[(r5 << 10) | (g5 << 5) | b5] = nearest_palette_index(r, g, b, pal768, 1);
            }
        }
    }

    std::vector<float> err_r, err_g, err_b;
    if (dither) {
        err_r.assign((size_t)w * h, 0.0f);
        err_g.assign((size_t)w * h, 0.0f);
        err_b.assign((size_t)w * h, 0.0f);
    }

    for (uint32_t y = 0; y < h; y++) {
        for (uint32_t x = 0; x < w; x++) {
            size_t i = (size_t)y * w + x;
            uint8_t a = rgba[i * 4 + 3];
            if (a < 128) {
                out_indices[i] = 0;
                if (out_opaque) out_opaque[i] = 0;
                continue;
            }
            if (out_opaque) out_opaque[i] = 1;

            int r = (int)rgba[i * 4 + 0];
            int g = (int)rgba[i * 4 + 1];
            int b = (int)rgba[i * 4 + 2];
            if (dither) {
                r = std::clamp((int)lrintf((float)r + err_r[i]), 0, 255);
                g = std::clamp((int)lrintf((float)g + err_g[i]), 0, 255);
                b = std::clamp((int)lrintf((float)b + err_b[i]), 0, 255);
            }

            uint8_t idx = lut[((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3)];
            out_indices[i] = idx;

            if (dither) {
                float er = (float)(r - (int)pal768[idx * 3 + 0]);
                float eg = (float)(g - (int)pal768[idx * 3 + 1]);
                float eb = (float)(b - (int)pal768[idx * 3 + 2]);
                auto spread = [&](uint32_t nx, uint32_t ny, float wgt) {
                    if (nx < w && ny < h) {
                        size_t ni = (size_t)ny * w + nx;
                        err_r[ni] += er * wgt;
                        err_g[ni] += eg * wgt;
                        err_b[ni] += eb * wgt;
                    }
                };
                spread(x + 1, y,     7.0f / 16.0f);
                if (x > 0) spread(x - 1, y + 1, 3.0f / 16.0f);
                spread(x,     y + 1, 5.0f / 16.0f);
                spread(x + 1, y + 1, 1.0f / 16.0f);
            }
        }
    }
}

FFI_EXPORT void cossacks_quantize_preview_292x190(
    const uint8_t* rgba_292x190,
    const uint8_t* palette_768,
    uint8_t* out_55480
) {
    quantize_rgba_to_indices(rgba_292x190, 292, 190, palette_768, 1, out_55480, nullptr);
}

FFI_EXPORT uint32_t cossacks_encode_rlc(
    const uint8_t* rgba_concat,
    const uint32_t* widths,
    const uint32_t* heights,
    uint32_t frame_count,
    const uint8_t* palette_768,
    int dither,
    uint8_t* out_buf,
    uint32_t out_cap
) {
    std::vector<uint8_t> encoded;
    encoded.reserve(65536);

    // Header: 4B magic ('RLC1'), 4B frame_count, frame_count * 4B offsets
    const uint32_t header_size = 8u + frame_count * 4u;
    encoded.resize(header_size, 0);
    const char sign[4] = {'R', 'L', 'C', '1'};
    memcpy(encoded.data(), sign, 4);
    memcpy(encoded.data() + 4, &frame_count, 4);

    size_t rgba_offset = 0;
    for (uint32_t f = 0; f < frame_count; f++) {
        uint32_t w = widths[f];
        uint32_t h = heights[f];
        uint32_t frame_pos = (uint32_t)encoded.size();
        memcpy(encoded.data() + 8 + f * 4, &frame_pos, 4);

        uint16_t sx = (uint16_t)w;
        uint16_t sy = (uint16_t)h;
        encoded.push_back((uint8_t)(sx & 0xFF));
        encoded.push_back((uint8_t)(sx >> 8));
        encoded.push_back((uint8_t)(sy & 0xFF));
        encoded.push_back((uint8_t)(sy >> 8));

        std::vector<uint8_t> indices((size_t)w * h);
        std::vector<uint8_t> opaque((size_t)w * h);
        quantize_rgba_to_indices(rgba_concat + rgba_offset, w, h, palette_768, dither, indices.data(), opaque.data());
        rgba_offset += (size_t)w * h * 4u;

        // Encode each scanline as RLC segments: [segCount] ([skipX][runLen][pixels...])*
        for (uint32_t y = 0; y < h; y++) {
            size_t seg_count_pos = encoded.size();
            encoded.push_back(0);
            uint8_t seg_count = 0;
            uint32_t x = 0;
            const uint8_t* row_idx = indices.data() + (size_t)y * w;
            const uint8_t* row_op  = opaque.data()  + (size_t)y * w;

            while (x < w && seg_count < 255) {
                uint32_t skip = 0;
                while (x < w && !row_op[x] && skip < 255) {
                    skip++;
                    x++;
                }
                if (x >= w) break;
                if (!row_op[x] && skip == 255) {
                    // Long transparent gap > 255px: emit a 0-length run to advance cursor by 255!
                    encoded.push_back(255);
                    encoded.push_back(0);
                    seg_count++;
                    continue;
                }
                uint32_t run_start = x;
                uint32_t run_len = 0;
                while (x < w && row_op[x] && run_len < 255) {
                    x++;
                    run_len++;
                }
                encoded.push_back((uint8_t)skip);
                encoded.push_back((uint8_t)run_len);
                encoded.insert(encoded.end(), row_idx + run_start, row_idx + run_start + run_len);
                seg_count++;
            }
            encoded[seg_count_pos] = seg_count;
        }
    }

    uint32_t total = (uint32_t)encoded.size();
    if (out_buf && out_cap >= total) {
        memcpy(out_buf, encoded.data(), total);
    }
    return total;
}

// ============================================================================
// 5. Top-Down Tactical Map Preview Renderer (RGBA)
// ============================================================================

#pragma pack(push, 1)
struct PreviewSprite {
    int32_t x;
    int32_t y;
    uint8_t kind; // 0=tree, 1=stone, 2=mine
};

struct PreviewUnit {
    int32_t px;
    int32_t py;
    uint8_t nation; // 0..7
    uint8_t is_building;
};

struct PreviewWallCell {
    int16_t wx;
    int16_t wy;
    uint8_t nation;
    uint8_t wtype;
};

struct PreviewZone {
    int32_t x;
    int32_t y;
    int32_t r;
};
#pragma pack(pop)

static const uint8_t PLAYER_COLORS[8][3] = {
    {225,  45,  45}, // 0 Red
    { 55, 115, 240}, // 1 Blue
    { 40, 200, 185}, // 2 Turquoise
    {170,  70, 220}, // 3 Purple
    {240, 145,  35}, // 4 Orange
    { 45,  45,  50}, // 5 Black
    {240, 240, 245}, // 6 White
    {195, 170,  85}  // 7 Yellow/Brown
};

static inline void blend_pixel(uint8_t* rgba, int w, int h, int x, int y, uint8_t r, uint8_t g, uint8_t b, uint8_t a) {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    uint8_t* p = rgba + ((size_t)y * w + x) * 4;
    if (a == 255) {
        p[0] = r; p[1] = g; p[2] = b; p[3] = 255;
    } else {
        uint32_t ia = 255u - a;
        p[0] = (uint8_t)((r * a + p[0] * ia) / 255u);
        p[1] = (uint8_t)((g * a + p[1] * ia) / 255u);
        p[2] = (uint8_t)((b * a + p[2] * ia) / 255u);
        p[3] = 255;
    }
}

FFI_EXPORT void cossacks_render_map_rgba(
    const int16_t* th_map,
    const uint8_t* water_deep,
    int addsh,
    const PreviewSprite* sprites, uint32_t n_sprites,
    const PreviewWallCell* walls, uint32_t n_walls,
    const PreviewUnit* units,     uint32_t n_units,
    const PreviewZone* zones,     uint32_t n_zones,
    int out_w,
    int out_h,
    uint8_t* out_rgba
) {
    const int max_th = 256 << addsh;
    const int vert_in_line = max_th + 1;
    const int msx = 240 << addsh;
    const int wlx = msx + 2;
    const int map_px = (480 << (addsh - 1)) * 32;

    // 1. Hill-shaded terrain & water
    for (int py = 0; py < out_h; py++) {
        int vy = (py * max_th) / out_h;
        int wy = (py * wlx) / out_h;
        if (vy >= max_th) vy = max_th - 1;
        if (wy >= wlx) wy = wlx - 1;
        for (int px = 0; px < out_w; px++) {
            int vx = (px * max_th) / out_w;
            int wx = (px * wlx) / out_w;
            if (vx >= vert_in_line) vx = vert_in_line - 1;
            if (wx >= wlx) wx = wlx - 1;

            int idx = vy * vert_in_line + vx;
            int16_t h = th_map[idx];
            uint8_t wd = water_deep[wy * wlx + wx];

            float r, g, b;
            if (wd > 128 || h < 0) {
                float depth_t = std::clamp((float)(wd > 128 ? (wd - 128) : (-h * 2)) / 110.0f, 0.0f, 1.0f);
                r = 38.0f * (1.0f - depth_t) + 12.0f * depth_t;
                g = 115.0f * (1.0f - depth_t) + 46.0f * depth_t;
                b = 158.0f * (1.0f - depth_t) + 98.0f * depth_t;
            } else {
                int16_t hx = (vx + 1 < vert_in_line) ? th_map[idx + 1] : h;
                int16_t hy = (vy + 1 < max_th) ? th_map[idx + vert_in_line] : h;
                float shade = 1.0f + ((float)(h - hx) * 0.012f + (float)(h - hy) * 0.012f);
                shade = std::clamp(shade, 0.62f, 1.38f);

                if (h < 8) {
                    r = 194.0f; g = 178.0f; b = 128.0f; // beach sand
                } else if (h < 85) {
                    float t = (float)(h - 8) / 77.0f;
                    r = 76.0f + 38.0f * t;
                    g = 128.0f - 10.0f * t;
                    b = 56.0f + 12.0f * t;
                } else if (h < 145) {
                    float t = (float)(h - 85) / 60.0f;
                    r = 114.0f + 28.0f * t;
                    g = 118.0f - 8.0f * t;
                    b = 68.0f + 32.0f * t;
                } else {
                    r = 148.0f; g = 144.0f; b = 138.0f; // rocky peak
                }
                r *= shade; g *= shade; b *= shade;
            }

            uint8_t* dst = out_rgba + ((size_t)py * out_w + px) * 4;
            dst[0] = (uint8_t)std::clamp((int)lrintf(r), 0, 255);
            dst[1] = (uint8_t)std::clamp((int)lrintf(g), 0, 255);
            dst[2] = (uint8_t)std::clamp((int)lrintf(b), 0, 255);
            dst[3] = 255;
        }
    }

    // 2. Trees, Stones & Mines
    for (uint32_t i = 0; i < n_sprites; i++) {
        int sx = (int)((int64_t)sprites[i].x * out_w / map_px);
        int sy = (int)((int64_t)sprites[i].y * out_h / map_px);
        if (sprites[i].kind == 0) {
            for (int dy = -1; dy <= 1; dy++)
                for (int dx = -1; dx <= 1; dx++)
                    blend_pixel(out_rgba, out_w, out_h, sx + dx, sy + dy, 32, 78, 28, 210);
        } else if (sprites[i].kind == 1) {
            for (int dy = -1; dy <= 1; dy++)
                for (int dx = -1; dx <= 1; dx++)
                    blend_pixel(out_rgba, out_w, out_h, sx + dx, sy + dy, 155, 155, 160, 235);
        } else {
            for (int dy = -3; dy <= 3; dy++)
                for (int dx = -3; dx <= 3; dx++)
                    if (dx * dx + dy * dy <= 10)
                        blend_pixel(out_rgba, out_w, out_h, sx + dx, sy + dy, 245, 205, 45, 255);
        }
    }

    // 3. Walls (each wall cell is 64 world px)
    for (uint32_t i = 0; i < n_walls; i++) {
        int wx_px = (int)walls[i].wx * 64 + 32;
        int wy_px = (int)walls[i].wy * 64 + 32;
        int sx = (int)((int64_t)wx_px * out_w / map_px);
        int sy = (int)((int64_t)wy_px * out_h / map_px);
        uint8_t r = walls[i].wtype == 3 ? 220 : 145;
        uint8_t g = walls[i].wtype == 3 ? 215 : 105;
        uint8_t b = walls[i].wtype == 3 ? 205 :  60;
        for (int dy = -2; dy <= 2; dy++)
            for (int dx = -2; dx <= 2; dx++)
                blend_pixel(out_rgba, out_w, out_h, sx + dx, sy + dy, r, g, b, 255);
    }

    // 4. Units & Buildings
    for (uint32_t i = 0; i < n_units; i++) {
        int sx = (int)((int64_t)units[i].px * out_w / map_px);
        int sy = (int)((int64_t)units[i].py * out_h / map_px);
        uint8_t nat = units[i].nation & 7;
        const uint8_t* col = PLAYER_COLORS[nat];
        int rad = units[i].is_building ? 4 : 2;
        for (int dy = -rad; dy <= rad; dy++) {
            for (int dx = -rad; dx <= rad; dx++) {
                if (units[i].is_building && (abs(dx) == rad || abs(dy) == rad)) {
                    blend_pixel(out_rgba, out_w, out_h, sx + dx, sy + dy, 15, 15, 15, 255);
                } else {
                    blend_pixel(out_rgba, out_w, out_h, sx + dx, sy + dy, col[0], col[1], col[2], 255);
                }
            }
        }
    }

    // 5. ActiveZones (gold tactical rings)
    for (uint32_t i = 0; i < n_zones; i++) {
        int cx = (int)((int64_t)zones[i].x * out_w / map_px);
        int cy = (int)((int64_t)zones[i].y * out_h / map_px);
        int cr = std::max(4, (int)((int64_t)zones[i].r * out_w / map_px));
        int steps = std::max(64, cr * 8);
        for (int s = 0; s < steps; s++) {
            float ang = (6.2831853f * (float)s) / (float)steps;
            int rx = cx + (int)lrintf(cosf(ang) * (float)cr);
            int ry = cy + (int)lrintf(sinf(ang) * (float)cr);
            blend_pixel(out_rgba, out_w, out_h, rx, ry, 255, 235, 80, 220);
        }
        for (int d = -2; d <= 2; d++) {
            blend_pixel(out_rgba, out_w, out_h, cx + d, cy, 255, 235, 80, 255);
            blend_pixel(out_rgba, out_w, out_h, cx, cy + d, 255, 235, 80, 255);
        }
    }
}
