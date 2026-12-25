import React from 'react';
import { Library } from 'lucide-react';
import { useI18n } from '../../i18n';
import { PoolSection } from '../RuleReviewSections';
import { Panel } from '../ui';
import { usePreview } from './context';
import { PoolEditor } from './edit/PoolEditor';

/** What the event has adopted of the game: what `pool.yaml` sets, to edit or as written. */
export function PoolTab(): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, editing, gameLocale } = usePreview();
  return (
    <Panel title={t(editing ? 'studio.edit.poolHeading' : 'studio.place.pool')} icon={Library} description={t('studio.edit.poolNote')}>
      {editing ? <PoolEditor /> : <PoolSection ruleset={ruleset} locale={gameLocale} />}
    </Panel>
  );
}
