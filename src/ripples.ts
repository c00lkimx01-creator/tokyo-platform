import * as T from 'three'
import { random } from './parts'
import { yieldPage } from './startup'

// Periodic wave slopes. Trace a regular sheet of rays through those slopes
// onto a receiver below, concentrating light where refracted rays converge.
// RG stores direction, B stores the resulting caustic intensity.
export async function waveTexture(){
  const n=384
  const rng=random(51512)
  const dx=new Float32Array(n*n),dz=new Float32Array(n*n)
  const light=new Float32Array(n*n)
  const data=new Uint8Array(n*n*4)
  const ix=(x:number,y:number)=>((x+n)%n)+((y+n)%n)*n
  for(let i=0;i<26;i++){
    if(i%4===0)await yieldPage()
    const a=rng()*6.283,frequency=2+rng()**1.55*21
    const kx=Math.round(Math.cos(a)*frequency),ky=Math.round(Math.sin(a)*frequency)
    const phi=rng()*6.283,weight=.33/(1+frequency*.025)
    for(let z=0;z<n;z++){
      for(let x=0;x<n;x++){
        const w=weight*Math.sin((kx*x+ky*z)*2*Math.PI/n+phi)
        dx[z*n+x]+=w*kx/frequency
        dz[z*n+x]+=w*ky/frequency
      }
    }
  }
  for(let z=0;z<n;z++)for(let x=0;x<n;x++){
    const i=z*n+x
    const u=x-dx[i]*6.4,v=z-dz[i]*6.4
    const a=Math.floor(u),b=Math.floor(v),s=u-a,t=v-b
    light[ix(a,b)]+=(1-s)*(1-t)
    light[ix(a+1,b)]+=s*(1-t)
    light[ix(a,b+1)]+=(1-s)*t
    light[ix(a+1,b+1)]+=s*t
    data[i*4]=T.MathUtils.clamp(128+dx[i]*66,0,255)
    data[i*4+1]=T.MathUtils.clamp(128+dz[i]*66,0,255)
    data[i*4+3]=255
  }
  for(let z=0;z<n;z++)for(let x=0;x<n;x++){
    const i=z*n+x
    const sum=light[i]*4+light[ix(x-1,z)]+light[ix(x+1,z)]+light[ix(x,z+1)]+light[ix(x,z-1)]
    data[i*4+2]=Math.min(255,sum*5.6)
  }
  const tex=new T.DataTexture(data,n,n)
  tex.wrapS=tex.wrapT=T.RepeatWrapping
  tex.minFilter=T.LinearMipmapLinearFilter
  tex.magFilter=T.LinearFilter
  tex.generateMipmaps=true
  tex.needsUpdate=true
  return tex
}

export const rippleGLSL=/*glsl*/`
  uniform sampler2D waves;
  uniform vec3 steps[6];
  uniform float time;
  vec2 ring(vec2 d,float age,float speed){
    float r=length(d);
    float u=r-age*speed;
    float band=exp(-abs(u)*11.)+.44*exp(-abs(u+.19)*6.);
    float f=cos(u*59.)*band*smoothstep(0.,.09,age)*(1.-smoothstep(.17,1.68,age));
    return f*d/max(r,.014);
  }
  vec2 waterSlope(vec2 p,bool flooded){
    float wind=flooded?1.:.33;
    vec2 drift=vec2(.028,-.052)*time;
    vec2 a=texture2D(waves,p*vec2(.33,.51)+drift).rg-.5;
    vec2 b=texture2D(waves,p.yx*vec2(.61,.38)-drift*.77).gr-.5;
    vec2 c=texture2D(waves,p*vec2(1.64,2.1)+drift*1.62).rg-.5;
    vec2 slope=wind*(.047*a+.031*b+.015*c);
    // A few drops falling from the canopy, with jittered start times.
    vec2 cell=floor(p*.48);
    float seed=noise(cell);
    float age=mod(time+seed*24.,4.8);
    vec2 origin=(cell+.3+.4*vec2(seed,noise(cell+16.)))/.48;
    slope+=.023*ring(p-origin,age,.47);
    // A footfall in a puddle cannot disturb the channel below the platform.
    if(!flooded)for(int i=0;i<6;i++){
      float t=time-steps[i].z;
      if(t<1.68)slope+=.13*ring(p-steps[i].xy,t,.9);
    }
    return slope;
  }

  float caustic(vec2 p){
    vec2 drift=vec2(.019,-.031)*time;
    vec2 uv=p*.446;
    float a=texture2D(waves,uv+drift).b;
    float b=texture2D(waves,uv.yx*1.38-drift*.81).b;
    return 1.8*a*b+.54*(a+b);
  }
`
