import { transit } from './transit'

// The front reaches the skyline first and then runs down the platform. Both
// frames store view distance in alpha, so foreground rubble and leaves catch
// the same advancing edge as the corresponding intact surfaces.
export const timeFront=/*glsl*/`
  varying vec2 st;
  uniform sampler2D present,ruins,erosion;
  uniform float age,time;
  void main(){
    vec4 a=texture2D(present,st);
    vec4 b=texture2D(ruins,st);
    vec2 q=st-.5;
    vec2 u=q*vec2(1.78,1.);
    float terrain=max(.0,min(a.a,b.a));
    float farField=1.-exp(-.117*terrain);
    float d=length(u);
    float local=texture2D(erosion,u*.59+vec2(.04*time,.012*time)).r;
    float edge=texture2D(erosion,u*2.8-vec2(.02*time,.1*time)).r;
    float travel=mix(-.28,1.31,age);
    float span=.72*(1.-farField)+.18*d+.22*(local-.5)+.085*(edge-.5)+.045;
    float x=travel-span;
    float f=smoothstep(-.145,.145,x);
    float glow=exp(-abs(x)*16.);
    float rim=exp(-abs(x)*66.);
    vec2 shift=(vec2(.5)-st)*(.041*glow+.018*rim)*(.8+local);
    vec3 before=texture2D(present,st+shift).rgb;
    vec3 after=texture2D(ruins,st-shift).rgb;
    vec3 c=mix(before,after,f);
    c.r=mix(c.r,a.r,.43*glow*(1.-f));
    c.b=mix(c.b,b.b,.43*glow*f);
    c+=vec3(1.,.68,.27)*(.41*glow+.51*rim)*(.22+edge*.8);
    c+=vec3(.055,.081,.093)*sin(3.141593*age)*(.65+local);
    gl_FragColor=vec4(c,1.);
    #include <colorspace_fragment>
  }
`

export function timeDisplay(){
  const year=document.querySelector('#year')!
  const legend=document.querySelector('#era')!
  const next=document.querySelector('#destination')!
  let previous=-1
  let finish=0
  return (t:number)=>{
    const age=transit.age.value
    if(age!==previous){
      if(previous>=0)finish=t+2.15
      year.textContent=String(2026+Math.round(age*100))
      legend.textContent=age===1?'100年後':age===0?'現代':'高円寺'
      if(age===1||age===0)document.title=age===1?'高円寺　2126年の夏 ｜ Kōenji, Tokyo':'高円寺　17時24分 ｜ Kōenji, Tokyo'
      next.textContent=transit.future?'現代に戻る':'100年後へ'
      previous=age
    }
    document.body.classList.toggle('travel',t<finish)
  }
}
