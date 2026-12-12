// Relative optical thickness of the plant tissue. The four squares in the
// grass atlas hold ivy, broad leaves, ferns and clumps of individual blades.
function tissue(finish:string){
  switch(finish){
    case 'groundcover':return /*glsl*/`
      vec2 local=fract(vMapUv*2.);
      float rib=1.-smoothstep(.005,.026,abs(local.x-.5));
      float grass=step(.5,vMapUv.x)*step(vMapUv.y,.5);
      float tip=smoothstep(.04,.93,local.y);
      float veins=smoothstep(.66,.93,sampledDiffuseColor.r);
      float blade=mix(1.28,.32,tip);
      float leaf=.98-.34*tip-.35*abs(local.x-.5)+.64*rib+.34*veins;
      float thickness=mix(leaf,blade,grass);
    `
    case 'crown':return /*glsl*/`
      // Stems painted into the branch textures absorb the transmitted light.
      float twig=1.-smoothstep(-.005,.04,sampledDiffuseColor.g-sampledDiffuseColor.r);
      float thickness=1.04-.51*smoothstep(.04,.45,sampledDiffuseColor.g)+4.*twig;
    `
    case 'riverGrass':return 'float thickness=mix(1.48,.49,leafUV.y);'
    case 'pond':return 'float thickness=leafUV.x;'
    case 'windfall':return 'float thickness=.86;'
  }
}

// Sample visibility on the sunward side of the sheet. A normal offset would
// push half the two-sided leaves into their own shadow when seen from below.
export const leafShadow=/*glsl*/`
  #include <shadowmap_vertex>
  #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
    vDirectionalShadowCoord[0]=directionalShadowMatrix[0]*vec4(worldPosition.xyz+.019*sunVector,1.);
  #endif
`

export function leafScattering(finish:string){
  const profile=tissue(finish)
  if(!profile)return ''
  return /*glsl*/`
    {
      ${profile}
      // Thin-sheet subsurface scattering. The back hemisphere of the probe
      // field supplies diffuse light even when the sun is hidden by a beam.
      vec3 pigment=clamp(diffuseColor.rgb,0.,1.);
      vec3 scatter=mix(pigment,sqrt(pigment),.54);
      vec3 opticalDepth=vec3(.82,.73,1.95)*thickness;
      vec3 transmission=scatter*exp(-opticalDepth);
      vec3 backside=stationLight(atStation,-worldN);
      reflectedLight.indirectDiffuse+=.46*RECIPROCAL_PI*backside*transmission;

      // Each era has just one directional key. Three has already applied its
      // PCF visibility to directLight, including the shadows of other leaves.
      #if NUM_DIR_LIGHTS > 0
        float back=-dot(geometryNormal,directLight.direction);
        float wrap=max(0.,(back+.24)/1.24);
        float alignment=-dot(geometryViewDir,directLight.direction);
        // Henyey-Greenstein forward scattering mixed with diffuse transport.
        const float g=.52;
        float phase=(1.-g*g)*pow(max(.01,1.+g*g-2.*g*alignment),-1.5);
        float path=.42*(1.-abs(back));
        vec3 filtered=transmission*exp(-opticalDepth*path);
        reflectedLight.directDiffuse+=RECIPROCAL_PI*directLight.color*filtered*wrap*(.63+.33*phase);
      #endif
    }
  `
}
