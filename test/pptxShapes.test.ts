// PowerPoint imports: circles Canva draws as custom shapes, and bullets.
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LYRICS_OPTIONS } from '../src/shared/import/lyrics';
import { convertPptx } from '../src/shared/import/pptx';
import { presentationToDeck } from '../src/shared/pro/presentation';

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const rel = (id: string, type: string, target: string): string =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const rels = (...r: string[]): string => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${r.join('')}</Relationships>`;
const xfrm = (x: number, y: number, cx: number, cy: number): string => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;

/** A shape drawn from a path, filled dark, as Canva writes it. */
const freeform = (id: number, path: string): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Freeform ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(1000000, 1000000, 812800, 812800)}<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst><a:path w="812800" h="812800">${path}</a:path></a:pathLst></a:custGeom><a:solidFill><a:srgbClr val="222126"/></a:solidFill></p:spPr></p:sp>`;
// A circle: four quarter curves.
const CIRCLE =
  '<a:moveTo><a:pt x="0" y="406400"/></a:moveTo><a:cubicBezTo><a:pt x="0" y="181951"/><a:pt x="181951" y="0"/><a:pt x="406400" y="0"/></a:cubicBezTo><a:cubicBezTo><a:pt x="630849" y="0"/><a:pt x="812800" y="181951"/><a:pt x="812800" y="406400"/></a:cubicBezTo><a:cubicBezTo><a:pt x="812800" y="630849"/><a:pt x="630849" y="812800"/><a:pt x="406400" y="812800"/></a:cubicBezTo><a:cubicBezTo><a:pt x="181951" y="812800"/><a:pt x="0" y="630849"/><a:pt x="0" y="406400"/></a:cubicBezTo><a:close/>';
const SQUARE =
  '<a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="812800" y="0"/></a:lnTo><a:lnTo><a:pt x="812800" y="812800"/></a:lnTo><a:lnTo><a:pt x="0" y="812800"/></a:lnTo><a:close/>';

/** A text box whose paragraphs carry these paragraph properties. */
const list = (id: number, paras: Array<{ pPr: string; text: string }>, lstStyle = ''): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="List"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(600000, 3000000, 10000000, 3000000)}<a:prstGeom prst="rect"/></p:spPr><p:txBody><a:bodyPr/><a:lstStyle>${lstStyle}</a:lstStyle>${paras
    .map((p) => `<a:p>${p.pPr}<a:r><a:rPr lang="en-US"/><a:t>${p.text}</a:t></a:r></a:p>`)
    .join('')}</p:txBody></p:sp>`;

function pptx(shapes: string): Uint8Array {
  const files: Record<string, string> = {
    'ppt/presentation.xml': `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels(rel('rId2', 'slide', 'slides/slide1.xml')),
    'ppt/slides/slide1.xml': `<p:sld ${NS}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`,
    'ppt/slides/_rels/slide1.xml.rels': rels()
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)])));
}

const deckOf = (shapes: string, look: 'slideshow' | 'slides' = 'slideshow') =>
  presentationToDeck(convertPptx(pptx(shapes), 'T', { look, lyrics: DEFAULT_LYRICS_OPTIONS, saveMedia: () => '/x.png' }).presentation, 'd');

describe('PowerPoint shapes', () => {
  it('draws a custom shape made of four curves as a circle, and a straight-sided one as a rectangle', () => {
    // Leave out the slide's own background, which fills the whole slide.
    const graphics = deckOf(freeform(2, CIRCLE) + freeform(3, SQUARE)).slides[0].layout.graphics.filter((g) => g.width < 1920);
    expect(graphics.map((g) => (g.kind === 'shape' ? g.shape : g.kind))).toEqual(['ellipse', 'rectangle']);
  });
});

describe('PowerPoint bullets', () => {
  const words = (shapes: string, look: 'slideshow' | 'slides' = 'slideshow'): string => deckOf(shapes, look).slides[0].layout.boxes[0].text;

  it('puts the bullet in front of each point', () => {
    const shapes = list(4, [
      { pPr: '<a:pPr><a:buFont typeface="Arial"/><a:buChar char="•"/></a:pPr>', text: 'Rest is a gift' },
      { pPr: '<a:pPr><a:buChar char="–"/></a:pPr>', text: 'Rest is a rhythm' },
      { pPr: '<a:pPr><a:buNone/></a:pPr>', text: 'No bullet here' }
    ]);
    expect(words(shapes)).toBe('•  Rest is a gift\n–  Rest is a rhythm\nNo bullet here');
    expect(words(shapes, 'slides')).toBe('•  Rest is a gift\n–  Rest is a rhythm\nNo bullet here');
  });

  it('numbers points, starting again after an unnumbered one, and from where it says', () => {
    const num = (scheme: string, at = ''): string => `<a:pPr><a:buAutoNum type="${scheme}"${at}/></a:pPr>`;
    const shapes = list(4, [
      { pPr: num('arabicPeriod'), text: 'Believe' },
      { pPr: num('arabicPeriod'), text: 'Be rescued' },
      { pPr: num('arabicPeriod'), text: 'Respond' },
      { pPr: '<a:pPr><a:buNone/></a:pPr>', text: 'Then' },
      { pPr: num('alphaLcParenR'), text: 'one' },
      { pPr: num('alphaLcParenR'), text: 'two' },
      { pPr: num('romanUcPeriod', ' startAt="4"'), text: 'four' }
    ]);
    expect(words(shapes)).toBe('1.  Believe\n2.  Be rescued\n3.  Respond\nThen\na)  one\nb)  two\nIV.  four');
  });

  it('takes bullets from the text box’s list style, and draws a Wingdings bullet as a dot', () => {
    const style = '<a:lvl1pPr><a:buFont typeface="Wingdings"/><a:buChar char="§"/></a:lvl1pPr>';
    expect(words(list(4, [{ pPr: '', text: 'Grace' }], style))).toBe('•  Grace');
  });
});
