import { useEffect, useRef } from 'react';

type Props = {
  tracking: boolean;
  deadline: number;
  duration: number;
  endedAt?: number;
  result: 'damage' | 'time' | null;
};

function projectEarth(image: HTMLImageElement) {
  const source = document.createElement('canvas');
  source.width = 1024;
  source.height = 512;
  const sourceContext = source.getContext('2d')!;
  sourceContext.drawImage(image, 0, 0, source.width, source.height);
  const pixels = sourceContext.getImageData(0, 0, source.width, source.height).data;
  const sphere = document.createElement('canvas');
  const size = 384;
  sphere.width = sphere.height = size;
  const ctx = sphere.getContext('2d')!;
  const data = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / (size / 2) - 1;
      const ny = 1 - (y + 0.5) / (size / 2);
      const radial = nx * nx + ny * ny;
      if (radial >= 1) continue;
      const nz = Math.sqrt(1 - radial);
      const u = (0.6 + Math.atan2(nx, nz) / (2 * Math.PI)) % 1;
      const v = 0.5 - Math.asin(ny) / Math.PI;
      const from = (Math.floor(v * source.height) * source.width + Math.floor(u * source.width)) * 4;
      const to = (y * size + x) * 4;
      const light = 0.38 + 0.62 * Math.max(0, nx * 0.52 + ny * 0.29 + nz * 0.8);
      const rim = (1 - nz) ** 4;
      data.data[to] = pixels[from] * light + rim * 35;
      data.data[to + 1] = pixels[from + 1] * light + rim * 90;
      data.data[to + 2] = pixels[from + 2] * light + rim * 155;
      data.data[to + 3] = 255;
    }
  }
  ctx.putImageData(data, 0, 0);
  return sphere;
}

function glow(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, color: string) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  gradient.addColorStop(0, color);
  gradient.addColorStop(1, 'transparent');
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function meteor(ctx: CanvasRenderingContext2D, x: number, y: number, radius: number, angle: number, heat: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  const length = radius * (3.8 + 2.7 * heat);
  const trail = ctx.createLinearGradient(0, 0, length, 0);
  trail.addColorStop(0, '#fff1b0');
  trail.addColorStop(0.22, '#ff8b39e6');
  trail.addColorStop(0.56, '#ff4a236b');
  trail.addColorStop(1, '#ff372000');
  glow(ctx, 0, 0, radius * 2.4, '#ff7c4dbc');
  ctx.fillStyle = trail;
  ctx.beginPath();
  ctx.moveTo(-radius * 0.6, -radius * 0.85);
  ctx.quadraticCurveTo(length * 0.4, -radius * 0.65, length, -radius * 0.16);
  ctx.quadraticCurveTo(length * 0.45, radius * 0.43, -radius * 0.6, radius * 0.85);
  ctx.closePath();
  ctx.fill();
  const rock = ctx.createLinearGradient(-radius, -radius, radius, radius);
  rock.addColorStop(0, '#fff0c5');
  rock.addColorStop(0.22, '#916453');
  rock.addColorStop(0.59, '#2f2228');
  rock.addColorStop(1, '#110d14');
  ctx.fillStyle = rock;
  ctx.strokeStyle = '#ffb66b';
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  for (let i = 0; i < 13; i++) {
    const a = i * Math.PI * 2 / 13;
    const r = radius * (0.84 + 0.15 * Math.sin(i * 9));
    ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.clip();
  for (let i = 0; i < 16; i++) {
    const px = Math.cos(i * 2.4) * radius * (i / 18);
    const py = Math.sin(i * 2.4) * radius * (i / 18);
    glow(ctx, px, py, radius * 0.3, i % 3 ? '#130e186e' : '#ffa97a82');
  }
  ctx.restore();
}

function burst(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, age: number, impact: boolean) {
  const t = Math.min(1, age / 2300);
  const fade = 1 - t;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.globalAlpha = fade;
  glow(ctx, x, y, size * (0.15 + t * 0.54), impact ? '#ff471fdc' : '#f6a147c0');
  ctx.globalAlpha = fade ** 3;
  glow(ctx, x, y, size * (0.1 + t * 0.29), '#fff2c9');
  for (let i = 0; i < 3; i++) {
    const wave = Math.max(0, t - i * 0.09);
    if (!wave) continue;
    ctx.globalAlpha = fade * (0.8 - i * 0.17);
    ctx.strokeStyle = i === 0 ? '#ffe1a4' : '#ff7349';
    ctx.lineWidth = 1 + fade * 3;
    ctx.beginPath();
    ctx.ellipse(x, y, size * (0.018 + wave * 0.72), size * (0.018 + wave * (impact ? 0.38 : 0.72)), -0.45, 0, Math.PI * 2);
    ctx.stroke();
  }
  for (let i = 0; i < 90; i++) {
    const angle = i * 2.39996;
    const speed = 0.18 + ((i * 29) % 73) / 110;
    const distance = size * speed * t ** 0.72;
    const dx = Math.cos(angle) * distance;
    const dy = Math.sin(angle) * distance * (impact ? 0.7 : 1);
    ctx.globalAlpha = fade ** (i % 3 === 0 ? 0.6 : 1.5);
    ctx.strokeStyle = i % 3 ? '#ff803b' : '#fff2b4';
    ctx.lineWidth = i % 7 === 0 ? 3.5 : 1.3;
    ctx.beginPath();
    ctx.moveTo(x + dx * 0.88, y + dy * 0.88);
    ctx.lineTo(x + dx, y + dy);
    ctx.stroke();
  }
  ctx.restore();
}

export default function ApproachView(props: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef(props);
  current.current = props;

  useEffect(() => {
    const element = canvas.current!;
    const ctx = element.getContext('2d');
    if (!ctx) return;
    let earth: HTMLCanvasElement | undefined;
    const image = new Image();
    image.onload = () => { earth = projectEarth(image); };
    image.src = '/assets/earth-casual.png';
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let frame = 0;
    let lastResult: Props['result'] = null;
    let lastDeadline = 0;
    let burstStart = 0;
    let painted = false;
    const stars = Array.from({ length: 100 }, (_, i) => ({
      x: ((i * 173 + 13) % 997) / 997,
      y: ((i * i * 53 + 193) % 991) / 991,
      radius: i % 13 === 0 ? 1.3 : 0.6,
    }));
    const draw = (time: number) => {
      frame = requestAnimationFrame(draw);
      const { tracking, deadline, duration, result, endedAt } = current.current;
      if (result !== lastResult || deadline !== lastDeadline) {
        lastResult = result;
        lastDeadline = deadline;
        burstStart = time;
      }
      const age = time - burstStart;
      const animating = result && age < 2300 && !motion.matches;
      if (!tracking && !animating && !painted) return;
      const dpr = Math.min(devicePixelRatio, 2);
      const { clientWidth: w, clientHeight: h } = element;
      if (!w || !h) return;
      const width = Math.round(w * dpr);
      const height = Math.round(h * dpr);
      if (element.width !== width || element.height !== height) {
        element.width = width;
        element.height = height;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      painted = Boolean(tracking || animating);
      const size = Math.min(w, h);
      const earthX = w * 0.12;
      const earthY = h * 0.72;
      const earthRadius = size * 0.285;
      const startX = w * 0.8;
      const startY = h * 0.25;
      const angle = Math.atan2(startY - earthY, startX - earthX);
      const endX = earthX + Math.cos(angle) * earthRadius;
      const endY = earthY + Math.sin(angle) * earthRadius;
      const remaining = Math.max(0, Math.min(1, (deadline - (endedAt ?? Date.now())) / duration));
      const x = endX + (startX - endX) * remaining;
      const y = endY + (startY - endY) * remaining;
      if (tracking) {
        ctx.fillStyle = '#080d17';
        ctx.fillRect(0, 0, w, h);
        glow(ctx, earthX, earthY, size * 0.86, '#29467963');
        ctx.fillStyle = '#c0d3f3';
        for (const star of stars) {
          ctx.globalAlpha = star.radius * 0.58;
          ctx.fillRect(star.x * w, star.y * h, star.radius, star.radius);
        }
        ctx.globalAlpha = 1;
        ctx.save();
        ctx.shadowColor = '#6faeff';
        ctx.shadowBlur = 19;
        ctx.beginPath();
        ctx.arc(earthX, earthY, earthRadius, 0, Math.PI * 2);
        ctx.fillStyle = '#224875';
        ctx.fill();
        ctx.restore();
        if (earth) ctx.drawImage(earth, earthX - earthRadius, earthY - earthRadius, earthRadius * 2, earthRadius * 2);
        ctx.beginPath();
        ctx.moveTo(startX, startY);
        ctx.lineTo(endX, endY);
        ctx.setLineDash([3, 7]);
        ctx.strokeStyle = '#ffc391b5';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(endX, endY, 6, 0, Math.PI * 2);
        ctx.strokeStyle = '#ffb579';
        ctx.stroke();
        if (!result) meteor(ctx, x, y, size * (0.04 + 0.018 * (1 - remaining)), angle, 1 - remaining);
        if (result === 'time') glow(ctx, endX, endY, size * 0.28, '#ff62279c');
      }
      if (animating) {
        burst(ctx, tracking ? x : w * 0.5, tracking ? y : h * 0.49, size, age, result === 'time');
      }
    };
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      image.onload = null;
    };
  }, []);

  return <canvas ref={canvas} className={`approach-canvas ${props.tracking ? 'is-tracking' : ''}`} aria-hidden="true" />;
}
