import { Canvas, useFrame, useThree } from '@react-three/fiber'
import { useEffect, useMemo, useRef } from 'react'
import * as THREE from 'three'

export type FurMascotOptions = {
  shape?: 'blob' | 'round' | 'tall'
  primaryColor?: string
  secondaryColor?: string
  furLength?: number
  furDensity?: number
  furDirection?: number
  eyeSize?: number
  eyeX?: number
  eyeY?: number
  breathing?: boolean
  idle?: boolean
}

function sculptBlob(shape: NonNullable<FurMascotOptions['shape']>) {
  const geometry = new THREE.SphereGeometry(1, 96, 72)
  const position = geometry.getAttribute('position') as THREE.BufferAttribute
  const colors = new Float32Array(position.count * 4)
  const width = shape === 'tall' ? .82 : shape === 'round' ? .92 : 1
  const height = shape === 'tall' ? 1.06 : shape === 'round' ? .92 : .86
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), y = position.getY(i), z = position.getZ(i)
    const shoulder = .09 * Math.exp(-((x + .53) ** 2 + (y + .12) ** 2) * 8)
    const cheek = .07 * Math.exp(-((x - .62) ** 2 + (y - .17) ** 2) * 10)
    const lobe = .09 * Math.exp(-((x + .27) ** 2 + (y + .69) ** 2) * 9)
    const wobble = 1 + .035 * Math.sin(4 * Math.atan2(y, x) + .5) + shoulder + cheek + lobe
    const upperWidth = 1 + .075 * y
    const lowerDrop = .045 * Math.exp(-((x + .4) ** 2 + (y + .75) ** 2) * 10)
    position.setXYZ(i, x * width * wobble * upperWidth + .045 * y, Math.max(-.79, y * height * wobble + .035 * x - lowerDrop), z * .58 * wobble)
    colors[i * 4] = 1; colors[i * 4 + 1] = 1; colors[i * 4 + 2] = 1
    colors[i * 4 + 3] = z > .4 && y > -.1 && y < .36 ? .63 : 1
  }
  position.needsUpdate = true
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4))
  geometry.computeVertexNormals()
  geometry.computeBoundingSphere()
  return geometry
}

function shellMaterial(color: string, uniforms: Record<string, { value: number }>) {
  const material = new THREE.MeshStandardMaterial({ color, vertexColors: true, roughness: 1, metalness: 0, side: THREE.DoubleSide, transparent: false })
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms)
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        uniform float uTime, uLength, uDirection, uShells; varying float vLayer; varying float vFurA; varying vec3 vRest;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRest = position; vFurA = color.a;
        float layer = (float(gl_InstanceID) + 1.0) / uShells; vLayer = layer;
        float variation = .78 + .22 * sin(position.x * 41.0 + position.y * 29.0 + position.z * 17.0);
        float len = uLength * color.a * variation;
        transformed += normalize(objectNormal) * layer * len;
        transformed.y -= layer * layer * len * .29;
        transformed.x += layer * layer * len * uDirection * .55;
        transformed.xz += layer * layer * len * .045 * vec2(sin(uTime * 1.5 + position.y * 12.0), cos(uTime * 1.2 + position.x * 9.0));`)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uDensity; varying float vLayer; varying float vFurA; varying vec3 vRest;
        vec3 furHash(vec3 p) { p = fract(p * vec3(.1031, .103, .0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }`)
      .replace('#include <alphatest_fragment>', `#include <alphatest_fragment>
        if (vFurA < .02 || vLayer > vFurA * 1.14 + .04) discard;
        vec3 q = vRest * uDensity;
        vec3 cell = floor(q);
        float distanceToStrand = 9.0;
        for (int i = 0; i < 2; i++) for (int j = 0; j < 2; j++) for (int k = 0; k < 2; k++) {
          vec3 neighbor = cell + vec3(float(i), float(j), float(k));
          distanceToStrand = min(distanceToStrand, length(q - neighbor - furHash(neighbor) * .8));
        }
        if (distanceToStrand > .48 * (1.0 - vLayer * .78)) discard;`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb *= mix(.57, 1.17, vLayer);`)
  }
  material.customProgramCacheKey = () => 'navi-shell-fur-v1'
  return material
}

function Creature({ shape = 'blob', primaryColor = '#F04E45', secondaryColor = '#D7FF5E', furLength = .05, furDensity = 120, furDirection = 0, eyeSize = 1, eyeX = 0, eyeY = 0, breathing = true, idle = true }: FurMascotOptions) {
  const group = useRef<THREE.Group>(null)
  const shells = useRef<THREE.InstancedMesh>(null)
  const { camera } = useThree()
  const geometry = useMemo(() => sculptBlob(shape), [shape])
  const uniforms = useMemo(() => ({ uTime: { value: 0 }, uLength: { value: furLength }, uDensity: { value: furDensity }, uDirection: { value: furDirection }, uShells: { value: 28 } }), [])
  const bodyMaterial = useMemo(() => new THREE.MeshStandardMaterial({ color: primaryColor, roughness: 1, metalness: 0, vertexColors: true }), [])
  const furMaterial = useMemo(() => shellMaterial(primaryColor, uniforms), [])
  const eyeMaterial = useMemo(() => new THREE.MeshPhysicalMaterial({ color: '#100d10', roughness: .08, metalness: 0, clearcoat: 1, clearcoatRoughness: .04 }), [])
  useEffect(() => { bodyMaterial.color.set(primaryColor); furMaterial.color.set(primaryColor) }, [primaryColor, bodyMaterial, furMaterial])
  useEffect(() => { uniforms.uLength.value = furLength; uniforms.uDensity.value = furDensity; uniforms.uDirection.value = furDirection }, [furLength, furDensity, furDirection, uniforms])
  useEffect(() => {
    const mesh = shells.current
    if (!mesh) return
    const identity = new THREE.Matrix4()
    for (let i = 0; i < 28; i++) mesh.setMatrixAt(i, identity)
    mesh.instanceMatrix.needsUpdate = true
  }, [geometry])
  useEffect(() => () => geometry.dispose(), [geometry])
  useEffect(() => () => { bodyMaterial.dispose(); furMaterial.dispose(); eyeMaterial.dispose() }, [bodyMaterial, furMaterial, eyeMaterial])
  useFrame(({ clock }, delta) => {
    if (!group.current) return
    const t = clock.getElapsedTime()
    uniforms.uTime.value = t
    group.current.scale.setScalar(breathing ? 1 + .012 * Math.sin(t * 2.1) : 1)
    group.current.rotation.y = idle ? .045 * Math.sin(t * .6) : 0
    group.current.position.y = idle ? .012 * Math.sin(t * 1.1) : 0
    if (shells.current) shells.current.count = camera.position.distanceTo(group.current.position) < 3.6 ? 28 : 14
    void delta
  })
  return <group ref={group}>
    <mesh geometry={geometry} material={bodyMaterial} castShadow />
    <instancedMesh ref={shells} args={[geometry, furMaterial, 28]} frustumCulled={false} />
    {[-1, 1].map((side) => <group key={side} position={[side * (.27 + eyeX), .12 + eyeY, .69]}>
      <mesh scale={[.105 * eyeSize, .16 * eyeSize, .055]} material={eyeMaterial}><sphereGeometry args={[1, 20, 16]} /></mesh>
      <mesh position={[-.033 * eyeSize, .075 * eyeSize, .048]}><sphereGeometry args={[.016 * eyeSize, 12, 10]} /><meshBasicMaterial color="white" /></mesh>
    </group>)}
    <mesh position={[1.06, -.69, .04]}><sphereGeometry args={[.09, 20, 16]} /><meshStandardMaterial color={secondaryColor} roughness={.65} /></mesh>
  </group>
}

export function FurMascot3D({ width, height, ...options }: FurMascotOptions & { width?: number | string; height?: number | string }) {
  return <div style={{ width: width ?? '100%', height: height ?? '100%', minHeight: 1 }} aria-label="실시간 3D 털 캐릭터" role="img">
    <Canvas camera={{ position: [0, .05, 3.05], fov: 40 }} dpr={[1, 2]} gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}>
      <ambientLight intensity={.8} />
      <directionalLight position={[-3, 5, 5]} intensity={2.3} color="#fff8f4" />
      <directionalLight position={[4, 1, 2]} intensity={.8} color="#f3eaf9" />
      <directionalLight position={[0, 3, -3]} intensity={.9} color="#ffffff" />
      <Creature {...options} />
    </Canvas>
  </div>
}
