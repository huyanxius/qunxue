import { useColorScheme } from '../../styles/useColorScheme'
import { useReducedMotion } from '../../styles/useReducedMotion'
import { MeshGradient } from '@paper-design/shaders-react'
import './research-map-idle-shader.css'

export function ResearchMapIdleShader({
  colors = ['#f7f7f4', '#e8ede9', '#cbd6cf', '#ece5e1'],
  darkColors = ['#202621', '#39443b', '#596b5c', '#443e3b'],
}: { colors?: string[]; darkColors?: string[] }) {
  const dark = useColorScheme()
  const reducedMotion = useReducedMotion()
  const supportsWebGl2 = typeof window !== 'undefined' && 'WebGL2RenderingContext' in window

  if (!supportsWebGl2) return null

  return (
    <div aria-hidden="true" className="research-map__idle-shader">
      <MeshGradient
        className="research-map__idle-shader-canvas"
        colors={dark ? darkColors : colors}
        distortion={0.56}
        fit="cover"
        frame={980}
        grainMixer={0.05}
        grainOverlay={0.018}
        maxPixelCount={720 * 440}
        minPixelRatio={1}
        rotation={12}
        scale={1.05}
        speed={reducedMotion ? 0 : 0.16}
        swirl={0.13}
        style={{ position: 'absolute', inset: 0 }}
      />
    </div>
  )
}
