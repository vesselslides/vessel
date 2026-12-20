// PowerPoint text as it was laid out: each word's look, paragraph spacing and indents,
// empty paragraphs, shrinking only where PowerPoint shrinks, and cropped pictures.
import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { DEFAULT_LYRICS_OPTIONS } from '../src/shared/import/lyrics';
import { convertPptx, type PictureEdit } from '../src/shared/import/pptx';
import { presentationToDeck } from '../src/shared/pro/presentation';
import { setSlideBoxText, setTextStyle } from '../src/shared/pro/edit';
import { isRichText, parseRtf, richTextToRtf, type RtfParagraph } from '../src/shared/pro/richText';
import { rtfToPlainText } from '../src/shared/pro/rtf';

const NS =
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const rel = (id: string, type: string, target: string): string =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const rels = (...r: string[]): string => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${r.join('')}</Relationships>`;
const xfrm = (x: number, y: number, cx: number, cy: number): string => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;

/** A text box (not a placeholder) with this body: 1920 slide pixels across 960 points, so 2 pixels a point. */
const textBox = (body: string, bodyPr = '<a:bodyPr/>'): string =>
  `<p:sp><p:nvSpPr><p:cNvPr id="4" name="Text"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(600000, 600000, 10000000, 1000000)}<a:prstGeom prst="rect"/></p:spPr><p:txBody>${bodyPr}<a:lstStyle/>${body}</p:txBody></p:sp>`;
const run = (text: string, rPr = ''): string => `<a:r><a:rPr lang="en-US" ${rPr}/><a:t>${text}</a:t></a:r>`;

function pptx(shapes: string, slideRels: string[] = [], media: Record<string, Uint8Array> = {}): Uint8Array {
  const files: Record<string, Uint8Array> = {
    'ppt/presentation.xml': strToU8(`<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`),
    'ppt/_rels/presentation.xml.rels': strToU8(rels(rel('rId2', 'slide', 'slides/slide1.xml'))),
    'ppt/slides/slide1.xml': strToU8(`<p:sld ${NS}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`),
    'ppt/slides/_rels/slide1.xml.rels': strToU8(rels(...slideRels)),
    ...media
  };
  return zipSync(files);
}

const deckOf = (shapes: string, look: 'slideshow' | 'slides' = 'slideshow') =>
  presentationToDeck(convertPptx(pptx(shapes), 'T', { look, lyrics: DEFAULT_LYRICS_OPTIONS, saveMedia: () => '/x.png' }).presentation, 'd');
const boxOf = (shapes: string, look: 'slideshow' | 'slides' = 'slideshow') => deckOf(shapes, look).slides[0].layout.boxes[0];

describe('PowerPoint text keeps its looks', () => {
  it('keeps each run’s size and weight within a box', () => {
    const box = boxOf(textBox(`<a:p>${run('Jesus’ birth calls us to believe by faith; ', 'sz="4400" b="1"')}${run('not by sight, not by human mind.', 'sz="2200"')}</a:p>`));
    expect(box.text).toBe('Jesus’ birth calls us to believe by faith; not by sight, not by human mind.');
    expect(box.paragraphs?.[0].runs.map((r) => [r.sizePt, r.bold])).toEqual([
      [88, true],
      [44, false]
    ]);
    // The box as a whole has its first words' look.
    expect(box).toMatchObject({ sizePt: 88, bold: true });
  });

  it('keeps space between paragraphs, and bullets hanging in their indent', () => {
    const bullet = '<a:pPr marL="457200" indent="-342900"><a:buChar char="●"/></a:pPr>';
    const box = boxOf(
      textBox(
        `<a:p>${run('Ask yourself:', 'sz="2100"')}</a:p>` +
          `<a:p><a:pPr><a:spcBef><a:spcPts val="1200"/></a:spcBef></a:pPr>${run('Am I like Herod?', 'sz="2100"')}</a:p>` +
          `<a:p>${bullet}${run('Afraid to let go', 'sz="2100"')}</a:p>`
      )
    );
    // A tab after the bullet, where the words line up.
    expect(box.text).toBe('Ask yourself:\nAm I like Herod?\n●\tAfraid to let go');
    const [, second, third] = box.paragraphs!;
    // 12 points before: 24 pixels. Lines start 36 points in, the first 27 points to the left of that.
    expect(second.spaceBefore).toBe(24);
    expect(third).toMatchObject({ indent: 72, firstIndent: -54 });
    expect(third.runs[0].text).toBe('●\tAfraid to let go');
  });

  it('keeps empty paragraphs on slides, where they take room, but not in lyrics', () => {
    const body = `<a:p><a:endParaRPr sz="2300"/></a:p><a:p>${run('Kneel like the wise men', 'sz="2300"')}</a:p><a:p><a:endParaRPr/></a:p>`;
    expect(boxOf(textBox(body)).text).toBe('\nKneel like the wise men\n');
    // Even when every word looks the same: the empty line at the end lifts text anchored to the bottom.
    const same = `<a:p>${run('Herod', 'sz="2300"')}</a:p><a:p>${run('Hostility', 'sz="2300"')}</a:p><a:p><a:endParaRPr sz="2300"/></a:p>`;
    expect(boxOf(textBox(same)).text).toBe('Herod\nHostility\n');
    const lyrics = convertPptx(pptx(textBox(body)), 'T', { look: 'lyrics', lyrics: DEFAULT_LYRICS_OPTIONS }).presentation;
    expect(presentationToDeck(lyrics, 'l').slides.map((s) => s.text)).toEqual(['Kneel like the wise men']);
  });

  it('shrinks text to fit only where PowerPoint does', () => {
    const words = `<a:p>${run('Words')}</a:p>`;
    expect(boxOf(textBox(words, '<a:bodyPr><a:noAutofit/></a:bodyPr>')).shrink).toBe(false);
    expect(boxOf(textBox(words, '<a:bodyPr><a:normAutofit/></a:bodyPr>')).shrink).toBe(true);
    // Already shrunk by PowerPoint: shown at that size, not shrunk again.
    const saved = boxOf(textBox(`<a:p>${run('Words', 'sz="4000"')}</a:p>`, '<a:bodyPr><a:normAutofit fontScale="90000"/></a:bodyPr>'));
    expect(saved.shrink).toBe(false);
    expect(saved.sizePt).toBe(72);
    // Saying nothing is PowerPoint's "do not autofit".
    expect(boxOf(textBox(words)).shrink).toBe(false);
    // Slides themed for Vessel keep fitting their text.
    expect(boxOf(textBox(words, '<a:bodyPr><a:noAutofit/></a:bodyPr>'), 'slides').shrink).toBe(true);
  });

  it('keeps the looks when words are changed or the text is restyled', () => {
    const shapes = textBox(`<a:p>${run('Big ', 'sz="4400" b="1"')}${run('small', 'sz="2200"')}</a:p><a:p>${run('Second', 'sz="2200"')}</a:p>`);
    const p = convertPptx(pptx(shapes), 'T', { look: 'slideshow', lyrics: DEFAULT_LYRICS_OPTIONS }).presentation;
    const cueId = presentationToDeck(p, 'd').slides[0].cueId;
    // The second paragraph changes; the first keeps its two sizes.
    const edited = presentationToDeck(setSlideBoxText(p, cueId, 0, 'Big small\nChanged'), 'd').slides[0].layout.boxes[0];
    expect(edited.text).toBe('Big small\nChanged');
    expect(edited.paragraphs?.[0].runs.map((r) => r.sizePt)).toEqual([88, 44]);
    expect(edited.paragraphs?.[1].runs.map((r) => [r.text, r.sizePt])).toEqual([['Changed', 44]]);
    // Restyled half as big, in another font: the sizes stay in proportion.
    const restyled = presentationToDeck(setTextStyle(p, { scale: 0.5, font: 'Georgia' }), 'd').slides[0].layout.boxes[0];
    expect(restyled.paragraphs?.[0].runs.map((r) => [r.font, r.sizePt])).toEqual([
      ['Georgia', 44],
      ['Georgia', 22]
    ]);
  });
});

describe('Rich text RTF', () => {
  const paragraphs: RtfParagraph[] = [
    { align: 'left', runs: [{ text: 'Belen', font: 'Arial', sizePt: 28, color: [0, 0, 0], bold: true }] },
    {
      align: 'left',
      spaceBeforePt: 24,
      indentPt: 72,
      firstIndentPt: -50,
      runs: [
        { text: '●\t', font: 'Arial', sizePt: 28, color: [0, 0, 0] },
        { text: 'In Spain, a Belén is a ', font: 'Arial', sizePt: 28, color: [0, 0, 0] },
        { text: 'nativity', font: 'Arial', sizePt: 28, color: [200, 30, 30], italic: true }
      ]
    },
    { align: 'center', lineMultiple: 1.5, runs: [{ text: '', font: 'Arial', sizePt: 20, color: [0, 0, 0] }] }
  ];

  it('reads back what it writes, and its words as plain text', () => {
    const rtf = richTextToRtf(paragraphs);
    const back = parseRtf(rtf);
    expect(back).toEqual([
      paragraphs[0],
      { ...paragraphs[1], runs: [{ ...paragraphs[1].runs[0], text: '●\tIn Spain, a Belén is a ' }, paragraphs[1].runs[2]] },
      paragraphs[2]
    ]);
    expect(rtfToPlainText(rtf)).toBe('Belen\n●\tIn Spain, a Belén is a nativity');
    expect(isRichText(back)).toBe(true);
  });

  it('counts text with one look as plain', () => {
    expect(isRichText([{ align: 'center', runs: [{ text: 'Amazing grace', font: 'Arial', sizePt: 72, color: [255, 255, 255] }] }])).toBe(false);
  });
});

describe('Cropped and mirrored PowerPoint pictures', () => {
  const picture = (srcRect: string, frame: string): string =>
    `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId5"/>${srcRect}<a:stretch/></p:blipFill><p:spPr>${frame}<a:prstGeom prst="rect"/></p:spPr></p:pic>`;
  const editsOf = (shapes: string): Array<PictureEdit | undefined> => {
    const edits: Array<PictureEdit | undefined> = [];
    convertPptx(pptx(shapes, [rel('rId5', 'image', '../media/image1.png')], { 'ppt/media/image1.png': new Uint8Array([137, 80, 78, 71]) }), 'T', {
      look: 'slideshow',
      lyrics: DEFAULT_LYRICS_OPTIONS,
      saveMedia: (_p, _d, edit) => {
        edits.push(edit);
        return '/x.png';
      }
    });
    return edits;
  };

  it('asks for the picture cropped as PowerPoint shows it', () => {
    const pic = picture('<a:srcRect l="5908" t="21684" r="3059" b="3800"/>', xfrm(434285, 1547119, 4682076, 2985674));
    expect(editsOf(pic)).toEqual([{ crop: { left: 0.05908, top: 0.21684, right: 0.03059, bottom: 0.038 } }]);
  });

  it('asks for the picture mirrored, by itself or by its group', () => {
    const flipped = picture('', '<a:xfrm flipH="1"><a:off x="0" y="0"/><a:ext cx="1000" cy="1000"/></a:xfrm>');
    expect(editsOf(flipped)).toEqual([{ flipH: true }]);
    expect(editsOf(picture('', xfrm(0, 0, 1000, 1000)))).toEqual([undefined]);
    // A mirrored group mirrors its pictures, and one mirrored inside it comes out as it was.
    const group = (inner: string): string =>
      `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="3" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm flipV="1"><a:off x="0" y="0"/><a:ext cx="2000" cy="2000"/><a:chOff x="0" y="0"/><a:chExt cx="2000" cy="2000"/></a:xfrm></p:grpSpPr>${inner}</p:grpSp>`;
    expect(editsOf(group(picture('', xfrm(0, 0, 1000, 1000))))).toEqual([{ flipV: true }]);
    expect(editsOf(group(picture('', '<a:xfrm flipV="1"><a:off x="0" y="0"/><a:ext cx="1000" cy="1000"/></a:xfrm>')))).toEqual([undefined]);
  });

  it('puts a picture in a mirrored group on the other side', () => {
    const inner = picture('', xfrm(0, 0, 500, 500));
    const shapes = `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="3" name="Group"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm flipH="1"><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/><a:chOff x="0" y="0"/><a:chExt cx="12192000" cy="6858000"/></a:xfrm></p:grpSpPr>${inner}</p:grpSp>`;
    const deck = presentationToDeck(
      convertPptx(pptx(shapes, [rel('rId5', 'image', '../media/image1.png')], { 'ppt/media/image1.png': new Uint8Array([137, 80, 78, 71]) }), 'T', {
        look: 'slideshow',
        lyrics: DEFAULT_LYRICS_OPTIONS,
        saveMedia: () => '/x.png'
      }).presentation,
      'd'
    );
    const [g] = deck.slides[0].layout.graphics;
    // 500 EMU in from the right edge of a slide 1920 pixels across.
    expect(g.x + g.width).toBeCloseTo(1920, 0);
  });
});
