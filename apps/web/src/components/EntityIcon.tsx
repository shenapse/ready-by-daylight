import React, { useMemo } from 'react';
import { getEntitySvgDataUri, type IconRenderParams } from '@rbd/catalog';

export interface EntityIconProps extends IconRenderParams {
  className?: string;
  alt?: string;
}

export function EntityIcon({
  category,
  slug,
  rarity,
  role,
  itemType,
  label,
  className = 'h-10 w-10',
  alt,
}: EntityIconProps): React.JSX.Element {
  const src = useMemo(
    () =>
      getEntitySvgDataUri({
        category,
        slug,
        rarity,
        role,
        itemType,
        label,
      }),
    [category, slug, rarity, role, itemType, label],
  );

  return (
    <img
      src={src}
      alt={alt ?? label ?? slug}
      className={`select-none object-contain ${className}`}
      draggable={false}
    />
  );
}
