// Word and sentence help on the phone: the small dictionary plus Mozilla's translator. Mirrors helper.py on the PC.
const ELISION = { l: 'le', d: 'de', j: 'je', m: 'me', t: 'te', s: 'se', n: 'ne', c: 'ce', qu: 'que', jusqu: 'jusque', lorsqu: 'lorsque', puisqu: 'puisque', quoiqu: 'quoique' }
const WHOLE = new Set(["aujourd'hui", "quelqu'un", "quelqu'une", "presqu'île", "prud'homme", "d'accord", "d'abord", "d'ailleurs"])
const PREFER = { est: 'être', es: 'être', suis: 'être', sont: 'être', était: 'être', été: 'être', fut: 'être', sera: 'être', sois: 'être', as: 'avoir', a: 'avoir', ai: 'avoir', eu: 'avoir', eut: 'avoir', ont: 'avoir', vais: 'aller', va: 'aller', vas: 'aller', ira: 'aller', fait: 'faire', font: 'faire', fit: 'faire', vit: 'voir', dit: 'dire', mit: 'mettre', peut: 'pouvoir', put: 'pouvoir', dut: 'devoir', sut: 'savoir', sait: 'savoir', crut: 'croire', prit: 'prendre', tint: 'tenir', vint: 'venir', veut: 'vouloir', lut: 'lire', vu: 'voir', pu: 'pouvoir', su: 'savoir', lu: 'lire', mis: 'mettre', pris: 'prendre', tenu: 'tenir', venu: 'venir', bel: 'beau', vieil: 'vieux', nouvel: 'nouveau', fol: 'fou', mol: 'mou' }
const SMALL = new Set("la le les un une des de du d l à au aux et ou où mais donc or ni car que qui quoi dont ce cet cette ces se s me te lui leur eux elle elles il ils on nous vous je tu moi toi soi ne pas plus y en son sa ses mon ma mes ton ta tes notre nos votre vos leurs dans par pour sur sous avec sans si comme tout tous toute toutes être avoir faire aller dire voir pouvoir vouloir très bien peu encore aussi même".split(' '))
const STOP = new Set("a an the of to in on at by for from with and or as is be it its that this not no one's one someone something used after before which who what have has had was were are his her he she they i you we my your their begin".split(' '))
const L = '[\\p{L}\\p{M}]+', plain = s => s.replace(/[\u2019\u02bc]/g, "'").replace(/\u00ad/g, '')
const norm = s => plain(s).trim().toLowerCase()

// ---------- dictionary: 512 small compressed pieces, opened only when needed ----------
let bytes, starts, notes
const opened = new Map()
export async function openDictionary(buffer) {
  const size = new DataView(buffer).getUint32(0, true), head = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, size)))
  let at = 4 + size
  starts = head.sizes.map(n => [at, at += n]); notes = head.notes; bytes = buffer
}
function shard(key) {
  let h = 5381
  for (const c of key.split(/[ '-]/, 1)[0]) for (let i = 0; i < c.length; i++) h = (Math.imul(h, 33) + (c.charCodeAt(i) & 255)) >>> 0
  const n = h % starts.length
  if (!opened.has(n)) {
    const stream = new Blob([new Uint8Array(bytes, starts[n][0], starts[n][1] - starts[n][0])]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
    opened.set(n, new Response(stream).json())
    if (opened.size > 160) opened.delete(opened.keys().next().value)
  }
  return opened.get(n)
}
const own = (o, k) => Object.hasOwn(o, k) ? o[k] : undefined
const entries = async (lang, key) => (own((await shard(key))[lang], key) || []).map(([word, pos, gender, senses]) => ({ word, pos, gender, senses: senses.map(([t, tags]) => [t, tags || []]) }))
const lemmas = async key => (own((await shard(key)).f, key) || []).map(([lemma, pos, n]) => [lemma, pos, notes[n].replace('~', lemma)])
const count = async key => own((await shard(key)).n, key) || 0
export async function known(word) { const k = norm(word), s = await shard(k); return !!(own(s.en, k) || own(s.fr, k) || own(s.f, k)) }

// ---------- translator, in its own thread so the page never freezes ----------
let worker, serial = 0
const waiting = new Map(), done = new Map(), pair = { from: 'fr', to: 'en' }
const call = (name, ...args) => new Promise((ok, no) => { waiting.set(++serial, [ok, no]); worker.postMessage({ id: serial, name, args }) })
export async function openTranslator(model, shortlist, vocab) {
  worker = new Worker('engine/translator-worker.js')
  worker.onmessage = ({ data }) => { const [ok, no] = waiting.get(data.id); waiting.delete(data.id); data.error ? no(Error(data.error.message)) : ok(data.result) }
  worker.onerror = e => { for (const [, no] of waiting.values()) no(Error(e.message || 'The translator stopped.')); waiting.clear() }
  await call('initialize', { cacheSize: 0 })
  await call('loadTranslationModel', pair, { model, shortlist, vocabs: [vocab] })
}
async function translate(texts) {
  const fresh = [...new Set(texts)].filter(t => t && !done.has(t))
  if (fresh.length) {
    const out = await call('translate', { models: [pair], texts: fresh.map(text => ({ text: plain(text), html: false })) })
    if (done.size > 1500) done.clear()
    fresh.forEach((t, i) => done.set(t, out[i].target.text.trim()))
  }
  return texts.map(t => done.get(t) || '')
}

// ---------- looking up ----------
function candidates(token, part) {
  token = norm(token); part = norm(part)
  let first = token
  if (!WHOLE.has(token) && token.includes("'")) {
    const i = token.indexOf("'"), head = token.slice(0, i)
    first = part === head && ELISION[head] ? ELISION[head] : token.slice(i + 1)
  }
  const out = [first, first.replace(/-(t-)?(je|tu|il|ils|elle|elles|on|nous|vous|le|la|les|lui|leur|moi|toi|y|en|ce|là|ci)$/, ''), part]
  if (ELISION[part] && token.includes("'")) out.push(ELISION[part])
  return [...new Set(out.filter(Boolean))]
}
const hintsOf = text => new Set((text.toLowerCase().match(/[a-z]+/g) || []).filter(w => w.length > 2 && !STOP.has(w)).map(w => w.slice(0, 5)))
const isCapital = s => { const c = s[0] || ''; return c !== c.toLowerCase() }

async function lookup(key, context = '', capital = false) {
  const options = [[key, null, ''], ...await lemmas(key)], hints = hintsOf(context), found = []
  for (const [order, [lemma, pos, note]] of options.entries()) {
    for (const e of await entries('en', lemma)) {
      if (pos && e.pos !== pos) continue
      const scored = e.senses.map(s => [[...hintsOf(s[0])].some(w => hints.has(w)), s])
      const score = 3 * scored.some(s => s[0]) - order * 0.5 - 4 * (isCapital(e.word) && !capital) + 6 * (lemma === PREFER[key] && e.pos !== 'noun')
      e.senses = [...scored.filter(s => s[0]), ...scored.filter(s => !s[0])].map(s => s[1])
      found.push({ score, lemma, note, e })
    }
  }
  found.sort((a, b) => b.score - a.score)
  let lemma = key, note = '', best = null, pos = null, others = []
  if (found.length) {
    ({ lemma, note, e: best } = found[0]); pos = best.pos
    others = found.slice(1, 4).map(f => f.e).filter(e => !/surname/.test(e.senses[0][0]) && (e.word !== best.word || e.pos !== pos)).slice(0, 2)
  } else for (const [l, p, n] of options) if ((await entries('fr', l)).length) { lemma = l; pos = p; note = n; break }
  const french = await entries('fr', lemma), matching = french.filter(e => e.pos === pos), same = matching.length ? matching : french
  if (!best && !same.length) return null
  const head = best || same[0]
  return { word: head.word, pos: head.pos, gender: head.gender || same[0]?.gender || '', note: lemma === key ? '' : note, clicked: key,
    en: best ? best.senses.slice(0, 4) : [], fr: same.slice(0, 2).flatMap(e => e.senses).slice(0, 3),
    others: others.map(e => ({ word: e.word, pos: e.pos, en: e.senses[0][0] })) }
}

async function phrases(sentence) {
  const text = sentence.replace(/[\u2019\u02bc]/g, "'").toLowerCase(), words = [...text.matchAll(new RegExp(L, 'gu'))].map(m => [m.index, m.index + m[0].length])
  const shape = new RegExp(`^${L}(?:[ '-]+${L})*$`, 'u'), skip = new Set(['de la', "de l'", 'à la', "à l'"]), out = []
  for (let i = 0; i < words.length; i++) {
    const [s, firstEnd] = words[i], verbs = (await lemmas(text.slice(s, firstEnd))).slice(0, 2).filter(l => l[1] === 'verb')
    search: for (let n = Math.min(6, words.length - i); n > 1; n--) {
      const e = words[i + n - 1][1], piece = text.slice(s, e)
      if (!piece.includes(' ') || !shape.test(piece)) continue
      for (const t of [piece, ...verbs.map(([l]) => l + piece.slice(firstEnd - s))])
        if (!skip.has(t) && (await entries('en', t)).length) { out.push([s, e, t]); i += n - 1; break search }
    }
  }
  return out
}

export async function explainWord({ token, part, offset, sentence }) {
  const [context] = await translate([sentence])
  let result = null, phrase = null
  for (const key of candidates(token, part)) if (result = await lookup(key, context, isCapital(part))) break
  for (const [s, e, k] of await phrases(sentence)) if (s <= offset && offset < e && k !== result?.clicked) { phrase = await lookup(k, context); break }
  if (!result && !phrase) return { word: part, missing: true, guess: (await translate([part]))[0] }
  if (!result) { result = phrase; phrase = null }
  const mine = result.fr.slice(0, 2).map(s => s[0]), theirs = phrase ? phrase.fr.slice(0, 1).map(s => s[0]) : [], out = await translate([...mine, ...theirs])
  result.explain = out.slice(0, mine.length)
  if (phrase) { phrase.explain = out.slice(mine.length); result.phrase = phrase }
  return result
}

export async function explainSentence(text) {
  const [translation] = await translate([text]), flat = text.replace(/[\u2019\u02bc]/g, "'"), out = [], used = [], keys = new Set()
  for (const [s, e, key] of await phrases(text)) {
    if (keys.has(key) || key.match(new RegExp(L, 'gu')).every(w => SMALL.has(w))) continue
    const item = await lookup(key, translation)
    if (item) { keys.add(key); used.push([s, e]); out.push([s, 0, item]) }
  }
  for (const m of flat.matchAll(new RegExp(`${L}(?:['-]${L})*`, 'gu'))) {
    const token = m[0], at = m.index
    if (used.some(([s, e]) => s <= at && at < e)) continue
    const before = flat.slice(0, at).trimEnd().slice(-1)
    if (isCapital(token) && at > 0 && !'.!?«—–"“'.includes(before)) continue // a name inside the sentence
    let item = null, key
    for (key of candidates(token, token.slice(token.lastIndexOf("'") + 1))) if (item = await lookup(key, translation, isCapital(token))) break
    if (!item) continue
    const lemma = norm(item.word)
    if (SMALL.has(lemma) || SMALL.has(key) || keys.has(lemma) || item.pos === 'name') continue
    keys.add(lemma); out.push([at, Math.max(await count(lemma), await count(key)), item])
  }
  const words = out.filter(o => o[1] < 6000).sort((a, b) => a[1] - b[1]).slice(0, 8).sort((a, b) => a[0] - b[0]).map(o => o[2])
  const english = await translate(words.map(w => w.fr[0]?.[0] || ''))
  words.forEach((w, i) => w.explain = english[i] ? [english[i]] : [])
  return { translation, words }
}
