import * as T from 'three'
import { buildModel, futureModel } from './model'
import { batchScene } from './batch'
import { sectionStation } from './visibility'
import { ageMaps, breeze } from './patina'
import { stationUI, StartupError } from './ui'
import { illuminate } from './illumination'
import { trainSpeed } from './daylight'
import { checkTextureSupport, readTexture } from './ktx'
import { loadSurfaces } from './surface'
import { lightMaterials, loadProbes } from './materials'
import { optics } from './optics'
import { walker } from './walk'
import { passingTrain } from './train'
import { dust } from './dust'
import { windfall } from './windfall'
import { pondPlants } from './pond'
import { riverGrass } from './rivergrass'
import { shoals } from './fish'
import { transit } from './transit'
import { suspendedDebris } from './lift'

const startInFuture=new URLSearchParams(location.search).get('year')==='2126'
const ui=stationUI(startInFuture)

async function boot() {
  const canvas=document.querySelector('canvas')!
  const scene=new T.Scene()
  const camera=new T.PerspectiveCamera(61,innerWidth/innerHeight,.045,420)
  let renderer:T.WebGLRenderer
  try {
    renderer=new T.WebGLRenderer({canvas,powerPreference:'high-performance',reversedDepthBuffer:true})
  } catch(error) {
    throw new StartupError('webgl', '', error)
  }
  if(!renderer.extensions.has('EXT_color_buffer_float'))throw new StartupError('hdr')
  renderer.debug.onShaderError=(gl,program,vs,fs)=>{
    const log=[gl.getProgramInfoLog(program),gl.getShaderInfoLog(vs),gl.getShaderInfoLog(fs)].join('\n')
    throw Error('Shader error: '+log)
  }
  checkTextureSupport(renderer)
  const [sky,summer,probes,afterlight]=await Promise.all([
    readTexture('sunrise'),readTexture('summer'),loadProbes(),loadProbes(true),loadSurfaces(readTexture)
  ])
  const weather=ageMaps()
  const raw=await buildModel()
  const model=batchScene(raw)
  const ruins=futureModel(raw)
  pondPlants(ruins)
  riverGrass(ruins)
  const fish=shoals(ruins)
  fish(0)
  const leaves=windfall(ruins)
  leaves(0)
  lightMaterials(model,probes)
  lightMaterials(ruins,afterlight,false,weather)
  scene.add(model)
  const later=new T.Scene()
  later.add(ruins)
  const sun=illuminate(scene,renderer,sky,sectionStation(model))
  const futureSun=illuminate(later,renderer,summer,sectionStation(ruins),true)
  const train=passingTrain(scene,probes)
  const particles=dust(scene,sun)
  const pollen=dust(later,futureSun)
  const lift=suspendedDebris(scene)
  const film=optics(renderer,camera,{scene,sun},{scene:later,sun:futureSun},weather)
  const walk=walker(canvas,camera)
  if(startInFuture){
    transit.travel()
    transit.age.value=1
  }
  function layout() {
    camera.aspect=innerWidth/innerHeight
    camera.fov=T.MathUtils.clamp(68-(camera.aspect-1)*9,52,67)
    camera.updateProjectionMatrix()
    film.resize(innerWidth,innerHeight)
  }
  layout()
  // Compile both sets of shaders and allocate the transition targets before
  // the first crossing, while the loading sign still covers the canvas.
  walk(0,0)
  film.draw(0,0,true)
  window.addEventListener('resize',layout)
  let prev=performance.now(),elapsed=0,dustTime=0
  function frame(now:number) {
    const dt=Math.max(0,Math.min((now-prev)*.001,.072))
    prev=now
    if(document.hidden) {
      requestAnimationFrame(frame)
      return
    }
    elapsed+=dt
    transit.advance(dt,camera.position.z)
    breeze.value=elapsed
    ui.display(elapsed,transit.age.value,transit.future)
    dustTime+=dt*(transit.running?transit.velocity.value/trainSpeed:1)
    if(transit.age.value<1){
      train(transit.railSeconds)
      lift()
      particles(dustTime)
    }
    if(transit.age.value>0){
      pollen(elapsed)
      leaves(elapsed)
      fish(elapsed)
    }
    const speed=walk(dt,elapsed)
    film.draw(elapsed,speed)
    requestAnimationFrame(frame)
  }
  frame(prev)
  document.body.classList.add('ready')
}
boot().catch(error=>{
  console.error(error)
  ui.fail(error)
})
