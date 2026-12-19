import React, { useId } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const REMARK_PLUGINS = [remarkGfm];

const COMPONENTS: Components = {
  // Shifted down so that organizer headings nest under the page's own headings.
  h1: 'h3',
  h2: 'h4',
  h3: 'h5',
  h4: 'h6',
  h5: 'h6',
  a: ({ node: _node, href, children, ...props }) =>
    href?.startsWith('#') ? (
      <a {...props} href={href}>
        {children}
      </a>
    ) : (
      <a {...props} href={href} target="_blank" rel="noopener noreferrer nofollow">
        {children}
      </a>
    ),
  // Remote images would leak visitors' addresses to third parties, so only the text is shown.
  img: ({ alt }) => (alt ? <span className="markdown-image">{alt}</span> : null),
  table: ({ node: _node, ...props }) => (
    <div className="markdown-table">
      <table {...props} />
    </div>
  ),
};

/** Organizer-written Markdown (GFM). Raw HTML is shown as text, never interpreted. */
export function Markdown({ text, lang }: { text: string; lang?: string }): React.JSX.Element {
  const id = useId();
  return (
    <div className="markdown" lang={lang}>
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        // Several documents share a page, so footnote anchors need distinct prefixes.
        remarkRehypeOptions={{ clobberPrefix: `${id}-` }}
        components={COMPONENTS}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
