import * as T from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
// One orthographic scene. The front face stays on the exact start and end
// coordinates even as the depth of neighbouring vehicle lanes changes.
export function createVolume(canvas) {
  const renderer = new T.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
  })
  renderer.setPixelRatio(Math.min(2, Math.max(1.5, devicePixelRatio)))
  const scene = new T.Scene(),
    camera = new T.OrthographicCamera(0, 100, 100, 0, 0.1, 2000)
  camera.position.z = 600
  const trays = new T.Group()
  const sun = new T.DirectionalLight(0xffffff, 2.13)
  sun.position.set(-2, 5, 2)
  const side = new T.DirectionalLight(0xe6f2ff, 1.15)
  side.position.set(-1, 1, 4)
  scene.add(new T.AmbientLight(0xf3f7ff, 1.34), sun, side, trays)
  const paints = new Map()
  function material(color) {
    if (!paints.has(color))
      paints.set(color, new T.MeshStandardMaterial({ color, metalness: 0.07, roughness: 0.57 }))
    return paints.get(color)
  }
  const clear = () => {
    for (const item of trays.children) item.geometry.dispose()
    trays.clear()
  }
  function draw(host, tilt) {
    const bounds = host.getBoundingClientRect(),
      w = bounds.width,
      h = bounds.height
    if (!w || !h) return
    clear()
    renderer.setSize(w, h, false)
    Object.assign(camera, { right: w, top: h })
    camera.updateProjectionMatrix()
    const slope = 0.37 + tilt / 140
    camera.position.set(600, 600 * slope, 600)
    camera.projectionMatrix.multiply(new T.Matrix4().makeShear(0, 0, 0, 0, -1, -slope))
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
    function box(x, y, width, height, dx, dy, paint, r) {
      const geo = new RoundedBoxGeometry(width, height, dx, 3, Math.min(height * 0.22, r))
      const mesh = new T.Mesh(geo, material(paint))
      // Only the receding faces move. Plate numbers stay horizontal.
      mesh.geometry.applyMatrix4(new T.Matrix4().makeShear(0, 0, 0, 0, 0, slope - dy / dx))
      mesh.position.set(x + width / 2, h - y - height / 2 + dy / 2 - (slope * dx) / 2, -dx / 2)
      trays.add(mesh)
    }
    for (const item of host.querySelectorAll('.solid,.slab')) {
      const { left, top, width, height } = item.getBoundingClientRect()
      const x = left - bounds.left,
        y = top - bounds.top
      const css = getComputedStyle(item)
      const paint = css.getPropertyValue('--hue').trim()
      if (item.classList.contains('slab')) {
        box(x, y + height - 3, width - 9, 5.2, 10, height - 6, paint, 1.45)
      } else {
        const dx = Math.min(11, width * 0.122, 6 + tilt / 17)
        box(x, y, width, height, dx, slope * dx, paint, 2.6)
      }
    }
    renderer.render(scene, camera)
  }
  return {
    draw,
    dispose() {
      clear()
      paints.forEach((t) => t.dispose())
      renderer.dispose()
    },
  }
}
