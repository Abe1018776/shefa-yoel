// Deterministic test of the seif-numbering logic: builds a synthetic .docx that
// uses the same styles as the שער התורה source chapters (Heading 2 + List
// Paragraph) and asserts the ported per-section numbering matches docx_to_db.py.
import { zipSync, strToU8 } from "fflate";
import { parseChapterDocx } from "./src/docx.ts";

function p(styleId: string, text: string, opts: { bold?: boolean; sz?: number; fn?: number } = {}) {
  const rPr =
    `${opts.bold ? "<w:b/><w:bCs/>" : ""}` +
    `${opts.sz ? `<w:sz w:val="${opts.sz * 2}"/><w:szCs w:val="${opts.sz * 2}"/>` : ""}`;
  const fnRun = opts.fn ? `<w:r><w:footnoteReference w:id="${opts.fn}"/></w:r>` : "";
  return (
    `<w:p>${styleId ? `<w:pPr><w:pStyle w:val="${styleId}"/></w:pPr>` : ""}` +
    `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>${fnRun}</w:p>`
  );
}

const styles = `<?xml version="1.0"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:styleId="Heading2"><w:name w:val="Heading 2"/></w:style>
<w:style w:styleId="ListParagraph"><w:name w:val="List Paragraph"/></w:style>
<w:style w:styleId="Normal"><w:name w:val="Normal"/></w:style>
</w:styles>`;

const doc = `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
${p("Normal", "פרק ה", { bold: true, sz: 33 })}
${p("Normal", "פסוק כותרת", { bold: true, sz: 27 })}
${p("Normal", "תיאור הפרק כאן", { bold: true, sz: 20 })}
${p("Heading2", "מדור ראשון / פסוק א")}
${p("Normal", "כותרת ראשונה:", { bold: true })}
${p("ListParagraph", "גוף הסעיף הראשון", { fn: 2 })}
${p("Normal", "כותרת שניה:", { bold: true })}
${p("ListParagraph", "גוף הסעיף השני", { fn: 3 })}
${p("ListParagraph", "גוף הסעיף השלישי")}
${p("Heading2", "מדור שני / פסוק ב")}
${p("Normal", "כותרת שלישית:", { bold: true })}
${p("ListParagraph", "גוף הסעיף הראשון במדור שני")}
${p("ListParagraph", "גוף הסעיף השני במדור שני", { fn: 4 })}
</w:body></w:document>`;

const footnotes = `<?xml version="1.0"?><w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:footnote w:id="0" w:type="separator"><w:p><w:r><w:t>sep</w:t></w:r></w:p></w:footnote>
<w:footnote w:id="2"><w:p><w:r><w:t>דברי יואל (ויקהל, עמ' י): "מקור ראשון"</w:t></w:r></w:p></w:footnote>
<w:footnote w:id="3"><w:p><w:r><w:t>ישמח משה (בראשית): "מקור" @דברות קודש (נצבים): "תומך"</w:t></w:r></w:p></w:footnote>
<w:footnote w:id="4"><w:p><w:r><w:t>קדושת יואל (פנחס): "עוד מקור"</w:t></w:r></w:p></w:footnote>
</w:footnotes>`;

const zip = zipSync({
  "word/document.xml": strToU8(doc),
  "word/styles.xml": strToU8(styles),
  "word/footnotes.xml": strToU8(footnotes),
});

const res = parseChapterDocx(zip);
let fail = 0;
const assert = (cond: boolean, msg: string) => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`);
  if (!cond) fail++;
};

console.log("detected:", JSON.stringify(res.detected), "\n");
assert(res.detected.number === "ה", "chapter number detected = ה");
assert(res.detected.description === "תיאור הפרק כאן", "chapter description detected");
assert(res.lessons.length === 5, `5 seifim parsed (got ${res.lessons.length})`);

const ids = res.lessons.map((l) => l.id);
assert(JSON.stringify(ids) === JSON.stringify(["ה.1.1", "ה.1.2", "ה.1.3", "ה.2.1", "ה.2.2"]),
  `ids per-section restart: ${JSON.stringify(ids)}`);
const pts = res.lessons.map((l) => l.point_number);
assert(JSON.stringify(pts) === JSON.stringify([1, 2, 3, 1, 2]), `point_numbers: ${JSON.stringify(pts)}`);

assert(res.lessons[0].human_title === "כותרת ראשונה:", "title attaches to following body");
assert(res.lessons[2].human_title === null, "seif with no preceding bold headline has null title");
assert(res.lessons[0].sources.length === 1 && res.lessons[0].sources[0].sefer === "דברי יואל",
  "footnote 2 parsed as source דברי יואל");
assert(res.lessons[1].sources.length === 2 && res.lessons[1].sources[1].source_type === "supporting",
  "footnote 3 → primary + supporting (@) source");
assert(res.sections.length === 2, `2 sections grouped (got ${res.sections.length})`);

console.log(fail === 0 ? "\nALL PASS" : `\n${fail} FAILED`);
process.exit(fail === 0 ? 0 : 1);
