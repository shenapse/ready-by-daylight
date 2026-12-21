import React, { useId } from 'react';
import { ExternalLink } from 'lucide-react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const REMARK_PLUGINS = [remarkGfm];

/** Allows only fragment anchors (`#...`) and credential-free `http:` / `https:` URLs. */
export function sanitizeMarkdownUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('#')) return trimmed;
  if (!/^https?:\/\//i.test(trimmed)) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username !== '' || parsed.password !== '') return '';
    return parsed.href;
  } catch {
    return '';
  }
}

/** Extracts the hostname (punycode-normalized by `URL`) for an allowed external link. */
export function externalLinkHostname(href: string | undefined): string | null {
  if (!href || href.startsWith('#')) return null;
  const safe = sanitizeMarkdownUrl(href);
  if (!safe) return null;
  try {
    return new URL(safe).hostname || null;
  } catch {
    return null;
  }
}

const COMPONENTS: Components = {
  // Shifted down so that organizer headings nest under the page's own headings.
  h1: 'h3',
  h2: 'h4',
  h3: 'h5',
  h4: 'h6',
  h5: 'h6',
  a: ({ node: _node, href, children, ...props }) => {
    if (!href) {
      return <span className="markdown-blocked-link">{children}</span>;
    }
    if (href.startsWith('#')) {
      return (
        <a {...props} href={href}>
          {children}
        </a>
      );
    }
    const host = externalLinkHostname(href);
    if (!host) {
      return <span className="markdown-blocked-link">{children}</span>;
    }
    return (
      <a
        {...props}
        href={href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        title={href}
        className="markdown-external-link"
      >
        {children}
        <span className="markdown-link-host">
          <ExternalLink className="markdown-link-icon" aria-hidden="true" />
          <span>{host}</span>
        </span>
      </a>
    );
  },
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
        urlTransform={sanitizeMarkdownUrl}
        // Several documents share a page, so footnote anchors need distinct prefixes.
        remarkRehypeOptions={{ clobberPrefix: `${id}-` }}
        components={COMPONENTS}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
