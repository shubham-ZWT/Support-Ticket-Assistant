import { describe, expect, it } from 'vitest';
import { normalizeOrigin, originAllowed } from '../src/lib/origin';

describe('normalizeOrigin', () => {
  it('lower-cases and strips trailing slashes', () => {
    expect(normalizeOrigin('https://Example.com/')).toBe('https://example.com');
    expect(normalizeOrigin('http://localhost:3000')).toBe('http://localhost:3000');
  });
  it('accepts a leading wildcard subdomain', () => {
    expect(normalizeOrigin('https://*.webflow.io')).toBe('https://*.webflow.io');
  });
  it.each(['example.com', 'https://example.com/path', 'https://*', 'https://exa*mple.com', 'ftp://example.com', 'https://', '*.example.com', 'javascript:alert(1)'])(
    'rejects %s',
    (v) => expect(normalizeOrigin(v)).toBeNull(),
  );
});

describe('originAllowed', () => {
  it('matches exact origins only', () => {
    expect(originAllowed('https://shop.example.com', ['https://shop.example.com'])).toBe(true);
    expect(originAllowed('https://shop.example.com', ['https://example.com'])).toBe(false);
    expect(originAllowed('http://shop.example.com', ['https://shop.example.com'])).toBe(false);
    expect(originAllowed('https://shop.example.com:8443', ['https://shop.example.com'])).toBe(false);
  });
  it('is case-insensitive on the presented origin', () => {
    expect(originAllowed('https://Shop.Example.com', ['https://shop.example.com'])).toBe(true);
  });
  it('wildcards match subdomains but not the bare domain or look-alikes', () => {
    const allowed = ['https://*.webflow.io'];
    expect(originAllowed('https://my-site.webflow.io', allowed)).toBe(true);
    expect(originAllowed('https://a.b.webflow.io', allowed)).toBe(true);
    expect(originAllowed('https://webflow.io', allowed)).toBe(false);
    expect(originAllowed('https://evilwebflow.io', allowed)).toBe(false);
    expect(originAllowed('https://webflow.io.evil.com', allowed)).toBe(false);
    expect(originAllowed('http://my-site.webflow.io', allowed)).toBe(false);
  });
  it('nothing is allowed by an empty list', () => {
    expect(originAllowed('https://example.com', [])).toBe(false);
  });
});
