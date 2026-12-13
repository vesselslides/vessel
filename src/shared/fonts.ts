// ProPresenter stores fonts by PostScript name ("Futura-Bold",
// "HelveticaNeue-CondensedBlack"); CSS selects by family plus weight/style.

const WEIGHTS: Array<[RegExp, number]> = [
  [/(hairline|thin)$/i, 100],
  [/(extra|ultra)light$/i, 200],
  [/light$/i, 300],
  [/(regular|roman|book|normal|plain)$/i, 400],
  [/medium$/i, 500],
  [/(semi|demi)bold$/i, 600],
  [/(extra|ultra)bold$/i, 800],
  [/bold$/i, 700],
  [/(heavy)$/i, 800],
  [/(black|ultra)$/i, 900]
];

export interface CssFont {
  /** A CSS font-family list, most specific first, ending in a generic family. */
  family: string;
  weight: number;
  italic: boolean;
}

/** "HelveticaNeue" → "Helvetica Neue". */
const spaced = (name: string): string => name.replace(/([a-z])([A-Z])/g, '$1 $2');

const quote = (name: string): string => `"${name.replace(/"/g, '')}"`;

// Stand-ins for fonts this computer doesn't have (the Missing fonts window): set
// in each window from Vessel's font state, used wherever text is drawn.
let substitutes: Record<string, string> = {};

export function setFontSubstitutes(next: Record<string, string>): void {
  substitutes = next ?? {};
}

/** The stand-in chosen for a font on this computer, if any. */
export const substituteFor = (name: string): string | undefined => substitutes[name.trim().toLowerCase()];

/** A face named after the family with a space, as PowerPoint writes it: "Montserrat SemiBold", "Open Sans ExtraBold Italic". */
const SPACED_FACE =
  /^(.*?\S)\s+(?:(thin|hairline|extra ?light|ultra ?light|light|regular|book|medium|semi ?bold|demi ?bold|extra ?bold|ultra ?bold|bold|heavy|black)(?:\s+(italic|oblique))?|(italic|oblique))$/i;

/**
 * The family and face of a name written with spaces ("Montserrat SemiBold" → Montserrat, 600),
 * or null when it has no face words. Screens draw by family plus weight, so the full name alone
 * often draws nothing ("Helvetica Neue Light"). "Arial Black" splits too, but its own name stays first.
 */
function spacedFace(name: string): { family: string; weight?: number; italic: boolean } | null {
  const m = SPACED_FACE.exec(name.trim());
  if (!m) return null;
  const word = m[2]?.replace(/\s+/g, '');
  const weight = word ? WEIGHTS.find(([re]) => re.test(word))?.[1] : undefined;
  return { family: m[1], ...(weight ? { weight } : {}), italic: !!(m[3] || m[4]) };
}

/** The names a font might be found under: as written, "HelveticaNeue" spaced out, and without its face ("Futura-Bold" → "Futura", "Montserrat SemiBold" → "Montserrat"). */
export function fontNames(name: string): string[] {
  const trimmed = name.trim();
  const dash = trimmed.lastIndexOf('-');
  const family = dash > 0 ? trimmed.slice(0, dash) : (spacedFace(trimmed)?.family ?? trimmed);
  return [...new Set([trimmed, spaced(trimmed), spaced(family), family])].filter(Boolean);
}

/** How wide some text is in a CSS font shorthand (a canvas's measureText, in the app). */
export type MeasureText = (font: string) => number;

/**
 * Whether the screen can draw this font itself (not a stand-in): some name it goes by
 * measures differently from the fallbacks. Works wherever text is drawn, so it needs
 * no list of installed fonts, which a browser may not give.
 */
export function fontDrawable(name: string, measure: MeasureText): boolean {
  const families = plainCssFont(name)
    .family.split(/,\s*/)
    .filter((f) => f.startsWith('"'));
  return families.some((family) => ['monospace', 'serif'].some((fallback) => measure(`72px ${family}, ${fallback}`) !== measure(`72px ${fallback}`)));
}

export function cssFont(name: string, bold = false, italic = false): CssFont {
  const sub = substituteFor(name);
  if (sub && sub.toLowerCase() !== name.trim().toLowerCase()) {
    // Drawn with the stand-in, keeping the original's weight and slant ("Gotham-Bold" → Montserrat bold).
    const own = plainCssFont(name, bold, italic);
    // "Gotham Bold" names its weight with a space, not a dash: keep that weight too.
    const word = WEIGHTS.find(([re]) => re.test(name.trim().split(/\s+/).pop() ?? ''));
    if (word && !bold) own.weight = word[1];
    const with_ = plainCssFont(sub, own.weight >= 600, own.italic);
    return { ...with_, weight: own.weight, family: `${with_.family.replace(/, system-ui, (sans-)?serif$/, '')}, ${own.family}` };
  }
  return plainCssFont(name, bold, italic);
}

function plainCssFont(name: string, bold = false, italic = false): CssFont {
  const trimmed = name.trim() || 'Helvetica';
  const dash = trimmed.lastIndexOf('-');
  let family = trimmed;
  let weight = bold ? 700 : 400;
  let isItalic = italic;
  if (dash > 0) {
    let face = trimmed.slice(dash + 1);
    if (/(italic|oblique)$/i.test(face)) {
      isItalic = true;
      face = face.replace(/(italic|oblique)$/i, '');
    }
    // Width words describe the face, not the weight ("CondensedBold").
    const weightWord = face.replace(/^(condensed|compressed|narrow|extended|expanded)/i, '');
    const match = WEIGHTS.find(([re]) => re.test(weightWord));
    if (match || face === '' || /^(condensed|compressed|narrow|extended|expanded)/i.test(face)) {
      family = trimmed.slice(0, dash);
      if (match) weight = Math.max(match[1], bold ? 700 : 0);
    }
  } else {
    const face = spacedFace(trimmed);
    if (face) {
      family = face.family;
      if (face.weight) weight = Math.max(face.weight, bold ? 700 : 0);
      if (face.italic) isItalic = true;
    }
  }
  const names = [...new Set([trimmed, spaced(family), family])];
  const generic = /serif|georgia|times|garamond|baskerville|palatino|cambria/i.test(family) && !/sans/i.test(family) ? 'serif' : 'sans-serif';
  return { family: [...names.map(quote), 'system-ui', generic].join(', '), weight, italic: isItalic };
}
