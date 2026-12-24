import React from 'react';
import { useI18n } from '../../i18n';
import { ENTITY_STYLES, setPreviewDisplay, usePreviewDisplay } from '../../lib/previewDisplay';
import { DisplaySizeSlider } from '../DisplaySizeSlider';
import { Segmented } from './parts';

/** How entries look on every tab: icons, names or both, and how large. */
export function DisplaySettings(): React.JSX.Element {
  const { t } = useI18n();
  const { style, scale } = usePreviewDisplay();
  return (
    <div role="group" aria-label={t('studio.display.label')} className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <Segmented
        label={t('studio.display.style')}
        value={style}
        onChange={(next) => setPreviewDisplay({ style: next })}
        options={ENTITY_STYLES.map((option) => ({ value: option, label: t(`studio.display.${option}`) }))}
      />
      <div className="w-48">
        <DisplaySizeSlider label={t('studio.display.size')} scale={scale} onChange={(next) => setPreviewDisplay({ scale: next })} />
      </div>
    </div>
  );
}
