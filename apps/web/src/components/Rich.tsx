import React from 'react';
import { useI18n } from '../i18n';

/** A translated message with elements in its placeholders, in the word order of the language. */
export function Rich({ message, values }: { message: string; values: Record<string, React.ReactNode> }): React.JSX.Element {
  const { t } = useI18n();
  // Every other part is the name of a placeholder.
  const parts = t(message).split(/\{\{(\w+)\}\}/);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? <React.Fragment key={index}>{values[part]}</React.Fragment> : part && <span key={index}>{part}</span>,
      )}
    </>
  );
}
