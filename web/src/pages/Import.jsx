import { useState } from 'react'
import './Import.css'

// Server-side .docx parsing runs on the shefa-yoel-mcp Cloudflare Worker.
const MCP_URL = (import.meta.env.VITE_MCP_URL || 'https://shefa-yoel-mcp.chezkynewemail.workers.dev').replace(/\/$/, '')

export default function Import() {
  const [file, setFile] = useState(null)
  const [chapter, setChapter] = useState('')
  const [chapterDesc, setChapterDesc] = useState('')
  const [preview, setPreview] = useState(null)
  const [result, setResult] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  function onPick(e) {
    const f = e.target.files?.[0] || null
    setFile(f)
    setPreview(null)
    setResult(null)
    setError(null)
    setChapter('')
    setChapterDesc('')
  }

  async function call(commit) {
    if (!file) return
    setBusy(true)
    setError(null)
    if (commit) setResult(null)
    try {
      const form = new FormData()
      form.append('file', file)
      form.append('commit', commit ? 'true' : 'false')
      if (chapter.trim()) form.append('chapter', chapter.trim())
      if (chapterDesc.trim()) form.append('chapter_desc', chapterDesc.trim())
      const res = await fetch(`${MCP_URL}/api/import-docx`, { method: 'POST', body: form })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || `Server error ${res.status}`)
      if (commit) {
        setResult(json)
      } else {
        setPreview(json)
        if (!chapter && json.chapter) setChapter(json.chapter)
        if (!chapterDesc && json.chapter_desc) setChapterDesc(json.chapter_desc)
      }
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const counts = preview?.counts

  return (
    <div className="import-wrap" dir="rtl">
      <h1>ייבוא פרק מקובץ Word</h1>
      <p className="import-sub">
        העלה קובץ ‎<code>.docx</code>‎ של פרק. הקובץ נשלח לשרת (Cloudflare Worker) שמנתח אותו,
        מזהה מדורים וסעיפים, ומראה תצוגה מקדימה לפני שמירה. השמירה היא <b>הוספה בלבד</b> — סעיפים
        קיימים לעולם לא נדרסים.
      </p>

      <div className="import-card">
        <input type="file" accept=".docx" onChange={onPick} disabled={busy} />
        {file && (
          <div className="import-fields">
            <label>
              מספר פרק
              <input value={chapter} onChange={(e) => setChapter(e.target.value)} placeholder="למשל: ה" disabled={busy} />
            </label>
            <label>
              תיאור הפרק
              <input value={chapterDesc} onChange={(e) => setChapterDesc(e.target.value)} placeholder="(מזוהה אוטומטית)" disabled={busy} />
            </label>
          </div>
        )}
        <div className="import-actions">
          <button onClick={() => call(false)} disabled={!file || busy}>
            {busy ? '...מעבד' : 'נתח (תצוגה מקדימה)'}
          </button>
          <button
            className="commit"
            onClick={() => call(true)}
            disabled={!preview || busy || !counts || counts.new === 0}
            title={counts && counts.new === 0 ? 'אין סעיפים חדשים להוספה' : ''}
          >
            שמור {counts ? `(${counts.new} חדשים)` : ''}
          </button>
        </div>
      </div>

      {error && <div className="import-error">שגיאה: {error}</div>}

      {preview && (
        <div className="import-preview">
          <h2>
            פרק {preview.chapter} — {preview.counts.sections} מדורים, {preview.counts.lessons} סעיפים
          </h2>
          {preview.chapter_desc && <div className="import-desc">{preview.chapter_desc}</div>}
          <div className="import-stats">
            <span className="pill new">{counts.new} חדשים</span>
            {counts.colliding > 0 && <span className="pill warn">{counts.colliding} כבר קיימים (ידולגו)</span>}
            <span className="pill">{preview.footnote_count} הערות שוליים</span>
          </div>
          {preview.warnings?.map((w, i) => (
            <div key={i} className="import-warn">⚠ {w}</div>
          ))}
          {preview.sections.map((s, i) => (
            <div key={i} className="import-section">
              <div className="sec-head">{s.heading || '(ללא כותרת)'} <span className="sec-count">{s.seif_count} סעיפים</span></div>
              <ol className="seif-list">
                {s.seifim.map((l) => (
                  <li key={l.id} className={l.exists ? 'exists' : ''}>
                    <span className="seif-id">{l.id}</span>
                    <span className="seif-title">{l.title || '(ללא כותרת)'}</span>
                    {l.footnote_count > 0 && <span className="seif-fn">{l.footnote_count} מקורות</span>}
                    {l.exists && <span className="seif-badge">קיים</span>}
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      )}

      {result && (
        <div className="import-result">
          <h2>נשמר ✓</h2>
          <p>
            הוספו <b>{result.inserted}</b> סעיפים חדשים ו‑<b>{result.inserted_sources}</b> מקורות.
            דולגו <b>{result.skipped_existing}</b> סעיפים קיימים.
          </p>
          {result.failed?.length > 0 && (
            <div className="import-warn">
              {result.failed.length} סעיפים נכשלו: {result.failed.map((f) => f.id).join(', ')}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
