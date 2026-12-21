import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { externalLinkHostname, Markdown, sanitizeMarkdownUrl } from '../src/components/Markdown.js';

describe('@rbd/web Markdown link hardening', () => {
  it('allows only fragment anchors and credential-free http(s) URLs', () => {
    expect(sanitizeMarkdownUrl('#section-1')).toBe('#section-1');
    expect(sanitizeMarkdownUrl('https://example.com/path?a=1')).toBe('https://example.com/path?a=1');
    expect(sanitizeMarkdownUrl('http://example.com')).toBe('http://example.com/');

    for (const blocked of [
      '',
      '   ',
      '/organizer?invite=secret',
      './relative',
      '../parent',
      '//evil.example/login',
      'mailto:user@example.com',
      'irc://irc.example/channel',
      'xmpp:user@example.com',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'https://discord.com@evil.example/login',
      'https://user:pass@evil.example/',
    ]) {
      expect(sanitizeMarkdownUrl(blocked), blocked).toBe('');
    }
  });

  it('normalizes IDN hostnames to punycode for display', () => {
    expect(externalLinkHostname('https://münchen.example/login')).toBe('xn--mnchen-3ya.example');
    expect(externalLinkHostname('#local')).toBeNull();
    expect(externalLinkHostname('https://discord.com@evil.example/')).toBeNull();
  });

  it('shows the hostname and icon for external links and strips blocked links', () => {
    const html = renderToStaticMarkup(
      React.createElement(Markdown, {
        text: [
          '[Log in with Discord](https://evil.example/phish)',
          '[Unicode](https://münchen.example/)',
          '[Jump](#changes)',
          '[Invite](/organizer?invite=abc)',
          '[Mail](mailto:test@example.com)',
          '[Spoof](https://discord.com@evil.example/login)',
        ].join('\n\n'),
      }),
    );

    expect(html).toContain('href="https://evil.example/phish"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
    expect(html).toContain('markdown-link-host');
    expect(html).toContain('evil.example');
    expect(html).toContain('<svg');
    expect(html).toContain('xn--mnchen-3ya.example');

    expect(html).toContain('<a href="#changes">Jump</a>');

    expect(html).not.toContain('href="/organizer?invite=abc"');
    expect(html).not.toContain('href="mailto:test@example.com"');
    expect(html).not.toContain('discord.com@evil.example');
    expect(html).toContain('class="markdown-blocked-link">Invite</span>');
    expect(html).toContain('class="markdown-blocked-link">Mail</span>');
    expect(html).toContain('class="markdown-blocked-link">Spoof</span>');
  });
});
