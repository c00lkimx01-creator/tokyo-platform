import * as T from 'three'
import { random } from './parts'

// Only a few of the airborne specks between the viewer and the sun
// catch the light. The same occluders shadow surfaces and particles.
export function dust(scene:T.Scene,sun:T.DirectionalLight){
  const rand=random(4338)
  const count=2300
  const points=new Float32Array(count*3)
  for(let i=0;i<count;i++) {
    points.set([rand()*9-4.5,rand()*3.4+.13,rand()*108-54],i*3)
  }
  const geometry=new T.BufferGeometry()
  geometry.setAttribute('position',new T.BufferAttribute(points,3))
  const seconds={value:0}
  const material=new T.ShaderMaterial({
    transparent:true,depthWrite:false,blending:T.AdditiveBlending,
    uniforms:{seconds,sunDir:{value:sun.position.clone().normalize()},worldToSun:{value:sun.shadow.matrix},
      sunDepth:{value:sun.shadow.map!.depthTexture}},
    vertexShader:`
      uniform float seconds;
      uniform vec3 sunDir;
      uniform mat4 worldToSun;
      varying vec3 shadowUV;
      varying float light;
      void main(){
        float id=float(gl_VertexID);
        float t=seconds*.45+id*2.684;
        vec3 p=position+vec3(.22*cos(t),.092*sin(1.5*t),.46*sin(.57*t));
        vec3 v=p-cameraPosition;
        float d=length(v);
        shadowUV=(worldToSun*vec4(p,1.)).xyz;
        float phase=.031+.65*pow(max(0.,dot(normalize(v),sunDir)),9.);
        light=phase*(1.-smoothstep(3.,10.,d))*smoothstep(.15,1.15,d)*(.7+.3*sin(t*5.));
        gl_PointSize=clamp(3.6/max(.15,d),1.3,6.);
        gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
      }`,
    fragmentShader:`
      uniform highp sampler2DShadow sunDepth;
      varying vec3 shadowUV;
      varying float light;
      void main(){
        float glow=1.-smoothstep(.0,.5,length(gl_PointCoord-.5));
        gl_FragColor=vec4(1.,.821,.59,glow*light*texture(sunDepth,shadowUV));
      }`
  })
  scene.add(new T.Points(geometry,material))
  return (t:number)=>seconds.value=t
}
