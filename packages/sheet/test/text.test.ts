import { describe, expect, it } from 'vitest';
import { createTextEstimator, fitText, makeFont, wrapText } from '../src/text.js';

/** Widths are estimated: 16 px per Japanese character and about 9 px per Latin one. */
function wrap(text: string, maxWidth = 160, maxLines = 3): string[] {
  const measurer = createTextEstimator();
  measurer.font = makeFont(600, 16);
  return wrapText(measurer, text, maxWidth, maxLines);
}

const fit = (text: string, fontSize: number, maxWidth: number) =>
  fitText(createTextEstimator(), text, { weight: 600, fontSize, maxWidth, maxLines: 3 });

describe('wrapText', () => {
  it.each([
    ['Scourge Hook: Pain Resonance', ['Scourge Hook:', 'Pain Resonance']],
    ['Boon: Circle of Healing', ['Boon:', 'Circle of Healing']],
    ['Windows of Opportunity', ['Windows', 'of Opportunity']],
    ['Teamwork: Collective Stealth', ['Teamwork:', 'Collective', 'Stealth']],
    ['Sprint Burst', ['Sprint Burst']],
  ])('wraps %s between words that do not belong together', (text, lines) => {
    expect(wrap(text)).toEqual(lines);
  });

  it.each([
    ['悶絶のフック：不規則なコンパス', ['悶絶のフック：', '不規則なコンパス']],
    ['呪術：誰も死から逃れられない', ['呪術：誰も死から', '逃れられない']],
    ['呼び出し：裏切り者のカラス', ['呼び出し：', '裏切り者のカラス']],
    ['ウィンドウズ・オブ・オポチュニティ', ['ウィンドウズ・', 'オブ・オポチュニティ']],
  ])('wraps %s between phrases', (text, lines) => {
    expect(wrap(text)).toEqual(lines);
  });

  it('splits a word only if it is wider than a line, and never before a small kana or ー', () => {
    expect(wrap('Pneumonoultramicroscopic', 160).join('')).toBe('Pneumonoultramicroscopic');
    const lines = wrap('シャーシャーシャーシャー', 64);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) expect(line).not.toMatch(/^[ャー]/);
  });

  it('cuts off what does not fit, within the width', () => {
    const measurer = createTextEstimator();
    measurer.font = makeFont(600, 16);
    for (const text of ['One two three four five six seven eight nine ten', '長い名前がどこまでも続くリーグのバランス調整']) {
      const lines = wrap(text, 100, 2);
      expect(lines).toHaveLength(2);
      expect(lines[1]).toMatch(/…$/);
      for (const line of lines) expect(measurer.measureText(line).width).toBeLessThanOrEqual(100);
    }
  });

  it('returns no lines for blank text', () => {
    expect(wrap('  ')).toEqual([]);
  });
});

describe('fitText', () => {
  it('makes the text smaller only to keep words whole', () => {
    expect(fit('Troubleshooter', 22, 160)).toEqual({ lines: ['Troubleshooter'], fontSize: 19 });
    expect(fit('スタングレネード', 22, 160)).toEqual({ lines: ['スタングレネード'], fontSize: 20 });
    expect(fit('カッティングワイヤー', 22, 100)).toEqual({ lines: ['カッティング', 'ワイヤー'], fontSize: 16 });
    expect(fit('Scourge Hook: Pain Resonance', 16, 160).fontSize).toBe(16);
  });

  it('keeps the size if no smaller one helps', () => {
    expect(fit('Pneumonoultramicroscopicsilicovolcanoconiosis', 16, 100).fontSize).toBe(16);
  });
});
