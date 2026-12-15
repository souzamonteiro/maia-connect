import { describe, expect, it } from 'vitest';
import { formatDuration, formatTimestamp, translate, TRANSLATIONS } from '../../apps/web/public/i18n.js';

describe('Support desk i18n catalogs (pt-BR / en)', () => {
  it('maintains 100% key parity and non-empty strings between pt-BR and en', () => {
    const ptKeys = Object.keys(TRANSLATIONS['pt-BR']).sort();
    const enKeys = Object.keys(TRANSLATIONS.en).sort();
    expect(ptKeys).toEqual(enKeys);

    for (const key of ptKeys) {
      expect(TRANSLATIONS['pt-BR'][key as keyof typeof TRANSLATIONS['pt-BR']].trim().length).toBeGreaterThan(0);
      expect(TRANSLATIONS.en[key as keyof typeof TRANSLATIONS.en].trim().length).toBeGreaterThan(0);
    }
  });

  it('falls back cleanly and formats durations and UTC timestamps', () => {
    expect(translate('pt-BR', 'actionClaim')).toBe('Assumir');
    expect(translate('en', 'actionClaim')).toBe('Claim');
    expect(translate('fr', 'actionClaim')).toBe('Claim');
    expect(formatDuration(45, 'pt-BR')).toBe('45s');
    expect(formatDuration(125, 'en')).toBe('2min 5s');
    const formatted = formatTimestamp('2026-12-14T18:00:00.000Z', 'pt-BR');
    expect(formatted.length).toBeGreaterThan(5);
  });
});
