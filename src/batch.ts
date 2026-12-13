import * as T from 'three'
import { yieldPage } from './startup'

type StaticMesh=T.Mesh<T.BufferGeometry,T.Material>
type Batch={ meshes: StaticMesh[], material:T.Material, tint:boolean }

// Untextured paint carries its two surface parameters in the unused UV slot.
// Consolidate materials without quantizing across the original BRDF buckets.
async function combine(batch:Batch) {
  const {meshes,material,tint}=batch
  let vertices=0,indices=0
  for(const {geometry:g} of meshes){
    vertices+=g.attributes.position.count
    indices+=g.index?.count??g.attributes.position.count
  }
  const positions=new Float32Array(vertices*3)
  const normals=new Int16Array(vertices*3)
  const uv=tint?new Uint8Array(vertices*2):new Float32Array(vertices*2)
  const colors=tint?new Uint16Array(vertices*3):material.vertexColors?new Float32Array(vertices*3):null
  const index=vertices>65535?new Uint32Array(indices):new Uint16Array(indices)
  const v=new T.Vector3(), nm=new T.Matrix3()
  let base=0,offset=0,nextPause=100000
  for(const {geometry:g,matrixWorld:m,material:source} of meshes){
    // The painted station alone contains over a million vertices. Split
    // CPU work between source meshes, keeping the same final draw call.
    if(base>=nextPause){
      await yieldPage()
      nextPause=base+100000
    }
    if (!g.attributes.normal)g.computeVertexNormals()
    const {position:p,normal:n,uv:st,color:c}=g.attributes
    const {color,roughness,metalness}=source as T.MeshStandardMaterial
    const r=Math.round(roughness*10), metal=Math.round(metalness*10)
    nm.getNormalMatrix(m)
    for(let j=0;j<p.count;j++) {
      const idx=(base+j)*3
      v.fromBufferAttribute(p,j).applyMatrix4(m).toArray(positions,idx)
      v.fromBufferAttribute(n,j).applyNormalMatrix(nm)
      normals[idx]=Math.round(v.x*32767)
      normals[idx+1]=Math.round(v.y*32767)
      normals[idx+2]=Math.round(v.z*32767)
      if(tint) {
        uv[(base+j)*2]=Math.round(r*25.5)
        uv[(base+j)*2+1]=Math.round(metal*25.5)
      } else if(st) {
        uv[(base+j)*2]=st.getX(j)
        uv[(base+j)*2+1]=st.getY(j)
      }
      if(colors) {
        if(tint) {
          colors[idx]=Math.round(color.r*65535)
          colors[idx+1]=Math.round(color.g*65535)
          colors[idx+2]=Math.round(color.b*65535)
        }
        else if(c)v.fromBufferAttribute(c,j).toArray(colors,idx)
        else colors.fill(1,idx,idx+3)
      }
    }
    const length=g.index?.count??p.count
    const reversed=m.determinant()<0
    for(let j=0;j<length;j+=3) {
      index[offset++]=base+(g.index?.getX(j)??j)
      const b=base+(g.index?.getX(j+1)??j+1)
      const d=base+(g.index?.getX(j+2)??j+2)
      index[offset++]=reversed?d:b
      index[offset++]=reversed?b:d
    }
    base+=p.count
  }
  const geo=new T.BufferGeometry()
  geo.setIndex(new T.BufferAttribute(index,1))
  geo.setAttribute('position',new T.BufferAttribute(positions,3))
  geo.setAttribute('normal',new T.BufferAttribute(normals,3,true))
  geo.setAttribute('uv',new T.BufferAttribute(uv,2,tint))
  if(colors) geo.setAttribute('color',new T.BufferAttribute(colors,3,tint))
  return new T.Mesh(geo,material)
}

export async function batchScene(root:T.Group) {
  const batches=new Map<string,Batch>()
  const world=new T.Group()
  root.updateMatrixWorld(true)
  root.traverseVisible(o=>{
    if(!(o instanceof T.Mesh))return
    const m=o.material
    if(o instanceof T.InstancedMesh || Array.isArray(m)){
      const instance=o.clone(false)
      instance.matrix.copy(o.matrixWorld)
      instance.matrixAutoUpdate=false
      world.add(instance)
      return
    }
    const tint=m instanceof T.MeshStandardMaterial && !m.map && !m.emissiveIntensity &&
      !m.transparent && !m.vertexColors && !m.normalMap && !m.alphaMap && !m.userData.finish && !m.userData.organic
    const key=tint ? 'paint/'+m.side : m.uuid
    if(!batches.has(key)) {
      const material=tint?new T.MeshStandardMaterial({side:m.side,vertexColors:true}):m
      if(tint)material.userData.finish='paint'
      batches.set(key,{meshes:[],material,tint})
    }
    batches.get(key)!.meshes.push(o as StaticMesh)
  })
  await yieldPage()
  let last=performance.now()
  for(const batch of batches.values()){
    world.add(await combine(batch))
    if(performance.now()-last>16){
      await yieldPage()
      last=performance.now()
    }
  }
  world.traverse(o=>{
    if (!(o instanceof T.Mesh))return
    o.castShadow=!o.material.transparent
    o.receiveShadow=true
    o.matrixAutoUpdate=false
  })
  return world
}
