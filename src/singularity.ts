import * as T from 'three'
import { random } from './parts'
import { reveal } from './transit'

// Periodic random samples used at different spatial scales for the glowing
// filaments, the cold sky behind them and the lensed background stars.
export function turbulence() {
  const rng=random(4413)
  const pixels=new Uint8Array(256*256*4)
  for(let i=0;i<pixels.length;i++)pixels[i]=Math.floor(rng()*256)
  const map=new T.DataTexture(pixels,256,256)
  map.wrapS=map.wrapT=T.RepeatWrapping
  map.magFilter=T.LinearFilter
  map.minFilter=T.LinearMipMapLinearFilter
  map.generateMipmaps=true
  map.needsUpdate=true
  return map
}

export const singularity=/*glsl*/`
  uniform sampler2D eddies;
  uniform vec4 transit;

  float cloud(vec2 p) {
    float v=0.;
    mat2 spin=mat2(1.73,1.27,-1.27,1.73);
    for(int i=0;i<6;i++) {
      v+=texture2D(eddies,p/256.).r*exp2(-float(i)*.8);
      p=spin*p+vec2(4.7,3.2);
    }
    return v*.457;
  }

  vec3 stars(vec2 uv) {
    vec2 tile=floor(uv);
    vec4 s=textureLod(eddies,(mod(tile,256.)+.5)/256.,0.);
    vec2 d=fract(uv)-.14-.72*s.xy;
    float mag=pow(s.z,26.)*exp(-dot(d,d)*116.);
    return mix(vec3(.33,.66,1.),vec3(1.,.74,.57),s.w)*mag*2.6;
  }

  // Increasing orbital period with radius shears the texture into streamers.
  // Each image of the disc samples the same co-rotating field.
  vec3 plasma(float r,float phi,float t,float strength) {
    float inner=smoothstep(1.42,1.84,r);
    float outer=exp(-.43*max(0.,r-2.18))*(1.-smoothstep(7.,11.,r));
    float orbit=phi-t*3.8*pow(max(r,1.35),-1.29);
    vec2 p=vec2(cos(orbit),sin(orbit));
    float jitter=texture2D(eddies,(p*r*1.42+9.)/256.).r-.5;
    float band=log(max(1.,r))+.042*jitter;
    vec2 f=vec2(band*69.,p.x*4.+p.y*3.);
    vec3 a=texture2D(eddies,f/256.).rgb;
    vec3 b=texture2D(eddies,(f*3.3+vec2(0.,t*.38))/256.).rgb;
    float gas=.50*a.r+.30*b.g+.20*texture2D(eddies,(f*8.7)/256.).b;
    float edge=.67+2.4*exp(-2.6*abs(r-1.86));
    float e=inner*outer*edge*strength*(.27+3.7*gas*gas);
    vec3 heat=mix(vec3(1.,.158,.024),vec3(1.,.74,.4),smoothstep(.25,3.9,e));
    return heat*e;
  }

  vec3 eclipseSky(vec3 ray,vec3 daylight) {
    float night=transit.y;
    if(night<=0.)return daylight;
    float t=transit.x, size=transit.z;
    vec3 center=normalize(sunDir+vec3(.041,.061,.03)*size);
    vec3 east=normalize(cross(center,vec3(0.,1.,0.)));
    vec3 up=cross(east,center);
    float side=dot(ray,center);
    vec2 v=vec2(dot(east,ray),dot(up,ray));
    float dist=length(v);
    float radius=.136*size;
    float bend=smoothstep(.0,.8,side)*radius*radius/max(.0001,dist*dist);
    vec3 bent=normalize(ray-bend*(v.x*east+v.y*up));
    vec2 sky=vec2(atan(bent.z,bent.x),asin(clamp(bent.y,-1.,1.)));
    float haze=cloud(sky*vec2(4.,7.)+vec2(.024*t,0.));
    float wisps=cloud(sky*vec2(11.,24.)+haze*2.);
    vec3 cold=mix(vec3(.044,.129,.176),vec3(.001,.004,.019),smoothstep(-.14,.56,ray.y));
    cold*=.62+.92*haze;
    cold+=vec3(.017,.116,.173)*smoothstep(.43,.76,haze*.56+wisps*.44);
    cold+=(stars(sky*114.)+.44*stars(sky*232.))*smoothstep(.07,.37,ray.y);
    cold*=.34+.66*size;
    vec3 color=cold;
    if(side>0. && size>.003){
      // Project into a tilted equatorial plane in angular sky coordinates.
      vec2 p=mat2(.985,.173,-.173,.985)*v/max(radius,.0001);
      float d=max(.001,length(p));
      float ang=atan(p.y,p.x);
      float rim=abs(d-1.);
      float eastGlow=.93-.48*clamp(p.x*.51,-1.,1.);
      float cloudLight=.35+.95*wisps+.45*haze;
      vec3 fire=vec3(1.,.292,.058);
      color+=fire*cloudLight*(.35*exp(-rim*1.91)+.095*exp(-.6*d));
      color+=vec3(1.,.45,.138)*.128*exp(-4.6*abs(p.y))*exp(-.21*abs(p.x));
      // The far side wraps over and below the shadow. Inverting the impact
      // parameter gives the highly compressed underside of the disk.
      vec2 imagePos=p*(1.-1./(d*d));
      imagePos.y*=p.y>0.?5.3:13.;
      float farR=length(imagePos);
      float phi=atan(abs(imagePos.y),imagePos.x);
      color+=plasma(farR,phi,t,eastGlow*(p.y>0.?1.21:.42))*smoothstep(1.,1.04,d);
      color*=smoothstep(.986,1.009,d);
      float flare=texture2D(eddies,p*.054+vec2(.024*t,.006*t)).r;
      color+=vec3(1.,.56,.227)*(.52+flare)*eastGlow*(8.4*exp(-rim*166.)+.87*exp(-rim*24.));
      // Near side of the disk crosses the silhouette in front of the lens.
      vec2 front=vec2(p.x,(p.y+.015)*8.7);
      float r=length(front);
      float phiNear=atan(front.y,front.x);
      vec3 dust=plasma(r,phiNear,t,1.97*eastGlow);
      float nearness=1.-smoothstep(-.036,.022,p.y);
      color=mix(color,color*exp(-.82*dust.r)+dust,nearness);
      color+=fire*cloudLight*.077*exp(-abs(p.y+.18)*2.)*smoothstep(.8,1.5,d);
      float pulse=t-${reveal};
      color+=fire*exp(-abs(dist-pulse*.85)*54.)*exp(-max(0.,pulse)*2.)*2.3;
      color=mix(cold,color,smoothstep(.0,.59,side));
    }
    return mix(daylight,color,night);
  }
`
