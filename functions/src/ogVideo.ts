// ─── Workout share-link OG video ─────────────────────────────────────────────
// Generates a 5-second looping mp4 preview: uses the v5 static OG image as the
// background (logo, group labels, badges all preserved) and overlays animated
// movement clips at the exact tile positions. The result looks like the static
// preview but with animated tiles where the still thumbnails were.
// Uploaded to og-images/{shareId}-v2.mp4, URL written to shareTokens/{shareId}.
// ─────────────────────────────────────────────────────────────────────────────

import * as admin from 'firebase-admin';
import { allowsWorkoutLinkPreview } from './workoutPreviewPrivacy';
import * as fs from 'fs';
import * as https from 'https';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { collectOgGroups } from './ogImage';

const execFileAsync = promisify(execFile);
// eslint-disable-next-line @typescript-eslint/no-var-requires
const ffmpegBin: string = require('ffmpeg-static');

// Bump alongside layout changes — stored ogVideoUrl values from older versions
// are treated as stale and suppressed/regenerated.
export const OG_VIDEO_VERSION = 'v2';

// Canvas constants must match ogImage.ts exactly.
const CANVAS_W = 1290;
const CANVAS_H = 2796;
const MARGIN_X = 60;
const CONTENT_W = CANVAS_W - MARGIN_X * 2;
const GRID_TOP = 300;
const GRID_BOTTOM = CANVAS_H - 60;
const TILE_GAP = 16;
const GROUP_LABEL_H = 140;
const TILE_H_PER_W = 1.25;
const MAX_TILE_H = 700;
const CLIP_DURATION = 5;
const MAX_TILES = 16;

const SPECIAL_BLOCK_TYPES = new Set([
  'Intro', 'Outro', 'Demo', 'Transition', 'Water Break', 'Grab Equipment', 'Follow-Along Video',
]);

interface TilePos { x: number; y: number; w: number; h: number }
interface Layout { cols: number; tileW: number; tileH: number; rowsPerGroup: number[]; tilePositions: TilePos[] }

function computeLayout(groups: Array<{ tiles: any[] }>): Layout {
  const availH = GRID_BOTTOM - GRID_TOP;
  let best = { cols: 3, tileW: 0, tileH: 0, rowsPerGroup: groups.map(() => 0) };
  for (const cols of [2, 3, 4]) {
    const rowsPerGroup = groups.map((g) => Math.ceil(g.tiles.length / cols));
    const totalRows = rowsPerGroup.reduce((a, b) => a + b, 0);
    if (totalRows === 0) continue;
    const fixedH = groups.length * GROUP_LABEL_H + totalRows * TILE_GAP;
    const maxTileW = Math.floor((CONTENT_W - (cols - 1) * TILE_GAP) / cols);
    let tileH = Math.min(
      Math.floor((availH - fixedH) / totalRows),
      Math.floor(maxTileW * TILE_H_PER_W),
      MAX_TILE_H,
    );
    tileH = Math.max(120, tileH);
    const tileW = Math.round(tileH / TILE_H_PER_W);
    if (tileW > best.tileW) best = { cols, tileW, tileH, rowsPerGroup };
  }

  const { cols, tileW, tileH, rowsPerGroup } = best;
  const totalRows = rowsPerGroup.reduce((a, b) => a + b, 0);
  const gridW = cols * (tileW + TILE_GAP) - TILE_GAP;
  const startX = Math.max(MARGIN_X, Math.round((CANVAS_W - gridW) / 2));
  const usedH = groups.length * GROUP_LABEL_H + totalRows * TILE_GAP + totalRows * tileH;
  let gridTop = GRID_TOP + Math.max(0, Math.floor((availH - usedH) / 2));

  const tilePositions: TilePos[] = [];
  for (let gi = 0; gi < groups.length; gi++) {
    gridTop += GROUP_LABEL_H; // skip badge/label row
    const tiles = groups[gi].tiles;
    for (let ti = 0; ti < tiles.length; ti++) {
      const col = ti % cols;
      const row = Math.floor(ti / cols);
      tilePositions.push({
        x: startX + col * (tileW + TILE_GAP),
        y: gridTop + row * (tileH + TILE_GAP),
        w: tileW,
        h: tileH,
      });
    }
    gridTop += rowsPerGroup[gi] * (tileH + TILE_GAP);
  }

  return { cols, tileW, tileH, rowsPerGroup, tilePositions };
}

function download(url: string, dest: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const file = fs.createWriteStream(dest);
    const mod = url.startsWith('https') ? https : http;
    mod.get(url, (res) => {
      if (res.statusCode && res.statusCode >= 400) {
        reject(new Error(`HTTP ${res.statusCode}`)); return;
      }
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve()));
    }).on('error', (e) => { try { fs.unlinkSync(dest); } catch { /* ok */ } reject(e); });
  });
}

type TileType = 'video' | 'gif' | 'image';
interface TileInput { filePath: string; type: TileType }

async function fetchTile(mv: any, idx: number, tmpDir: string): Promise<TileInput | null> {
  const videoUrl: string | null = mv?.videoUrl || null;
  const gifUrl: string | null = mv?.gifUrl || null;
  const imgUrl: string | null = mv?.thumbnailUrl || mv?.posterUrl || null;

  if (videoUrl) {
    const dest = path.join(tmpDir, `t${idx}.mp4`);
    try { await download(videoUrl, dest); return { filePath: dest, type: 'video' }; } catch { /* fall */ }
  }
  if (gifUrl) {
    const dest = path.join(tmpDir, `t${idx}.gif`);
    try { await download(gifUrl, dest); return { filePath: dest, type: 'gif' }; } catch { /* fall */ }
  }
  if (imgUrl) {
    const ext = (imgUrl.split('?')[0].split('.').pop() || 'jpg').toLowerCase();
    const dest = path.join(tmpDir, `t${idx}.${ext}`);
    try {
      await download(imgUrl, dest);
      return { filePath: dest, type: ext === 'gif' ? 'gif' : 'image' };
    } catch { /* skip */ }
  }
  return null;
}

export async function generateWorkoutOgVideo(
  shareId: string,
  workout: Record<string, any>,
): Promise<string | null> {
  const { groups } = collectOgGroups(workout);
  if (groups.length === 0) return null;

  // Re-walk blocks to collect raw movement objects (need videoUrl/gifUrl/thumbnailUrl)
  const blocks: any[] = Array.isArray(workout.blocks) ? workout.blocks : [];
  const rawMovements: any[] = [];
  for (const block of blocks) {
    if (SPECIAL_BLOCK_TYPES.has(block?.type || '')) continue;
    const mvs = (Array.isArray(block.movements) ? block.movements : [])
      .filter(allowsWorkoutLinkPreview);
    rawMovements.push(...mvs);
  }
  const tileMvs = rawMovements.slice(0, MAX_TILES);
  if (tileMvs.length === 0) return null;

  // Get the layout — tile positions match the v5 static image exactly.
  const layout = computeLayout(groups);
  const positions = layout.tilePositions.slice(0, tileMvs.length);

  // Fetch the v5 static image to use as background.
  const db = admin.firestore();
  const tokenSnap = await db.collection('shareTokens').doc(shareId).get();
  const bgUrl: string | null = tokenSnap.exists ? tokenSnap.data()?.ogImageUrl || null : null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `ogv-${shareId.slice(0, 8)}-`));
  try {
    // Download background image
    let bgPath: string | null = null;
    if (bgUrl) {
      const dest = path.join(tmpDir, 'bg.jpg');
      try { await download(bgUrl, dest); bgPath = dest; } catch { /* no bg, use dark fill */ }
    }

    // Download movement tile inputs
    const tiles = (await Promise.all(tileMvs.map((mv, i) => fetchTile(mv, i, tmpDir))))
      .filter((t): t is TileInput => t !== null)
      .slice(0, positions.length);

    if (tiles.length === 0) return null;

    // Build ffmpeg args
    const args: string[] = ['-y'];

    // Input 0: background (static image looped for CLIP_DURATION)
    if (bgPath) {
      args.push('-loop', '1', '-framerate', '24', '-t', String(CLIP_DURATION), '-i', bgPath);
    } else {
      // No background image — generate a plain dark canvas
      args.push('-f', 'lavfi', '-i', `color=c=0x0F1117:s=${CANVAS_W}x${CANVAS_H}:r=24:d=${CLIP_DURATION}`);
    }

    // Inputs 1..N: movement clips
    for (const tile of tiles) {
      if (tile.type === 'image') {
        args.push('-loop', '1', '-framerate', '24', '-t', String(CLIP_DURATION), '-i', tile.filePath);
      } else if (tile.type === 'gif') {
        args.push('-stream_loop', '-1', '-t', String(CLIP_DURATION), '-i', tile.filePath);
      } else {
        args.push('-ss', '0', '-t', String(CLIP_DURATION), '-i', tile.filePath);
      }
    }

    // Build filter_complex:
    // - Scale background to CANVAS_W x CANVAS_H
    // - Convert each tile to yuv420p and scale to exact tile dims
    // - Chain overlays at computed positions
    const filterParts: string[] = [];

    // Scale background to canvas; force yuv420p (GIF inputs are bgra)
    filterParts.push(`[0:v]format=yuv420p,scale=${CANVAS_W}:${CANVAS_H},setpts=PTS-STARTPTS,fps=24[bg0]`);

    // Chain overlays: bg0 → overlay tile 1 → overlay tile 2 → ...
    for (let i = 0; i < tiles.length; i++) {
      const pos = positions[i];
      const scaleLabel = `[s${i}]`;
      // format=yuv420p first — GIFs are bgra; scale to exact tile dims
      filterParts.push(
        `[${i + 1}:v]format=yuv420p,scale=${pos.w}:${pos.h},setpts=PTS-STARTPTS,fps=24${scaleLabel}`
      );
      const prevLabel = i === 0 ? '[bg0]' : `[v${i - 1}]`;
      filterParts.push(`${prevLabel}${scaleLabel}overlay=${pos.x}:${pos.y}:shortest=1[v${i}]`);
    }

    const finalLabel = tiles.length > 0 ? `[v${tiles.length - 1}]` : '[bg0]';

    const outPath = path.join(tmpDir, 'out.mp4');
    args.push(
      '-filter_complex', filterParts.join(';'),
      '-map', finalLabel,
      '-t', String(CLIP_DURATION),
      '-c:v', 'libx264',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      '-an',
      outPath,
    );

    await execFileAsync(ffmpegBin, args, { timeout: 300_000 });

    // Upload to Storage
    const bucket = admin.storage().bucket();
    const storageDest = `og-images/${shareId}-${OG_VIDEO_VERSION}.mp4`;
    await bucket.upload(outPath, {
      destination: storageDest,
      metadata: { contentType: 'video/mp4', cacheControl: 'public, max-age=31536000' },
    });
    const [url] = await bucket.file(storageDest).getSignedUrl({ action: 'read', expires: '2035-01-01' });

    await db.collection('shareTokens').doc(shareId).update({ ogVideoUrl: url });
    return url;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
}
