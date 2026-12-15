import { useEffect, useRef } from 'react';

const VERTEX_SHADER = `
attribute vec3 aPosition;
attribute vec3 aNormal;
uniform float uTime;
uniform vec2 uRotation;
varying vec3 vNormal;
varying vec3 vPosition;
varying vec3 vLight;
vec3 rotateOrb(vec3 value) {
  float rx = radians(uRotation.y) + uTime * 0.035;
  float ry = radians(uRotation.x) + sin(uTime * 0.2) * 0.045;
  vec3 rotatedX = vec3(
    value.x,
    value.y * cos(rx) - value.z * sin(rx),
    value.y * sin(rx) + value.z * cos(rx)
  );
  return vec3(
    rotatedX.x * cos(ry) + rotatedX.z * sin(ry),
    rotatedX.y,
    -rotatedX.x * sin(ry) + rotatedX.z * cos(ry)
  );
}
void main() {
  float drift = sin(uTime * 0.22) * 0.012;
  vec3 p = rotateOrb(aPosition) * (1.0 + drift);
  vNormal = normalize(rotateOrb(aNormal));
  vPosition = p;
  vLight = normalize(vec3(-0.48 + sin(uTime * 0.18) * 0.08, 0.72, 0.58));
  gl_Position = vec4(p.xy * 0.96, -p.z * 0.35, 1.0);
}`;

const FRAGMENT_SHADER = `
precision mediump float;
varying vec3 vNormal;
varying vec3 vPosition;
varying vec3 vLight;
void main() {
  vec3 n = normalize(vNormal);
  vec3 viewDir = normalize(vec3(0.0, 0.0, 1.0) - vPosition * 0.12);
  float facing = max(dot(n, viewDir), 0.0);
  float fresnel = pow(1.0 - facing, 2.25);
  float highlight = pow(max(dot(reflect(-vLight, n), viewDir), 0.0), 34.0);
  float broadLight = pow(max(dot(n, vLight), 0.0), 5.0);
  float rim = smoothstep(0.08, 0.9, fresnel);
  vec3 cyan = vec3(0.34, 0.83, 1.0);
  vec3 violet = vec3(0.58, 0.48, 1.0);
  vec3 rimColor = mix(cyan, violet, smoothstep(-0.45, 0.75, n.y));
  vec3 color = rimColor * (0.22 + rim * 0.78);
  color += vec3(0.78, 0.93, 1.0) * highlight * 0.95;
  color += cyan * broadLight * 0.12;
  float alpha = clamp(0.035 + rim * 0.54 + highlight * 0.72 + broadLight * 0.055, 0.0, 0.82);
  gl_FragColor = vec4(color, alpha);
}`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createSphere(latitudeBands = 36, longitudeBands = 56) {
  const vertices = [];
  const normals = [];
  for (let lat = 0; lat < latitudeBands; lat += 1) {
    const theta0 = (lat * Math.PI) / latitudeBands;
    const theta1 = ((lat + 1) * Math.PI) / latitudeBands;
    for (let lon = 0; lon < longitudeBands; lon += 1) {
      const phi0 = (lon * Math.PI * 2) / longitudeBands;
      const phi1 = ((lon + 1) * Math.PI * 2) / longitudeBands;
      const point = (theta, phi) => [
        Math.sin(theta) * Math.cos(phi),
        Math.cos(theta),
        Math.sin(theta) * Math.sin(phi),
      ];
      const a = point(theta0, phi0);
      const b = point(theta1, phi0);
      const c = point(theta1, phi1);
      const d = point(theta0, phi1);
      for (const p of [a, b, d, b, c, d]) {
        vertices.push(...p);
        normals.push(...p);
      }
    }
  }
  return {
    vertices: new Float32Array(vertices),
    normals: new Float32Array(normals),
    count: vertices.length / 3,
  };
}

export default function SynnexOrbGlassScene() {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const gl = canvas.getContext('webgl', {
      alpha: true,
      antialias: true,
      powerPreference: 'low-power',
      premultipliedAlpha: false,
    });
    if (!gl) {
      const body = canvas.parentElement;
      if (body) body.dataset.webglFallback = 'true';
      return undefined;
    }

    const vertexShader = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vertexShader || !fragmentShader) {
      if (vertexShader) gl.deleteShader(vertexShader);
      if (fragmentShader) gl.deleteShader(fragmentShader);
      const body = canvas.parentElement;
      if (body) body.dataset.webglFallback = 'true';
      return undefined;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vertexShader);
      gl.deleteShader(fragmentShader);
      const body = canvas.parentElement;
      if (body) body.dataset.webglFallback = 'true';
      return undefined;
    }
    gl.attachShader(program, vertexShader);
    gl.attachShader(program, fragmentShader);
    gl.linkProgram(program);
    gl.deleteShader(vertexShader);
    gl.deleteShader(fragmentShader);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      const body = canvas.parentElement;
      if (body) body.dataset.webglFallback = 'true';
      return undefined;
    }

    const body = canvas.parentElement;
    if (body) delete body.dataset.webglFallback;
    const sphere = createSphere();
    const positionBuffer = gl.createBuffer();
    const normalBuffer = gl.createBuffer();
    if (!positionBuffer || !normalBuffer) {
      if (positionBuffer) gl.deleteBuffer(positionBuffer);
      if (normalBuffer) gl.deleteBuffer(normalBuffer);
      gl.deleteProgram(program);
      if (body) body.dataset.webglFallback = 'true';
      return undefined;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, sphere.vertices, gl.STATIC_DRAW);
    const positionLocation = gl.getAttribLocation(program, 'aPosition');
    gl.enableVertexAttribArray(positionLocation);
    gl.vertexAttribPointer(positionLocation, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, normalBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, sphere.normals, gl.STATIC_DRAW);
    const normalLocation = gl.getAttribLocation(program, 'aNormal');
    gl.enableVertexAttribArray(normalLocation);
    gl.vertexAttribPointer(normalLocation, 3, gl.FLOAT, false, 0, 0);

    const timeLocation = gl.getUniformLocation(program, 'uTime');
    const rotationLocation = gl.getUniformLocation(program, 'uRotation');
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
    let frame = 0;
    let lastFrame = 0;
    let elapsed = 0;
    let disposed = false;

    const resize = () => {
      const bounds = canvas.getBoundingClientRect();
      const ratio = Math.min(window.devicePixelRatio || 1, 1.5);
      const width = Math.max(1, Math.round(bounds.width * ratio));
      const height = Math.max(1, Math.round(bounds.height * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
        gl.viewport(0, 0, width, height);
      }
    };

    const draw = (timestamp) => {
      if (disposed) return;
      if (timestamp - lastFrame < 32) {
        frame = window.requestAnimationFrame(draw);
        return;
      }
      if (!reducedMotion && lastFrame) elapsed += Math.min(timestamp - lastFrame, 64) / 1000;
      lastFrame = timestamp;
      resize();
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LEQUAL);
      gl.useProgram(program);
      gl.uniform1f(timeLocation, elapsed);
      const body = canvas.parentElement;
      const rotationX = Number.parseFloat(body?.style.getPropertyValue('--orb-drag-rotate-x')) || 0;
      const rotationY = Number.parseFloat(body?.style.getPropertyValue('--orb-drag-rotate-y')) || 0;
      gl.uniform2f(rotationLocation, rotationX, rotationY);
      gl.drawArrays(gl.TRIANGLES, 0, sphere.count);
      frame = window.requestAnimationFrame(draw);
    };

    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(resize)
      : null;
    observer?.observe(canvas);
    frame = window.requestAnimationFrame(draw);

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
      if (body) delete body.dataset.webglFallback;
      gl.deleteBuffer(positionBuffer);
      gl.deleteBuffer(normalBuffer);
      gl.deleteProgram(program);
    };
  }, []);

  return <canvas ref={canvasRef} className="ai-orb-webgl-glass" aria-hidden="true" />;
}
