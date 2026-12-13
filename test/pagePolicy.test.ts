// Every page that draws slides must be allowed to load Vessel's own fonts
// (Documents/Vessel/Fonts, served as vessel-media:), or they fail without a word.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const policy = (page: string): Record<string, string[]> => {
  const html = readFileSync(join(__dirname, '../src/renderer', page), 'utf8');
  const content = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? '';
  return Object.fromEntries(
    content
      .split(';')
      .map((d) => d.trim().split(/\s+/))
      .filter((d) => d[0])
      .map(([name, ...sources]) => [name, sources])
  );
};

describe('Page security policy', () => {
  it.each(['index.html', 'output.html', 'print.html', 'stage.html', 'stream.html'])('%s lets Vessel’s fonts load', (page) => {
    expect(policy(page)['font-src']).toEqual(expect.arrayContaining(["'self'", 'vessel-media:']));
  });
});
