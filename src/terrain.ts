import {
  coordinates,
  craterProfile,
  impactOf,
  position,
  type RecordEntry,
} from './domain.mjs';
export type Terrain = {
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
  heights: Float32Array;
  canvas: HTMLCanvasElement;
};
const W = 1024,
  H = 512;
// 단위 구면 좌표를 픽셀 인덱스로 바꾼다. 경도는 날짜변경선에서 순환하고 위도는 극점에서 제한한다.
export function sampleTerrain(t: Terrain, x: number, y: number, z: number) {
  const u = (((Math.atan2(-z, x) / (Math.PI * 2) + 0.5) % 1) + 1) % 1,
    v = 0.5 - Math.asin(Math.max(-1, Math.min(1, y))) / Math.PI;
  return (
    Math.min(H - 1, Math.max(0, Math.floor(v * H))) * W +
    Math.min(W - 1, Math.floor(u * W))
  );
}
export async function loadTerrainAssets() {
  const load = (src: string) =>
    new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = src;
    });
  return Promise.all([
    load('/assets/earth-casual.png'),
    load('/assets/land-mask.png'),
  ]);
}
// 표시용 지도와 초기 육지 높이를 만든 뒤 저장된 투하 기록으로 표면을 복원한다.
export function buildTerrain(
  assets: HTMLImageElement[] | null,
  records: RecordEntry[],
): Terrain {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;
  if (assets) {
    ctx.drawImage(assets[1], 0, 0, W, H);
  }
  const mask = assets ? ctx.getImageData(0, 0, W, H).data : null;
  if (assets) ctx.drawImage(assets[0], 0, 0, W, H);
  const data = ctx.getImageData(0, 0, W, H),
    pixels = data.data,
    heights = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const latitude = Math.PI * (0.5 - (y + 0.5) / H);
    const ny = Math.sin(latitude);
    const radius = Math.cos(latitude);
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      const pixel = i * 4;
      if (mask) {
        heights[i] = mask[pixel] > 127 ? 0.014 : 0;
        continue;
      }
      const angle = (x / W - 0.5) * 2 * Math.PI;
      const nx = radius * Math.cos(angle);
      const nz = radius * Math.sin(angle);
      const shape =
        Math.sin(nx * 7 + ny * 5) * Math.cos(nz * 6 - ny * 4) +
        0.4 * Math.sin(nz * 13 + nx * 9) * Math.cos(ny * 12);
      const grain = Math.sin(nx * 181 + ny * 179) * Math.cos(nz * 173 - ny * 157);
      const shade = 114 + 36 * shape + 17 * grain;
      heights[i] = 0.037 * shape;
      pixels[pixel] = shade * 1.12;
      pixels[pixel + 1] = shade * 0.96;
      pixels[pixel + 2] = shade * 0.82;
      pixels[pixel + 3] = 255;
    }
  }
  // 기록은 최신순으로 전달되므로 오래된 것부터 적용해 최근 투하의 표면색이 위에 오도록 한다.
  const impacts = [...records].reverse().flatMap((record) => {
    if (
      record.item !== 6 ||
      record.lat === undefined ||
      record.lon === undefined
    )
      return [record];
    const lat = (record.lat * Math.PI) / 180;
    const lon = (record.lon * Math.PI) / 180;
    const center = position(record.lat, record.lon);
    const east = [-Math.sin(lon), 0, -Math.cos(lon)];
    const north = [
      -Math.sin(lat) * Math.cos(lon),
      Math.cos(lat),
      Math.sin(lat) * Math.sin(lon),
    ];
    return Array.from({ length: 3 }, (_, i) => {
      const angle = (i * Math.PI * 2) / 3;
      const offset = center.map(
        (component, axis) =>
          component * Math.cos(0.07) +
          Math.sin(0.07) *
            (east[axis] * Math.cos(angle) + north[axis] * Math.sin(angle)),
      );
      return { ...record, ...coordinates(offset[0], offset[1], offset[2]) };
    });
  });
  const previousCrater = new Uint8Array(W * H);
  for (const record of impacts) {
    if (record.lat === undefined || record.lon === undefined) continue;
    const impact = impactOf(record),
      rad = impact.radius,
      max = rad * 1.35,
      lat = record.lat,
      lon = record.lon,
      n = position(lat, lon);
    const latRange = (max * 180) / Math.PI,
      lonRange = Math.min(
        180,
        latRange / Math.max(0.08, Math.cos((lat * Math.PI) / 180)),
      );
    const y0 = Math.max(0, Math.floor(((90 - lat - latRange) / 180) * H)),
      y1 = Math.min(H - 1, Math.ceil(((90 - lat + latRange) / 180) * H));
    const center = ((lon + 180) / 360) * W,
      x0 = Math.floor(center - (lonRange / 360) * W),
      x1 = Math.ceil(center + (lonRange / 360) * W);
    // 후보 픽셀은 위경도 범위로 좁히고 실제 영향 여부는 구면 위의 각거리로 판단한다.
    for (let y = y0; y <= y1; y++) {
      const a = ((90 - ((y + 0.5) / H) * 180) * Math.PI) / 180,
        ca = Math.cos(a),
        sa = Math.sin(a);
      for (let raw = x0; raw <= x1; raw++) {
        const x = ((raw % W) + W) % W,
          b = ((((x + 0.5) / W) * 360 - 180) * Math.PI) / 180;
        const dot =
          n[0] * ca * Math.cos(b) + n[1] * sa - n[2] * ca * Math.sin(b);
        if (dot < Math.cos(max)) continue;
        const distance = Math.acos(Math.min(1, dot)),
          angle = Math.atan2(
            a - (lat * Math.PI) / 180,
            Math.atan2(
              Math.sin(b - (lon * Math.PI) / 180),
              Math.cos(b - (lon * Math.PI) / 180),
            ) * Math.cos(a),
          ),
          localRadius =
            rad *
            (1 + 0.055 * Math.sin(angle * 5) + 0.025 * Math.sin(angle * 9)),
          q = distance / localRadius,
          idx = y * W + x;
        const depth =
          record.item === 11 && previousCrater[idx]
            ? impact.depth * 1.4
            : impact.depth;
        const hollow =
          record.item === 10
            ? -depth * Math.exp(-((q - 0.77) ** 2) / 0.022)
            : craterProfile(distance, localRadius, depth);
        if (hollow < -0.002) previousCrater[idx] = 1;
        heights[idx] = Math.max(-0.24, Math.min(0.055, heights[idx] + hollow));
        if (q > 1.16) continue;
        const o = idx * 4;
        let color: number[];
        if (record.item === 7) {
          color = [218, 221, 212];
        } else if (record.item === 1) {
          color =
            q > 0.95
              ? [235, 163, 91]
              : q < 0.26
                ? [247, 137, 54]
                : [106 + q * 25, 62 + q * 20, 44 + q * 12];
        } else
          color =
            q > 0.95
              ? [224, 192, 127]
              : [110 + q * 45, 78 + q * 30, 49 + q * 16];
        // Directional inner-wall shadow and a bright raised lip make the cavity readable.
        const light =
          0.93 +
          (0.09 *
            (Math.sin(b - (lon * Math.PI) / 180) *
              Math.cos(a) *
              Math.cos((lat * Math.PI) / 180) -
              Math.sin(a - (lat * Math.PI) / 180))) /
            rad;
        for (let c = 0; c < 3; c++)
          pixels[o + c] = Math.max(
            0,
            Math.min(255, color[c] * Math.max(0.48, Math.min(1.18, light))),
          );
      }
    }
  }
  ctx.putImageData(data, 0, 0);
  return { width: W, height: H, pixels, heights, canvas };
}
