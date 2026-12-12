import * as T from 'three'
import { buildCanopy, opposite } from './canopy'
import { buildDeck } from './deck'
import { buildStation } from './station'
import { buildRails } from './rails'
import { buildCity } from './city'
import { batchScene } from './batch'
import { afterCity } from './afterCity'
import { afterStation } from './afterStation'
import { afterRails } from './afterRails'
import { damageRoof } from './roofDecay'
import { reclaim } from './overgrowth'

export async function buildModel() {
  const raw=new T.Group()
  const station=buildStation(raw,opposite(raw))
  buildDeck(raw)
  buildCanopy(raw)
  buildRails(raw)
  buildCity(raw)
  await station
  return raw
}

// Freeze the present geometry first. The ruined version can then break and
// reposition whole assemblies while retaining exactly the same walking space.
export function futureModel(raw:T.Group) {
  damageRoof(raw)
  afterStation(raw)
  afterRails(raw)
  afterCity(raw)
  reclaim(raw)
  const model=batchScene(raw)
  const materials=new Map<T.MeshStandardMaterial,T.MeshStandardMaterial>()
  model.traverse(o=>{
    if(!(o instanceof T.Mesh) || !(o.material instanceof T.MeshStandardMaterial)) return
    const source=o.material
    if(!materials.has(source)) {
      const m=source.clone()
      if(!m.userData.organic) {
        if(source.emissiveIntensity>1.8 && source.emissiveMap) m.color.multiplyScalar(.038)
        if(source.emissiveIntensity>1 && !source.map) m.color.setHex(0x8e8b79)
        m.emissiveIntensity=0
        m.emissiveMap=null
      }
      materials.set(source,m)
    }
    o.material=materials.get(source)!
  })
  return model
}
