import React from 'react';
import { resolveLocalizedText } from '@rbd/catalog';
import { ScrollText } from 'lucide-react';
import { useI18n } from '../../i18n';
import { CollapsibleNotes } from '../CollapsibleNotes';
import { Panel } from '../ui';
import { AuthoredRules } from './AuthoredRules';
import { usePreview } from './context';
import { NotesEditor } from './edit/NotesEditor';
import { ScopeRulesEditor } from './edit/RuleEditor';

/** The rules of every match: what `general.yaml` sets, to edit or as written. */
export function GeneralTab(): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, editing, gameLocale } = usePreview();
  if (editing) {
    return (
      <Panel title={t('studio.edit.generalHeading')} icon={ScrollText} description={t('studio.edit.generalNote')}>
        <NotesEditor scope={{ kind: 'general' }} />
        <ScopeRulesEditor scope={{ kind: 'general' }} />
      </Panel>
    );
  }
  return (
    <Panel title={t('studio.place.general')} icon={ScrollText} description={t('studio.edit.generalNote')}>
      <CollapsibleNotes text={resolveLocalizedText(ruleset.general.notes, gameLocale)} />
      <AuthoredRules rules={ruleset.general} />
    </Panel>
  );
}
