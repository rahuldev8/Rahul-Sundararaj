/*!
 * Automatic-movement loader. Plain WebGL2, no dependencies.
 *
 *   const loader = MovementLoader.mount({ engraving: 'YOUR NAME' });
 *   loader.progress(0.4);   // optional: drive it yourself (0..1)
 *   loader.finish();        // optional: end it yourself
 *   await loader.done;      // resolves once the page is revealed
 *
 * Units are millimetres. +z points at the viewer, who looks at the back of the
 * movement, where the rotor lives. Every wheel angle is derived from the tooth
 * counts below, so the gears really mesh.
 */
(function (global) {
  'use strict';

  const { PI, sin, cos, abs, min, max, hypot, atan2, sqrt, floor, round, exp } = Math;
  const TAU = PI * 2, RAD = PI / 180;
  const clamp = (x, a, b) => min(b, max(a, x));
  const mix = (a, b, t) => a + (b - a) * t;
  const ease = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const polar = (r, a, o = [0, 0]) => [o[0] + r * cos(a), o[1] + r * sin(a)];

  /* ------------------------------------------------------------------ *
   * Calibre: positions and tooth counts
   * ------------------------------------------------------------------ */
  const gearR = (z, m) => z * m / 2;
  const M = { barrel: .13, centre: .09, third: .08, fourth: .084, wind: .1, ratchet: .12 };
  const O = [0, 0];                                                   // centre wheel and rotor
  const A_OB = 120 * RAD, B = polar(gearR(80, M.barrel) + gearR(10, M.barrel), A_OB);  // barrel
  const A_OT = 10 * RAD, T = polar(gearR(90, M.centre), A_OT);        // third wheel
  const A_TF = -60 * RAD, F = polar(gearR(85, M.third), A_TF, T);     // fourth (seconds) wheel
  const A_FE = -130 * RAD, E = polar(gearR(77, M.fourth), A_FE, F);   // escape wheel
  const ESC_R = 1.9, LEVER = 200 * RAD;                               // straight-line lever escapement
  const PAL_D = ESC_R / cos(30 * RAD);
  const P = polar(PAL_D, LEVER, E);                                   // pallet fork
  const W = polar(3.0, LEVER, P);                                     // balance
  const PIN_R = .62;
  // Two reversing wheels: both reach the ratchet wheel, the first meets the rotor.
  const R1 = polar(3.84, -24.8 * RAD, B), R2 = polar(3.84, 21.2 * RAD, B);
  const dir = (a, b) => atan2(b[1] - a[1], b[0] - a[0]);
  // Angle of gear 2 that puts its teeth in the gaps of gear 1 (line of centres at a).
  const mesh = (t1, z1, z2, a) => a + PI - PI / z2 + z1 * (a - t1) / z2;

  /* ------------------------------------------------------------------ *
   * Materials: [r, g, b, roughness, finish, brush spread]
   * ------------------------------------------------------------------ */
  const FIN = { polish: 0, circular: 1, straight: 2, geneva: 3, perlage: 4, sunburst: 5, jewel: 6 };
  const MATS = [], MAT = {};
  const mat = (name, c, rough, fin, spread = 0) => { MAT[name] = MATS.length; MATS.push([...c, rough, fin, spread]); };
  mat('plate', [.50, .49, .48], .22, FIN.perlage, .34);
  mat('bridge', [.74, .735, .72], .13, FIN.geneva, .16);
  mat('bevel', [.90, .89, .87], .05, FIN.polish);
  mat('steel', [.74, .75, .77], .07, FIN.polish);
  mat('brushed', [.70, .70, .71], .14, FIN.circular, .28);
  mat('sun', [.76, .76, .76], .12, FIN.sunburst, .22);
  mat('brass', [.90, .60, .27], .15, FIN.circular, .24);
  mat('gold', [.95, .64, .28], .07, FIN.polish);
  mat('rotor', [.91, .58, .27], .16, FIN.circular, .20);
  mat('blue', [.05, .13, .42], .08, FIN.polish);
  mat('ruby', [.62, .012, .06], .04, FIN.jewel);
  mat('spring', [.46, .50, .60], .14, FIN.polish);
  mat('dark', [.16, .16, .17], .30, FIN.circular, .2);

  /* ------------------------------------------------------------------ *
   * 2D outlines
   * ------------------------------------------------------------------ */
  const arc = (r, a0, a1, n, o = O) => Array.from({ length: n + 1 }, (_, i) => polar(r, mix(a0, a1, i / n), o));
  const circle = (r, n, o) => arc(r, 0, TAU, n, o).slice(0, n);
  const hole = (r, n, o) => circle(r, n, o).reverse();

  function teeth(z, m, addendum = 1) {
    const r = gearR(z, m), p = TAU / z, out = [];
    const prof = [[-.31, -1.2], [-.25, 0], [-.17, .62], [-.07, .98], [.07, .98], [.17, .62], [.25, 0], [.31, -1.2]];
    for (let i = 0; i < z; i++)
      for (const [a, h] of prof) out.push(polar(r + h * m * (h > 0 ? addendum : 1), (i + a) * p));
    return out;
  }

  // Club-tooth escape wheel. The locking corner of tooth i sits at i * 24 degrees.
  function escapeTeeth(z, r) {
    const out = [], p = TAU / z;
    for (let i = 0; i < z; i++)
      for (const [a, k] of [[5.5, .77], [3.4, .86], [0, 1], [5.6, 1.04], [6.6, .95], [8.6, .85], [12, .78], [17, .75], [23, .75]])
        out.push(polar(r * k, i * p + a * RAD));
    return out;
  }

  // Windows between spokes, with filleted corners (clockwise, so they read as holes).
  function windows(n, rHub, rRim, w, fil, phase = 0) {
    const res = [];
    for (let i = 0; i < n; i++) {
      const c0 = phase + i * TAU / n, c1 = c0 + TAU / n;
      const off = r => Math.asin(min(.95, w / 2 / r));
      const corner = (c, d1, d2) => [0, .25, .5, .75, 1].map(t =>
        [0, 1].map(k => (1 - t) ** 2 * d1[k] + 2 * t * (1 - t) * c[k] + t * t * d2[k]));
      const o0 = c0 + off(rRim), o1 = c1 - off(rRim), i0 = c0 + off(rHub), i1 = c1 - off(rHub);
      const fo = fil / rRim, fi = min(fil / rHub, (i1 - i0) * .4);
      const side = (c, r) => polar(hypot(r, 0), c + (c === c0 ? 1 : -1) * off(r));
      res.push([
        ...corner(polar(rRim, o0), side(c0, rRim - fil), polar(rRim, o0 + fo)),
        ...arc(rRim, o0 + fo, o1 - fo, max(6, round(40 / n))).slice(1, -1),
        ...corner(polar(rRim, o1), polar(rRim, o1 - fo), side(c1, rRim - fil)),
        ...corner(polar(rHub, i1), side(c1, rHub + fil), polar(rHub, i1 - fi)),
        ...arc(rHub, i1 - fi, i0 + fi, 8).slice(1, -1),
        ...corner(polar(rHub, i0), polar(rHub, i0 + fi), side(c0, rHub + fil)),
      ].reverse());
    }
    return res;
  }

  // Signed-distance helpers: bridges are modelled as blended shapes, then traced.
  const smin = (a, b, k) => { const h = max(k - abs(a - b), 0) / k; return min(a, b) - h * h * k / 4; };
  const smax = (a, b, k) => -smin(-a, -b, k);
  const disc = (x, y, c, r) => hypot(x - c[0], y - c[1]) - r;
  function bar(x, y, a, b, ra, rb) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const t = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy), 0, 1);
    return hypot(x - a[0] - dx * t, y - a[1] - dy * t) - mix(ra, rb, t);
  }
  function arcBar(x, y, r, a0, a1, w) {
    const mid = (a0 + a1) / 2, half = (a1 - a0) / 2;
    let a = atan2(y, x) - mid; a -= TAU * round(a / TAU);
    if (abs(a) < half) return abs(hypot(x, y) - r) - w;
    const e = polar(r, mid + Math.sign(a) * half);
    return hypot(x - e[0], y - e[1]) - w;
  }

  // Marching squares: returns counter-clockwise outlines and clockwise holes.
  function trace(f, [x0, y0, x1, y1], h) {
    const nx = Math.ceil((x1 - x0) / h), ny = Math.ceil((y1 - y0) / h), v = new Float32Array((nx + 1) * (ny + 1));
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) v[j * (nx + 1) + i] = f(x0 + i * h, y0 + j * h) || 1e-6;
    const at = (i, j) => v[j * (nx + 1) + i], next = new Map(), pts = new Map();
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]], cr = [];
      for (let k = 0; k < 4; k++) {
        const a = c[k], b = c[(k + 1) % 4], va = at(...a), vb = at(...b);
        if ((va < 0) === (vb < 0)) continue;
        const horiz = a[1] === b[1], key = (min(a[1], b[1]) * (nx + 1) + min(a[0], b[0])) * 2 + (horiz ? 0 : 1);
        const t = va / (va - vb);
        if (!pts.has(key)) pts.set(key, [x0 + h * mix(a[0], b[0], t), y0 + h * mix(a[1], b[1], t)]);
        cr.push({ key, out: va < 0 });
      }
      cr.forEach((e, k) => { if (e.out) next.set(e.key, cr[(k + 1) % cr.length].key); });
    }
    const loops = [];
    while (next.size) {
      let k = next.keys().next().value; const loop = [];
      while (next.has(k)) { const n = next.get(k); next.delete(k); loop.push(pts.get(k)); k = n; }
      const slim = [];
      for (const p of loop) { const q = slim[slim.length - 1]; if (!q || hypot(p[0] - q[0], p[1] - q[1]) > h * .6) slim.push(p); }
      if (slim.length > 1 && hypot(slim[0][0] - slim[slim.length - 1][0], slim[0][1] - slim[slim.length - 1][1]) < h * .6) slim.pop();
      if (slim.length > 5) loops.push(slim);
    }
    return loops;
  }

  const area = p => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

  // Ear clipping with holes. Returns a flat list of points, three per triangle.
  function triangulate(outer, holes) {
    let ring = outer.slice();
    const rest = holes.slice().sort((a, b) => max(...b.map(p => p[0])) - max(...a.map(p => p[0])));
    const hits = (a, b, poly) => {
      for (let i = 0; i < poly.length; i++) {
        const c = poly[i], d = poly[(i + 1) % poly.length];
        if (c === a || d === a || c === b || d === b) continue;
        if (cross(a, b, c) * cross(a, b, d) <= 0 && cross(c, d, a) * cross(c, d, b) <= 0) return true;
      }
      return false;
    };
    while (rest.length) {
      const h = rest.shift();
      let mi = 0; h.forEach((p, i) => { if (p[0] > h[mi][0]) mi = i; });
      const m = h[mi];
      const order = ring.map((p, i) => [hypot(p[0] - m[0], p[1] - m[1]), i]).sort((a, b) => a[0] - b[0]);
      const hit = order.find(([, i]) => {
        const a = ring[(i + ring.length - 1) % ring.length], p = ring[i], b = ring[(i + 1) % ring.length];
        const in1 = cross(a, p, m) > 0, in2 = cross(p, b, m) > 0;
        if (cross(a, p, b) >= 0 ? !(in1 && in2) : !(in1 || in2)) return false;   // must leave into the material
        return !hits(m, p, ring) && !hits(m, p, h) && !rest.some(q => hits(m, p, q));
      }) || order[0];
      const i = hit[1];
      ring = [...ring.slice(0, i + 1), ...h.slice(mi), ...h.slice(0, mi + 1), ...ring.slice(i)];
    }
    const out = []; let n = ring.length;
    const nx = ring.map((_, i) => (i + 1) % n), pv = ring.map((_, i) => (i + n - 1) % n);
    const reflex = ring.map((_, i) => cross(ring[pv[i]], ring[i], ring[nx[i]]) <= 1e-12);
    let i = 0, miss = 0;
    while (n > 3) {
      const a = ring[pv[i]], b = ring[i], c = ring[nx[i]];
      let ear = !reflex[i];
      if (ear) for (let k = nx[nx[i]]; k !== pv[i]; k = nx[k]) {
        const q = ring[k];
        if (!reflex[k] || q === a || q === b || q === c) continue;
        if (cross(a, b, q) >= 0 && cross(b, c, q) >= 0 && cross(c, a, q) >= 0) { ear = false; break; }
      }
      if (ear || miss > n) {
        out.push(a, b, c); const p = pv[i], s = nx[i]; nx[p] = s; pv[s] = p; n--; miss = 0;
        reflex[p] = cross(ring[pv[p]], ring[p], ring[nx[p]]) <= 1e-12;
        reflex[s] = cross(ring[pv[s]], ring[s], ring[nx[s]]) <= 1e-12;
        i = nx[s];
      } else { i = nx[i]; miss++; }
    }
    out.push(ring[pv[i]], ring[i], ring[nx[i]]);
    return out;
  }

  /* ------------------------------------------------------------------ *
   * Mesh builder. Vertex: position(3) normal(3) local xy(2) material(1)
   * ------------------------------------------------------------------ */
  class Part {
    constructor(x = 0, y = 0) { this.v = []; this.x = x; this.y = y; this.angle = 0; }

    vert(x, y, z, n, lx, ly, m) { this.v.push(x, y, z, n[0], n[1], n[2], lx, ly, m); }

    // Extrude loops (outer first or any order, holes clockwise) with a polished chamfer.
    extrude(loops, z0, z1, bevel, top, edge = MAT.bevel, o = O) {
      const outers = loops.filter(l => area(l) > 0), holes = loops.filter(l => area(l) < 0), inset = new Map();
      for (const l of loops) {
        const n = l.length;
        const en = l.map((a, i) => { const b = l[(i + 1) % n], d = hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[1] - a[1]) / d, (a[0] - b[0]) / d]; });
        const vn = l.map((_, i) => { const a = en[(i + n - 1) % n], b = en[i], x = a[0] + b[0], y = a[1] + b[1], d = hypot(x, y) || 1; return [x / d, y / d, d / 2]; });
        const ins = l.map((p, i) => { const k = bevel / max(vn[i][2], .55); return [p[0] - vn[i][0] * k, p[1] - vn[i][1] * k]; });
        inset.set(l, ins);
        const S = Math.SQRT1_2;
        for (let i = 0; i < n; i++) {
          const j = (i + 1) % n, na = vn[i][2] > .93 ? vn[i] : en[i], nb = vn[j][2] > .93 ? vn[j] : en[i];
          const a = l[i], b = l[j], ia = ins[i], ib = ins[j];
          const q = (p, z, nn) => this.vert(p[0] + o[0], p[1] + o[1], z, nn, p[0], p[1], edge);
          const ba = [na[0] * S, na[1] * S, S], bb = [nb[0] * S, nb[1] * S, S], wa = [na[0], na[1], 0], wb = [nb[0], nb[1], 0];
          if (bevel) {
            q(a, z1 - bevel, ba); q(b, z1 - bevel, bb); q(ib, z1, bb);
            q(a, z1 - bevel, ba); q(ib, z1, bb); q(ia, z1, ba);
          }
          q(a, z0, wa); q(b, z0, wb); q(b, z1 - bevel, wb);
          q(a, z0, wa); q(b, z1 - bevel, wb); q(a, z1 - bevel, wa);
        }
      }
      for (const l of outers) {
        const inside = h => { // does this hole belong to this outline?
          let c = false; const [x, y] = h[0];
          for (let i = 0, j = l.length - 1; i < l.length; j = i++)
            if ((l[i][1] > y) !== (l[j][1] > y) && x < (l[j][0] - l[i][0]) * (y - l[i][1]) / (l[j][1] - l[i][1]) + l[i][0]) c = !c;
          return c;
        };
        for (const p of triangulate(inset.get(l), holes.filter(inside).map(h => inset.get(h))))
          this.vert(p[0] + o[0], p[1] + o[1], z1, [0, 0, 1], p[0], p[1], top);
      }
      return this;
    }

    // Revolve a profile of [radius, z], listed from the outside in.
    lathe(prof, m, o = O, seg = 32, smooth = false) {
      const ns = prof.slice(1).map((p, i) => { const a = prof[i], dr = p[0] - a[0], dz = p[1] - a[1], d = hypot(dr, dz) || 1; return [dz / d, -dr / d]; });
      for (let i = 0; i < ns.length; i++) {
        const avg = (a, b) => { const x = a[0] + b[0], y = a[1] + b[1], d = hypot(x, y) || 1; return [x / d, y / d]; };
        const n0 = smooth && i ? avg(ns[i - 1], ns[i]) : ns[i], n1 = smooth && i < ns.length - 1 ? avg(ns[i], ns[i + 1]) : ns[i];
        const [r0, z0] = prof[i], [r1, z1] = prof[i + 1];
        for (let s = 0; s < seg; s++) {
          const a = s / seg * TAU, b = (s + 1) / seg * TAU;
          const q = (r, z, t, n) => { const c = cos(t), k = sin(t); this.vert(o[0] + r * c, o[1] + r * k, z, [n[0] * c, n[0] * k, n[1]], r * c, r * k, m); };
          q(r0, z0, a, n0); q(r0, z0, b, n0); q(r1, z1, b, n1);
          q(r0, z0, a, n0); q(r1, z1, b, n1); q(r1, z1, a, n1);
        }
      }
      return this;
    }

    cyl(r, z0, z1, m, o, seg = 24, c = .04) { return this.lathe([[r, z0], [r, z1 - c], [r - c, z1], [0, z1]], m, o, seg); }

    // Pivot jewel in a polished sink, with the steel pivot showing in the hole.
    jewel(o, z, r = .5) {
      this.lathe([[r * 1.5, z + .005], [r * 1.42, z + .035], [r * 1.12, z + .035], [r, z - .02]], MAT.gold, o, 36);
      this.lathe([[r, z - .01], [r * .9, z + .05], [r * .62, z + .085], [r * .36, z + .03], [r * .24, z - .05]], MAT.ruby, o, 36, true);
      return this.lathe([[r * .22, z - .1], [r * .22, z + .03], [r * .12, z + .07], [0, z + .075]], MAT.steel, o, 16, true);
    }

    // Slotted screw: a dark slot floor between two bevelled half-moons.
    screw(o, z, r = .55, ang = 0, m = MAT.blue) {
      this.lathe([[r * 1.28, z + .004], [r * 1.2, z + .02], [r * 1.04, z - .06]], MAT.bevel, o, 32);
      this.lathe([[r, z - .05], [r, z + .05], [0, z + .05]], MAT.dark, o, 28);
      for (const s of [0, PI]) {
        const t = Math.asin(.17), half = arc(r, t, PI - t, 18).map(p => polar(hypot(...p), atan2(p[1], p[0]) + s + ang));
        this.extrude([half], z, z + .2, r * .12, m, m, o);
      }
      return this;
    }

    pinion(z, m, z0, z1, o) { return this.extrude([teeth(z, m, .9)], z0, z1, .02, MAT.steel, MAT.steel, o); }
  }

  function buildMovement() {
    const g = {}, add = (k, p) => (g[k] = new Part(p[0], p[1]));
    const full = [-13, -13, 13, 13];

    /* Main plate, pillars and bridges ------------------------------- */
    const s = add('fixed', O);
    s.extrude([circle(11.75, 120)], -.5, 0, 0, MAT.plate);
    s.extrude([circle(13, 150), hole(11.7, 120)], -.5, 1.75, .14, MAT.brushed);
    for (const [c, r] of [[W, 2.2], [E, 1.25], [F, 1.1], [T, 1.1], [P, .9]]) // turned sinks in the plate
      s.lathe([[r + .12, .01], [r, .05], [r - .25, .05], [r - .3, .012], [0, .012]], MAT.dark, c, 48);
    for (const [c, r] of [[T, .4], [F, .4], [E, .36], [P, .34]]) s.jewel(c, .05, r);

    const barrelBridge = trace((x, y) => {
      let d = smax(hypot(x, y) - 12.45, .9 * x - .43 * y - 2.3, 1.6);
      d = smax(d, -y - .1 * x - 2.0, 1.6);
      d = smax(d, -disc(x, y, W, 4.75), .8);
      let w = disc(x, y, B, 4.85);
      let arms = disc(x, y, B, .95);
      for (const a of [-24.8, 21.2, 165]) arms = smin(arms, bar(x, y, B, polar(5.2, a * RAD, B), .42, .62), .7);
      w = smax(w, -arms, .5);
      return smax(d, -w, .25);
    }, full, .17);
    s.extrude(barrelBridge, 1.72, 2.45, .15, MAT.bridge);

    const trainBridge = trace((x, y) => {
      let d = arcBar(x, y, 11.5, -64 * RAD, 46 * RAD, .95);
      d = smin(d, bar(x, y, [11.3, 2.6], T, 1.5, .92), 1.5);
      d = smin(d, bar(x, y, [11, -4.2], F, 1.5, .88), 1.5);
      d = smin(d, bar(x, y, [7.6, -8.6], E, 1.2, .68), 1.5);
      return smax(d, hypot(x, y) - 12.45, .3);
    }, [1, -12.6, 13, 11], .15);
    s.extrude(trainBridge, 1.72, 2.4, .15, MAT.bridge);

    const perp = [-sin(LEVER), cos(LEVER)], side = k => [P[0] + perp[0] * k, P[1] + perp[1] * k];
    const palletBridge = trace((x, y) => bar(x, y, side(1.9), P, .56, .44), [P[0] - 3, P[1] - 3, P[0] + 3, P[1] + 3], .09);
    s.extrude(palletBridge, .95, 1.3, .08, MAT.sun, MAT.bevel);
    for (const k of [1.9]) { s.cyl(.42, 0, .96, MAT.steel, side(k)); s.screw(side(k), 1.3, .3, k); }
    s.jewel(P, 1.3, .3);

    const foot = [-9.0, -8.2];
    const cock = trace((x, y) => smax(smin(bar(x, y, foot, W, 2.2, .85), disc(x, y, W, 1.3), 1.2), hypot(x, y) - 12.45, .3), [-13, -13, 2, -3], .13);
    s.extrude(cock, 2.95, 3.55, .15, MAT.bridge);
    s.extrude(trace((x, y) => smax(disc(x, y, [-9.2, -8.4], 2.1), hypot(x, y) - 12.3, .3), [-13, -13, -5, -5], .2), .5, 2.96, 0, MAT.steel, MAT.steel);

    // Regulator index, hairspring stud and shock-protected balance jewel.
    const tail = polar(2.9, 78 * RAD, W);
    s.extrude(trace((x, y) => smax(smin(disc(x, y, W, 1.12), bar(x, y, W, tail, .34, .09), .5), -disc(x, y, W, .86), .05), [W[0] - 2, W[1] - 2, W[0] + 2.2, W[1] + 3.3], .07), 3.56, 3.7, .04, MAT.steel, MAT.bevel);
    s.cyl(.2, 2.5, 3.5, MAT.steel, polar(2.35, 150 * RAD, W), 20);
    s.lathe([[.84, 3.55], [.84, 3.78], [.78, 3.84], [.62, 3.84], [.56, 3.72]], MAT.gold, W, 48);
    s.lathe([[.56, 3.7], [.5, 3.78], [.34, 3.83], [.16, 3.85], [0, 3.855]], MAT.ruby, W, 40, true);
    s.extrude(trace((x, y) => { // lyre spring
      const X = x, Y = y; let d = 9;
      for (const q of [-1, 1]) d = min(d, bar(X, Y, [q * .5, .42], [q * .16, -.02], .045, .045), bar(X, Y, [q * .16, -.02], [q * .3, -.55], .045, .045));
      return d;
    }, [-.8, -.8, .8, .8], .03), 3.84, 3.89, .012, MAT.gold, MAT.gold, W);

    s.jewel(T, 2.4, .46); s.jewel(F, 2.4, .46); s.jewel(E, 2.4, .42);
    [[10.9, 5.2, .4], [11.5, -.6, 1.1], [9.6, -6.3, 2.2], [5.6, -10.1, .2]].forEach(([x, y, a]) => s.screw([x, y], 2.4, .62, a));
    [[2.6, 10.9, .9], [-9.6, 5.6, 2.5], [-10.6, .3, .3], [-3.9, -.6, 1.7]].forEach(([x, y, a]) => s.screw([x, y], 2.45, .62, a));
    s.screw([-8.9, -8.15], 3.55, .72, .5);
    s.jewel([-6.3, -7.6], 3.55, .3);
    s.cyl(1.35, 2.4, 2.95, MAT.steel, O, 40, .1);
    for (const r of [R1, R2]) s.cyl(.5, 2.4, 2.58, MAT.steel, r);

    /* Going barrel --------------------------------------------------- */
    const br = add('barrel', B);
    br.extrude([teeth(80, M.barrel), hole(4.75, 90)], .25, .62, .035, MAT.brass, MAT.gold);
    br.extrude([circle(4.98, 110), hole(4.72, 110)], .6, 1.3, .05, MAT.brass, MAT.gold);
    br.lathe([[4.75, .32], [0, .32]], MAT.dark, O, 72);
    const ra = add('ratchet', B); // ratchet wheel and barrel arbor
    ra.extrude([teeth(54, M.ratchet), ...windows(5, 1.15, 2.6, .5, .22)], 2.52, 2.86, .06, MAT.sun);
    ra.cyl(.75, .3, 2.5, MAT.steel, O, 32);
    ra.screw(O, 2.86, .72, .4);
    const ck = add('click', polar(5.55, 112 * RAD, B));
    ck.extrude(trace((x, y) => smin(disc(x, y, O, .5), bar(x, y, [0, 0], [1.75, -1.52], .36, .07), .4), [-1, -2.2, 2.4, 1], .07), 2.5, 2.8, .05, MAT.sun);
    ck.screw(O, 2.8, .36, 1);

    /* Going train ---------------------------------------------------- */
    const wheel = (part, z, m, z0, z1, spokes, hub) => {
      const r = gearR(z, m);
      return part.extrude([teeth(z, m), ...windows(spokes, hub, r - 5.2 * m, r * .11, r * .09)], z0, z1, .03, MAT.brass, MAT.gold);
    };
    const ce = wheel(add('centre', O), 80, M.centre, 1.4, 1.56, 5, .95).pinion(10, M.barrel, .2, 1.4);
    ce.cyl(.35, 1.5, 2.5, MAT.steel);
    const th = wheel(add('third', T), 75, M.third, .74, .9, 5, .78).pinion(10, M.centre, .9, 1.66);
    th.cyl(.16, .05, 2.4, MAT.steel);
    const fo = wheel(add('fourth', F), 70, M.fourth, 1.12, 1.27, 5, .72).pinion(10, M.third, .55, 1.12);
    fo.cyl(.15, .05, 2.4, MAT.steel);
    const es = add('escape', E);
    es.extrude([escapeTeeth(15, ESC_R), ...windows(4, .42, 1.2, .2, .14)], .56, .72, .025, MAT.sun, MAT.bevel);
    es.pinion(7, M.fourth, .72, 1.42).cyl(.13, .05, 2.4, MAT.steel);

    /* Lever escapement: local +x runs from the pallets to the balance -- */
    const pf = add('pallet', P), reach = 3.0 - PIN_R;
    const stone = k => [[ESC_R * cos(30 * RAD) - PAL_D, k * ESC_R / 2], 30 * RAD * k]; // tip, outward direction
    pf.extrude(trace((x, y) => {
      let d = disc(x, y, O, .36);
      for (const k of [-1, 1]) { const [c, a] = stone(k), q = polar(.62, a, c); d = smin(d, bar(x, y, O, q, .17, .25), .22); }
      d = smin(d, bar(x, y, O, [reach - .35, 0], .17, .12), .25);
      d = smin(d, smax(disc(x, y, [reach - .08, 0], .36), -bar(x, y, [reach - .02, 0], [reach + .6, 0], .15, .17), .04), .12);
      return d;
    }, [-1.5, -2, 3, 2], .055), .5, .74, .04, MAT.steel, MAT.bevel);
    for (const k of [-1, 1]) {
      const [c, a] = stone(k), u = polar(1, a), v = [-u[1], u[0]], h = .15;
      const q = (l, w) => [c[0] + u[0] * l + v[0] * w, c[1] + u[1] * l + v[1] * w];
      pf.extrude([[q(0, -h), q(.82, -h), q(.82, h), q(.07, h)]], .46, .82, .025, MAT.ruby, MAT.ruby);
    }
    pf.cyl(.13, .05, 1.3, MAT.steel);

    /* Balance -------------------------------------------------------- */
    const ba = add('balance', O); ba.x = W[0]; ba.y = W[1];
    ba.extrude([circle(3.82, 120), hole(3.32, 110)], 2.0, 2.34, .05, MAT.brass, MAT.gold);
    // Arms, screws and impulse pin are separate: they are what blurs when it swings.
    const bl = add('arms', W);
    bl.extrude(trace((x, y) => smax(smin(bar(x, y, [-3.7, 0], [3.7, 0], .25, .25), min(disc(x, y, O, .7), 3.45 - hypot(x, y)), .5), hypot(x, y) - 3.34, .01), [-3.6, -1.6, 3.6, 1.6], .08), 2.0, 2.3, .05, MAT.brass, MAT.gold);
    for (let i = 0; i < 12; i++) { // gold timing screws around the rim
      const a = (i + .5) * TAU / 12, u = polar(1, a), v = [-u[1], u[0]], r = .15;
      for (let k = 0; k < 14; k++) {
        const q = (t, l, n) => { const c = cos(t), z = sin(t); bl.vert(u[0] * l + v[0] * c * r, u[1] * l + v[1] * c * r, 2.17 + z * r, n || [v[0] * c, v[1] * c, z], 0, 0, MAT.gold); };
        const t0 = k / 14 * TAU, t1 = (k + 1) / 14 * TAU, e = [u[0], u[1], 0];
        q(t0, 3.75, 0); q(t0, 4.1, 0); q(t1, 4.1, 0); q(t0, 3.75, 0); q(t1, 4.1, 0); q(t1, 3.75, 0);
        q(t0, 4.1, e); q(t1, 4.1, e); bl.vert(u[0] * 4.1, u[1] * 4.1, 2.17, e, 0, 0, MAT.gold);
      }
    }
    ba.cyl(.82, 1.35, 1.5, MAT.steel, O, 36);
    bl.cyl(.12, .78, 1.36, MAT.ruby, [PIN_R, 0], 14);
    ba.cyl(.5, 2.3, 2.78, MAT.gold, O, 30).cyl(.13, .05, 3.6, MAT.steel);

    /* Automatic winding ---------------------------------------------- */
    R1.low = R2.low = 10;
    [['rev1', R1], ['rev2', R2]].forEach(([k, r], i) => {
      add(k, r).extrude([teeth(30, M.wind), ...windows(5, .5, 1.12, .2, .1)], 3.0, 3.2, .035, MAT.brass, MAT.gold);
      const lo = add(k + 'low', r);
      lo.pinion(10, M.ratchet, 2.54, 2.94).cyl(.3, 2.9, 3.26, MAT.steel);
      lo.extrude([circle(.98, 40)], 2.94, 2.98, 0, MAT.sun);
      lo.jewel(O, 3.27, .2 + i * 0);
    });
    const ro = add('rotor', O), q = -PI / 2;
    ro.extrude([teeth(40, M.wind), hole(1.2, 40)], 2.98, 3.22, .035, MAT.steel, MAT.bevel);
    ro.extrude(trace((x, y) => {
      let d = disc(x, y, O, 1.62);
      for (const k of [-1, 1]) d = smin(d, bar(x, y, O, polar(11.6, q + k * 52 * RAD), .72, .42), 1.3);
      d = smin(d, arcBar(x, y, 11.35, q - 84 * RAD, q + 84 * RAD, .42), 1.4);
      return smax(d, -disc(x, y, O, 1.08), .05);
    }, [-12.6, -12.6, 12.6, 3], .16), 3.95, 4.3, .1, MAT.sun);
    const e0 = q - 86 * RAD, e1 = q + 86 * RAD;
    ro.extrude([[...arc(12.95, e0, e1, 110), ...arc(11.0, e1, e0, 100)]], 3.9, 4.75, .16, MAT.rotor, MAT.gold);
    ro.lathe([[1.1, 4.0], [1.1, 4.42], [1.02, 4.48], [.9, 4.48], [.84, 4.2]], MAT.steel, O, 56);
    const hb = add('hub', O); // ball bearing and its fixed inner race
    for (let i = 0; i < 9; i++) hb.lathe([[.1, 4.2], [.085, 4.26], [.05, 4.3], [0, 4.315]], MAT.steel, polar(.73, i * TAU / 9), 14, true);
    const hc = add('hubcap', O);
    hc.lathe([[.9, 4.16], [0, 4.16]], MAT.dark, O, 40).cyl(.62, 4.1, 4.44, MAT.steel, O, 44, .06).screw(O, 4.44, .42, .7);
    return g;
  }

  // Spiral spring as a ribbon. Rewritten every frame because it breathes.
  function spiral(out, n, o, r0, r1, a0, a1, p, z0, z1, w, m) {
    let k = 0;
    const put = (x, y, z, nx, ny, nz) => { out[k++] = x; out[k++] = y; out[k++] = z; out[k++] = nx; out[k++] = ny; out[k++] = nz; out[k++] = 1; out[k++] = 0; out[k++] = m; };
    let pr, pc, ps;
    for (let i = 0; i <= n; i++) {
      const t = i / n, a = mix(a0, a1, t), r = mix(r0, r1, Math.pow(t, p)), c = cos(a), s = sin(a);
      if (i) {
        const h = w / 2, ax = o[0] + pr * pc, ay = o[1] + pr * ps, bx = o[0] + r * c, by = o[1] + r * s;
        for (const q of [1, -1]) {
          const x0 = ax + pc * h * q, y0 = ay + ps * h * q, x1 = bx + c * h * q, y1 = by + s * h * q;
          put(x0, y0, z0, pc * q, ps * q, 0); put(x1, y1, z0, c * q, s * q, 0); put(x1, y1, z1, c * q, s * q, .35);
          put(x0, y0, z0, pc * q, ps * q, 0); put(x1, y1, z1, c * q, s * q, .35); put(x0, y0, z1, pc * q, ps * q, .35);
        }
        const v = (cx, cy, x, y, q) => put(x + cx * h * q, y + cy * h * q, z1, cx * q * .4, cy * q * .4, 1);
        v(pc, ps, ax, ay, 1); v(c, s, bx, by, 1); v(c, s, bx, by, -1);
        v(pc, ps, ax, ay, 1); v(c, s, bx, by, -1); v(pc, ps, ax, ay, -1);
      }
      pr = r; pc = c; ps = s;
    }
  }

  /* ------------------------------------------------------------------ *
   * Shaders
   * ------------------------------------------------------------------ */
  const VS = `#version 300 es
  layout(location=0) in vec3 aP; layout(location=1) in vec3 aN; layout(location=2) in vec2 aL; layout(location=3) in float aM;
  uniform mat4 uVP; uniform vec4 uT; // x, y, cos, sin
  out vec3 vP, vN; out vec2 vL; flat out int vM;
  void main(){
    mat2 r = mat2(uT.z, uT.w, -uT.w, uT.z);
    vP = vec3(r * aP.xy + uT.xy, aP.z); vN = vec3(r * aN.xy, aN.z); vL = aL; vM = int(aM + .5);
    gl_Position = uVP * vec4(vP, 1.);
  }`;
  const FS_DEPTH = `#version 300 es
  precision mediump float; void main(){}`;
  const FS = `#version 300 es
  precision highp float; precision highp int; precision highp sampler2D;
  in vec3 vP, vN; in vec2 vL; flat in int vM; out vec4 o;
  uniform vec4 uT; uniform vec3 uEye, uL; uniform mat4 uLVP;
  uniform sampler2D uShadow, uHeight, uText;
  uniform vec4 uMA[${MATS.length}]; uniform vec2 uMB[${MATS.length}];
  uniform float uAlpha, uIsRotor, uExposure;
  const float PI = 3.14159265;

  float hash(vec2 p){ p = fract(p * vec2(.1031, .1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
  float hash1(float p){ p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }

  // A rectangular studio light: direction, right axis, half size.
  float box(vec3 d, vec3 c, vec3 u, vec2 s, float b){
    float k = dot(d, c); if (k <= .02) return 0.;
    vec2 q = abs(vec2(dot(d, u), dot(d, cross(c, u))) / k) - s;
    vec2 e = 1. - smoothstep(-b, b, q);
    return e.x * e.y;
  }
  const vec3 C1 = vec3(-.5369, .4882, .6880), C2 = vec3(.7071, .2121, .6745), C3 = vec3(.0995, -.6965, .7107), C4 = vec3(-.0797, .1594, .9840);
  vec3 env(vec3 d, float r){
    float b = .035 + r * 1.1;
    vec3 c = mix(vec3(.10, .097, .092), vec3(.12, .124, .132), smoothstep(-.3, .9, d.z));
    float hz = exp(-pow((d.z - .08) / (.26 + r * .4), 2.)), az = atan(d.y, d.x); // low ring of light, broken by flags
    c += hz * mix(vec3(.16, .155, .15), vec3(1.35, 1.35, 1.33), .5 + .5 * sin(az * 3. + .6) * cos(az * 2. - .9));
    c += vec3(3.3, 3.2, 3.05) * box(d, C1, normalize(cross(C1, vec3(.3, .4, 1.))), vec2(.62, .30), b);
    c += vec3(2.5, 2.65, 2.9) * box(d, C2, normalize(cross(C2, vec3(0., 0., 1.))), vec2(.16, .62), b);
    c += vec3(1.5, 1.4, 1.25) * box(d, C3, normalize(cross(C3, vec3(0., 0., 1.))), vec2(.75, .12), b);
    c += vec3(.62, .64, .68) * box(d, C4, vec3(.8944, .4472, 0.), vec2(.16, .34), b + .10);
    return c;
  }

  const vec2 VOG[12] = vec2[](vec2(.204,0.),vec2(-.261,.239),vec2(.040,-.455),vec2(.329,.429),vec2(-.603,-.107),vec2(.571,-.363),vec2(-.188,.712),vec2(-.376,-.695),vec2(.792,.287),vec2(-.812,.354),vec2(.376,-.856),vec2(.308,.928));

  float shadow(vec3 p, vec3 n, mat2 rot){
    vec3 q = (uLVP * vec4(p + n * .05, 1.)).xyz * .5 + .5; float s = 0.;
    for (int i = 0; i < 12; i++) s += step(q.z - .0018, texture(uShadow, q.xy + rot * VOG[i] * .0055).r);
    return s / 12.;
  }
  // Sky visibility from a top-down height map: darkens the gaps between layers.
  float ambient(vec3 p, mat2 rot){
    float s = 0.;
    for (int i = 0; i < 12; i++) {
      vec2 d = rot * VOG[i] * 1.5;
      float h = 6. - 9. * texture(uHeight, (p.xy + d) / 28. + .5).r - p.z - .06;
      if (h > 0.) s += h / sqrt(h * h + dot(d, d)) / (1. + h * .22);
    }
    return clamp(1. - s / 12. * 1.15, 0., 1.);
  }

  void main(){
    ivec2 px = ivec2(gl_FragCoord.xy);
    vec4 ma = uMA[vM]; vec2 mb = uMB[vM];
    vec3 col = ma.rgb, N = normalize(vN); float rough = ma.a, spread = 0.; int fin = int(mb.x + .5);
    vec2 g = vec2(1., 0.), dn = vec2(0.); float tint = 1.;
    float mmpp = length(fwidth(vL)) + 1e-5; // millimetres per pixel, to fade out fine lines
    bool cap = N.z > .95;

    if (cap && fin > 0 && fin < 6) {
      spread = mb.y;
      float rr = length(vL); vec2 rd = vL / max(rr, 1e-3);
      if (fin == 1) {
        g = vec2(-rd.y, rd.x);
        dn = rd * ((hash1(floor(rr * 42.)) - .5) * .06 * (1. - smoothstep(.01, .03, mmpp)) + sin(rr * 9.) * .008);
      } else if (fin == 5) {
        g = rd; float a = atan(rd.y, rd.x);
        dn = vec2(-rd.y, rd.x) * (hash1(floor(a * 90.)) - .5) * .05;
      } else if (fin == 3) { // Geneva stripes
        vec2 D = vec2(.8192, .5736), Q = vec2(-D.y, D.x); float s = dot(vL, D) / 1.45, f = fract(s) - .5;
        g = normalize(Q + D * f * 1.1);
        dn = D * f * .34;
        float ln = dot(vL, D) * 30. - f * f * 8. + dot(vL, Q) * f * 6.;
        dn += D * (hash1(floor(ln)) - .5) * .05 * (1. - smoothstep(.012, .035, mmpp));
        tint = 1. - .22 * smoothstep(.45, .5, abs(f));
      } else if (fin == 4) { // perlage: overlapping turned spots, later rows on top
        vec2 c = vL / .82, id = floor(c), q = vec2(0.); float best = -1e9;
        for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
          vec2 t = id + vec2(i, j), k = c - t - .5; float ord = t.y * 100. + t.x;
          if (dot(k, k) < .58 && ord > best) { best = ord; q = k; }
        }
        float l = length(q); vec2 u = q / max(l, 1e-3);
        g = vec2(-u.y, u.x);
        dn = u * (l * .10 + (hash1(floor(l * 26.)) - .5) * .06 * (1. - smoothstep(.012, .035, mmpp)));
        tint = 1. - .3 * smoothstep(.70, .76, l);
      }
    }
    if (uIsRotor > .5 && cap) { // engraved lettering, filled dark
      vec2 uv = vL / 27. + .5; float e = 1.5 / 2048.;
      float t = texture(uText, uv).r;
      dn += vec2(texture(uText, uv + vec2(e, 0.)).r - texture(uText, uv - vec2(e, 0.)).r, texture(uText, uv + vec2(0., e)).r - texture(uText, uv - vec2(0., e)).r) * .35;
      tint *= 1. - .86 * t; spread *= 1. - t;
    }
    mat2 R = mat2(uT.z, uT.w, -uT.w, uT.z);
    g = R * g; N = normalize(N + vec3(R * dn, 0.));
    if (cap) N = normalize(N + vec3((vP.xy) * .0032, 0.)); // hand-finished surfaces are never dead flat

    vec3 V = normalize(uEye - vP); float nv = max(dot(N, V), 0.);
    float an = 2. * PI * fract(52.9829189 * fract(dot(vec2(px), vec2(.06711056, .00583715))));
    mat2 rot = mat2(cos(an), sin(an), -sin(an), cos(an));
    float sh = shadow(vP, normalize(vN), rot), ao = ambient(vP, rot);

    vec3 c;
    if (fin == 6) {
      vec3 rf = reflect(-V, N), inn = refract(-V, N, .57); inn.z = -inn.z;
      float fr = .08 + .92 * pow(1. - nv, 5.);
      c = col * (.10 + env(normalize(inn + N * .5), .35) * .75 + pow(1. - nv, 2.) * .5) * mix(.45, 1., sh * ao) + env(rf, .02) * fr * mix(.4, 1., sh);
    } else {
      vec3 acc = vec3(0.);
      if (spread > 0.) {
        vec3 b = normalize(cross(N, vec3(g, 0.))); float ws = 0.;
        for (int i = -3; i <= 3; i++) {
          float t = float(i) / 3., w = exp(-t * t * 1.6);
          acc += env(reflect(-V, normalize(N + b * t * spread)), rough) * w; ws += w;
        }
        acc /= ws;
      } else acc = env(reflect(-V, N), rough);
      vec3 f = col + (1. - col) * pow(1. - nv, 5.);
      vec3 bounce = col * vec3(.10, .085, .07);
      c = (acc * f * mix(.30, 1., sh) + bounce * (1. - ao)) * mix(.10, 1., ao * ao);
      c += f * .22 * sh * pow(max(dot(N, normalize(uL + V)), 0.), 24.);
    }
    c *= tint * uExposure;
    c = (c * (2.51 * c + .03)) / (c * (2.43 * c + .59) + .14);
    o = vec4(pow(clamp(c, 0., 1.), vec3(1. / 2.2)) + (hash(vec2(px)) - .5) / 255., uAlpha);
  }`;

  /* ------------------------------------------------------------------ *
   * Matrices (column-major)
   * ------------------------------------------------------------------ */
  const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k]; return o; };
  const norm = v => { const l = hypot(...v); return v.map(x => x / l); };
  const cr3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  function lookAt(e, t, up) {
    const z = norm(e.map((x, i) => x - t[i])), x = norm(cr3(up, z)), y = cr3(z, x), d = v => -(v[0] * e[0] + v[1] * e[1] + v[2] * e[2]);
    return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, d(x), d(y), d(z), 1];
  }
  const persp = (fov, n, f) => { const t = 1 / Math.tan(fov / 2); return [t, 0, 0, 0, 0, t, 0, 0, 0, 0, (f + n) / (n - f), -1, 0, 0, 2 * f * n / (n - f), 0]; };
  const ortho = (s, n, f) => [1 / s, 0, 0, 0, 0, 1 / s, 0, 0, 0, 0, -2 / (f - n), 0, 0, 0, -(f + n) / (f - n), 1];

  /* ------------------------------------------------------------------ *
   * Renderer
   * ------------------------------------------------------------------ */
  const SPRINGS = { main: 900, hair: 620 };

  function createRenderer(canvas, engraving) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'high-performance' });
    if (!gl) return null;
    const program = (vs, fs) => {
      const p = gl.createProgram();
      for (const [t, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost())
        throw new Error('Movement shader: ' + gl.getAttachedShaders(p).map(s => gl.getShaderInfoLog(s)).join('\n') + gl.getProgramInfoLog(p));
      const u = {};
      for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const a = gl.getActiveUniform(p, i).name; u[a.replace('[0]', '')] = gl.getUniformLocation(p, a); }
      return { p, u };
    };
    const main = program(VS, FS), depth = program(VS, FS_DEPTH);

    const upload = (data, usage) => {
      const vao = gl.createVertexArray(), vbo = gl.createBuffer();
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, data, usage);
      [[3, 0], [3, 12], [2, 24], [1, 32]].forEach(([n, off], i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 36, off); });
      return { vao, vbo, count: data.length / 9 };
    };
    const parts = buildMovement();
    for (const p of Object.values(parts)) { Object.assign(p, upload(new Float32Array(p.v), gl.STATIC_DRAW)); p.v = null; }
    for (const [k, n] of Object.entries(SPRINGS)) {
      const data = new Float32Array(n * 18 * 9);
      parts[k + 'spring'] = Object.assign(new Part(), upload(data, gl.DYNAMIC_DRAW), { data, n });
    }

    const depthTarget = size => {
      const tex = gl.createTexture(), fbo = gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0);
      gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
      return { tex, fbo, size };
    };
    const shadowMap = depthTarget(2048), heightMap = depthTarget(1024);

    // Lettering on the rotor, drawn along the arc so it reads left to right at rest.
    const c2 = document.createElement('canvas'); c2.width = c2.height = 2048;
    const ctx = c2.getContext('2d'), k = 2048 / 27;
    ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 2048, 2048);
    ctx.filter = 'blur(1.2px)'; ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    let size = .92 * k; const gap = () => size * .16;
    const setFont = () => { ctx.font = `500 ${size}px "Avenir Next", Futura, "Century Gothic", "Helvetica Neue", Arial, sans-serif`; };
    const width = () => [...engraving].reduce((w, ch) => w + ctx.measureText(ch).width + gap(), 0);
    setFont();
    const room = 11.95 * k * 2.55; if (width() > room) { size *= room / width(); setFont(); }
    let run = -width() / 2;
    for (const ch of engraving) {
      const w = ctx.measureText(ch).width + gap(), a = (run + w / 2) / (11.95 * k);
      ctx.save(); ctx.translate(1024 + sin(a) * 11.95 * k, 1024 + cos(a) * 11.95 * k); ctx.rotate(-a); ctx.fillText(ch, 0, 0); ctx.restore();
      run += w;
    }
    const text = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, text); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gl.RED, gl.UNSIGNED_BYTE, c2); gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);

    const L = norm([-.52, .60, 1.15]);
    const lightVP = mul(ortho(14.5, 10, 60), lookAt(L.map(x => x * 35), [0, 0, 1.5], [0, 1, 0]));
    const topVP = mul(ortho(14, 0, 9), lookAt([0, 0, 6], [0, 0, 0], [0, 1, 0])); // depth 0..1 = height 6..-3

    gl.useProgram(main.p);
    gl.uniform4fv(main.u.uMA, MATS.flatMap(m => [Math.pow(m[0], 1.35), Math.pow(m[1], 1.35), Math.pow(m[2], 1.35), m[3]]));
    gl.uniform2fv(main.u.uMB, MATS.flatMap(m => [m[4], m[5]]));
    gl.uniform3fv(main.u.uL, L); gl.uniformMatrix4fv(main.u.uLVP, false, lightVP);
    gl.uniform1i(main.u.uShadow, 0); gl.uniform1i(main.u.uHeight, 1); gl.uniform1i(main.u.uText, 2);
    gl.enable(gl.DEPTH_TEST);

    const draw = (prog, p, angle = p.angle) => {
      gl.uniform4f(prog.u.uT, p.x, p.y, cos(angle), sin(angle));
      gl.bindVertexArray(p.vao); gl.drawArrays(gl.TRIANGLES, 0, p.count);
    };
    const depthPass = (t, vp) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo); gl.viewport(0, 0, t.size, t.size); gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(depth.u.uVP, false, vp);
      for (const key in parts) draw(depth, parts[key]);
    };

    return {
      gl, parts,
      render(view) {
        for (const key of ['mainspring', 'hairspring']) { const p = parts[key]; gl.bindBuffer(gl.ARRAY_BUFFER, p.vbo); gl.bufferSubData(gl.ARRAY_BUFFER, 0, p.data); }
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, null);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null);
        gl.useProgram(depth.p);
        depthPass(shadowMap, lightVP); depthPass(heightMap, topVP);

        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height);
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.useProgram(main.p);
        [shadowMap.tex, heightMap.tex, text].forEach((t, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); });
        const dist = 62, e = [sin(view.yaw) * cos(view.tilt) * dist, -sin(view.tilt) * dist, cos(view.yaw) * cos(view.tilt) * dist];
        gl.uniformMatrix4fv(main.u.uVP, false, mul(persp(25.4 * RAD, 20, 110), lookAt(e, [0, 0, 1.2], [0, 1, 0])));
        gl.uniform1f(main.u.uAlpha, 1); gl.uniform3fv(main.u.uEye, e); gl.uniform1f(main.u.uExposure, view.exposure);
        for (const key in parts) {
          if (key === 'arms') continue;
          gl.uniform1f(main.u.uIsRotor, key === 'rotor' ? 1 : 0);
          draw(main, parts[key]);
        }
        gl.uniform1f(main.u.uIsRotor, 0);
        // Average several shutter positions over the finished frame.
        const n = view.balance.length;
        if (n > 1) { gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false); }
        gl.uniform1f(main.u.uAlpha, n > 1 ? 1.25 / n : 1);
        for (const a of view.balance) draw(main, parts.arms, a);
        gl.disable(gl.BLEND); gl.depthMask(true);
      },
      dispose() { const x = gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); },
    };
  }

  /* ------------------------------------------------------------------ *
   * Mechanics
   * ------------------------------------------------------------------ */
  function createMechanics(parts, beatsPerSecond) {
    const AMP = 235 * RAD, LIFT = 30 * RAD, FORK = 6.2 * RAD, PITCH = 12 * RAD;
    const A_OR1 = dir(O, R1), A_R12 = dir(R1, R2), A_BR1 = dir(B, R1), A_BR2 = dir(B, R2);
    const s = { t: 0, rotor: 2.6, spin: -9, ratchet: 0, wound: 0, kick: 3.2 };

    const balanceAt = t => AMP * mix(.32, 1, ease(0, 2.4, t)) * sin(PI * beatsPerSecond * t);

    function step(dt) {
      // The rotor is a damped pendulum on a moving wrist.
      const wrist = .75 * sin(s.t * .83) + .55 * sin(s.t * 1.37 + 1);
      s.spin += (-11 * sin(s.rotor - wrist) - .42 * s.spin) * dt;
      if ((s.kick -= dt) < 0) { s.kick = 3 + 2.5 * Math.random(); s.spin += (Math.random() < .5 ? -1 : 1) * (4 + 4 * Math.random()); }
      s.spin = clamp(s.spin, -16, 16);
      s.rotor += s.spin * dt;
      s.ratchet -= abs(s.spin * dt) * (40 / 30) * (10 / 54); // reversers wind whichever way it swings
      s.t += dt;
    }

    function pose(frameDt, progress) {
      const { t } = s, phi = balanceAt(t);
      // Escapement. Crossing n unlocks one pallet, impulses the balance, drops onto the other.
      const n = round(beatsPerSecond * t), way = n % 2 ? -1 : 1, u = clamp((phi * way + LIFT) / (2 * LIFT), 0, 1);
      const advance = u < .18 ? -.035 * sin(u / .18 * PI) : ease(.18, .95, u);
      const esc = LEVER - 30 * RAD + Math.asin(.15 / ESC_R) - PITCH * (n - 1 + advance);
      const p = parts;
      p.pallet.angle = LEVER - FORK * way * (2 * ease(.05, .85, u) - 1);
      p.escape.angle = esc;
      p.fourth.angle = mesh(esc, 7, 70, A_FE + PI);
      p.third.angle = mesh(p.fourth.angle, 10, 75, A_TF + PI);
      p.centre.angle = mesh(p.third.angle, 10, 80, A_OT + PI);
      p.barrel.angle = mesh(p.centre.angle, 10, 80, A_OB);
      p.balance.angle = p.arms.angle = LEVER + PI + phi;

      p.rotor.angle = s.rotor; p.hub.angle = s.rotor * .45;
      p.rev1.angle = mesh(s.rotor, 40, 30, A_OR1);
      p.rev2.angle = mesh(p.rev1.angle, 30, 30, A_R12);
      p.ratchet.angle = s.ratchet;
      p.rev1low.angle = mesh(s.ratchet, 54, 10, A_BR1);
      p.rev2low.angle = mesh(s.ratchet, 54, 10, A_BR2);
      const tooth = -s.ratchet * 54 / TAU, f = tooth - floor(tooth); // the click rides up and drops
      p.click.angle = .075 * (f < .8 ? f / .8 : (1 - f) / .2);

      // Springs: the mainspring gathers on its arbor as loading progresses.
      s.wound += (progress - s.wound) * (1 - exp(-frameDt * 2.5));
      const turns = mix(8, 12.5, s.wound);
      spiral(p.mainspring.data, p.mainspring.n, B, .82, 4.64, s.ratchet, s.ratchet - turns * TAU, mix(.34, 1.9, s.wound), .45, 1.16, .085, MAT.spring);
      const end = 150 * RAD;
      spiral(p.hairspring.data, p.hairspring.n, W, .52, 2.33, end - 10 * TAU + phi, end, 1 - phi * .055, 2.5, 2.68, .05, MAT.blue);

      // Sub-frame balance positions for motion blur.
      const shutter = min(frameDt, 1 / 50) * .85, blur = [];
      const sweep = abs(phi - balanceAt(max(0, t - shutter))), k = sweep > .03 ? clamp(Math.ceil(sweep / .05), 3, 18) : 1;
      for (let i = 0; i < k; i++) blur.push(LEVER + PI + balanceAt(max(0, t - shutter * i / k)));
      return blur;
    }
    return { state: s, step, pose };
  }

  /* ------------------------------------------------------------------ *
   * Public API
   * ------------------------------------------------------------------ */
  function mount(options = {}) {
    const opt = Object.assign({
      target: document.body,
      engraving: 'Rahul Sundararaj \u00B7  Software Engineer ', // text on the rotor
      beatsPerSecond: 5,       // 18 000 vibrations per hour, a classic slow beat
      minDuration: 2600,       // ms; avoids a flash when the page is already cached
      maxDuration: 8000,       // ms; auto mode stops waiting for stalled files after this
      theme: 'dark',           // 'dark' | 'light'
      showProgress: true,
      auto: true,              // follow the page's own images, fonts and load event
    }, options);

    const root = document.createElement('div');
    root.className = 'mvl' + (opt.theme === 'dark' ? ' mvl--dark' : '');
    root.setAttribute('role', 'progressbar'); root.setAttribute('aria-label', 'Loading');
    root.setAttribute('aria-valuemin', 0); root.setAttribute('aria-valuemax', 100);
    root.innerHTML = '<div class="mvl__stage"><canvas class="mvl__canvas" aria-hidden="true"></canvas></div><div class="mvl__count" aria-hidden="true"></div>';
    const canvas = root.querySelector('canvas'), count = root.querySelector('.mvl__count');
    count.hidden = !opt.showProgress;
    opt.target.appendChild(root);
    document.documentElement.classList.add('mvl-lock'); // no scrolling behind the loader

    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let renderer = null, mech, raf = 0, last = 0, closed = false, finishing = false, quality = 1, slow = 0;
    let goal = 0, shown = 0, label = -1, resolve;
    const born = performance.now(), done = new Promise(r => { resolve = r; });
    const look = { x: 0, y: 0, tx: 0, ty: 0 };

    const fit = () => {
      const css = canvas.clientWidth, px = min(round(css * clamp(global.devicePixelRatio || 1, 1.5, 2) * quality), 1800);
      if (px && canvas.width !== px) canvas.width = canvas.height = px;
    };
    const onMove = e => {
      const nx = e.clientX / innerWidth * 2 - 1, ny = e.clientY / innerHeight * 2 - 1;
      if (mech && !calm) mech.state.spin += clamp((nx - look.tx) * 3, -1.2, 1.2); // a flick of the wrist
      look.tx = nx; look.ty = ny;
    };

    function frame(now) {
      raf = requestAnimationFrame(frame);
      const raw = (now - last) / 1000, dt = clamp(raw, 0, .05); last = now;
      // Drop resolution, not frames, on slow GPUs.
      if (raw < .25) { slow = mix(slow, raw, .06); if (slow > .024 && quality > .55) { quality *= .85; slow = .016; fit(); } }

      // The counter never runs ahead of minDuration, and never stalls dead.
      const cap = min(1, (now - born) / opt.minDuration);
      shown = max(shown, min(shown + dt * 1.6, min(finishing ? 1 : goal, cap)));
      const pct = floor(shown * 100 + 1e-6);
      if (pct !== label) { label = pct; count.textContent = pct + '%'; root.setAttribute('aria-valuenow', pct); }
      if (finishing && shown >= 1) return close();

      if (!renderer) return;
      if (!calm) for (let i = 0; i < 4; i++) mech.step(dt / 4);
      draw(dt, now);
    }
    function draw(dt, now) {
      look.x += (look.tx - look.x) * min(1, dt * 4); look.y += (look.ty - look.y) * min(1, dt * 4);
      const drift = calm ? 0 : now / 1000, balance = mech.pose(dt, shown);
      renderer.render({
        balance, exposure: .92,
        yaw: (-5 + 3 * sin(drift * .35)) * RAD + look.x * .13,
        tilt: (17 + 2 * sin(drift * .27 + 1)) * RAD + look.y * .10,
      });
    }
    function close() {
      if (closed) return; closed = true;
      root.classList.add('mvl--done');
      document.documentElement.classList.remove('mvl-lock');
      removeEventListener('resize', fit); removeEventListener('pointermove', onMove);
      setTimeout(() => { cancelAnimationFrame(raf); if (renderer) renderer.dispose(); root.remove(); }, 750);
      resolve();
    }

    const api = {
      element: root, done,
      progress(v) { goal = max(goal, clamp(+v || 0, 0, 1)); return api; },
      finish() { finishing = true; return done; },
    };

    // Paint the backdrop first, then build the movement.
    requestAnimationFrame(() => setTimeout(() => {
      try { renderer = createRenderer(canvas, opt.engraving); } catch (e) { console.error(e); }
      if (renderer) {
        mech = createMechanics(renderer.parts, opt.beatsPerSecond);
        if (calm) { mech.state.rotor = .5; mech.state.t = 3.05; }
        canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); renderer = null; });
        fit(); addEventListener('resize', fit); addEventListener('pointermove', onMove, { passive: true });
        draw(0, performance.now()); root.classList.add('mvl--ready');
      }
      api.renderer = renderer; api.mechanics = mech;
      last = performance.now(); raf = requestAnimationFrame(frame);
    }, 0));

    if (opt.auto) {
      const tick = () => {
        if (closed || finishing) return;
        if (document.readyState === 'loading') { api.progress(.15); setTimeout(tick, 120); return; }
        const imgs = [...document.images].filter(i => i.loading !== 'lazy'), got = imgs.filter(i => i.complete).length;
        api.progress(.15 + .75 * (imgs.length ? got / imgs.length : 1));
        setTimeout(tick, 120);
      };
      tick();
      const ready = () => Promise.resolve(document.fonts && document.fonts.ready).then(() => api.finish());
      if (document.readyState === 'complete') ready(); else addEventListener('load', ready, { once: true });
      setTimeout(api.finish, opt.maxDuration);
    }
    return api;
  }

  global.MovementLoader = { mount };
})(window);
