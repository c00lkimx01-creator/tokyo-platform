// Desktop benchmark. Inject the clock and camera controls only in this Vite server.
import {chromium} from 'playwright-core'
import {createServer} from 'vite'
import {mkdir,writeFile} from 'node:fs/promises'

const dir='.cache/'+(process.argv[2]||'profile')
const plugin={name:'measure',enforce:'pre',transform(src,id){
  if(id.endsWith('/src/main.ts'))return src
    .replace('reversedDepthBuffer:true})', 'reversedDepthBuffer:true,trackTimestamp:true})')
    .replace(/^(  const (?:raw|model|ruins|sun|futureSun|train|film|walk)=.+)$/gm,(_,line)=>
      "  performance.mark('"+line.split('=')[0].trim().slice(6)+"')\n"+line)
    .replace('frame(prev)',
      'window.bench={camera,film,renderer,scene,later,transit,train,pollen,leaves,fish,breeze,particles,lift};frame(prev)')
    .replaceAll('requestAnimationFrame(frame)','void 0')
}}
const server=await createServer({plugins:[plugin],server:{host:'127.0.0.1',port:5379,strictPort:true,watch:null,hmr:false}})
const views=[
  ['dusk',0,2.36,10.26,.046,-.036],['garden',1,2.36,10.26,.046,-.036],
  ['water',1,-3.433,8.8,.39,-.274],['crossing',.5,-3.433,6.1,.38,-.14],
  ['train',0,-3.433,6.1,.38,-.14],['track',1,3.1,6.4,-1.3,-.64],
  ['canopy',1,1.45,23.8,2.47,.29],['sign',0,1.14,7.16,.56,.54]
]
let browser
try{
  await mkdir(dir,{recursive:true})
  await server.listen()
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-gpu','--enable-unsafe-webgpu']})
  const page=await browser.newPage({viewport:{width:1920,height:1080}})
  // Include the last gap before the loading overlay disappears. Measuring
  // just time-to-ready misses a several-second freeze in an otherwise fast boot.
  await page.addInitScript(()=>{
    let last=performance.now()
    let longest=0
    function tick(){
      const now=performance.now()
      longest=Math.max(longest,Math.round(now-last))
      last=now
      if(document.body?.classList.contains('ready'))window.startupGap=longest
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  const errors=[]
  page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)})
  page.on('console',m=>{
    if(m.type()==='error'){errors.push(m.text().slice(0,500));console.error(m.text().slice(0,500))}
    else if(m.type()==='warning')console.log(m.text().slice(0,500))
  })
  await page.goto('http://127.0.0.1:5379/')
  await page.waitForFunction(()=>window.startupGap!==undefined,null,{timeout:60000})
  const summary=await page.evaluate(()=>{
    const {renderer,scene,later}=window.bench
    const backend=renderer.backend
    if(!backend?.isWebGPUBackend)throw Error('Expected WebGPU backend, got '+(backend?.constructor?.name||'unknown'))
    const adapter=backend.device?.adapterInfo
    const gpu=adapter?[adapter.vendor,adapter.architecture,adapter.device,adapter.description].filter(Boolean).join(' / ')||'WebGPU':'WebGPU'
    const stages=performance.getEntriesByType('mark').map(e=>[e.name,Math.floor(e.startTime)])
    const info={ready:Math.round(performance.now()),maxStartupGapMs:window.startupGap,stages,
      backend:'WebGPU',gpu,timer:!!backend.trackTimestamp,
      memory:{geometries:renderer.info.memory.geometries,textures:renderer.info.memory.textures},
      tex:performance.getEntriesByType('resource').filter(r=>/\.(hdr|jpg|webp|ktx2|bin)$/.test(r.name)).reduce((a,b)=>a+b.decodedBodySize,0)}
    const maps=new Set(),geometry=new Set()
    for(const world of [scene,later]){
      const meshes=[]
      world.traverse(o=>{
        if(!o.isMesh)return
        for(const t of Object.values(o.material))if(t?.isTexture)maps.add(t)
        const g=o.geometry
        geometry.add(g)
        const n=(g.index||g.attributes.position).count/3*(o.count||1)
        if(n>12000)meshes.push([Math.round(n),o.material.userData.finish||o.material.map?.image?.width||'-',o.material.type])
      })
      info[world===scene?'today':'future']=meshes.sort((a,b)=>b[0]-a[0])
    }
    const data=new Set()
    for(const g of geometry)for(const a of [...Object.values(g.attributes),g.index])if(a)data.add(a.array.buffer)
    info.geometryBytes=Array.from(data).reduce((a,b)=>a+b.byteLength,0)
    info.maps=[...maps].map(t=>[t.name||t.image?.src?.split('/').pop(),t.image?.width,t.image?.height,t.format,t.isCompressedTexture?t.mipmaps.reduce((a,b)=>a+b.data.byteLength,0):Math.round(t.image?.width*t.image?.height*16/3)])
    info.mapBytes=info.maps.reduce((a,b)=>a+b[4],0)
    return info
  })
  const {maps,today,future,...totals}=summary
  console.log(totals)
  // Hide HUD overlays so canvas screenshots match WebGL toDataURL captures.
  await page.addStyleTag({content:'body > :not(canvas) { display: none !important; }'})
  const results={}
  for(const shot of views){
    await page.evaluate(async([name,age,x,z,yaw,pitch])=>{
      const {camera,film,renderer,transit,train,pollen,leaves,fish,breeze,particles,lift}=window.bench
      const sync=async()=>{
        if(renderer.backend.device?.queue) await renderer.backend.device.queue.onSubmittedWorkDone()
      }
      transit.age.value=age
      const draw=i=>{
        const t=9.55+i/60
        camera.position.set(x,1.564,z-i*.022)
        camera.rotation.set(pitch,yaw+i*.0017,0,'YXZ')
        camera.updateMatrixWorld()
        train((name==='train'?6.6:1)+i/60)
        lift();breeze.value=t;particles(t)
        if(age){pollen(t);leaves(t);fish(t)}
        film.draw(t,0)
      }
      for(let i=-4;i<=0;i++)draw(i)
      await sync()
      draw(0)
      await sync()
      if(renderer.backend.trackTimestamp) await renderer.resolveTimestampsAsync('render')
    },shot)
    await page.locator('canvas').screenshot({path:dir+'/'+shot[0]+'.png'})
    const metrics=await page.evaluate(async([name,age,x,z,yaw,pitch])=>{
      const {camera,film,renderer,transit,train,pollen,leaves,fish,breeze,particles,lift}=window.bench
      const sync=async()=>{
        if(renderer.backend.device?.queue) await renderer.backend.device.queue.onSubmittedWorkDone()
      }
      const median=a=>a.slice().sort((a,b)=>a-b)[Math.floor(a.length/2)]
      transit.age.value=age
      const draw=i=>{
        const t=9.55+i/60
        camera.position.set(x,1.564,z-i*.022)
        camera.rotation.set(pitch,yaw+i*.0017,0,'YXZ')
        camera.updateMatrixWorld()
        train((name==='train'?6.6:1)+i/60)
        lift();breeze.value=t;particles(t)
        if(age){pollen(t);leaves(t);fish(t)}
        film.draw(t,0)
      }
      const info=renderer.info
      info.autoReset=false
      info.reset()
      const frames=40
      const start=performance.now()
      for(let j=0;j<frames;j++)draw(j)
      const cpu=(performance.now()-start)/frames
      await sync()
      const ms=(performance.now()-start)/frames
      const calls=Math.round(info.render.drawCalls/frames),triangles=Math.round(info.render.triangles/frames)
      if(renderer.backend.trackTimestamp) await renderer.resolveTimestampsAsync('render')

      // Measure per-frame GPU timestamps and pass draw counts.
      const gpuSamples=[]
      const render=renderer.render
      let lastPasses=[]
      for(let k=0;k<7;k++){
        info.reset()
        const passes=[]
        renderer.render=function(world,cam){
          const prevCalls=info.render.drawCalls, prevTri=info.render.triangles
          render.call(renderer,world,cam)
          const rt=renderer.getRenderTarget()
          passes.push([rt?.width||1920,info.render.drawCalls-prevCalls,info.render.triangles-prevTri])
        }
        draw(k*4)
        renderer.render=render
        await sync()
        if(renderer.backend.trackTimestamp){
          const dur=await renderer.resolveTimestampsAsync('render')
          if(typeof dur==='number') gpuSamples.push(dur)
        }
        lastPasses=passes
      }
      return {ms:+ms.toFixed(3),cpu:+cpu.toFixed(3),calls,triangles,
        gpu:gpuSamples.length?+median(gpuSamples).toFixed(3):null,
        passes:lastPasses}
    },shot)
    console.log(shot[0],JSON.stringify(metrics))
    results[shot[0]]=metrics
  }
  if(errors.length)throw Error(errors.join(', '))
  await writeFile(dir+'/stats.json',JSON.stringify({summary,results},null,2))
}finally{await browser?.close();await server.close()}
