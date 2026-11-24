import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  ITEMS,
  position,
  coordinates,
  impactOf,
  type RecordEntry,
} from './domain.mjs';
import {
  loadTerrainAssets,
  buildTerrain,
  sampleTerrain,
  type Terrain,
} from './terrain';
export type GlobeHandle = {
  zoom: (direction: number) => void;
  focus: (lat: number, lon: number) => void;
};
type Props = {
  selected: { lat: number; lon: number };
  records: RecordEntry[];
  onSelect: (coord: { lat: number; lon: number }) => void;
  rotating: boolean;
  flash: RecordEntry | null;
};
function dispose(o: T.Object3D) {
  o.traverse((x: any) => {
    x.geometry?.dispose();
    for (const m of Array.isArray(x.material)
      ? x.material
      : x.material
        ? [x.material]
        : [])
      m.dispose();
  });
}
// WebGL2 지원 여부에 따라 렌더러를 선택한다. 두 렌더러는 확대와 좌표 이동 인터페이스를 공유한다.
export default forwardRef<GlobeHandle, Props>(function Globe(props, ref) {
  const [webgl] = useState(() => {
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      if (!gl) return false;
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return true;
    } catch {
      return false;
    }
  });
  return webgl ? (
    <WebGLGlobe ref={ref} {...props} />
  ) : (
    <SoftwareGlobe ref={ref} {...props} />
  );
});
// 지도 자산을 한 번 읽고, 기록이 달라질 때 같은 자산으로 색상과 높이맵을 다시 만든다.
function useTerrain(records: RecordEntry[]) {
  const assets = useRef<HTMLImageElement[] | null>(null);
  const [terrain, setTerrain] = useState<Terrain | null>(null);
  const latest = useRef(records);
  latest.current = records;
  useEffect(() => {
    let cancelled = false;
    loadTerrainAssets()
      .then((a) => {
        if (!cancelled) {
          assets.current = a;
          setTerrain(buildTerrain(a[0], a[1], latest.current));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (assets.current)
      setTerrain(buildTerrain(assets.current[0], assets.current[1], records));
  }, [records]);
  return terrain;
}
// WebGL 경로는 높이맵을 구체 정점과 표면 텍스처에 적용한다.
const WebGLGlobe = forwardRef<GlobeHandle, Props>(
  function WebGLGlobe(props, ref) {
    const host = useRef<HTMLDivElement>(null),
      latest = useRef(props);
    latest.current = props;
    const terrain = useTerrain(props.records);
    const terrainRef = useRef(terrain);
    terrainRef.current = terrain;
    const engine = useRef<{
      scene: T.Scene;
      camera: T.PerspectiveCamera;
      controls: OrbitControls;
      earth: T.Mesh<T.SphereGeometry, T.MeshStandardMaterial>;
      marker: T.Group;
      effects: T.Group;
      crystals: T.Group;
      texture?: T.CanvasTexture;
    } | null>(null);
    const [failed, setFailed] = useState(false);
    useImperativeHandle(ref, () => ({
      zoom(d) {
        const e = engine.current;
        if (e) e.camera.position.multiplyScalar(d > 0 ? 0.87 : 1.14);
      },
      focus(lat, lon) {
        const e = engine.current;
        if (e) {
          e.camera.position.set(...position(lat, lon, 3.35));
          e.controls.update();
        }
      },
    }));
    useEffect(() => {
      const el = host.current!;
      let renderer: T.WebGLRenderer;
      try {
        renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
      } catch {
        setFailed(true);
        return;
      }
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      renderer.outputColorSpace = T.SRGBColorSpace;
      renderer.setClearColor(0, 0);
      el.appendChild(renderer.domElement);
      renderer.domElement.setAttribute(
        'aria-label',
        '캐주얼 지구 · 드래그로 회전하고 클릭으로 좌표 선택',
      );
      const scene = new T.Scene(),
        camera = new T.PerspectiveCamera(38, 1, 0.1, 100);
      camera.position.set(...position(22, 112, 3.5));
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enablePan = false;
      controls.enableDamping = true;
      controls.minDistance = 2.1;
      controls.maxDistance = 5;
      controls.autoRotate = latest.current.rotating;
      controls.autoRotateSpeed = 0.4;
      scene.add(new T.AmbientLight(0xffffff, 2));
      const sun = new T.DirectionalLight(0xfff7df, 2.1);
      sun.position.set(-3, 5, 4);
      scene.add(sun);
      const geometry = new T.SphereGeometry(1, 256, 160),
        earth = new T.Mesh(
          geometry,
          new T.MeshStandardMaterial({
            color: 0xffffff,
            roughness: 1,
            metalness: 0,
            flatShading: false,
          }),
        );
      scene.add(earth);
      const atmosphere = new T.Mesh(
        new T.SphereGeometry(1.035, 64, 48),
        new T.ShaderMaterial({
          vertexShader:
            'varying vec3 n;varying vec3 v;void main(){n=normalize(normalMatrix*normal);v=(modelViewMatrix*vec4(position,1.)).xyz;gl_Position=projectionMatrix*vec4(v,1.);}',
          fragmentShader:
            'varying vec3 n;varying vec3 v;void main(){float a=pow(1.-abs(dot(normalize(n),normalize(-v))),4.);gl_FragColor=vec4(.45,.85,1.,a*.45);}',
          transparent: true,
          side: T.BackSide,
          depthWrite: false,
        }),
      );
      scene.add(atmosphere);
      const marker = new T.Group(),
        effects = new T.Group(),
        crystals = new T.Group();
      scene.add(marker, effects, crystals);
      engine.current = {
        scene,
        camera,
        controls,
        earth,
        marker,
        effects,
        crystals,
      };
      const resize = () => {
        const b = el.getBoundingClientRect();
        renderer.setSize(b.width, b.height);
        camera.aspect = b.width / b.height;
        camera.updateProjectionMatrix();
      };
      const obs = new ResizeObserver(resize);
      obs.observe(el);
      resize();
      let down = { x: 0, y: 0 };
      const pd = (e: PointerEvent) => {
        down = { x: e.clientX, y: e.clientY };
      };
      const pu = (e: PointerEvent) => {
        if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
        const b = renderer.domElement.getBoundingClientRect(),
          ray = new T.Raycaster();
        ray.setFromCamera(
          new T.Vector2(
            ((e.clientX - b.left) / b.width) * 2 - 1,
            (-(e.clientY - b.top) / b.height) * 2 + 1,
          ),
          camera,
        );
        const hit = ray.intersectObject(earth)[0];
        if (hit)
          latest.current.onSelect(
            coordinates(hit.point.x, hit.point.y, hit.point.z),
          );
      };
      renderer.domElement.addEventListener('pointerdown', pd);
      renderer.domElement.addEventListener('pointerup', pu);
      // 프레임마다 조작 상태와 일시 효과를 갱신하고 수명이 끝난 효과의 GPU 자원을 해제한다.
      let frame = 0;
      const animate = (time: number) => {
        frame = requestAnimationFrame(animate);
        controls.update();
        marker.scale.setScalar(1 + Math.sin(time * 0.003) * 0.07);
        for (const g of [...effects.children]) {
          const age = (time - g.userData.start) / 2400;
          if (age >= 1) {
            effects.remove(g);
            dispose(g);
            continue;
          }
          for (const child of g.children as T.Mesh[]) {
            const d = child.userData;
            if (d.kind === 'ring') {
              child.scale.setScalar(0.2 + age * 5);
              (child.material as T.MeshBasicMaterial).opacity =
                (1 - age) * 0.85;
            } else if (d.kind === 'missile') {
              const t = Math.min(1, age / 0.16);
              child.position.copy(d.origin).multiplyScalar(1 + (1 - t) * 0.7);
              child.visible = t < 1;
            } else {
              const t = Math.max(0, (age - 0.12) / 0.88);
              child.position.copy(d.origin).addScaledVector(d.velocity, t);
              child.scale.setScalar(
                d.kind === 'smoke' ? 1 + t * 4 : Math.max(0.05, 1 - t),
              );
              (child.material as T.MeshBasicMaterial).opacity = 1 - t;
            }
          }
        }
        renderer.render(scene, camera);
      };
      frame = requestAnimationFrame(animate);
      return () => {
        cancelAnimationFrame(frame);
        obs.disconnect();
        controls.dispose();
        renderer.domElement.removeEventListener('pointerdown', pd);
        renderer.domElement.removeEventListener('pointerup', pu);
        engine.current?.texture?.dispose();
        dispose(scene);
        renderer.dispose();
        el.removeChild(renderer.domElement);
        engine.current = null;
      };
    }, []);
    useEffect(() => {
      if (engine.current) engine.current.controls.autoRotate = props.rotating;
    }, [props.rotating]);
    useEffect(() => {
      const e = engine.current;
      if (!e || !terrain) return;
      e.texture?.dispose();
      const tex = new T.CanvasTexture(terrain.canvas);
      tex.colorSpace = T.SRGBColorSpace;
      e.earth.material.map = tex;
      e.earth.material.needsUpdate = true;
      e.texture = tex;
      const p = e.earth.geometry.attributes.position;
      // 정점의 단위 방향에서 새 반경을 계산해 높이맵을 다시 적용해도 변형이 중복 누적되지 않게 한다.
      for (let i = 0; i < p.count; i++) {
        const n = new T.Vector3(p.getX(i), p.getY(i), p.getZ(i)).normalize(),
          idx = sampleTerrain(terrain, n.x, n.y, n.z),
          r = 1 + terrain.heights[idx];
        p.setXYZ(i, n.x * r, n.y * r, n.z * r);
      }
      p.needsUpdate = true;
      e.earth.geometry.computeVertexNormals();
      e.earth.geometry.computeBoundingSphere();
      dispose(e.crystals);
      e.crystals.clear();
      for (const record of props.records.filter((x) => x.item === 2)) {
        const n = new T.Vector3(...position(record.lat!, record.lon!));
        const up = new T.Vector3(0, 1, 0),
          orientation = new T.Quaternion().setFromUnitVectors(up, n);
        for (let i = 0; i < 6; i++) {
          const crystal = new T.Mesh(
            new T.ConeGeometry(0.012, 0.07, 4),
            new T.MeshStandardMaterial({
              color: i % 2 ? 0xa4f0ff : 0xe1fcff,
              roughness: 0.4,
            }),
          );
          const angle = (i * Math.PI) / 3;
          crystal.position.set(...position(record.lat!, record.lon!, 1.014));
          const tangent = new T.Vector3(
            Math.cos(angle) * 0.07,
            0,
            Math.sin(angle) * 0.07,
          ).applyQuaternion(orientation);
          crystal.position.add(tangent);
          crystal.quaternion.copy(orientation);
          crystal.rotateZ(((i % 3) - 1) * 0.3);
          e.crystals.add(crystal);
        }
      }
    }, [terrain, props.records]);
    useEffect(() => {
      const e = engine.current;
      if (!e) return;
      dispose(e.marker);
      e.marker.clear();
      const n = new T.Vector3(
          ...position(props.selected.lat, props.selected.lon),
        ),
        ring = new T.Mesh(
          new T.RingGeometry(0.022, 0.028, 32),
          new T.MeshBasicMaterial({
            color: 0xffffff,
            side: T.DoubleSide,
            depthTest: false,
          }),
        );
      ring.position.copy(n.clone().multiplyScalar(1.04));
      ring.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), n);
      e.marker.add(ring);
    }, [props.selected]);
    // 최근에 확인된 투하를 짧은 애니메이션으로 재생한다. 지속되는 표면 변화는 높이맵이 담당한다.
    useEffect(() => {
      const e = engine.current,
        r = props.flash;
      if (!e || !r) return;
      const spec = impactOf(r),
        n = new T.Vector3(...position(r.lat!, r.lon!, 1.03)),
        g = new T.Group();
      g.userData.start = performance.now();
      const ring = new T.Mesh(
        new T.RingGeometry(spec.radius * 0.65, spec.radius, 48),
        new T.MeshBasicMaterial({
          color: spec.color,
          transparent: true,
          side: T.DoubleSide,
          depthWrite: false,
        }),
      );
      ring.position.copy(n);
      ring.quaternion.setFromUnitVectors(
        new T.Vector3(0, 0, 1),
        n.clone().normalize(),
      );
      ring.userData.kind = 'ring';
      g.add(ring);
      const missile = new T.Mesh(
        new T.ConeGeometry(0.018, 0.09, 6),
        new T.MeshBasicMaterial({
          color: r.item === 2 ? 0xb5f3ff : r.item === 3 ? 0xd8b3ff : 0xffcc74,
        }),
      );
      missile.quaternion.setFromUnitVectors(
        new T.Vector3(0, -1, 0),
        n.clone().normalize(),
      );
      missile.userData = { kind: 'missile', origin: n.clone() };
      g.add(missile);
      const count = r.item === 1 ? 38 : r.item === 3 ? 24 + (r.power ?? 1) : 22;
      for (let i = 0; i < count; i++) {
        const smoke = r.item === 1 && i % 3 === 0,
          color =
            r.item === 2
              ? i % 2
                ? 0xa9ebff
                : 0xffffff
              : r.item === 1
                ? smoke
                  ? 0x5c534d
                  : i % 2
                    ? 0xffb949
                    : 0xff744a
                : r.item === 3
                  ? i % 2
                    ? 0xc6a2ff
                    : 0xf4d6ff
                  : i % 2
                    ? 0xb98d50
                    : 0xf4d19b;
        const mesh = new T.Mesh(
          r.item === 2
            ? new T.OctahedronGeometry(0.015)
            : smoke
              ? new T.SphereGeometry(0.025, 8, 6)
              : new T.DodecahedronGeometry(0.012),
          new T.MeshBasicMaterial({ color, transparent: true }),
        );
        const tangent = new T.Vector3(
          Math.sin(i * 2.4),
          Math.cos(i * 1.7),
          Math.sin(i * 3.1),
        ).multiplyScalar(spec.radius * 3);
        mesh.userData = {
          kind: smoke ? 'smoke' : 'debris',
          origin: n.clone(),
          velocity: tangent.addScaledVector(n, smoke ? 0.3 : 0.12),
        };
        mesh.position.copy(n);
        g.add(mesh);
      }
      e.effects.add(g);
    }, [props.flash]);
    return failed ? (
      <SoftwareGlobe ref={ref} {...props} />
    ) : (
      <div className="globe-canvas casual-globe" ref={host} />
    );
  },
);
// Canvas 경로는 카메라 방향의 구면을 CPU에서 투영한다.
const SoftwareGlobe = forwardRef<GlobeHandle, Props>(
  function SoftwareGlobe(props, ref) {
    const host = useRef<HTMLDivElement>(null),
      canvas = useRef<HTMLCanvasElement>(null),
      latest = useRef(props);
    latest.current = props;
    const terrain = useTerrain(props.records),
      terrainRef = useRef(terrain);
    terrainRef.current = terrain;
    const view = useRef({ lat: 22, lon: 112, zoom: 1 }),
      flashStart = useRef(0);
    useEffect(() => {
      flashStart.current = performance.now();
    }, [props.flash]);
    useImperativeHandle(ref, () => ({
      zoom(d) {
        view.current.zoom = Math.max(
          0.75,
          Math.min(1.5, view.current.zoom * (d > 0 ? 1.12 : 0.89)),
        );
      },
      focus(lat, lon) {
        view.current.lat = lat;
        view.current.lon = lon;
      },
    }));
    useEffect(() => {
      const el = host.current!,
        c = canvas.current!,
        ctx = c.getContext('2d')!,
        sphere = document.createElement('canvas'),
        sphereCtx = sphere.getContext('2d')!;
      let frame = 0,
        w = 0,
        h = 0,
        r = 0,
        cx = 0,
        cy = 0;
      const resize = () => {
        w = Math.round(el.clientWidth);
        h = Math.round(el.clientHeight);
        c.width = w;
        c.height = h;
        cx = w / 2;
        cy = h * 0.5;
        r = Math.min(w * 0.41, h * 0.4);
      };
      const obs = new ResizeObserver(resize);
      obs.observe(el);
      resize();
      let down: { x: number; y: number; lat: number; lon: number } | null =
          null,
        moved = false;
      // 시선, 오른쪽, 위쪽으로 이루어진 기준축을 좌표 선택과 화면 투영에 함께 사용한다.
      const basis = () => {
        const a = (view.current.lat * Math.PI) / 180,
          b = (view.current.lon * Math.PI) / 180;
        return {
          n: position(view.current.lat, view.current.lon),
          right: [-Math.sin(b), 0, -Math.cos(b)],
          up: [
            -Math.sin(a) * Math.cos(b),
            Math.cos(a),
            Math.sin(a) * Math.sin(b),
          ],
        };
      };
      const pd = (e: PointerEvent) => {
        down = {
          x: e.clientX,
          y: e.clientY,
          lat: view.current.lat,
          lon: view.current.lon,
        };
        moved = false;
        c.setPointerCapture(e.pointerId);
      };
      const pm = (e: PointerEvent) => {
        if (!down) return;
        const dx = e.clientX - down.x,
          dy = e.clientY - down.y;
        if (Math.hypot(dx, dy) > 5) {
          moved = true;
          view.current.lon = down.lon - dx * 0.3;
          view.current.lat = Math.max(-85, Math.min(85, down.lat + dy * 0.3));
        }
      };
      const pu = (e: PointerEvent) => {
        if (!down) return;
        down = null;
        if (moved) return;
        const rect = c.getBoundingClientRect(),
          rr = r * view.current.zoom,
          x = (e.clientX - rect.left - cx) / rr,
          y = -(e.clientY - rect.top - cy) / rr;
        if (x * x + y * y > 1) return;
        const z = Math.sqrt(1 - x * x - y * y),
          b = basis(),
          p = b.n.map((v, i) => v * z + b.right[i] * x + b.up[i] * y);
        latest.current.onSelect(coordinates(p[0], p[1], p[2]));
      };
      const wheel = (e: WheelEvent) => {
        e.preventDefault();
        view.current.zoom = Math.max(
          0.75,
          Math.min(1.5, view.current.zoom * (e.deltaY < 0 ? 1.05 : 0.95)),
        );
      };
      c.addEventListener('pointerdown', pd);
      c.addEventListener('pointermove', pm);
      c.addEventListener('pointerup', pu);
      c.addEventListener('wheel', wheel, { passive: false });
      let last = 0;
      const draw = (time: number) => {
        frame = requestAnimationFrame(draw);
        if (time - last < 65) return;
        const dt = Math.min(100, time - last);
        last = time;
        if (latest.current.rotating && !down) view.current.lon += dt * 0.0014;
        ctx.clearRect(0, 0, w, h);
        if (!w || !h) return;
        const rr = r * view.current.zoom,
          b = basis(),
          map = terrainRef.current;
        const glow = ctx.createRadialGradient(
          cx,
          cy,
          rr * 0.85,
          cx,
          cy,
          rr * 1.24,
        );
        glow.addColorStop(0, '#4da5cb00');
        glow.addColorStop(0.6, '#6dd8ea17');
        glow.addColorStop(1, '#69cde100');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(cx, cy, rr * 1.24, 0, Math.PI * 2);
        ctx.fill();
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(-0.2);
        ctx.strokeStyle = '#89bcce50';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(0, 0, rr * 1.23, rr * 0.28, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
        // 픽셀 단위 투영 비용을 제한하기 위해 내부 버퍼의 해상도에 상한을 둔다.
        const size = Math.max(2, Math.min(450, Math.ceil(rr * 2.06))),
          out = ctx.createImageData(size, size),
          pixels = out.data;
        for (let iy = 0; iy < size; iy++) {
          const sy = (1 - ((iy + 0.5) / size) * 2) * 1.03;
          for (let ix = 0; ix < size; ix++) {
            const sx = (((ix + 0.5) / size) * 2 - 1) * 1.03,
              xy = sx * sx + sy * sy;
            if (xy > 1.03 * 1.03) continue;
            let z = Math.sqrt(Math.max(0, 1 - xy)),
              idx = 0,
              valid = true,
              ux = 0,
              uy = 0,
              uz = 0;
            // 높이가 달라지면 광선과 표면이 만나는 지점도 달라지므로 샘플 방향과 교점을 반복해서 보정한다.
            if (map) {
              for (let iter = 0; iter < 3; iter++) {
                const len = Math.sqrt(xy + z * z) || 1,
                  px = (b.n[0] * z + b.right[0] * sx + b.up[0] * sy) / len,
                  py = (b.n[1] * z + b.right[1] * sx + b.up[1] * sy) / len,
                  pz = (b.n[2] * z + b.right[2] * sx + b.up[2] * sy) / len;
                ux = px;
                uy = py;
                uz = pz;
                idx = sampleTerrain(map, px, py, pz);
                const radius = 1 + map.heights[idx],
                  zz = radius * radius - xy;
                if (zz <= 0) {
                  valid = false;
                  break;
                }
                z = Math.sqrt(zz);
              }
            } else if (xy >= 1) valid = false;
            if (!valid) continue;
            const oi = (iy * size + ix) * 4,
              ti = idx * 4;
            let light =
              0.83 + 0.2 * Math.max(0, -sx * 0.4 + sy * 0.5 + z * 0.7);
            if (map && map.heights[idx] < -0.002) {
              const row = Math.floor(idx / map.width),
                col = idx % map.width,
                left = row * map.width + ((col + map.width - 1) % map.width),
                right = row * map.width + ((col + 1) % map.width),
                above = Math.max(0, row - 1) * map.width + col,
                below = Math.min(map.height - 1, row + 1) * map.width + col,
                cl = Math.sqrt(Math.max(0.001, 1 - uy * uy)),
                sl = -uz / cl,
                co = ux / cl;
              const dl =
                  (map.heights[right] - map.heights[left]) /
                  (((4 * Math.PI) / map.width) * cl),
                da =
                  (map.heights[above] - map.heights[below]) /
                  ((2 * Math.PI) / map.height);
              let nx = ux + dl * sl + da * uy * co,
                ny = uy - da * cl,
                nz = uz + dl * co - da * uy * sl;
              const nl = Math.hypot(nx, ny, nz);
              nx /= nl;
              ny /= nl;
              nz /= nl;
              const dot =
                nx * (-b.right[0] * 0.4 + b.up[0] * 0.55 + b.n[0] * 0.7) +
                ny * (-b.right[1] * 0.4 + b.up[1] * 0.55 + b.n[1] * 0.7) +
                nz * (-b.right[2] * 0.4 + b.up[2] * 0.55 + b.n[2] * 0.7);
              light = 0.46 + 0.66 * Math.max(0, dot);
            }
            pixels[oi] = (map ? map.pixels[ti] : 70) * light;
            pixels[oi + 1] = (map ? map.pixels[ti + 1] : 161) * light;
            pixels[oi + 2] = (map ? map.pixels[ti + 2] : 205) * light;
            pixels[oi + 3] = 255;
          }
        }
        sphere.width = size;
        sphere.height = size;
        sphereCtx.putImageData(out, 0, 0);
        ctx.drawImage(
          sphere,
          cx - rr * 1.03,
          cy - rr * 1.03,
          rr * 2.06,
          rr * 2.06,
        );
        const project = (lat: number, lon: number, radius = 1) => {
          const p = position(lat, lon),
            z = p.reduce((s, v, i) => s + v * b.n[i], 0);
          return {
            x: cx + rr * radius * p.reduce((s, v, i) => s + v * b.right[i], 0),
            y: cy - rr * radius * p.reduce((s, v, i) => s + v * b.up[i], 0),
            z,
          };
        };
        for (const [label, lat, lon] of [
          ['아시아', 48, 88],
          ['유럽', 54, 18],
          ['아프리카', 8, 20],
          ['북아메리카', 47, -100],
          ['남아메리카', -16, -59],
          ['오세아니아', -25, 135],
        ] as const) {
          const q = project(lat, lon, 1.02);
          if (q.z < 0.5) continue;
          ctx.save();
          ctx.font = '600 12px "Noto Sans KR", sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.shadowColor = '#e8ffc4';
          ctx.shadowBlur = 5;
          ctx.fillStyle = '#315340';
          ctx.fillText(label, q.x, q.y);
          ctx.restore();
        }
        // Ice shards remain as raised angular shapes around the frozen cavity.
        for (const rec of latest.current.records.filter((x) => x.item === 2)) {
          const q = project(rec.lat!, rec.lon!, 1.01);
          if (q.z < 0.15) continue;
          const rad = rr * impactOf(rec).radius;
          ctx.save();
          ctx.translate(q.x, q.y);
          for (let i = 0; i < 6; i++) {
            const a = (i * Math.PI) / 3,
              x = Math.cos(a) * rad * 0.95,
              y = Math.sin(a) * rad * 0.65;
            ctx.fillStyle = i % 2 ? '#e7fcff' : '#90deef';
            ctx.strokeStyle = '#64b3d0';
            ctx.lineWidth = 0.6;
            ctx.beginPath();
            ctx.moveTo(x - 3, y + 3);
            ctx.lineTo(x + 2, y - rad * 0.5);
            ctx.lineTo(x + 6, y + 3);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
          }
          ctx.restore();
        }
        const selected = project(
          latest.current.selected.lat,
          latest.current.selected.lon,
          1.03,
        );
        if (selected.z > 0) {
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(
            selected.x,
            selected.y,
            6 + Math.sin(time * 0.003),
            0,
            Math.PI * 2,
          );
          ctx.stroke();
          ctx.fillStyle = '#344a56';
          ctx.beginPath();
          ctx.arc(selected.x, selected.y, 2, 0, Math.PI * 2);
          ctx.fill();
        }
        const flash = latest.current.flash,
          age = (time - flashStart.current) / 2600;
        if (flash && age >= 0 && age < 1) {
          const q = project(flash.lat!, flash.lon!, 1.02);
          if (q.z > 0) {
            const spec = impactOf(flash),
              rad = rr * spec.radius,
              t = Math.max(0, (age - 0.12) / 0.88);
            ctx.save();
            ctx.translate(q.x, q.y);
            if (age < 0.16) {
              const approach = (1 - age / 0.16) * rr * 0.65;
              ctx.save();
              ctx.translate(-approach * 0.5, -approach);
              ctx.rotate(-0.4);
              ctx.fillStyle = spec.color;
              ctx.fillRect(-3, -14, 6, 19);
              ctx.beginPath();
              ctx.moveTo(-3, -14);
              ctx.lineTo(0, -22);
              ctx.lineTo(3, -14);
              ctx.fill();
              ctx.fillStyle = '#ffd984';
              ctx.beginPath();
              ctx.moveTo(-3, 5);
              ctx.lineTo(0, 19);
              ctx.lineTo(3, 5);
              ctx.fill();
              ctx.restore();
            }
            ctx.globalAlpha = (1 - t) * 0.9;
            ctx.strokeStyle = spec.color;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.ellipse(
              0,
              0,
              rad * (0.2 + t * 3),
              rad * (0.2 + t * 3) * Math.max(0.3, q.z),
              0,
              0,
              Math.PI * 2,
            );
            ctx.stroke();
            const count =
              flash.item === 1
                ? 32
                : flash.item === 3
                  ? 20 + (flash.power ?? 1)
                  : 20;
            for (let i = 0; i < count; i++) {
              const a = i * 2.399,
                dist = rad * (0.3 + t * (2 + (i % 5) * 0.3)),
                x = Math.cos(a) * dist,
                y = Math.sin(a) * dist * 0.7 - t * (1 - t) * rad * 4,
                s = Math.max(
                  0.5,
                  rad * (flash.item === 1 ? 0.22 : 0.12) * (1 - t),
                );
              ctx.save();
              ctx.translate(x, y);
              ctx.rotate(a + t * 3);
              if (flash.item === 2) {
                ctx.fillStyle = i % 2 ? '#f1feff' : '#75ddff';
                ctx.beginPath();
                ctx.moveTo(0, -s * 2);
                ctx.lineTo(s, 0);
                ctx.lineTo(0, s * 2);
                ctx.lineTo(-s, 0);
                ctx.closePath();
                ctx.fill();
              } else if (flash.item === 1 && i % 3 === 0) {
                ctx.fillStyle = '#655452';
                ctx.globalAlpha = (1 - t) * 0.65;
                ctx.beginPath();
                ctx.arc(0, -t * rad, s * (1 + t * 3), 0, Math.PI * 2);
                ctx.fill();
              } else {
                ctx.fillStyle =
                  flash.item === 3
                    ? i % 2
                      ? '#c89bff'
                      : '#f0ddff'
                    : flash.item === 1
                      ? i % 2
                        ? '#ffc753'
                        : '#ff754d'
                      : i % 2
                        ? '#d6b679'
                        : '#82603d';
                ctx.fillRect(-s, -s, s * 2, s * 2);
              }
              ctx.restore();
            }
            if (flash.item === 3) {
              ctx.strokeStyle = '#d7b5ff';
              ctx.lineWidth = 1.5;
              for (let i = 0; i < 8; i++) {
                const a = (i * Math.PI) / 4;
                ctx.beginPath();
                ctx.moveTo(Math.cos(a) * rad * t, Math.sin(a) * rad * t);
                ctx.lineTo(
                  Math.cos(a + 0.12) * rad * (1 + t),
                  Math.sin(a + 0.12) * rad * (1 + t),
                );
                ctx.lineTo(
                  Math.cos(a) * rad * (1.3 + t),
                  Math.sin(a) * rad * (1.3 + t),
                );
                ctx.stroke();
              }
            }
            ctx.restore();
          }
        }
      };
      frame = requestAnimationFrame(draw);
      return () => {
        cancelAnimationFrame(frame);
        obs.disconnect();
        c.removeEventListener('pointerdown', pd);
        c.removeEventListener('pointermove', pm);
        c.removeEventListener('pointerup', pu);
        c.removeEventListener('wheel', wheel);
      };
    }, []);
    return (
      <div className="globe-canvas casual-globe" ref={host}>
        <canvas
          ref={canvas}
          aria-label="캐주얼 지구 · 클릭 좌표 선택 · 누적 크레이터와 빙결 지형"
        />
        {!terrain && <span className="terrain-loading">지구를 만드는 중…</span>}
      </div>
    );
  },
);
