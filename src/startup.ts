import { CanvasTexture, Mesh, type Object3D, type WebGLRenderer } from 'three'

// A microtask would continue inside the same long task. Return control to
// the browser between CPU batches so input and the loading sign can update.
export function yieldPage() {
  return new Promise<void>(resolve=>setTimeout(resolve,0))
}

// Upload the generated signs, posters and foliage while shaders link. Large
// canvas transfers between draw calls would stall the next shader query.
export async function uploadCanvases(renderer:WebGLRenderer,root:Object3D) {
  const maps=new Set<CanvasTexture>()
  root.traverse(o=>{
    if(o instanceof Mesh && o.material.map instanceof CanvasTexture)maps.add(o.material.map)
  })
  let pixels=0
  for(const map of maps){
    if(renderer.properties.has(map))continue
    renderer.initTexture(map)
    pixels+=map.image.width*map.image.height
    if(pixels>=4*1024*1024){
      pixels=0
      await yieldPage()
    }
  }
  await gpuReady(renderer)
}

// Don't queue another whole scene behind outstanding GPU work. Poll a fence
// without blocking the main thread or forcing a synchronous readback.
export async function gpuReady(renderer:WebGLRenderer) {
  const gl=renderer.getContext() as WebGL2RenderingContext
  const fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0)
  if(!fence)throw Error('Could not create GPU fence')
  try {
    gl.flush()
    for(;;){
      await new Promise<void>(resolve=>setTimeout(resolve,8))
      const status=gl.clientWaitSync(fence,0,0)
      if(status===gl.WAIT_FAILED)throw Error('GPU wait failed')
      if(status!==gl.TIMEOUT_EXPIRED)return
    }
  } finally {
    gl.deleteSync(fence)
  }
}
