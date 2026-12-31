import React from 'react';
import { useI18n } from '../i18n';

export interface AfcLabelProps {
  permitted: boolean;
  /** What it was, to show a change. */
  before?: boolean;
  className?: string;
}

/** The Anti-Facecamp Meter by the short name players know, with the full one for those who do not. */
export function AfcLabel({ permitted, before, className = '' }: AfcLabelProps): React.JSX.Element {
  const { t } = useI18n();
  const state = (on: boolean) => t(on ? 'explorer.killer.antiFacecampOn' : 'explorer.killer.antiFacecampOff');
  const value = before === undefined ? state(permitted) : `${state(before)} → ${state(permitted)}`;
  const fullName = `${t('explorer.killer.antiFacecampFull')}: ${value}`;
  return (
    <span role="img" title={fullName} aria-label={fullName} className={className}>
      {t('explorer.killer.antiFacecamp')} {value}
    </span>
  );
}
