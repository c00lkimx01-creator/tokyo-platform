import * as T from 'three'
import { cells, origin, pitch, trainLength, nose, sunDir, summerSun } from './daylight'
import { shoreGLSL, reflectionFloor } from './waterline'
import { undulate } from './fish'
import { current } from './rivergrass'
import { leafScattering, leafShadow } from './foliage'
import { scuffMap, surface } from './surface'
import { transit, reveal, collapse } from './transit'
import { agedSurface, flutter, ageMaps } from './patina'

export async function loadProbes(future=false) {
  const response=await fetch(import.meta.env.BASE_URL+(future?'afterlight.bin':'daylight.bin'))
  const data=new Uint16Array(await response.arrayBuffer())
  if(!response.ok||data.length!==cells.x*cells.y*cells.z*24) throw Error('間接光マップを読み込めません')
  const light=new T.Data3DTexture(data,cells.x*6,cells.y,cells.z)
  light.format=T.RGBAFormat
  light.type=T.HalfFloatType
  light.minFilter=light.magFilter=T.LinearFilter
  light.needsUpdate=true
  return light
}

const lightField=/*glsl*/`
  varying vec3 atStation;
  uniform highp sampler3D field;
  uniform vec3 gridMin,gridSize;
  uniform float spacing;

  vec3 sampleLobe(vec3 uv,float face) {
    uv.x=(face+uv.x)/6.;
    return texture(field,uv).rgb;
  }

  vec3 diffuseRadiance(vec3 pos,vec3 n) {
    vec3 q=(pos+.185*n-gridMin)/spacing;
    vec3 uv=(clamp(q,vec3(0),gridSize-1.)+.5)/gridSize;
    vec3 x=sampleLobe(uv,n.x>=0.?0.:1.);
    vec3 y=sampleLobe(uv,n.y>=0.?2.:3.);
    vec3 z=sampleLobe(uv,n.z>=0.?4.:5.);
    return x*n.x*n.x+y*n.y*n.y+z*n.z*n.z;
  }

  vec3 stationLight(vec3 p,vec3 n) {
    float outdoors=smoothstep(6.4,8.,abs(p.x))+smoothstep(51.,56.,abs(p.z))+
      smoothstep(3.9,5.,p.y)+smoothstep(.3,1.8,-p.y);
    vec3 exterior=mix(vec3(.125,.098,.082),vec3(.48,.57,.73),n.y*.5+.5);
    return 3.14159265*mix(diffuseRadiance(p,n),exterior,min(outdoors,1.));
  }
`

// Millimetre-wide bevel and mortar lines filtered to the projected pixel size.
const pavingDetail=/*glsl*/`
  vec2 st=atStation.xz;
  vec2 tiles=st/vec2(.295,.59);
  #ifdef NOSING
    tiles=st/vec2(.32,.45);
  #endif
  vec2 square=floor(tiles);
  vec2 g=fract(tiles)-.5;
  vec2 dist=.5-abs(g);
  vec2 width=min(fwidth(tiles),vec2(.28));
  float t=fract(52.982*fract(dot(square,vec2(.06711,.5306))));
  vec2 grout=1.-smoothstep(vec2(.003,.001)-width*.5,vec2(.009,.005)+width*.5,dist);
  vec2 bevel=(1.-smoothstep(vec2(.002),vec2(.019,.012)+width*.45,dist))*
             (1.-smoothstep(vec2(.024),vec2(.097),width));
  float groove=max(grout.x,grout.y);
  float scuffs=texture2D(abrasions,st*.126).r;
  float pits=texture2D(aggregate,st*.525).g;
  float dirt=texture2D(aggregate,st*.089).g;
  float edgeDirt=1.-smoothstep(.0,.43,abs(abs(st.x)-3.));
  float grain=.97+clamp((pits-.108)*1.12,-.13,.21);
  float abrasion=clamp(scuffs*1.05-.05,.28,1.);
  diffuseColor.rgb*=vec3(.96,.99,1.)*(.875+.2*t)*grain*abrasion;
  diffuseColor.rgb*=mix(.965,1.125,smoothstep(.06,.29,dirt));
  diffuseColor.rgb*=1.-.22*edgeDirt;
  diffuseColor.rgb*=1.-.71*groove;
  roughnessFactor=clamp(roughnessFactor-.105+.072*t+.35*groove+.34*abs(pits-.09)+.36*(1.-scuffs),.32,.94);
  vec3 slope=vec3(sign(g.x)*bevel.x,0.,sign(g.y)*bevel.y);
  normal=normalize(normal+mat3(viewMatrix)*slope*.184);
`

const agedMetal=/*glsl*/`
  vec3 absN=abs(transformNormalByInverseViewMatrix(nonPerturbedNormal,viewMatrix));
  vec2 uvPaint=absN.y>.62?atStation.xz:vec2(absN.x>.7?atStation.z:atStation.x,atStation.y);
  float fine=texture2D(aggregate,uvPaint*.78).g;
  float stains=texture2D(aggregate,uvPaint*vec2(.21,.094)).g;
  float cracks=texture2D(abrasions,uvPaint*.4).r;
  float baseGrime=1.-smoothstep(.018,.51,abs(atStation.y));
  float patina=clamp(.86+min(.31,fine)*.84+(stains-.11)*.66,.54,1.23);
  float pitting=smoothstep(.21,.52,fine*1.2+stains*.3);
  diffuseColor.rgb*=patina*(.74+.26*cracks);
  diffuseColor.rgb*=1.-baseGrime*(.14+.46*stains);
  diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.106,.056,.027),.40*pitting*(1.-metalnessFactor*.6));
  roughnessFactor=clamp(roughnessFactor+.25*pitting+.22*(1.-cracks),.08,.98);
`

const passingShadow=/*glsl*/`
  // The fixed shadow map excludes the moving train. Intersect the key light
  // against the occupied span to shade the track and far platform as it passes.
  vec3 a=(vec3(-7.42,-.37,frontZ-trainLength)-atStation)/sunVector;
  vec3 b=(vec3(-4.56,2.72,frontZ)-atStation)/sunVector;
  vec3 lo=min(a,b),hi=max(a,b);
  float enter=max(0.,max(lo.x,max(lo.y,lo.z)));
  float leave=min(hi.x,min(hi.y,hi.z));
  float shadeTrain=1.-smoothstep(.0,.138,leave-enter);
  reflectedLight.directDiffuse*=shadeTrain;
  reflectedLight.directSpecular*=shadeTrain;
`

// The transition sweeps along the tracks in world space. Separate reflected,
// direct and emitted radiance keeps the dark silhouettes and lit signs apart.
const eclipseLight=/*glsl*/`
  if(transit.x>=0.) {
    float t=transit.x;
    float delay=clamp((atStation.z-transit.w)*.021,-.53,.61);
    float night=smoothstep(.46,1.,t-delay)*(1.-smoothstep(${collapse},${collapse+.46},t+delay*.46));
    float power=smoothstep(.52,.596,t-delay)*(1.-smoothstep(${collapse+.28},${collapse+.38},t+delay*.78));
    float corona=transit.z;
    float surge=exp(-9.*abs(t-${reveal}-.21-delay*.75))+.84*exp(-7.*abs(t-${collapse}-delay*.39));
    vec3 key=reflectedLight.directDiffuse+reflectedLight.directSpecular;
    vec3 bounce=reflectedLight.indirectDiffuse+reflectedLight.indirectSpecular;
    vec3 shade=bounce*vec3(.036,.119,.211)*(.53+.62*corona);
    float phase=sin(t*3.04+atStation.z*.23);
    shade+=key*(vec3(.26,.088,.028)*corona*(1.+.071*phase)+vec3(.012,.035,.058));
    // A few emergency tubes retain power. Cool pools under the lights
    // contrast with the low amber light raking the platform.
    float id=mod(floor(atStation.z*.25),3.);
    float alive=step(1.5,id);
    float bulb=step(3.14,atStation.y)*step(atStation.y,3.25);
    vec3 lamp=vec3(sign(atStation.x)*2.97,3.2,12.*floor((atStation.z-4.)/12.)+10.);
    vec3 offset=lamp-atStation;
    offset.z=sign(offset.z)*max(0.,abs(offset.z)-1.28);
    float lambert=max(0.,dot(normalize(offset+.0001),worldN));
    shade+=vec3(.057,.238,.385)*lambert*diffuseColor.rgb*corona/(1.+.15*dot(offset,offset));
    vec3 electrical=mix(vec3(1.),vec3(.061,.118,.18),power);
    electrical*=mix(vec3(1.),mix(vec3(.045),vec3(1.1,2.77,3.21),alive*corona),power*bulb);
    outgoingLight=mix(bounce+key,shade,night)+totalEmissiveRadiance*electrical;
    outgoingLight+=surge*(key*vec3(1.4,.96,.72)+diffuseColor.rgb*vec3(.63,.45,.26));
  }
`

export function lightMaterials(model:T.Group, field:T.Data3DTexture,moving=false,weather?:Awaited<ReturnType<typeof ageMaps>>) {
  const uniforms={
    gridMin:{value:origin},gridSize:{value:cells},spacing:{value:pitch},field:{value:field},
    abrasions:{value:scuffMap()},aggregate:{value:surface('asphalt_02')},
    frontZ:nose,trainLength:{value:trainLength},sunVector:{value:weather?summerSun:sunDir},transit:transit.field,reflectionFloor,...weather
  }
  const seen=new Set<T.Material>()
  model.traverse(o=>{
    if(!(o instanceof T.Mesh) || !(o.material instanceof T.MeshStandardMaterial))return
    const m=o.material
    if(seen.has(m))return
    seen.add(m)
    const finish=m.userData.finish
    const floor=finish==='floor'||finish==='edge'
    const organic=!!m.userData.organic||!!m.alphaTest&&m.side===T.DoubleSide
    const aged=!weather&&!m.map && !m.transparent && (!m.emissiveIntensity||!m.emissive.getHex())
    const extra=(floor?pavingDetail:aged?(moving ? agedMetal.replaceAll('atStation.z','(atStation.z-frontZ)') : agedMetal):'')
      +(finish==='pond'?`
        vec2 leaf=texture2D(erosion,atStation.xz*4.47).rb;
        float speck=smoothstep(.64,.88,leaf.r+.09*leaf.g);
        diffuseColor.rgb*=vec3(.69+.48*leaf.r+.12*leaf.g)+vec3(.37,-.45,-.26)*speck;
        roughnessFactor=.37+.26*leaf.r;
      `:'')
      +(weather&&!organic?agedSurface:'')
    const motion=m.userData.swim?undulate:finish==='riverGrass'?current:m.userData.sway?flutter:''
    const scattering=leafScattering(finish)
    const leafUV=finish==='pond'||finish==='riverGrass'
    const packedRoughness=!!m.map && m.roughnessMap===m.map
    const packedAO=!!m.map && m.aoMap===m.map
    const key=[moving,!!weather,organic,m.userData.sway,m.userData.swim,aged,finish,packedRoughness,packedAO].join('-')
    m.customProgramCacheKey=()=>key
    m.onBeforeCompile=shader=>{
      Object.assign(shader.uniforms,uniforms)
      if(finish==='paint'){
        shader.vertexShader='flat varying vec2 paintBRDF;\n'+shader.vertexShader
          .replace('#include <uv_vertex>','#include <uv_vertex>\n paintBRDF=uv*.1;')
        shader.fragmentShader='flat varying vec2 paintBRDF;\n'+shader.fragmentShader
          .replace('#include <roughnessmap_fragment>','float roughnessFactor=paintBRDF.x;')
          .replace('#include <metalnessmap_fragment>','float metalnessFactor=paintBRDF.y;')
      }
      // The BC7 alpha channel is linear, even for sRGB base colour. Reuse
      // the existing sample and leave the generated canvas maps untouched.
      if(packedRoughness)
        shader.fragmentShader=shader.fragmentShader.replace('#include <roughnessmap_fragment>',
          'float roughnessFactor=roughness*sampledDiffuseColor.a;')
      if(packedAO)
        shader.fragmentShader=shader.fragmentShader.replace('#include <aomap_fragment>',
          T.ShaderChunk.aomap_fragment.replace('texture2D( aoMap, vAoMapUv ).r','sampledDiffuseColor.a'))
      shader.vertexShader='varying vec3 atStation;\n'+shader.vertexShader.replace(
        '#include <worldpos_vertex>', '#include <worldpos_vertex>\n atStation=worldPosition.xyz;')
      if(weather && motion)shader.vertexShader='uniform float breeze;\n'+shader.vertexShader
        .replace('#include <begin_vertex>','#include <begin_vertex>\n'+motion)
      if(scattering)shader.vertexShader='uniform vec3 sunVector;\n'+shader.vertexShader
        .replace('#include <shadowmap_vertex>',leafShadow)
      if(leafUV){
        shader.vertexShader='varying vec2 leafUV;\n'+shader.vertexShader
          .replace('#include <uv_vertex>','#include <uv_vertex>\n leafUV=uv;')
        shader.fragmentShader='varying vec2 leafUV;\n'+shader.fragmentShader
      }
      shader.fragmentShader=lightField+'\nuniform sampler2D abrasions, aggregate;\nuniform vec3 sunVector;\nuniform float frontZ,trainLength;\nuniform vec4 transit;\n'+
        (weather?'uniform sampler2D erosion,oxide,moss,litter;\nuniform float reflectionFloor;\n':'')+
        (weather&&floor?shoreGLSL:'')+(floor?'#define WALKWAY\n':'')+(finish==='enamel'?'#define NAME_PLATE\n':'')+
        (finish==='edge'?'#define NOSING\n':'')+
        shader.fragmentShader.replace('#include <clipping_planes_fragment>',
          '#include <clipping_planes_fragment>\n'+(weather?
            'if(atStation.y<reflectionFloor) discard;':''))
        .replace('#include <normal_fragment_maps>',
          '#include <normal_fragment_maps>\n'+extra)
        .replace('#include <lights_fragment_maps>',`
          #include <lights_fragment_maps>
          vec3 worldN=transformNormalByInverseViewMatrix(geometryNormal,viewMatrix);
          iblIrradiance=${weather?'1.28*':''}stationLight(atStation,worldN);
          ${scattering}
          ${moving||weather?'':passingShadow}
        `)
        .replace('#include <opaque_fragment>',(weather?'':eclipseLight)+
          '\n#include <opaque_fragment>')
    }
  })
}
