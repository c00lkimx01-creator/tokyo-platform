import * as T from 'three'
import { rippleGLSL } from './ripples'
import { reflectionBounds } from './reflectionBounds'
import { shoreGLSL, trackLevel, puddleLevel, waterExtinction, reflectionFloor } from './waterline'

// Each mirror has its own parallax and clipping height. The lower one can
// see the platform retaining wall and the old train's undercarriage.
export function reflectionView(bank:T.DataTexture){
  const visible=reflectionBounds(bank)
  const mirror=new T.PerspectiveCamera()
  const track=new T.WebGLRenderTarget(1,1,{format:T.RGBFormat,type:T.UnsignedInt101111Type})
  const puddle=track.clone()
  return {
    track,puddle,
    draw(renderer:T.WebGLRenderer, scene:T.Scene, camera:T.PerspectiveCamera,time:number){
      mirror.copy(camera,false)
      const q=camera.quaternion
      mirror.quaternion.set(-q.x,q.y,-q.z,q.w)
      function reflect(level:number,texture:T.WebGLRenderTarget){
        mirror.position.y=2*level-camera.position.y
        if(!visible(mirror,texture,level,time))return
        reflectionFloor.value=level
        renderer.setRenderTarget(texture)
        renderer.render(scene,mirror)
      }
      reflect(trackLevel,track)
      reflect(puddleLevel,puddle)
      reflectionFloor.value=-1000
    }
  }
}

export const shallows=/*glsl*/`
  ${shoreGLSL}
  ${rippleGLSL}
  uniform sampler2D dry,trackMirror,puddleMirror,erosion;
  uniform highp sampler2DShadow shadowTex;
  uniform mat4 worldToSun;
  const float trackLevel=${trackLevel};
  const float puddleLevel=${puddleLevel};
  const vec3 extinction=vec3(${waterExtinction.toArray().join(',')});

  vec2 projectRay(vec3 dir){
    vec3 v=dir*mat3(cameraWorld);
    return .5+.5*v.xy/(max(-v.z,.001)*vec2(unproject[0][0],unproject[1][1]));
  }

  void main(){
    vec3 p=point(st);
    vec3 delta=mat3(cameraWorld)*p;
    vec3 eye=cameraWorld[3].xyz;
    vec3 bottom=eye+delta;
    bool flooded=bottom.y<trackLevel;
    float level=flooded?trackLevel:puddleLevel;
    float d=(level-eye.y)/min(delta.y,-.0001);
    vec3 hit=eye+delta*d;
    vec2 xz=hit.xz;
    vec2 loc=abs(xz);
    float wet=0.;
    if(flooded){
      bool stairs=loc.x<.96 && hit.z< -12. && hit.z> -19.5;
      if(loc.x<8.35 && loc.y<177. && (loc.x>4.25 || loc.y>54. || stairs))wet=1.;
    }else if(bottom.y<level && bottom.y>-.014 && loc.x<4.25 && loc.y<54.){
      wet=smoothstep(-.018,.026,waterMargin(xz));
    }
    if(wet<=0.){
      gl_FragColor=vec4(contact(texture2D(dry,st).rgb,st,p),max(1.,-p.z));
      return;
    }

    vec3 ray=normalize(delta);
    float range=length(eye-hit);
    vec2 slope=waterSlope(xz,flooded)*(1.-.83*smoothstep(6.,25.,range));
    vec3 n=normalize(vec3(slope.x,1.,slope.y));
    vec3 reflected=reflect(ray,n);
    vec2 ruv=projectRay(reflected*vec3(1.,-1.,1.));
    ruv.y=1.-ruv.y;
    vec3 reflection=flooded?texture2D(trackMirror,ruv).rgb:texture2D(puddleMirror,ruv).rgb;
    float incidence=clamp(dot(n,-ray),0.,1.);
    float fresnel=.024+.957*pow(1.-incidence,4.7);
    vec3 uv=(worldToSun*vec4(hit+vec3(0.,.019,0.),1.)).xyz;
    float sun=texture(shadowTex,uv);
    vec3 water;
    if(flooded){
      // A continuous reference plane avoids splitting a rail into two images
      // at its depth discontinuity. Reject lookups crossing the waterline.
      vec3 refracted=refract(ray,n,.751);
      float path=.69/max(-refracted.y,.3);
      vec2 bent=mix(st,projectRay(hit+refracted*path-eye),.24)+slope*.116;
      vec3 candidate=point(bent);
      vec3 wetPoint=eye+mat3(cameraWorld)*candidate;
      bool inside=min(bent.x,bent.y)>.001 && max(bent.x,bent.y)<.999;
      if(!inside || wetPoint.y>=level || abs(wetPoint.x)>8.36){
        bent=st;
        candidate=p;
        wetPoint=bottom;
      }
      // Both the texture and its contact shadows follow the refracted ray.
      // Caustic light modulates the albedo so even the bright filaments carry
      // the colour of rusty iron, wood or leaves instead of bleaching them.
      vec3 bed=contact(texture2D(dry,bent).rgb,bent,candidate);
      float depth=clamp(level-wetPoint.y,0.,2.);
      float ct=caustic(wetPoint.xz+depth*sunDir.xz*.72);
      float lit=texture(shadowTex,(worldToSun*vec4(wetPoint+vec3(0.,.045,0.),1.)).xyz);
      float shimmer=min(2.6,ct*1.43)*lit*smoothstep(0.,.34,depth);
      bed*=.93+shimmer;
      vec3 trans=exp(-extinction*depth/max(-refracted.y,.3));
      float tint=texture2D(erosion,xz*.123).r;
      vec3 scatter=mix(vec3(.009,.153,.205),vec3(.016,.47,.54),sun);
      scatter*=mix(vec3(.86,1.17,.83),vec3(.81,.82,1.17),tint);
      vec3 transmitted=bed*trans+scatter*(1.-trans)*(.74+.49*shimmer);
      float amount=min(.94,.047+.86*fresnel);
      water=mix(transmitted,reflection*vec3(.88,.99,1.04),amount);
    }else{
      // Shallow runoff has essentially no optical path through coloured water.
      vec3 slab=contact(texture2D(dry,st).rgb,st,p);
      vec3 film=mix(slab*vec3(.53,.59,.61),reflection,min(.96,.25+.95*fresnel));
      water=mix(slab,film,wet);
    }
    float spec=max(dot(reflected,sunDir),0.);
    water+=vec3(1.,.99,.91)*sun*wet*(17.*pow(spec,1860.)+.67*pow(spec,140.));
    water=mix(water,vec3(.255,.529,.83),1.-exp(-.000045*range*range));
    gl_FragColor=vec4(water,max(1.,-p.z*d));
  }
`
