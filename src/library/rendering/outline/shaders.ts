import { Vector2, type IUniform } from "three";

/**
 * The post-processing targets are shared by every panel: they are sized to the largest panel drawn and each panel
 * renders into their bottom-left corner. Full-screen passes read that corner by scaling their uv by this (the
 * panel's size over the targets' size); the composer sets it before each panel's passes. Every full-screen
 * material holds this same uniform object, so one assignment reaches all of them.
 */
export const POST_UV_SCALE: IUniform<Vector2> = { value: new Vector2(1, 1) };

/** The uniforms with the shared uv scale added (after any UniformsUtils.clone, which would copy it). */
export function withPostUv<T extends Record<string, IUniform>>(uniforms: T): T & { uvScale: IUniform<Vector2> } {
  return Object.assign(uniforms, { uvScale: POST_UV_SCALE });
}

/** The vertex shader every full-screen pass uses: the quad's uv, scaled to the panel's corner of the targets. */
export const POST_VERTEX = `
  uniform vec2 uvScale;
  varying vec2 vUv;
  void main() {
    vUv = uv * uvScale;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

export const CopyShader = {
  uniforms: {
    tDiffuse: { value: null as any },
    opacity: { value: 1.0 },
  } as Record<string, IUniform>,

  vertexShader: POST_VERTEX,

  fragmentShader: [
    "uniform float opacity;",
    "uniform sampler2D tDiffuse;",
    "varying vec2 vUv;",
    "void main() {",
    "vec4 texel = texture2D( tDiffuse, vUv );",
    "gl_FragColor = opacity * texel;",
    "}",
  ].join("\n"),
} as const;

export const OutputShader = {
  name: "OutputShader",

  uniforms: {
    tDiffuse: { value: null },
    toneMappingExposure: { value: 1 },
  },

  vertexShader: /* glsl */ `
		precision highp float;

		uniform mat4 modelViewMatrix;
		uniform mat4 projectionMatrix;

		attribute vec3 position;
		attribute vec2 uv;
		uniform vec2 uvScale;

		varying vec2 vUv;

		void main() {

			vUv = uv * uvScale;
			gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );

		}`,

  fragmentShader: /* glsl */ `

		precision highp float;

		uniform sampler2D tDiffuse;

		#include <tonemapping_pars_fragment>
		#include <colorspace_pars_fragment>

		varying vec2 vUv;

		void main() {

			gl_FragColor = texture2D( tDiffuse, vUv );

			// tone mapping

			#ifdef LINEAR_TONE_MAPPING

				gl_FragColor.rgb = LinearToneMapping( gl_FragColor.rgb );

			#elif defined( REINHARD_TONE_MAPPING )

				gl_FragColor.rgb = ReinhardToneMapping( gl_FragColor.rgb );

			#elif defined( CINEON_TONE_MAPPING )

				gl_FragColor.rgb = CineonToneMapping( gl_FragColor.rgb );

			#elif defined( ACES_FILMIC_TONE_MAPPING )

				gl_FragColor.rgb = ACESFilmicToneMapping( gl_FragColor.rgb );

			#elif defined( AGX_TONE_MAPPING )

				gl_FragColor.rgb = AgXToneMapping( gl_FragColor.rgb );

			#elif defined( NEUTRAL_TONE_MAPPING )

				gl_FragColor.rgb = NeutralToneMapping( gl_FragColor.rgb );

			#elif defined( CUSTOM_TONE_MAPPING )

				gl_FragColor.rgb = CustomToneMapping( gl_FragColor.rgb );

			#endif

			// color space

			#ifdef SRGB_TRANSFER

				gl_FragColor = sRGBTransferOETF( gl_FragColor );

			#endif

		}`,
};