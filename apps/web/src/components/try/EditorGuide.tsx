import React, { useImperativeHandle, useRef } from 'react';
import { CheckCircle2, Circle, CircleDot, ListChecks, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { currentStep, doneCount, GUIDE_STEPS, type GuideProgress, type GuideStep } from '../../lib/editorGuide';
import { TUTORIAL_PAGE } from '../../lib/site';
import { isImeKey } from '../../lib/onScreenKeyboard';
import { useKeepFocus } from '../../lib/useKeepFocus';
import { DocsLink } from '../DocsLink';
import { RAIL_BUTTON } from '../preview/EditorRail';
import { Button } from '../ui';

export interface EditorGuideProps {
  progress: GuideProgress;
  /** What is open holds work from before, so it is not the sample as the tutorial has it. */
  resumed: boolean;
  /** Leads to where a step is done; it never does the step. */
  onStep: (step: GuideStep) => void;
  onClose: () => void;
  ref?: React.Ref<HTMLElement>;
}

/** Three steps for any ruleset. It is part of the page, so it covers nothing and every control keeps working. */
export function EditorGuide({ progress, resumed, onStep, onClose, ref }: EditorGuideProps): React.JSX.Element {
  const { t } = useI18n();
  const current = currentStep(progress);
  const panel = useRef<HTMLElement>(null);
  useImperativeHandle(ref, () => panel.current!);
  // The button of a step goes away once the step is done.
  useKeepFocus(panel);
  return (
    <section
      ref={panel}
      id="editor-guide"
      tabIndex={-1}
      aria-labelledby="editor-guide-title"
      // Only from inside the guide: elsewhere, Escape belongs to menus, searches and dialogs.
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || isImeKey(event.nativeEvent)) return;
        event.preventDefault();
        onClose();
      }}
      className="scroll-mt-[var(--editor-top)] space-y-2.5 rounded-2xl border border-sky-500/40 bg-[#111a2b] p-3 text-xs text-slate-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 sm:px-4"
    >
      <div className="flex items-center gap-2">
        <ListChecks className="h-4 w-4 shrink-0 text-sky-300" aria-hidden="true" />
        <h2 id="editor-guide-title" className="min-w-0 flex-1 text-sm font-bold text-slate-100">
          {t('editor.guide.title')}
        </h2>
        <p role="status" className="shrink-0 text-slate-400">
          {t('editor.guide.progress', { done: doneCount(progress), total: GUIDE_STEPS.length })}
          {/* The steps move on by themselves, and the focus stays where it is. */}
          {current && doneCount(progress) > 0 && <span className="sr-only"> {t('editor.guide.next', { step: t(`editor.guide.${current}.title`) })}</span>}
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('editor.guide.close')}
          title={t('editor.guide.close')}
          className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-800 hover:text-white pointer-coarse:h-11 pointer-coarse:w-11"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {resumed && <p className="text-amber-100">{t('editor.guide.resumed')}</p>}
      <ol className="grid gap-2 md:grid-cols-3">
        {GUIDE_STEPS.map((step, index) => {
          const state = progress[step] ? 'done' : step === current ? 'current' : 'later';
          const Icon = state === 'done' ? CheckCircle2 : state === 'current' ? CircleDot : Circle;
          return (
            <li
              key={step}
              aria-current={state === 'current' ? 'step' : undefined}
              className={`flex items-start gap-2 rounded-xl border px-3 py-2 ${state === 'current' ? 'border-sky-500/50 bg-sky-950/40' : 'border-slate-800'}`}
            >
              <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${state === 'done' ? 'text-emerald-300' : state === 'current' ? 'text-sky-300' : 'text-slate-500'}`} aria-hidden="true" />
              <div className="min-w-0 space-y-1.5">
                <h3 className={`font-bold ${state === 'later' ? 'text-slate-400' : 'text-slate-100'}`}>
                  {index + 1}. {t(`editor.guide.${step}.title`)}
                  {state === 'done' && <span className="sr-only"> ({t('editor.guide.done')})</span>}
                </h3>
                {state === 'current' && (
                  <>
                    <p className="leading-relaxed">{t(`editor.guide.${step}.body`)}</p>
                    <Button tone="info" onClick={() => onStep(step)}>
                      {t(`editor.guide.${step}.action`)}
                    </Button>
                  </>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {current === null && <p className="min-w-0 flex-1 basis-64 leading-relaxed text-emerald-100">{t('editor.guide.complete')}</p>}
        <DocsLink page={TUTORIAL_PAGE} label={t('editor.guide.tutorial')} />
        {current === null && <Button onClick={onClose}>{t('editor.guide.close')}</Button>}
      </div>
    </section>
  );
}

/** Opens and closes the guide from anywhere in the editor: its rail stays in view. */
export function GuideButton({ open, progress, onClick, ref }: { open: boolean; progress: GuideProgress; onClick: () => void; ref?: React.Ref<HTMLButtonElement> }): React.JSX.Element {
  const { t } = useI18n();
  const count = t('editor.guide.progress', { done: doneCount(progress), total: GUIDE_STEPS.length });
  const name = open ? `${t('editor.guide.short')} (${count})` : t('editor.guide.short');
  return (
    <button
      ref={ref}
      type="button"
      aria-label={name}
      title={t(open ? 'editor.guide.close' : 'editor.guide.open')}
      aria-expanded={open}
      aria-controls={open ? 'editor-guide' : undefined}
      onClick={onClick}
      className={`${RAIL_BUTTON} ${open ? 'border-sky-500/50 bg-sky-950/40 text-sky-200' : 'border-slate-700 bg-slate-800/70 text-slate-200 hover:border-slate-500'}`}
    >
      <ListChecks className="h-4 w-4" aria-hidden="true" />
      <span className="hidden sm:inline">{t('editor.guide.short')}</span>
      {open && (
        <span>
          {doneCount(progress)}/{GUIDE_STEPS.length}
        </span>
      )}
    </button>
  );
}
