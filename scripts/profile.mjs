// Desktop benchmark. Inject the clock and camera controls only in this Vite server.
import {chromium} from 'playwright-core'
import {createServer} from 'vite'
import {mkdir,writeFile} from 'node:fs/promises'

const dir='.cache/'+(process.argv[2]||'profile')
const plugin={name:'measure',enforce:'pre',transform(src,id){
  if(id.endsWith('/src/main.ts'))return src.replace(/^(  const (?:raw|model|ruins|sun|futureSun|train|film|walk)=.+)$/gm,(_,line)=>
    "  performance.mark('"+line.split('=')[0].trim().slice(6)+"')\n"+line).replace('frame(prev)',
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
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-gpu','--enable-webgl-developer-extensions']})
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
  page.on('console',m=>{if(['error','warning'].includes(m.type()))console.log(m.text().slice(0,500))})
  await page.goto('http://127.0.0.1:5379/')
  await page.waitForFunction(()=>window.startupGap!==undefined,null,{timeout:60000})
  const summary=await page.evaluate(()=>{
    const {renderer,scene,later}=window.bench
    const gl=renderer.getContext()
    const ext=gl.getExtension('WEBGL_debug_renderer_info')
    const stages=performance.getEntriesByType('mark').map(e=>[e.name,Math.floor(e.startTime)])
    const info={ready:Math.round(performance.now()),maxStartupGapMs:window.startupGap,stages,gpu:ext&&gl.getParameter(ext.UNMASKED_RENDERER_WEBGL),
      timer:!!gl.getExtension('EXT_disjoint_timer_query_webgl2'),memory:renderer.info.memory,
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
  const results={}
  for(const shot of views){
    const {data,...metrics}=await page.evaluate(async([name,age,x,z,yaw,pitch])=>{
      const {camera,film,renderer,transit,train,pollen,leaves,fish,breeze,particles,lift}=window.bench
      const gl=renderer.getContext(),timer=gl.getExtension('EXT_disjoint_timer_query_webgl2')
      const sync=async()=>{
        const fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0)
        gl.flush()
        let state
        while((state=gl.clientWaitSync(fence,0,0))===gl.TIMEOUT_EXPIRED)await new Promise(r=>setTimeout(r,1))
        gl.deleteSync(fence)
        if(state===gl.WAIT_FAILED)throw Error('GPU fence failed on '+name)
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
      const render=renderer.render
      let passes=[],schedule=[]
      const instrument=()=>{
        renderer.render=function(world,cam){
          const {calls,triangles}=info.render
          const q=timer&&gl.createQuery()
          if(q)gl.beginQuery(timer.TIME_ELAPSED_EXT,q)
          render.call(renderer,world,cam)
          if(q)gl.endQuery(timer.TIME_ELAPSED_EXT)
          const rt=renderer.getRenderTarget()
          passes.push({q,w:rt?.width,calls:info.render.calls-calls,triangles:info.render.triangles-triangles})
        }
      }
      for(let i=-4;i<=0;i++)draw(i)
      await sync()
      draw(0)
      const data=renderer.domElement.toDataURL('image/png')
      info.reset()
      const frames=40
      const start=performance.now()
      for(let j=0;j<frames;j++)draw(j)
      const cpu=(performance.now()-start)/frames
      await sync()
      const ms=(performance.now()-start)/frames
      const calls=Math.round(info.render.calls/frames),triangles=Math.round(info.render.triangles/frames)
      instrument()
      for(let k=0;k<7;k++){passes=[];draw(k*4);schedule.push(passes)}
      renderer.render=render
      await sync()
      const disjoint=timer&&gl.getParameter(timer.GPU_DISJOINT_EXT)
      let valid=!!timer && !disjoint
      const list=schedule.map(row=>row.map(p=>{
        if(!p.q){valid=false;return 0}
        const ready=gl.getQueryParameter(p.q,gl.QUERY_RESULT_AVAILABLE)
        if(!ready)valid=false
        const time=ready?gl.getQueryParameter(p.q,gl.QUERY_RESULT)/1e6:0
        gl.deleteQuery(p.q)
        return time
      }))
      if(gl.getError())throw Error('GL error on '+name)
      return {ms:+ms.toFixed(3),cpu:+cpu.toFixed(3),calls,triangles,disjoint,
        gpu:valid?+median(list.map(row=>row.reduce((a,b)=>a+b))).toFixed(3):null,
        passes:passes.map(({w,calls,triangles},i)=>[w||1920,calls,triangles,valid?+median(list.map(row=>row[i]||0)).toFixed(3):null]),data}
    },shot)
    console.log(shot[0],JSON.stringify({...metrics,passes:metrics.passes.map(p=>p[3])}))
    results[shot[0]]=metrics
    await writeFile(dir+'/'+shot[0]+'.png',Buffer.from(data.split(',')[1],'base64'))
  }
  if(errors.length)throw Error(errors.join(', '))
  await writeFile(dir+'/stats.json',JSON.stringify({summary,results},null,2))
}finally{await browser?.close();await server.close()}
