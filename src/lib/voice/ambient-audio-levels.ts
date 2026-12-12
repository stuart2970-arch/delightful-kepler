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

const PCM_FULL_SCALE = 32768;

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

function readAscii(buf: Buffer, offset: number, length: number): string {
  return buf.toString('ascii', offset, offset + length);
}

/** Locate the `data` chunk in a PCM WAV (pcm_s16le as produced for Vapi). */
function pcmDataSlice(wav: Buffer): Buffer {
  if (wav.length < 44 || readAscii(wav, 0, 4) !== 'RIFF' || readAscii(wav, 8, 4) !== 'WAVE') {
    throw new Error('Not a RIFF/WAVE file');
  }

  let offset = 12;
  while (offset + 8 <= wav.length) {
    const chunkId = readAscii(wav, offset, 4);
    const chunkSize = wav.readUInt32LE(offset + 4);
    const chunkDataStart = offset + 8;
    if (chunkId === 'fmt ') {
      const audioFormat = wav.readUInt16LE(chunkDataStart);
      const bitsPerSample = wav.readUInt16LE(chunkDataStart + 14);
      if (audioFormat !== 1) {
        throw new Error(`Unsupported WAV format ${audioFormat} (expected PCM)`);
      }
      if (bitsPerSample !== 16) {
        throw new Error(`Unsupported bits per sample ${bitsPerSample} (expected 16)`);
      }
    }
    if (chunkId === 'data') {
      return wav.subarray(chunkDataStart, chunkDataStart + chunkSize);
    }
    offset = chunkDataStart + chunkSize + (chunkSize % 2);
  }
  throw new Error('WAV data chunk not found');
}

function linearToDbfs(amplitude: number): number {
  if (amplitude <= 0) {
    return Number.NEGATIVE_INFINITY;
  }
  return 20 * Math.log10(amplitude / PCM_FULL_SCALE);
}

/** RMS mean level and peak for interleaved pcm_s16le (matches ffmpeg volumedetect closely). */
export function measureAmbientWavLevels(filePath: string): AmbientAudioLevels {
  const wav = readFileSync(filePath);
  const pcm = pcmDataSlice(wav);
  if (pcm.length < 2) {
    throw new Error(`PCM data too short in ${filePath}`);
  }

  let sumSquares = 0;
  let sampleCount = 0;
  let peak = 0;

  for (let i = 0; i + 1 < pcm.length; i += 2) {
    const sample = pcm.readInt16LE(i);
    const abs = Math.abs(sample);
    if (abs > peak) {
      peak = abs;
    }
    sumSquares += sample * sample;
    sampleCount += 1;
  }

  const rms = Math.sqrt(sumSquares / sampleCount);
  return {
    meanDbfs: linearToDbfs(rms),
    peakDbfs: linearToDbfs(peak),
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