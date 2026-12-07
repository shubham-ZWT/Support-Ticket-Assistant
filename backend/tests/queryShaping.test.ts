import { describe, expect, it } from 'vitest';
import { detectFacet, stripBrand } from '../src/retrieval/queryShaping';

describe('stripBrand', () => {
  it('removes the brand name in the ways customers type it, with or without a domain ending', () => {
    expect(stripBrand('Who founded MedGrowthEngine.ai?', 'Medgrowth Engine')).toBe('Who founded ?');
    expect(stripBrand('who founded medgrowth engine', 'Medgrowth Engine')).toBe('who founded');
    expect(stripBrand('Who runs ZealousWeb?', 'ZealousWeb Technologies')).toBe('Who runs ?');
  });
  it('returns null when nothing changes or only filler words would be left', () => {
    expect(stripBrand('How do refunds work?', 'Medgrowth Engine')).toBeNull();
    expect(stripBrand('What is MedGrowthEngine.ai?', 'Medgrowth Engine')).toBeNull();
  });
  it('does not strip part of a longer word', () => {
    expect(stripBrand('Acmeville pricing', 'Acme Cloud')).toBeNull();
  });
});

describe('detectFacet', () => {
  it('recognises company-facts questions', () => {
    expect(detectFacet('Who founded MedGrowthEngine.ai?')?.name).toBe('leadership');
    expect(detectFacet('Who is the CEO?')?.name).toBe('leadership');
    expect(detectFacet('What is your office address?')?.name).toBe('contact');
    expect(detectFacet('Tell me about your company')?.name).toBe('about');
  });
  it('leaves ordinary product questions alone', () => {
    expect(detectFacet('How does the SEO system work?')).toBeNull();
    expect(detectFacet('Who can benefit from the platform?')).toBeNull();
  });
});
