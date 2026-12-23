// Reads EPUB and PDF files on the phone into { title, author, kind, chapters: [{ title, blocks: [['h'|'p', text]] }] }. Mirrors books.py.
export class BookError extends Error {}
const clean = s => s.replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim()

// ---------- EPUB (a zip of web pages) ----------
function unzip(buffer) {
  const v = new DataView(buffer), files = new Map()
  let end = buffer.byteLength - 22
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--
  if (end < 0) throw 0
  let at = v.getUint32(end + 16, true)
  for (let n = v.getUint16(end + 10, true); n > 0; n--) {
    const [size, name, extra, note] = [v.getUint32(at + 20, true), ...[28, 30, 32].map(o => v.getUint16(at + o, true))]
    files.set(new TextDecoder().decode(new Uint8Array(buffer, at + 46, name)), { method: v.getUint16(at + 10, true), size, at: v.getUint32(at + 42, true) })
    at += 46 + name + extra + note
  }
  return { has: n => files.has(n), async text(name) {
    const f = files.get(name)
    if (!f) return null
    const start = f.at + 30 + v.getUint16(f.at + 26, true) + v.getUint16(f.at + 28, true), blob = new Blob([new Uint8Array(buffer, start, f.size)])
    return f.method ? new Response(blob.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text() : blob.text()
  } }
}
const HEAD = /^h[1-6]$/, BREAK = /^(h[1-6]|p|div|li|blockquote|section|article|tr|dt|dd|body|hr|figure)$/, SKIP = /^(script|style|head|svg|nav)$/
function blocksOf(html) {
  const out = []
  let text = '', kind = 'p'
  const flush = () => { const t = clean(text); text = ''; if (t) out.push([kind, t]) }
  const walk = node => {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { text += n.data; continue }
      if (n.nodeType !== 1) continue
      const tag = n.localName
      if (SKIP.test(tag)) continue
      if (tag === 'br') text += ' '
      const block = BREAK.test(tag)
      if (block) { flush(); kind = HEAD.test(tag) ? 'h' : 'p' }
      walk(n)
      if (block) { flush(); kind = 'p' }
    }
  }
  walk(new DOMParser().parseFromString(html.replace(/<(title|script|style)\b([^>]*)\/>/gi, '<$1$2></$1>'), 'text/html').body); flush()
  return out
}
async function readEpub(buffer) {
  const xml = t => new DOMParser().parseFromString(t, 'application/xml'), all = (doc, name) => [...doc.getElementsByTagNameNS('*', name)]
  let zip, opf, path
  try {
    zip = unzip(buffer)
    path = all(xml(await zip.text('META-INF/container.xml')), 'rootfile')[0].getAttribute('full-path')
    opf = xml(await zip.text(path))
    if (!all(opf, 'spine').length) throw 0
  } catch { throw new BookError('This EPUB file is damaged or isn’t really an EPUB.') }
  if (zip.has('META-INF/rights.xml')) throw new BookError('This EPUB is copy-protected (DRM), so it can’t be opened here.')
  const items = new Map(all(opf, 'item').map(i => [i.getAttribute('id'), i])), first = n => clean(all(opf, n)[0]?.textContent || '')
  let chapters = []
  for (const ref of all(opf, 'itemref')) {
    const item = items.get(ref.getAttribute('idref'))
    if (!item || !/html/.test(item.getAttribute('media-type')) || (item.getAttribute('properties') || '').split(' ').includes('nav')) continue
    const html = await zip.text(decodeURIComponent(new URL(item.getAttribute('href'), 'http://x/' + path).pathname.slice(1)))
    if (html == null) continue
    let current = []
    for (const b of blocksOf(html)) {
      if (b[0] === 'h' && current.some(c => c[0] === 'p')) { chapters.push(current); current = [] }
      current.push(b)
    }
    if (current.length) chapters.push(current)
  }
  const headed = c => c.some(b => b[0] === 'h')
  if (chapters.filter(headed).length > chapters.length * 0.6)
    chapters = chapters.reduce((a, c) => { if (a.length && !headed(c)) a.at(-1).push(...c); else a.push(c); return a }, [])
  return { title: first('title'), author: first('creator'), chapters: chapters.map((blocks, i) => ({ title: (blocks.filter(b => b[0] === 'h').slice(0, 2).map(b => b[1]).join(' – ') || 'Part ' + (i + 1)).slice(0, 90), blocks })) }
}

// ---------- PDF ----------
const END = /[.!?…:;»"”)]\s*$/, DASH = /^\s*[—–-]\s/, upper = s => s === s.toUpperCase() && s !== s.toLowerCase()
async function join(a, b, known) {
  if (/[\ufffe\x02]$/.test(a)) return a.slice(0, -1) + b
  const m = a.match(/([\p{L}\p{M}]+)-$/u), n = b.match(/^[\p{L}\p{M}]+/u)
  if (m && n) return (await known(m[1] + n[0]) ? a.slice(0, -1) : a) + b
  return a + ' ' + b
}
function linesOf(items) {
  const lines = []
  let text = '', y = null, right = 0
  for (const i of items) {
    if (i.str === undefined) continue
    const top = i.transform[5], size = Math.abs(i.transform[3]) || i.height || 10
    if (y !== null && i.str.trim() && Math.abs(top - y) > size * 0.6) { lines.push(text); text = '' }
    else if (text && i.str && !/\s$/.test(text) && !/^\s/.test(i.str) && i.transform[4] - right > size * 0.18) text += ' '
    text += i.str
    if (i.str.trim()) { y = top; right = i.transform[4] + i.width }
    if (i.hasEOL) { lines.push(text); text = ''; y = null }
  }
  return [...lines, text].map(clean).filter(Boolean)
}
async function readPdf(buffer, known, progress) {
  const lib = await import('./pdf/pdf.min.mjs')
  lib.GlobalWorkerOptions.workerSrc = new URL('./pdf/pdf.worker.min.mjs', import.meta.url).href
  const task = lib.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, disableFontFace: true })
  let doc
  try { doc = await task.promise } catch (e) {
    throw new BookError(e.name === 'PasswordException' ? 'This PDF is locked with a password.' : 'This PDF file is damaged or can’t be read.')
  }
  const pages = [], starts = new Map(), info = (await doc.getMetadata().catch(() => null))?.info || {}
  try {
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n)
      pages.push(linesOf((await page.getTextContent()).items)); page.cleanup()
      if (n % 10 === 0) progress(n, doc.numPages)
    }
    const visit = async (list, depth) => {
      for (const mark of list || []) {
        try {
          const dest = typeof mark.dest === 'string' ? await doc.getDestination(mark.dest) : mark.dest
          const index = typeof dest?.[0] === 'object' ? await doc.getPageIndex(dest[0]) : dest?.[0]
          if (Number.isInteger(index) && clean(mark.title) && !starts.has(index)) starts.set(index, clean(mark.title))
        } catch {}
        if (depth < 3) await visit(mark.items, depth + 1)
      }
    }
    await visit(await doc.getOutline(), 1)
  } finally { task.destroy() }
  if (pages.flat().join('').length < 40 * Math.max(1, pages.length)) throw new BookError('This PDF is a scan: its pages are photos, not text. This app can only read PDFs with real text.')
  const mask = l => l.replace(/\d+/g, '#'), edges = new Map()
  for (const p of pages) for (const l of new Set([p[0], p.at(-1)])) if (l) edges.set(mask(l), (edges.get(mask(l)) || 0) + 1)
  const limit = Math.max(4, pages.length * 0.15), isEdge = l => /^[^\p{L}]*\d[^\p{L}]*$/u.test(l) || edges.get(mask(l)) >= limit
  for (const p of pages) { while (p.length && isEdge(p[0])) p.shift(); while (p.length && isEdge(p.at(-1))) p.pop() }
  const lengths = pages.flat().map(l => l.length).sort((a, b) => a - b), width = lengths[Math.floor(lengths.length * 0.8)] || 80
  if (starts.size < 2) { starts.clear(); for (let i = 0; i < pages.length; i += 10) starts.set(i, `Pages ${i + 1}–${Math.min(i + 10, pages.length)}`) }
  const chapters = []
  let para = '', last = ''
  const close = () => { if (para) chapters.at(-1).blocks.push([para.length < 70 && upper(para) ? 'h' : 'p', para]); para = '' }
  for (const [i, lines] of pages.entries()) {
    if (starts.has(i) || !chapters.length) { close(); chapters.push({ title: (starts.get(i) || 'Beginning').slice(0, 90), blocks: [] }) }
    for (const line of lines) {
      const first = line[0], lower = first === first.toLowerCase() && first !== first.toUpperCase()
      if (!para) para = line
      else if (DASH.test(line) || last.length < width * 0.8 && END.test(last) || last.length < width * 0.45 && !lower || upper(line) !== upper(last)) { close(); para = line }
      else para = await join(para, line, known)
      last = line
    }
  }
  close()
  for (const { blocks } of chapters) { // put a big decorative first letter back on its word
    const i = blocks.slice(0, 4).findIndex(([k, t]) => k === 'h' && t.length === 1 && /\p{L}/u.test(t))
    if (i < 0) continue
    const block = blocks.slice(i + 1, i + 4).find(b => b[0] === 'p'), first = block?.[1].match(/^(['’]|[\p{L}\p{M}]+)/u)?.[0]
    if (first && first === first.toUpperCase() && (/['’]/.test(first) || await known(blocks[i][1] + first))) { block[1] = blocks[i][1] + block[1]; blocks.splice(i, 1) }
  }
  return { title: clean(String(info.Title || '')), author: clean(String(info.Author || '')), chapters: chapters.filter(c => c.blocks.length) }
}

export async function readBook(name, buffer, known, progress = () => {}) {
  const start = new TextDecoder('latin1').decode(new Uint8Array(buffer, 0, Math.min(1024, buffer.byteLength)))
  const kind = start.includes('%PDF-') ? 'PDF' : start.startsWith('PK') ? 'EPUB' : null
  if (!kind) throw new BookError('Only PDF and EPUB files work here.')
  const book = kind === 'PDF' ? await readPdf(buffer, known, progress) : await readEpub(buffer)
  if (!book.chapters.length) throw new BookError('No text was found in this file.')
  if (book.title.length < 3 || /\.(docx?|pdf|indd|qxd)$|^microsoft word|^untitled/i.test(book.title)) book.title = name.replace(/\.(pdf|epub)$/i, '')
  return { ...book, kind }
}
