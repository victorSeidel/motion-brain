import * as THREE from "three";
import type { Q } from "../../motion/math.js";
export function visualizer(
  element: HTMLElement,
  options: { showGrid?: boolean } = {},
) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.set(0, 1.7, 5);
  camera.lookAt(0, 0, 0);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  element.append(renderer.domElement);
  scene.add(new THREE.HemisphereLight(0xd5fff0, 0x253346, 3));
  const light = new THREE.DirectionalLight(0xffffff, 4);
  light.position.set(3, 4, 3);
  scene.add(light);
  const paddle = new THREE.Group();
  const face = new THREE.Mesh(
    new THREE.CylinderGeometry(0.85, 0.85, 0.1, 48),
    new THREE.MeshStandardMaterial({
      color: 0x79edbc,
      roughness: 0.3,
      metalness: 0.25,
    }),
  );
  face.rotation.x = Math.PI / 2;
  paddle.add(face);
  const handle = new THREE.Mesh(
    new THREE.BoxGeometry(0.24, 0.85, 0.15),
    new THREE.MeshStandardMaterial({ color: 0xc1a680 }),
  );
  handle.position.y = -1.1;
  paddle.add(handle);
  scene.add(paddle);
  const grid = new THREE.GridHelper(8, 16, 0x233d40, 0x152529);
  grid.position.y = -1.8;
  if (options.showGrid !== false) scene.add(grid);
  const target = new THREE.Quaternion();
  const resize = new ResizeObserver(() => {
    const w = element.clientWidth,
      h = element.clientHeight;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  });
  resize.observe(element);
  let frame = 0,
    disposed = false;
  const tick = () => {
    if (disposed) return;
    frame = requestAnimationFrame(tick);
    paddle.quaternion.slerp(target, 0.3);
    renderer.render(scene, camera);
  };
  tick();
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    resize.disconnect();
    renderer.dispose();
    face.geometry.dispose();
    (face.material as THREE.Material).dispose();
    handle.geometry.dispose();
    (handle.material as THREE.Material).dispose();
    grid.geometry.dispose();
    (grid.material as THREE.Material).dispose();
  };
  window.addEventListener("pagehide", dispose, { once: true });
  return {
    set(q: Q) {
      target.set(q.x, q.y, q.z, q.w).normalize();
    },
    dispose,
  };
}
export function chart(canvas: HTMLCanvasElement) {
  const values: (number[] | null)[] = [];
  return (sample: number[] | null) => {
    values.push(sample);
    if (values.length > 160) values.shift();
    const w = (canvas.width = canvas.clientWidth * devicePixelRatio),
      h = (canvas.height = 120 * devicePixelRatio),
      ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = "#253339";
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();
    ["#7df5bd", "#80afff", "#fdbb75"].forEach((color, axis) => {
      ctx.strokeStyle = color;
      ctx.beginPath();
      let active = false;
      values.forEach((v, i) => {
        if (!v) {
          active = false;
          return;
        }
        const x = (i / 159) * w,
          y = h / 2 - (Math.max(-100, Math.min(100, v[axis])) * h) / 210;
        if (active) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
        active = true;
      });
      ctx.stroke();
    });
  };
}
