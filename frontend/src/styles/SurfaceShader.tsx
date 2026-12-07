import { useEffect, useEffectEvent, useRef } from 'react'
import { isResolvedSchemeDark, prefersReducedMotion, subscribeToReducedMotion } from './appearanceSubscriptions'
import { useColorScheme } from './useColorScheme'
import { stormLightFragment } from './storm-light.glsl'

export type SkyPalette = readonly [high: string, main: string, mid: string, low: string]

const DARK_PALETTE: SkyPalette = ['#87909f', '#515b6d', '#343f52', '#202a3b']
const LIGHT_PALETTE: SkyPalette = ['#E8EAEE', '#CDD3D9', '#B7BDC9', '#8C94A4']
/** 原站写死的竖直取景。调小画面上抬，把 u_low 那条推出视野下沿；深色一律用这个值。 */
const BASE_YSHIFT = 0.09
const START_TIME = 20.75

function createSkyRenderer(gl: WebGLRenderingContext) {
  const program = gl.createProgram()
  if (!program) return
  const compiled: WebGLShader[] = []
  let buffer: WebGLBuffer | null = null
  let texture: WebGLTexture | null = null
  let bound = false

  const dispose = () => {
    // Lost contexts have already invalidated all their resources.
    if (gl.isContextLost()) return
    // Deleting the active program only flags it until it is unbound.
    if (bound) gl.useProgram(null)
    if (texture) gl.deleteTexture(texture)
    if (buffer) gl.deleteBuffer(buffer)
    compiled.forEach(shader => gl.deleteShader(shader))
    gl.deleteProgram(program)
  }
  const shaders = [
    [gl.VERTEX_SHADER, 'attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}'],
    [gl.FRAGMENT_SHADER, stormLightFragment],
  ] as const
  for (const [type, source] of shaders) {
    const shader = gl.createShader(type)
    if (!shader) { dispose(); return }
    compiled.push(shader)
    gl.shaderSource(shader, source); gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.bindAttribLocation(program, 0, 'p'); gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    if (!gl.isContextLost()) console.error(gl.getProgramInfoLog(program))
    dispose()
    return
  }

  buffer = gl.createBuffer()
  texture = gl.createTexture()
  if (!buffer || !texture) { dispose(); return }
  gl.useProgram(program)
  bound = true
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  const uniform = (name: string) => gl.getUniformLocation(program, name)
  gl.uniform1i(uniform('u_noise'), 0)
  gl.uniform1f(uniform('u_nscale'), .35 + .92 * 1.15)
  gl.uniform1f(uniform('u_warp'), .10 * .47)
  gl.uniform1f(uniform('u_wind'), 1 * .36)
  gl.uniform2f(uniform('u_dirv'), 1, 0)
  const colors = ['u_high', 'u_main', 'u_mid', 'u_low'].map(uniform)
  const yShiftUniform = uniform('u_yshift')
  const resolution = uniform('u_res'), clock = uniform('u_t')
  return {
    configure(palette: SkyPalette, yShift: number) {
      const noise = new Uint8Array(256 * 256 * 4)
      for (let i = 0; i < 256 * 256; i++) {
        const value = Math.random() * 256 | 0
        noise[i * 4] = value; noise[i * 4 + 1] = value; noise[i * 4 + 2] = value; noise[i * 4 + 3] = 255
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 256, 0, gl.RGBA, gl.UNSIGNED_BYTE, noise)
      colors.forEach((location, index) => {
        const color = parseInt(palette[index].slice(1), 16)
        gl.uniform3f(location, (color >> 16 & 255) / 255, (color >> 8 & 255) / 255, (color & 255) / 255)
      })
      gl.uniform1f(yShiftUniform, yShift)
    },
    draw(width: number, height: number, time: number) {
      gl.viewport(0, 0, width, height)
      gl.uniform2f(resolution, width, height); gl.uniform1f(clock, time)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    },
    dispose,
  }
}

/**
 * Sky 使用原站的着色器、随机灰度噪声、参数映射和时间步长。
 *
 * 叠色是线性加深（base + blend - 1），所以最暗处的下限是 main + low - 白：
 * 抬 main 比抬 low 更能提亮，但 mid 必须跟 main 拉开落差，挤到一起云就塌成雾。
 * 调用方可单独调整色板和速度；不传参数的页面保留原来的外观与运动。
 */
export function SurfaceShader({ className, lightPalette = LIGHT_PALETTE, lightYshift = BASE_YSHIFT, darkPalette = DARK_PALETTE, motionScale = 1 }: {
  className: string
  lightPalette?: SkyPalette
  lightYshift?: number
  darkPalette?: SkyPalette
  motionScale?: number
}) {
  const dark = useColorScheme()
  const ref = useRef<HTMLCanvasElement>(null)
  const syncAppearance = useRef<(() => void) | null>(null)
  const readAppearance = useEffectEvent(() => {
    // A restoration can happen before React commits the system-theme notification.
    const resolvedDark = isResolvedSchemeDark()
    return { palette: resolvedDark ? darkPalette : lightPalette, yShift: resolvedDark ? BASE_YSHIFT : lightYshift, motionScale }
  })

  useEffect(() => {
    const canvas = ref.current
    const gl = canvas?.getContext('webgl')
    // CSS is the fallback if WebGL cannot be opened; theme changes must not retry it.
    if (!canvas || !gl) return

    let renderer: ReturnType<typeof createSkyRenderer>
    let appearance: ReturnType<typeof readAppearance> | undefined
    let time = START_TIME
    let last: number | undefined
    let frame: number | null = null
    let reducedMotion = prefersReducedMotion()
    let contextLost = gl.isContextLost()

    const stopFrame = () => {
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
      last = undefined
    }
    const scheduleFrame = () => {
      if (frame === null && renderer && !document.hidden) {
        frame = requestAnimationFrame(draw)
      }
    }
    const draw = (now: number) => {
      frame = null
      if (!renderer || gl.isContextLost() || document.hidden) return
      if (last !== undefined && !reducedMotion) {
        time += .58 * 1.2 * (appearance?.motionScale ?? 1) * Math.min(.05, (now - last) / 1000)
      }
      last = now
      renderer.draw(canvas.width, canvas.height, time)
      if (!reducedMotion) scheduleFrame()
    }
    const restart = () => { stopFrame(); scheduleFrame() }
    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      const ratio = Math.min(3, window.devicePixelRatio || 1)
      const scale = Math.min(1, 2560 / Math.max(1, rect.width * ratio, rect.height * ratio))
      const width = Math.max(1, Math.round(rect.width * ratio * scale))
      const height = Math.max(1, Math.round(rect.height * ratio * scale))
      if (width === canvas.width && height === canvas.height) return false
      canvas.width = width
      canvas.height = height
      return true
    }
    const updateAppearance = (restored = false) => {
      if (!renderer || gl.isContextLost()) return
      const next = readAppearance()
      const changed = !appearance || next.yShift !== appearance.yShift || next.motionScale !== appearance.motionScale
        || next.palette.some((color, index) => color !== appearance?.palette[index])
      if (!restored && !changed) return
      if (changed) time = START_TIME
      appearance = next
      renderer.configure(next.palette, next.yShift)
      restart()
    }
    const initialize = () => {
      if (gl.isContextLost()) return
      renderer = createSkyRenderer(gl)
      reducedMotion = prefersReducedMotion()
      resize()
      updateAppearance(true)
    }
    const onContextLost = (event: Event) => {
      // Opt in to native restoration only for the live canvas owner.
      event.preventDefault()
      contextLost = true
      stopFrame()
      renderer = undefined
    }
    const onContextRestored = () => {
      if (!contextLost || gl.isContextLost()) return
      contextLost = false
      initialize()
    }

    canvas.addEventListener('webglcontextlost', onContextLost)
    canvas.addEventListener('webglcontextrestored', onContextRestored)
    const observer = new ResizeObserver(() => { if (resize()) restart() })
    observer.observe(canvas)
    // Sample on notification, not every animation frame. Polling the active
    // MediaQueryList can consume its pending change before React subscribers see it.
    const stopMotion = subscribeToReducedMotion(() => {
      const next = prefersReducedMotion()
      if (next === reducedMotion) return
      reducedMotion = next
      restart()
    })
    document.addEventListener('visibilitychange', restart)
    syncAppearance.current = updateAppearance
    initialize()

    return () => {
      syncAppearance.current = null
      stopFrame()
      canvas.removeEventListener('webglcontextlost', onContextLost)
      canvas.removeEventListener('webglcontextrestored', onContextRestored)
      observer.disconnect()
      stopMotion()
      document.removeEventListener('visibilitychange', restart)
      renderer?.dispose()
    }
  }, [])
  useEffect(() => { syncAppearance.current?.() }, [dark, lightPalette, lightYshift, darkPalette, motionScale])

  return <canvas ref={ref} className={className} data-renderer="feralui-sky" data-color-scheme={dark ? 'dark' : 'light'} aria-hidden="true"
    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', opacity: 1 }} />
}
