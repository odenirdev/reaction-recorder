// Draws the source video and the camera bubble onto the canvas that gets recorded.

import { $ } from './screen'

export const canvas = $<HTMLCanvasElement>('canvas')
const timerEl = $<HTMLSpanElement>('timer')
const g = canvas.getContext('2d')!

export const media = document.createElement('video')
media.playsInline = true
media.preload = 'auto'
export const camera = document.createElement('video')
camera.playsInline = true
camera.muted = true

let raf = 0
let recordingStartedAt: () => number = () => 0
/** While `get()` is non-zero, the timer chip counts from it. */
export function bindTimer(get: () => number) {
  recordingStartedAt = get
}
export function startCompositor() {
  if (!raf) draw()
}

// Camera bubble: top-left corner, normalized to the canvas size so preview and output match.
const BUBBLE_RATIO = 0.28
const pos = { x: 0.06, y: 0.08 }

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

// `object-fit: cover` in index.html scales the canvas to fill the screen and crops the overflow.
function coverTransform() {
  const r = canvas.getBoundingClientRect()
  const scale = Math.max(r.width / canvas.width, r.height / canvas.height) || 1
  return { r, scale, ox: (r.width - canvas.width * scale) / 2, oy: (r.height - canvas.height * scale) / 2 }
}

function toCanvasPoint(e: PointerEvent) {
  const { r, scale, ox, oy } = coverTransform()
  return { x: (e.clientX - r.left - ox) / scale, y: (e.clientY - r.top - oy) / scale }
}

// Kept inside the on-screen part of the canvas, so the bubble is never cropped in the preview.
function bubbleRect() {
  const { r, scale, ox, oy } = coverTransform()
  const d = Math.round(canvas.width * BUBBLE_RATIO)
  const x0 = Math.max(0, -ox / scale)
  const y0 = Math.max(0, -oy / scale)
  const x1 = Math.min(canvas.width, (r.width - ox) / scale) - d
  const y1 = Math.min(canvas.height, (r.height - oy) / scale) - d
  return {
    x: Math.round(clamp(pos.x * canvas.width, x0, Math.max(x0, x1))),
    y: Math.round(clamp(pos.y * canvas.height, y0, Math.max(y0, y1))),
    d,
  }
}
let grab: { dx: number; dy: number } | null = null

canvas.addEventListener('pointerdown', (e) => {
  const p = toCanvasPoint(e)
  const b = bubbleRect()
  const slop = b.d * 0.15 // fingers are bigger than the ring
  if (p.x < b.x - slop || p.x > b.x + b.d + slop || p.y < b.y - slop || p.y > b.y + b.d + slop) return
  grab = { dx: p.x - b.x, dy: p.y - b.y }
  $('dragHint').hidden = true
  canvas.setPointerCapture(e.pointerId)
})
canvas.addEventListener('pointermove', (e) => {
  if (!grab) return
  const p = toCanvasPoint(e)
  pos.x = (p.x - grab.dx) / canvas.width
  pos.y = (p.y - grab.dy) / canvas.height
  // Store the clamped value so the bubble does not "stick" past the edge on the way back.
  const b = bubbleRect()
  pos.x = b.x / canvas.width
  pos.y = b.y / canvas.height
})
for (const type of ['pointerup', 'pointercancel'] as const) canvas.addEventListener(type, () => (grab = null))

/** Frames composited so far, to tell a stalled draw loop from a frozen camera. */
export let framesDrawn = 0

function draw() {
  framesDrawn++
  const W = canvas.width
  const H = canvas.height
  // Clear first: while the source has no decoded frame, drawImage(media) paints nothing
  // and the bubble would leave a trail.
  g.fillStyle = '#141225'
  g.fillRect(0, 0, W, H)
  g.drawImage(media, 0, 0, W, H)
  const { x, y, d } = bubbleRect()
  if (camera.readyState >= 2) {
    const cw = camera.videoWidth
    const ch = camera.videoHeight
    const side = Math.min(cw, ch)
    g.save()
    g.beginPath()
    g.ellipse(x + d / 2, y + d / 2, d / 2, d / 2, 0, 0, Math.PI * 2)
    g.clip()
    g.translate(x + d, y)
    g.scale(-1, 1)
    g.drawImage(camera, (cw - side) / 2, (ch - side) / 2, side, side, 0, 0, d, d)
    g.restore()
  } else {
    // Camera not open yet; show where it will land.
    g.beginPath()
    g.ellipse(x + d / 2, y + d / 2, d / 2, d / 2, 0, 0, Math.PI * 2)
    g.fillStyle = 'rgba(20,18,37,.55)'
    g.fill()
  }
  g.beginPath()
  g.ellipse(x + d / 2, y + d / 2, d / 2, d / 2, 0, 0, Math.PI * 2)
  g.lineWidth = Math.max(2, Math.round(d * 0.03))
  g.strokeStyle = '#fff'
  g.stroke()
  const startedAt = recordingStartedAt()
  if (startedAt) {
    const secs = Math.floor((performance.now() - startedAt) / 1000)
    timerEl.textContent = `● ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`
  }
  raf = requestAnimationFrame(draw)
}
