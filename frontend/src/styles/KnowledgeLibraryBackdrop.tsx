import { useColorScheme } from './useColorScheme'
import { Warp } from '@paper-design/shaders-react'
import { useReducedMotion } from './useReducedMotion'

export function KnowledgeLibraryBackdrop() {
  const dark = useColorScheme()
  const reducedMotion = useReducedMotion()
  const supportsWebGl2 = typeof window !== 'undefined' && 'WebGL2RenderingContext' in window

  return (
    <div className="knowledge-library__shader" aria-hidden="true">
      {supportsWebGl2 ? (
        <Warp
          className="knowledge-library__shader-canvas"
          colors={dark ? ['#20262b', '#34434f', '#566d81', '#414f5b'] : ['#f3f5f8', '#d7e0eb', '#8fa4bf', '#e8edf3']}
          distortion={0.12}
          fit="cover"
          frame={760}
          minPixelRatio={1}
          maxPixelCount={960 * 540}
          proportion={0.38}
          rotation={24}
          scale={1.3}
          shape="edge"
          shapeScale={0.82}
          softness={1}
          speed={reducedMotion ? 0 : 0.08}
          swirl={0.18}
          swirlIterations={3}
          style={{ position: 'absolute', inset: 0 }}
        />
      ) : null}
    </div>
  )
}
