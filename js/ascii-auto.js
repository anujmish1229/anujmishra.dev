/* Works out how an album cover should move, from the pixels alone (no
   AI, no network). js/ascii.js calls it for any cover without a hand
   made entry in js/ascii-presets.json, and gets back the same kind of
   description:

   - Round things (wheels, records, suns, balls) are found from their
     edges with a circle Hough transform. If there is detail inside that
     would show turning (spokes, grooves, a pattern) they spin; smooth
     ones (a shaded ball, a plain disc) hold still instead. Two similar
     circles side by side read as a vehicle's wheels.
   - If the cover is mostly lines running one way (stripes, streamlines,
     water) the whole thing flows that way, and still subjects get a
     wake behind them.
   - Thin lines in a colour that stands out (a red line on purple) get a
     light running along them.

   Input is the cover at S x S as Float32Arrays (0..255 colour, 0..1
   brightness). Positions in the result are 0..1 of the cover. */
(function () {
  'use strict';

  function auto(R, G, B, L, S) {
    var n = S * S;

    // Soften first: on small, jaggy edges the raw gradient direction is
    // a few degrees off, enough to scatter circle votes.
    var Ls = L.slice();
    for (var y0 = 1; y0 < S - 1; y0++) {
      for (var x0 = 1; x0 < S - 1; x0++) {
        var i0 = y0 * S + x0;
        Ls[i0] = (4 * L[i0] + 2 * (L[i0 - 1] + L[i0 + 1] + L[i0 - S] + L[i0 + S]) +
          L[i0 - S - 1] + L[i0 - S + 1] + L[i0 + S - 1] + L[i0 + S + 1]) / 16;
      }
    }

    // Sobel gradients.
    var gx = new Float32Array(n), gy = new Float32Array(n), mag = new Float32Array(n);
    for (var y = 1; y < S - 1; y++) {
      for (var x = 1; x < S - 1; x++) {
        var i = y * S + x;
        var L_ = Ls;
        var a = L_[i - S - 1], b = L_[i - S], c = L_[i - S + 1], d = L_[i - 1], f = L_[i + 1], g = L_[i + S - 1], h = L_[i + S], k = L_[i + S + 1];
        gx[i] = (c + 2 * f + k) - (a + 2 * d + g);
        gy[i] = (g + 2 * h + k) - (a + 2 * b + c);
        mag[i] = Math.sqrt(gx[i] * gx[i] + gy[i] * gy[i]);
      }
    }

    var flow = mainFlow(L, S);
    var circles = findCircles(gx, gy, mag, S);
    var still = [], spin = [];
    circles.forEach(function (c) {
      var o = { x: c.x / S, y: c.y / S, r: c.r / S };
      // Spins only if it is built like a wheel or a record (a second ring
      // inside, on the same centre) and has pattern that would show it
      // turning. A head, a ball or a round window holds still instead.
      if (innerRing(gx, gy, mag, S, c, c.thr) && innerDetail(L, S, c) > 0.1) {
        var sp = { x: o.x, y: o.y, rx: o.r, ry: o.r, speed: o.r > 0.25 ? 0.025 : 0.05, _r: c.r };
        var cut = hidden(gx, gy, mag, S, c, c.thr);
        if (cut) sp.cut = cut;
        spin.push(sp);
      } else {
        still.push({ x: o.x, y: o.y, r: o.r, wake: flow ? 1.5 : 0 });
      }
    });
    wheels(spin);
    spin.forEach(function (s) { delete s._r; });

    var lines = findLines(R, G, B, S, circles);
    // On a cover made of lines, whatever breaks the pattern is the subject.
    if (flow) {
      findSubjects(R, G, B, S, circles, lines.mask).forEach(function (b) {
        still.push({ x: b.x / S, y: b.y / S, r: b.r / S, wake: 1.5 });
      });
    }

    return {
      auto: true,
      flow: flow,
      still: still,
      spin: spin,
      sway: [],
      pulse: lines.paths
    };
  }

  /* ---------- one main direction of lines ---------- */

  // Structure tensor of the whole cover. Strongly one-way lines get a
  // cover-wide flow along them; anything else is left to the per-cell
  // ripple in ascii.js.
  // Measured on the unsoftened image, so thin stripes still count.
  function mainFlow(L, S) {
    var jxx = 0, jyy = 0, jxy = 0;
    for (var y = 1; y < S - 1; y++) {
      for (var x = 1; x < S - 1; x++) {
        var i = y * S + x, gx = L[i + 1] - L[i - 1], gy = L[i + S] - L[i - S];
        jxx += gx * gx; jyy += gy * gy; jxy += gx * gy;
      }
    }
    var tr = jxx + jyy;
    if (tr < 1e-6) return null;
    var coh = Math.sqrt((jxx - jyy) * (jxx - jyy) + 4 * jxy * jxy) / tr;
    // Photos with some straight edges (windows, a horizon) sit below
    // this; art made of lines (stripes, streamlines) sits well above.
    if (coh < 0.35) return null;
    var th = 0.5 * Math.atan2(2 * jxy, jxx - jyy) + Math.PI / 2;   // along the lines
    var dx = Math.cos(th), dy = Math.sin(th);
    if (dx < 0) { dx = -dx; dy = -dy; }   // run left to right
    return { dir: [dx, dy], amp: Math.min(2.2, 0.8 + coh * 3) };
  }

  /* ---------- circles ---------- */

  function findCircles(gx, gy, mag, S) {
    // Edge pixels: the strongest 15% of gradients. Fewer, and on shiny
    // covers (chrome, glare) the highlights take every place and the
    // outlines that matter fall below the line.
    var sorted = Array.prototype.slice.call(mag).sort(function (a, b) { return b - a; });
    var thr = Math.max(0.15, sorted[Math.floor(sorted.length * 0.15)]);
    var edges = [];
    for (var i = 0; i < mag.length; i++) if (mag[i] > thr) edges.push(i);

    // Each edge pixel votes for centres along its gradient, both ways, at every radius.
    var rMin = 9, rMax = Math.floor(S * 0.45), rStep = 2;
    var radii = [];
    for (var r = rMin; r <= rMax; r += rStep) radii.push(r);
    var acc = radii.map(function () { return new Float32Array(S * S); });
    edges.forEach(function (e) {
      var ex = e % S, ey = (e / S) | 0, ux = gx[e] / mag[e], uy = gy[e] / mag[e];
      for (var q = 0; q < radii.length; q++) {
        var rr = radii[q];
        for (var sgn = -1; sgn <= 1; sgn += 2) {
          var cx = Math.round(ex + sgn * ux * rr), cy = Math.round(ey + sgn * uy * rr);
          if (cx >= 0 && cy >= 0 && cx < S && cy < S) acc[q][cy * S + cx] += 1;
        }
      }
    });

    // Votes still land a pixel or two off, so count them over 5 x 5.
    // Then the peaks, each checked against the edges actually on its rim.
    var found = [];
    for (var q = 0; q < radii.length; q++) {
      var A = box5(acc[q], S), rr = radii[q], need = Math.PI * 2 * rr * 0.45;
      for (var y = 2; y < S - 2; y++) {
        for (var x = 2; x < S - 2; x++) {
          var v = A[y * S + x];
          if (v < need || !peak(A, S, x, y)) continue;
          found.push({ x: x, y: y, r: rr, votes: v });
        }
      }
    }
    // Check the strongest few thousand against their rims, then prefer
    // big, clean circles; anything centred inside one already kept (a hub,
    // a gap between spokes) is part of it.
    found.sort(function (a, b) { return b.votes / b.r - a.votes / a.r; });
    var checked = [];
    for (var k = 0; k < found.length && k < 400; k++) {
      var c = refine(gx, gy, mag, S, found[k], thr);
      c.thr = thr;
      if (c.rim >= 0.65) checked.push(c);
    }
    checked.sort(function (a, b) { return b.rim * b.r - a.rim * a.r; });

    var out = [];
    checked.forEach(function (c) {
      if (out.length >= 4) return;
      if (out.some(function (o) { return Math.hypot(o.x - c.x, o.y - c.y) < Math.max(o.r, c.r * 0.6); })) return;
      out.push(c);
    });
    return out;
  }

  // Votes only get close; try the centre and radius a pixel or two
  // either way and keep whichever fits the rim best.
  function refine(gx, gy, mag, S, c, thr) {
    var best = { x: c.x, y: c.y, r: c.r, votes: c.votes, rim: -1 };
    for (var dy = -2; dy <= 2; dy++) {
      for (var dx = -2; dx <= 2; dx++) {
        for (var dr = -1; dr <= 1; dr++) {
          var t = { x: c.x + dx, y: c.y + dy, r: c.r + dr };
          var rim = rimSupport(gx, gy, mag, S, t, thr);
          if (rim > best.rim) best = { x: t.x, y: t.y, r: t.r, votes: c.votes, rim: rim };
        }
      }
    }
    return best;
  }

  // Which side of a circle is out of sight (cropped by the frame, or
  // behind something): the longest stretch of rim with no edge. Returned
  // as a direction from the centre and how far along it the hidden part
  // starts, so ascii.js keeps that part still instead of turning the
  // frame or a logo into the wheel.
  function hidden(gx, gy, mag, S, c, thr) {
    var N = 48, on = [];
    for (var t = 0; t < N; t++) {
      var ang = (t / N) * Math.PI * 2, cs = Math.cos(ang), sn = Math.sin(ang), ok = false;
      for (var dr = -1; dr <= 1 && !ok; dr++) {
        var px = Math.round(c.x + cs * (c.r + dr)), py = Math.round(c.y + sn * (c.r + dr));
        if (px < 1 || py < 1 || px >= S - 1 || py >= S - 1) continue;
        var i = py * S + px;
        if (mag[i] > thr * 0.6 && Math.abs((gx[i] * cs + gy[i] * sn) / mag[i]) > 0.95) ok = true;
      }
      on.push(ok);
    }
    var run = 0, best = 0, end = 0;
    for (var k = 0; k < N * 2; k++) {
      run = on[k % N] ? 0 : run + 1;
      if (run > best && run <= N) { best = run; end = k; }
    }
    if (best < N * 0.15) return null;   // just a few missing edges, not a cut
    var mid = ((end - (best - 1) / 2) / N) * Math.PI * 2, span = (best / N) * Math.PI * 2;
    // The rim fades out before the real cut-off line, so hide a margin more.
    return { dx: +Math.cos(mid).toFixed(3), dy: +Math.sin(mid).toFixed(3), d: +(Math.cos(span / 2) - 0.3).toFixed(3) };
  }

  // A rim, hub, label or tyre wall inside the circle, sharing its centre.
  // It has to sit clearly inside (the outline's own thickness doesn't
  // count) and be a cleaner circle than the bar for finding one.
  function innerRing(gx, gy, mag, S, c, thr) {
    if (c.r < S * 0.07) return false;   // too small to see turning anyway
    for (var r = 4; r <= c.r - 3; r++) {
      for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
          if (rimSupport(gx, gy, mag, S, { x: c.x + dx, y: c.y + dy, r: r }, thr) >= 0.75) return true;
        }
      }
    }
    return false;
  }

  function box5(A, S) {
    var t = new Float32Array(S * S), o = new Float32Array(S * S), x, y, k;
    for (y = 0; y < S; y++) for (x = 2; x < S - 2; x++) {
      for (k = -2; k <= 2; k++) t[y * S + x] += A[y * S + x + k];
    }
    for (y = 2; y < S - 2; y++) for (x = 0; x < S; x++) {
      for (k = -2; k <= 2; k++) o[y * S + x] += t[(y + k) * S + x];
    }
    return o;
  }

  function peak(A, S, x, y) {
    var v = A[y * S + x];
    for (var dy = -2; dy <= 2; dy++) {
      for (var dx = -2; dx <= 2; dx++) {
        if ((dx || dy) && A[(y + dy) * S + x + dx] > v) return false;
      }
    }
    return true;
  }

  // How much of the rim has a real edge pointing straight out from the
  // centre (or straight in). Strict, so stripes and the corners of
  // windows don't pass as circles. A wheel cropped by the frame or
  // hidden behind something is one long arc with a single gap, so that
  // passes too; a window's edges come in four short pieces and doesn't.
  function rimSupport(gx, gy, mag, S, c, thr) {
    var hit = 0, N = 48, on = [];
    for (var t = 0; t < N; t++) {
      var ang = (t / N) * Math.PI * 2, cs = Math.cos(ang), sn = Math.sin(ang);
      var ok = false;
      for (var dr = -1; dr <= 1 && !ok; dr++) {
        var px = Math.round(c.x + cs * (c.r + dr)), py = Math.round(c.y + sn * (c.r + dr));
        if (px < 1 || py < 1 || px >= S - 1 || py >= S - 1) continue;
        var i = py * S + px;
        if (mag[i] > thr * 0.6 && Math.abs((gx[i] * cs + gy[i] * sn) / mag[i]) > 0.95) ok = true;
      }
      if (ok) hit++;
      on.push(ok);
    }
    var run = 0, best = 0;
    for (var k = 0; k < N * 2; k++) {
      run = on[k % N] ? run + 1 : 0;
      best = Math.max(best, Math.min(run, N));
    }
    var total = hit / N, arc = best / N;
    return total >= 0.65 || (arc >= 0.55 && total >= 0.55) ? Math.max(total, 0.65) : total;
  }

  // How much pattern repeats as you go round inside the circle, on the
  // busiest of a few rings: spokes, a record label's print, a gear's
  // teeth. That is what makes turning visible. Light falling on one side
  // of a smooth ball is a single swell, not a pattern, so it's left out
  // (turning it would look wrong anyway).
  function innerDetail(L, S, c) {
    var most = 0, rings = [0.2, 0.35, 0.55, 0.75], N = 48;
    rings.forEach(function (f) {
      var vals = [];
      for (var t = 0; t < N; t++) {
        var ang = (t / N) * Math.PI * 2;
        var px = Math.round(c.x + Math.cos(ang) * c.r * f), py = Math.round(c.y + Math.sin(ang) * c.r * f);
        vals.push(L[Math.min(S - 1, Math.max(0, py)) * S + Math.min(S - 1, Math.max(0, px))]);
      }
      var energy = 0;
      for (var k = 2; k <= 12; k++) {
        var re = 0, im = 0;
        for (var t2 = 0; t2 < N; t2++) {
          re += vals[t2] * Math.cos(2 * Math.PI * k * t2 / N);
          im -= vals[t2] * Math.sin(2 * Math.PI * k * t2 / N);
        }
        energy += (re * re + im * im) * 4 / (N * N);
      }
      most = Math.max(most, Math.sqrt(energy));
    });
    return most;
  }

  // Two spinning circles of about the same size, side by side: wheels.
  // The front one is the one nearer the edge the vehicle faces; without
  // knowing that, roll them clockwise, as if heading right.
  function wheels(spin) {
    for (var a = 0; a < spin.length; a++) {
      for (var b = a + 1; b < spin.length; b++) {
        var p = spin[a], q = spin[b];
        var ratio = Math.max(p._r, q._r) / Math.min(p._r, q._r);
        if (ratio < 1.35 && Math.abs(p.y - q.y) < Math.max(p.rx, q.rx)) {
          p.speed = q.speed = 0.06;
        }
      }
    }
  }

  /* ---------- thin standout lines ---------- */

  function findLines(R, G, B, S, circles) {
    var n = S * S;
    // Colours that are rare on this cover.
    var hist = new Float32Array(216), bin = new Uint8Array(n), sat = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var r = R[i], g = G[i], b = B[i];
      var mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      sat[i] = mx > 0 ? (mx - mn) / mx : 0;
      bin[i] = Math.min(5, r / 43 | 0) * 36 + Math.min(5, g / 43 | 0) * 6 + Math.min(5, b / 43 | 0);
      hist[bin[i]]++;
    }
    var cand = new Uint8Array(n);
    for (var j = 0; j < n; j++) {
      var mxj = Math.max(R[j], G[j], B[j]);
      if (sat[j] > 0.5 && mxj > 110 && hist[bin[j]] / n < 0.03) cand[j] = 1;
    }
    // Not inside a circle we already animate.
    circles.forEach(function (c) {
      for (var y = Math.max(0, c.y - c.r); y < Math.min(S, c.y + c.r); y++) {
        for (var x = Math.max(0, c.x - c.r); x < Math.min(S, c.x + c.r); x++) {
          if (Math.hypot(x - c.x, y - c.y) < c.r * 1.05) cand[y * S + x] = 0;
        }
      }
    });

    // Connected pieces, kept if long and thin.
    var seen = new Uint8Array(n), out = [], mask = new Uint8Array(n);
    for (var s = 0; s < n; s++) {
      if (!cand[s] || seen[s]) continue;
      var stack = [s], pts = [];
      seen[s] = 1;
      while (stack.length) {
        var p = stack.pop(), px = p % S, py = (p / S) | 0;
        pts.push([px, py]);
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            var nx = px + dx, ny = py + dy;
            if (nx < 0 || ny < 0 || nx >= S || ny >= S) continue;
            var m = ny * S + nx;
            if (cand[m] && !seen[m]) { seen[m] = 1; stack.push(m); }
          }
        }
      }
      if (pts.length < 20) continue;
      var line = asPath(pts, S);
      if (line) {
        out.push(line);
        pts.forEach(function (p) { mask[p[1] * S + p[0]] = 1; });
      }
    }
    out.sort(function (a, b) { return b._len - a._len; });
    return { paths: out.slice(0, 3).map(function (l) { delete l._len; return l; }), mask: mask };
  }

  /* ---------- the thing that breaks the pattern ---------- */

  // Compact blobs in colours that are rare on this cover (a grey ball on
  // purple stripes), not counting lines already found.
  function findSubjects(R, G, B, S, circles, lineMask) {
    var n = S * S, hist = new Float32Array(512), bin = new Uint16Array(n);
    for (var i = 0; i < n; i++) {
      bin[i] = (R[i] >> 5) * 64 + (G[i] >> 5) * 8 + (B[i] >> 5);
      hist[bin[i]]++;
    }
    var cand = new Uint8Array(n);
    for (var j = 0; j < n; j++) {
      // Grow line pixels a little so a line touching the subject doesn't join it.
      if (hist[bin[j]] / n < 0.02 && !near(lineMask, S, j, 2)) cand[j] = 1;
    }
    var seen = new Uint8Array(n), out = [];
    for (var s = 0; s < n; s++) {
      if (!cand[s] || seen[s]) continue;
      var stack = [s], pts = [];
      seen[s] = 1;
      while (stack.length) {
        var p = stack.pop(), px = p % S, py = (p / S) | 0;
        pts.push([px, py]);
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            var nx = px + dx, ny = py + dy;
            if (nx < 0 || ny < 0 || nx >= S || ny >= S) continue;
            var m = ny * S + nx;
            if (cand[m] && !seen[m]) { seen[m] = 1; stack.push(m); }
          }
        }
      }
      if (pts.length < n * 0.01) continue;
      var cx = 0, cy = 0;
      pts.forEach(function (q) { cx += q[0]; cy += q[1]; });
      cx /= pts.length; cy /= pts.length;
      // Compact: fills most of the circle of the same area around its middle.
      var r = Math.sqrt(pts.length / Math.PI), inside = 0;
      pts.forEach(function (q) { if (Math.hypot(q[0] - cx, q[1] - cy) <= r) inside++; });
      if (inside / pts.length < 0.6) continue;
      if (circles.some(function (c) { return Math.hypot(c.x - cx, c.y - cy) < c.r; })) continue;
      out.push({ x: cx, y: cy, r: r * 1.05, size: pts.length });
    }
    out.sort(function (a, b) { return b.size - a.size; });
    return out.slice(0, 2);
  }

  function near(mask, S, i, d) {
    var x = i % S, y = (i / S) | 0;
    for (var dy = -d; dy <= d; dy++) {
      for (var dx = -d; dx <= d; dx++) {
        var nx = x + dx, ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < S && ny < S && mask[ny * S + nx]) return true;
      }
    }
    return false;
  }

  // Long axis of a blob; a path down it if it's a thin line.
  function asPath(pts, S) {
    var mx = 0, my = 0;
    pts.forEach(function (p) { mx += p[0]; my += p[1]; });
    mx /= pts.length; my /= pts.length;
    var sxx = 0, syy = 0, sxy = 0;
    pts.forEach(function (p) { var dx = p[0] - mx, dy = p[1] - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; });
    sxx /= pts.length; syy /= pts.length; sxy /= pts.length;
    var tr = sxx + syy, det = sxx * syy - sxy * sxy;
    var l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)), l2 = Math.max(1e-6, tr - l1);
    var len = 4 * Math.sqrt(l1);
    // Long (a fifth of the cover or more) and thin (a few pixels wide for its length).
    if (len < S * 0.2 || pts.length / len > 6) return null;
    var ax = sxy, ay = l1 - sxx;
    if (Math.abs(ax) + Math.abs(ay) < 1e-9) { ax = 1; ay = 0; }
    var al = Math.hypot(ax, ay); ax /= al; ay /= al;
    // Start at the top (or the left, for a flat line).
    if (Math.abs(ay) > Math.abs(ax) ? ay < 0 : ax < 0) { ax = -ax; ay = -ay; }

    var bins = 10, sum = [];
    var proj = pts.map(function (p) { return (p[0] - mx) * ax + (p[1] - my) * ay; });
    var lo = Math.min.apply(null, proj), hi = Math.max.apply(null, proj);
    pts.forEach(function (p, k) {
      var bi = Math.min(bins - 1, Math.floor((proj[k] - lo) / (hi - lo + 1e-9) * bins));
      (sum[bi] = sum[bi] || [0, 0, 0]);
      sum[bi][0] += p[0]; sum[bi][1] += p[1]; sum[bi][2]++;
    });
    var path = sum.filter(Boolean).map(function (b) { return [+(b[0] / b[2] / S).toFixed(3), +(b[1] / b[2] / S).toFixed(3)]; });
    if (path.length < 2) return null;
    return { points: path, width: 0.02, period: 2.4, _len: len };
  }

  if (typeof window !== 'undefined') window.asciiAuto = auto;
  if (typeof module !== 'undefined') module.exports = auto;
})();
