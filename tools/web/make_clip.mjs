// Write web/original.mp4: the clip in reference/ for the story page. It has each
// of the 270 drawings once instead of twice, in order and with a key frame every
// second, so that web/footage.js can start anywhere. Needs ffmpeg.
//
//   npm run clip
//
// web/index.html has the file's size, for the loading percentage: update it there.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = path.join(root, 'web', 'original.mp4');
execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(root, 'reference', 'teaser-waveform.mp4'), '-an',
  '-vf', 'select=not(mod(n\\,2)),setpts=N/(30000/1001)/TB', '-r', '30000/1001',
  '-c:v', 'libx264', '-preset', 'veryslow', '-tune', 'film', '-crf', '17', '-profile:v', 'high', '-pix_fmt', 'yuv420p',
  '-bf', '0', '-refs', '1', '-g', '30', '-keyint_min', '30', '-sc_threshold', '0',
  '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
  '-map_metadata', '-1', '-movflags', '+faststart', out], { stdio: 'inherit' });
console.log(`web/original.mp4: ${(fs.statSync(out).size / 1e6).toFixed(1)} MB`);
