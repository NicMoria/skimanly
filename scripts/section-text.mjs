/**
 * One short, plain-English line for every network section (entry `r` in tour-lines.json, `route` in its sn-*.json),
 * plus the described tours it joins (`joins` in its sn-*.json). Called by build-lines.mjs and build-tours.mjs.
 *
 * Pure, offline and deterministic: it reads only the committed tracks ({ e: entry, d: detail } per tour or section)
 * and gives the same output whatever the input order. It states only geometry measured from our own tracks:
 *   - which described route an end of the section touches (≤ JOIN_M of its track; real joins measure ≤ 10 m),
 *   - an SAC summit at its top (≤ SUMMIT_M away, at most SUMMIT_DZ below the SAC height),
 *   - an SAC start place at an end (≤ START_M away, ≤ START_DZ in height; labels with " or " don't count),
 *   - DEM heights rounded to 10 m, and the distance and compass direction to the nearest route.
 * Unnamed tours (no SAC grade, time or link) never supply a summit or place claim: some end well below the peak they
 * are named after. Never direction of travel, grade, time or safety: the build fails on an empty line, one over
 * SECTION_TEXT_MAX characters or one matching SECTION_TEXT_DENY. Display text only: never an input to a verdict.
 */
const RAD = Math.PI / 180;
// local metres (Switzerland, ~46.6° N)
const KX = 111320 * Math.cos(46.6 * RAD);
const KY = 110574;

/** An end of a section joins a route when it is this close to the route's track (m). */
export const JOIN_M = 20;
/** An end is at an SAC tour's start place within this distance (m) and height difference (m) of its first sample. */
export const START_M = 300;
export const START_DZ = 80;
/** The top is an SAC summit within this distance (m), at most SUMMIT_DZ (m) below max(SAC height, DEM summit). */
export const SUMMIT_M = 150;
export const SUMMIT_DZ = 100;
/** A touch this close (m along the track) to a tour's summit is its summit, not a join with its route. */
export const AT_SUMMIT_M = 120;
/** A section whose whole track spans less than this (m) is a traverse; an inner top this far above both ends is "over". */
export const FLAT_M = 40;
/** The nearest route is named up to this distance (m). */
export const NEAR_M = 1500;
/** At most this many joined tours per section. */
export const MAX_JOINS = 3;

/** The build fails on a line longer than this (characters). */
export const SECTION_TEXT_MAX = 120;
/** The build fails on a line with any of these words: the text describes a shape, never safety or a recommendation. */
export const SECTION_TEXT_DENY = /\b(safe|easy|recommended|best|avalanche)\b/i;

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const CLUB = /\s+(SAC|CAS|CAI|SAT|AACB|AACZ)$/i;

/** "Piz Alv (Val Minor / Fain)" → "Piz Alv"; "Wildhornhütte SAC" → "Wildhornhütte"; "Sés du Coeur/Pointe d'Arvouin" → "Sés du Coeur". */
export const shortName = (n) => n.replace(/\s*\([^)]*\)/g, '').split(/\s*\/\s*/)[0].replace(CLUB, '').trim();
const placeOf = (label) => (!label || label === 'Start' || / or /.test(label) ? '' : label.replace(CLUB, '').trim());
const r10 = (v) => Math.round(v / 10) * 10;
const m10 = (v) => `${r10(v)} m`;
const range = (a, b) => `${r10(Math.min(a, b))}–${m10(Math.max(a, b))}`;
const distText = (m) => (m < 950 ? `${Math.max(100, Math.round(m / 100) * 100)} m` : `${(Math.round(m / 100) / 10).toFixed(1)} km`);
const compass = (dx, dy) => COMPASS[((Math.round(Math.atan2(dx, dy) / RAD / 45) % 8) + 8) % 8];
/** Ties between tours: by fid ("st-12" before "st-104"), so the result does not depend on the input order. */
const idCmp = (a, b) => {
  const na = Number(/\d+$/.exec(a)?.[0]);
  const nb = Number(/\d+$/.exec(b)?.[0]);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
};

function prep({ e, d }) {
  const n = d.lat.length;
  const X = new Float64Array(n);
  const Y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    X[i] = d.lon[i] * KX;
    Y[i] = d.lat[i] * KY;
  }
  let si = d.lat.findIndex((la, i) => la === d.summit?.lat && d.lon[i] === d.summit?.lon);
  if (si < 0) si = n - 1;
  return { e, d, n, X, Y, si, sac: !!(e.d || e.t || d.sacUrl) };
}

/** Distance from P to segment AB: [distance, u along AB (0–1), closest x, closest y]. */
function seg(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const L2 = dx * dx + dy * dy;
  let u = L2 ? ((px - ax) * dx + (py - ay) * dy) / L2 : 0;
  u = Math.max(0, Math.min(1, u));
  return [Math.hypot(px - (ax + u * dx), py - (ay + u * dy)), u, ax + u * dx, ay + u * dy];
}

/**
 * Describe every section. `tourItems` and `sectionItems` are { e: entry, d: detail } (entry: id, n, d, t, el; detail:
 * lat, lon, el, d, summit, start.label, sacUrl). Returns, in the order of `sectionItems`,
 * { id, kind, text, joins }: joins = up to MAX_JOINS tour ids whose track an end touches (≤ JOIN_M, away from its
 * summit), whose SAC summit the top is, whose SAC start place an end is at, or whose track the section meets on the
 * way. The tours the text names come first, in the text's order (so every route the line names can be opened from
 * the sheet), then the others, SAC tours first, then nearest.
 */
export function describeSections(tourItems, sectionItems) {
  const tours = tourItems.map(prep);
  // tour track segments in a 100 m grid
  const C = 100;
  const key = (cx, cy) => cx * 100000 + cy;
  const grid = new Map();
  tours.forEach((t, ti) => {
    for (let i = 0; i + 1 < t.n; i++) {
      const k = key(Math.floor(t.X[i] / C), Math.floor(t.Y[i] / C));
      let cell = grid.get(k);
      if (!cell) grid.set(k, (cell = []));
      cell.push(ti, i);
    }
  });

  /** Tours whose track passes within r of P, nearest first: { t, dist, qx, qy, along }. */
  function toursNear(px, py, r) {
    const best = new Map();
    const R = Math.ceil(r / C);
    const cx = Math.floor(px / C);
    const cy = Math.floor(py / C);
    for (let a = -R; a <= R; a++)
      for (let b = -R; b <= R; b++) {
        const cell = grid.get(key(cx + a, cy + b));
        if (!cell) continue;
        for (let j = 0; j < cell.length; j += 2) {
          const ti = cell[j];
          const i = cell[j + 1];
          const t = tours[ti];
          const [dist, u, qx, qy] = seg(px, py, t.X[i], t.Y[i], t.X[i + 1], t.Y[i + 1]);
          if (dist <= r && (!best.has(ti) || dist < best.get(ti).dist))
            best.set(ti, { t, dist, qx, qy, along: t.d.d[i] + u * (t.d.d[i + 1] - t.d.d[i]) });
        }
      }
    return [...best.values()].sort((a, b) => a.dist - b.dist || (a.t.e.id < b.t.e.id ? -1 : 1));
  }

  /** Route names at a join: SAC tours first, then most tours, then nearest, then by name. */
  function namesOf(hits) {
    const by = new Map();
    for (const h of hits) {
      const n = shortName(h.t.e.n);
      const v = by.get(n) ?? { n, k: 0, sac: 0, d: h.dist };
      v.k++;
      if (h.t.sac) v.sac = 1;
      by.set(n, v);
    }
    return [...by.values()].sort((a, b) => b.sac - a.sac || b.k - a.k || a.d - b.d || (a.n < b.n ? -1 : 1)).map((v) => v.n);
  }

  /** What one end of a section (sample i) touches: an SAC summit (top only), an SAC start place, route tracks. */
  function endInfo(s, i, isTop) {
    const px = s.X[i];
    const py = s.Y[i];
    const el = s.d.el[i];
    let summit = null;
    if (isTop) {
      for (const t of tours) {
        if (!t.sac) continue;
        const dx = t.X[t.si] - px;
        const dy = t.Y[t.si] - py;
        if (Math.abs(dx) > SUMMIT_M || Math.abs(dy) > SUMMIT_M) continue;
        const dd = Math.hypot(dx, dy);
        if (dd <= SUMMIT_M && el >= Math.max(t.e.el, t.d.el[t.si]) - SUMMIT_DZ && (!summit || dd < summit.dd || (dd === summit.dd && idCmp(t.e.id, summit.t.e.id) < 0)))
          summit = { dd, t };
      }
    }
    let place = null;
    for (const t of tours) {
      if (!t.sac) continue;
      const dx = t.X[0] - px;
      const dy = t.Y[0] - py;
      if (Math.abs(dx) > START_M || Math.abs(dy) > START_M) continue;
      const dd = Math.hypot(dx, dy);
      const p = placeOf(t.d.start?.label);
      if (p && dd <= START_M && Math.abs(t.d.el[0] - el) <= START_DZ && (!place || dd < place.dd || (dd === place.dd && idCmp(t.e.id, place.t.e.id) < 0)))
        place = { dd, p, t };
    }
    const on = toursNear(px, py, JOIN_M).filter((h) => Math.abs(h.along - h.t.d.d[h.t.si]) > AT_SUMMIT_M);
    return {
      el,
      summit: summit ? shortName(summit.t.e.n) : '',
      summitT: summit ? summit.t : null,
      place: place ? place.p : '',
      placeT: place ? place.t : null,
      routes: namesOf(on),
      ids: new Set(on.map((h) => h.t.e.id)),
      // the tours behind these claims, for joins
      claims: [...on.map((h) => ({ t: h.t, dist: h.dist })), ...(summit ? [{ t: summit.t, dist: summit.dd }] : []), ...(place ? [{ t: place.t, dist: place.dd }] : [])],
    };
  }

  const linked = (e) => !!(e.summit || e.place || e.routes.length);
  const at = (e, el = true) =>
    e.summit
      ? e.summit
      : e.place
        ? el
          ? `${e.place} at ${m10(e.el)}`
          : e.place
        : e.routes.length
          ? el
            ? `the ${e.routes[0]} route at ${m10(e.el)}`
            : `the ${e.routes[0]} route`
          : m10(e.el);

  /** What at(e) names: the summit's or start place's tour, the end's first route (by name, at that end), or nothing. */
  const refOf = (e) =>
    e.summit ? { t: e.summitT } : e.place ? { t: e.placeT } : e.routes.length ? { name: e.routes[0], end: e } : null;

  const byRank = (a, b) => b.sac - a.sac || a.dist - b.dist || idCmp(a.id, b.id);

  /**
   * The joined tours: first those the text names (`named`, in its order: { t } a tour, or { name, end } the SAC-first
   * nearest tour of that name at that end), then the other tours the ends claim, SAC first, then nearest.
   */
  function joinsOf(ends, named) {
    const by = new Map();
    for (const end of ends)
      for (const c of end.claims) {
        const id = c.t.e.id;
        const v = by.get(id);
        if (!v || c.dist < v.dist) by.set(id, { id, sac: c.t.sac ? 1 : 0, dist: c.dist });
      }
    const out = [];
    const add = (id) => {
      if (id && !out.includes(id)) out.push(id);
    };
    for (const n of named) {
      if (!n) continue;
      if (n.t) {
        add(n.t.e.id);
        continue;
      }
      const at = new Map();
      for (const c of n.end.claims) {
        if (shortName(c.t.e.n) !== n.name) continue;
        const v = at.get(c.t.e.id);
        if (!v || c.dist < v.dist) at.set(c.t.e.id, { id: c.t.e.id, sac: c.t.sac ? 1 : 0, dist: c.dist });
      }
      add([...at.values()].sort(byRank)[0]?.id);
    }
    for (const v of [...by.values()].sort(byRank)) add(v.id);
    return out.slice(0, MAX_JOINS);
  }

  function describe(s) {
    const low = endInfo(s, 0, false);
    const top = endInfo(s, s.si, true);
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of s.d.el) {
      // the whole track, dips included
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const span = range(lo, hi);
    const other = s.si < s.n - 1 ? endInfo(s, s.n - 1, false) : null;
    const eL = m10(low.el);
    const ends = other ? [low, top, other] : [low, top];
    // `named`: what the text names, in its order, so those tours lead the joins
    const res = (kind, text, named = []) => ({ kind, text, joins: joinsOf(ends, named) });
    const route = (name, end) => (name ? { name, end } : null);
    const summitRef = top.summit ? { t: top.summitT } : null;

    // a. an inner top clearly above both ends
    if (other && top.el - Math.max(low.el, other.el) >= FLAT_M) {
      const t = top.summit ? `Over ${top.summit}` : `Over a ${m10(top.el)} top`;
      const a = low.routes[0];
      const b = other.routes[0];
      if (a && a === b) return res('over-top', `${t}, off the ${a} route`, [summitRef, route(a, low), route(b, other)]);
      if (a && b) return res('over-top', `${t}, between the ${a} and ${b} routes`, [summitRef, route(a, low), route(b, other)]);
      const named = [summitRef, refOf(low), refOf(other)];
      // two bare heights read as a range: say they are the ends
      if (!linked(low) && !linked(other)) {
        const ends2 = r10(low.el) === r10(other.el) ? `both ends at ${eL}` : `ends at ${eL} and ${m10(other.el)}`;
        return res('over-top', `${t}, ${ends2}`, named);
      }
      return res('over-top', `${t}, between ${at(low, false)} and ${at(other, false)}`, named);
    }
    // b. flat: the whole track spans under FLAT_M
    if (hi - lo < FLAT_M) {
      const mid = m10((lo + hi) / 2);
      const far = other ?? top;
      const a = low.routes[0];
      const b = far.routes.find((x) => x !== a);
      if (a && b) return res('traverse', `Traverse at ${mid} between the ${a} and ${b} routes`, [route(a, low), route(b, far)]);
      if (a || far.routes[0])
        return res('traverse', `Traverse at ${mid} off the ${a || far.routes[0]} route`, [a ? route(a, low) : route(far.routes[0], far)]);
      if (low.place || far.place)
        return res('traverse', `Traverse at ${mid} near ${low.place || far.place}`, [{ t: low.place ? low.placeT : far.placeT }]);
      return res('traverse', `Traverse at ${mid}`);
    }
    // c. the top is an SAC summit
    if (top.summit) {
      if (low.routes.includes(top.summit) && !low.place)
        return res('variant-to-summit', `Variant up to ${top.summit} from ${eL} on its route`, [summitRef, route(top.summit, low)]);
      if (linked(low)) return res('to-summit', `From ${at(low)} up to ${top.summit}`, [refOf(low), summitRef]);
      return res('to-summit', `Up to ${top.summit} from ${eL}`, [summitRef]);
    }
    // d. the top is on a route
    if (top.routes.length) {
      const same = low.routes.find((x) => top.routes.includes(x));
      if (same && !low.place) {
        const one = [...low.ids].some((id) => top.ids.has(id));
        return one
          ? res('variant', `Variant of the ${same} route, ${span}`, [route(same, low)])
          : res('variant', `Links two ${same} routes, ${span}`, [route(same, low), route(same, top)]);
      }
      if (low.place)
        return res('place-to-route', `From ${at(low)} up to the ${top.routes[0]} route`, [refOf(low), route(top.routes[0], top)]);
      if (low.routes.length)
        return res('link', `Links ${at(low)} with the ${top.routes[0]} route`, [refOf(low), route(top.routes[0], top)]);
      return res('up-to-route', `Up to the ${top.routes[0]} route from ${eL}`, [route(top.routes[0], top)]);
    }
    // e. the top is at an SAC start place
    if (top.place) {
      const placeRef = { t: top.placeT };
      return linked(low)
        ? res('to-place', `From ${at(low)} up to ${top.place}`, [refOf(low), placeRef])
        : res('to-place', `Up to ${top.place} from ${eL}`, [placeRef]);
    }
    // f. the low end is on a route
    if (low.routes.length && !low.place) return res('branch', `Branches off the ${low.routes[0]} route at ${eL}`, [route(low.routes[0], low)]);
    // g. the low end is at an SAC start place
    if (low.place) return res('from-place', `From ${at(low)}`, [refOf(low)]);
    // h. unlinked: the nearest route
    let best = null;
    for (let i = 0; i < s.n; i++) {
      const h = toursNear(s.X[i], s.Y[i], best ? Math.min(best.dist, NEAR_M) : NEAR_M)[0];
      if (h && (!best || h.dist < best.dist)) best = { ...h, i };
    }
    // a touch on the way is a join too
    if (best && best.dist <= JOIN_M) return res('meets', `${span}, meets the ${shortName(best.t.e.n)} route`, [{ t: best.t }]);
    if (best) return res('near', `${span}, ${distText(best.dist)} ${compass(s.X[best.i] - best.qx, s.Y[best.i] - best.qy)} of the ${shortName(best.t.e.n)} route`);
    return res('alone', `${span}, no described route within ${NEAR_M / 1000} km`);
  }

  return sectionItems.map((it) => ({ id: it.e.id, ...describe(prep(it)) }));
}

/** Problems with one generated line ([] when it is fine): empty, too long, or a denied word. */
export function sectionTextProblems(text) {
  const out = [];
  if (typeof text !== 'string' || !text.trim()) out.push('empty');
  else {
    if (text.length > SECTION_TEXT_MAX) out.push(`over ${SECTION_TEXT_MAX} characters (${text.length})`);
    if (SECTION_TEXT_DENY.test(text)) out.push(`denied word (${SECTION_TEXT_DENY.exec(text)[0]})`);
  }
  return out;
}
