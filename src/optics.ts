import * as T from 'three'
import { NodeMaterial, QuadMesh, type WebGPURenderer } from 'three/webgpu'
import {
  Fn, If, Loop, abs, atan, clamp, cos, cross, dot, exp, float, fract, length,
  mat2, mat3, max, min, mix, normalize, pow, round, sRGBTransferOETF,
  screenCoordinate, select, sin, smoothstep, step, texture, uniform, uv, vec2,
  vec3, vec4, viewportSize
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
  const rays=makeTarget(useRG11B10)
  const blur=Array.from({length:5},()=>makeTarget(useRG11B10))
  const flooded=makeTarget(useRG11B10,false,true)
  const present=makeTarget(useRG11B10,false,true)
  const ruins=makeTarget(useRG11B10,false,true)

  const px=uniform(new T.Vector2())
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
  const downFirst=uniform(1)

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

  const point=Fn(([u]:[any])=>{
    const z=texture(frame.depthTexture!,rtUV(u)).r
    const h=unproject.mul(vec4(u.mul(2).sub(1),z,1))
    return h.xyz.div(h.w)
  })

  const ambientOcclusion=Fn(([u,p]:[any,any])=>{
    const out=float(1).toVar()
    If(p.z.negate().lessThanEqual(40),()=>{
      const a=point(u.add(vec2(px.x,0))).sub(p)
      const b=p.sub(point(u.sub(vec2(px.x,0))))
      const c=point(u.add(vec2(0,px.y))).sub(p)
      const d=p.sub(point(u.sub(vec2(0,px.y))))
      const dx=select(abs(a.z).lessThan(abs(b.z)),a,b)
      const dy=select(abs(c.z).lessThan(abs(d.z)),c,d)
      const normal=normalize(cross(dx,dy))
      const angle=noise(fragCoord()).mul(6.283)
      const dir=vec2(cos(angle),sin(angle)).toVar()
      const occ=float(0).toVar()
      const r=min(128,float(.38).div(p.z.negate().mul(px.y)))
      const turn=mat2(-.73737,.67549,-.67549,-.73737)
      Loop(18,({i})=>{
        const t=float(i).add(.5).div(18)
        const tap=u.add(round(dir.mul(float(1.5).add(r.mul(t).mul(t)))).mul(px))
        const v=point(tap).sub(p)
        const dist=length(v)
        const horizon=max(0,dot(normal,v).div(max(dist,.0001)).sub(.075))
        occ.addAssign(horizon.mul(max(0,float(1).sub(dist.mul(dist).mul(3)))))
        dir.assign(turn.mul(dir))
      })
      out.assign(clamp(float(1).sub(occ.mul(.128)),.34,1))
    })
    return out
  })

  const contact=Fn(([pixel,u,p]:[any,any,any])=>{
    const luma=dot(pixel,vec3(.33))
    const out=pixel.toVar()
    If(luma.lessThan(1),()=>{
      const ao=ambientOcclusion(u,p)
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
  // Volumetric shafts pass
  const volume=quad(Fn(()=>{
    const st=stNode()
    const ray:any=vec3(mat3(cameraWorld).mul(point(st)))
    const d=min(39,length(ray))
    const view=normalize(ray)
    const start=worldToSun.mul(cameraWorld.mul(vec4(0,0,0,1))).xyz
    const stepSun:any=vec3(mat3(worldToSun).mul(view)).mul(d.div(32))
    const u=start.add(stepSun.mul(noise(fragCoord()))).toVar()
    const lit=float(0).toVar()
    Loop(32,()=>{
      const cmp:any=shadowTex.sample(vec2(u.x,u.y.oneMinus())).compare(u.z)
      lit.addAssign(cmp)
      u.addAssign(stepSun)
    })
    const phase=float(1).div(float(.056).add(max(0,float(1).sub(dot(view,sunDirU)))))
    const fog=lit.div(32).mul(d).mul(float(.00052).add(phase.mul(.0004)))
    return vec4(mix(vec3(1,.557,.187),vec3(.94,.98,.89),abandoned).mul(fog),1)
  })())

  // Bloom downsample pass
  const blurQuad=quad(Fn(()=>{
    const st=stNode()
    const tap=(offset:any)=>{
      const raw=downFrame.sample(rtUV(st.add(offset.mul(downTexel)))).level(lod0).rgb
      return select(downFirst.greaterThan(0),max(min(raw,vec3(9)).sub(.69),vec3(0)),raw)
    }
    const total=tap(vec2(0)).mul(4).toVar()
    for(const [dx,dy] of [[1,-1],[1,1],[-1,-1],[-1,1]]){
      total.addAssign(tap(vec2(dx*.95,dy*.95)).mul(2).add(tap(vec2(dx*2.16,dy*2.16))))
    }
    return vec4(total.div(16),1)
  })())

  const reflected=reflectionView(weather.bank,useRG11B10)
  const dryTex=texture(frame.texture)
  const water=quad(createShallowsTSL({
    st:stNode(),point,contact,rtUV,cameraWorld,projScale,sunDir:sunDirU,shadowTex,worldToSun,
    time:timeU,erosion:weather.erosion,bank:weather.bank,waves:weather.waves,steps:ripples,
    trackMirror:reflected.trackMirror,puddleMirror:reflected.puddleMirror,
    stationProbe:future.scene.environment!,dry:dryTex
  }))

  const sceneHDR=texture(frame.texture)
  const blurTex=blur.map(rt=>texture(rt.texture))
  const beamsTex=texture(rays.texture)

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
      Loop(7,({i})=>{
        const q=u.add(smear.mul(float(i).sub(3).mul(.16667)))
        const w=smoothstep(.01,.15,abs(point(q).z.div(pos.z).sub(1))).oneMinus()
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
        const z=texture(frame.depthTexture!,rtUV(sunUV.xy.add(tap))).r
        amount.addAssign(step(z,.000008).mul(.2))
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
    const pixel=vec3(
      sceneHDR.sample(rtUV(u.add(ca))).level(lod0).r,
      sceneHDR.sample(rtUV(u)).level(lod0).g,
      sceneHDR.sample(rtUV(u.sub(ca))).level(lod0).b
    ).toVar()
    const p=point(u).toVar()
    pixel.assign(expose(u,p,pixel))
    If(abandoned.lessThan(.5),()=>{pixel.assign(contact(pixel,u,p))})
    const uvRT=rtUV(u)
    const flare=blurTex[0].sample(uvRT).level(lod0).rgb.mul(.25)
      .add(blurTex[1].sample(uvRT).level(lod0).rgb.mul(.23))
      .add(blurTex[2].sample(uvRT).level(lod0).rgb.mul(.22))
      .add(blurTex[3].sample(uvRT).level(lod0).rgb.mul(.3))
      .add(blurTex[4].sample(uvRT).level(lod0).rgb.mul(.35))
    const beam=beamsTex.sample(uvRT).level(lod0).rgb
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
    const depth=select(abandoned.greaterThan(.5),sceneHDR.sample(uvRT).level(lod0).a,max(1,p.z.negate()))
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
    renderer.setRenderTarget(frame)
    renderer.render(world.scene,camera)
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
      downFirst.value=src===radiance?1:0
      renderer.setRenderTarget(rt)
      blurQuad.render(renderer)
      src=rt
    }
    screenSun.copy(sunDirU.value).transformDirection(camera.matrixWorldInverse)
    const depth=-screenSun.z
    screenSun.applyMatrix4(camera.projectionMatrix).multiplyScalar(.5).addScalar(.5)
    screenSun.z=depth
    renderer.setRenderTarget(output)
    film.render(renderer)
  }

  return {
    resize(w:number,h:number) {
      const scale=Math.min(1.6,window.devicePixelRatio,Math.sqrt(3500000/(w*h)))
      const width=Math.ceil(w*scale), height=Math.ceil(h*scale)
      renderer.setSize(width,height,false)
      px.value.set(1/width,1/height)
      for(const rt of [frame,present,ruins,flooded])rt.setSize(width,height)
      reflected.track.setSize(Math.ceil(width*.75),Math.ceil(height*.75))
      reflected.puddle.setSize(Math.ceil(width*.54),Math.ceil(height*.54))
      rays.setSize(Math.ceil(width/2),Math.ceil(height/2))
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
