export const MATERIAL_VERTEX = `#version 300 es
out vec2 uv;
void main() {
    uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    gl_Position = vec4(2.0 * uv - 1.0, 0.0, 1.0);
}`;

export const MATERIAL_FRAGMENT = `#version 300 es
precision highp float;
in vec2 uv;
out vec4 result;
uniform sampler2D photo;
uniform vec2 size;
uniform vec4 rect, tint;
uniform float radius, depth, blur, travel, light, dispersion, saturation, sharpness;
uniform bool clearGlass, dark;
const vec3 luma = vec3(.213,.715,.072);

float shoulder(vec2 q, float r) {
    if (r < 1.0 || q.y <= .55*r || q.x <= -.525*r) return 0.0;
    float z = q.x * 40.0 / r;
    float join = z < 0.0 ? .601 * pow(max(0.0,1.0+z/21.0),1.41)
                         : max(0.0,.601+z*(.056+z*(-.0083+z*.000187)));
    return join * (r/40.0) * smoothstep(.55,.90,q.y/r);
}

vec3 sampleLayer(vec2 p, float sigma, vec2 stepUV, float density) {
    if (sigma < .1) return textureLod(photo,p,0.0).rgb;
    if (sigma*density < .7) {
        vec2 o = stepUV * sigma;
        vec2 m = vec2(o.x,-o.y);
        return .25*(textureLod(photo,p+o,0.0).rgb+textureLod(photo,p-o,0.0).rgb+
                    textureLod(photo,p+m,0.0).rgb+textureLod(photo,p-m,0.0).rgb);
    }
    float lod = max(0.0,log2(max(1.0,sigma*density/.87)));
    vec2 s = stepUV * max(.50/density, sigma*1.38);
    vec2 x = vec2(s.x,0.0), y = vec2(0.0,s.y);
    vec3 a = textureLod(photo,p,lod).rgb*4.0;
    a += 2.0*(textureLod(photo,p-x,lod).rgb+textureLod(photo,p+x,lod).rgb+
              textureLod(photo,p-y,lod).rgb+textureLod(photo,p+y,lod).rgb);
    a += textureLod(photo,p+x+y,lod).rgb+textureLod(photo,p-x-y,lod).rgb+
         textureLod(photo,p+x-y,lod).rgb+textureLod(photo,p-x+y,lod).rgb;
    return a/16.0;
}

vec3 sampleEdge(vec2 p, vec2 offset, float lod) {
    return (textureLod(photo,p-offset,lod).rgb+textureLod(photo,p,lod).rgb+
            textureLod(photo,p+offset,lod).rgb)/3.0;
}

vec3 tone(vec3 s) {
    float y = dot(s,luma);
    vec3 chroma = s-y;
    if (clearGlass) {
        float clarity = 1.0-min(1.0,blur/1.5);
        return .125-.045*clarity+.955*y+(1.061+.105*clarity)*chroma;
    }
    if (!dark) return .524+.474*y+.907*chroma;
    return .124+.985*y-.487*y*y+(1.24-.31*y)*chroma;
}

void main() {
    vec2 p = (uv-.5)*size;
    vec2 q = abs(p)-.5*size+radius;
    vec2 outer = max(q,0.0);
    float bend = shoulder(size.x >= size.y ? q : q.yx, radius);
    float len = length(outer);
    float sd = radius-len-min(max(q.x,q.y),0.0)-bend;
    float pixel = abs(dFdx(p.x));
    float cover = clamp(.5+sd/max(.25,fwidth(sd)),0.0,1.0);
    if (cover <= 0.0) { result=vec4(0.0); return; }
    float d = max(sd,0.0);
    vec2 n = vec2(0.0);
    vec2 lens = vec2(0.0);
    float sag = 0.0;
    float stretch = 0.0;
    if (d < depth || (d < 8.0 && light > 0.0)) {
        n = (len > .0001 ? outer/len :
            (q.x > q.y ? vec2(1,0) : vec2(0,1))) * sign(p);
        float t = max(0.0,1.0-d/depth);
        float slope = sqrt(max(0.0,1.0-t*t));
        sag = 1.0-slope;
        stretch = pixel*travel*t/(depth*max(.08,slope));
        lens = n;
        if (!clearGlass) {
            if (size.x > size.y) lens.x += .468*p.x/(.5*size.x)*(1.0-abs(n.x));
            if (size.y > size.x) lens.y += .468*p.y/(.5*size.y)*(1.0-abs(n.y));
        }
    }
    float shift = travel*sag;
    vec2 stepUV = rect.zw/size;
    vec2 base = rect.xy+uv*rect.zw;
    vec2 ray = base-lens*shift*stepUV;
    float density = max(.001,float(textureSize(photo,0).x)*stepUV.x);
    float sigma = blur*(clearGlass ? .282 : .031)*(1.0-sharpness);
    float focus = smoothstep(.0,.13,sag)*min(1.0,travel);
    vec3 sharp, spectral;
    vec2 delta = .5*dispersion*lens*sag*stepUV;
    bool split = dispersion*sag*density > .01;
    if (stretch > .42*pixel && sigma < .6) {
        float span = .32*(stretch+.6*pixel);
        vec2 offset = lens*stepUV*span;
        float footprint = density*stretch;
        float bandwidth = mix(.28,.42,smoothstep(2.0,6.0,footprint));
        float lod = log2(max(1.0,max(.9*sigma*density,footprint*bandwidth)));
        vec3 lo = textureLod(photo,ray-offset,lod).rgb;
        vec3 mid = textureLod(photo,ray,lod).rgb;
        vec3 hi = textureLod(photo,ray+offset,lod).rgb;
        sharp = (lo+mid+hi)/3.0;
        spectral = sharp;
        if (split) {
            float weight = .5*dispersion*sag/span;
            if (weight <= 1.0) {
                vec2 outerRB = vec2(textureLod(photo,ray+delta+offset,lod).r,
                                    textureLod(photo,ray-delta-offset,lod).b);
                spectral.rb = (mix(vec2(lo.r,hi.b),vec2(hi.r,lo.b),weight)+mid.rb+outerRB)/3.0;
            } else {
                spectral.r = sampleEdge(ray+delta,offset,lod).r;
                spectral.b = sampleEdge(ray-delta,offset,lod).b;
            }
        }
    } else {
        sharp = sampleLayer(ray,sigma,stepUV,density);
        spectral = sharp;
        if (split) {
            spectral.r = sampleLayer(ray+delta,sigma,stepUV,density).r;
            spectral.b = sampleLayer(ray-delta,sigma,stepUV,density).b;
        }
    }
    vec3 scene = spectral;
    if (sharpness < 1.0 && clearGlass && blur > .0) {
        float detail = .50+.21*focus+.26*(1.0-smoothstep(0.0,1.5,blur));
        scene = mix(sampleLayer(ray,blur*1.50,stepUV,density),spectral,mix(detail,1.0,sharpness));
    } else if (sharpness < 1.0 && !clearGlass && blur > .0) {
        vec2 hazeRay = mix(ray,base,.87*smoothstep(0.0,11.0,blur));
        vec3 diffuse = sampleLayer(hazeRay,blur*(dark ? 1.15 : 1.04),stepUV,density);
        vec3 medium = sampleLayer(ray,blur*.193,stepUV,density);
        float detail = (dark ? .105 : .198)+.105*focus;
        float soft = dark ? .130 : .026;
        scene = diffuse+(medium-diffuse)*soft+(sharp-diffuse)*detail+.33*(spectral-sharp);
        if (!dark) {
            float micro = length(medium-diffuse);
            float chroma = length(diffuse-vec3(dot(diffuse,luma)));
            scene += .075*smoothstep(0.0,1.6,d)*smoothstep(.026,.155,micro)*smoothstep(.045,.2,chroma);
        }
        scene = mix(scene,spectral,sharpness);
    }
    vec3 color = tone(scene);
    color = mix(vec3(dot(color,luma)),color,saturation);
    color = mix(color,tint.rgb,tint.a);
    if (d < 8.0 && light > 0.0) {
        float slope = 1.0-abs(n.y);
        float peak = max(0.0,1.0-1.17*slope);
        float haze = max(0.0,1.0-2.70*slope);
        peak *= peak;
        haze *= haze;
        float along = clamp(abs(p.x)/(.5*size.x),0.0,1.0);
        float modulation = clearGlass ? 1.0 : 1.0-.271*smoothstep(.0,.74,along);
        float edge = 1.0-smoothstep(.11,1.305,d);
        float skirt = exp(-.48*d)*(1.0-smoothstep(5.0,8.0,d));
        float energy = (clearGlass ? .48 : .246)*modulation*light;
        float rimSigma = blur*(clearGlass ? 1.50 : dark ? 1.15 : 1.04);
        float rimLod = log2(max(1.0,rimSigma*density*3.46));
        vec3 ambient = textureLod(photo,base,rimLod).rgb;
        vec3 hue = ambient-dot(ambient,luma);
        vec3 sparkle = clearGlass ? clamp(.715+1.21*color+.52*hue,.73,1.55)
                                  : 1.0+.85*hue;
        sparkle *= 1.0-.15*smoothstep(.19,.7,bend);
        color += energy*sparkle*(.694*edge*peak+.343*skirt*haze);
        color *= 1.0-.018*(1.0-peak)*(1.0-smoothstep(0.0,1.1,d));
    }
    result = vec4(clamp(color,0.0,1.0)*cover,cover);
}`;

export function createMaterialUniforms(gl: WebGLRenderingContext, program: WebGLProgram) {
    const scalar = (name: string, integer = false) => {
        const location = gl.getUniformLocation(program, name);
        let previous: number;
        return (value: number) => {
            if (value === previous) return;
            if (integer) gl.uniform1i(location, value);
            else gl.uniform1f(location, value);
            previous = value;
        };
    };
    const vector = (name: string) => {
        const location = gl.getUniformLocation(program, name);
        let a: number, b: number, c: number, d: number;
        return (x: number, y: number, z: number, w: number) => {
            if (x === a && y === b && z === c && w === d) return;
            gl.uniform4f(location, x, y, z, w);
            a = x;
            b = y;
            c = z;
            d = w;
        };
    };
    const size = gl.getUniformLocation(program, "size");
    let width: number, height: number;
    return {
        size(w: number, h: number) {
            if (width === w && height === h) return;
            gl.uniform2f(size, w, h);
            width = w;
            height = h;
        },
        rect: vector("rect"),
        tint: vector("tint"),
        radius: scalar("radius"),
        depth: scalar("depth"),
        travel: scalar("travel"),
        dispersion: scalar("dispersion"),
        clearGlass: scalar("clearGlass", true),
        dark: scalar("dark", true),
        blur: scalar("blur"),
        sharpness: scalar("sharpness"),
        light: scalar("light"),
        saturation: scalar("saturation"),
    };
}
