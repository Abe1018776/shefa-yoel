// Server-side .docx parser for שער התורה chapters.
//
// Pure-TypeScript port of parse/docx_to_db.py so a chapter can be parsed on the
// remote Cloudflare Worker (no local Python / python-docx needed). It unzips the
// .docx (fflate) and reads word/document.xml, word/styles.xml and
// word/footnotes.xml directly, reproducing the same seif (point_number) logic:
//   • a section heading resets the seif counter to 0
//   • every body paragraph (List Paragraph style) increments the seif counter
//   • lesson id = `${chapter}.${sectionIndex}.${seif}` and point_number = seif
//
// Keeping this identical to docx_to_db.py is what guarantees correct סעיף
// numbering (per-section restart, no off-by-one, no merged/split seifim).

import { unzipSync, strFromU8 } from "fflate";

const HEB = "֐-׿"; // Hebrew block, incl. gershayim/geresh punctuation

export interface Para {
  text: string;
  styleId: string;
  styleName: string;
  bold: boolean;
  fontSizePt: number | null;
  footnoteRefs: number[];
}

export interface ParsedSource {
  source_type: "primary" | "supporting";
  sefer: string;
  location: string;
  raw_text: string;
  language: "hebrew" | "yiddish";
  footnote_number: number;
}

export interface Lesson {
  id: string;
  chapter: string;
  chapter_desc: string;
  section: string;
  section_heading: string;
  point_number: number;
  human_title: string | null;
  human_body: string;
  footnote_refs: number[];
  sources: ParsedSource[];
}

export interface DetectedMeta {
  number: string | null;
  title: string | null;
  description: string | null;
}

export interface ParseResult {
  detected: DetectedMeta;
  chapter: string;
  chapter_desc: string;
  sections: { heading: string; lessons: Lesson[] }[];
  lessons: Lesson[];
  footnoteCount: number;
}

// ── tiny XML helpers ────────────────────────────────────────────────
function xmlUnescape(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");
}

function attr(xml: string, tag: string, name: string): string | null {
  // matches e.g. <w:pStyle w:val="Heading2"/>
  const re = new RegExp(`<${tag}\\b[^>]*\\b${name}="([^"]*)"`);
  const m = xml.match(re);
  return m ? m[1] : null;
}

// Extract concatenated visible text from a run/paragraph XML fragment.
function extractText(frag: string): string {
  let out = "";
  const re = /<w:(t|tab|br|cr)\b([^>]*)(\/?)>([\s\S]*?)?(?:<\/w:\1>)?/g;
  // Simpler: handle <w:t>…</w:t>, <w:tab/>, <w:br/> individually.
  out = "";
  const tRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\s*\/>|<w:br\s*\/>|<w:cr\s*\/>/g;
  let m: RegExpExecArray | null;
  while ((m = tRe.exec(frag)) !== null) {
    if (m[1] !== undefined) out += xmlUnescape(m[1]);
    else if (m[0].startsWith("<w:tab")) out += "\t";
    else out += "\n";
  }
  void re;
  return out;
}

// Is a bold toggle present and "on"? Covers <w:b/> and (for Hebrew) <w:bCs/>.
function toggleOn(rPr: string, tag: string): boolean {
  const re = new RegExp(`<${tag}\\b([^>]*)\\/?>`);
  const m = rPr.match(re);
  if (!m) return false;
  const val = m[1].match(/\bw:val="([^"]*)"/);
  if (val && (val[1] === "0" || val[1] === "false" || val[1] === "off")) return false;
  return true;
}

interface RunInfo {
  text: string;
  bold: boolean;
  sizePt: number | null;
  footnoteRefs: number[];
}

function parseRun(runXml: string): RunInfo {
  const rPrMatch = runXml.match(/<w:rPr\b[^>]*>([\s\S]*?)<\/w:rPr>/);
  const rPr = rPrMatch ? rPrMatch[1] : "";
  const bold = toggleOn(rPr, "w:b") || toggleOn(rPr, "w:bCs");
  let sizePt: number | null = null;
  const sz = rPr.match(/<w:sz\b[^>]*\bw:val="(\d+)"/) || rPr.match(/<w:szCs\b[^>]*\bw:val="(\d+)"/);
  if (sz) sizePt = parseInt(sz[1], 10) / 2; // half-points → points
  const footnoteRefs: number[] = [];
  const fnRe = /<w:footnoteReference\b[^>]*\bw:id="(-?\d+)"/g;
  let fm: RegExpExecArray | null;
  while ((fm = fnRe.exec(runXml)) !== null) footnoteRefs.push(parseInt(fm[1], 10));
  return { text: extractText(runXml), bold, sizePt, footnoteRefs };
}

function parseParagraph(pXml: string, styleNames: Map<string, string>): Para {
  const styleId = attr(pXml, "w:pStyle", "w:val") || "";
  const styleName = styleNames.get(styleId) || styleId;

  const runs: RunInfo[] = [];
  const rRe = /<w:r\b[^>]*>[\s\S]*?<\/w:r>/g;
  let rm: RegExpExecArray | null;
  while ((rm = rRe.exec(pXml)) !== null) runs.push(parseRun(rm[0]));

  const text = runs.map((r) => r.text).join("");
  // is_bold = any run with non-empty text that is bold  (matches docx_to_db.py)
  const bold = runs.some((r) => r.text.trim() !== "" && r.bold);
  // font size = first run that declares a size (matches docx_to_db.py)
  let fontSizePt: number | null = null;
  for (const r of runs) {
    if (r.sizePt !== null) {
      fontSizePt = r.sizePt;
      break;
    }
  }
  const footnoteRefs: number[] = [];
  for (const r of runs) footnoteRefs.push(...r.footnoteRefs);

  return { text, styleId, styleName, bold, fontSizePt, footnoteRefs };
}

function buildStyleMap(stylesXml: string | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!stylesXml) return map;
  const re = /<w:style\b[^>]*\bw:styleId="([^"]*)"[^>]*>([\s\S]*?)<\/w:style>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stylesXml)) !== null) {
    const id = m[1];
    const nameMatch = m[2].match(/<w:name\b[^>]*\bw:val="([^"]*)"/);
    if (nameMatch) map.set(id, nameMatch[1]);
  }
  return map;
}

function extractFootnotes(footnotesXml: string | null): Record<number, string> {
  const notes: Record<number, string> = {};
  if (!footnotesXml) return notes;
  const fnRe = /<w:footnote\b[^>]*\bw:id="(-?\d+)"[^>]*>([\s\S]*?)<\/w:footnote>/g;
  let m: RegExpExecArray | null;
  while ((m = fnRe.exec(footnotesXml)) !== null) {
    const id = parseInt(m[1], 10);
    if (id === 0 || id === -1) continue; // separator / continuation
    const inner = m[2];
    const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
    const paras: string[] = [];
    let pm: RegExpExecArray | null;
    while ((pm = pRe.exec(inner)) !== null) {
      const t = extractText(pm[1]).trim();
      if (t) paras.push(t);
    }
    notes[id] = paras.join("\n").trim();
  }
  return notes;
}

// ── source parsing (port of docx_to_db.parse_source) ────────────────
const SEFER_RE = new RegExp(
  `[וב]*(דברי יואל|דברות קודש|קדושת יואל|חידו"ת|כתבי יואל|ישמח משה)\\s*\\(([^)]+)\\)`
);
const YIDDISH_MARKERS = ["איז", "האט", "דאס", "פון", "מען", "זענען", "געווען", "נישט"];

function parseSource(fnText: string, footnoteNumber: number): ParsedSource[] {
  const out: ParsedSource[] = [];
  const parts = fnText.split(/(?=@)/);
  for (let part of parts) {
    part = part.trim();
    if (!part) continue;
    const isSupporting = part.startsWith("@");
    if (isSupporting) part = part.slice(1).trim();
    let sefer = "";
    let location = "";
    const m = part.match(SEFER_RE);
    if (m) {
      sefer = m[1];
      location = m[2];
    }
    const lang = YIDDISH_MARKERS.some((mk) => part.includes(mk)) ? "yiddish" : "hebrew";
    out.push({
      source_type: isSupporting ? "supporting" : "primary",
      sefer,
      location,
      raw_text: part,
      language: lang,
      footnote_number: footnoteNumber,
    });
  }
  return out;
}

// ── main entry ──────────────────────────────────────────────────────
export function parseChapterDocx(
  bytes: Uint8Array,
  overrides: { chapter?: string; chapter_desc?: string } = {}
): ParseResult {
  const files = unzipSync(bytes);
  const read = (name: string): string | null =>
    files[name] ? strFromU8(files[name]) : null;

  const documentXml = read("word/document.xml");
  if (!documentXml) throw new Error("Invalid .docx: word/document.xml missing");
  const styleNames = buildStyleMap(read("word/styles.xml"));
  const footnotes = extractFootnotes(read("word/footnotes.xml"));

  const bodyMatch = documentXml.match(/<w:body\b[^>]*>([\s\S]*)<\/w:body>/);
  const body = bodyMatch ? bodyMatch[1] : documentXml;

  const paras: Para[] = [];
  const pRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let pm: RegExpExecArray | null;
  while ((pm = pRe.exec(body)) !== null) {
    paras.push(parseParagraph(pm[1], styleNames));
  }

  // ── detect chapter number / title / description from the header ──
  const detected: DetectedMeta = { number: null, title: null, description: null };
  for (const p of paras) {
    const t = p.text.trim();
    if (!t) continue;
    const styleLc = (p.styleName + " " + p.styleId).toLowerCase();
    if (styleLc.includes("heading")) break; // header ends at first section heading
    const num = t.match(new RegExp(`פרק\\s+([${HEB}'"׳״]+)`));
    if (num && !detected.number) {
      detected.number = num[1].replace(/['"׳״]+$/, "");
      if (!detected.title) detected.title = t;
    }
    // ~20pt bold line before first heading is the chapter description
    if (p.bold && p.fontSizePt !== null && p.fontSizePt > 18 && p.fontSizePt < 26) {
      detected.description = t;
    }
  }

  const chapter = (overrides.chapter ?? detected.number ?? "").trim();
  const chapter_desc = (overrides.chapter_desc ?? detected.description ?? "").trim();

  // ── walk paragraphs applying docx_to_db.py numbering ──
  const lessons: Lesson[] = [];
  let currentSection: string | null = null;
  let currentHeadline: string | null = null;
  let sectionCounter = 0;
  let lessonCounter = 0;

  for (const p of paras) {
    const text = p.text.trim();
    if (!text) continue;
    const style = p.styleName || p.styleId;
    const styleLc = (p.styleName + " " + p.styleId).toLowerCase();
    const size = p.fontSizePt;

    // Chapter title (>25pt) or pasuk — skip
    if (size !== null && size > 25) continue;

    // Section heading (Heading style) → reset seif counter
    if (styleLc.includes("heading")) {
      sectionCounter += 1;
      currentSection = text;
      lessonCounter = 0;
      continue;
    }

    // Topic title (>18pt bold, not a heading) — skip
    if (size !== null && size > 18) continue;

    // Epigraph / colophon style — skip
    if (style.includes("מכון") || (lessonCounter === 0 && sectionCounter === 0 && p.bold && text.includes("דברי יואל"))) {
      continue;
    }

    // Bold headline (not a List paragraph) → becomes the next lesson's title
    if (p.bold && !styleLc.includes("list")) {
      currentHeadline = text;
      continue;
    }

    // Body paragraph (List Paragraph) → a seif
    if (styleLc.includes("list")) {
      lessonCounter += 1;
      const id = `${chapter}.${sectionCounter}.${lessonCounter}`;
      const sources: ParsedSource[] = [];
      for (const fnId of p.footnoteRefs) {
        const fnText = footnotes[fnId];
        if (fnText) sources.push(...parseSource(fnText, fnId));
      }
      lessons.push({
        id,
        chapter,
        chapter_desc,
        section: currentSection ?? "",
        section_heading: currentSection ?? "",
        point_number: lessonCounter,
        human_title: currentHeadline,
        human_body: text,
        footnote_refs: [...p.footnoteRefs],
        sources,
      });
      currentHeadline = null;
    }
  }

  // group into sections for preview
  const sections: { heading: string; lessons: Lesson[] }[] = [];
  for (const l of lessons) {
    let sec = sections.find((s) => s.heading === l.section_heading);
    if (!sec) {
      sec = { heading: l.section_heading, lessons: [] };
      sections.push(sec);
    }
    sec.lessons.push(l);
  }

  return {
    detected,
    chapter,
    chapter_desc,
    sections,
    lessons,
    footnoteCount: Object.keys(footnotes).length,
  };
}
