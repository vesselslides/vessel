// Rich slide text: paragraphs of styled runs, read from and written as RTF.
// Text from PowerPoint keeps each word's size, weight and colour, and each paragraph's
// spacing and indents. Text with a single look still uses plainTextToRtf (rtf.ts).
import { CP1252, DEFAULT_RTF_STYLE, SKIP_DESTINATIONS, escapeRtf } from './rtf';

/** Words with one look. Sizes and spacing are in the same points as RtfStyle.sizePt. */
export interface RtfRun {
  text: string;
  font: string;
  sizePt: number;
  color: [number, number, number];
  bold?: boolean;
  italic?: boolean;
  letterSpacingPt?: number;
}

export interface RtfParagraph {
  align: 'left' | 'center' | 'right';
  lineMultiple?: number;
  lineExactPt?: number;
  spaceBeforePt?: number;
  spaceAfterPt?: number;
  /** Where the paragraph's lines start, and its first line relative to that (negative hangs, as a bullet does). */
  indentPt?: number;
  firstIndentPt?: number;
  /** At least one run; an empty paragraph has one empty run, for its height. */
  runs: RtfRun[];
}

type CharState = { font: number; fs: number; cf: number; b: boolean; i: boolean; expnd: number };
type ParaState = Omit<RtfParagraph, 'runs'>;

const plainPara = (): ParaState => ({ align: DEFAULT_RTF_STYLE.align });
const NO_CHARS: CharState = { font: -1, fs: 0, cf: -1, b: false, i: false, expnd: 0 };

/** Read RTF as paragraphs of styled runs. */
export function parseRtf(input: Uint8Array | string): RtfParagraph[] {
  const rtf = typeof input === 'string' ? input : new TextDecoder('latin1').decode(input);
  const fonts = new Map<number, string>();
  const table = /\{\\fonttbl(.*?)\}\s*\n?\{?\\colortbl|\{\\fonttbl((?:[^{}]|\{[^{}]*\})*)\}/s.exec(rtf);
  for (const m of (table?.[1] ?? table?.[2] ?? '').matchAll(/\\f(\d+)[^;]*?(?:\\fcharset\d+)?\s*([^;\\{}]+);/g)) fonts.set(Number(m[1]), m[2].trim());
  const colorTable = /\\colortbl\s*;?([^}]*)\}/.exec(rtf)?.[1] ?? '';
  const colors = [...colorTable.matchAll(/\\red(\d+)\\green(\d+)\\blue(\d+)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])] as [number, number, number]);
  const firstFont = fonts.values().next().value ?? DEFAULT_RTF_STYLE.font;

  const out: RtfParagraph[] = [];
  type Frame = { skip: boolean; uc: number; c: CharState };
  const stack: Frame[] = [{ skip: false, uc: 1, c: { ...NO_CHARS } }];
  const top = (): Frame => stack[stack.length - 1];
  let para: ParaState = plainPara();
  let runs: RtfRun[] = [];
  let pendingSkip = 0;
  // A paragraph started (\\pard) but not yet ended: the last one may be empty, and still a line.
  let open = false;

  const runOf = (c: CharState, text: string): RtfRun => {
    const color = c.cf > 0 ? colors[c.cf - 1] : colors[0];
    return {
      text,
      font: fonts.get(c.font) ?? firstFont,
      sizePt: c.fs ? c.fs / 2 : DEFAULT_RTF_STYLE.sizePt,
      color: color ?? DEFAULT_RTF_STYLE.color,
      ...(c.b ? { bold: true } : {}),
      ...(c.i ? { italic: true } : {}),
      ...(c.expnd ? { letterSpacingPt: c.expnd / 20 } : {})
    };
  };
  const emit = (s: string): void => {
    if (pendingSkip > 0) {
      pendingSkip--;
      return;
    }
    if (top().skip) return;
    const run = runOf(top().c, s);
    const last = runs[runs.length - 1];
    if (last && sameLook(last, run)) last.text += s;
    else runs.push(run);
  };
  const endParagraph = (): void => {
    // An empty paragraph keeps the look it was typed in, for its height.
    out.push({ ...para, runs: runs.length ? runs : [runOf(top().c, '')] });
    runs = [];
    open = false;
  };

  let i = 0;
  while (i < rtf.length) {
    const ch = rtf[i];
    if (ch === '{') {
      stack.push({ ...top(), c: { ...top().c } });
      i++;
      if (rtf.startsWith('\\*', i)) top().skip = true;
      continue;
    }
    if (ch === '}') {
      // The document's own group closing ends its last paragraph, in the look it was in.
      if (stack.length === 2 && (open || runs.some((r) => r.text))) endParagraph();
      if (stack.length > 1) stack.pop();
      i++;
      continue;
    }
    if (ch === '\\') {
      const next = rtf[i + 1];
      if (next === undefined) break;
      if (next === '\\' || next === '{' || next === '}') {
        emit(next);
        i += 2;
        continue;
      }
      if (next === '\n' || next === '\r') {
        // Cocoa RTF ends a paragraph with a backslash before the newline.
        if (!top().skip) endParagraph();
        i += 2;
        continue;
      }
      if (next === "'") {
        const code = parseInt(rtf.substr(i + 2, 2), 16);
        emit(CP1252[code] ?? String.fromCharCode(code));
        i += 4;
        continue;
      }
      if (next === '~') {
        emit('\u00a0');
        i += 2;
        continue;
      }
      if (!/[a-zA-Z]/.test(next)) {
        i += 2;
        continue;
      }
      const m = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i + 1, i + 40));
      if (!m) {
        i++;
        continue;
      }
      const [whole, word, param] = m;
      i += 1 + whole.length;
      const n = param === undefined ? undefined : Number(param);
      const c = top().c;
      if (SKIP_DESTINATIONS.has(word)) top().skip = true;
      else if (word === 'par') {
        if (!top().skip) endParagraph();
      } else if (word === 'line') emit('\n');
      else if (word === 'tab') emit('\t');
      else if (word === 'uc') top().uc = n ?? 1;
      else if (word === 'u') {
        let code = n ?? 0;
        if (code < 0) code += 65536;
        emit(String.fromCharCode(code));
        pendingSkip = top().uc;
      } else if (word === 'pard') {
        para = plainPara();
        open = !top().skip;
      }
      else if (word === 'ql' || word === 'qj') para.align = 'left';
      else if (word === 'qc') para.align = 'center';
      else if (word === 'qr') para.align = 'right';
      else if (word === 'sl' && n !== undefined) {
        delete para.lineMultiple;
        delete para.lineExactPt;
        // With \slmult1, N/240 lines; negative, exactly N twips.
        if (n < 0) para.lineExactPt = -n / 20;
        else if (n > 0 && n !== 240) para.lineMultiple = Math.round((n / 240) * 1000) / 1000;
      } else if (word === 'slmult' && n === 0) delete para.lineMultiple;
      else if (word === 'sb') para.spaceBeforePt = (n ?? 0) / 20 || undefined;
      else if (word === 'sa') para.spaceAfterPt = (n ?? 0) / 20 || undefined;
      else if (word === 'li') para.indentPt = (n ?? 0) / 20 || undefined;
      else if (word === 'fi') para.firstIndentPt = (n ?? 0) / 20 || undefined;
      else if (word === 'plain') Object.assign(c, NO_CHARS);
      else if (word === 'f') c.font = n ?? 0;
      else if (word === 'fs') c.fs = n ?? 0;
      else if (word === 'cf') c.cf = n ?? 0;
      else if (word === 'b') c.b = n !== 0;
      else if (word === 'i') c.i = n !== 0;
      else if (word === 'expndtw') c.expnd = n ?? 0;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    emit(ch);
    i++;
  }
  if (open || runs.some((r) => r.text)) endParagraph();
  // A paragraph property never set reads as nothing.
  for (const p of out) for (const k of Object.keys(p) as Array<keyof RtfParagraph>) if (p[k] === undefined) delete p[k];
  return out.length ? out : [{ ...plainPara(), runs: [runOf(stack[0].c, '')] }];
}

function sameLook(a: RtfRun, b: RtfRun): boolean {
  return (
    a.font === b.font &&
    a.sizePt === b.sizePt &&
    a.color.join() === b.color.join() &&
    !!a.bold === !!b.bold &&
    !!a.italic === !!b.italic &&
    (a.letterSpacingPt ?? 0) === (b.letterSpacingPt ?? 0)
  );
}

/** Whether text needs more than one look: runs that differ, or paragraph spacing or indents. */
export function isRichText(paragraphs: RtfParagraph[]): boolean {
  const first = paragraphs[0];
  if (!first) return false;
  const lines = (p: RtfParagraph): string => [p.align, p.lineMultiple ?? 0, p.lineExactPt ?? 0].join('|');
  const look = first.runs[0];
  // An empty paragraph at the end takes room (text anchored to the bottom sits higher); plain text loses it.
  const last = paragraphs[paragraphs.length - 1];
  if (paragraphs.length > 1 && !last.runs.some((r) => r.text)) return true;
  return paragraphs.some(
    (p) =>
      !!(p.spaceBeforePt || p.spaceAfterPt || p.indentPt || p.firstIndentPt) ||
      lines(p) !== lines(first) ||
      p.runs.some((r) => (r.text || p.runs.length === 1) && !sameLook(r, look))
  );
}

/** The words of rich text, a line per line (as rtfToPlainText gives them). */
export const richPlainText = (paragraphs: RtfParagraph[]): string => paragraphs.map(paragraphText).join('\n');
const paragraphText = (p: RtfParagraph): string => p.runs.map((r) => r.text).join('');

const pt20 = (pt: number | undefined): number => Math.round((pt ?? 0) * 20);

/** Write paragraphs of styled runs as RTF that ProPresenter reads too. */
export function richTextToRtf(paragraphs: RtfParagraph[]): Uint8Array {
  const fonts: string[] = [];
  const colors: string[] = [];
  const fontOf = (f: string): number => (fonts.includes(f) ? fonts.indexOf(f) : fonts.push(f) - 1);
  const colorOf = (c: [number, number, number]): number => {
    const key = `\\red${c[0]}\\green${c[1]}\\blue${c[2]}`;
    return (colors.includes(key) ? colors.indexOf(key) : colors.push(key) - 1) + 1;
  };
  const body = paragraphs
    .map((p) => {
      const align = { left: '\\ql', center: '\\qc', right: '\\qr' }[p.align];
      const line = p.lineExactPt ? `\\sl-${pt20(p.lineExactPt)}\\slmult0` : p.lineMultiple && p.lineMultiple !== 1 ? `\\sl${Math.round(p.lineMultiple * 240)}\\slmult1` : '';
      const space = (p.spaceBeforePt ? `\\sb${pt20(p.spaceBeforePt)}` : '') + (p.spaceAfterPt ? `\\sa${pt20(p.spaceAfterPt)}` : '');
      // A hanging first line (a bullet) has a tab stop where the words start.
      const indent =
        (p.indentPt ? `\\li${pt20(p.indentPt)}` : '') + (p.firstIndentPt ? `\\fi${pt20(p.firstIndentPt)}` : '') + (p.indentPt && p.firstIndentPt ? `\\tx${pt20(p.indentPt)}` : '');
      const runs = p.runs
        .map((r) => {
          const letters = r.letterSpacingPt ? `\\expnd${Math.round(r.letterSpacingPt * 4)}\\expndtw${pt20(r.letterSpacingPt)}` : '\\expnd0\\expndtw0';
          const text = escapeRtf(r.text).replace(/\\\n/g, '\\line ').replace(/\t/g, '\\tab ');
          return `\\f${fontOf(r.font)}${r.bold ? '\\b' : '\\b0'}${r.italic ? '\\i' : '\\i0'}\\fs${Math.round(r.sizePt * 2)}${letters} \\cf${colorOf(r.color)} ${text}`;
        })
        .join('');
      return `\\pard\\pardirnatural${align}${line}${space}${indent}\\partightenfactor0\n${runs}`;
    })
    .join('\\par\n');
  const rtf =
    '{\\rtf1\\ansi\\ansicpg1252\\cocoartf2761\n' +
    `{\\fonttbl${fonts.map((f, i) => `\\f${i}\\fnil\\fcharset0 ${f};`).join('')}}\n` +
    `{\\colortbl;${colors.map((c) => `${c};`).join('')}}\n` +
    `{\\*\\expandedcolortbl;${colors.map(() => ';').join('')}}\n` +
    `${body}}`;
  return new TextEncoder().encode(rtf);
}

/**
 * New words for rich text, keeping its looks: paragraphs whose words didn't change keep
 * their runs, and a changed one takes its first run's look.
 */
export function replaceRichText(paragraphs: RtfParagraph[], text: string): RtfParagraph[] {
  const lines = text.split('\n');
  // Empty paragraphs at the end take room but aren't in the words being edited: they stay.
  let end = paragraphs.length;
  while (end > 1 && !paragraphText(paragraphs[end - 1]) && lines.length < paragraphs.length) end--;
  const tail = paragraphs.slice(end);
  const body = paragraphs.slice(0, end);
  return [...replaceBody(body, lines), ...tail];
}

function replaceBody(paragraphs: RtfParagraph[], lines: string[]): RtfParagraph[] {
  const counts = paragraphs.map((p) => paragraphText(p).split('\n').length);
  const lookOf = (p: RtfParagraph): RtfRun => p.runs.find((r) => r.text.trim()) ?? p.runs[0];
  if (lines.length === counts.reduce((a, b) => a + b, 0)) {
    // The same lines: each paragraph stays, with its words as typed.
    let at = 0;
    return paragraphs.map((p, i) => {
      const words = lines.slice(at, at + counts[i]).join('\n');
      at += counts[i];
      return words === paragraphText(p) ? p : { ...p, runs: [{ ...lookOf(p), text: words }] };
    });
  }
  // Lines added or taken away: each line is a paragraph, looking like the one it replaces.
  const owner = counts.flatMap((n, i) => Array<number>(n).fill(i));
  return lines.map((line, i) => {
    const p = paragraphs[owner[Math.min(i, owner.length - 1)]];
    return { ...p, runs: [{ ...lookOf(p), text: line }] };
  });
}

/** Change every run and paragraph (a new font, a size scale, a colour, an alignment). */
export function restyleRichText(
  paragraphs: RtfParagraph[],
  change: { font?: (font: string) => string; scale?: number; color?: [number, number, number]; align?: RtfParagraph['align']; bold?: boolean; italic?: boolean }
): RtfParagraph[] {
  const k = change.scale ?? 1;
  const scaled = (v: number | undefined): number | undefined => (v === undefined ? undefined : Math.round(v * k * 10) / 10);
  return paragraphs.map((p) => {
    const next: RtfParagraph = {
      ...p,
      align: change.align ?? p.align,
      runs: p.runs.map((r) => {
        const run: RtfRun = { ...r, font: change.font ? change.font(r.font) : r.font, sizePt: Math.max(4, scaled(r.sizePt)!), color: change.color ?? r.color };
        if (r.letterSpacingPt) run.letterSpacingPt = scaled(r.letterSpacingPt);
        if (change.bold !== undefined) run.bold = change.bold || undefined;
        if (change.italic !== undefined) run.italic = change.italic || undefined;
        if (!run.bold) delete run.bold;
        if (!run.italic) delete run.italic;
        return run;
      })
    };
    for (const key of ['lineExactPt', 'spaceBeforePt', 'spaceAfterPt', 'indentPt', 'firstIndentPt'] as const) if (p[key]) next[key] = scaled(p[key]);
    return next;
  });
}
