import React from 'react';
import { BookOpen, CircleHelp, FilePlus2, FolderOpen, Upload } from 'lucide-react';
import { useI18n } from '../../i18n';
import { docsUrl, TUTORIAL_PAGE } from '../../lib/site';
import { ActionMenu } from '../ActionMenu';
import { DocsLink } from '../DocsLink';
import { Button, useZipPicker, ZipButton } from '../ui';

export interface FileActionsProps {
  onNew: () => void;
  /** Left out where there is no sample league. */
  onSample?: () => void;
  onOpen: (file: File) => void;
}

/** What the Web Editor can be turned to. Keeping the files is up to the bar at the bottom. */
export function FileActions({ onNew, onSample, onOpen }: FileActionsProps): React.JSX.Element {
  const { t, locale } = useI18n();
  // The menu is gone by the time a file is chosen, so the input is not part of it.
  const { input, pick } = useZipPicker(t('editor.open'), onOpen);
  return (
    <>
      <div className="hidden items-center gap-2 lg:flex">
        <Button icon={FilePlus2} title={t('editor.newNote')} onClick={onNew}>
          {t('editor.new')}
        </Button>
        {onSample && (
          <Button icon={BookOpen} title={t('editor.sampleNote')} onClick={onSample}>
            {t('editor.sample')}
          </Button>
        )}
        <ZipButton tone="plain" icon={Upload} label={t('editor.open')} onFile={onOpen} />
        <DocsLink page={TUTORIAL_PAGE} label={t('editor.tutorial')} className="ml-1" />
      </div>
      <div className="relative lg:hidden">
        <ActionMenu
          label={t('editor.file')}
          icon={FolderOpen}
          chevron
          // Above the rail of the editor, which follows the header.
          listClass="right-0 z-[36] w-60"
          items={[
            { key: 'new', label: t('editor.new'), icon: FilePlus2, onSelect: onNew },
            ...(onSample ? [{ key: 'sample', label: t('editor.sample'), icon: BookOpen, onSelect: onSample }] : []),
            { key: 'open', label: t('editor.open'), icon: Upload, onSelect: pick },
            { key: 'tutorial', label: t('editor.tutorial'), icon: CircleHelp, href: docsUrl(TUTORIAL_PAGE, locale), external: true, divided: true },
          ]}
        />
        {input}
      </div>
    </>
  );
}
