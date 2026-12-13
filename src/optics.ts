import * as T from 'three'
import { NodeMaterial, QuadMesh, type WebGPURenderer } from 'three/webgpu'
import {
  Fn, If, Loop, abs, atan, clamp, cos, cross, dot, exp, float, floor, fract, inverseSqrt, ivec2,
  length, mat2, mat3, max, min, mix, normalize, pow, round, sRGBTransferOETF,
  screenCoordinate, select, sin, smoothstep, step, texture, textureLoad, uniform,
  uv, vec2, vec3, vec4, viewportSize
} from 'three/tsl'
import { sunDir, summerSun, nose, trainLength } from './daylight'
import { transit, reveal, collapse } from './transit'
import { createTimeFrontTSL } from './chronology'
import { createShallowsTSL, reflectionView } from './water'
import { ripples } from './waterline'
import { gpuReady, uploadCanvases } from './startup'
import type { AgeMaps } from './patina'

function makeTarget(useRG11B10:boolean, depthBuffer=false, alpha=false) {
  const rg11=!alpha && useRG11B10
  return new T.RenderTarget(1,1,{
    depthBuffer,samples:depthBuffer?4:0,
    format:rg11?T.RGBFormat:T.RGBAFormat,
    type:rg11?T.UnsignedInt101111Type:T.HalfFloatType,
    storeMultisampledColorBuffer:false,
    storeMultisampledDepthBuffer:depthBuffer
  })
}

type World={scene:T.Scene,sun:T.DirectionalLight}
export function optics(renderer:WebGPURenderer, camera:T.PerspectiveCamera, current:World, future:World, weather:AgeMaps) {
  const useRG11B10=renderer.hasFeature('rg11b10ufloat-renderable')
  // Scene targets render transparent glass and additive particles, which require
  // an alpha output channel in WebGPU render pipelines.
  const frame=makeTarget(useRG11B10,true,true)
  // Floating-point depth keeps centimetre-scale detail on the far skyline.
  frame.depthTexture=new T.DepthTexture(1,1,T.FloatType)
  // Resolve 4x MSAA depth once into a 1x R32F linear view-depth buffer (-p.z)
  // so AO, SSR, shafts and motion blur get 4x better cache density and skip
  // per-tap 4x4 matrix unprojection.
  const linearZ=new T.RenderTarget(1,1,{
    depthBuffer:false,samples:0,format:T.RedFormat,type:T.FloatType,
    minFilter:T.NearestFilter,magFilter:T.NearestFilter
  })
  // Half-resolution AO target storing [ao, linearZ] for depth-aware bilateral upsampling.
  const aoRT=new T.RenderTarget(1,1,{
    depthBuffer:false,samples:0,format:T.RGFormat,type:T.HalfFloatType,
    minFilter:T.NearestFilter,magFilter:T.NearestFilter
  })
  // Quarter-resolution volumetric shafts target storing [shaftRGB, linearZ] for bilateral upsampling.
  const rays=new T.RenderTarget(1,1,{
    depthBuffer:false,samples:0,format:T.RGBAFormat,type:T.HalfFloatType,
    minFilter:T.NearestFilter,magFilter:T.NearestFilter
  })
  const blur=Array.from({length:5},()=>makeTarget(useRG11B10))
  const flooded=makeTarget(useRG11B10,false,true)
  const present=makeTarget(useRG11B10,false,true)
  const ruins=makeTarget(useRG11B10,false,true)

  const px=uniform(new T.Vector2())
  const res=uniform(new T.Vector2(1,1))
  const maxCoord=uniform(new T.Vector2(0,0))
  const aoRes=uniform(new T.Vector2(1,1))
  const aoMaxCoord=uniform(new T.Vector2(0,0))
  const raysRes=uniform(new T.Vector2(1,1))
  const raysMaxCoord=uniform(new T.Vector2(0,0))
  const projScale=uniform(new T.Vector2(1,1))
  const unproject=uniform(camera.projectionMatrixInverse)
  const cameraWorld=uniform(camera.matrixWorld)
  const sunDirU=uniform(sunDir.clone())
  const shadowTex=texture(current.sun.shadow.map!.depthTexture!)
  const worldToSun=uniform(current.sun.shadow.matrix.clone())
  const abandoned=uniform(0)
  const toSRGB=uniform(1)

  const downTexel=uniform(new T.Vector2())
  const downFrame=texture(frame.texture)

  const sunStartU=uniform(new T.Vector3())
  const viewToSunU=uniform(new T.Matrix3())
  const sunDirViewU=uniform(new T.Vector3())
  const sunMat3=new T.Matrix3(), camMat3=new T.Matrix3(), currentVP=new T.Matrix4()
  const hasMotionU=uniform(1)

  const previous=new T.Matrix4(), screenSun=new T.Vector3()
  const timeU=uniform(0)
  const motionU=uniform(0)
  const exposureU=uniform(1.08)
  const sunUV=uniform(screenSun)
  const previousView=uniform(previous)
  const deltaU=uniform(0)
  const still=new T.Vector4(-1,0,0,0)
  const transitU=uniform(still.clone())

  const rtUV=(u:any)=>vec2(u.x,u.y.oneMinus())
  const stNode=()=>vec2(uv().x,uv().y.oneMinus())
  const fragCoord=()=>vec2(screenCoordinate.x,viewportSize.y.sub(screenCoordinate.y))
  const noise=(p:any)=>fract(fract(dot(p,vec2(.06711056,.00583715))).mul(52.9829189))

  const readLinearZ=(u:any)=>{
    const c=clamp(floor(vec2(u.x,u.y.oneMinus()).mul(res)),vec2(0),maxCoord)
    return textureLoad(linearZ.texture,ivec2(c)).r
  }

  const point=Fn(([u]:[any])=>{
    const d=readLinearZ(u)
    return vec3(u.mul(2).sub(1).mul(projScale).mul(d),d.negate())
  })

  const ambientOcclusion=Fn(([u,p]:[any,any])=>{
    const out=float(1).toVar()
    const pz=p.z.negate()
    If(pz.lessThanEqual(40),()=>{
      const c0=floor(vec2(u.x,u.y.oneMinus()).mul(res))
      const baseProj=u.mul(2).sub(1).mul(projScale)
      const projStep=px.mul(2).mul(projScale)
      const tapDelta=(off:any)=>{
        const cc=clamp(c0.add(vec2(off.x,off.y.negate())),vec2(0),maxCoord)
        const z=textureLoad(linearZ.texture,ivec2(cc)).r
        return vec3(baseProj.add(off.mul(projStep)).mul(z).sub(p.xy),pz.sub(z))
      }
      const a=tapDelta(vec2(1,0))
      const b=tapDelta(vec2(-1,0)).negate()
      const c=tapDelta(vec2(0,1))
      const d=tapDelta(vec2(0,-1)).negate()
      const dx=select(abs(a.z).lessThan(abs(b.z)),a,b)
      const dy=select(abs(c.z).lessThan(abs(d.z)),c,d)
      const normal=normalize(cross(dx,dy))
      const angle=noise(fragCoord()).mul(6.283)
      const dir=vec2(cos(angle),sin(angle)).toVar()
      const occ=float(0).toVar()
      const rScaled=min(128,float(.38).div(pz.mul(px.y))).mul(1/324)
      const turn=mat2(-.73737,.67549,-.67549,-.73737)
      Loop(18,({i})=>{
        const t=float(i).add(.5)
        const off=round(dir.mul(float(1.5).add(rScaled.mul(t).mul(t))))
        const v=tapDelta(off)
        const dist2=dot(v,v)
        const horizon=max(0,dot(normal,v).mul(inverseSqrt(max(dist2,1e-8))).sub(.075))
        occ.addAssign(horizon.mul(max(0,float(1).sub(dist2.mul(3)))))
        dir.assign(turn.mul(dir))
      })
      out.assign(clamp(float(1).sub(occ.mul(.128)),.34,1))
    })
    return out
  })

  const sampleBilateralAO=Fn(([u,pz]:[any,any])=>{
    const f=vec2(u.x,u.y.oneMinus()).mul(aoRes).sub(.5)
    const base=floor(f)
    const frac=clamp(f.sub(base),vec2(0),vec2(1))
    const invDepth=float(1).div(max(pz,.15))
    const sumAO=float(0).toVar()
    const sumW=float(0).toVar()
    const accum=(ox:number,oy:number,sw:any)=>{
      const ic=ivec2(clamp(base.add(vec2(ox,oy)),vec2(0),aoMaxCoord))
      const s=textureLoad(aoRT.texture,ic)
      const dz=abs(s.g.sub(pz)).mul(invDepth)
      const w=sw.div(float(.002).add(dz.mul(dz).mul(180)))
      sumAO.addAssign(s.r.mul(w))
      sumW.addAssign(w)
    }
    const fx=frac.x, fy=frac.y, ifx=fx.oneMinus(), ify=fy.oneMinus()
    accum(0,0,ifx.mul(ify))
    accum(1,0,fx.mul(ify))
    accum(0,1,ifx.mul(fy))
    accum(1,1,fx.mul(fy))
    return sumAO.div(sumW)
  })

  const contact=Fn(([pixel,u,p]:[any,any,any])=>{
    const luma=dot(pixel,vec3(.33))
    const out=pixel.toVar()
    const pz=p.z.negate()
    If(luma.lessThan(1).and(pz.lessThanEqual(40)),()=>{
      const ao=sampleBilateralAO(u,pz)
      out.assign(pixel.mul(mix(ao,1,smoothstep(.35,1,luma))))
    })
    return out
  })

  function quad(fragmentNode:any) {
    const material=new NodeMaterial()
    material.depthTest=false
    material.depthWrite=false
    material.fog=false
    material.fragmentNode=fragmentNode
    return new QuadMesh(material)
  }

  const lod0=float(0)
  // Linearise 4x MSAA depth once into a 1x R32F texture (-viewZ).
  const resolveZ=quad(Fn(()=>{
    const z=texture(frame.depthTexture!,uv()).r
    const h=unproject.mul(vec4(0,0,z,1))
    return vec4(h.z.negate().div(h.w),0,0,1)
  })())

  // Half-resolution 18-tap horizon AO pass storing [ao, linearZ].
  const aoPass=quad(Fn(()=>{
    const u=stNode()
    const p=point(u)
    const ao=ambientOcclusion(u,p)
    return vec4(ao,p.z.negate(),0,1)
  })())

  // Volumetric shafts pass
  const volume=quad(Fn(()=>{
    const p=point(stNode())
    const len=length(p)
    const d=min(39,len)
    const viewLocal=p.div(max(len,.0001))
    const stepSun:any=vec3(viewToSunU.mul(viewLocal)).mul(d.div(32))
    const u=sunStartU.add(stepSun.mul(noise(fragCoord()))).toVar()
    const lit=float(0).toVar()
    Loop(32,()=>{
      const cmp:any=shadowTex.sample(u.xy).compare(u.z)
      lit.addAssign(cmp)
      u.addAssign(stepSun)
    })
    const phase=float(1).div(float(.056).add(max(0,float(1).sub(dot(viewLocal,sunDirViewU)))))
    const fog=lit.div(32).mul(d).mul(float(.00052).add(phase.mul(.0004)))
    return vec4(mix(vec3(1,.557,.187),vec3(.94,.98,.89),abandoned).mul(fog),p.z.negate())
  })())

  // Bloom downsample passes (separate first-stage threshold to avoid per-tap branch on levels 1..4)
  const makeBlur=(threshold:boolean)=>quad(Fn(()=>{
    const baseUV=uv()
    const tap=(offset:any)=>{
      const raw=downFrame.sample(baseUV.add(offset.mul(downTexel))).level(lod0).rgb
      return threshold?max(min(raw,vec3(9)).sub(.69),vec3(0)):raw
    }
    const total=tap(vec2(0)).mul(4).toVar()
    for(const [dx,dy] of [[1,-1],[1,1],[-1,-1],[-1,1]]){
      total.addAssign(tap(vec2(dx*.95,dy*.95)).mul(2).add(tap(vec2(dx*2.16,dy*2.16))))
    }
    return vec4(total.div(16),1)
  })())
  const blurFirst=makeBlur(true)
  const blurNext=makeBlur(false)

  const reflected=reflectionView(weather.bank,useRG11B10)
  const dryTex=texture(frame.texture)
  const water=quad(createShallowsTSL({
    st:stNode(),point,readLinearZ,contact,rtUV,cameraWorld,projScale,sunDir:sunDirU,shadowTex,worldToSun,
    time:timeU,erosion:weather.erosion,bank:weather.bank,waves:weather.waves,steps:ripples,
    trackMirror:reflected.trackMirror,puddleMirror:reflected.puddleMirror,
    stationProbe:future.scene.environment!,dry:dryTex
  }))

  const sceneHDR=texture(frame.texture)
  const blurTex=blur.map(rt=>texture(rt.texture))

  const sampleBilateralVolume=Fn(([u,pz]:[any,any])=>{
    const f=vec2(u.x,u.y.oneMinus()).mul(raysRes).sub(.5)
    const base=floor(f)
    const frac=clamp(f.sub(base),vec2(0),vec2(1))
    const invDepth=float(1).div(max(pz,.5))
    const sumRGB=vec3(0).toVar()
    const sumW=float(0).toVar()
    const accum=(ox:number,oy:number,sw:any)=>{
      const ic=ivec2(clamp(base.add(vec2(ox,oy)),vec2(0),raysMaxCoord))
      const s=textureLoad(rays.texture,ic)
      const dz=abs(s.a.sub(pz)).mul(invDepth)
      const w=sw.div(float(.004).add(dz.mul(dz).mul(120)))
      sumRGB.addAssign(s.rgb.mul(w))
      sumW.addAssign(w)
    }
    const fx=frac.x, fy=frac.y, ifx=fx.oneMinus(), ify=fy.oneMinus()
    accum(0,0,ifx.mul(ify))
    accum(1,0,fx.mul(ify))
    accum(0,1,ifx.mul(fy))
    accum(1,1,fx.mul(fy))
    return sumRGB.div(sumW)
  })

  // Camera film pass
  const expose=Fn(([u,pos,center]:[any,any,any])=>{
    const world=cameraWorld.mul(vec4(pos,1)).xyz.toVar()
    const onCar=abandoned.lessThan(.5)
      .and(abs(world.x.add(5.99)).lessThan(1.55))
      .and(world.z.lessThan(nose))
      .and(world.z.greaterThan(nose.sub(trainLength)))
      .and(world.y.greaterThan(-.9))
      .and(world.y.lessThan(3.99))
    If(onCar,()=>{world.z.subAssign(transit.velocity.mul(deltaU))})
    const before=previousView.mul(vec4(world,1))
    const velocity=u.sub(before.xy.div(before.w).mul(.5).add(.5))
    const smear=velocity.mul(min(.72,float(.006).div(max(.001,deltaU)))).toVar()
    const extent=length(smear.div(px))
    const out=center.toVar()
    If(extent.greaterThanEqual(1).and(before.w.greaterThanEqual(.01)),()=>{
      smear.mulAssign(min(1,float(11).div(extent)))
      const sum=vec3(0).toVar()
      const n=float(0).toVar()
      const invPosZ=float(1).div(pos.z.negate())
      Loop(7,({i})=>{
        const q=u.add(smear.mul(float(i).sub(3).mul(.16667)))
        const w=smoothstep(.01,.15,abs(readLinearZ(q).mul(invPosZ).sub(1))).oneMinus()
        sum.addAssign(sceneHDR.sample(rtUV(q)).level(lod0).rgb.mul(w))
        n.addAssign(w)
      })
      out.assign(mix(center,sum.div(max(n,1)),smoothstep(1,3.5,extent).mul(.76)))
    })
    return out
  })

  const sunlight=Fn(([u]:[any])=>{
    const out=vec3(0).toVar()
    If(sunUV.z.greaterThanEqual(.01).and(max(abs(sunUV.x.sub(.5)),abs(sunUV.y.sub(.5))).lessThanEqual(.49)),()=>{
      const amount=float(0).toVar()
      for(let i=0;i<5;i++){
        const tap=vec2(Math.cos(i*1.257)*.004,Math.sin(i*1.257)*.004)
        const d=readLinearZ(sunUV.xy.add(tap))
        amount.addAssign(step(392,d).mul(.2))
      }
      const r=u.sub(sunUV.xy).mul(vec2(px.y.div(px.x),1))
      const l=length(r)
      const a=atan(r.y,r.x)
      const star=pow(abs(cos(a.mul(5).add(.325))),68).mul(exp(l.mul(-47)))
      const ghost=u.sub(.5).add(sunUV.xy.sub(.5).mul(.64))
      const gl=length(ghost)
      const ring=smoothstep(.048,.072,gl).mul(smoothstep(.072,.085,gl).oneMinus())
      const halo=vec3(1,.462,.104).mul(exp(l.mul(-4.9)).mul(.128).add(exp(l.mul(-24)).mul(.52))).add(vec3(1,.77,.47).mul(star).mul(3.4))
      out.assign(halo.add(vec3(.002,.003,.001).mul(ring)).mul(amount))
    })
    return out
  })

  const shoulder=Fn(([xIn]:[any])=>{
    const x0=max(xIn.sub(.004),vec3(0))
    const y=dot(x0,vec3(.24,.68,.08))
    const x=mix(x0,vec3(y),smoothstep(1,4,y).mul(.09))
    const f=x.mul(x.mul(2.46).add(.04)).div(x.mul(x.mul(2.43).add(.76)).add(.147))
    return clamp(f,0,1)
  })

  const film=quad(Fn(()=>{
    const st=stNode()
    const lens=st.mul(2).sub(1)
    const r2=dot(lens,lens)
    const warped=lens.mul(float(.935).add(r2.mul(.032)))
    const u=warped.mul(.5).add(.5).toVar()
    const ca=warped.mul(r2).mul(float(.00037).add(motionU.mul(.00014))).toVar()
    const night=transitU.y
    const pulse=float(0).toVar()
    If(transitU.x.greaterThan(0),()=>{
      const beat=transitU.x.sub(reveal)
      const snap=transitU.x.sub(collapse)
      const age=select(beat.greaterThan(6),snap,beat)
      const source=select(sunUV.z.greaterThan(.04),clamp(sunUV.xy,vec2(-.3),vec2(1.3)),vec2(.5))
      const radial=u.sub(source)
      const r=length(radial.mul(vec2(px.y.div(px.x),1)))
      const wave=r.sub(age.mul(2.76)).mul(11)
      pulse.assign(smoothstep(-.16,.012,age).mul(exp(max(0,age).mul(-6.8))))
      const shell=exp(abs(wave).negate()).mul(smoothstep(-.04,.06,age)).mul(smoothstep(.27,.82,age).oneMinus())
      u.addAssign(radial.mul(shell).mul(.024).add(lens.mul(pulse).mul(.011)).sub(lens.mul(transitU.z).mul(.008)))
      ca.addAssign(radial.mul(shell).mul(.008).add(lens.mul(pulse).mul(.003)))
    })
    const uvRT=rtUV(u)
    const centerSample=sceneHDR.sample(uvRT).level(lod0)
    const pixel=vec3(
      sceneHDR.sample(rtUV(u.add(ca))).level(lod0).r,
      centerSample.g,
      sceneHDR.sample(rtUV(u.sub(ca))).level(lod0).b
    ).toVar()
    const p=point(u).toVar()
    If(hasMotionU.greaterThan(.5),()=>{pixel.assign(expose(u,p,pixel))})
    If(abandoned.lessThan(.5),()=>{pixel.assign(contact(pixel,u,p))})
    const flare=blurTex[0].sample(uvRT).level(lod0).rgb.mul(.25)
      .add(blurTex[1].sample(uvRT).level(lod0).rgb.mul(.23))
      .add(blurTex[2].sample(uvRT).level(lod0).rgb.mul(.22))
      .add(blurTex[3].sample(uvRT).level(lod0).rgb.mul(.3))
      .add(blurTex[4].sample(uvRT).level(lod0).rgb.mul(.35))
    const beam=sampleBilateralVolume(u,p.z.negate())
    const voidMask=float(0).toVar()
    If(night.greaterThan(0),()=>{
      const view=normalize(vec3(mat3(cameraWorld).mul(p)))
      const center=normalize(sunDirU.add(vec3(.041,.061,.03).mul(transitU.z)))
      voidMask.assign(night.mul(smoothstep(.099,.143,length(view.sub(center)).div(max(.001,transitU.z))).oneMinus()))
    })
    const bloomGain=float(.105).add(night.mul(.046)).sub(abandoned.mul(.042))
    const beamTint=mix(vec3(float(1).sub(abandoned.mul(.18))),vec3(.42,.17,.074).mul(transitU.z),night)
    pixel.addAssign(float(1).sub(voidMask.mul(.94)).mul(flare.mul(bloomGain).add(beam.mul(beamTint))))
    pixel.addAssign(night.oneMinus().mul(sunlight(u)).mul(mix(vec3(1),vec3(.71,1.26,2.1),abandoned)).add(vec3(.19,.154,.102).mul(pulse)))
    pixel.mulAssign(float(1).sub(float(.204).sub(abandoned.mul(.095)).mul(r2)))
    const tone=shoulder(pixel.mul(exposureU)).toVar()
    const luma=dot(tone,vec3(.23,.69,.08))
    tone.assign(mix(vec3(luma),tone,mix(.868,1.086,abandoned)))
    tone.mulAssign(mix(vec3(1),mix(vec3(.78,.996,1.17),vec3(1.014,1.005,.978),smoothstep(.03,.55,luma)),abandoned))
    tone.addAssign(vec3(.0015,.006,.012).add(vec3(.006,.012,.013).mul(abandoned)).mul(smoothstep(0,.32,luma).oneMinus()))
    const linearOut=max(tone,vec3(0))
    const depth=select(abandoned.greaterThan(.5),centerSample.a,max(1,p.z.negate()))
    const srgbOut:any=sRGBTransferOETF(linearOut)
    const encoded:any=select(toSRGB.greaterThan(.5),srgbOut,linearOut)
    const grain=noise(fragCoord().add(fract(timeU.mul(13)).mul(243))).sub(.5)
    const finalRGB=encoded.add(grain.mul(float(.025).sub(luma.mul(.012)).sub(abandoned.mul(.009))))
    return vec4(finalRGB,depth)
  })())

  const crossing=quad(createTimeFrontTSL(
    stNode(),rtUV,present.texture,ruins.texture,weather.erosion,transit.age,timeU
  ))

  function renderWorld(world:World,output:T.RenderTarget|null) {
    const after=world===future
    sunDirU.value.copy(after?summerSun:sunDir)
    shadowTex.value=world.sun.shadow.map!.depthTexture!
    worldToSun.value.copy(world.sun.shadow.matrix)
    transitU.value.copy(after?still:transit.field.value)
    abandoned.value=after?1:0
    exposureU.value=after?1.15:1.08
    toSRGB.value=output===null?1:0
    projScale.value.set(camera.projectionMatrixInverse.elements[0],camera.projectionMatrixInverse.elements[5])
    // Precompute view-space sun projection and motion flag once on CPU.
    screenSun.copy(sunDirU.value).transformDirection(camera.matrixWorldInverse)
    sunDirViewU.value.copy(screenSun)
    const depth=-screenSun.z
    screenSun.applyMatrix4(camera.projectionMatrix).multiplyScalar(.5).addScalar(.5)
    screenSun.z=depth
    sunStartU.value.setFromMatrixPosition(camera.matrixWorld).applyMatrix4(worldToSun.value)
    sunStartU.value.y=1-sunStartU.value.y
    sunMat3.setFromMatrix4(worldToSun.value)
    camMat3.setFromMatrix4(camera.matrixWorld)
    viewToSunU.value.multiplyMatrices(sunMat3,camMat3)
    const ve=viewToSunU.value.elements
    ve[1]=-ve[1];ve[4]=-ve[4];ve[7]=-ve[7]
    currentVP.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
    let moved=false
    for(let i=0;i<16;i++)if(currentVP.elements[i]!==previous.elements[i]){moved=true;break}
    hasMotionU.value=moved||(!after&&transit.running&&transit.velocity.value!==0)?1:0
    renderer.setRenderTarget(frame)
    renderer.render(world.scene,camera)
    renderer.setRenderTarget(linearZ)
    resolveZ.render(renderer)
    renderer.setRenderTarget(aoRT)
    aoPass.render(renderer)
    if(after){
      reflected.draw(renderer,world.scene,camera,timeU.value)
      renderer.setRenderTarget(flooded)
      water.render(renderer)
    }
    renderer.setRenderTarget(rays)
    volume.render(renderer)
    const radiance=after?flooded:frame
    sceneHDR.value=radiance.texture
    let src=radiance
    for(const rt of blur) {
      downTexel.value.set(1/src.width,1/src.height)
      downFrame.value=src.texture
      renderer.setRenderTarget(rt)
      ;(src===radiance?blurFirst:blurNext).render(renderer)
      src=rt
    }
    renderer.setRenderTarget(output)
    film.render(renderer)
  }

  return {
    resize(w:number,h:number) {
      const scale=Math.min(1.6,window.devicePixelRatio,Math.sqrt(3500000/(w*h)))
      const width=Math.ceil(w*scale), height=Math.ceil(h*scale)
      renderer.setSize(width,height,false)
      px.value.set(1/width,1/height)
      res.value.set(width,height)
      maxCoord.value.set(width-1,height-1)
      const aoW=Math.ceil(width/2), aoH=Math.ceil(height/2)
      aoRes.value.set(aoW,aoH)
      aoMaxCoord.value.set(aoW-1,aoH-1)
      aoRT.setSize(aoW,aoH)
      for(const rt of [frame,linearZ,present,ruins,flooded])rt.setSize(width,height)
      reflected.track.setSize(Math.ceil(width*.75),Math.ceil(height*.75))
      reflected.puddle.setSize(Math.ceil(width*.54),Math.ceil(height*.54))
      const raysW=Math.ceil(width/4), raysH=Math.ceil(height/4)
      raysRes.value.set(raysW,raysH)
      raysMaxCoord.value.set(raysW-1,raysH-1)
      rays.setSize(raysW,raysH)
      blur.forEach((rt,i)=>rt.setSize(Math.max(1,width>>(i+1)),Math.max(1,height>>(i+1))))
    },
    async prepare(progress:(step:number)=>void){
      renderer.setRenderTarget(frame)
      const canvases=uploadCanvases(renderer,current.scene)
      await renderer.compileAsync(current.scene,camera)
      await renderer.compileAsync(future.scene,camera)
      renderer.setRenderTarget(null)
      await canvases
      progress(1)
      renderWorld(current,present)
      await gpuReady(renderer)
      progress(2)
      renderWorld(future,ruins)
      await gpuReady(renderer)
      progress(3)
      renderer.setRenderTarget(null)
      crossing.render(renderer)
      previous.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
      await gpuReady(renderer)
    },
    draw(t:number,motion:number){
      deltaU.value=t-timeU.value
      timeU.value=t
      motionU.value=motion
      const age=transit.age.value
      if(age===0||age===1) renderWorld(age===0?current:future,null)
      else{
        renderWorld(current,present)
        renderWorld(future,ruins)
        renderer.setRenderTarget(null)
        crossing.render(renderer)
      }
      previous.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
    }
  }
}
