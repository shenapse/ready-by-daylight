import React, { useState } from 'react';
import { getEntitySvgDataUri, type IconRenderParams } from '@rbd/catalog';
import { getGameIconUrl, markGameIconMissing } from '../lib/gameIcons';

export interface EntityIconProps extends IconRenderParams {
  className?: string;
  alt?: string;
}

/** The game's icon of an entity, or a generated emblem if that image is missing. */
export function EntityIcon({
  className = 'h-10 w-10',
  alt,
  ...params
}: EntityIconProps): React.JSX.Element {
  const [, setFailedUrl] = useState<string>();
  const iconUrl = getGameIconUrl(params.category, params.slug);

  return (
    <img
      src={iconUrl ?? getEntitySvgDataUri(params)}
      onError={
        iconUrl
          ? () => {
              markGameIconMissing(iconUrl);
              setFailedUrl(iconUrl);
            }
          : undefined
      }
      loading="lazy"
      alt={alt ?? params.label ?? params.slug}
      className={`select-none object-contain ${className}`}
      draggable={false}
    />
  );
}
