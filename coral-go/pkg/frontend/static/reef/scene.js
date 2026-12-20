// PC Aquarium light focusing adapted from caustics.wgsl. See licenses/pc-aquarium-MIT.txt.
import { renderFish } from './models.js';
const states = ['working', 'idle', 'waiting', 'error', 'asleep'];
const labelsByState = ['Working', 'Idle', '? Waiting', '! Error', 'Asleep'];
const colors = ['#e0f6d0', '#bfe5ff', '#ffde97', '#ffb9ac', '#b4c9ee'];
function waterTile() {
  const a = document.createElement('canvas'),
    n = (a.width = a.height = 192),
    c = a.getContext('2d'),
    im = c.createImageData(n, n);
  const ks = [
    [1, 2, 0.3],
    [2, -1, 1.7],
    [3, 1, 4.1],
    [-1, 3, 2.2],
    [2, 3, 5.3],
    [4, -1, 0.9],
    [1, -4, 3.6],
    [3, -3, 1.1],
    [5, 2, 2.9],
    [-2, 5, 4.7],
  ].map(([x, y, p]) => [x * 6.283, y * 6.283, p, 0.0105 / Math.hypot(x, y) ** 1.35]);
  for (let i = 0; i < n * n; i++) {
    let u = (i % n) / n,
      v = ((i / n) | 0) / n,
      x = u,
      y = v,
      xx,
      yy,
      xy;
    for (let j = 0; j < 3; j++) {
      let dx = 0,
        dy = 0;
      xx = yy = xy = 0;
      for (const [a, b, p, h] of ks) {
        let q = a * x + b * y + p,
          s = h * Math.sin(q),
          k = h * Math.cos(q);
        dx += k * a;
        dy += k * b;
        xx -= s * a * a;
        yy -= s * b * b;
        xy -= s * a * b;
      }
      x = u + 0.42 * dx;
      y = v + 0.42 * dy;
    }
    im.data.set(
      [188, 255, 248, Math.min(255, 37 / Math.abs((1 - 0.42 * xx) * (1 - 0.42 * yy) - 0.42 ** 2 * xy ** 2))],
      4 * i,
    );
  }
  c.putImageData(im, 0, 0);
  return a;
}
const tile = waterTile();
export function reef(canvas, mobile, select) {
  let team = [],
    paused = true,
    dusk = false;
  const W = (canvas.width = mobile ? 390 : 1280),
    H = (canvas.height = mobile ? 650 : 676);
  let c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const background = c;
  c = c.getContext('2d');
  let seed = 83;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647,
    sin = Math.sin,
    cos = Math.cos;
  function stops(g, colors) {
    colors.forEach((v, i) => g.addColorStop(i / (colors.length - 1), v));
    return g;
  }
  const grad = (y, h, ...v) => stops(c.createLinearGradient(0, y, 0, h), v);
  function dot(x, y, w, h, color, angle = 0) {
    c.fillStyle = color;
    c.beginPath();
    c.ellipse(x, y, w, h, angle, 0, Math.PI * 2);
    c.fill();
  }
  function path(d, f, s, l = 1) {
    let p = new Path2D(d);
    if (f) {
      c.fillStyle = f;
      c.fill(p);
    }
    if (s) {
      c.strokeStyle = s;
      c.lineWidth = l;
      c.stroke(p);
    }
  }
  function at(x, y, s, fn) {
    c.save();
    c.translate(x, y);
    c.scale(s, s);
    fn();
    c.restore();
  }
  function lightShadow(x, y, r, a) {
    dot(
      x,
      y,
      r,
      r,
      stops(c.createRadialGradient(x, y, 0, x, y, r), ['rgba(64,83,88,' + a + ')', '#00112700']),
    );
  }
  function light(x, y, r, col) {
    dot(x, y, r, r, stops(c.createRadialGradient(x, y, 0, x, y, r), [col, '#00dcff00']));
  }
  let sun = W * 0.39;
  c.fillStyle = grad(0, H, '#98d8c0', '#69bfc1', '#529ba7', '#48768b', '#5595a2');
  c.fillRect(0, 0, W, H);
  light(sun, -28, H * 0.81, '#fff4bfce');
  light(sun, -12, H * 0.33, '#fff9d8ee');
  for (let i = 0; i < 270; i++) {
    let x = sun + (rnd() - 0.5) * W,
      l = rnd() ** 5 * 77 + 1,
      dx = (x - sun) * 1.25 - 180;
    let a = (0.01 + 0.045 * rnd()) * Math.exp(-(((x - sun) / (W * 0.35)) ** 2));
    path(
      'M' + x + ' 0h' + l + 'l' + dx + ' 500h-' + l * 1.7 + 'Z',
      grad(0, 520, 'rgba(255,248,181,' + a + ')', '#6fceff00'),
    );
  }
  for (let j = 0; j < 100; j++) {
    let y = 108 * (j / 100) ** 2;
    c.globalAlpha = 0.85 * (1 - y / 108) ** 3;
    let w = 242 + j * 6;
    for (let x = -w * 0.33; x < W; x += w) c.drawImage(tile, 0, (j * 3) % 192, 192, 1, x, y, w, 2.6);
  }
  c.globalAlpha = 1;
  for (let i = 0; i < 2200; i++) {
    let x = rnd() * W,
      y = rnd() ** 3 * 85;
    c.globalAlpha = (1 - y / 85) ** 2;
    dot(
      x,
      y,
      2 + rnd() * 19,
      0.23 + rnd() * 0.9,
      rnd() < 0.5 ? '#e9ffff4a' : '#00748d45',
      rnd() * 0.19 - 0.095,
    );
  }
  c.globalAlpha = 1;
  light(sun, 6, 90, '#fff6c6fa');
  function rock(x, y, r, tone) {
    at(x, y, r, () => {
      let d = 'M-1 0';
      let a = rnd() * 7;
      for (let i = 0; i <= 40; i++) {
        let th = (i * Math.PI) / 40,
          r = 1 + 0.061 * sin(th * 7 + a) + 0.025 * sin(23 * th + a) + rnd() * 0.045;
        d += 'L' + -r * cos(th) + ' ' + -r * sin(th) * 0.86;
      }
      d += 'Z';
      path(d, stops(c.createRadialGradient(-0.26, -1, 0.03, 0.05, -0.65, 1.1), ['#54a3a0', ...tone]));
      c.clip(new Path2D(d));
      for (let i = 0; i < 650; i++) {
        let x = rnd() * 2 - 1,
          y = -rnd();
        dot(
          x,
          y,
          0.015 + rnd() ** 4 * 0.17,
          0.01 + rnd() ** 4 * 0.13,
          rnd() < 0.6 ? '#03182a1c' : '#89d7a916',
          sin(4 * x + y * 2),
        );
      }
      c.globalAlpha = 0.16;
      c.drawImage(tile, -1, -1, 2, 1);
      c.globalAlpha = 1;
    });
  }
  for (let i = 0; i < 26; i++) {
    let x = rnd() * W;
    rock(x, H * 0.78, (0.35 + Math.abs(x / W - 0.5) * 2) * (35 + rnd() * 146), [
      '#87bcb0',
      '#658c96',
      '#5e9091',
    ]);
  }
  let horizon = H * 0.695;
  c.fillStyle = grad(horizon, H, '#6397a6', '#8ac2bb', '#d4d6aa', '#a9bba0');
  c.fillRect(0, horizon, W, H);
  for (let y = 0; y < H - horizon; y++) {
    let u = y / (H - horizon),
      w = 210 + u * 390;
    c.globalAlpha = 0.6 * u;
    for (let x = -w * 0.5; x < W; x += w)
      c.drawImage(tile, 0, Math.floor(Math.log(1 + u * 2) * 372) % 192, 192, 1, x, horizon + y, w, 1.3);
  }
  c.globalAlpha = 1;
  for (let i = 0; i < W * 14; i++) {
    let x = rnd() * W,
      y = horizon + rnd() * (H - horizon);
    dot(x, y, 0.15 + rnd(), 0.15 + rnd() * 0.45, rnd() < 0.5 ? '#00142d27' : '#cbfff924');
  }
  for (let i = 0; i < W / 12; i++) {
    let x = rnd() * W,
      y = H * (0.76 + rnd() * 0.24),
      r = 1 + rnd() ** 3 * 13;
    dot(x + r * 0.36, y + r * 0.25, r * 1.38, r * 0.37, '#06253855');
    dot(
      x,
      y,
      r,
      r * 0.47,
      grad(y - r * 0.48, y + r * 0.4, '#75aca7', '#295864', '#0c3749'),
      rnd() * 0.32 - 0.16,
    );
  }
  function fan(x, y, r, col) {
    at(x, y, r, () => {
      c.lineCap = 'round';
      function branch(n, l, a) {
        c.save();
        c.rotate(a);
        let k = rnd() * l * 0.4;
        let d = 'M0 0Q' + k + ' ' + -l * 0.55 + ' 0 ' + -l;
        path(d, null, '#36173e', n * 1.98);
        path(d, null, col, n * 1.81);
        c.save();
        c.translate(-n * 0.32, 0);
        path(d, null, '#ffede965', n * 0.48);
        c.restore();
        c.translate(0, -l);
        if (n > 1) {
          branch(n - 1, l * 0.82, rnd() * 0.7 + 0.1);
          branch(n - 1, l * 0.92, -rnd() * 0.75);
        } else dot(0, 0, 1.4, 2, '#ffebc9');
        c.restore();
      }
      for (let i = -2; i <= 2; i++) branch(5, 19 + rnd() * 9, i * 0.44);
    });
  }
  function grass(x, y, h, t) {
    at(x, y, h, () => {
      c.rotate(t);
      path('M0 0 Q-.13 -.5 .15 -1 Q-.06 -.58 .035 0', grad(-1, 0, '#dbeba3', '#7cb694', '#346b69'));
    });
  }

  for (let i = 0; i < 95; i++) {
    let x = rnd() * W,
      y = H * (0.7 + 0.165 * rnd()),
      h = (y / H - 0.62) * 270 * rnd();
    if (Math.abs(x / W - 0.5) < 0.22) h *= 0.33;
    dot(x, y, h * 0.6, h * 0.079, '#06273e45');
    for (let j = 0; j < 10; j++) grass(x + rnd() * 10, y, h * (0.3 + rnd()), rnd() * 1.8 - 0.9);
  }
  c.fillStyle = grad(H * 0.36, H * 0.84, '#ffe7b600', '#accebc54', '#abdbcf9e', '#00cced00');
  c.fillRect(0, H * 0.36, W, H * 0.5);

  function plane() {
    const layer = document.createElement('canvas');
    layer.width = W;
    layer.height = H;
    return layer;
  }
  const middle = plane(),
    near = plane();
  // Two tiers of reef rise past the waterline. Bake them once behind the villages.
  {
    const keep = seed;
    seed = 1776;
    const hues = [352, 19, 41, 285, 167, 329, 9, 210, 262, 31, 146];
    const pigment = (h, l, s = 64) => 'hsl(' + h + ' ' + s + '% ' + l + '%)';
    function plates(x, y, r, h) {
      at(x, y, r, () => {
        for (let j = 0; j < 7; j++) {
          let u = j * 5 - 19,
            v = sin(j * 1.7) * 13;
          at(v, u, 0.53 + 0.59 * rnd(), () => {
            c.rotate(0.32 * sin(j * 0.8));
            let d = 'M-43 0Q-44 -9 -22 -10Q-4 -14 18 -9Q37 -11 43 -3Q48 6 29 8Q15 14 -5 11Q-32 13 -43 0';
            path('M-43 0Q-21 22 2 27Q33 20 43 -3Z', grad(0, 26, pigment(h, 41), pigment(h + 20, 26, 40)));
            path(d, grad(-11, 12, pigment(h, 54), pigment(h + 9, 77)), pigment(h + 11, 85), 2.4);
            for (let k = 0; k < 42; k++)
              dot(
                (rnd() - 0.5) * 68,
                (rnd() - 0.5) * 14,
                rnd() * 1.4,
                0.76,
                rnd() < 0.5 ? '#ffe8b779' : '#82334355',
              );
          });
        }
      });
    }
    function fingers(x, y, r, h) {
      at(x, y, r, () => {
        c.lineCap = 'round';
        for (let j = 0; j < 15; j++) {
          let a = rnd() * 1.75 - 0.875,
            l = 19 + rnd() * 57;
          at(sin(a) * 22, 0, 0.6 + rnd() * 0.58, () => {
            c.rotate(a * 0.7);
            let p = 'M0 0 Q-4 -16 0 -' + l;
            path(p, null, pigment(h - 9, 33), 13);
            path(p, null, grad(-l, 0, pigment(h + 16, 75), pigment(h, 52), pigment(h - 9, 35)), 11);
            dot(0, -l, 5.8, 3.4, pigment(h + 19, 87));
            dot(0, -l, 3.5, 1.9, pigment(h, 40));
            for (let j = 0; j < 12; j++) dot(rnd() * 7 - 4, -rnd() * l, 0.85, 1.1, '#fff5c465');
          });
        }
      });
    }
    // A shelf of distant colonies, then a second ridge with openings into the deep reef.
    const original = c;
    const gardens = [];
    for (let i = 0; i < 20; i++) {
      let g = document.createElement('canvas');
      g.width = 166;
      g.height = 152;
      c = g.getContext('2d');
      let h = hues[(i * 7) % hues.length];
      dot(83, 119, 71, 32, grad(85, 151, '#75a698', '#395c79', '#314467'));
      if (i % 3 === 0) fan(87, 108, 1, pigment(h, 65));
      else if (i % 3 === 1) fingers(90, 119, 1.25, h);
      else plates(85, 80, 1.15, h);
      if (i % 2 === 0) colony(53, 123, 0.83, h + 58);
      else fingers(54, 121, 0.77, h - 79);
      plates(114, 111, 0.52, h + 34);
      gardens.push(g);
    }
    c = original;
    function ledges(level) {
      const k = (mobile ? 0.78 : 1) * level;
      for (let j = 0; j < Math.ceil(H / (71 * k)) + 2; j++) {
        let y = j * 71 * k;
        for (let x = -68 * k; x < W + 76 * k; x += k * (78 + 35 * rnd())) {
          let r = k * (0.8 + 0.58 * rnd()),
            a = y + sin(x * 0.014 + j * 0.81) * k * 32 + 16 * rnd();
          if (level > 0.65 && cos(x * 0.013 - j * 0.94) + sin(j * 1.98 + x * 0.004) < 0.13) continue;
          if (level > 0.65) {
            let cliff = grad(a, a + 138 * r, '#425b77', '#455f87a8', '#40809b00');
            path(
              'M' +
                (x - 60 * r) +
                ' ' +
                (a + 22 * r) +
                'q' +
                24 * r +
                ' ' +
                63 * r +
                ' ' +
                14 * r +
                ' ' +
                130 * r +
                'h' +
                82 * r +
                'l' +
                14 * r +
                ' ' +
                -130 * r +
                'Z',
              cliff,
            );
          }
          c.drawImage(gardens[Math.floor(rnd() * gardens.length)], x - 83 * r, a - 91 * r, 166 * r, 152 * r);
        }
      }
    }
    c.fillStyle = grad(0, H, '#94c9bb', '#478aa1', '#466486', '#3c6582');
    c.fillRect(0, 0, W, H);
    ledges(0.49);
    c.fillStyle = grad(0, H, '#96d5cabe', '#67afc4a5', '#4484acdd', '#5178a3d6');
    c.fillRect(0, 0, W, H);
    c = middle.getContext('2d');
    ledges(0.87);
    c.fillStyle = grad(0, H, '#92d8d286', '#6badc487', '#5488aa77', '#395f8660');
    c.fillRect(0, 0, W, H);
    for (let i = 0; i < 115; i++) {
      let x = W * (0.15 + 0.68 * rnd()),
        l = 1 + rnd() ** 4 * 54,
        dx = (x - W * 0.5) * 0.55 - 140;
      path(
        'M' + x + ' 0h' + l + 'l' + dx + ' ' + H + 'h-' + l * 2 + 'Z',
        grad(0, H, '#fff8cb14', '#bdfaf500'),
      );
    }
    bloom(W * 0.43, -70, H * 0.61, '#fffcc4');
    c.fillStyle = grad(0, H * 0.22, '#fffacc93', '#edfee300');
    c.fillRect(0, 0, W, H * 0.22);
    c = near.getContext('2d');
    seed = 1776;
    for (let side of [0, 1]) {
      c.save();
      if (side) {
        c.translate(W, 0);
        c.scale(-1, 1);
      }
      for (let layer of [0, 1]) {
        const k = mobile ? 0.48 : 1;
        function ledge(y) {
          let w = layer ? 0.123 : 0.231;
          return (
            W *
            (w +
              0.055 * sin(y * 0.017 + side * 3 + layer) +
              0.034 * cos(y * 0.031 + side) +
              0.084 * (y / H) ** 2)
          );
        }
        let edge = 'M-10 -20';
        for (let y = -20; y < H * 0.81; y += 8) edge += ' L' + (ledge(y) + rnd() * 13 * k) + ' ' + y;
        path(edge + 'H-10Z', grad(0, H * 0.8, '#77ccab', '#568ca2', '#505f89', '#356979'));
        for (let j = 0; j < 26; j++) {
          let y = -16 + j * H * 0.032,
            x = ledge(y) - k * rnd() * 55;
          let r = k * (34 + 58 * rnd());
          dot(
            x,
            y,
            r,
            r * 0.68,
            grad(y - r * 0.7, y + r * 0.68, '#8ec4a2', '#536592', '#434c77'),
            rnd() * 0.7,
          );
          for (let n = 0; n < 35; n++)
            dot(
              x + (rnd() - 0.5) * r * 1.7,
              y - (rnd() - 0.35) * r,
              r * rnd() * 0.24,
              r * rnd() * 0.18,
              rnd() < 0.5 ? '#162f572d' : '#b1e9be36',
            );
        }
        let count = mobile ? 23 : 16;
        for (let j = 0; j <= count; j++) {
          let y = H * ((j / count) * 0.81),
            x = ledge(y) - k * rnd() * 48,
            h = hues[(j * 3 + side + layer * 4) % hues.length];
          let r = k * (0.67 + rnd() * 0.61);
          if (j % 3 === 0) fan(x, y + 20, r, pigment(h, 61, 81));
          else if (j % 3 === 1) fingers(x, y + 15, r, h);
          else plates(x, y, r, h);
          if (j % 2 === 0) colony(x - 48 * k, y + 18, r * 0.92, (h + 57) % 360);
          else plates(x - 78 * k, y - 7, r * 0.8, (h + 91) % 360);
        }
        let mist = stops(
          c.createLinearGradient(0, 0, W * 0.48, 0),
          layer
            ? ['#a1e1ce21', '#ace4d431', '#b5edd900']
            : ['#8dcacc4a', '#8fcacb9e', '#a0dbcfba', '#a3e3db00'],
        );
        c.fillStyle = mist;
        c.fillRect(0, 0, W * 0.48, H * 0.72);
        for (let j = 0; j < 80; j++) {
          c.globalAlpha = 1 - j / 80;
          c.fillRect(0, H * 0.72 + (j * H * 0.22) / 80, W * 0.48, (H * 0.22) / 80 + 0.2);
        }
        c.globalAlpha = 1;
      }
      c.restore();
    }
    c.fillStyle = grad(0, H * 0.19, '#fff9c881', '#f9f3c100');
    c.fillRect(0, 0, W, H * 0.19);
    seed = keep;
  }
  function bloom(x, y, r, rgb) {
    dot(x, y, r, r, stops(c.createRadialGradient(x, y, 0, x, y, r), [rgb + '85', rgb + '30', rgb + '00']));
  }
  function moss(x, y, w, h, hue) {
    for (let i = 0; i < 90; i++) {
      let a = rnd() * 2 - 1,
        b = rnd(),
        s = 1 - a * a;
      let l = 34 + b * 31 + rnd() * 12;
      dot(
        x + a * w,
        y - b * h * s,
        2 + rnd() * w * 0.19,
        2 + rnd() * h * 0.34,
        'hsl(' + (hue + rnd() * 24) + ' 36% ' + l + '%)',
        rnd() - 0.5,
      );
    }
    for (let i = 0; i < 48; i++) {
      let a = rnd() * 2 - 1,
        b = rnd();
      dot(x + a * w, y - b * h * (1 - a * a), rnd() * 2, rnd() * 1.5, rnd() < 0.85 ? '#fff9c390' : '#f4b595');
    }
  }
  function home(x, y, k, spire) {
    at(x, y, k, () => {
      let h = spire ? 52 : 29,
        r = spire ? 39 : 31;
      c.scale(r / 36, 1);
      const wall = stops(c.createLinearGradient(-32, 0, 32, 0), [
        '#947571',
        '#ebbb8e',
        '#fff0c8',
        '#fce1ae',
        '#c18c74',
      ]);
      path('M-31 3L-31 -' + h + 'h62V3Q0 12 -31 3', wall, '#775566', 1.25);
      for (let j = 0; j < (spire ? 2 : 1); j++) {
        let v = -h + 12 + j * 20;
        for (let u of [-24, -13, 0, 13, 24]) {
          if (!u && (!spire || j)) continue;
          let p = v + 4 - u * u * 0.009;
          dot(u, p, 4.1, 5.9, '#fff3c2');
          dot(u, p, 3.45, 5.1, '#624d58');
          dot(u, p, 2.35, 4, '#ffdd81');
          bloom(u, p, 9, '#ffbe4d');
        }
      }
      path('M-6 4v-13a6 6 0 0 1 12 0V4', '#77505a', '#ffecb0', 1.2);
      dot(2, -4, 1.2, 1.2, '#ffca71');
      c.translate(0, -h);
      const shell = stops(c.createRadialGradient(13, -30, 2, 6, -19, 46), [
        '#ffe19d',
        '#f4a168',
        '#ce7053',
        '#894e59',
      ]);
      path('M-36 0 A36 38 0 0 1 36 0 Q0 10 -36 0', shell, '#815964', 1.45);
      for (let a of [-29, -15, 0, 15, 29]) {
        path('M0 -38Q' + a + ' -32 ' + a + ' ' + (4 - a * a * 0.003), null, '#ffdda599', 1.2);
      }
      path('M6 -34 Q22 -32 29 -15', null, '#fff3c099', 2.2);
      path('M-36 -1Q0 8 36 -1v4Q0 12 -36 3Z', '#fbc681', '#985958', 1.2);
      dot(0, -38, 4, 2.5, '#ffe1a0');
      if (spire) {
        path('M0 -40v-21', null, '#63545c', 1.6);
        path('M1 -61q14 6 31 0Q17 -48 1 -50', '#ee8256');
      }
    });
  }
  function isle(x, y, k, flip) {
    at(x, y, k, () => {
      if (flip) c.scale(-1, 1);
      path(
        'M-105 0Q-91 24 -52 33L-22 69L-6 53L12 84L35 38Q78 36 99 0Z',
        grad(-6, 75, '#5e8a77', '#456877', '#528385'),
      );
      for (let i = 0; i < 44; i++) {
        let x = rnd() * 170 - 85,
          l = rnd() * 65 * (1 - Math.abs(x) / 90) + 10;
        path('M' + x + ' 0l5 ' + l + ' 9 -' + l, '#31596c42');
        if (i % 3 === 0) {
          let n = l * 1.6 + 24;
          path('M' + x + ' 0q-12 30 1 ' + n, null, '#4f8270', 1.5);
          for (let a = 0; a < 5; a++) dot(x - 5, (a * n) / 6, 2.1, 5, '#7daa74', a % 2 ? 0.65 : -0.65);
          dot(x + 1, n, 2, 3, '#ffdf85');
        }
      }
      for (let j = 0; j < 6; j++) {
        let a = j * 26 - 72,
          r = rnd() * 42 + 24;
        path('M' + a + ' 0v-' + r, null, '#735b56', 4);
        moss(a, -r, 19, 23, 111);
      }
      home(2, -24, flip ? 0.92 : 1.07, true);
      home(-48, -8, flip ? 0.76 : 0.94, false);
      home(51, -8, flip ? 0.96 : 0.78, false);
      if (flip) {
        moss(-57, -42, 26, 24, 336);
        moss(-38, -33, 15, 18, 347);
      }
      for (let j = 0; j < 7; j++) moss(j * 28 - 84, 4 + rnd() * 8, 21, 19, 77 + j * 3);
    });
  }
  for (let i = 0; i < 5; i++) {
    c.globalAlpha = 0.18 + i * 0.022;
    let x = W * (0.04 + 0.235 * i),
      y = H * 0.709;
    at(x, y, mobile ? 0.48 : 0.91, () => {
      dot(0, 0, 130, 27, '#698e92');
      for (let j = -4; j <= 4; j++) {
        let h = rnd() * 45 + 25 + 70 * Math.exp(-j * j * 0.34),
          a = j * 24,
          r = rnd() * 12 + 13;
        c.fillStyle = grad(-h, 7, '#547686', '#669298', '#81b6ac');
        c.fillRect(a - r * 0.7, -h, r * 1.4, h + 2);
        dot(a, -h, r * 0.83, r * 0.86, '#537586');
        dot(a, -h, r * 0.89, 2.2, '#678588');
        for (let l = 0; l < 3; l++) dot(a, -h + 8 + l * 11, 1.8, 3, '#ffeaaa');
      }
    });
  }
  c.globalAlpha = 1;
  let islandScale = mobile ? 0.41 : 1.01;
  isle(W * (mobile ? 0.115 : 0.083), H * (mobile ? 0.51 : 0.65), islandScale, false);
  isle(W * (mobile ? 0.876 : 0.923), H * (mobile ? 0.34 : 0.377), islandScale * 0.92, true);
  let ax = W * (mobile ? 0.115 : 0.083),
    ay = H * (mobile ? 0.51 : 0.65);
  path('M' + ax + ' ' + ay + 'q-' + ax * 0.4 + ' 60 -' + ax + ' 14', null, '#596264', 2);
  for (let i = 0; i < 6; i++) {
    let f = i / 6,
      x = ax * (1 - f),
      y = ay + 120 * f * (1 - f) + 14 * f * f;
    path('M' + x + ' ' + y + 'v10', null, '#5b5e60');
    bloom(x, y + 12, 18, '#ffbd54');
    dot(x, y + 12, 3.2, 4.6, '#fff4b1');
  }

  for (let side of [0, 1]) {
    let sign = side ? -1 : 1,
      k = mobile ? 0.52 : 1;
    for (let j = 0; j < 13; j++)
      rock(side * W + sign * rnd() * 280 * k, H * (0.85 + j * 0.009), k * (40 + rnd() * 110), [
        '#97b79a',
        '#4e7b79',
        '#3c5d67',
      ]);
    for (let j = 0; j < 11; j++) {
      let x = side * W + sign * (70 + rnd() * 100) * k,
        y = H * (0.91 + rnd() * 0.07);
      at(x, y, k * (0.35 + rnd() * 0.66), () => {
        c.rotate(rnd() * 0.92 - 0.46);
        let g = stops(c.createLinearGradient(-11, 0, 11, 0), ['#311847', '#8b6ab5', '#563686', '#271d54']);
        path('M-8 0Q-5 -29 -11 -60L11 -60Q6 -23 9 0Z', g);
        dot(0, -60, 11, 5, '#b39adc');
        dot(0, -60, 8.6, 3.6, '#251936');
      });
    }
    fan(side * W + sign * 170 * k, H * 0.89, k * 1.08, side ? '#cc4562' : '#b064bd');
    fan(side * W + sign * 245 * k, H * 0.94, k * 0.71, side ? '#ff9762' : '#fa5869');
    for (let i = 0; i < 45; i++)
      grass(side * W + sign * rnd() * 132 * k, H * 0.987, k * (60 + rnd() * 210), rnd() * 1.45 - 0.72);
    fan(side * W + sign * 40 * k, H, k * 1.18, side ? '#955dc9' : '#ef5867');
  }
  for (let i = 0; i < 500; i++) dot(rnd() * W, rnd() * H, 0.3 + rnd(), 0.3 + rnd(), '#bffaff4a');
  // Sculpt the foreground into outcrops with overlapping colonies.
  const rim = document.createElement('canvas');
  rim.width = W;
  rim.height = H;
  const water = c;
  c = rim.getContext('2d');
  function colony(x, y, r, hue) {
    at(x, y, r, () => {
      for (let j = 0; j < 52; j++) {
        let u = rnd() * 2 - 1,
          v = Math.sqrt(1 - u * u),
          py = -v * 32 + rnd() * 19;
        let a = 5 + rnd() * 20,
          b = a * (0.13 + rnd() * 0.16),
          px = u * 46;
        dot(px, py + 4, a, b + 2, '#082139aa');
        dot(px, py + 1, a, b + 1, 'hsl(' + hue + ' 39% 45%)', -0.1 * u);
        dot(
          px,
          py,
          a,
          b,
          grad(py - b, py + b, 'hsl(' + hue + ' 46% 64%)', 'hsl(' + hue + ' 72% 83%)'),
          -0.1 * u,
        );
        for (let k = 0; k < 14; k++)
          dot(px + (rnd() * 1.8 - 0.9) * a, py + (rnd() * 1.35 - 0.8) * b, 0.6, 0.5, '#41153155');
      }
    });
  }
  function anemone(x, y, s, hue) {
    at(x, y, s, () => {
      for (let i = 0; i < 160; i++) {
        let z = rnd() * 2 - 1,
          a = z * 37 + 9 * sin(i),
          b = -(1 - z * z) * 24 - 20 * rnd(),
          j = rnd() * 8;
        let d = 'M' + z * 22 + ' 7 q' + j + ' -18 ' + (a - z * 22) + ' ' + b;
        path(d, null, grad(b, 6, 'hsl(' + hue + ' 97% 68%)', 'hsl(' + hue + ' 76% 25%)', '#152441'), 2.6);
        dot(a, b + 7, 1.7, 1.8, 'hsl(' + hue + ' 90% 79%)');
        dot(a - 0.4, b + 6.4, 0.7, 0.7, '#fffa');
      }
    });
  }
  for (let side of [0, 1]) {
    let k = mobile ? 0.47 : 1,
      sg = side ? -1 : 1;
    for (let j = 0; j < 9; j++) {
      let px = W * side + sg * k * (rnd() * 70 + j * 26),
        py = H - (8 - j) * 15 * k;
      rock(px, py + 34, 70 * k, ['#258391', '#4c777b', '#365464']);
      if (j % 2 === 0) colony(px, py - 17 * k, 0.86 * k, [19, 320, 283, 30, 14][j / 2]);
      else anemone(px, py - 8 * k, 0.95 * k, [24, 171, 274, 341][j >> 1]);
    }
    for (let j = 0; j < 18; j++)
      grass(W * side + sg * rnd() * 48, H + 2, k * (66 + 115 * rnd()), rnd() - 0.48);
  }
  let oldSeed = seed;
  for (let j = 0; j < 16; j++) {
    let x = ((j + 0.2) * W) / 15,
      y = H * (1.013 + 0.027 * cos(j * 0.85)),
      k = mobile ? 0.45 : 1;
    if (j % 4 === 0) fan(x, y, 0.83 * k, '#ff907e');
    else if (j % 4 === 1) colony(x, y, k, 318 + j * 4);
    else anemone(x, y, k * 1.2, 164 + j * 17);
  }
  seed = oldSeed;
  c = water;
  const vignette = stops(
    c.createRadialGradient(W / 2, H * 0.35, H * 0.15, W / 2, H * 0.35, Math.hypot(W, H) * 0.59),
    ['#00234000', '#fbde9b11', '#42496a77'],
  );
  c.fillStyle = vignette;
  c.fillRect(0, 0, W, H);
  for (let i = 0; i < W * 25; i++) {
    let x = rnd() * W,
      y = rnd() * H;
    dot(x, y, 0.25 + rnd() * 1.6, 0.35 + rnd() * 0.77, rnd() < 0.5 ? '#fff2bf11' : '#54627f0c', rnd() * 3);
  }
  c = canvas.getContext('2d');
  const labelWidth = mobile ? 120 : 166;
  const labelHeight = mobile ? 25 : 32;
  // A depth sort can change the draw order every frame. Keep each source
  // canvas with its named swimmer, independent of paint order and species.
  function sprite() {
    const surface = document.createElement('canvas');
    surface.width = surface.height = 280;
    return surface.getContext('2d');
  }
  const manta = sprite();
  const tracks = new Map();
  function trackFor(name) {
    let hash = 2166136261;
    for (const ch of name) hash = Math.imul(hash ^ ch.codePointAt(0), 16777619);
    hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
    hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
    const random = () => (hash = (Math.imul(hash, 1664525) + 1013904223) >>> 0) / 4294967296;
    const phase = () => random() * Math.PI * 2;
    return { sprite: sprite(), angle: phase(), dive: phase(), depth: phase(), speed: 0.86 + random() * 0.28 };
  }

  function swim({ name, state, pattern, load }, index, t, elapsed) {
    const track = tracks.get(name);
    const i = pattern === 'Orchestrator' ? 5 : states.indexOf(state);
    const species =
      i === 5 || i === 4
        ? i
        : ({ Builder: 0, Reviewer: 1, Writer: 2, Tester: 3 }[pattern] ?? (i < 0 ? 1 : i));
    const bias = (state === 'working' ? 0.22 : 0) + ((load ?? 50) - 50) * 0.001;
    if (track.bias === undefined || paused) track.bias = bias;
    track.bias += (bias - track.bias) * Math.min(1, elapsed);
    const wave = 0.5 + 0.5 * sin(track.depth + t * 0.178 * track.speed);
    const z = 0.055 + 0.94 * wave + track.bias * (1 - wave);
    const pace = state === 'working' ? 0.235 : 0.2;
    const rate = pace * track.speed * (0.58 + 0.84 * z);
    track.angle += elapsed * rate;
    const p = track.angle;
    const s = mobile ? 0.34 + 0.95 * z : 0.43 + 1.58 * z;
    const radius = W / 2 - (mobile ? 47 : 90);
    const x = W / 2 + radius * sin(p);
    const vx = radius * cos(p) * rate;
    const cx = Math.max(labelWidth / 2 + 4, Math.min(W - labelWidth / 2 - 4, x));
    const cy = H * 0.535 + H * 0.41 * sin(track.dive + t * 0.15 * track.speed);
    const offset = (i === 5 ? 43 : 30) * s + labelHeight / 2;
    return { x, vx, cx, cy, offset, track, s, p, species, index, z };
  }

  // Shoalmates steer above or below one another before their chips meet.
  // Preserve their passing order until there is room to cross horizontally.
  function separate(roster, elapsed) {
    const bottom = H - labelHeight / 2 - 5;
    for (const a of roster) {
      const previous = a.track.cy ?? a.cy;
      a.cy =
        previous +
        Math.max(-125 * elapsed, Math.min(125 * elapsed, (a.cy - previous) * Math.min(1, elapsed * 3)));
    }
    for (const a of roster) a.cy = Math.max(a.cy, a.offset + 30 * a.s);
    const lanes = [...roster].sort((a, b) => (a.track.cy ?? a.cy) - (b.track.cy ?? b.cy));
    const pairs = [];
    for (let i = 0; i < lanes.length; i++) {
      const a = lanes[i];
      for (const b of lanes.slice(i + 1)) {
        // When two swimmers approach head-on, leave enough time for their
        // vertical steering to clear the other label before their paths meet.
        const closing = (a.vx - b.vx) * Math.sign(b.x - a.x);
        const lead = Math.max(0, closing * 0.45 - 36);
        const dx = Math.abs(a.cx - b.cx) - lead;
        const span = (a.track.width + b.track.width) / 2;
        const room = Math.min(1, Math.max(0, (span + (mobile ? 29 : 100) - dx) / (mobile ? 25 : 96)));
        if (!room) continue;
        // The lower body sits above its own label. Reserve its full height
        // under the upper label, easing out as the two pass side by side.
        const edge = Math.abs(a.cx - b.x) - a.track.width / 2 - lead;
        const extent = Math.min(1, Math.max(0, 1 - edge / (44 * b.s + 12)));
        const head = (b.species === 5 ? 46 : 26) * b.s;
        const clearance = b.offset + head + labelHeight / 2 + 3;
        const gap = Math.max(room * (labelHeight + 5), room * extent * clearance);
        pairs.push({ a, b, gap });
      }
    }
    function resolve(bodies) {
      for (let pass = 0; pass < 24; pass++) {
        let worst = 0;
        for (const { a, b, gap } of pairs) {
          const overlap = (bodies ? gap : Math.min(gap, labelHeight + 4)) - (b.cy - a.cy);
          if (overlap <= 0) continue;
          worst = Math.max(worst, overlap);
          const lift = Math.min(a.cy - a.offset - 30 * a.s, Math.max(overlap / 2, overlap - (bottom - b.cy)));
          a.cy -= lift;
          b.cy = Math.min(bottom, b.cy + overlap - lift);
        }
        if (worst < 0.2) break;
      }
    }
    resolve(true);
    // Limit a chain of avoidance moves to swimming speed. In crowded
    // groups enforce chip separation even when bodies have to pass closer.
    for (const a of roster) {
      const last = a.track.cy ?? a.cy;
      const step = elapsed * (mobile ? 160 : 240);
      a.cy = Math.max(last - step, Math.min(last + step, a.cy));
    }
    resolve(false);
    for (const a of roster) {
      a.track.cy = a.cy;
      a.y = a.cy - a.offset;
    }
  }
  function underwater(tint, z) {
    tint.globalCompositeOperation = 'source-atop';
    tint.fillStyle = '#5abdeaff';
    tint.globalAlpha = 0.54 * (1 - z);
    tint.fillRect(0, 0, 280, 280);
    tint.globalCompositeOperation = 'source-over';
    tint.globalAlpha = 1;
    return tint.canvas;
  }
  let hover = 0,
    tilt = 0,
    chosen = -1,
    focus = -1,
    lastT = 0,
    targets = [],
    mx = 0,
    my = 0,
    ripple = -10;
  canvas.style.cursor = 'crosshair';
  const pos = (e) => {
    let r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) * W) / r.width, ((e.clientY - r.top) * H) / r.height];
  };
  function hit(x, y) {
    if (chosen >= 0) return -1;
    // Labels are on top. Overlapping bodies are picked nearest first.
    for (const a of targets)
      if (Math.abs(a.cx - x) <= a.w / 2 && Math.abs(a.cy - y) <= labelHeight / 2) return a.index;
    for (let j = targets.length - 1; j >= 0; j--) {
      const a = targets[j];
      if (Math.hypot((a.x - x) / 55, (a.y - y) / 34) < a.s) return a.index;
    }
    return -1;
  }
  canvas.onpointermove = (e) => {
    const [x, y] = pos(e);
    hover = x / W - 0.5;
    const pick = hit(x, y);
    canvas.title = pick < 0 ? '' : team[pick].name + ' · ' + team[pick].state;
    canvas.style.cursor = pick >= 0 || chosen >= 0 ? 'pointer' : 'crosshair';
  };
  canvas.onpointerleave = () => {
    hover = 0;
    canvas.title = '';
  };
  canvas.onclick = (e) => {
    const [x, y] = pos(e),
      pick = hit(x, y);
    if (chosen < 0 && pick < 0) focus = -1;
    chosen = chosen >= 0 ? -1 : pick;
    mx = x;
    my = y;
    ripple = lastT;
    if (chosen >= 0) select(team[chosen].id);
    if (paused) draw(lastT);
  };
  const swarm = Array.from({ length: 68 }, (_, i) => [
    rnd() * 2 - 1,
    rnd() * 2 - 1,
    4 + 9 * rnd(),
    rnd() * 6.28,
  ]);
  const dust = Array.from({ length: 148 }, () => [rnd() * W, rnd() * H, rnd() * 1.8 + 0.3]);
  function draw(t) {
    const elapsed = Math.min(2, Math.max(0, t - lastT));
    lastT = t;
    tilt = paused ? 0 : tilt * 0.93 + hover * 0.07;
    const dt = t - ripple;

    const font = Math.max(mobile ? 12 : 15, Math.min(22, Math.ceil((11.5 * W) / (canvas.clientWidth || W))));
    c.font = '600 ' + font + 'px system-ui';
    for (const { name, state } of team) {
      const caption = name + '  ' + (labelsByState[states.indexOf(state)] || state);
      const width = c.measureText(caption).width + 18;
      tracks.get(name).width = Math.min(labelWidth, Math.max(96, width));
    }
    // Resolve crossings at the animation cadence, including after a delayed paint.
    const steps = Math.max(1, Math.ceil(elapsed / 0.05));
    const step = elapsed / steps;
    let roster;
    for (let n = 1; n <= steps; n++) {
      const time = t - (steps - n) * step;
      roster = team.map((member, index) => swim(member, index, time, step));
      separate(roster, step);
    }
    if (chosen >= 0) focus = chosen;
    let amt = paused ? 1 : Math.min(1, dt * 1.4);
    amt = amt * amt * (3 - 2 * amt);
    let zoom = 1 + (chosen >= 0 ? amt : dt < 0.72 && focus >= 0 ? 1 - amt : 0) * (mobile ? 0.82 : 1.6);
    const { x: tx, y: ty } = roster[focus] || { x: W / 2, y: H / 2 };
    let final = mobile ? 1.82 : 2.6;
    let ox = (Math.max(W - W * final, Math.min(0, W * 0.5 - tx * final)) * (zoom - 1)) / (final - 1),
      oy = (Math.max(H - H * final, Math.min(0, H * 0.41 - ty * final)) * (zoom - 1)) / (final - 1);
    c.save();
    c.translate(ox, oy);
    c.scale(zoom, zoom);
    let parallax = tilt + 0.24 * sin(t * 0.31);
    c.drawImage(background, -6 + parallax * 6, -4, W + 12, H + 8);
    c.drawImage(middle, -12 - parallax * 13, -6 + 3 * sin(t * 0.28), W + 24, H + 12);
    c.drawImage(near, -19 - parallax * 24, -8 + 5 * sin(t * 0.28), W + 38, H + 16);
    // A manta banks across the back of the tank.
    let glide = t * 0.133 + 0.02;
    renderFish(manta, 6, t * 1.83, 1.24 + 0.31 * sin(glide * 2), 0.1 * sin(t * 0.4));
    let span = mobile ? 185 : 407;
    let rx = W * 0.54 + sin(glide) * W * 0.61,
      ry = H * 0.175 + sin(glide * 2 + 0.9) * H * 0.058;
    c.globalAlpha = 0.66;
    c.drawImage(manta.canvas, rx - span / 2, ry - span / 2, span, span);
    c.globalAlpha = 1;
    // A common goal and a local avoidance vector hold the shoal together.
    for (let [a, b, size, phase] of swarm) {
      let g = t * 0.25 + 1.44 + a * 0.25;
      let x = W * (0.5 + 0.56 * cos(g)) + a * 66 + tilt * 21,
        y = H * (0.425 + 0.096 * sin(g * 2) + 0.031 * a) + b * 37 * (1 - a * a) + sin(t * 2 + phase) * 4;
      let d = Math.hypot(x - mx, y - my),
        jolt = Math.exp(-d / 92 - 2 * dt) * Math.min(1, dt * 8);
      x += (x - mx) * jolt * 2;
      y += (y - my) * jolt * 2;
      at(x, y, size / 23, () => {
        c.scale(-Math.tanh(5 * sin(g)), 1);
        c.rotate(0.17 * cos(2 * g));
        path(
          'M21 0 Q14 -8 -10 -1 L-19 -6 L-16 0 L-19 6 L-10 1 Q14 7 21 0',
          grad(-5, 5, '#113856ca', '#9be1e4ba', '#0b3f62c2'),
        );
      });
    }
    for (let [x, y, r] of dust) {
      let q = (x + sin(y + t * 0.45) * 6 + W + t * r * 1.3) % W;
      dot(q, (y + H - ((t * r * 0.9) % H)) % H, r, r, '#b9ffff53');
    }
    for (let i = 0; i < 49; i++) {
      let x = W * (i % 2 ? 0.14 : 0.86) + sin(i * 77) * 27 + sin(t + i) * 6,
        y = H - ((t * (16 + (i % 16)) + i * 129) % H),
        r = 0.65 + (i % 4);
      dot(x, y, r, r, '#cdffff88');
      dot(x, y, r * 0.83, r * 0.85, '#08648fbb');
      dot(x - r * 0.3, y - r * 0.44, r * 0.3, r * 0.22, '#fff');
    }
    for (let i = 0; i < 14; i++) grass(i % 2 ? W - i * 4 : i * 5, H, 80 + i * 5, 0.3 * sin(i + t * 0.75));
    for (let j = 0; j < 3; j++) {
      let a = t * 0.34 + j * 2.2;
      let x = W * [0.43, 0.7, 0.21][j] + sin(a) * W * 0.039,
        y = H * [0.28, 0.62, 0.45][j] + cos(a) * 25;
      if (mobile) {
        x = W * [0.12, 0.86, 0.53][j] + sin(a) * 9;
        y = H * [0.12, 0.57, 0.28][j] + cos(a) * 10;
      }
      at(x, y, (mobile ? 0.49 : 0.84) * [1, 0.76, 0.6][j], () => {
        bloom(0, 0, 50, '#ffe4ab');
        for (let n = -3; n <= 3; n++) {
          let amp = sin(t * 1.2 + n) * 9;
          path(
            'M' + n * 4 + ' 3q' + amp + ' 8 0 16t' + -amp + ' ' + (16 + cos(n) * 7),
            null,
            '#fff4d8ab',
            1.7,
          );
        }
        c.scale(1 + 0.09 * sin(4 * a), 1 - 0.12 * sin(4 * a));
        path(
          'M-18 3 C-18 -24 18 -24 18 3 Q13 8 9 3 Q3 9 0 3 Q-5 9 -9 3 Q-13 8 -18 3',
          grad(-17, 5, '#fffde9', '#ffdeb8cc', '#ffb79db5'),
          '#fffce0',
          1.6,
        );
        path('M-12 -5 Q-9 -13 -2 -13', null, '#fff', 2);
        for (let s of [-1, 1]) dot(s * 4, -3, 1.35, 2, '#785969');
      });
    }
    for (let i = 0; i < 29; i++) {
      let x = W * (0.5 + 0.49 * sin(i * 742)) + sin(t * 0.3 + i) * 13,
        y = (H * 8 + i * 73 - ((t * 8) % H)) % H;
      let r = 1.2 + sin(t * 1.34 + i * 46);
      at(x, y, r, () => {
        path('M0 -3Q.25 0 2 0Q.25 0 0 3Q-.25 0 -2 0Q-.25 0 0 -3', '#fff6cc');
      });
    }

    const labels = [];
    let paintedRim = false;
    function paintRim() {
      c.save();
      c.globalAlpha = 0.74;
      c.drawImage(rim, -33 - parallax * 42, -12 + 9 * sin(t * 0.28), W + 66, H + 24);
      c.restore();
      paintedRim = true;
    }
    // Selection and camera use team indices. Only the painting order changes.
    targets = [];
    for (const { x, y, cx, cy, s, p, species, index, z, track } of roster.sort((a, b) => a.z - b.z)) {
      if (!paintedRim && z >= 0.5) paintRim();
      const floor = H * (0.75 + 0.23 * z);
      c.save();
      c.translate(x + 20, floor);
      c.scale(1, 0.18);
      lightShadow(0, 0, s * 81, 0.09 + 0.15 * z);
      c.restore();
      // Rotate the mesh continuously through a head-on pose at the glass.
      // Ease into the shared side views without ever mirroring the canvas.
      const heading = Math.max(-1, Math.min(1, cos(p) / 0.36));
      const yaw = Math.PI / 2 - (Math.PI / 2 - 0.14) * heading * (1.5 - 0.5 * heading * heading);
      renderFish(track.sprite, species, t * [5.4, 3, 3.5, 3, 0.7, 1.6][species], species === 5 ? 0 : yaw, 0);
      c.save();
      c.translate(x, y + 9 * s);
      c.scale(1, 0.64);
      lightShadow(0, 0, 77 * s, 0.18 + 0.24 * z);
      c.restore();
      c.save();
      c.globalAlpha = 0.68 + 0.32 * z;
      c.translate(x, y);
      c.rotate(-0.12 * cos(1.7 * p));
      c.translate(-x, -y);
      c.drawImage(underwater(track.sprite, z), x - 69 * s, y - 69 * s, 138 * s, 138 * s);
      c.restore();

      const target = { x, y, s, index, cx, cy };
      targets.push(target);
      if (chosen >= 0) continue;
      if (Math.abs(cx - x) > 10) {
        c.beginPath();
        c.moveTo(x, y + 16 * s);
        c.lineTo(cx, cy);
        c.strokeStyle = '#ffffff88';
        c.lineWidth = 1.5;
        c.stroke();
      }
      labels.push(() => {
        const { name, state } = team[index],
          status = states.indexOf(state);
        const color = colors[status] || colors[1];
        const suffix = '  ' + (labelsByState[status] || state);
        c.font = '600 ' + font + 'px system-ui';
        c.textAlign = 'center';
        const chars = Array.from(name);
        let short = chars.slice(0, 44);
        const caption = () => short.join('') + (short.length < chars.length ? '…' : '') + suffix;
        while (short.length > 1 && c.measureText(caption()).width + 18 > labelWidth) short.pop();
        const label = caption();
        const w = (target.w = Math.min(labelWidth, c.measureText(label).width + 18));
        c.beginPath();
        c.roundRect(cx - w / 2, cy - labelHeight / 2, w, labelHeight, labelHeight / 2);
        c.fillStyle = '#294957ea';
        c.fill();
        c.strokeStyle = status === 0 || status === 2 || status === 3 ? color : '#ffffff33';
        c.lineWidth = status === 0 ? 2 : 1;
        c.stroke();
        c.fillStyle = color;
        c.fillText(label, cx, cy + font * 0.34, w - 14);
      });
    }
    if (!paintedRim) paintRim();
    c.restore();
    if (dt < 1 && chosen < 0 && !paused) {
      c.beginPath();
      c.arc(mx, my, 8 + dt * 64, 0, 6.29);
      c.strokeStyle = 'rgba(201,255,255,' + (1 - dt) + ')';
      c.stroke();
    }
    if (dusk) {
      c.globalCompositeOperation = 'multiply';
      c.fillStyle = '#ac9cca';
      c.fillRect(0, 0, W, H);
      c.globalCompositeOperation = 'screen';
      light(W * 0.38, -20, H * 0.48, '#b27ed6b5');
      for (let [x, y, r] of dust) {
        let px = x + sin(t * 0.37 + y) * 11,
          py = y + cos(t * 0.73 + x) * 5;
        c.globalAlpha = 0.54 + 0.44 * sin(t * 1.5 + x);
        light(px, py, r * 7, '#fce1ab6e');
        dot(px, py, r, r, '#fff0bd');
      }
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
    }
    c.save();
    c.translate(ox, oy);
    c.scale(zoom, zoom);
    labels.forEach((fn) => fn());
    c.restore();
    if (chosen >= 0) {
      let { name, role, state, load } = team[chosen];
      c.fillStyle = grad(H - 106, H, '#00142600', '#001426c9', '#001426fa');
      c.fillRect(0, H - 96, W, 96);
      c.fillStyle = '#fff';
      c.textAlign = 'left';
      c.font = '600 ' + (mobile ? 18 : 26) + 'px system-ui';
      c.fillText(name + '  /  ' + role + '  ·  ' + state, 20, H - 44, W - 40);
      c.font = (mobile ? 15 : 19) + 'px system-ui';
      c.fillStyle = '#acfff1';
      c.fillText(
        (load == null ? 'Context unknown' : load + '% context') + '   ·   Tap to return',
        20,
        H - 19,
        W - 40,
      );
    }
  }
  return {
    render(time, still, night) {
      paused = still;
      dusk = night;
      draw(time);
    },
    setTeam(next) {
      if (team.length !== next.length || team.some((member, i) => member.name !== next[i].name)) {
        chosen = focus = -1;
        const names = new Set(next.map((m) => m.name));
        for (const name of tracks.keys()) if (!names.has(name)) tracks.delete(name);
        for (const name of names) if (!tracks.has(name)) tracks.set(name, trackFor(name));
        targets = [];
        ripple = -10;
      }
      team = next;
    },
    follow(id) {
      chosen = team.findIndex((m) => m.id === id);
      focus = chosen;
      ripple = lastT;
    },
  };
}
