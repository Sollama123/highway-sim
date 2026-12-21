import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

/**
 * Filmic finishing pass (runs in linear HDR before OutputPass):
 * gentle saturation lift, warm shadow tint, animated grain and a soft
 * vignette — the cheap "photo mode" ingredients that sell dusk light
 * without any temporal cost. One fullscreen triangle, no textures.
 */
const FilmShader = {
  uniforms: {
    tDiffuse: { value: null },
    tTime: { value: 0 },
    uSaturation: { value: 1.07 },
    uVignette: { value: 0.34 },
    uGrain: { value: 0.016 },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform float tTime, uSaturation, uVignette, uGrain;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    void main() {
      vec3 col = texture2D(tDiffuse, vUv).rgb;
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(luma), col, uSaturation);
      // warm the shadows slightly (dusk bounce) without lifting blacks
      col += vec3(0.014, 0.006, 0.0) * (1.0 - clamp(luma, 0.0, 1.0));
      vec2 d = vUv - 0.5;
      float vig = 1.0 - uVignette * smoothstep(0.32, 0.95, dot(d, d) * 1.6);
      col *= vig;
      float g = hash(vUv * vec2(1920.0, 1080.0) + fract(tTime) * 371.0) - 0.5;
      col += g * uGrain * (0.35 + 0.65 * (1.0 - clamp(luma, 0.0, 1.0)));
      gl_FragColor = vec4(col, 1.0);
    }`,
};

export function createFilmPass() {
  const pass = new ShaderPass(FilmShader);
  return pass;
}
