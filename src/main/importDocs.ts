// Import PowerPoint, Word, OpenDocument, RTF and text files as presentations.
import { app, nativeImage } from 'electron';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { docxToText, odtToText, rtfDocumentToText, textFileToText, type DocumentText } from '../shared/import/documents';
import { CONVERTED_SLIDES, extensionOf, sourceOf, UNSUPPORTED_DOCUMENTS, type DocumentImportReport, type ImportOptions } from '../shared/import';
import { lyricsToPresentation } from '../shared/import/lyrics';
import { convertPptx, type PictureEdit } from '../shared/import/pptx';
import { serializePresentation } from '../shared/pro/presentation';
import { convertToPptx } from './convertSlides';
import { addFontBytes } from './fonts';
import type { OpenedFile } from '../shared/types';

const safe = (name: string): string => name.replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '_') || 'Imported';

/** A new folder under Documents/Vessel/Imported Media, so pictures from two files never mix. */
function newMediaFolder(name: string): string {
  const base = join(app.getPath('documents'), 'Vessel', 'Imported Media', safe(name));
  let dir = base;
  for (let n = 2; existsSync(dir); n++) dir = `${base} ${n}`;
  return dir;
}

const READERS: Record<string, (bytes: Uint8Array) => DocumentText> = {
  docx: docxToText,
  odt: odtToText,
  rtf: rtfDocumentToText
};

/** A picture as PowerPoint shows it, cropped and mirrored, or null if it can't be changed here. */
function editedPicture(data: Uint8Array, edit: PictureEdit): { data: Buffer; ext: 'png' | 'jpg' | 'svg' } | null {
  if (isSvg(data)) return edit.crop ? null : mirroredSvg(data, edit);
  let image = nativeImage.createFromBuffer(Buffer.from(data));
  if (image.isEmpty()) return null;
  const crop = edit.crop;
  if (crop) {
    const { width, height } = image.getSize();
    const x = Math.round(width * crop.left);
    const y = Math.round(height * crop.top);
    const w = Math.round(width * (1 - crop.left - crop.right));
    const h = Math.round(height * (1 - crop.top - crop.bottom));
    if (w < 1 || h < 1) return null;
    image = image.crop({ x, y, width: w, height: h });
  }
  if (edit.flipH || edit.flipV) image = mirrored(image, !!edit.flipH, !!edit.flipV);
  // Photos stay JPEG; anything that may be see-through stays PNG.
  const jpeg = data[0] === 0xff && data[1] === 0xd8;
  return jpeg ? { data: image.toJPEG(92), ext: 'jpg' } : { data: image.toPNG(), ext: 'png' };
}

function mirrored(image: Electron.NativeImage, flipH: boolean, flipV: boolean): Electron.NativeImage {
  const { width, height } = image.getSize();
  const from = image.toBitmap();
  const to = Buffer.alloc(from.length);
  for (let y = 0; y < height; y++) {
    const ty = flipV ? height - 1 - y : y;
    for (let x = 0; x < width; x++) {
      const tx = flipH ? width - 1 - x : x;
      from.copy(to, (ty * width + tx) * 4, (y * width + x) * 4, (y * width + x) * 4 + 4);
    }
  }
  return nativeImage.createFromBitmap(to, { width, height });
}

function isSvg(data: Uint8Array): boolean {
  const head = Buffer.from(data.subarray(0, 512)).toString('utf8');
  return /<svg[\s>]/i.test(head) || (/^\s*<\?xml/.test(head) && /<svg/i.test(Buffer.from(data).toString('utf8')));
}

/** SVG artwork, mirrored: drawn inside an outer SVG that turns it over. */
function mirroredSvg(data: Uint8Array, edit: PictureEdit): { data: Buffer; ext: 'svg' } | null {
  const text = Buffer.from(data).toString('utf8');
  const root = /<svg\b[^>]*>/i.exec(text)?.[0];
  if (!root) return null;
  const attr = (name: string): string | undefined => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(root)?.[1];
  const box = attr('viewBox')?.trim().split(/[\s,]+/).map(Number);
  const width = parseFloat(attr('width') ?? '') || box?.[2];
  const height = parseFloat(attr('height') ?? '') || box?.[3];
  if (!width || !height) return null;
  const turn = `translate(${edit.flipH ? width : 0} ${edit.flipV ? height : 0}) scale(${edit.flipH ? -1 : 1} ${edit.flipV ? -1 : 1})`;
  const inner = `data:image/svg+xml;base64,${Buffer.from(data).toString('base64')}`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<g transform="${turn}"><image width="${width}" height="${height}" preserveAspectRatio="none" href="${inner}" xlink:href="${inner}"/></g></svg>`;
  return { data: Buffer.from(svg), ext: 'svg' };
}

export async function importDocumentFile(path: string, opts: ImportOptions): Promise<OpenedFile> {
  const ext = extensionOf(path);
  if (UNSUPPORTED_DOCUMENTS[ext]) throw new Error(UNSUPPORTED_DOCUMENTS[ext]);
  const source = sourceOf(path);
  if (!source) throw new Error('Vessel can’t import this kind of file.');
  const name = basename(path, extname(path));

  if (source === 'PowerPoint' || source === 'Keynote') {
    // Keynote and older PowerPoint files are saved as .pptx by an app on this computer first.
    const bytes = CONVERTED_SLIDES.includes(ext) ? await convertToPptx(path) : new Uint8Array(await readFile(path));
    let folder: string | null = null;
    const saved = new Map<string, string>();
    const fonts: Array<{ family: string; data: Uint8Array; ext: 'ttf' | 'otf'; bold: boolean; italic: boolean }> = [];
    const { presentation, report } = convertPptx(bytes, name, {
      look: opts.pptxAs,
      source,
      lyrics: opts,
      saveFont: (family, font) => fonts.push({ family, ...font }),
      saveMedia: (zipPath, data, edit) => {
        const key = edit ? `${zipPath}#${JSON.stringify(edit)}` : zipPath;
        const known = saved.get(key);
        if (known) return known;
        folder ??= newMediaFolder(name);
        mkdirSync(folder, { recursive: true });
        const cut = edit ? editedPicture(data, edit) : null;
        const file = safe(basename(zipPath));
        // A cropped or mirrored copy is a picture of its own, beside the original if that's used too.
        const target = join(folder, cut ? `${file.replace(/\.[^.]+$/, '')}-${edit?.crop ? 'cropped' : 'mirrored'}-${saved.size + 1}.${cut.ext}` : file);
        writeFileSync(target, cut ? cut.data : data);
        saved.set(key, target);
        return target;
      }
    });
    // Fonts the file carries go in Vessel's fonts folder, so it looks right where they aren't installed.
    for (const f of fonts) {
      const both = f.bold && f.italic;
      await addFontBytes(f.family, f.data, f.ext, {
        source: 'embedded',
        from: name,
        // A family with several faces needs each one's weight; a single face serves them all.
        ...(fonts.filter((x) => x.family === f.family).length > 1 ? { weight: f.bold ? 700 : 400, italic: f.italic || both || undefined } : {})
      });
    }
    const documentReport: DocumentImportReport = {
      source,
      look: opts.pptxAs,
      slides: report.slides,
      groups: report.groups,
      repeats: report.lyrics?.repeats ?? 0,
      pictures: report.pictures,
      hiddenSlides: report.hiddenSlides,
      speakerNotes: report.notes,
      removedChordLines: report.lyrics?.removedChordLines ?? 0,
      chords: report.lyrics?.chords ?? 0,
      ...(report.lyrics?.key ? { key: report.lyrics.key } : {}),
      ccli: report.lyrics?.ccli ?? false,
      skipped: report.skipped,
      ...(opts.pptxAs === 'slideshow' ? { clicks: report.clicks ?? 0, stillEffects: report.stillEffects ?? 0 } : {}),
      ...(report.embeddedFonts ? { embeddedFonts: report.embeddedFonts } : {})
    };
    return { path, bytes: serializePresentation(presentation), documentReport };
  }

  const bytes = new Uint8Array(await readFile(path));
  const doc = (READERS[ext] ?? textFileToText)(bytes);
  if (!doc.text.trim()) throw new Error('There are no words in this file.');
  const { presentation, report } = lyricsToPresentation(name, doc.text, opts, doc.title);
  if (!report.slides) throw new Error('No lyrics were found in this file.');
  const documentReport: DocumentImportReport = {
    source,
    look: 'lyrics',
    slides: report.slides,
    groups: report.groups,
    repeats: report.repeats,
    pictures: 0,
    hiddenSlides: 0,
    speakerNotes: 0,
    removedChordLines: report.removedChordLines,
    chords: report.chords,
    ...(report.key ? { key: report.key } : {}),
    ccli: report.ccli,
    skipped: {}
  };
  return { path, bytes: serializePresentation(presentation), documentReport };
}
