import { useState } from 'react';
import {
  applySettingsPatch,
  continueSettingsEdit,
  type Settings,
  type SettingsEdit,
  type SettingsPatch,
  settingsPatch,
  type ShownSettings,
  startSettingsEdit,
} from './rulesetSettings';

/**
 * The edit of the settings in a form. Only the changes are kept, so that they survive a reload without hiding
 * what somebody else saved. Without live settings there is nothing to edit.
 */
export function useSettingsEdit<T extends Settings & { id: string }>(
  live: T | null,
): {
  shown: ShownSettings | null;
  patch: SettingsPatch;
  isChanged: boolean;
  /** What was live when the edit began. */
  seen: T | null;
  change: (next: Partial<ShownSettings>) => void;
  discard: () => void;
} {
  const [state, setState] = useState<SettingsEdit<T> | null>(() => live && startSettingsEdit(live));
  let edit = state;
  if ((state?.live ?? null) !== live) {
    edit = live && (state ? continueSettingsEdit(state, live) : startSettingsEdit(live));
    setState(edit);
  }
  const shown = edit && applySettingsPatch(edit.live, edit.patch);
  const patch = edit?.patch ?? {};
  return {
    shown,
    patch,
    isChanged: Object.keys(patch).length > 0,
    seen: edit?.seen ?? null,
    change: (next) => edit && shown && setState({ ...edit, patch: settingsPatch(edit.live, { ...shown, ...next }) }),
    discard: () => setState(live && startSettingsEdit(live)),
  };
}
