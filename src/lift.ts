import * as T from 'three'
import { random } from './parts'
import { collapse, transit } from './transit'

// These impossible return tickets are only visible between the two wave fronts.
function print() {
  const sheet=document.createElement('canvas')
  sheet.width=640
  sheet.height=320
  const c=sheet.getContext('2d')!
  c.fillStyle='#e7e7d7'
  c.fillRect(0,0,640,320)
  c.strokeStyle='#73969c4d'
  for(let i=-10;i<=20;i++){
    for(let j=0;j<25;j++){
      c.beginPath()
      c.ellipse(i*46+Math.sin(j*.23)*45,j*14,26,14,.68,0,Math.PI*2)
      c.stroke()
    }
  }
  c.fillStyle='#bb5839'
  c.fillRect(0,0,640,27)
  c.fillStyle='#23222b'
  c.font='bold 41px "Yu Gothic", sans-serif'
  c.fillText('乗 車 券',30,80)
  c.font='bold 55px "Yu Gothic", sans-serif'
  c.fillText('高円寺　→　高円寺',30,164)
  c.font='28px monospace'
  c.fillText('当日限り有効　　下車前途無効',30,226)
  c.fillText('17:24:46     0427－00　 高円寺駅発行',30,286)
  c.beginPath()
  c.arc(544,79,32,0,Math.PI*2)
  c.lineWidth=5
  c.strokeStyle=c.fillStyle='#b63e27'
  c.stroke()
  c.fillText('済',530,88)
  const texture=new T.CanvasTexture(sheet)
  texture.colorSpace=T.SRGBColorSpace
  texture.anisotropy=4
  return texture
}

function tickets() {
  const plane=new T.PlaneGeometry(1,.5,10,2)
  const geometry=new T.InstancedBufferGeometry()
  geometry.index=plane.index
  geometry.attributes=plane.attributes
  const rng=random(172446)
  const count=216
  const a=new Float32Array(count*4)
  for(let i=0;i<count;i++){
    const x=(i%2?1:-1)*(1.39+1.83*rng())
    const z=i*.5-52.5+rng()
    a.set([x,z,rng(),rng()],i*4)
  }
  a.set([2.38,9.46,.78,.95],0)
  geometry.setAttribute('seed',new T.InstancedBufferAttribute(a,4))
  geometry.instanceCount=count
  const mat=new T.ShaderMaterial({
    uniforms:{pass:{value:print()},transit:transit.field},
    side:T.DoubleSide,
    vertexShader:/*glsl*/`
      uniform vec4 transit;
      attribute vec4 seed;
      varying vec2 ticketUV;
      varying vec3 lighting;
      mat2 rot(float a){
        float s=sin(a),c=cos(a);
        return mat2(c,s,-s,c);
      }
      void main(){
        float lag=clamp((seed.y-transit.w)*.021,-.5,.64);
        float t=transit.x-.86-lag*.48-seed.w*2.16;
        float rise=smoothstep(.0,1.83+seed.z*1.7,t);
        float fall=max(0.,transit.x-${collapse}+lag*.37+seed.z*.28);
        float phase=seed.z*161.+t*(.45+seed.w*.8);
        float height=rise*(.36+2.29*seed.z+.175*sin(phase));
        float lift=max(0.,height-fall*fall*2.98);
        float free=rise*(1.-smoothstep(0.,.96,fall));
        vec3 center=vec3(seed.x,lift+.013,seed.y);
        center.x+=free*(.22*sin(phase)+.13*cos(phase*1.87));
        center.z+=free*(.54*cos(phase)-.275*t);
        // One ticket pauses on an updraft in the opening aisle. Its path
        // stays in world space if the viewer walks past it.
        float drift=transit.x-5.12;
        if(gl_InstanceID==0){
          center.x=seed.x+.286*sin(drift*1.08);
          center.y=.014+max(0.,(1.49+.45*sin(drift*.67))*smoothstep(0.,1.46,t)-fall*fall*2.98);
          center.z=seed.y-.117*drift-.43*max(0.,drift-.97);
          lift=center.y-.014;
        }
        float fade=smoothstep(.0,.53,t)*(1.-smoothstep(.24,1.16,fall));
        fade*=smoothstep(.25,.69,distance(cameraPosition,center));
        // Cylindrical bending across the long edge, with a light torsion
        // through the paper as it turns. Flatten on contact with the deck.
        float loose=smoothstep(.0,.15,lift);
        vec3 p=position;
        float curve=loose*(.34*sin(phase*3.)+.21);
        p.z=curve*p.x*p.x+.078*p.x*p.y*loose;
        vec3 n=vec3(-2.*curve*p.x,-.078*p.x*loose,1.);
        mat2 spin=rot(3.*phase+seed.w*7.);
        mat2 roll=rot(-1.57+loose*(1.37+1.23*sin(phase*1.81)));
        mat2 yaw=rot(phase+seed.z*32.);
        if(gl_InstanceID==0) {
          spin=rot(.26+.55*drift);
          roll=rot(-1.57+loose*(1.42+.29*sin(drift*3.7)));
          yaw=rot(.15+.53*drift+1.47*max(0.,drift-.85));
        }
        p.xy=spin*p.xy; n.xy=spin*n.xy;
        p.yz=roll*p.yz; n.yz=roll*n.yz;
        p.xz=yaw*p.xz; n.xz=yaw*n.xz;
        vec3 world=center+p*(.103+.088*seed.w)*fade;
        float warm=pow(abs(dot(normalize(n),normalize(vec3(.55,.29,-.8)))),2.);
        lighting=vec3(.145,.287,.364)+vec3(1.41,.51,.109)*warm*transit.z;
        lighting*=mix(.4,1.,loose);
        ticketUV=uv;
        gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);
      }`,
    fragmentShader:`
      varying vec2 ticketUV;
      varying vec3 lighting;
      uniform sampler2D pass;
      void main(){
        vec3 ink=texture2D(pass,ticketUV).rgb;
        if(!gl_FrontFacing) ink=vec3(.26,.29,.3)*(.59+.4*ink);
        gl_FragColor=vec4(ink*lighting,1.);
      }`
  })
  return new T.Mesh(geometry,mat)
}

function embers() {
  const count=12000
  const rng=random(516)
  const dots=new Float32Array(count*3)
  for(let i=0;i<count;i++) dots.set([rng()*21-10.5,rng(),rng()*122-59],i*3)
  const geo=new T.BufferGeometry()
  geo.setAttribute('position',new T.BufferAttribute(dots,3))
  const mat=new T.ShaderMaterial({
    transparent:true,blending:T.AdditiveBlending,depthWrite:false,
    uniforms:{transit:transit.field},
    vertexShader:`
      uniform vec4 transit;
      varying float bright;
      varying float slant;
      void main(){
        float sec=transit.x;
        float id=float(gl_VertexID);
        float phase=id*2.413;
        float air=smoothstep(3.9,4.6,abs(position.x));
        float age=sec-.78-position.y*3.42;
        float v=clamp(age*.19,0.,1.);
        float rush=smoothstep(10.93,12.93,sec);
        float k=v*v*(3.-2.*v)+rush;
        float y=position.y*(3.6+air*15.)*k;
        vec3 p=vec3(position.x,y,position.z);
        p+=k*vec3(.43*sin(phase+age)+rush*2.1,.26*cos(phase+age*.81),.53*sin(phase+age*.65)-sec*.232-rush*4.);
        float d=distance(p,cameraPosition);
        float rhythm=.61+.39*sin(id*.98+sec*1.22);
        bright=transit.y*(1.-smoothstep(6.,23.,d))*smoothstep(.21,1.,d)*smoothstep(.02,.49,y);
        bright*=rhythm*rhythm*(1.14+5.2*position.y);
        slant=1.-rush*.79;
        gl_PointSize=clamp((37.*position.y+7.)/max(d,.2),3.1,26.);
        gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
      }`,
    fragmentShader:`
      varying float bright;
      varying float slant;
      void main() {
        vec2 p=gl_PointCoord-.5;
        float r=length(p);
        float a=length(p*vec2(1.,slant));
        float core=1.-smoothstep(.011,.129,a);
        vec3 spark=vec3(1.,.283,.038)*(.24*exp(-8.*r)+2.3*core);
        gl_FragColor=vec4(spark,bright*(1.-smoothstep(.33,.5,r)));
      }`
  })
  return new T.Points(geo,mat)
}

export function suspendedDebris(scene:T.Scene) {
  const group=new T.Group()
  for(const o of [tickets(),embers()]){
    o.frustumCulled=false
    group.add(o)
  }
  scene.add(group)
  return ()=>group.visible=transit.seconds>.46 && transit.seconds<collapse+1.44
}
