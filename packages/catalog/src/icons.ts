import type { IconRenderParams, ItemType, Rarity } from './types.js';

interface RarityPalette {
  primary: string;
  accent: string;
  dark: string;
  text: string;
}

const RARITY_PALETTES: Record<Rarity, RarityPalette> = {
  common: { primary: '#785233', accent: '#b8865b', dark: '#281a0f', text: '#f5e6d8' },
  uncommon: { primary: '#ca8a04', accent: '#facc15', dark: '#2c1f06', text: '#fef9c3' },
  rare: { primary: '#16a34a', accent: '#4ade80', dark: '#0a2615', text: '#dcfce7' },
  very_rare: { primary: '#9333ea', accent: '#c084fc', dark: '#200c36', text: '#f3e8ff' },
  ultra_rare: { primary: '#e11d48', accent: '#fb7185', dark: '#340b18', text: '#ffe4e6' },
  event: { primary: '#f59e0b', accent: '#fcd34d', dark: '#301e06', text: '#fef3c7' },
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function hashSlug(slug: string): number {
  let hash = 2166136261;
  for (let i = 0; i < slug.length; i += 1) {
    hash ^= slug.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function buildMonogram(slug: string, label?: string): string {
  const source = (label && label.trim().length > 0 ? label.trim() : slug)
    .replace(/^the[\s_]+/i, '')
    .replace(/^(hex|boon|scourge[\s_]+hook|teamwork|invocation)[\s:_]+/i, '');

  // If CJK / non-Latin label, take up to 2 characters cleanly
  if (/[^\x00-\x7f]/.test(source)) {
    const cleaned = source.replace(/[\s・:：\-_]/g, '');
    return cleaned.slice(0, 2) || slug.slice(0, 2).toUpperCase();
  }

  const words = source
    .split(/[\s_\-:']+/)
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ''))
    .filter(Boolean);

  if (words.length >= 2) {
    return words
      .slice(0, 3)
      .map((w) => w[0]!.toUpperCase())
      .join('');
  }
  const single = words[0] ?? slug.replace(/[^a-zA-Z0-9]/g, '');
  return single.slice(0, 3).toUpperCase() || '??';
}

function renderItemSilhouette(itemType?: ItemType): string {
  switch (itemType) {
    case 'med_kit':
      return '<path d="M29 14h6v5h5v6h-5v5h-6v-5h-5v-6h5z" fill="currentColor" opacity="0.22"/>';
    case 'toolbox':
      return '<path d="M22 20h20v12H22zm4-4h12v4h-3v-2h-6v2h-3z" fill="currentColor" opacity="0.22"/>';
    case 'flashlight':
      return '<path d="M18 22l18-5v14l-18-5zm20-4l10-4v20l-10-4z" fill="currentColor" opacity="0.22"/>';
    case 'key':
      return '<circle cx="24" cy="24" r="5" fill="none" stroke="currentColor" stroke-width="2.5" opacity="0.24"/><path d="M29 24h16v3h-3v3h-3v-3h-10z" fill="currentColor" opacity="0.22"/>';
    case 'map':
      return '<path d="M19 17l8 3 10-3 8 3v14l-8-3-10 3-8-3z" fill="currentColor" opacity="0.22"/>';
    case 'firecracker':
      return '<path d="M32 13l2 6 6-2-4 5 5 4-6 1 1 6-4-5-4 5 1-6-6-1 5-4-4-5 6 2z" fill="currentColor" opacity="0.22"/>';
    default:
      return '<circle cx="32" cy="24" r="9" fill="none" stroke="currentColor" stroke-width="2" opacity="0.2"/>';
  }
}

function renderPerkMotif(hash: number): string {
  const variant = hash % 4;
  switch (variant) {
    case 0:
      return '<path d="M32 14 L44 32 L32 50 L20 32 Z" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.22"/>';
    case 1:
      return '<circle cx="32" cy="32" r="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="4 3" opacity="0.24"/>';
    case 2:
      return '<path d="M22 22 L42 42 M42 22 L22 42" stroke="currentColor" stroke-width="1.8" opacity="0.2"/>';
    default:
      return '<polygon points="32,16 46,40 18,40" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.22"/>';
  }
}

export function renderEntityIconSvg(params: IconRenderParams): string {
  const hash = hashSlug(params.slug);
  const gradId = `g${hash.toString(36)}`;
  const monogram = escapeXml(buildMonogram(params.slug, params.label));
  const ariaLabel = escapeXml(params.label ?? params.slug);
  const fontSize = monogram.length >= 3 ? 13 : 16;

  if (params.category === 'perk') {
    const isKiller = params.role === 'killer';
    const isSurvivor = params.role === 'survivor';
    const border = isKiller ? '#dc2626' : isSurvivor ? '#16a34a' : '#7c3aed';
    const accent = isKiller ? '#f87171' : isSurvivor ? '#4ade80' : '#a78bfa';
    const topFill = isKiller ? '#2d121a' : isSurvivor ? '#12261e' : '#24143a';
    const botFill = '#0f0c18';

    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${ariaLabel}">`,
      `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${topFill}"/><stop offset="100%" stop-color="${botFill}"/></linearGradient></defs>`,
      `<g transform="rotate(45 32 32)">`,
      `<rect x="11" y="11" width="42" height="42" rx="4" fill="url(#${gradId})" stroke="${border}" stroke-width="2.5"/>`,
      `<rect x="15" y="15" width="34" height="34" rx="2" fill="none" stroke="${accent}" stroke-width="1" opacity="0.45"/>`,
      `</g>`,
      `<g color="${accent}">${renderPerkMotif(hash)}</g>`,
      `<text x="32" y="37" text-anchor="middle" fill="#f8fafc" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="${fontSize}" font-weight="800" letter-spacing="0.5">${monogram}</text>`,
      `</svg>`,
    ].join('');
  }

  if (
    params.category === 'item' ||
    params.category === 'item_addon' ||
    params.category === 'power_addon'
  ) {
    const palette = RARITY_PALETTES[params.rarity ?? 'common'];
    const silhouette =
      params.category === 'power_addon'
        ? '<path d="M24 18l8 10 8-10M20 26l12 8 12-8" fill="none" stroke="currentColor" stroke-width="2" opacity="0.24"/>'
        : renderItemSilhouette(params.itemType);

    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${ariaLabel}">`,
      `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${palette.primary}" stop-opacity="0.45"/><stop offset="100%" stop-color="${palette.dark}"/></linearGradient></defs>`,
      `<polygon points="12,6 52,6 58,12 58,52 52,58 12,58 6,52 6,12" fill="url(#${gradId})" stroke="${palette.primary}" stroke-width="2.5"/>`,
      `<polygon points="14,10 50,10 54,14 54,50 50,54 14,54 10,50 10,14" fill="none" stroke="${palette.accent}" stroke-width="1" opacity="0.45"/>`,
      `<g color="${palette.accent}">${silhouette}</g>`,
      `<text x="32" y="42" text-anchor="middle" fill="${palette.text}" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="${fontSize}" font-weight="800" letter-spacing="0.5">${monogram}</text>`,
      `</svg>`,
    ].join('');
  }

  if (params.category === 'offering') {
    const palette = RARITY_PALETTES[params.rarity ?? 'uncommon'];
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${ariaLabel}">`,
      `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${palette.primary}" stop-opacity="0.5"/><stop offset="100%" stop-color="${palette.dark}"/></linearGradient></defs>`,
      `<polygon points="32,4 56,18 56,46 32,60 8,46 8,18" fill="url(#${gradId})" stroke="${palette.primary}" stroke-width="2.5"/>`,
      `<polygon points="32,9 51,20 51,44 32,55 13,44 13,20" fill="none" stroke="${palette.accent}" stroke-width="1" opacity="0.45"/>`,
      `<circle cx="32" cy="32" r="15" fill="none" stroke="${palette.accent}" stroke-width="1" opacity="0.22"/>`,
      `<text x="32" y="37" text-anchor="middle" fill="${palette.text}" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="${fontSize}" font-weight="800" letter-spacing="0.5">${monogram}</text>`,
      `</svg>`,
    ].join('');
  }

  // Portrait shield / realm badge for killer, survivor, map, chapter
  const isKiller = params.category === 'killer';
  const isSurvivor = params.category === 'survivor';
  const stroke = isKiller ? '#ef4444' : isSurvivor ? '#38bdf8' : '#a855f7';
  const accent = isKiller ? '#fca5a5' : isSurvivor ? '#bae6fd' : '#d8b4fe';
  const topBg = isKiller ? '#3b0d15' : isSurvivor ? '#0c2738' : '#211333';
  const botBg = '#0f172a';

  const badgePath =
    params.category === 'map' || params.category === 'chapter'
      ? '<rect x="6" y="8" width="52" height="48" rx="10" fill="url(#' +
        gradId +
        ')" stroke="' +
        stroke +
        '" stroke-width="2.5"/><path d="M14 20h36M14 44h36" stroke="' +
        accent +
        '" stroke-width="1" opacity="0.28"/>'
      : '<path d="M32 5 L54 13 V33 C54 46 44 55 32 59 C20 55 10 46 10 33 V13 Z" fill="url(#' +
        gradId +
        ')" stroke="' +
        stroke +
        '" stroke-width="2.5"/><path d="M32 10 L49 16 V32 C49 42 41 50 32 54 C23 50 15 42 15 32 V16 Z" fill="none" stroke="' +
        accent +
        '" stroke-width="1" opacity="0.4"/>';

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${ariaLabel}">`,
    `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${topBg}"/><stop offset="100%" stop-color="${botBg}"/></linearGradient></defs>`,
    badgePath,
    `<text x="32" y="38" text-anchor="middle" fill="#f8fafc" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="${fontSize}" font-weight="800" letter-spacing="0.5">${monogram}</text>`,
    `</svg>`,
  ].join('');
}

export function getEntitySvgDataUri(params: IconRenderParams): string {
  const svg = renderEntityIconSvg(params);
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
