/**
 * Ripple distortion shaders — ported from the standalone "Testing Shader"
 * sandbox into the hero scene. Two-pass pipeline:
 *
 *   1. SIMULATION  (simulationVertex / simulationFragment)
 *      Runs a discrete 2D wave-equation step on a ping-pong render target.
 *      The R channel stores pressure, G channel stores velocity, BA store
 *      the spatial gradient (∂p/∂x, ∂p/∂y). Mouse position injects pressure
 *      into a small radius around the cursor every frame, and damping +
 *      stiffness terms keep the simulation stable. Wall-clamping copies the
 *      neighbour pressure across the canvas edges so ripples don't bounce.
 *
 *   2. OUTPUT      (outputVertex / outputFragment)
 *      Reads the 3D scene render (`textureB`) and uses the pressure
 *      gradients (`textureA.zw`) to displace the sample UVs — that's the
 *      visible "water on glass" distortion on top of the Motion lineup
 *      and the section-1 ring. A normal-from-gradient fakes a directional
 *      specular highlight so ripple peaks catch a sheen of light. Output
 *      is converted from linear → sRGB inline because we're using a
 *      RawShader-style ShaderMaterial without three.js's colorspace chunk.
 *
 * The shaders are intentionally identical to the Testing Shader except:
 *   • The output texture (`textureB`) is the live 3D scene composer
 *     buffer, not a JPG image.
 *   • The output fragment performs explicit linearToSRGB on its result so
 *     the post-effect lands correctly when written straight to the canvas
 *     (the renderer's outputColorSpace conversion is bypassed by the
 *     final pass).
 *   • Alpha is preserved from the source (3D scene) so transparent areas
 *     keep their CSS-backdrop showthrough; only the specular highlight
 *     adds opacity where ripples are bright.
 */

export const simulationVertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const simulationFragmentShader = /* glsl */ `
precision highp float;
uniform sampler2D textureA;
uniform vec2 mouse;
uniform vec2 resolution;
uniform float time;
uniform int frame;
varying vec2 vUv;

const float delta = 1.4;

void main() {
	vec2 uv = vUv;
	if (frame == 0) {
		gl_FragColor = vec4(0.0);
		return;
	}

	vec4 data = texture2D(textureA, uv);
	float pressure = data.x;
	float pVel = data.y;

	vec2 texelSize = 1.0 / resolution;
	float p_right = texture2D(textureA, uv + vec2( texelSize.x, 0.0)).x;
	float p_left  = texture2D(textureA, uv + vec2(-texelSize.x, 0.0)).x;
	float p_up    = texture2D(textureA, uv + vec2(0.0,  texelSize.y)).x;
	float p_down  = texture2D(textureA, uv + vec2(0.0, -texelSize.y)).x;

	// Wall clamps: copy the inside neighbour onto the edge so ripples don't
	// reflect or wrap.
	if (uv.x <= texelSize.x)        p_left  = p_right;
	if (uv.x >= 1.0 - texelSize.x)  p_right = p_left;
	if (uv.y <= texelSize.y)        p_down  = p_up;
	if (uv.y >= 1.0 - texelSize.y)  p_up    = p_down;

	// Discrete 2D wave-equation step.
	pVel += delta * (-2.0 * pressure + p_right + p_left) / 4.0;
	pVel += delta * (-2.0 * pressure + p_up    + p_down) / 4.0;

	pressure += delta * pVel;
	pVel     -= 0.005 * delta * pressure;

	pVel     *= 1.0 - 0.002 * delta;
	pressure *= 0.999;

	// Mouse injects pressure into a small radius. mouse.x == 0 means
	// "no pointer" (sentinel set on pointerleave) — skip injection.
	vec2 mouseUV = mouse / resolution;
	if (mouse.x > 0.0) {
		float dist = distance(uv, mouseUV);
		if (dist <= 0.02) {
			pressure += 2.0 * (1.0 - dist / 0.02);
		}
	}

	gl_FragColor = vec4(
		pressure,
		pVel,
		(p_right - p_left) / 2.0,
		(p_up    - p_down) / 2.0
	);
}
`;

export const outputVertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
	vUv = uv;
	gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

export const outputFragmentShader = /* glsl */ `
precision highp float;
uniform sampler2D textureA; // ripple simulation (R=pressure, G=velocity, B=∂p/∂x, A=∂p/∂y)
uniform sampler2D textureB; // 3D scene capture (linear-sRGB)
uniform float distortionAmount;
uniform float specularStrength;
varying vec2 vUv;

// Linear-sRGB → sRGB encoding. Three.js applies this automatically for
// chunked materials (ShaderMaterial that #include <colorspace_fragment>
// or built-in Mesh* materials), but a raw ShaderMaterial like this one
// needs to handle it inline so the canvas displays the right tones.
vec3 linearToSRGB(vec3 c) {
	vec3 a = 12.92 * c;
	vec3 b = 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055;
	return mix(a, b, step(0.0031308, c));
}

void main() {
	vec4 dataA = texture2D(textureA, vUv);

	// Pressure gradient becomes the UV displacement — bigger gradient =
	// bigger refraction. distortionAmount is exposed as a uniform so the
	// scene can ramp the strength up (s0 strong / s1 strong / exit fade).
	vec2 distortion = distortionAmount * dataA.zw;
	vec4 sceneColor = texture2D(textureB, vUv + distortion);

	// Fake normal from the same gradient. Adding a specular highlight
	// where ripples are most curved gives the surface a "wet glass" sheen.
	vec3 normal = normalize(vec3(-dataA.z * 2.0, 0.5, -dataA.w * 2.0));
	vec3 lightDir = normalize(vec3(-3.0, 10.0, 3.0));
	float specular = pow(max(0.0, dot(normal, lightDir)), 60.0) * specularStrength;

	vec3 lit = sceneColor.rgb + vec3(specular);
	float alpha = sceneColor.a + specular; // ripple highlights show even on transparent areas

	gl_FragColor = vec4(linearToSRGB(lit), clamp(alpha, 0.0, 1.0));
}
`;
