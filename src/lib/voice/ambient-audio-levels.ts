import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Primary ambient presets served at `/audio/ambient/<id>.wav`. */
export const AMBIENT_AUDIO_PRESET_IDS = [
  'office',
  'salon',
  'barber',
  'coffee-shop',
  'restaurant',
  'diner',
] as const;

export type AmbientAudioPresetId = (typeof AMBIENT_AUDIO_PRESET_IDS)[number];

/**
 * Regression ceilings (STYL-452). Louder than office/coffee-shop pre-fix (~-40 dBFS RMS, ~-13 dBFS peak)
 * must fail CI. Salon (~-52 dBFS RMS) is the loud-preset reference.
 */
export const AMBIENT_AUDIO_MAX_MEAN_DBFS = -46;
export const AMBIENT_AUDIO_MAX_PEAK_DBFS = -18;

export type AmbientAudioLevels = {
  meanDbfs: number;
  peakDbfs: number;
};

export function ambientAudioWavPath(
  presetId: AmbientAudioPresetId,
  publicDir = join(process.cwd(), 'public'),
): string {
  return join(publicDir, 'audio', 'ambient', `${presetId}.wav`);
}

export function measureAmbientWavLevels(filePath: string): AmbientAudioLevels {
  const { stderr, status, error } = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-loglevel', 'info', '-i', filePath, '-af', 'volumedetect', '-f', 'null', '-'],
    { encoding: 'utf8' },
  );
  if (error || status !== 0) {
    throw new Error(
      `ffmpeg volumedetect failed for ${filePath}: ${error?.message ?? stderr}`,
    );
  }
  const meanMatch = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  const peakMatch = stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  if (!meanMatch || !peakMatch) {
    throw new Error(`Could not parse volumedetect output for ${filePath}`);
  }
  return {
    meanDbfs: Number(meanMatch[1]),
    peakDbfs: Number(peakMatch[1]),
  };
}

export function sha256File(filePath: string): string {
  const data = readFileSync(filePath);
  return createHash('sha256').update(data).digest('hex');
}

export function assertAmbientLevelsWithinCeiling(
  levels: AmbientAudioLevels,
  presetId: string,
): void {
  if (levels.meanDbfs > AMBIENT_AUDIO_MAX_MEAN_DBFS) {
    throw new Error(
      `${presetId}: mean ${levels.meanDbfs} dBFS exceeds ceiling ${AMBIENT_AUDIO_MAX_MEAN_DBFS} dBFS`,
    );
  }
  if (levels.peakDbfs > AMBIENT_AUDIO_MAX_PEAK_DBFS) {
    throw new Error(
      `${presetId}: peak ${levels.peakDbfs} dBFS exceeds ceiling ${AMBIENT_AUDIO_MAX_PEAK_DBFS} dBFS`,
    );
  }
}