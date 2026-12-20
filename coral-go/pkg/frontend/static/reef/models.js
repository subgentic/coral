// PC Aquarium swim phase and fin lag adapted for 3D meshes. See licenses/pc-aquarium-MIT.txt
function aquariumModels() {
  const { sin, cos, abs, sqrt, pow, PI, max, min } = Math;
  const size = 280,
    target = document.createElement('canvas');
  target.width = target.height = size;
  const ctx = target.getContext('2d'),
    img = ctx.createImageData(size, size),
    pixels = new Uint32Array(img.data.buffer),
    zbuffer = new Float32Array(size * size);
  const models = [];
  for (let i = 0; i < 7; i++) {
    const vertices = [],
      faces = [];
    function grid(m, n, point, paint, part = 0) {
      let start = vertices.length;
      for (let j = 0; j <= n; j++)
        for (let k = 0; k <= m; k++) {
          let u = k / m,
            v = j / n,
            p = point(u, v),
            a = point(u + 0.0001, v),
            b = point(u, v + 0.0001);
          for (let e = 0; e < 3; e++) {
            a[e] -= p[e];
            b[e] -= p[e];
          }
          let x = a[1] * b[2] - a[2] * b[1],
            y = a[2] * b[0] - a[0] * b[2],
            z = a[0] * b[1] - a[1] * b[0],
            d = Math.hypot(x, y, z) || 1;
          const color = typeof paint === 'function' ? paint(...p, u, v) : paint;
          vertices.push([...p, x / d, y / d, z / d, color >> 16, (color >> 8) & 255, color & 255, part]);
          if (k && j) {
            let h = start + j * (m + 1) + k;
            faces.push(h - m - 2, h - 1, h, h, h - m - 1, h - m - 2);
          }
        }
    }
    function ball(x, y, z, w, h, d, col, part = 0) {
      grid(
        18,
        10,
        (u, v) => [
          x + w * cos(2 * PI * u) * sin(PI * v),
          y + h * cos(PI * v),
          z + d * sin(2 * PI * u) * sin(PI * v),
        ],
        col,
        part,
      );
    }
    let main = [0xf99351, 0x5689bd, 0xffd369, 0xe77c72, 0x90a99f, 0xe48679][i],
      black = 0x393b53,
      cream = 0xfff9e1;
    if (i === 6) {
      // PC Aquarium meshgen.rs manta_surface, sampled with denser leading edges.
      for (const side of [-1, 1])
        for (const top of [true, false]) {
          grid(
            38,
            20,
            (u, v) => {
              const t = u ** 1.5,
                c = v * 0.4 + v * v * (3 - 2 * v) * 0.6,
                lobe = 0.15 * Math.exp(-(((t - 0.105) / 0.034) ** 2));
              const le = 0.42 - 0.05 * t - 0.55 * t ** 2.2 + lobe,
                te = -0.5 + 0.38 * t ** 1.3 - 0.06 * t;
              const thick = 0.085 * (1 - t) ** 1.4 + 0.004 * (1 - t) + 0.0015,
                foil = min(1, 2.75 * sqrt(c) * (1 - c) ** 1.3);
              const head = Math.exp(-((t / 0.16) ** 2) - ((c - 0.3) / 0.3) ** 2) * 0.03;
              let y = top ? thick * foil * 0.62 + head : -thick * foil * 0.38 - head * 0.4;
              return [42 * (le * (1 - c) + te * c), 42 * (y + 0.03 * t * t), 42 * 1.12 * t * side];
            },
            (x, y, z, u, v) =>
              top
                ? abs(z) > 6 && abs(z) < 14 && x > 4 && x < 14
                  ? 0xa6dece
                  : 0x4b617b
                : v > 0.8 || u > 0.92
                  ? 0x264058
                  : 0xbfe5eb,
            11,
          );
        }
      grid(
        20,
        6,
        (u, v) => [-18 - u * 46, 0.56 * (1 - u) * sin(6.28 * v), 0.56 * (1 - u) * cos(6.28 * v)],
        0x102c41,
        12,
      );
      for (let j of [-1, 1]) ball(15, 1, 7 * j, 0.9, 0.9, 1, black, 11);
    } else if (i === 5) {
      for (let j = 0; j < 8; j++) {
        let angle = (j * PI) / 4 + 0.2;
        function spine(u) {
          let r = 12 + u * 45,
            theta = angle + 0.24 * sin(u * 6 + j);
          return [cos(theta) * r, -6 - u * 30 - 10 * sin(8 * u + j) + 10 * u ** 8, sin(theta) * r];
        }
        grid(
          34,
          10,
          (u, v) => {
            let [x, y, z] = spine(u),
              r = 7 * (1 - u) + 0.6;
            return [
              x + r * sin(angle) * cos(6.28 * v),
              y + r * sin(6.28 * v),
              z - r * cos(angle) * cos(6.28 * v),
            ];
          },
          (x, y, z, u, v) => (v > 0.58 && v < 0.92 ? 0xffaf82 : main),
          3 + j,
        );
      }
      ball(-4, 17, -4, 24, 29, 23, main);
      ball(0, 2, 0, 21, 19, 19, main);
      for (let j of [-1, 1]) {
        ball(j * 15, 6, 11, 7, 7, 7, main);
        ball(j * 16, 7, 15, 5, 5, 5, 0xffcc60);
        ball(j * 16, 7, 19, 4, 1.9, 2, black);
      }
    } else {
      let h = [20, 22, 26, 16, 18][i],
        width = [11, 9, 8, 9, 10][i];
      function profile(u) {
        return pow(max(0, sin(u * PI)), 0.64) * (0.55 + 0.84 * u) + 0.145 * (1 - u) ** 6;
      }
      function skin(x, y, z, u, v) {
        if (i === 0) {
          let m = min(
            abs(x + 29 + y * 0.19) - 2,
            abs(x + 1 + 3 * cos(y * 0.21)) - (4 + 2 * cos(y * 0.26)),
            abs(x - 23 - 0.16 * y) - 4,
          );
          let q = min(1, max(0, abs(m - 1.15) - 0.23)),
            color = m < 1.15 ? cream : main;
          return (
            (((color >> 16) * q + 60 * (1 - q)) << 16) |
            ((((color >> 8) & 255) * q + 62 * (1 - q)) << 8) |
            (((color & 255) * q + 76 * (1 - q)) | 0)
          );
        }
        if (i === 1)
          return (y > 5 + 0.19 * x && y < 15 - 0.18 * x) ||
            (x < 9 &&
              (x + 12) ** 2 / 360 + (y + 2) ** 2 / 72 < 1 &&
              (x + 7) ** 2 / 166 + (y + 2) ** 2 / 30 > 1) ||
            (x < -23 && y < 6 && y > -10)
            ? black
            : main;
        if (i === 2) return abs(y - 1) < 0.8 && x < 16 ? 0xffef93 : main;
        if (i === 3) return sin(x * 0.42 + abs(y) * 0.21) > 0.54 ? 0xffce8a : main;
        return sin(x * 0.28 + 0.12 * y) > 0.56 ? 0x273946 : main;
      }
      grid(
        i === 0 ? 144 : 96,
        46,
        (u, v) => [
          -38 + 84 * u,
          h * profile(u) * cos(6.283 * v) + 1.4 * sin(u * PI),
          width * profile(u) * sin(6.283 * v),
        ],
        skin,
      );
      for (let side of [-1, 1]) {
        grid(
          42,
          10,
          (u, v) => {
            let a = 0.03 + 0.77 * u;
            return [
              -38 + 84 * a - v * (9 - 6 * u),
              side * (h * profile(a) * (0.73 + 0.24 * v) + v * (i === 2 ? 9 : 5) * sin(PI * u) ** 0.5) +
                1.4 * sin(a * PI),
              0.8 * sin(PI * v),
            ];
          },
          (x, y, z, u, v) => (i === 0 && v > 0.81 ? black : i === 1 ? 0x495888 : main),
          1,
        );
        grid(
          30,
          12,
          (u, v) => [-32 - v * (21 + 5 * (2 * u - 1) ** 2), (u - 0.5) * (6 + 30 * v), side * 0.35],
          (x, y, z, u, v) => (i === 1 ? 0xffdb85 : i === 0 && v > 0.77 && v < 0.96 ? black : main),
          1,
        );
        grid(
          18,
          12,
          (u, v) => [15 - 22 * u, -1 - 9 * u + (v - 0.5) * 14 * sin(PI * u) ** 0.6, side * (width + u * 11)],
          (x, y, z, u, v) => (i === 1 ? 0xffdb86 : i === 0 && u > 0.8 ? black : main),
          2,
        );
        let ex = 32,
          ey = h * 0.26,
          ez = side * width * 0.68;
        ball(ex, ey, ez, 4, 4, 2.4, i === 4 ? main : 0xffac44);
        ball(ex + 0.5, ey, ez + side * 1.65, 2.9, i === 4 ? 0.42 : 2.9, 1.6, black);
        if (i !== 4) ball(ex + 1.4, ey + 1, ez + side * 3, 0.82, 0.82, 0.7, cream);
      }
      ball(44, -1, 0, 2, 0.65, 3, 0x612d24);
    }
    models.push([vertices, faces, new Float32Array(vertices.length * 6)]);
  }
  return (i, t, yaw, pitch) => {
    let [vertices, faces, out] = models[i],
      cs = cos(yaw),
      sn = sin(yaw),
      cp = cos(pitch),
      sp = sin(pitch);
    pixels.fill(0);
    zbuffer.fill(-999);
    for (let j = 0; j < vertices.length; j++) {
      let pt = vertices[j],
        x = pt[0],
        y = pt[1],
        z = pt[2],
        a = pt[3],
        b = pt[4],
        d = pt[5],
        r = pt[6],
        g = pt[7],
        l = pt[8],
        k = pt[9];
      if (i < 5) {
        let flex = max(0, (21 - x) / 80),
          phase = t - flex * 4.8;
        z += flex ** 2 * 14 * sin(phase);
        a += d * 0.35 * flex * cos(phase);
        if (k === 2) z += Math.sign(z) * 5 * flex * sin(t * 0.7 - 1.4 * flex);
      } else if (i === 6) {
        let u = abs(z) / 47;
        if (k === 12) z += 4 * sin(t + 0.11 * x);
        else {
          let wave = t - 2.7 * u + x * 0.023;
          y += u ** 1.55 * 19 * sin(wave);
          d += b * Math.sign(z) * u * 0.62 * cos(wave);
          let bank = -0.57 + 0.31 * sin(t * 0.36);
          let Y = y * cos(bank) - z * sin(bank);
          z = y * sin(bank) + z * cos(bank);
          y = Y;
          let B = b * cos(bank) - d * sin(bank);
          d = b * sin(bank) + d * cos(bank);
          b = B;
        }
      } else if (k >= 3) y += sin(k + t + x * 0.05) * Math.hypot(x, z) * 0.098;
      let X = x * cs - z * sn,
        Z = x * sn + z * cs,
        s = 2.03 / (1 - Z / 400),
        o = j * 6;
      out[o] = 140 + s * (X * cp - y * sp);
      out[o + 1] = 140 - s * (y * cp + X * sp);
      out[o + 2] = Z;
      let nx = a * cs - d * sn,
        nz = a * sn + d * cs;
      if (nz < 0) {
        nx = -nx;
        b = -b;
        nz = -nz;
      }
      let diffuse = max(0, b * 0.81 + nz * 0.53 - nx * 0.25),
        shine = pow(max(0, min(1, nz * 0.878 + b * 0.45 - nx * 0.15)), 22);
      let caustic = pow(0.5 + 0.5 * cos(0.22 * x + 0.22 * y + 0.8 * sin(z * 0.39 + t * 0.29) + t * 0.62), 9);
      let lit = 0.55 + 0.51 * diffuse + 0.085 * caustic,
        glint = shine * 37 + caustic * 16 + 12 * (1 - nz);
      if (k === 0 && i < 5) lit += 0.035 * cos(x * 3.2 + sin(3 * y));
      if (k === 1 || k === 2) lit += sin(k === 1 ? y * 1.6 : x * 2) * 0.089;
      out[o + 3] = min(255, r * lit + glint + 13);
      out[o + 4] = min(255, g * lit + glint + 9);
      out[o + 5] = min(255, l * lit + glint + 16);
    }
    for (let f = 0; f < faces.length; f += 3) {
      let a = faces[f] * 6,
        b = faces[f + 1] * 6,
        d = faces[f + 2] * 6,
        x = out[a],
        y = out[a + 1],
        X = out[b],
        Y = out[b + 1],
        u = out[d],
        v = out[d + 1];
      let det = (X - x) * (v - y) - (u - x) * (Y - y);
      if (abs(det) < 0.001) continue;
      let x0 = max(0, Math.ceil(min(x, X, u))),
        x1 = min(size - 1, max(x, X, u)),
        y0 = max(0, Math.ceil(min(y, Y, v))),
        y1 = min(size - 1, max(y, Y, v));
      for (let j = y0; j <= y1; j++)
        for (let k = x0; k <= x1; k++) {
          let m = ((k - x) * (v - y) - (j - y) * (u - x)) / det,
            n = ((j - y) * (X - x) - (k - x) * (Y - y)) / det,
            h = 1 - m - n;
          if (m < -0.0001 || n < -0.0001 || h < -0.0001) continue;
          let z = h * out[a + 2] + m * out[b + 2] + n * out[d + 2],
            idx = j * size + k;
          if (z < zbuffer[idx]) continue;
          zbuffer[idx] = z;
          pixels[idx] =
            0xff000000 |
            ((h * out[a + 5] + m * out[b + 5] + n * out[d + 5]) << 16) |
            ((h * out[a + 4] + m * out[b + 4] + n * out[d + 4]) << 8) |
            (h * out[a + 3] + m * out[b + 3] + n * out[d + 3]);
        }
    }
    ctx.putImageData(img, 0, 0);
    return target;
  };
}
const model = aquariumModels(),
  frames = [];
export function renderFish(i, t, yaw, pitch) {
  // Keep the two broadside poses cached independently as the shoal passes.
  const slot = 2 * i + (yaw > Math.PI / 2 ? 1 : 0);
  let frame = frames[slot];
  if (!frame) {
    let cv = document.createElement('canvas');
    cv.width = cv.height = 280;
    frame = frames[slot] = { cv, ctx: cv.getContext('2d') };
  }
  if (frame.t !== t || frame.yaw !== yaw || frame.pitch !== pitch) {
    frame.ctx.clearRect(0, 0, 280, 280);
    frame.ctx.drawImage(model(i, t, yaw, pitch), 0, 0);
    frame.t = t;
    frame.yaw = yaw;
    frame.pitch = pitch;
  }
  return frame.cv;
}
// Adapted from PC Aquarium, see licenses/pc-aquarium-MIT.txt
