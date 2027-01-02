import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { compareNames, getCatalog, resolveLocalizedText, searchCatalog } from '@rbd/catalog';
import {
  groupRulings,
  type HotfixChange,
  hotfixKey,
  type HotfixLogEntry,
  type HotfixRuling,
  MAX_HOTFIX_RULINGS,
  type PublicationReview,
} from '@rbd/core';
import { Flame, ListChecks, Pencil, Plus, Trash2, Undo2, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { ApiClientError, getEventHotfix, hotfixEphemeralEvent, reviewToAcknowledge } from '../lib/api';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import { sortKillerSlugs } from '../lib/entityOrder';
import { createPowerAddonFilter } from '../lib/entitySearch';
import {
  afterHotfixSave,
  currentHotfixEdits,
  dropReasons,
  EMPTY_HOTFIX_EDITS,
  hasHotfixEdits,
  hasKillerScope,
  hasWrittenReason,
  HOTFIX_SUBJECTS,
  type HotfixDraft,
  hotfixDraftSize,
  type HotfixEdits,
  type HotfixStep,
  type HotfixSubject,
  isHotfixDraftComplete,
  isHotfixDraftEmpty,
  isKillerAway,
  killerKey,
  nextHotfixDraft,
  normallyFor,
  NOTES_KEY,
  overwriteReasons,
  type Planned,
  planHotfix,
  type ReasonEntry,
  waitingDrafts,
  writeReason,
} from '../lib/hotfixDraft';
import { groupLogEntries } from '../lib/hotfixHistory';
import type { EphemeralEventItem, HotfixManagement, HotfixOrigin } from '../lib/types';
import { useAction } from '../lib/useAction';
import { useDialog } from '../lib/useDialog';
import { useKeepFocus } from '../lib/useKeepFocus';
import { useConfirmedClose, useConfirmLoss, useUnsavedInput } from '../lib/useUnsavedInput';
import { useConfirm } from './ConfirmDialog';
import { EntityPickerDialog, type EntityPickerDialogProps } from './EntityPickerDialog';
import { FoldedList, KillerText, useUnfolded } from './Folded';
import { GroupState, RulingState, RulingTitle, useHotfixText, VERDICT_TONE } from './HotfixRulings';
import { BAR_BOX_CLASS, BAR_CLASS, BAR_HINT_CLASS, BAR_ROW_CLASS, BAR_STATE_CLASS, BarButton, BarNotices } from './preview/edit/BarParts';
import { PublicationReviewDialog } from './PublicationReview';
import { SubjectIcon } from './RuledIcon';
import { Badge, Button, inputClass, Loading, Notice } from './ui';

/** Mirrors `TEXT_LIMITS.hotfixReason`. */
const MAX_REASON = 2_000;
/** Entries of the management list that are shown before it folds. */
const MAX_SHOWN_ENTRIES = 30;

// ---------------------------------------------------------------------------
// Preparing new rulings
// ---------------------------------------------------------------------------

const toggled = (list: readonly string[], value: string): string[] =>
  list.includes(value) ? list.filter((each) => each !== value) : [...list, value];

const NORMAL_TONE = { allowed: 'good', banned: 'bad', out_of_pool: 'neutral', mixed: 'warning', none: 'neutral' } as const;
const normalKey = (status: keyof typeof NORMAL_TONE): string => (status === 'mixed' || status === 'none' ? `hotfix.normally.${status}` : `review.status.${status}`);

/** Rulings that a draft meets, those that say the same on one line. */
function MetRulings({ rulings, state }: { rulings: readonly Planned<HotfixRuling>[]; state: HotfixManagement }): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  return (
    <>
      {[false, true].flatMap((pending) =>
        groupRulings(rulings.filter((ruling) => ruling.pending === pending)).map((group) => {
          const away = (group.killers ?? []).filter((killer) => isKillerAway(killer, state));
          return (
            <div key={`${pending}|${group.key}`} className="flex flex-wrap items-center gap-1.5 text-slate-300">
              {t(pending ? 'hotfix.alreadyPending' : 'hotfix.already')} <Badge tone={VERDICT_TONE[group.verdict]}>{t(`hotfix.verdict.${group.verdict}`)}</Badge>
              {group.killers ? (
                <KillerText killers={group.killers} locale={gameLocale} text={(killer) => t('hotfix.scope.killer', { killer })} />
              ) : (
                group.category !== 'killer_power_addons' && t('hotfix.scope.all')
              )}
              {away.length > 0 && <KillerText killers={away} locale={gameLocale} text={(killers) => t('hotfix.stateFor', { state: t('hotfix.dormant'), killers })} className="text-slate-400" />}
            </div>
          );
        }),
      )}
    </>
  );
}

/** One chosen entry: what the files say about it for the chosen killers, and what is ruled on it already. */
function ChosenEntry({
  draft,
  slug,
  state,
  step,
  onRemove,
}: {
  draft: HotfixDraft;
  slug: string;
  state: HotfixManagement;
  step: HotfixStep;
  onRemove: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const text = useHotfixText();
  const { subject, verdict } = draft;
  const killers = hasKillerScope(subject) ? draft.killers : null;
  const normal = normallyFor(state.normal, subject, slug, killers);
  const name = text.entity(subject, slug);
  const rulings = step.rulings.filter((ruling) => ruling.category === subject && ruling.slug === slug);
  const disabled = subject === 'killers' ? step.disabledKillers.find(({ killer }) => killer === slug) : undefined;
  const ownerName = text.owner(subject, slug);
  const addonOwner = subject === 'killer_power_addons' ? getCatalog().powerAddons[slug]?.killerSlug : undefined;
  const scope = subject === 'killers' ? [] : addonOwner ? [addonOwner] : (killers ?? []);
  const away = scope.filter((killer) => isKillerAway(killer, state));
  // "Banned" and "out of the pool" come to the same.
  const isSame = normal.status !== 'mixed' && normal.status !== 'none' && (normal.status === 'allowed') === (verdict === 'allowed');
  return (
    <li className="space-y-1.5 rounded-lg border border-sky-500/30 bg-sky-950/20 p-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <SubjectIcon category={subject} slug={slug} label={name} className="h-6 w-6" />
        <span className="font-semibold text-sky-100">{name}</span>
        {ownerName && <span className="text-slate-400">· {ownerName}</span>}
        <span className="text-slate-400">{t('hotfix.normally')}</span>
        <Badge tone={NORMAL_TONE[normal.status]}>{t(normalKey(normal.status))}</Badge>
        <button type="button" aria-label={t('hotfix.remove', { name })} onClick={onRemove} className="ml-auto rounded p-0.5 text-slate-400 hover:text-white">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {normal.bannedFor === true && <p className="text-slate-300">{t('hotfix.normally.bannedFor', { killers: t('hotfix.scope.all') })}</p>}
      {Array.isArray(normal.bannedFor) && normal.bannedFor.length > 0 && (
        <div className="text-slate-300">
          <KillerText killers={normal.bannedFor} locale={gameLocale} text={(names) => t('hotfix.normally.bannedFor', { killers: names })} />
        </div>
      )}
      {normal.baseline && <p className="text-slate-300">{t('hotfix.normally.baseline', { status: t(`review.status.${normal.baseline}`) })}</p>}
      <MetRulings rulings={rulings} state={state} />
      {disabled && (
        <p className="flex flex-wrap items-center gap-1.5 text-slate-300">
          {t(disabled.pending ? 'hotfix.alreadyPending' : 'hotfix.already')} <Badge tone="bad">{t('hotfix.verdict.banned')}</Badge>
        </p>
      )}
      {away.length > 0 && (
        <div className="text-amber-200">
          <KillerText killers={away} locale={gameLocale} text={(names) => t('hotfix.away', { killers: names })} />
        </div>
      )}
      {isSame && <p className="text-slate-400">{t('hotfix.sameAsFiles')}</p>}
    </li>
  );
}

/**
 * The rulings for single killers that one for every killer withdraws. Those that say the same are ticked
 * together, or one by one.
 */
function LocalRulings({
  locals,
  keep,
  state,
  onKeep,
}: {
  locals: readonly Planned<HotfixRuling>[];
  keep: readonly string[];
  state: HotfixManagement;
  onKeep: (keep: string[]) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const text = useHotfixText();
  const label = (ruling: Pick<HotfixRuling, 'category' | 'slug' | 'verdict'>, killer: string) =>
    t('hotfix.locals.keep', { name: text.entity(ruling.category, ruling.slug), killer, verdict: t(`hotfix.verdict.${ruling.verdict}`) });
  const groups = [false, true].flatMap((pending) => groupRulings(locals.filter((ruling) => ruling.pending === pending)).map((group) => ({ ...group, pending })));
  return (
    <Notice tone="warning" title={t('hotfix.locals.title')}>
      <p>{t('hotfix.locals.note')}</p>
      <FoldedList items={groups} className="space-y-1.5">
        {(group) => {
          const keys = group.rulings.map(hotfixKey);
          const kept = keys.filter((key) => keep.includes(key));
          const isAllKept = kept.length === keys.length;
          const others = keep.filter((key) => !keys.includes(key));
          return (
            <li key={`${group.pending}|${group.key}`} className="space-y-1">
              <div className="flex flex-wrap items-start gap-2">
                <input
                  type="checkbox"
                  checked={isAllKept}
                  ref={(box) => {
                    if (box) box.indeterminate = kept.length > 0 && !isAllKept;
                  }}
                  aria-label={label(group, text.killerCount(group.killers!))}
                  onChange={() => onKeep(isAllKept ? others : [...others, ...keys])}
                  className="mt-0.5"
                />
                <KillerText killers={group.killers!} locale={gameLocale} text={(killers) => label(group, killers)} />
                {group.pending && <Badge tone="info">{t('hotfix.unsaved')}</Badge>}
                {keys.length === 1 && isKillerAway(group.killers![0]!, state) && <Badge>{t('hotfix.dormant')}</Badge>}
              </div>
              {keys.length > 1 && (
                <details className="pl-6">
                  <summary className="cursor-pointer">{t('hotfix.group.single')}</summary>
                  <ul className="mt-1 grid gap-1 sm:grid-cols-2">
                    {text.sortKillers(group.rulings.map((ruling) => ({ killer: ruling.killer!, key: hotfixKey(ruling) }))).map(({ killer, key }) => (
                      <li key={key}>
                        <label className="flex flex-wrap items-center gap-2">
                          <input type="checkbox" checked={keep.includes(key)} onChange={() => onKeep(toggled(keep, key))} />
                          {text.entity('killers', killer)}
                          {isKillerAway(killer, state) && <Badge>{t('hotfix.dormant')}</Badge>}
                        </label>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          );
        }}
      </FoldedList>
    </Notice>
  );
}

/** A button that opens a dialog to choose entries, those chosen already included. */
function PickerButton({
  label,
  ...picker
}: Omit<EntityPickerDialogProps, 'confirm' | 'confirmLoss' | 'gameLocale' | 'hintTone' | 'onClose' | 'sortHintedLast'>): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const confirmLoss = useConfirmLoss();
  const [isOpen, setOpen] = useState(false);
  return (
    <div>
      <Button tone="info" icon={ListChecks} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {label}…
      </Button>
      {isOpen && (
        <EntityPickerDialog
          {...picker}
          label={label}
          gameLocale={gameLocale}
          // What is usually banned is just what a ruling may allow.
          sortHintedLast={false}
          hintTone="amber"
          confirm={(count) => t('hotfix.choose.confirm', { count })}
          confirmLoss={confirmLoss}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

export function HotfixForm({
  draft,
  state,
  step,
  onChange,
}: {
  draft: HotfixDraft;
  state: HotfixManagement;
  /** What the draft meets, and what it does to it. */
  step: HotfixStep;
  onChange: (draft: HotfixDraft) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const text = useHotfixText();
  const { subject, slugs, killers } = draft;
  const candidates = useMemo(() => searchCatalog('', { ...HOTFIX_SUBJECTS[subject], limit: Infinity }).map(({ slug }) => slug), [subject]);
  const allKillers = useMemo(() => sortKillerSlugs(Object.keys(getCatalog().killers), gameLocale), [gameLocale]);
  const scope = hasKillerScope(subject) ? killers : null;
  const ruled = new Set(step.rulings.map(({ category, slug }) => `${category}|${slug}`));
  /** What is worth knowing before choosing an entry, if anything. */
  const hintOf = (slug: string): string[] => {
    const { status: normal } = normallyFor(state.normal, subject, slug, scope);
    const isRuled = subject === 'killers' ? step.disabledKillers.some(({ killer }) => killer === slug) : ruled.has(`${subject}|${slug}`);
    return [
      ...(normal === 'allowed' || normal === 'none' ? [] : [`${t('hotfix.normally')} ${t(normalKey(normal))}`]),
      ...(isRuled ? [t('hotfix.hasRuling')] : []),
    ];
  };
  const set = (patch: Partial<HotfixDraft>) => onChange({ ...draft, ...patch });
  /** Power add-ons are many, and their names say little without the killer. */
  const ownerGroups: Partial<EntityPickerDialogProps> =
    subject === 'killer_power_addons'
      ? {
          groupOf: (slug) => {
            const key = getCatalog().powerAddons[slug]?.killerSlug;
            if (key === undefined) return undefined;
            const label = text.entity('killers', key);
            return { key, label, icon: <SubjectIcon category="killers" slug={key} label={label} className="h-6 w-6" /> };
          },
          groupOrder: (keys) => sortKillerSlugs(keys, gameLocale),
          filterOf: (query) => createPowerAddonFilter(query, candidates, gameLocale),
        }
      : {};

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <select
          value={subject}
          aria-label={t('hotfix.subject')}
          onChange={(e) => {
            const next = e.target.value as HotfixSubject;
            set({ subject: next, slugs: [], keep: [], ...(next === 'killers' && { verdict: 'banned' }) });
          }}
          className={`${inputClass} sm:max-w-xs`}
        >
          {(Object.keys(HOTFIX_SUBJECTS) as HotfixSubject[]).map((name) => (
            <option key={name} value={name}>
              {name === 'killers' ? t('hotfix.subject.killers') : text.subject(name)}
            </option>
          ))}
        </select>
        <PickerButton
          label={t('hotfix.choose', { category: text.subject(subject) })}
          category={subject}
          slugs={candidates}
          nameOf={(slug) => text.entity(subject, slug)}
          initial={slugs}
          hint={(slug) => hintOf(slug).join(' · ') || undefined}
          onAdd={(next) => set({ slugs: next })}
          {...ownerGroups}
        />
      </div>

      {slugs.length > 0 && (
        <ul className="space-y-1.5" aria-label={t('hotfix.chosen')}>
          {[...slugs]
            .sort((a, b) => compareNames(text.entity(subject, a), text.entity(subject, b), gameLocale))
            .map((slug) => (
              <ChosenEntry key={slug} draft={draft} slug={slug} state={state} step={step} onRemove={() => set({ slugs: toggled(slugs, slug) })} />
            ))}
        </ul>
      )}

      {subject === 'killers' ? (
        <p className="text-xs text-slate-400">{t('hotfix.killersNote')}</p>
      ) : (
        <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-200">
          <legend className="mb-1 font-semibold text-slate-400">{t('hotfix.verdict')}</legend>
          {(['banned', 'allowed'] as const).map((verdict) => (
            <label key={verdict} className="flex items-center gap-1.5">
              <input type="radio" checked={draft.verdict === verdict} onChange={() => set({ verdict })} />
              {t(`hotfix.verdict.${verdict}`)}
            </label>
          ))}
          <p className="basis-full text-slate-400">{t(`hotfix.verdictNote.${draft.verdict}`)}</p>
          {subject === 'survivor_items' && draft.verdict === 'allowed' && <p className="basis-full text-amber-200">{t('hotfix.itemAddonsNote')}</p>}
        </fieldset>
      )}

      {hasKillerScope(subject) && (
        <fieldset className="space-y-2 text-xs text-slate-200">
          <legend className="mb-1 font-semibold text-slate-400">{t('hotfix.scope')}</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-2">
            <label className="flex items-center gap-1.5">
              <input type="radio" checked={killers === null} onChange={() => set({ killers: null, keep: [] })} />
              {t('hotfix.scope.all')}
            </label>
            <label className="flex items-center gap-1.5">
              <input type="radio" checked={killers !== null} onChange={() => set({ killers: killers ?? [], keep: [] })} />
              {t('hotfix.scope.some')}
            </label>
          </div>
          {killers !== null && (
            <>
              <PickerButton
                label={t('hotfix.choose', { category: text.subject('killers') })}
                category="killers"
                slugs={allKillers}
                nameOf={(slug) => text.entity('killers', slug)}
                initial={killers}
                hint={(slug) => (isKillerAway(slug, state) ? t('hotfix.killerAway') : undefined)}
                onAdd={(next) => set({ killers: next })}
              />
              {killers.length > 0 && (
                <ul className="flex flex-wrap gap-1.5" aria-label={t('hotfix.scope.some')}>
                  {sortKillerSlugs(killers, gameLocale).map((slug) => {
                    const name = text.entity('killers', slug);
                    return (
                      <li key={slug} className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-950/20 px-2 py-1">
                        <SubjectIcon category="killers" slug={slug} label={name} className="h-6 w-6" />
                        <span className="font-semibold text-sky-100">{name}</span>
                        <button
                          type="button"
                          aria-label={t('hotfix.remove', { name })}
                          onClick={() => set({ killers: toggled(killers, slug) })}
                          className="rounded p-0.5 text-slate-400 hover:text-white"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </fieldset>
      )}

      {step.locals.length > 0 && <LocalRulings locals={step.locals} keep={draft.keep} state={state} onKeep={(keep) => set({ keep })} />}

      <label className="block text-xs font-semibold text-slate-400">
        {t('hotfix.reason')}
        <input
          value={draft.reason}
          maxLength={MAX_REASON}
          placeholder={t('hotfix.reasonPlaceholder')}
          onChange={(e) => set({ reason: e.target.value })}
          className={`mt-1 ${inputClass}`}
        />
      </label>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Managing what is in force
// ---------------------------------------------------------------------------

export type HotfixRequest = ({ change: HotfixChange } | { hotfix: null }) & { acknowledgeNewlyAllowed?: string };

export interface HotfixManagerProps {
  /** Names the ruleset or event, so that nothing of one ever shows up at another. */
  target: string;
  /** Reads and changes the rulings of one ruleset or event. Keep it stable between renders. */
  load: () => Promise<HotfixManagement>;
  /** Sends one edit of the state that `load` gave, and returns what to tell the person. */
  save: (state: HotfixManagement, request: HotfixRequest) => Promise<string>;
  onSaved: () => Promise<void> | void;
  canWrite: boolean;
  /** Everything that is not saved yet. The parent holds it, to ask before it gets lost. */
  edits: HotfixEdits;
  onEditsChange: React.Dispatch<React.SetStateAction<HotfixEdits>>;
  /** More fields for the save, shown in its bar: one compact row. */
  children?: React.ReactNode;
  /** What scrolls around it, which decides where the bar with the save stays in view. */
  placement?: HotfixPlacement;
}

/** `dialog`: a panel that scrolls by itself, with a padding of 1.25rem. */
export type HotfixPlacement = 'page' | 'dialog';

/** Someone else changed the rulings, or the version below them: what is shown has to be loaded again. */
const OUTDATED = new Set(['publish_conflict', 'event_conflict', 'hotfix_changed', 'hotfix_unchanged', 'no_hotfix']);

/**
 * The temporary rulings in force, with everything an organizer can do about them. Another target starts anew:
 * an answer that was on its way belongs to the one it was asked for.
 */
export const HotfixManager = (props: HotfixManagerProps): React.JSX.Element => <TargetHotfixManager key={props.target} {...props} />;

function TargetHotfixManager({ load, save, onSaved, canWrite, edits, onEditsChange, children, placement = 'page' }: HotfixManagerProps): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale, showToast } = useApp();
  const errorMessage = useErrorMessage();
  const confirm = useConfirm();
  const text = useHotfixText();
  const { busy, run } = useAction();
  const [state, setState] = useState<HotfixManagement | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [pending, setPending] = useState<{ review: PublicationReview; request: HotfixRequest; key: string; done?: () => void } | null>(null);
  const latest = useRef({ errorMessage, t, onEditsChange });
  latest.current = { errorMessage, t, onEditsChange };
  // Only the answer to the last question counts, and none once another target is open.
  const asked = useRef(0);
  const isOpen = useRef(true);

  const reload = useCallback(async () => {
    if (!isOpen.current) return;
    const question = ++asked.current;
    try {
      const next = await load();
      if (question !== asked.current) return;
      setState(next);
      latest.current.onEditsChange((each) => currentHotfixEdits(each, next));
      setFailed(null);
    } catch (error) {
      if (question !== asked.current) return;
      setFailed(latest.current.errorMessage(error, latest.current.t('common.loadFailed')));
    }
  }, [load]);

  useEffect(() => {
    isOpen.current = true;
    void reload();
    return () => {
      isOpen.current = false;
      asked.current += 1;
    };
  }, [reload]);

  if (failed) {
    return (
      <Notice tone="error" title={failed}>
        <Button onClick={() => void reload()}>{t('hotfix.retry')}</Button>
      </Notice>
    );
  }
  if (!state) return <Loading label={t('common.loading')} />;

  const submit = (key: string, request: HotfixRequest, done?: () => void) =>
    run(
      key,
      async () => {
        const message = await save(state, request);
        setPending(null);
        done?.();
        showToast(message, 'success');
        await reload();
        await onSaved();
      },
      {
        onError: (error) => {
          // Nobody is there to look at the review any more. The edits stay, and the message says that they wait.
          if (!isOpen.current) return false;
          const review = reviewToAcknowledge(error);
          setPending(review && { review, request, key, done });
          if (error instanceof ApiClientError && OUTDATED.has(error.code)) void reload();
          return review !== null;
        },
      },
    );

  const disabled = !canWrite || busy !== null;
  const { draft, added } = edits;
  const plan = planHotfix(edits, state);
  const isDraftComplete = isHotfixDraftComplete(draft);
  const rulings = groupRulings(state.rulings);
  const nothing = rulings.length === 0 && state.disabledKillers.length === 0 && !state.notes;
  const withoutReason = [...rulings, ...state.disabledKillers].filter(({ reason }) => !reason).length;

  const withdrawAll = async () => {
    const waiting = waitingDrafts(edits);
    const confirmed = await confirm({
      title: t('hotfix.withdrawAll'),
      body: t('hotfix.withdrawAllNote'),
      effects: [
        { text: t('hotfix.withdrawAllNow') },
        ...(waiting > 0 ? [{ text: t('hotfix.withdrawAllDrafts', { count: waiting }) }] : []),
      ],
      confirm: t('hotfix.withdrawAll'),
      danger: true,
    });
    if (confirmed) await submit('withdraw-all', { hotfix: null });
  };
  const discard = async () => {
    const confirmed = await confirm({ title: t('common.unsaved.title'), body: t('common.unsaved.note'), confirm: t('common.unsaved.discard'), danger: true });
    if (confirmed) onEditsChange(EMPTY_HOTFIX_EDITS);
  };
  const setDraft = (next: HotfixDraft) => onEditsChange((each) => ({ ...each, draft: next }));

  return (
    <div className="space-y-5">
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-100">{t('hotfix.current')}</h3>
          {!nothing && (
            <Button tone="danger" icon={Trash2} busy={busy === 'withdraw-all'} disabled={disabled} onClick={() => void withdrawAll()}>
              {t('hotfix.withdrawAll')}
            </Button>
          )}
        </div>
        {nothing && <p className="text-xs text-slate-400">{t('hotfix.none')}</p>}
        {withoutReason > 0 && <p className="text-xs text-amber-200">{t('hotfix.reasonsMissing', { count: withoutReason })}</p>}
        <EntriesInForce state={state} edits={edits} conflicts={plan.conflicts} disabled={disabled} onEditsChange={onEditsChange} />
      </section>

      <section className="space-y-3 border-t border-slate-800 pt-4">
        <h3 className="text-sm font-bold text-slate-100">{t('hotfix.new')}</h3>
        {added.length > 0 && (
          <ul className="space-y-2" aria-label={t('hotfix.added')}>
            {added.map((each, index) => (
              <AddedDraft
                key={index}
                draft={each}
                step={plan.steps[index]!}
                disabled={disabled}
                onEdit={
                  isHotfixDraftEmpty(draft)
                    ? () => onEditsChange((now) => ({ ...now, draft: each, added: now.added.filter((_, i) => i !== index) }))
                    : undefined
                }
                onRemove={() => onEditsChange((now) => ({ ...now, added: now.added.filter((_, i) => i !== index) }))}
              />
            ))}
          </ul>
        )}
        <fieldset disabled={disabled} className="min-w-0 space-y-3">
          <HotfixForm draft={draft} state={state} step={plan.steps.at(-1)!} onChange={setDraft} />
          <Button
            icon={Plus}
            disabled={!isDraftComplete || plan.tooMany !== undefined}
            onClick={() => onEditsChange((each) => ({ ...each, added: [...each.added, draft], draft: nextHotfixDraft(draft) }))}
          >
            {t('hotfix.addAnother')}
          </Button>
        </fieldset>
      </section>

      <HotfixSaveBar
        plan={plan}
        hasEdits={hasHotfixEdits(edits)}
        isIncomplete={!isHotfixDraftEmpty(draft) && !isDraftComplete}
        placement={placement}
        isLast={state.history.length === 0}
        busy={busy === 'apply'}
        disabled={disabled}
        onDiscard={() => void discard()}
        onSave={() => plan.change && void submit('apply', { change: plan.change }, () => onEditsChange((each) => afterHotfixSave(each, edits)))}
      >
        {children}
      </HotfixSaveBar>

      {state.history.length > 0 && (
        <details className="border-t border-slate-800 pt-4 text-xs text-slate-300">
          <summary className="cursor-pointer font-bold">{t('hotfix.history')}</summary>
          <HotfixHistory steps={state.history} />
        </details>
      )}

      {pending && (
        <PublicationReviewDialog
          review={pending.review}
          locale={gameLocale}
          busy={busy !== null}
          onConfirm={(token) => void submit(pending.key, { ...pending.request, acknowledgeNewlyAllowed: token }, pending.done)}
          onCancel={() => setPending(null)}
        />
      )}
    </div>
  );
}

/** Saves or discards everything that was prepared. It stays in view while there is something to save or to lose. */
export function HotfixSaveBar({
  plan,
  hasEdits,
  isIncomplete,
  placement,
  isLast,
  busy,
  disabled,
  onDiscard,
  onSave,
  children,
}: {
  plan: Pick<ReturnType<typeof planHotfix>, 'change' | 'count' | 'conflicts' | 'tooMany'>;
  hasEdits: boolean;
  /** The form holds a ruling that the save would leave out. */
  isIncomplete: boolean;
  placement: HotfixPlacement;
  /** Nothing follows it in the dialog, so that it rests on the lower edge. */
  isLast: boolean;
  busy: boolean;
  disabled: boolean;
  onDiscard: () => void;
  onSave: () => void;
  /** More fields for the save. */
  children?: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  const bar = useRef<HTMLElement>(null);
  // The button to discard goes away with the edits.
  useKeepFocus(bar);
  const { change, count, conflicts, tooMany } = plan;
  const frame =
    placement === 'dialog'
      ? // Browsers keep sticky parts inside the padding of what scrolls: the negative offset reaches its edge.
        `-mx-5 space-y-2 border-t bg-[#111623] px-5 py-3 ${isLast ? '-mb-5' : ''} ${
          hasEdits ? 'sticky -bottom-5 z-30 border-amber-500/60 shadow-[0_-8px_16px_-8px_rgb(0_0_0/0.6)]' : 'border-slate-800'
        }`
      : hasEdits
        ? `${BAR_CLASS} border-amber-500/60 bg-[#1b1a1e]/95`
        : `${BAR_BOX_CLASS} border-slate-800 bg-[#0b0f19]`;
  return (
    <section
      ref={bar}
      tabIndex={-1}
      aria-label={t('hotfix.bar')}
      // `styles.css` keeps what the keyboard reaches clear of it.
      data-save-bar={hasEdits ? placement : undefined}
      className={`${frame} focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400`}
    >
      <BarNotices>
        {isIncomplete && <p className="text-xs text-amber-200">{t('hotfix.draftIncomplete')}</p>}
        {tooMany !== undefined && (
          <p role="alert" className="text-xs text-rose-200">
            {t('hotfix.tooMany', { count: tooMany, max: MAX_HOTFIX_RULINGS })}
          </p>
        )}
        {conflicts.length > 0 && (
          <p role="alert" className="text-xs text-amber-200">
            {t('hotfix.reasonConflicts', { count: conflicts.length })}
          </p>
        )}
      </BarNotices>
      {children && <div className="px-1.5 sm:px-0">{children}</div>}
      <div className={BAR_ROW_CLASS}>
        <div className={BAR_STATE_CLASS}>
          <p role="status" className="font-bold text-slate-100">
            {count > 0 ? t('hotfix.changes', { count }) : t('hotfix.saveNone')}
          </p>
          <p className={BAR_HINT_CLASS}>{t('hotfix.saveNote')}</p>
        </div>
        {hasEdits && <BarButton icon={Undo2} label={t('hotfix.discard')} disabled={disabled} onClick={onDiscard} />}
        <BarButton
          tone="primary"
          icon={Flame}
          label={count > 0 ? t('hotfix.save', { count }) : t('common.save')}
          shortLabel={count > 0 ? t('hotfix.saveShort', { count }) : t('common.save')}
          busy={busy}
          disabled={disabled || !change}
          onClick={onSave}
        />
      </div>
    </section>
  );
}

/** Everything in force, to withdraw it or to edit its reason. Nothing is sent before the save. */
export function EntriesInForce({
  state,
  edits,
  conflicts: conflicting,
  disabled,
  onEditsChange,
}: {
  state: HotfixManagement;
  edits: HotfixEdits;
  /** Keys of the reasons that somebody else changed meanwhile. */
  conflicts: readonly string[];
  disabled: boolean;
  onEditsChange: React.Dispatch<React.SetStateAction<HotfixEdits>>;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const text = useHotfixText();
  const withdrawn = new Set(edits.withdraw);
  const conflicts = new Set(conflicting);
  const rulings = groupRulings(state.rulings);
  /** How entries are shown and edited, several at once if they say the same. */
  const entryProps = (entries: readonly ReasonEntry[]) => {
    const staying = entries.filter(({ key }) => !withdrawn.has(key));
    const texts = new Set(staying.map(({ key }) => edits.reasons[key]?.text));
    const keys = entries.map(({ key }) => key);
    return {
      reason: entries[0]!.reason,
      disabled,
      isWithdrawn: staying.length === 0,
      withdrawnCount: entries.length - staying.length,
      count: entries.length,
      edited: texts.size === 1 ? [...texts][0] : undefined,
      isWritten: hasWrittenReason(edits, staying),
      conflicts: keys.filter((key) => conflicts.has(key)).length,
      onWithdraw: () =>
        onEditsChange((each) => {
          const others = each.withdraw.filter((key) => !keys.includes(key));
          return { ...each, withdraw: staying.length === 0 ? others : [...others, ...keys] };
        }),
      onReason: (next: string | null) => onEditsChange((each) => (next === null ? dropReasons(each, staying) : writeReason(each, staying, next))),
      onOverwrite: () => onEditsChange((each) => overwriteReasons(each, staying)),
    };
  };

  return (
    <>
      <FoldedList
        items={rulings}
        limit={MAX_SHOWN_ENTRIES}
        needs={(group) => group.rulings.some((ruling) => conflicts.has(hotfixKey(ruling)))}
        className="space-y-2"
      >
        {(group) => {
          const label = [text.entity(group.category, group.slug), group.killers ? text.killerCount(group.killers) : text.scope(group)].filter(Boolean).join(' · ');
          const [first] = group.rulings;
          return (
            <ManagedEntry
              key={group.key}
              label={label}
              origin={sharedOrigin(group.rulings)}
              {...entryProps(group.rulings.map((ruling) => ({ key: hotfixKey(ruling), reason: ruling.reason })))}
              singles={
                group.rulings.length > 1 && (
                  <ul className="mt-2 space-y-2">
                    {text.sortKillers(group.rulings.map((ruling) => ({ ...ruling, killer: ruling.killer! }))).map((ruling) => (
                      <ManagedEntry
                        key={hotfixKey(ruling)}
                        label={`${text.entity(ruling.category, ruling.slug)} · ${text.entity('killers', ruling.killer)}`}
                        origin={ruling}
                        {...entryProps([{ key: hotfixKey(ruling), reason: ruling.reason }])}
                      >
                        <span className="font-semibold text-slate-100">{text.entity('killers', ruling.killer)}</span>
                        <RulingState ruling={ruling} />
                      </ManagedEntry>
                    ))}
                  </ul>
                )
              }
            >
              <RulingTitle ruling={group} />
              {group.rulings.length > 1 ? <GroupState rulings={group.rulings} /> : <RulingState ruling={first!} />}
            </ManagedEntry>
          );
        }}
      </FoldedList>
      <FoldedList
        items={text.sortKillers(state.disabledKillers)}
        limit={MAX_SHOWN_ENTRIES}
        needs={({ killer }) => conflicts.has(killerKey(killer))}
        className="space-y-2"
      >
        {(entry) => (
          <ManagedEntry
            key={killerKey(entry.killer)}
            label={text.entity('killers', entry.killer)}
            origin={entry}
            {...entryProps([{ key: killerKey(entry.killer), reason: entry.reason }])}
          >
            <Badge tone="bad">{t('hotfix.verdict.banned')}</Badge>
            <SubjectIcon category="killers" slug={entry.killer} label={text.entity('killers', entry.killer)} className="h-5 w-5" />
            <span className="font-semibold text-slate-100">{text.entity('killers', entry.killer)}</span>
            <span className="text-slate-400">{text.subject('killers')}</span>
            <RulingState ruling={entry} />
          </ManagedEntry>
        )}
      </FoldedList>
      {state.notes && (
        <ul>
          <ManagedEntry label={t('hotfix.notes')} origin={state.notes} {...entryProps([{ key: NOTES_KEY, reason: state.notes.reason }])}>
            <span className="font-semibold text-slate-100">{t('hotfix.notes')}</span>
            <span className="basis-full wrap-anywhere text-slate-300">{resolveLocalizedText(state.notes.text, gameLocale)}</span>
          </ManagedEntry>
        </ul>
      )}
    </>
  );
}

function useOriginText() {
  const { t, locale } = useI18n();
  return useCallback(
    (at: number, by: { username: string; displayName: string | null } | null) =>
      `${new Date(at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })} · ${by ? (by.displayName ?? by.username) : t('hotfix.unknownPerson')}`,
    [t, locale],
  );
}

/** A prepared ruling that waits for the save, with what it does to rulings in force. */
function AddedDraft({
  draft,
  step,
  disabled,
  onEdit,
  onRemove,
}: {
  draft: HotfixDraft;
  step: HotfixStep;
  disabled: boolean;
  /** Puts it back into the form, while that is free. */
  onEdit: (() => void) | undefined;
  onRemove: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const text = useHotfixText();
  const { subject, slugs, verdict, killers, reason } = draft;
  const names = text.list(slugs.map((slug) => text.entity(subject, slug)));
  const hasNoEffect = step.unchanged === hotfixDraftSize(draft) && step.withdrawn.length === 0;
  return (
    <li className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-dashed border-sky-500/50 bg-sky-950/20 p-3 text-xs">
      <div className="flex min-w-0 flex-[1_1_16rem] flex-wrap items-center gap-x-2 gap-y-1">
        <Badge tone="info">{t('hotfix.unsaved')}</Badge>
        <Badge tone={VERDICT_TONE[verdict]}>{t(`hotfix.verdict.${verdict}`)}</Badge>
        <span className="wrap-anywhere font-semibold text-slate-100">{names}</span>
        <span className="text-slate-400">
          {text.subject(subject)}
          {hasKillerScope(subject) && !killers && ` · ${t('hotfix.scope.all')}`}
        </span>
        {hasKillerScope(subject) && killers && (
          <KillerText killers={killers} locale={gameLocale} text={(killer) => t('hotfix.scope.killer', { killer })} className="text-slate-400" />
        )}
        {reason.trim() && <span className="basis-full wrap-anywhere text-slate-300">{reason.trim()}</span>}
        {step.withdrawn.length > 0 && (
          <div className="basis-full space-y-0.5 text-amber-200">
            <p>{t('hotfix.addedWithdraws')}</p>
            {groupRulings(step.withdrawn).map((group) => (
              <div key={group.key}>
                <KillerText killers={group.killers!} locale={gameLocale} text={(who) => `${text.entity(subject, group.slug)} (${who})`} />
              </div>
            ))}
          </div>
        )}
        {hasNoEffect && <span className="basis-full text-slate-400">{t('hotfix.addedNoEffect')}</span>}
        {step.superseded > 0 && <span className="basis-full text-amber-200">{t('hotfix.addedSuperseded', { count: step.superseded })}</span>}
      </div>
      <div className="flex flex-wrap gap-1.5">
        <Button icon={Pencil} disabled={disabled || !onEdit} aria-label={`${t('hotfix.editAdded')}: ${names}`} onClick={onEdit}>
          {t('hotfix.editAdded')}
        </Button>
        <Button tone="danger" icon={X} disabled={disabled} aria-label={t('hotfix.remove', { name: names })} onClick={onRemove}>
          {t('hotfix.removeAdded')}
        </Button>
      </div>
    </li>
  );
}

/** Who did something to several rulings, where that was one and the same step. */
function sharedOrigin(entries: readonly HotfixOrigin[]): HotfixOrigin {
  const shared = (field: keyof HotfixOrigin) => {
    const act = entries[0]?.[field] ?? null;
    return entries.every((entry) => entry[field]?.at === act?.at && entry[field]?.by?.username === act?.by?.username) ? act : null;
  };
  return { applied: shared('applied'), reasonEdited: shared('reasonEdited') };
}

function ManagedEntry({
  label,
  reason,
  origin,
  disabled,
  isWithdrawn,
  withdrawnCount,
  count,
  edited,
  isWritten,
  conflicts,
  onWithdraw,
  onReason,
  onOverwrite,
  singles,
  children,
}: {
  /** Names the entry for buttons that look the same on every one. */
  label: string;
  reason: string | undefined;
  origin: HotfixOrigin;
  disabled: boolean;
  /** Whether the next save withdraws it, or all that it stands for. */
  isWithdrawn: boolean;
  /** How many of the rulings it stands for will be withdrawn, and how many there are. */
  withdrawnCount: number;
  count: number;
  /** The reason being written, if any. Several entries have one only while it is the same for all of them. */
  edited: string | undefined;
  /** Whether somebody wrote on one of the reasons, and how many of them somebody else changed since. */
  isWritten: boolean;
  conflicts: number;
  onWithdraw: () => void;
  /** `null` leaves the reason as it is. */
  onReason: (text: string | null) => void;
  /** Saves the written reason in place of the one from somebody else. */
  onOverwrite: () => void;
  /** The entries that it stands for, to edit one by one. */
  singles?: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  const originText = useOriginText();
  const isGroup = count > 1;
  // What was written for single entries stays as it is until something is typed for all of them.
  const [isStarted, setStarted] = useState(false);
  const isWrittenInside = edited === undefined && isWritten;
  const conflictsInside = edited === undefined ? conflicts : 0;
  const isEditing = (edited !== undefined || (isStarted && isGroup)) && !isWithdrawn;
  const [isUnfolded, setUnfolded] = useUnfolded(conflictsInside > 0, isWrittenInside);
  // Only the field that was asked for: the ones of the single entries open together with it.
  const field = useRef<HTMLInputElement>(null);
  const isAskedFor = useRef(false);
  useEffect(() => {
    if (isEditing && isAskedFor.current) field.current?.focus();
    isAskedFor.current = false;
  }, [isEditing]);
  const toggleEditing = () => {
    if (isEditing) {
      setStarted(false);
      if (edited !== undefined) onReason(null);
      return;
    }
    isAskedFor.current = true;
    if (isWrittenInside) setStarted(true);
    else onReason(reason ?? '');
  };
  const reasonLabel = isEditing ? t('hotfix.keepReason') : isGroup ? t('hotfix.group.editReason', { count: count - withdrawnCount }) : t('hotfix.editReason');
  const withdrawLabel = isWithdrawn ? t('hotfix.undoWithdraw') : isGroup ? t('hotfix.group.withdraw', { count }) : t('hotfix.withdraw');
  return (
    <li className={`space-y-2 rounded-xl border p-3 text-xs ${isWithdrawn ? 'border-rose-500/45 bg-rose-950/20' : 'border-slate-800 bg-[#0b0f19]'}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className={`flex min-w-0 flex-[1_1_16rem] flex-wrap items-center gap-x-2 gap-y-1 ${isWithdrawn ? 'opacity-60' : ''}`}>{children}</div>
        <div className="flex flex-wrap gap-1.5">
          {!isWithdrawn && (
            <Button
              icon={isEditing ? Undo2 : Pencil}
              disabled={disabled}
              aria-label={`${reasonLabel}: ${label}`}
              onClick={toggleEditing}
            >
              {reasonLabel}
            </Button>
          )}
          <Button
            tone={isWithdrawn ? 'plain' : 'danger'}
            icon={isWithdrawn ? Undo2 : Trash2}
            disabled={disabled}
            aria-label={`${withdrawLabel}: ${label}`}
            onClick={onWithdraw}
          >
            {withdrawLabel}
          </Button>
        </div>
      </div>
      {isWithdrawn && <p className="font-semibold text-rose-200">{t('hotfix.willWithdraw')}</p>}
      {!isWithdrawn && withdrawnCount > 0 && <p className="font-semibold text-rose-200">{t('hotfix.group.someWithdrawn', { count: withdrawnCount })}</p>}
      {isEditing ? (
        <input
          ref={field}
          value={edited ?? reason ?? ''}
          maxLength={MAX_REASON}
          disabled={disabled}
          aria-label={`${t('hotfix.reason')}: ${label}`}
          onChange={(e) => {
            setStarted(false);
            onReason(e.target.value);
          }}
          className={inputClass}
        />
      ) : (
        <p className={reason ? 'wrap-anywhere text-slate-300' : 'text-amber-200'}>{reason ?? t('hotfix.reasonMissing')}</p>
      )}
      {isEditing && isWrittenInside && <p className="text-amber-200">{t('hotfix.group.overwrites')}</p>}
      {conflictsInside > 0 && (
        <div role="alert" className="space-y-1.5 rounded-lg border border-amber-500/40 bg-amber-950/25 p-2 text-amber-100">
          <p>{t('hotfix.group.conflict', { count: conflictsInside })}</p>
          {!isUnfolded && <Button onClick={() => setUnfolded(true)}>{t('hotfix.group.showConflict')}</Button>}
        </div>
      )}
      {conflicts > 0 && edited !== undefined && isEditing && (
        <div role="alert" className="space-y-1.5 rounded-lg border border-amber-500/40 bg-amber-950/25 p-2 text-amber-100">
          <p>{t('hotfix.reasonConflict')}</p>
          <p className="wrap-anywhere">{reason ?? t('hotfix.reasonMissing')}</p>
          <div className="flex flex-wrap gap-1.5">
            <Button disabled={disabled} onClick={() => onReason(null)}>
              {t('hotfix.reasonConflict.theirs')}
            </Button>
            <Button disabled={disabled} onClick={onOverwrite}>
              {t('hotfix.reasonConflict.mine')}
            </Button>
          </div>
        </div>
      )}
      {origin.applied && <p className="text-slate-400">{t('hotfix.appliedBy', { origin: originText(origin.applied.at, origin.applied.by) })}</p>}
      {origin.reasonEdited && (
        <p className="text-slate-400">{t('hotfix.reasonEditedBy', { origin: originText(origin.reasonEdited.at, origin.reasonEdited.by) })}</p>
      )}
      {singles && (
        <details open={isUnfolded} onToggle={(e) => setUnfolded(e.currentTarget.open)}>
          <summary className="cursor-pointer text-slate-300">{t('hotfix.group.single')}</summary>
          {singles}
        </details>
      )}
    </li>
  );
}

function HotfixHistory({ steps }: { steps: HotfixManagement['history'] }): React.JSX.Element {
  const { t } = useI18n();
  const text = useHotfixText();
  const originText = useOriginText();
  const { gameLocale } = useApp();
  const describe = (entry: HotfixLogEntry, killers?: string): string => {
    if (entry.change === 'notes') return t('hotfix.log.notes');
    if (!('category' in entry)) return t(`hotfix.log.${entry.change}`, { name: text.entity('killers', entry.killer) });
    const scope = killers === undefined ? text.scope(entry) : t('hotfix.scope.killer', { killer: killers });
    const name = `${text.entity(entry.category, entry.slug)}${scope ? ` (${scope})` : ''}`;
    return t(`hotfix.log.${entry.change}`, { name, verdict: t(`hotfix.verdict.${entry.verdict}`) });
  };
  return (
    <ol className="mt-2 space-y-2">
      {steps.map((step, index) => (
        <li key={index} className="rounded-lg border border-slate-800 p-2.5">
          <p className="text-slate-400">
            {originText(step.at, step.by)}
            {step.versionLabel && <span className="ml-2 font-mono">{step.versionLabel}</span>}
          </p>
          <FoldedList items={groupLogEntries(step.changes)} className="mt-1 list-disc space-y-0.5 pl-4">
            {({ entry, killers }, each) => (
              <li key={each}>
                {killers.length > 0 ? <KillerText killers={killers} locale={gameLocale} text={(who) => describe(entry, who)} /> : describe(entry)}
                {'reason' in entry && entry.reason && <span className="wrap-anywhere text-slate-400"> — {entry.reason}</span>}
              </li>
            )}
          </FoldedList>
          {step.changes.length === 0 && <p className="mt-1">{t('hotfix.log.unrecorded')}</p>}
        </li>
      ))}
    </ol>
  );
}

/** The temporary rulings of a published event. The project's files never change. */
export function EventHotfixDialog({
  event,
  onDone,
  onClose: onClosed,
}: {
  event: EphemeralEventItem;
  onDone: () => Promise<void> | void;
  onClose: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const panelRef = useRef<HTMLDivElement>(null);
  const [edits, setEdits] = useState(EMPTY_HOTFIX_EDITS);
  const isAtRisk = hasHotfixEdits(edits);
  const onClose = useConfirmedClose(isAtRisk, onClosed);
  // Closing is one way out. Leaving the page, a reload and a logout are others, and so are its tabs, which take the dialog along.
  useUnsavedInput({ label: isAtRisk ? t('hotfix.title') : null, parts: ['tab', 'view'] });
  useDialog(panelRef, true, onClose);
  const load = useCallback(() => getEventHotfix(event.id), [event.id]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" onClick={onClose}>
      <div
        ref={panelRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="event-hotfix-title"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90dvh] w-full max-w-3xl space-y-3 overflow-y-auto rounded-2xl border border-slate-800 bg-[#111623] p-5 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="event-hotfix-title" className="flex items-center gap-2 text-base font-bold text-slate-100">
            <Flame className="h-5 w-5 text-amber-400" />
            {t('hotfix.title')}
          </h2>
          <button type="button" onClick={onClose} aria-label={t('common.close')} className="rounded-lg p-1 text-slate-400 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="text-xs leading-relaxed text-slate-400">{t('hotfix.description')}</p>
        <HotfixManager
          target={event.id}
          load={load}
          save={async (state, request) => {
            await hotfixEphemeralEvent(event.id, { ...request, expectedRevision: state.revision });
            return t('hotfix.saved');
          }}
          onSaved={onDone}
          canWrite
          edits={edits}
          onEditsChange={setEdits}
          placement="dialog"
        />
      </div>
    </div>
  );
}
