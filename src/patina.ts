import * as T from 'three'
import { random } from './parts'
import { surface } from './surface'
import { bankTexture } from './waterline'
import { waveTexture } from './ripples'
import { yieldPage } from './startup'

// A seamless breakup field. Branching cracks and the broad lower-frequency
// weather pattern use different scales so consecutive slabs age differently.
async function decayMap(){
  const n=1024,rng=random(101027)
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=n
  const ctx=canvas.getContext('2d')!
  function fracture(x:number,y:number,a:number,d:number,w:number){
    for(let i=0;i<d;i++){
      a+=(rng()-.5)*1.18
      const px=x+Math.cos(a)*(3+15*rng()),py=y+Math.sin(a)*(3+15*rng())
      ctx.lineWidth=w*(1-i/d)+.36
      ctx.beginPath();ctx.moveTo(x,y);ctx.lineTo(px,py);ctx.stroke()
      if(w>1.12 && rng()<.17)fracture(px,py,a+(rng()<.5?-1:1),12+rng()*8,w*.52)
      x=px;y=py
    }
  }
  for(let i=0;i<22;i++)fracture(n*rng(),n*rng(),rng()*6.28,17+33*rng(),.97+3*rng())
  const data=ctx.getImageData(0,0,n,n).data
  const arr=new Uint8Array(data.length)
  const lerp=T.MathUtils.lerp
  const sum=new Float32Array(n*n)
  for(let j=0;j<8;j++){
    if(j%2===0)await yieldPage()
    const k=4<<j,step=n/k
    const field=Float32Array.from({length:k*k},()=>rng()-.5)
    const weight=158*Math.pow(.694,j)
    for(let y=0;y<n;y++){
      const y0=Math.floor(y/step),y1=(y0+1)%k
      const v=T.MathUtils.smoothstep(y/step-y0,0,1)
      for(let x=0;x<n;x++){
        const x0=Math.floor(x/step),x1=(x0+1)%k
        const u=T.MathUtils.smoothstep(x/step-x0,0,1)
        sum[y*n+x]+=weight*lerp(lerp(field[y0*k+x0],field[y0*k+x1],u),
          lerp(field[y1*k+x0],field[y1*k+x1],u),v)
      }
    }
  }
  for(let i=0;i<sum.length;i++){
    arr[4*i]=T.MathUtils.clamp(128+sum[i],0,255)
    arr[4*i+1]=data[4*i+3]
    arr[4*i+2]=rng()*255
    arr[4*i+3]=255
  }
  const tex=new T.DataTexture(arr,n,n)
  tex.minFilter=T.LinearMipmapLinearFilter
  tex.magFilter=T.LinearFilter
  tex.wrapS=tex.wrapT=T.RepeatWrapping
  tex.generateMipmaps=true
  tex.needsUpdate=true
  return tex
}

export const breeze={value:0}
// Generate the procedural fields while the compressed surfaces are in flight.
export async function ageMaps(surfaces:Promise<void>){
  const [erosion,bank,waves]=await Promise.all([decayMap(),bankTexture(),waveTexture(),surfaces])
  return {
    erosion:{value:erosion},bank:{value:bank},waves:{value:waves},breeze,
    oxide:{value:surface('rusty_metal_04')},moss:{value:surface('concrete_moss')},litter:{value:surface('forest_floor')}
  }
}

export const agedSurface=/*glsl*/`
  vec3 direction=abs(transformNormalByInverseViewMatrix(nonPerturbedNormal,viewMatrix));
  vec2 q=direction.y>.68?atStation.xz:vec2(direction.x>.7?atStation.z:atStation.x,-atStation.y);
  float elevation=abs(atStation.y);
  float horizontal=step(.68,direction.y);
  float atGround=1.-smoothstep(.05,.89,elevation);
  float stain=texture2D(erosion,q*.143).r;
  vec3 detail=texture2D(erosion,q*.851).rgb;
  float runs=texture2D(erosion,q*vec2(2.64,.149)).r;
  float grainWear=texture2D(aggregate,q*.7).r;
  vec3 mossColor=texture2D(moss,q*.39).rgb*vec3(1.08,1.77,.94);
  vec3 velvet=vec3(.098,.233,.019)*(.26+detail.r*.85+grainWear*2.24);
  mossColor=mix(mossColor,velvet,.43);
  float shadeMap=stain*.58+detail.r*.35+runs*.26+.076*detail.b+.052+grainWear*.63;
  float seam=texture2D(erosion,q*.151).g;
  vec3 rust=texture2D(oxide,q*vec2(.445,.42)).rgb;
  float worn=smoothstep(.47,.99,shadeMap);
  vec3 original=diffuseColor.rgb;
  float solid=smoothstep(.08,.52,metalnessFactor);
  vec3 faded=mix(original,vec3(dot(original,vec3(.26,.6,.14))),.43);
  faded=pow(max(faded,vec3(.001)),vec3(.84))*vec3(.89,.93,.887);
  float corrosion=clamp(.07+.84*solid+.26*step(2.8,atStation.y),0.,.89);
  float paintLoss=smoothstep(.77,1.08,shadeMap+.078*solid);
  #ifdef NAME_PLATE
    paintLoss*=.47;
    corrosion=.3;
    faded*=1.14;
  #endif
  vec3 scaleColor=mix(vec3(.115,.124,.103)*(grainWear*4.+.5),rust,corrosion);
  diffuseColor.rgb=mix(faded,scaleColor,paintLoss*.94);
  diffuseColor.rgb*=clamp(.89+.22*grainWear+.26*detail.r-.35*worn-.25*seam,.14,1.05);
  float matGrowth=smoothstep(.92,1.21,shadeMap+atGround*.348+horizontal*.141);
  vec3 patina=mix(diffuseColor.rgb,mossColor,matGrowth*.94);
  // Retain the scanned gravel and the rust beneath the water. Wet streaks
  // spread along the ties, algae accumulate between clips and stones.
  // Both retaining walls lie exactly on the channel limits. Interpolated
  // world positions can straddle either limit even on a single flat face.
  float xTrack=abs(atStation.x);
  float bankDistance=min(xTrack-4.25,8.35-xTrack);
  float trackWeight=smoothstep(.002,.03,bankDistance);
  if(trackWeight>0. && atStation.y< -1.07){
    float gauge=abs(xTrack-5.99);
    vec3 track;
    float algae=smoothstep(.54,.87,.66*detail.r+.41*stain+.22*grainWear);
    if(abs(gauge-.5675)<.083 && atStation.y> -1.27){
      vec3 steel=mix(vec3(.17,.062,.019),vec3(.51,.24,.078),.66*detail.r+.24*detail.b);
      track=mix(steel,rust,.48)*(.74+grainWear+.24*stain);
    }else{
      float tie=step(abs(fract(atStation.z/.625)-.5),.199)*step(gauge,1.045);
      vec3 stone=original*vec3(1.47,1.34,1.14);
      vec3 timber=mix(original*vec3(1.37,1.01,.76),rust,.18)*(.58+.66*runs+.16*detail.b);
      track=mix(stone,timber,tie);
      track=mix(track,mossColor*vec3(.84,1.17,.71),algae*.72);
    }
    patina=mix(patina,track,trackWeight);
  }
  float relief=grainWear*.002+.0014*detail.r+.00085*paintLoss-seam*.002;
  metalnessFactor*=.24*(1.-paintLoss);
  roughnessFactor=clamp(.66+detail.r*.27-.14*solid,.47,1.);
  #ifdef WALKWAY
    // Moss spreads from the waterline and the bases of the pillars.
    float edge=abs(atStation.x);
    float banks=1.-smoothstep(.21,1.23,min(edge,abs(edge-3.86)));
    float margin=waterMargin(q);
    float rim=1.-smoothstep(.015,.35,abs(margin));
    float soil=stain*.57+detail.r*.46+grainWear*.69+.29*banks+.31*rim;
    float growth=smoothstep(.623,.851,soil);
    vec3 duff=texture2D(litter,q*.364).rgb;
    vec3 ground=mix(mossColor,duff,smoothstep(.7,.95,stain)*.47);
    float pool=smoothstep(-.022,.091,margin);
    patina=mix(original*1.27*(.57+detail.r),ground,growth*(1.-.81*pool));
    patina*=1.-.81*seam;
    roughnessFactor=.9;
    relief+=.006*growth+.006*dot(patina,vec3(.3,.62,.08))-.009*seam;
    relief*=1.-.7*pool;
  #endif
  diffuseColor.rgb=patina;
  // Screen-space surface gradient of the accumulations, measured in metres.
  vec3 sx=dFdx(-vViewPosition),sy=dFdy(-vViewPosition);
  vec3 rx=cross(sy,normal),ry=cross(normal,sx);
  float det=dot(sx,rx);
  vec3 grad=sign(det)*(dFdx(relief)*rx+dFdy(relief)*ry);
  normal=normalize(normal-grad/max(abs(det),.000001));
`

export const flutter=/*glsl*/`
  float stem=fract(uv.y*2.);
  float wave=sin(position.x*2.48+position.z*1.76+breeze*2.3);
  float ripple=sin(position.z*4.61-breeze*4.1);
  transformed.x+=stem*(wave*.014+ripple*.008);
  transformed.y+=stem*wave*.006;
  transformed.z+=stem*.012*cos(position.x+position.z+breeze*2.);
`
