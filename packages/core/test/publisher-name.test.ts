import { describe, expect, it } from 'vitest';
import { isPublisherName, PUBLISHER_NAME_MAX } from '../src/index.js';

describe('the name of a publisher', () => {
  it.each([
    'Fog Squad', 'Fog.gg', 'チーム霧', 'チーム.霧/青', 'ＦＯＧ', 'فريق الضباب', 'Team #1 / EU', 'Dr. Fog', '🔥', '👨‍👩‍👧 Family', 'Discord Fans',
    'awww. cute', 'League: Night', '(Reviewed organization) Fog', '😀'.repeat(PUBLISHER_NAME_MAX),
  ])('may be %j', (name) => expect(isPublisherName(name)).toBe(true));

  it.each([
    ['too long', 'x'.repeat(41)],
    ['too long in emoji', '😀'.repeat(41)],
    ['empty', ''],
    ['zero-width only', '\u200b\u200d\ufeff'],
    ['a Hangul filler', '\u3164'],
    ['a blank Braille pattern', '\u2800'],
    ['spaces only', '\u3000 '],
    ['a combining mark only', '\u0301'],
    ['two lines', 'Fog\nSquad'],
    ['a line separator', 'Fog\u2028Squad'],
    ['a direction override', 'Fog\u202eSquad'],
    ['a direction isolate', 'Fog\u2067Squad'],
    ['a direction mark', 'Fog\u200fSquad'],
    ['a scheme', 'https://a.test'],
    ['www', 'WWW.a.test'],
    ['www after Japanese', '公式www.a.test'],
    ['a domain with a path', 'Join dsc.gg/fog'],
    ['a full-width address', 'ｈｔｔｐｓ：／／ａ．ｔｅｓｔ'],
    ['a full-width invite', 'ｄｉｓｃｏｒｄ．ｇｇ／ｆｏｇ'],
    ['an invite', 'discord.gg/fog'],
    ['an invite in parts', 'discord . gg fog'],
    ['an invite in Japanese', 'discord.gg招待fog'],
    ['another invite', 'Discord.com/invite/fog'],
    ['an invite with a hidden character', 'disc\u200bord.gg\u2060/fog'],
    ['an ideographic full stop', 'dsc。gg/fog'],
    ['an invite with an ideographic full stop', 'discord 。 gg fog'],
    ['an invite with a half-width full stop', 'discord｡gg fog'],
    ['an invite with a spaced half-width full stop', 'discord ｡ gg'],
    ['a slash of another kind', 'dsc.gg\u2215fog'],
  ])('is not %s', (_, name) => expect(isPublisherName(name)).toBe(false));
});
