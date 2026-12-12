import { test, expect } from '@playwright/test';
import {
  AMBIENT_AUDIO_MAX_MEAN_DBFS,
  AMBIENT_AUDIO_MAX_PEAK_DBFS,
  AMBIENT_AUDIO_PRESET_IDS,
  assertAmbientLevelsWithinCeiling,
  ambientAudioWavPath,
  measureAmbientWavLevels,
  sha256File,
} from '../src/lib/voice/ambient-audio-levels';

test.describe('STYL-452 ambient voice background audio levels', () => {
  test('every preset WAV stays within agreed RMS and peak ceilings', () => {
    for (const presetId of AMBIENT_AUDIO_PRESET_IDS) {
      const path = ambientAudioWavPath(presetId);
      const levels = measureAmbientWavLevels(path);
      expect(
        levels.meanDbfs,
        `${presetId} mean_volume`,
      ).toBeLessThanOrEqual(AMBIENT_AUDIO_MAX_MEAN_DBFS);
      expect(
        levels.peakDbfs,
        `${presetId} max_volume`,
      ).toBeLessThanOrEqual(AMBIENT_AUDIO_MAX_PEAK_DBFS);
      assertAmbientLevelsWithinCeiling(levels, presetId);
    }
  });

  test('barber and diner are distinct files (not copies of salon / restaurant)', () => {
    const salonHash = sha256File(ambientAudioWavPath('salon'));
    const barberHash = sha256File(ambientAudioWavPath('barber'));
    const restaurantHash = sha256File(ambientAudioWavPath('restaurant'));
    const dinerHash = sha256File(ambientAudioWavPath('diner'));

    expect(barberHash).not.toBe(salonHash);
    expect(dinerHash).not.toBe(restaurantHash);
  });
});