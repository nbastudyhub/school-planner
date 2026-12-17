// School Planner widget: days to the next school break, crossed off day by day,
// with work due and unread emails. Reads only counts and public term dates
// from the Planner's /api/widget address.
const API = "https://schoolplanner.up.railway.app/api/widget";
const APP = "https://schoolplanner.up.railway.app/";

const FULL = { maxWidth: "infinity", maxHeight: "infinity" };
const system = ({ ground = { light: "#FFFFFF", dark: "#1F1F1F" }, well = { light: "#F4F4F4", dark: "#2C2C2C" }, ink = { light: "#1A1A1A", dark: "#EFEFEF" }, gray = { light: "#1A1A1AB3", dark: "#EFEFEFB3" }, accent = ink, muted = { light: "#1A1A1A9E", dark: "#EFEFEF8C" } } = {}) => {
  const t = (s, font, weight, o = {}) => Text(String(s), { font, weight, color: ink, lineLimit: 1, ...o }), pill = (label, color, { icon, font = 15, ...o }) => HStack({ spacing: 6, clip: "capsule", ...o }, icon ? Icon(icon, { font: 17, weight: "semibold", color }) : null, t(label, font, "semibold", { color, padding: { trailing: icon ? 4 : 0 } }));
  return { ground, well, ink, gray, accent, muted, t, second: (s, font = 15, o = {}) => t(s, font, "regular", { color: gray, ...o }),
    main: (label, action, args, o = {}) => Button({ action, args }, pill(label, ground, { height: 40, padding: { horizontal: 16 }, background: ink, ...o })),
    quiet: (label, action, args, o = {}) => Button({ action, args }, pill(label, ink, { height: 32, padding: { horizontal: 12 }, border: { color: { color: ink, opacity: 0.2 }, width: 1 }, ...o })),
    round: (icon, label, action, args, o = {}) => Button({ action, args }, Icon(icon, { label, font: 17, color: gray, width: 32, height: 32, ...o })),
    tile: (name, o = {}) => Icon(name, { font: 20, color: accent, width: 36, height: 36, background: well, cornerRadius: 12, ...o }),
    hero: (label, value, font = 34, o = {}) => VStack({ align: "leading", spacing: 2 }, t(label, 15, "regular", { color: gray }), t(value, font, "bold", { contentTransition: "numericText", accentable: true, ...o })),
    pair: (title, line, font = 15, o = {}) => VStack({ align: "leading", spacing: font > 13 ? 6 : 4, maxWidth: "infinity", frameAlign: "leading" }, t(title, font, "semibold", o), line ? t(line, font, "regular", { color: gray, ...o }) : null),
    chip: (value, font = 15, o = {}) => t(value, font, "bold", { color: ground, background: accent, cornerRadius: 10, height: 36, padding: { horizontal: 8 }, ...o }),
    box: (o, ...kids) => VStack({ align: "leading", spacing: 6, padding: 12, background: well, cornerRadius: 16, ...o }, kids),
    root: { containerBackground: { linear: [ground, ground] }, tint: accent, color: ink, lineGap: 3, padding: 4, ...FULL } }; };

// Dates (from start.js, as they are)
const DAY = 86400000;
const dayAt = (year, month, day) => Date.UTC(year, month - 1, day) / DAY;
const FORMATS = new Map(), formatOf = (locale, options) => { const key = locale + JSON.stringify(options); if (!FORMATS.has(key)) FORMATS.set(key, new Intl.DateTimeFormat(locale, options)); return FORMATS.get(key); };
const dayOf = (when, zone) => {
  if (typeof when === "string" && /^\d{4}-\d{2}-\d{2}([T ][\d:.]+)?$/.test(when)) return dayAt(+when.slice(0, 4), +when.slice(5, 7), +when.slice(8, 10));
  if (typeof when === "number" && Math.abs(when) < 1e7) return when;
  const date = new Date(typeof when === "number" && when >= 1e9 && when < 4e9 ? when * 1000 : when ?? NaN), p = {};
  if (isNaN(date)) return NaN;
  for (const { type, value } of formatOf("en-US", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(date)) p[type] = +value;
  return dayAt(p.year, p.month, p.day);
};
const partsOf = day => { const d = new Date(day * DAY); return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, n: d.getUTCDate(), weekday: d.getUTCDay() }; };
const sayDay = (day, locale, options = { weekday: "short", month: "short", day: "numeric" }) => formatOf(locale, { ...options, timeZone: "UTC" }).format(new Date(day * DAY));
const count = (n, one, many = one + "s") => n + " " + (+n === 1 ? one : many);
const daysFrom = (first, n) => Array.from({ length: n }, (_, i) => first + i);
const midnights = (now, n = 3) => Array.from({ length: n }, (_, i) => { const d = new Date(now); return { at: new Date(d.getFullYear(), d.getMonth(), d.getDate() + i + 1).getTime() + 1000, state: {} }; });
const weekOf = (day, firstWeekday = 0) => daysFrom(day - (partsOf(day).weekday - firstWeekday + 7) % 7, 7);
const weekdayLabels = (locale, firstWeekday = 0, width = "narrow") => daysFrom(3 + firstWeekday, 7).map(day => sayDay(day, locale, { weekday: width }));

// The look: the Planner's own deep green, white ink, mint for days crossed off.
const P = (light, dark) => ({ light, dark }), INK = "#FFFFFF", MINT = "#9FE0C6", LEFT = { maxWidth: "infinity", frameAlign: "leading" };
const { t, second, hero, pair, round, root: base } = system({ ground: P("#2B5F4F", "#173A30"), well: P("#24503F", "#10291F"), ink: INK, gray: "#FFFFFFB3", accent: MINT, muted: "#FFFFFF8C" });

// What the widget shows, worked out from the data and today's date.
function facts(ctx) {
  const d = ctx.state.data, zone = ctx.timeZone, today = dayOf(ctx.now, zone);
  const breaks = (d?.breaks?.length ? d.breaks : d?.nextBreak ? [d.nextBreak] : [])
    .map(b => ({ name: String(b.name || "Day off"), start: dayOf(b.start, zone), end: dayOf(b.end, zone) }))
    .filter(b => b.end >= today);
  const next = breaks[0] || null, on = !!next && next.start <= today;
  const left = next ? next.start - today : NaN;
  let school = 0;   // school days (Mon to Fri) from today until the break
  if (next && !on) for (let x = today; x < next.start; x++) if (partsOf(x).weekday % 6 !== 0) school++;
  const wd = partsOf(today).weekday, week = weekOf(today + (wd === 6 ? 2 : wd === 0 ? 1 : 0), 1).slice(0, 5);
  const inBreak = x => breaks.some(b => x >= b.start && x <= b.end);
  const marks = week.map(x => (inBreak(x) ? 0.4 : x < today ? 1 : 0));   // crossed off, off school, to come
  return { d, today, next, on, left, school, week, marks, isOff: inBreak, todayIndex: week.indexOf(today),
    heroText: !next ? "None set" : on ? "On now" : left === 1 ? "Tomorrow" : count(left, "day"),
    dates: next ? (next.start === next.end ? sayDay(next.start, ctx.locale) : sayDay(next.start, ctx.locale) + " – " + sayDay(next.end, ctx.locale)) : "",
    unread: d ? (d.unread >= 25 ? "25+" : String(d.unread)) : "–" };
}

// The motif: this school week as 5 marks, today ringed, days crossed off as they pass.
function strip(ctx, f, w, letters) {
  const cell = w / 6.2, labels = weekdayLabels(ctx.locale, 1, "narrow").slice(0, 5);
  return VStack({ align: "leading", spacing: 4, width: w },
    Dots({ data: f.marks, columns: 5, gap: 0.3, shape: "rounded", color: MINT, empty: { color: INK, opacity: 0.2 }, today: f.todayIndex >= 0 ? f.todayIndex : undefined, width: w, height: cell, label: f.school ? count(f.school, "school day") + " left this term" : "This school week" }),
    letters ? HStack({ spacing: cell * 0.3 }, labels.map(l => Text(l, { font: 13, color: "#FFFFFF8C", width: cell, textAlign: "center" }))) : null);
}

const stats = f => [
  { icon: "list-checks", short: "Due today", title: f.d?.overdue ? "Due today · " + f.d.overdue + " overdue" : "Due today", value: f.d ? String(f.d.dueToday) : "–", url: APP + "#work" },
  { icon: "calendar", short: "This week", title: "Due this week", value: f.d ? String(f.d.dueWeek) : "–", url: APP + "#work" },
  { icon: "envelope", short: "Unread", title: "Unread emails", value: f.unread, url: APP + "#emails" },
];
const statRow = (s, h, wide) => Link(s.url, HStack({ spacing: wide ? 12 : 8, height: h, maxWidth: "infinity" },
  Icon(s.icon, { font: 17, color: "#FFFFFFB3" }),
  t(wide ? s.title : s.short, 15, "regular", { color: "#FFFFFFB3", ...LEFT }),
  t(s.value, 15, "semibold", { monospacedDigit: true, contentTransition: "numericText" })));
// The next school weeks as days (Mon to Fri): crossed off, to come, or a day off. No names.
function weeksBlock(ctx, f, n, w, refresh = false) {
  const first = f.week[0], data = daysFrom(0, n * 5).map(i => first + Math.floor(i / 5) * 7 + i % 5).map(x => (f.isOff(x) ? 0.4 : x < f.today ? 1 : 0));
  const key = (o, word, color = MINT) => HStack({ spacing: 8 }, Circle({ fill: color, opacity: o, width: 10, height: 10 }), second(word, 15));
  return VStack({ align: "leading", spacing: 8, maxWidth: "infinity" },
    HStack({ height: 32, maxWidth: "infinity" }, t("The next " + n + " school weeks", 17, "semibold", LEFT),
      refresh ? round("arrow-clockwise", "Refresh", "refresh", {}, { frameAlign: "trailing" }) : null),
    HStack({ spacing: 16, align: "top" },
      Dots({ data, columns: 5, gap: 0.3, shape: "rounded", color: MINT, empty: { color: INK, opacity: 0.2 }, today: f.todayIndex >= 0 ? f.todayIndex : undefined, width: w, height: (n * w) / 6.2, label: "School days and days off, " + n + " weeks" }),
      VStack({ align: "leading", spacing: 6 }, key(1, "Done"), key(0.4, "Day off"), key(0.2, "To come", INK))));
}

function top(ctx, f, font, refresh = true) {
  return HStack({ align: "top", spacing: 8, maxWidth: "infinity" },
    VStack({ align: "leading", spacing: 2, ...LEFT },
      hero(f.next ? f.next.name : "Next break", f.heroText, font),
      second(f.next ? (f.on ? "Until " + sayDay(f.next.end, ctx.locale) : f.dates) : "Add term dates in the Planner", 15)),
    refresh ? round("arrow-clockwise", "Refresh", "refresh", null, { frameAlign: "topTrailing" }) : null);
}

widget = {
  layout: 2,
  initialState: { data: null, loadedAt: 0 },
  refreshMinutes: 30,
  async load(ctx) {
    const r = await fetch(API);
    if (!r.ok) throw new Error("HTTP " + r.status + " for planner widget: " + (await r.text()).slice(0, 200));
    const d = await r.json();
    if (typeof d?.dueToday !== "number") throw new Error("The Planner sent no counts");
    ctx.state.data = d;
    ctx.state.loadedAt = ctx.now;
  },
  timeline(ctx) { return midnights(ctx.now); },   // the days count down at midnight
  actions: { async refresh(ctx) { await widget.load(ctx); } },
  leftOut: { small: ["refresh"], medium: ["refresh"] },
  render(ctx) {
    const fam = ctx.family, f = facts(ctx), W = ctx.width, H = ctx.height;
    const root = { ...base, spacing: 0, align: "leading", design: "rounded" };
    if (fam === "small")
      return VStack({ ...root, spacing: 4 },
        t(f.next ? f.next.name : "Next break", 13, "regular", { color: "#FFFFFFB3", lineLimit: 2, ...LEFT }),
        t(f.heroText, f.heroText.length > 7 ? 28 : 34, "bold", { contentTransition: "numericText", accentable: true, minScale: 0.8 }),
        Spacer(),
        strip(ctx, f, W - 40, false));
    if (fam === "medium")
      return HStack({ ...root, spacing: 16, align: "top" },
        VStack({ align: "leading", spacing: 2, width: 150, maxHeight: "infinity" },
          second(f.next ? f.next.name : "Next break", 15, { minScale: 0.87 }),
          t(f.heroText, f.heroText.length > 7 ? 28 : 34, "bold", { contentTransition: "numericText", accentable: true, minScale: 0.8 }),
          second(f.next && !f.on ? "From " + sayDay(f.next.start, ctx.locale) : f.next ? "Until " + sayDay(f.next.end, ctx.locale) : "", 15),
          Spacer(),
          strip(ctx, f, 120, false)),
        VStack({ spacing: 0, ...FULL }, stats(f).map(s => statRow(s, 40, false))));
    const wide = fam === "extraWide", xl = fam === "extraLarge";
    const head = VStack({ align: "leading", spacing: 16, maxWidth: "infinity" }, top(ctx, f, 34, !wide),
      HStack({ spacing: 16, align: "top" }, strip(ctx, f, 160, true),
        second(f.next && !f.on ? count(f.school, "school day") + " left" : f.on ? "No school" : "", 15, { ...LEFT, lineLimit: 2, padding: { top: 4 } })));
    const rows = n => VStack({ spacing: 0, maxWidth: "infinity" }, stats(f).map(s => statRow(s, n, true)));
    if (wide)
      return HStack({ ...root, spacing: 32, align: "top" },
        VStack({ align: "leading", spacing: 16, ...FULL }, head, rows(44), Spacer({ minLength: 0 })),
        VStack({ spacing: 0, ...FULL }, weeksBlock(ctx, f, 7, 220, true), Spacer({ minLength: 0 })));
    return VStack({ ...root, spacing: 16 }, head, rows(44), xl ? weeksBlock(ctx, f, 6, 130) : null, Spacer({ minLength: 0 }));
  },
  extraWide: ctx => widget.render(ctx),
  lockScreen: {
    circular: ctx => { const f = facts(ctx); return VStack({ spacing: 0 }, Text("Break", { font: 13, color: "secondary" }), Text(f.on ? "Now" : f.next ? (f.left === 1 ? "1d" : f.left + "d") : "–", { font: 20, weight: "bold", lineLimit: 1, minScale: 0.6 })); },
    rectangular: ctx => { const f = facts(ctx); return VStack({ align: "leading", spacing: 0, maxWidth: "infinity", frameAlign: "leading" },
      Text(f.next ? f.next.name : "Next break", { font: 15, weight: "semibold", lineLimit: 1, minScale: 0.6 }),
      Text(f.next ? (f.on ? "On now" : f.left === 1 ? "Starts tomorrow" : "In " + count(f.left, "day")) : "None set", { font: 15, lineLimit: 1 }),
      Text(f.d ? f.d.dueToday + " due today · " + f.unread + " unread" : "Waiting for the Planner", { font: 15, color: "secondary", lineLimit: 1, minScale: 0.6 })); },
    inline: ctx => { const f = facts(ctx); return Text(!f.next ? "No break set" : f.on ? "On break now" : f.left === 1 ? "Break tomorrow" : "Break in " + count(f.left, "day"), { lineLimit: 1 }); },
  },
};
