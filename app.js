import { readBook } from "./m4b.js";

const $ = id => document.getElementById(id);
const audio = $("audio");
const standalone = navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// ---------- storage: books live on the phone ----------
const db = await new Promise((ok, no) => {
  const r = indexedDB.open("lector", 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore("books", { keyPath: "id" });   // details, cover, place
    r.result.createObjectStore("audio");                      // the sound itself, by edition id
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
const store = (name, mode, fn) => new Promise((ok, no) => {
  const tx = db.transaction(name, mode), r = fn(tx.objectStore(name));
  tx.oncomplete = () => ok(r?.result);
  tx.onerror = tx.onabort = () => no(tx.error);
});
const prefs = Object.assign({ speed: 1, keys: "skip", method: 1, notes: "read" }, JSON.parse(localStorage.getItem("prefs") || "{}"));
const savePrefs = () => localStorage.setItem("prefs", JSON.stringify(prefs));

// ---------- a short diary of what the sound did, to find out why it stops ----------
const VERSION = 9;
const diary = JSON.parse(localStorage.getItem("diary") || "[]");
let noted = 0;
function log(what) {
  const s = navigator.audioSession;
  diary.push([new Date().toTimeString().slice(0, 8), what, document.hidden ? "locked/hidden" : "on screen",
    audio.paused ? "paused" : "playing", audio.currentTime.toFixed(1), s ? `${s.type}/${s.state ?? "?"}` : "no session"].join(" | "));
  diary.splice(0, diary.length - 120);
  try { localStorage.setItem("diary", JSON.stringify(diary)); } catch { /* full */ }
}

// The place is kept in localStorage while playing: books hold pictures and are slow to rewrite.
const places = JSON.parse(localStorage.getItem("places") || "{}");
const settle = b => { const p = places[b.id]; if (p && p.t >= b.played) Object.assign(b, { position: p.at, played: p.t }); return b; };

// Recordings carry the voice's number, so a name can change here without touching any book. The converter has the same list.
const NAMES = { One: "Thomas", Three: "Francis", Four: "Augustine", Five: "Benedict", Six: "Ambrose" };
const nameOf = e => NAMES[e.voice || "One"] || e.voice;

// ---------- library ----------
const pageAt = (e, t) => { let p = 0; for (const [n, s] of e.pages || []) { if (s > t + .05) break; p = n; } return p; };
let url = null, book = null, edition = null, chapter = 0, sleep = { mode: "off" }, wanted = false;

const clock = s => {
  s = Math.max(0, Math.round(s || 0));
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
};
const span = s => { const m = Math.round(s / 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
function note(text) { $("note").textContent = text; $("note").hidden = !text; }

// Pictures are kept as text, because iPhone can fail to show pictures stored as files.
const asText = blob => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(r.result);
  r.onerror = () => no(r.error);
  r.readAsDataURL(blob);
});
async function mendCover(b) {
  if (!b.cover || typeof b.cover === "string") return;
  let text = null;
  try { text = await asText(b.cover); } catch { /* lost: take it from the audiobook again */ }
  for (const e of text && b.cover.size ? [] : b.editions) try {
    const file = await store("audio", "readonly", s => s.get(e.id));
    const { cover } = await readBook(new File([file], "book.m4b"));
    if (cover) { text = await asText(cover); break; }
  } catch { /* try the next voice */ }
  b.cover = text;
  if (text) await store("books", "readwrite", s => s.put(b)).catch(() => {});
}

let editing = false;                                          // Remove is only offered after Edit library
$("edit").onclick = () => { editing = !editing; showLibrary(); };

async function showLibrary() {
  $("player").hidden = true;
  $("library").hidden = false;
  const books = (await store("books", "readonly", s => s.getAll())).map(settle).sort((a, b) => b.played - a.played);
  for (const b of books) await mendCover(b);
  $("books").replaceChildren(...books.map(b => {
    const li = document.createElement("li"), open = document.createElement("button"), del = document.createElement("button");
    open.className = "open";
    const pic = document.createElement(b.cover ? "img" : "div");
    if (b.cover) { pic.src = b.cover; pic.alt = ""; } else pic.className = "blank";
    const words = document.createElement("span"), t = document.createElement("span"), s = document.createElement("small");
    t.className = "t"; t.textContent = b.title;
    const e = b.editions.find(x => x.id === b.current) || b.editions[0], left = e.duration - b.position;
    const pg = b.position > 5 && left >= 5 && pageAt(e, b.position);
    s.textContent = [b.author, pg && `Page ${pg} of ${e.pageCount}`, b.position > 5 ? (left < 5 ? "Finished" : `${span(left)} left`) : span(e.duration)].filter(Boolean).join(" · ");
    words.append(t, s); open.append(pic, words);
    open.onclick = () => openBook(b.id);
    del.className = "del"; del.textContent = "Remove"; del.setAttribute("aria-label", `Remove ${b.title}`);
    del.onclick = () => sheet(`Remove ${b.title}?`, "This deletes the audiobook and your place in it from this phone. Bookmarks are kept in case you add it again.", [
      { name: "Remove this book", pick: () => removeBook(b) }], "Cancel");
    li.append(open);
    if (editing) li.append(del);
    return li;
  }));
  const gate = ios && !standalone && !sessionStorage.anyway;
  $("install").hidden = !gate;
  $("add").hidden = gate;
  $("empty").hidden = gate || books.length > 0;
  $("edit").hidden = !books.length;
  $("edit").textContent = editing ? "Done editing" : "Edit library";
}

async function removeBook(b) {
  editing = false;
  if (book?.id === b.id) { audio.pause(); audio.removeAttribute("src"); audio.load(); book = null; }
  await store("audio", "readwrite", s => { b.editions.forEach(e => s.delete(e.id)); });
  await store("books", "readwrite", s => s.delete(b.id));
  delete places[b.id];
  localStorage.setItem("places", JSON.stringify(places));
  showLibrary();
}

// The same spot in another recording of the book: the chapter, and how far into it
function sameSpot(from, to, at) {
  let i = 0;
  while (i + 1 < from.chapters.length && from.chapters[i + 1].start <= at + .05) i++;
  if (from.chapters.length !== to.chapters.length) return at / from.duration * to.duration;
  const a = from.chapters[i].start, b = from.chapters[i + 1]?.start ?? from.duration;
  const c = to.chapters[i].start, d = to.chapters[i + 1]?.start ?? to.duration;
  return c + Math.min(1, (at - a) / (b - a)) * (d - c);
}

// New recordings take the place of the old ones. To have several voices of a book, add their files together.
async function replaceOld(id, fresh, before) {
  const b = await store("books", "readonly", s => s.get(id)), old = b.editions.filter(e => !fresh.has(e.id));
  b.editions = b.editions.filter(e => fresh.has(e.id));
  const from = before.editions.find(e => e.id === before.current) || before.editions[0];
  const to = b.editions.find(e => e.id === before.current) || b.editions[0];
  b.current = to.id;
  b.position = sameSpot(from, to, before.position);
  b.played = Date.now();
  await store("books", "readwrite", s => s.put(b));           // only now is the old sound let go
  await store("audio", "readwrite", s => { old.forEach(e => s.delete(e.id)); });
  delete places[id];
  localStorage.setItem("places", JSON.stringify(places));
}

async function addFiles(files) {
  let added = 0;
  const known = new Map(), fresh = new Map();                 // books as they were, and what was added to each
  const failed = [];
  navigator.storage?.persist?.();
  for (const file of files) {
    note(`Copying ${file.name}…`);
    try {
      if (!/\.(m4b|m4a|mp3)$/i.test(file.name)) throw new Error("is not an audiobook. Pick the .m4b file, not the PDF");
      const info = await readBook(file);
      if (!info.duration) info.duration = await measure(file);
      if (!info.chapters.length) info.chapters = [{ start: 0, title: info.title }];
      const id = `${info.title}|${info.author}`;
      const e = { id: `${id}|${info.voice}`, voice: info.voice, chapters: info.chapters, duration: info.duration, pages: info.pages, pageCount: info.pageCount, notes: info.notes };
      if (book?.id === id) { keep(); audio.pause(); audio.removeAttribute("src"); audio.load(); book = edition = null; }
      const had = await store("books", "readonly", s => s.get(id));
      if (had && !known.has(id) && !fresh.has(id)) known.set(id, structuredClone(settle(had)));
      await store("audio", "readwrite", s => s.put(new Blob([file], { type: /mp3$/i.test(file.name) ? "audio/mpeg" : "audio/mp4" }), e.id));
      const b = had || { id, title: info.title, author: info.author, editions: [], position: 0, played: 0, current: e.id };
      b.cover = info.cover ? await asText(info.cover) : b.cover;
      b.editions = [...b.editions.filter(x => x.id !== e.id), e];
      await store("books", "readwrite", s => s.put(b));
      fresh.set(id, (fresh.get(id) || new Set()).add(e.id));
      added++;
    } catch (err) {
      failed.push(err?.name === "QuotaExceededError" ? `There is not enough free space on this phone for ${file.name}.`
        : `${file.name} ${err?.message || "could not be read"}.`);
    }
  }
  for (const [id, before] of known) if (fresh.has(id)) await replaceOld(id, fresh.get(id), before);
  const renewed = [...known.keys()].filter(id => fresh.has(id)).length;
  note(failed.join(" ") || (renewed && renewed === fresh.size ? "The new recording has replaced the old one. Your place was kept." : added === 1 ? "Book added. It will play without a signal." : `${added} books added. They will play without a signal.`));
  showLibrary();
}
const measure = file => new Promise((ok, no) => {
  const a = new Audio(), u = URL.createObjectURL(file);
  a.preload = "metadata";
  a.onloadedmetadata = () => { URL.revokeObjectURL(u); ok(a.duration); };
  a.onerror = () => { URL.revokeObjectURL(u); no(new Error("could not be read as audio")); };
  a.src = u;
});

// ---------- playing ----------
const chapters = () => edition.chapters;
const endOf = i => chapters()[i + 1]?.start ?? edition.duration;
const chapterAt = t => { let i = 0; while (i + 1 < chapters().length && chapters()[i + 1].start <= t + .05) i++; return i; };
const place = () => pending ?? audio.currentTime;
const notesOf = i => (edition.notes || []).find(s => s >= chapters()[i].start && s < endOf(i));   // where its footnotes begin
const inNotes = () => { const s = edition && notesOf(chapterAt(place())); return s !== undefined && place() >= s - .05; };
function skipNotes() {
  if (!inNotes()) return;
  const i = chapterAt(place());
  if (sleep.mode === "chapter") { go(endOf(i) - .3); pause(); setSleep({ mode: "off" }); return; }
  go(i + 1 < chapters().length ? chapters()[i + 1].start : edition.duration);
}
let pending = null;                                           // where to start once the sound is ready

async function openBook(id) {
  editing = false;
  note("");
  if (book?.id !== id) {
    keep();
    book = settle(await store("books", "readonly", s => s.get(id)));
    await mendCover(book);
    await loadEdition(book.editions.find(e => e.id === book.current) || book.editions[0], book.position);
  }
  $("library").hidden = true;
  $("player").hidden = false;
  draw();
}

async function loadEdition(e, at) {
  let blob = await store("audio", "readonly", s => s.get(e.id));
  // iPhone may refuse to read stored files while locked, so hold the sound in memory where it fits
  if (blob && blob.size < 250e6) try { blob = new Blob([await blob.arrayBuffer()], { type: blob.type }); } catch { /* use the file */ }
  if (!blob) { note("The sound for this book is missing. Please add it again."); return showLibrary(); }
  edition = e;
  book.current = e.id;
  if (url) URL.revokeObjectURL(url);
  url = URL.createObjectURL(blob);
  pending = at >= e.duration - 2 ? 0 : at;                    // a finished book starts over
  audio.src = url;
  chapter = chapterAt(pending);
  $("art").style.visibility = book.cover ? "" : "hidden";
  if (book.cover) $("cover").src = book.cover;
  announce();
}
audio.addEventListener("loadedmetadata", () => {
  audio.playbackRate = audio.defaultPlaybackRate = prefs.speed;
  if (pending !== null) { audio.currentTime = pending; pending = null; }
  draw();
});

let kept = 0;
function keep(whole = true) {
  if (!book || !edition) return;
  kept = Date.now();
  book.position = place();
  book.played = kept;
  places[book.id] = { at: book.position, t: kept };
  try { localStorage.setItem("places", JSON.stringify(places)); } catch { /* full */ }
  if (!whole) return;
  store("books", "readwrite", s => s.put(book)).catch(() => {});
}
let watch = 0, hid = 0;
// The phone can quietly drop this back to a sound that stops with the screen. Changing it away and back asks for it anew.
function claim() {
  if (navigator.audioSession && prefs.method === 1) try { navigator.audioSession.type = "auto"; navigator.audioSession.type = "playback"; } catch { /* older iPhones */ }
}
function refresh() {                                          // give the phone a fresh sound source at the same place
  pending = place();
  audio.src = url;
}
function play() {
  wanted = true;
  claim();
  if (!document.hidden && audio.paused) refresh();            // a reopened web app can play in silence unless the source is new
  const from = place();
  clearTimeout(watch);
  watch = setTimeout(() => {                                  // says it is playing, but nothing moves
    if (wanted && !audio.paused && Math.abs(audio.currentTime - from) < .1) { log("stuck, trying again"); refresh(); audio.play().catch(() => {}); }
  }, 3000);
  return audio.play().catch(err => { log(`play refused: ${err.name}`); draw(); });
}
function pause() { wanted = false; audio.pause(); }
let jumped = false, among = false;                            // moved by hand; was among the footnotes at the last tick
function go(t) {
  jumped = true;
  t = Math.min(Math.max(0, t), edition.duration - .2);
  if (audio.readyState) audio.currentTime = t; else pending = t;
  tick();
}
const skip = d => go(place() + d);
function step(d) {                                            // "previous" first returns to the chapter's start
  const i = chapterAt(place());
  if (d < 0) go(chapters()[place() - chapters()[i].start > 4 ? i : Math.max(0, i - 1)].start);
  else if (i + 1 < chapters().length) go(chapters()[i + 1].start);
}

function tick() {
  if (!edition) return;
  const i = chapterAt(place());
  const notes = inNotes(), wentIn = notes && !among && !jumped && !audio.paused;
  if (i !== chapter || notes !== among) {
    const wentOn = i === chapter + 1 && !jumped;
    among = notes;
    chapter = i;
    announce();
    position();
    if (sleep.mode === "chapter" && wentOn && !audio.paused) { pause(); setSleep({ mode: "off" }); }
  }
  jumped = false;
  if (wentIn && prefs.notes === "skip") skipNotes();
  if (sleep.until && Date.now() >= sleep.until) { pause(); setSleep({ mode: "off" }); }
  if (Date.now() - kept > 5000) keep(false);
  if (document.hidden && Date.now() - noted > 5000) { noted = Date.now(); log("still going"); }
  drawPlace();
}
audio.addEventListener("timeupdate", tick);
audio.addEventListener("seeked", tick);
audio.addEventListener("play", draw);
audio.addEventListener("playing", () => { bindKeys(); announce(); position(); });
for (const k of ["playing", "pause", "ended", "error", "stalled", "waiting", "emptied"]) audio.addEventListener(k, () => log(k));
audio.addEventListener("ratechange", position);
audio.addEventListener("seeked", position);
audio.addEventListener("pause", () => {
  keep(); draw(); position();
  // Paused by the screen locking, not by a button. Later pauses are left alone: they can be headphones coming out.
  if (wanted && prefs.method === 1 && document.hidden && Date.now() - hid < 2000 && !audio.ended) { hid = 0; log("locking paused it, playing on"); claim(); audio.play().catch(err => log(`refused: ${err.name}`)); }
});
audio.addEventListener("ended", () => { wanted = false; sleep = { mode: "off" }; keep(); draw(); });
audio.addEventListener("error", () => {
  if (audio.getAttribute("src")) { note("This book could not be played. Try removing it and adding it again."); showLibrary(); }
});
addEventListener("pagehide", keep);
document.addEventListener("visibilitychange", () => {
  if (edition) log(document.hidden ? "LOCKED or left" : "BACK on screen");
  if (document.hidden) { hid = Date.now(); keep(); }
  else if (edition) draw();
});

// ---------- lock screen, headphones and car ----------
if (navigator.audioSession) {
  claim();
  let cut = 0;                                                // a call or Siri took over while playing
  navigator.audioSession.addEventListener?.("statechange", () => {
    log("session changed");
    if (navigator.audioSession.state === "interrupted" && wanted) cut = Date.now();
    else if (navigator.audioSession.state === "active" && cut && wanted && audio.paused) { cut = 0; play(); }
  });
}
let artwork = [];
function announce() {
  if (!("mediaSession" in navigator) || !book || prefs.method === 2) return;
  if (announce.book !== book.id) {
    announce.book = book.id;
    artwork = [{ src: new URL("icon-512.png", location).href, sizes: "512x512", type: "image/png" }];
    if (book.cover) artwork = [{ src: book.cover, sizes: "583x900", type: book.cover.slice(5, book.cover.indexOf(";")) }];
  }
  navigator.mediaSession.metadata = new MediaMetadata({
    title: (inNotes() ? "Notes: " : "") + chapters()[chapter].title, artist: book.author || book.title, album: book.title, artwork });
}
function bindKeys() {
  if (!("mediaSession" in navigator) || prefs.method === 2) return;
  const on = (k, f) => { try { navigator.mediaSession.setActionHandler(k, f); } catch { /* not on this phone */ } };
  on("play", play);
  on("pause", pause);
  on("seekto", d => go(chapters()[chapter].start + d.seekTime));
  const chap = prefs.keys === "chapter";                      // iPhone shows one pair or the other
  on("previoustrack", chap ? () => step(-1) : null);
  on("nexttrack", chap ? () => step(1) : null);
  on("seekbackward", chap ? null : () => skip(-15));
  on("seekforward", chap ? null : () => inNotes() ? skipNotes() : skip(30));   // among the notes, on to the next chapter
}

// ---------- drawing ----------
const names = { skip: "Skip", chapter: "Chapter" };
function draw() {
  if (!edition || $("player").hidden) return drawPlace();
  $("book").textContent = [book.title, book.author].filter(Boolean).join(" · ");
  $("playIcon").setAttribute("d", audio.paused ? "M8 5v14l11-7z" : "M7 5h3v14H7zM14 5h3v14h-3z");
  $("play").setAttribute("aria-label", audio.paused ? "Play" : "Pause");
  $("speedNow").textContent = `${prefs.speed}×`;
  $("voiceNow").textContent = nameOf(edition);
  $("keysNow").textContent = names[prefs.keys];
  $("notesNow").textContent = !edition.notes?.length ? "None" : prefs.notes === "skip" ? "Skip" : "Read";
  $("marksNow").textContent = marksOf().length || "None";
  drawPlace();
}
let dragging = false;
function position() {                                         // told only on changes: the lock screen counts by itself
  if (!edition || !("mediaSession" in navigator) || prefs.method === 2) return;
  const start = chapters()[chapter].start, len = Math.max(.1, endOf(chapter) - start);
  navigator.mediaSession.playbackState = audio.paused ? "paused" : "playing";
  try { navigator.mediaSession.setPositionState({ duration: len, position: Math.min(len, Math.max(0, place() - start)), playbackRate: prefs.speed }); } catch { /* older iPhones */ }
}
function drawPlace() {
  if (!edition) return;
  const c = chapters()[chapter], len = Math.max(.1, endOf(chapter) - c.start), at = Math.min(len, Math.max(0, place() - c.start));
  if ($("player").hidden || document.hidden) return;
  $("chapter").textContent = c.title;
  $("skipNotes").hidden = !inNotes();
  if (!dragging) $("seek").value = at / len * 1000;
  const shown = dragging ? $("seek").value / 1000 * len : at;
  $("seek").setAttribute("aria-valuetext", `${clock(shown)} of ${clock(len)}`);
  $("now").textContent = clock(shown);
  $("left").textContent = `-${clock((len - shown) / prefs.speed)}`;
  const t = place(), pg = pageAt(edition, t), done = Math.min(1, t / edition.duration);
  $("page").textContent = pg ? `Page ${pg} of ${edition.pageCount}` : `Chapter ${chapter + 1} of ${chapters().length}`;
  $("percent").textContent = `${Math.floor(done * 100)}%`;
  $("fill").style.width = `${done * 100}%`;
  $("heard").textContent = `${clock(t)} of ${clock(edition.duration)}`;
  $("rest").textContent = `${span((edition.duration - t) / prefs.speed)} left`;
  $("sleepNow").textContent = sleep.until ? `${Math.max(1, Math.ceil((sleep.until - Date.now()) / 60000))} min` : sleep.mode === "chapter" ? "Chapter" : "Off";
}
function setSleep(s) { sleep = s; drawPlace(); }

// ---------- bookmarks ----------
// Kept as "so far into that chapter", so they still fit when the book is recorded again in another voice
const marks = JSON.parse(localStorage.getItem("marks") || "{}");
const marksOf = () => marks[book.id] || [];
const spotOf = m => {
  if (m.of !== chapters().length) return m.whole * edition.duration;
  const s = chapters()[m.chapter].start;
  return s + m.part * (endOf(m.chapter) - s);
};
function setMarks(list) {
  marks[book.id] = list.sort((a, b) => a.whole - b.whole);
  localStorage.setItem("marks", JSON.stringify(marks));
  draw();
}
let shown = 0;
function addMark() {
  const t = place(), i = chapterAt(t), s = chapters()[i].start;
  if (!marksOf().some(m => Math.abs(spotOf(m) - t) < 5))
    setMarks([...marksOf(), { chapter: i, of: chapters().length, part: (t - s) / (endOf(i) - s), whole: t / edition.duration }]);
  $("mark").classList.add("done");
  $("mark").setAttribute("aria-label", "Bookmark added");
  clearTimeout(shown);
  shown = setTimeout(() => { $("mark").classList.remove("done"); $("mark").setAttribute("aria-label", "Add a bookmark here"); }, 2500);
}
function showMarks() {
  sheet("Bookmarks", marksOf().length ? "Tap one to listen from there." : "None in this book yet. The ribbon at the top adds one too.", [
    { name: "Add a bookmark here", pick: addMark },
    ...marksOf().map(m => {
      const t = spotOf(m), i = chapterAt(t), pg = pageAt(edition, t);
      return { name: [pg && `Page ${pg}`, chapters()[i].title].filter(Boolean).join(" · "), side: clock(t), pick: () => { go(t); play(); },
        drop: () => { setMarks(marksOf().filter(x => x !== m)); showMarks(); } };
    })]);
}

// ---------- sheets ----------
function sheet(title, text, options, close = "Done") {
  $("sheetClose").textContent = close;
  $("sheetTitle").textContent = title;
  $("sheetNote").textContent = text;
  $("options").replaceChildren(...options.map(o => {
    const b = document.createElement("button"), s = document.createElement("span");
    s.textContent = o.name; b.append(s);
    if (o.side) { const m = document.createElement("small"); m.textContent = o.side; b.append(m); }
    b.setAttribute("aria-pressed", !!o.on);
    b.onclick = () => { o.pick(); $("sheet").close(); draw(); };
    if (!o.drop) return b;
    const row = document.createElement("div"), x = document.createElement("button");
    row.className = "row"; x.className = "drop"; x.textContent = "Remove"; x.setAttribute("aria-label", `Remove ${o.name}`);
    x.onclick = o.drop;
    row.append(b, x);
    return row;
  }));
  if (!$("sheet").open) $("sheet").showModal();
  $("options").querySelector("[aria-pressed=true]")?.scrollIntoView({ block: "center" });
}
const sheets = {
  speed: () => sheet("Reading speed", "Changes right away and stays set for every book.",
    [.7, .8, .9, 1, 1.1, 1.2, 1.3, 1.5, 1.75, 2].map(v => ({ name: v === 1 ? "1× normal" : `${v}×`, on: v === prefs.speed,
      pick: () => { prefs.speed = v; savePrefs(); audio.playbackRate = audio.defaultPlaybackRate = v; } }))),
  voice: () => sheet("Voice", book.editions.length > 1 ? "Your place is kept when you switch."
    : "This book has one voice on this phone. To add another, make it on the Mac with Change Voice or Speed, then add that file too.",
    book.editions.map(e => ({ name: nameOf(e), on: e === edition, pick: () => switchVoice(e) }))),
  sleep: () => sheet("Sleep timer", "Pauses the book and keeps your place.", [
    { name: "Off", on: sleep.mode === "off", pick: () => setSleep({ mode: "off" }) },
    { name: "End of this chapter", on: sleep.mode === "chapter", pick: () => setSleep({ mode: "chapter" }) },
    ...[10, 15, 20, 30, 45, 60, 90].map(m => ({ name: `${m} minutes`, on: sleep.mode === m, pick: () => setSleep({ mode: m, until: Date.now() + m * 60000 }) }))]),
  notes: () => sheet("Footnotes", edition.notes?.length ? "They come at the end of each chapter. While they are read, Skip notes goes on to the next chapter."
    + (prefs.keys === "skip" ? " So does the forward button in the car or on the lock screen." : " So does the next button in the car or on the lock screen.")
    : "This recording has no footnotes marked.", [
    { name: "Read them", on: prefs.notes !== "skip", pick: () => { prefs.notes = "read"; savePrefs(); } },
    { name: "Always skip them", on: prefs.notes === "skip", pick: () => { prefs.notes = "skip"; savePrefs(); if (inNotes()) skipNotes(); } }]),
  marks: showMarks,
  keys: () => sheet("Car, headphone and lock screen buttons", "What the forward and back buttons do.", [
    { name: "Skip 30 seconds ahead or 15 back", on: prefs.keys === "skip", pick: () => { prefs.keys = "skip"; savePrefs(); bindKeys(); } },
    { name: "Change chapter", on: prefs.keys === "chapter", pick: () => { prefs.keys = "chapter"; savePrefs(); bindKeys(); } }]),
};
async function switchVoice(e) {
  if (e === edition) return;
  const was = !audio.paused;
  await loadEdition(e, sameSpot(edition, e, place()));
  if (was) play();
  draw();
}

// ---------- buttons ----------
$("add").onclick = () => $("file").click();
$("file").onchange = async e => { const f = [...e.target.files]; if (f.length) await addFiles(f); e.target.value = ""; };
$("anyway").onclick = () => { sessionStorage.anyway = 1; showLibrary(); };
$("back").onclick = () => { keep(); showLibrary(); };
$("play").onclick = () => audio.paused ? play() : pause();
$("rew").onclick = () => skip(-15);
$("fwd").onclick = () => skip(30);
$("prev").onclick = () => step(-1);
$("next").onclick = () => step(1);
$("skipNotes").onclick = skipNotes;
$("mark").onclick = addMark;
$("openChapters").onclick = () => sheet("Chapters", book.title, chapters().map((c, i) =>
  ({ name: c.title, side: clock(endOf(i) - c.start), on: i === chapter, pick: () => { go(c.start); play(); } })));
$("seek").oninput = () => { dragging = true; drawPlace(); };
$("seek").onchange = () => {
  dragging = false;
  const s = chapters()[chapter].start;
  go(s + $("seek").value / 1000 * (endOf(chapter) - s - .3));
};
for (const b of document.querySelectorAll("[data-sheet]")) b.onclick = sheets[b.dataset.sheet];
$("sheet").onclick = e => { if (e.target === $("sheet")) $("sheet").close(); };

// Method 1 asks the phone for a playback session. Method 2 is a bare sound with nothing asked for.
$("method").textContent = `Sound method ${prefs.method}`;
$("method").onclick = () => { prefs.method = prefs.method === 1 ? 2 : 1; savePrefs(); log(`changed to method ${prefs.method}`); keep(); location.reload(); };
$("version").textContent = `Version ${VERSION}`;
$("report").onclick = async () => {
  const phone = (navigator.userAgent.match(/OS [\d_]+|Version\/[\d.]+|CriOS\/[\d.]+/g) || []).join(" ");
  const text = [`Lector ${VERSION}, sound method ${prefs.method}, ${standalone ? "from the icon" : "in a browser"}, ${phone}`, ...diary].join("\n");
  $("diary").value = text;
  $("diary").hidden = false;
  try { await navigator.clipboard.writeText(text); note("Sound report copied. Paste it into your Claude chat."); } catch { note("Select the report below and copy it."); }
};

bindKeys();
showLibrary();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");   // a new version shows the next time Lector is opened
