/** In code points, so that a name in emoji may be as long as any other. */
export const PUBLISHER_NAME_MAX = 40;

const CONTROLS = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;
/** Not drawn, or drawn as nothing: such characters can neither make a name nor hide an address in one. */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\u2800]/gu;
const VISIBLE = /[\p{L}\p{N}\p{P}\p{S}]/u;
/** With a scheme, with `www.`, or a domain with a path, as invites have. A name such as `Fog.gg` is none. */
const ADDRESS = /:\/\/|(?<![a-z0-9])www\.|[a-z0-9-]\.[a-z]{2,}\/\S/;
/** Discord's own domains lead to an invite even if the path is written apart. */
const DISCORD = /discord(?:app)?\s*[.\u3002]\s*(?:gg|com)(?![a-z0-9])/;

/**
 * Whether a person may name themselves like this as the publisher of a gallery: one visible line, and no
 * address in place of a name. The API and the form both ask here. The name is judged as it looks once
 * compatible characters, such as full-width ones, are the same, but it is kept as it was typed.
 */
export function isPublisherName(name: string): boolean {
  if ([...name].length > PUBLISHER_NAME_MAX || CONTROLS.test(name)) return false;
  const looks = name
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .toLowerCase()
    // Browsers read this full stop as a dot. The slashes only look like one.
    .replace(/(?<=[a-z0-9])\u3002(?=[a-z])/g, '.')
    .replace(/[\u2044\u2215\u29f8]/g, '/');
  return VISIBLE.test(looks) && !ADDRESS.test(looks) && !DISCORD.test(looks);
}
