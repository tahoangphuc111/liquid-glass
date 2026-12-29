function normalizedRgb(redByte: number, greenByte: number, blueByte: number): readonly [number, number, number] {
    return [redByte / 255, greenByte / 255, blueByte / 255];
}

const NAMED_CSS_RGB: Record<string, readonly [number, number, number]> = Object.assign(
    Object.create(null) as Record<string, readonly [number, number, number]>,
    {
    aliceblue: normalizedRgb(240, 248, 255),
    antiquewhite: normalizedRgb(250, 235, 215),
    aqua: [0, 1, 1],
    aquamarine: normalizedRgb(127, 255, 212),
    azure: normalizedRgb(240, 255, 255),
    beige: normalizedRgb(245, 245, 220),
    bisque: normalizedRgb(255, 228, 196),
    black: [0, 0, 0],
    blanchedalmond: normalizedRgb(255, 235, 205),
    blue: [0, 0, 1],
    blueviolet: normalizedRgb(138, 43, 226),
    brown: normalizedRgb(165, 42, 42),
    burlywood: normalizedRgb(222, 184, 135),
    cadetblue: normalizedRgb(95, 158, 160),
    chartreuse: normalizedRgb(127, 255, 0),
    chocolate: normalizedRgb(210, 105, 30),
    coral: normalizedRgb(255, 127, 80),
    cornflowerblue: normalizedRgb(100, 149, 237),
    cornsilk: normalizedRgb(255, 248, 220),
    crimson: normalizedRgb(220, 20, 60),
    cyan: [0, 1, 1],
    darkblue: normalizedRgb(0, 0, 139),
    darkcyan: normalizedRgb(0, 139, 139),
    darkgoldenrod: normalizedRgb(184, 134, 11),
    darkgray: normalizedRgb(169, 169, 169),
    darkgreen: normalizedRgb(0, 100, 0),
    darkgrey: normalizedRgb(169, 169, 169),
    darkkhaki: normalizedRgb(189, 183, 107),
    darkmagenta: normalizedRgb(139, 0, 139),
    darkolivegreen: normalizedRgb(85, 107, 47),
    darkorange: normalizedRgb(255, 140, 0),
    darkorchid: normalizedRgb(153, 50, 204),
    darkred: normalizedRgb(139, 0, 0),
    darksalmon: normalizedRgb(233, 150, 122),
    darkseagreen: normalizedRgb(143, 188, 143),
    darkslateblue: normalizedRgb(72, 61, 139),
    darkslategray: normalizedRgb(47, 79, 79),
    darkslategrey: normalizedRgb(47, 79, 79),
    darkturquoise: normalizedRgb(0, 206, 209),
    darkviolet: normalizedRgb(148, 0, 211),
    deeppink: normalizedRgb(255, 20, 147),
    deepskyblue: normalizedRgb(0, 191, 255),
    dimgray: normalizedRgb(105, 105, 105),
    dimgrey: normalizedRgb(105, 105, 105),
    dodgerblue: normalizedRgb(30, 144, 255),
    firebrick: normalizedRgb(178, 34, 34),
    floralwhite: normalizedRgb(255, 250, 240),
    forestgreen: normalizedRgb(34, 139, 34),
    fuchsia: [1, 0, 1],
    gainsboro: normalizedRgb(220, 220, 220),
    ghostwhite: normalizedRgb(248, 248, 255),
    gold: normalizedRgb(255, 215, 0),
    goldenrod: normalizedRgb(218, 165, 32),
    gray: normalizedRgb(128, 128, 128),
    green: normalizedRgb(0, 128, 0),
    greenyellow: normalizedRgb(173, 255, 47),
    grey: normalizedRgb(128, 128, 128),
    honeydew: normalizedRgb(240, 255, 240),
    hotpink: normalizedRgb(255, 105, 180),
    indianred: normalizedRgb(205, 92, 92),
    indigo: normalizedRgb(75, 0, 130),
    ivory: normalizedRgb(255, 255, 240),
    khaki: normalizedRgb(240, 230, 140),
    lavender: normalizedRgb(230, 230, 250),
    lavenderblush: normalizedRgb(255, 240, 245),
    lawngreen: normalizedRgb(124, 252, 0),
    lemonchiffon: normalizedRgb(255, 250, 205),
    lightblue: normalizedRgb(173, 216, 230),
    lightcoral: normalizedRgb(240, 128, 128),
    lightcyan: normalizedRgb(224, 255, 255),
    lightgoldenrodyellow: normalizedRgb(250, 250, 210),
    lightgray: normalizedRgb(211, 211, 211),
    lightgreen: normalizedRgb(144, 238, 144),
    lightgrey: normalizedRgb(211, 211, 211),
    lightpink: normalizedRgb(255, 182, 193),
    lightsalmon: normalizedRgb(255, 160, 122),
    lightseagreen: normalizedRgb(32, 178, 170),
    lightskyblue: normalizedRgb(135, 206, 250),
    lightslategray: normalizedRgb(119, 136, 153),
    lightslategrey: normalizedRgb(119, 136, 153),
    lightsteelblue: normalizedRgb(176, 196, 222),
    lightyellow: normalizedRgb(255, 255, 224),
    lime: [0, 1, 0],
    limegreen: normalizedRgb(50, 205, 50),
    linen: normalizedRgb(250, 240, 230),
    magenta: [1, 0, 1],
    maroon: normalizedRgb(128, 0, 0),
    mediumaquamarine: normalizedRgb(102, 205, 170),
    mediumblue: normalizedRgb(0, 0, 205),
    mediumorchid: normalizedRgb(186, 85, 211),
    mediumpurple: normalizedRgb(147, 112, 219),
    mediumseagreen: normalizedRgb(60, 179, 113),
    mediumslateblue: normalizedRgb(123, 104, 238),
    mediumspringgreen: normalizedRgb(0, 250, 154),
    mediumturquoise: normalizedRgb(72, 209, 204),
    mediumvioletred: normalizedRgb(199, 21, 133),
    midnightblue: normalizedRgb(25, 25, 112),
    mintcream: normalizedRgb(245, 255, 250),
    mistyrose: normalizedRgb(255, 228, 225),
    moccasin: normalizedRgb(255, 228, 181),
    navajowhite: normalizedRgb(255, 222, 173),
    navy: normalizedRgb(0, 0, 128),
    oldlace: normalizedRgb(253, 245, 230),
    olive: normalizedRgb(128, 128, 0),
    olivedrab: normalizedRgb(107, 142, 35),
    orange: normalizedRgb(255, 165, 0),
    orangered: normalizedRgb(255, 69, 0),
    orchid: normalizedRgb(218, 112, 214),
    palegoldenrod: normalizedRgb(238, 232, 170),
    palegreen: normalizedRgb(152, 251, 152),
    paleturquoise: normalizedRgb(175, 238, 238),
    palevioletred: normalizedRgb(219, 112, 147),
    papayawhip: normalizedRgb(255, 239, 213),
    peachpuff: normalizedRgb(255, 218, 185),
    peru: normalizedRgb(205, 133, 63),
    pink: normalizedRgb(255, 192, 203),
    plum: normalizedRgb(221, 160, 221),
    powderblue: normalizedRgb(176, 224, 230),
    purple: normalizedRgb(128, 0, 128),
    rebeccapurple: normalizedRgb(102, 51, 153),
    red: [1, 0, 0],
    rosybrown: normalizedRgb(188, 143, 143),
    royalblue: normalizedRgb(65, 105, 225),
    saddlebrown: normalizedRgb(139, 69, 19),
    salmon: normalizedRgb(250, 128, 114),
    sandybrown: normalizedRgb(244, 164, 96),
    seagreen: normalizedRgb(46, 139, 87),
    seashell: normalizedRgb(255, 245, 238),
    sienna: normalizedRgb(160, 82, 45),
    silver: normalizedRgb(192, 192, 192),
    skyblue: normalizedRgb(135, 206, 235),
    slateblue: normalizedRgb(106, 90, 205),
    slategray: normalizedRgb(112, 128, 144),
    slategrey: normalizedRgb(112, 128, 144),
    snow: normalizedRgb(255, 250, 250),
    springgreen: normalizedRgb(0, 255, 127),
    steelblue: normalizedRgb(70, 130, 180),
    tan: normalizedRgb(210, 180, 140),
    teal: normalizedRgb(0, 128, 128),
    thistle: normalizedRgb(216, 191, 216),
    tomato: normalizedRgb(255, 99, 71),
    turquoise: normalizedRgb(64, 224, 208),
    violet: normalizedRgb(238, 130, 238),
    wheat: normalizedRgb(245, 222, 179),
    white: [1, 1, 1],
    whitesmoke: normalizedRgb(245, 245, 245),
    yellow: [1, 1, 0],
    yellowgreen: normalizedRgb(154, 205, 50),
    },
);

function clamp01(value: number): number {
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
}

export function linearSrgbToSrgbChannel(linear: number): number {
    return clamp01(encodeExtendedSrgb(linear));
}

// Keep signed, out-of-gamut channels until interpolation is complete.
function encodeExtendedSrgb(linear: number): number {
    if (!Number.isFinite(linear)) return 0;
    const sign = linear < 0 ? -1 : 1;
    const abs = Math.abs(linear);
    const encoded = abs <= 0.0031308 ? 12.92 * abs : 1.055 * Math.pow(abs, 1 / 2.4) - 0.055;
    return sign * encoded;
}

export function srgbChannelToLinear(srgb: number): number {
    if (!Number.isFinite(srgb)) return 0;
    const abs = Math.abs(srgb);
    const sign = srgb < 0 ? -1 : 1;
    const linear = abs <= 0.04045 ? abs / 12.92 : Math.pow((abs + 0.055) / 1.055, 2.4);
    return sign * linear;
}

function xyzD65ToSrgb(xyzX: number, xyzY: number, xyzZ: number): [number, number, number] {
    const rLin = 3.2409699419045213 * xyzX - 1.5373831775700935 * xyzY - 0.4986107602930033 * xyzZ;
    const gLin = -0.9692436362808798 * xyzX + 1.8759675015077206 * xyzY + 0.0415550574071756 * xyzZ;
    const bLin = 0.0556300796969936 * xyzX - 0.2039769588889765 * xyzY + 1.0569715142428786 * xyzZ;
    return [
        encodeExtendedSrgb(rLin),
        encodeExtendedSrgb(gLin),
        encodeExtendedSrgb(bLin),
    ];
}

function oklabToSrgb(lightness: number, labA: number, labB: number): [number, number, number] {
    const lRoot = lightness + 0.3963377774 * labA + 0.2158037573 * labB;
    const mRoot = lightness - 0.1055613458 * labA - 0.0638541728 * labB;
    const sRoot = lightness - 0.0894841775 * labA - 1.2914855480 * labB;
    const lCube = lRoot * lRoot * lRoot;
    const mCube = mRoot * mRoot * mRoot;
    const sCube = sRoot * sRoot * sRoot;
    const rLin = 4.0767416621 * lCube - 3.3077115913 * mCube + 0.2309699292 * sCube;
    const gLin = -1.2684380046 * lCube + 2.6097574011 * mCube - 0.3413193965 * sCube;
    const bLin = -0.0041960863 * lCube - 0.7034186147 * mCube + 1.7076147010 * sCube;
    return [
        encodeExtendedSrgb(rLin),
        encodeExtendedSrgb(gLin),
        encodeExtendedSrgb(bLin),
    ];
}

function xyzD50ToD65Srgb(xD50: number, yD50: number, zD50: number): [number, number, number] {
    const rLin = 3.1341359569958698 * xD50 - 1.6173863321612534 * yD50 - 0.49066194600835317 * zD50;
    const gLin = -0.9787955029120893 * xD50 + 1.9162545672595241 * yD50 + 0.03344273116131948 * zD50;
    const bLin = 0.07195537988411677 * xD50 - 0.2289768264158322 * yD50 + 1.4053860583241256 * zD50;
    return [
        encodeExtendedSrgb(rLin),
        encodeExtendedSrgb(gLin),
        encodeExtendedSrgb(bLin),
    ];
}

function cieLabD50ToSrgb(lightness: number, labA: number, labB: number): [number, number, number] {
    const kappa = 24389 / 27;
    const epsilon = 216 / 24389;
    const fy = (lightness + 16) / 116;
    const fx = labA / 500 + fy;
    const fz = fy - labB / 200;

    const fx3 = fx * fx * fx;
    const fz3 = fz * fz * fz;
    const xr = fx3 > epsilon ? fx3 : (116 * fx - 16) / kappa;
    const yr = lightness > kappa * epsilon ? fy * fy * fy : lightness / kappa;
    const zr = fz3 > epsilon ? fz3 : (116 * fz - 16) / kappa;

    const xD50 = xr * (0.3457 / 0.3585);
    const zD50 = zr * ((1 - 0.3457 - 0.3585) / 0.3585);
    return xyzD50ToD65Srgb(xD50, yr, zD50);
}

function displayP3ToSrgb(redP3: number, greenP3: number, blueP3: number): [number, number, number] {
    const rLin = srgbChannelToLinear(redP3);
    const gLin = srgbChannelToLinear(greenP3);
    const bLin = srgbChannelToLinear(blueP3);
    return [
        encodeExtendedSrgb(1.2249401762805598 * rLin - 0.22494017628056007 * gLin),
        encodeExtendedSrgb(-0.04205695470968818 * rLin + 1.0420569547096885 * gLin),
        encodeExtendedSrgb(
            -0.019637554590334415 * rLin - 0.07863604555063179 * gLin + 1.0982736001409665 * bLin,
        ),
    ];
}

function a98RgbToLinear(channel: number): number {
    if (!Number.isFinite(channel)) return 0;
    const sign = channel < 0 ? -1 : 1;
    return sign * Math.pow(Math.abs(channel), 563 / 256);
}

function a98RgbToSrgb(red: number, green: number, blue: number): [number, number, number] {
    const rLin = a98RgbToLinear(red);
    const gLin = a98RgbToLinear(green);
    const bLin = a98RgbToLinear(blue);
    return [
        encodeExtendedSrgb(1.3983557439607779 * rLin - 0.39835574396077844 * gLin),
        encodeExtendedSrgb(gLin),
        encodeExtendedSrgb(-0.042928989294473155 * gLin + 1.0429289892944733 * bLin),
    ];
}

function proPhotoToLinear(channel: number): number {
    if (!Number.isFinite(channel)) return 0;
    const sign = channel < 0 ? -1 : 1;
    const abs = Math.abs(channel);
    return sign * (abs <= 16 / 512 ? abs / 16 : Math.pow(abs, 1.8));
}

function proPhotoToSrgb(red: number, green: number, blue: number): [number, number, number] {
    const rLin = proPhotoToLinear(red);
    const gLin = proPhotoToLinear(green);
    const bLin = proPhotoToLinear(blue);
    return [
        encodeExtendedSrgb(
            2.034367530264265 * rLin - 0.7276346979586674 * gLin - 0.3067328417215192 * bLin,
        ),
        encodeExtendedSrgb(
            -0.22882676452720851 * rLin + 1.2317535278163025 * gLin - 0.0029267161946770724 * bLin,
        ),
        encodeExtendedSrgb(
            -0.008558453633062305 * rLin - 0.15326825265085825 * gLin + 1.1618266466134592 * bLin,
        ),
    ];
}

function rec2020ToLinear(channel: number): number {
    if (!Number.isFinite(channel)) return 0;
    const sign = channel < 0 ? -1 : 1;
    const abs = Math.abs(channel);
    const alpha = 1.09929682680944;
    const beta = 0.018053968510807;
    return sign * (abs < beta * 4.5 ? abs / 4.5 : Math.pow((abs + alpha - 1) / alpha, 1 / 0.45));
}

function rec2020ToSrgb(red: number, green: number, blue: number): [number, number, number] {
    const rLin = rec2020ToLinear(red);
    const gLin = rec2020ToLinear(green);
    const bLin = rec2020ToLinear(blue);
    return [
        encodeExtendedSrgb(
            1.6604910021084347 * rLin - 0.5876411387885493 * gLin - 0.07284986331988486 * bLin,
        ),
        encodeExtendedSrgb(
            -0.12455047452159085 * rLin + 1.13289989712596 * gLin - 0.008349422604369508 * bLin,
        ),
        encodeExtendedSrgb(
            -0.018150763354905293 * rLin - 0.10057889800800734 * gLin + 1.118729661362913 * bLin,
        ),
    ];
}

function hwbToSrgb(hueDeg: number, whiteness: number, blackness: number): [number, number, number] {
    const w = clamp01(whiteness);
    const b = clamp01(blackness);
    if (w + b >= 1) {
        const gray = w / (w + b);
        return [gray, gray, gray];
    }
    const [red, green, blue] = hslToSrgb(hueDeg, 1, 0.5);
    const scale = 1 - w - b;
    return [clamp01(red * scale + w), clamp01(green * scale + w), clamp01(blue * scale + w)];
}

function srgbToOklab(red: number, green: number, blue: number): [number, number, number] {
    const rLin = srgbChannelToLinear(red);
    const gLin = srgbChannelToLinear(green);
    const bLin = srgbChannelToLinear(blue);
    const lRoot = Math.cbrt(0.4122214708 * rLin + 0.5363325363 * gLin + 0.0514459929 * bLin);
    const mRoot = Math.cbrt(0.2119034982 * rLin + 0.6806995451 * gLin + 0.1073969566 * bLin);
    const sRoot = Math.cbrt(0.0883024619 * rLin + 0.2817188376 * gLin + 0.6299787005 * bLin);
    return [
        0.2104542553 * lRoot + 0.793617785 * mRoot - 0.0040720468 * sRoot,
        1.9779984951 * lRoot - 2.428592205 * mRoot + 0.4505937099 * sRoot,
        0.0259040371 * lRoot + 0.7827717662 * mRoot - 0.808675766 * sRoot,
    ];
}

function srgbToHsl(red: number, green: number, blue: number): [number, number, number] {
    const maxC = Math.max(red, green, blue);
    const minC = Math.min(red, green, blue);
    const lightness = (maxC + minC) * 0.5;
    const delta = maxC - minC;
    if (delta <= 1e-6) return [0, 0, lightness];
    const saturation = delta / (1 - Math.abs(2 * lightness - 1));
    let hue = 0;
    if (maxC === red) {
        hue = ((green - blue) / delta) % 6;
    } else if (maxC === green) {
        hue = (blue - red) / delta + 2;
    } else {
        hue = (red - green) / delta + 4;
    }
    return [((hue * 60) % 360 + 360) % 360, saturation, lightness];
}

function srgbToXyzD65(red: number, green: number, blue: number): [number, number, number] {
    const rLin = srgbChannelToLinear(red);
    const gLin = srgbChannelToLinear(green);
    const bLin = srgbChannelToLinear(blue);
    return [
        0.4123907992659595 * rLin + 0.357584339383878 * gLin + 0.1804807884018343 * bLin,
        0.21263900587151036 * rLin + 0.715168678767756 * gLin + 0.07219231536073371 * bLin,
        0.01933081871559185 * rLin + 0.11919477979462599 * gLin + 0.9505321522496607 * bLin,
    ];
}

function xyzD65ToD50(xD65: number, yD65: number, zD65: number): [number, number, number] {
    return [
        1.0479298208405488 * xD65 + 0.022946793341019088 * yD65 - 0.05019222954313557 * zD65,
        0.029627815688159344 * xD65 + 0.990434484573249 * yD65 - 0.01707382502938514 * zD65,
        -0.009243058152591178 * xD65 + 0.015055144896577895 * yD65 + 0.7518742899580008 * zD65,
    ];
}

const LAB_EPSILON = 216 / 24389;
const LAB_KAPPA = 24389 / 27;

function labTransfer(ratio: number): number {
    return ratio > LAB_EPSILON ? Math.cbrt(ratio) : (LAB_KAPPA * ratio + 16) / 116;
}

function linearXyzD65ToDisplayP3(xD65: number, yD65: number, zD65: number): [number, number, number] {
    return [
        encodeExtendedSrgb(2.493496911941425 * xD65 - 0.9313836179191237 * yD65 - 0.4027107844507168 * zD65),
        encodeExtendedSrgb(-0.8294889695615747 * xD65 + 1.7626640603183459 * yD65 + 0.023624685841943584 * zD65),
        encodeExtendedSrgb(0.03584583024378436 * xD65 - 0.07617238926804176 * yD65 + 0.9568845240076871 * zD65),
    ];
}

function srgbToCieLabD50(red: number, green: number, blue: number): [number, number, number] {
    const [xD65, yD65, zD65] = srgbToXyzD65(red, green, blue);
    const [xD50, yD50, zD50] = xyzD65ToD50(xD65, yD65, zD65);
    const xr = xD50 / (0.3457 / 0.3585);
    const yr = yD50;
    const zr = zD50 / ((1 - 0.3457 - 0.3585) / 0.3585);
    const fx = labTransfer(xr);
    const fy = labTransfer(yr);
    const fz = labTransfer(zr);
    return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

function srgbToHwb(red: number, green: number, blue: number): [number, number, number] {
    const [hue] = srgbToHsl(red, green, blue);
    const whiteness = Math.min(red, green, blue);
    const blackness = 1 - Math.max(red, green, blue);
    return [hue, whiteness, blackness];
}

// Only memoize exact byte channels. Fractional CSS colors retain their full precision.
const linearBytes: number[] = [];

function luminanceChannel(value: number): number {
    const channel = clamp01(value);
    const byte = channel * 255;
    if (!Number.isInteger(byte)) return srgbChannelToLinear(channel);
    return linearBytes[byte] ??= srgbChannelToLinear(channel);
}

export function computeRelativeLuminance(color: string | readonly [number, number, number]): number {
    const rgb = typeof color === "string" ? (parseCssColorToRgbaReadonly(color) ?? WHITE_RGBA) : color;
    const rLin = luminanceChannel(rgb[0]);
    const gLin = luminanceChannel(rgb[1]);
    const bLin = luminanceChannel(rgb[2]);
    return 0.2126 * rLin + 0.7152 * gLin + 0.0722 * bLin;
}

export function computeWcagContrastRatio(
    foreground: string | readonly [number, number, number],
    background: string | readonly [number, number, number],
): number {
    const lumaFirst = computeRelativeLuminance(foreground);
    const lumaSecond = computeRelativeLuminance(background);
    const lighter = Math.max(lumaFirst, lumaSecond);
    const darker = Math.min(lumaFirst, lumaSecond);
    return (lighter + 0.05) / (darker + 0.05);
}

function interpolateHueDeg(hueA: number, hueB: number, t: number, mode: string): number {
    const a = ((hueA % 360) + 360) % 360;
    const b = ((hueB % 360) + 360) % 360;
    let delta = b - a;
    if (mode === "longer") {
        if (delta > 0 && delta < 180) delta -= 360;
        else if (delta <= 0 && delta > -180) delta += 360;
    } else if (mode === "increasing") {
        if (delta < 0) delta += 360;
    } else if (mode === "decreasing") {
        if (delta > 0) delta -= 360;
    } else {
        if (delta > 180) delta -= 360;
        else if (delta < -180) delta += 360;
    }
    return ((a + delta * t) % 360 + 360) % 360;
}

function hslToSrgb(hueDeg: number, sat: number, light: number): [number, number, number] {
    const wrappedHue = ((hueDeg % 360) + 360) % 360;
    const saturation = clamp01(sat);
    const lightness = clamp01(light);
    const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
    const hueSector = wrappedHue / 60;
    const second = chroma * (1 - Math.abs((hueSector % 2) - 1));
    const match = lightness - chroma * 0.5;
    let r = 0;
    let g = 0;
    let b = 0;
    if (hueSector < 1) {
        r = chroma;
        g = second;
    } else if (hueSector < 2) {
        r = second;
        g = chroma;
    } else if (hueSector < 3) {
        g = chroma;
        b = second;
    } else if (hueSector < 4) {
        g = second;
        b = chroma;
    } else if (hueSector < 5) {
        r = second;
        b = chroma;
    } else {
        r = chroma;
        b = second;
    }
    return [clamp01(r + match), clamp01(g + match), clamp01(b + match)];
}

const STRICT_NUMBER_OR_PERCENT_PATTERN = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?%?$/;
const STRICT_ANGLE_OR_NUMBER_PATTERN = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?(?:deg|rad|grad|turn)?$/;

function parseCssAngleDegreesStrict(token: string): number | null {
    const trimmed = token.trim().toLowerCase();
    if (trimmed === "none") return 0;
    if (!STRICT_ANGLE_OR_NUMBER_PATTERN.test(trimmed)) return null;
    const numeric = parseFloat(trimmed);
    if (!Number.isFinite(numeric)) return null;
    if (trimmed.endsWith("grad")) return numeric * 0.9;
    if (trimmed.endsWith("rad")) return (numeric * 180) / Math.PI;
    if (trimmed.endsWith("turn")) return numeric * 360;
    return numeric;
}

export function parseCssAngleDegrees(token: string): number {
    return parseCssAngleDegreesStrict(token) ?? 0;
}

function parseNumericOrPercent(token: string, percentScale: number, unitScale = 1): number | null {
    const trimmed = token.trim().toLowerCase();
    if (trimmed === "none") return 0;
    if (!STRICT_NUMBER_OR_PERCENT_PATTERN.test(trimmed)) return null;
    const numeric = parseFloat(trimmed);
    if (!Number.isFinite(numeric)) return null;
    return trimmed.endsWith("%") ? (numeric / 100) * percentScale : numeric * unitScale;
}

function parseRgbChannel(token: string): number | null {
    const value = parseNumericOrPercent(token, 1);
    // Match hex and comma RGB exactly so byte channels share the luminance table.
    return value === null || token.endsWith("%") ? value : value / 255;
}

function parseAlphaToken(token: string | undefined): number | null {
    if (token === undefined) return 1;
    const trimmed = token.trim().toLowerCase();
    if (!trimmed) return null;
    if (trimmed === "none") return 0;
    if (!STRICT_NUMBER_OR_PERCENT_PATTERN.test(trimmed)) return null;
    const numeric = parseFloat(trimmed);
    if (!Number.isFinite(numeric)) return null;
    return clamp01(trimmed.endsWith("%") ? numeric / 100 : numeric);
}

function splitColorFunctionArgs(fnName: string, inner: string): { args: string[]; alpha: number } | null {
    const slashIndex = inner.indexOf("/");
    if (slashIndex >= 0 && inner.indexOf("/", slashIndex + 1) >= 0) return null;
    const head = (slashIndex >= 0 ? inner.slice(0, slashIndex) : inner).trim();
    const tail = slashIndex >= 0 ? inner.slice(slashIndex + 1).trim() : undefined;
    if (!head) return null;
    if (head.includes(",")) {
        if (tail !== undefined) return null;
        const rgb = fnName === "rgb" || fnName === "rgba";
        if (!rgb && fnName !== "hsl" && fnName !== "hsla") return null;
        const parts = head.split(",", 5).map((part) => part.trim());
        if (parts.length !== 3 && parts.length !== 4) return null;
        if (parts.some((part) => !part || part.toLowerCase() === "none")) return null;
        const percent = !rgb || parts[0]!.endsWith("%");
        if (parts[1]!.endsWith("%") !== percent || parts[2]!.endsWith("%") !== percent) return null;
        const alpha = parseAlphaToken(parts[3]);
        if (alpha === null) return null;
        return {
            args: parts.slice(0, 3),
            alpha,
        };
    }
    const parts = head.split(/\s+/).filter(Boolean);
    const alpha = parseAlphaToken(tail);
    if (alpha === null) return null;
    return {
        args: parts,
        alpha,
    };
}

function splitTopLevelByComma(text: string): string[] | null {
    const parts: string[] = [];
    let depth = 0;
    let start = 0;
    for (let index = 0; index < text.length; index++) {
        const ch = text[index]!;
        if (ch === "(") {
            depth += 1;
        } else if (ch === ")") {
            depth -= 1;
            if (depth < 0) return null;
        } else if (ch === "," && depth === 0) {
            const slice = text.slice(start, index).trim();
            if (!slice) return null;
            parts.push(slice);
            start = index + 1;
        }
    }
    if (depth !== 0) return null;
    const tail = text.slice(start).trim();
    if (!tail) return null;
    parts.push(tail);
    return parts;
}

const MAX_COLOR_MIX_DEPTH = 4;

interface ColorMixFrame {
    space: string;
    hueMode: string;
    weight1: number;
    weight2: number;
    alphaMultiplier: number;
    expr1: string;
    expr2: string;
    rgba1: readonly [number, number, number, number] | null;
    rgba2: readonly [number, number, number, number] | null;
}

function isSignedNumberEndPercent(trimmed: string): { splitAt: number; numStart: number } | null {
    const len = trimmed.length;
    if (len < 3 || trimmed.charCodeAt(len - 1) !== 37) return null;
    let cursor = len - 2;
    const trailingDigitsEnd = cursor;
    while (cursor >= 0) {
        const ch = trimmed.charCodeAt(cursor);
        if (ch >= 48 && ch <= 57) {
            cursor--;
        } else {
            break;
        }
    }
    let hasMantissaDigits = cursor < trailingDigitsEnd;
    if (hasMantissaDigits && cursor >= 0) {
        let expCursor = cursor;
        const signCh = trimmed.charCodeAt(expCursor);
        if (signCh === 43 || signCh === 45) {
            expCursor--;
        }
        if (expCursor >= 0) {
            const expChar = trimmed.charCodeAt(expCursor);
            if (expChar === 101 || expChar === 69) {
                cursor = expCursor - 1;
                hasMantissaDigits = false;
                while (cursor >= 0) {
                    const ch = trimmed.charCodeAt(cursor);
                    if (ch >= 48 && ch <= 57) {
                        hasMantissaDigits = true;
                        cursor--;
                    } else {
                        break;
                    }
                }
            }
        }
    }
    if (cursor >= 0 && trimmed.charCodeAt(cursor) === 46) {
        if (!hasMantissaDigits) return null;
        cursor--;
        while (cursor >= 0) {
            const ch = trimmed.charCodeAt(cursor);
            if (ch >= 48 && ch <= 57) {
                hasMantissaDigits = true;
                cursor--;
            } else {
                break;
            }
        }
    }
    if (!hasMantissaDigits) return null;
    if (cursor >= 0) {
        const ch = trimmed.charCodeAt(cursor);
        if (ch === 43 || ch === 45) cursor--;
    }
    if (cursor < 0 || trimmed.charCodeAt(cursor) > 32) return null;
    const numStart = cursor + 1;
    while (cursor >= 0 && trimmed.charCodeAt(cursor) <= 32) cursor--;
    if (cursor < 0) return null;
    return { splitAt: cursor + 1, numStart };
}

function isSignedNumberStartPercent(trimmed: string): { numEnd: number; exprStart: number } | null {
    const len = trimmed.length;
    if (len < 3) return null;
    let cursor = 0;
    const ch0 = trimmed.charCodeAt(0);
    if (ch0 === 43 || ch0 === 45) cursor = 1;
    let hasDigits = false;
    while (cursor < len) {
        const ch = trimmed.charCodeAt(cursor);
        if (ch >= 48 && ch <= 57) {
            hasDigits = true;
            cursor++;
        } else {
            break;
        }
    }
    if (cursor < len && trimmed.charCodeAt(cursor) === 46) {
        cursor++;
        hasDigits = false;
        while (cursor < len) {
            const ch = trimmed.charCodeAt(cursor);
            if (ch >= 48 && ch <= 57) {
                hasDigits = true;
                cursor++;
            } else {
                break;
            }
        }
    }
    if (!hasDigits) return null;
    if (cursor < len) {
        const expChar = trimmed.charCodeAt(cursor);
        if (expChar === 101 || expChar === 69) {
            cursor++;
            if (cursor < len) {
                const expSign = trimmed.charCodeAt(cursor);
                if (expSign === 43 || expSign === 45) cursor++;
            }
            let hasExpDigits = false;
            while (cursor < len) {
                const ch = trimmed.charCodeAt(cursor);
                if (ch >= 48 && ch <= 57) {
                    hasExpDigits = true;
                    cursor++;
                } else {
                    break;
                }
            }
            if (!hasExpDigits) return null;
        }
    }
    if (cursor >= len || trimmed.charCodeAt(cursor) !== 37) return null;
    const numEnd = cursor + 1;
    cursor = numEnd;
    if (cursor >= len || trimmed.charCodeAt(cursor) > 32) return null;
    while (cursor < len && trimmed.charCodeAt(cursor) <= 32) cursor++;
    if (cursor >= len) return null;
    return { numEnd, exprStart: cursor };
}

function parseColorMixStopExpr(component: string): { expr: string; percent: number | null } | null {
    const trimmed = component.trim();
    if (!trimmed) return null;
    const trailing = isSignedNumberEndPercent(trimmed);
    if (trailing) {
        const pct = parseFloat(trimmed.slice(trailing.numStart, trimmed.length - 1));
        if (Number.isFinite(pct)) {
            return { expr: trimmed.slice(0, trailing.splitAt).trimEnd(), percent: pct };
        }
    }
    const leading = isSignedNumberStartPercent(trimmed);
    if (leading) {
        const pct = parseFloat(trimmed.slice(0, leading.numEnd - 1));
        if (Number.isFinite(pct)) {
            return { expr: trimmed.slice(leading.exprStart), percent: pct };
        }
    }
    return { expr: trimmed, percent: null };
}

function createColorMixFrame(inner: string): ColorMixFrame | null {
    const commaParts = splitTopLevelByComma(inner);
    if (!commaParts || commaParts.length !== 3) return null;

    const method = commaParts[0]!.toLowerCase().match(COLOR_MIX_METHOD_RE);
    if (!method) return null;
    const space = method[1] ?? method[2]!;
    const hueMode = method[3] ?? "shorter";

    const stop1 = parseColorMixStopExpr(commaParts[1]!);
    const stop2 = parseColorMixStopExpr(commaParts[2]!);
    if (!stop1 || !stop2) return null;

    let p1 = stop1.percent;
    let p2 = stop2.percent;
    if ((p1 !== null && (p1 < 0 || p1 > 100)) || (p2 !== null && (p2 < 0 || p2 > 100))) {
        return null;
    }
    if (p1 === null && p2 === null) {
        p1 = 50;
        p2 = 50;
    } else if (p1 !== null && p2 === null) {
        p2 = 100 - p1;
    } else if (p1 === null && p2 !== null) {
        p1 = 100 - p2;
    }
    const total = p1! + p2!;
    if (total <= 0) return null;

    return {
        space,
        hueMode,
        weight1: p1! / total,
        weight2: p2! / total,
        alphaMultiplier: total < 100 ? total / 100 : 1,
        expr1: stop1.expr,
        expr2: stop2.expr,
        rgba1: null,
        rgba2: null,
    };
}

function mixResolvedRgba(
    space: string,
    hueMode: string,
    weight1: number,
    weight2: number,
    alphaMultiplier: number,
    c1: readonly [number, number, number, number],
    c2: readonly [number, number, number, number],
): [number, number, number, number] {
    const w1 = weight1 * c1[3];
    const w2 = weight2 * c2[3];
    const denom = w1 + w2;
    if (denom === 0) return [0, 0, 0, 0];
    const mixedAlpha = clamp01(denom * alphaMultiplier);

    if (space === "srgb-linear") {
        return [
            encodeExtendedSrgb((srgbChannelToLinear(c1[0]) * w1 + srgbChannelToLinear(c2[0]) * w2) / denom),
            encodeExtendedSrgb((srgbChannelToLinear(c1[1]) * w1 + srgbChannelToLinear(c2[1]) * w2) / denom),
            encodeExtendedSrgb((srgbChannelToLinear(c1[2]) * w1 + srgbChannelToLinear(c2[2]) * w2) / denom),
            mixedAlpha,
        ];
    }

    if (space === "oklab") {
        const lab1 = srgbToOklab(c1[0], c1[1], c1[2]);
        const lab2 = srgbToOklab(c2[0], c2[1], c2[2]);
        const [r, g, b] = oklabToSrgb(
            (lab1[0] * w1 + lab2[0] * w2) / denom,
            (lab1[1] * w1 + lab2[1] * w2) / denom,
            (lab1[2] * w1 + lab2[2] * w2) / denom,
        );
        return [r, g, b, mixedAlpha];
    }

    // Hue is never premultiplied. A chromatic stop still has a hue at zero alpha.
    if (space === "oklch") {
        const lab1 = srgbToOklab(c1[0], c1[1], c1[2]);
        const lab2 = srgbToOklab(c2[0], c2[1], c2[2]);
        const chr1 = Math.hypot(lab1[1], lab1[2]);
        const chr2 = Math.hypot(lab2[1], lab2[2]);
        const hue1 = (Math.atan2(lab1[2], lab1[1]) * 180) / Math.PI;
        const hue2 = (Math.atan2(lab2[2], lab2[1]) * 180) / Math.PI;
        const mixedL = (lab1[0] * w1 + lab2[0] * w2) / denom;
        const mixedC = (chr1 * w1 + chr2 * w2) / denom;
        const powerless1 = chr1 < 1e-4;
        const powerless2 = chr2 < 1e-4;
        const mixedH = powerless1
            ? hue2
            : powerless2
              ? hue1
              : interpolateHueDeg(hue1, hue2, weight2, hueMode);
        const hRad = (mixedH * Math.PI) / 180;
        const [r, g, b] = oklabToSrgb(mixedL, mixedC * Math.cos(hRad), mixedC * Math.sin(hRad));
        return [r, g, b, mixedAlpha];
    }

    if (space === "lab") {
        const lab1 = srgbToCieLabD50(c1[0], c1[1], c1[2]);
        const lab2 = srgbToCieLabD50(c2[0], c2[1], c2[2]);
        const [r, g, b] = cieLabD50ToSrgb(
            (lab1[0] * w1 + lab2[0] * w2) / denom,
            (lab1[1] * w1 + lab2[1] * w2) / denom,
            (lab1[2] * w1 + lab2[2] * w2) / denom,
        );
        return [r, g, b, mixedAlpha];
    }

    if (space === "lch") {
        const lab1 = srgbToCieLabD50(c1[0], c1[1], c1[2]);
        const lab2 = srgbToCieLabD50(c2[0], c2[1], c2[2]);
        const chr1 = Math.hypot(lab1[1], lab1[2]);
        const chr2 = Math.hypot(lab2[1], lab2[2]);
        const hue1 = (Math.atan2(lab1[2], lab1[1]) * 180) / Math.PI;
        const hue2 = (Math.atan2(lab2[2], lab2[1]) * 180) / Math.PI;
        const mixedL = (lab1[0] * w1 + lab2[0] * w2) / denom;
        const mixedC = (chr1 * w1 + chr2 * w2) / denom;
        const powerless1 = chr1 < 1e-4;
        const powerless2 = chr2 < 1e-4;
        const mixedH = powerless1
            ? hue2
            : powerless2
              ? hue1
              : interpolateHueDeg(hue1, hue2, weight2, hueMode);
        const hRad = (mixedH * Math.PI) / 180;
        const [r, g, b] = cieLabD50ToSrgb(mixedL, mixedC * Math.cos(hRad), mixedC * Math.sin(hRad));
        return [r, g, b, mixedAlpha];
    }

    // The HSL and HWB converters require bounded sRGB inputs.
    if (space === "hsl" || space === "hwb") {
        c1 = clipToSrgb(c1);
        c2 = clipToSrgb(c2);
    }

    if (space === "hsl") {
        const hsl1 = srgbToHsl(c1[0], c1[1], c1[2]);
        const hsl2 = srgbToHsl(c2[0], c2[1], c2[2]);
        const powerless1 = hsl1[1] < 1e-4;
        const powerless2 = hsl2[1] < 1e-4;
        const mixedH = powerless1
            ? hsl2[0]
            : powerless2
              ? hsl1[0]
              : interpolateHueDeg(hsl1[0], hsl2[0], weight2, hueMode);
        const [r, g, b] = hslToSrgb(
            mixedH,
            (hsl1[1] * w1 + hsl2[1] * w2) / denom,
            (hsl1[2] * w1 + hsl2[2] * w2) / denom,
        );
        return [r, g, b, mixedAlpha];
    }

    if (space === "hwb") {
        const hwb1 = srgbToHwb(c1[0], c1[1], c1[2]);
        const hwb2 = srgbToHwb(c2[0], c2[1], c2[2]);
        const powerless1 = hwb1[1] + hwb1[2] >= 0.9999;
        const powerless2 = hwb2[1] + hwb2[2] >= 0.9999;
        const mixedH = powerless1
            ? hwb2[0]
            : powerless2
              ? hwb1[0]
              : interpolateHueDeg(hwb1[0], hwb2[0], weight2, hueMode);
        const [r, g, b] = hwbToSrgb(
            mixedH,
            (hwb1[1] * w1 + hwb2[1] * w2) / denom,
            (hwb1[2] * w1 + hwb2[2] * w2) / denom,
        );
        return [r, g, b, mixedAlpha];
    }

    if (space === "xyz" || space === "xyz-d65") {
        const xyz1 = srgbToXyzD65(c1[0], c1[1], c1[2]);
        const xyz2 = srgbToXyzD65(c2[0], c2[1], c2[2]);
        const [r, g, b] = xyzD65ToSrgb(
            (xyz1[0] * w1 + xyz2[0] * w2) / denom,
            (xyz1[1] * w1 + xyz2[1] * w2) / denom,
            (xyz1[2] * w1 + xyz2[2] * w2) / denom,
        );
        return [r, g, b, mixedAlpha];
    }

    if (space === "xyz-d50") {
        const xyz1 = xyzD65ToD50(...srgbToXyzD65(c1[0], c1[1], c1[2]));
        const xyz2 = xyzD65ToD50(...srgbToXyzD65(c2[0], c2[1], c2[2]));
        const [r, g, b] = xyzD50ToD65Srgb(
            (xyz1[0] * w1 + xyz2[0] * w2) / denom,
            (xyz1[1] * w1 + xyz2[1] * w2) / denom,
            (xyz1[2] * w1 + xyz2[2] * w2) / denom,
        );
        return [r, g, b, mixedAlpha];
    }

    if (space === "display-p3") {
        const p3First = linearXyzD65ToDisplayP3(...srgbToXyzD65(c1[0], c1[1], c1[2]));
        const p3Second = linearXyzD65ToDisplayP3(...srgbToXyzD65(c2[0], c2[1], c2[2]));
        const [r, g, b] = displayP3ToSrgb(
            (p3First[0] * w1 + p3Second[0] * w2) / denom,
            (p3First[1] * w1 + p3Second[1] * w2) / denom,
            (p3First[2] * w1 + p3Second[2] * w2) / denom,
        );
        return [r, g, b, mixedAlpha];
    }

    return [
        (c1[0] * w1 + c2[0] * w2) / denom,
        (c1[1] * w1 + c2[1] * w2) / denom,
        (c1[2] * w1 + c2[2] * w2) / denom,
        mixedAlpha,
    ];
}

const CSS_COLOR_CACHE_GEN_LIMIT = 256;
let cssColorCacheCurrent = new Map<string, readonly [number, number, number, number] | null>();
let cssColorCachePrevious = new Map<string, readonly [number, number, number, number] | null>();

const TRANSPARENT_RGBA: readonly [number, number, number, number] = Object.freeze([0, 0, 0, 0]);
const WHITE_RGBA: readonly [number, number, number, number] = Object.freeze([1, 1, 1, 1]);
const BLACK_RGBA: readonly [number, number, number, number] = Object.freeze([0, 0, 0, 1]);

function storeCssColorCache(
    key: string,
    value: readonly [number, number, number, number] | null,
): void {
    if (cssColorCacheCurrent.size >= CSS_COLOR_CACHE_GEN_LIMIT) {
        cssColorCachePrevious = cssColorCacheCurrent;
        cssColorCacheCurrent = new Map();
    }
    cssColorCacheCurrent.set(key, value);
}

function hexNibble(code: number): number {
    if (code >= 48 && code <= 57) return code - 48;
    if (code >= 65 && code <= 70) return code - 55;
    if (code >= 97 && code <= 102) return code - 87;
    return -1;
}

function parseHexColor(trimmed: string): [number, number, number, number] | null {
    const hexLen = trimmed.length - 1;
    if (hexLen === 3 || hexLen === 4) {
        const r = hexNibble(trimmed.charCodeAt(1));
        const g = hexNibble(trimmed.charCodeAt(2));
        const b = hexNibble(trimmed.charCodeAt(3));
        const a = hexLen === 4 ? hexNibble(trimmed.charCodeAt(4)) : 15;
        if ((r | g | b | a) < 0) return null;
        return [r / 15, g / 15, b / 15, a / 15];
    }
    if (hexLen === 6 || hexLen === 8) {
        const r0 = hexNibble(trimmed.charCodeAt(1));
        const r1 = hexNibble(trimmed.charCodeAt(2));
        const g0 = hexNibble(trimmed.charCodeAt(3));
        const g1 = hexNibble(trimmed.charCodeAt(4));
        const b0 = hexNibble(trimmed.charCodeAt(5));
        const b1 = hexNibble(trimmed.charCodeAt(6));
        const a0 = hexLen === 8 ? hexNibble(trimmed.charCodeAt(7)) : 15;
        const a1 = hexLen === 8 ? hexNibble(trimmed.charCodeAt(8)) : 15;
        if ((r0 | r1 | g0 | g1 | b0 | b1 | a0 | a1) < 0) return null;
        return [
            ((r0 << 4) | r1) / 255,
            ((g0 << 4) | g1) / 255,
            ((b0 << 4) | b1) / 255,
            ((a0 << 4) | a1) / 255,
        ];
    }
    return null;
}

function parseFastCommaRgb(trimmed: string): [number, number, number, number] | null {
    const len = trimmed.length;
    if (len < 10 || trimmed.charCodeAt(len - 1) !== 41) return null;
    const c0 = trimmed.charCodeAt(0) | 32;
    const c1 = trimmed.charCodeAt(1) | 32;
    const c2 = trimmed.charCodeAt(2) | 32;
    if (c0 !== 114 || c1 !== 103 || c2 !== 98) return null;
    let cursor = 3;
    const c3 = trimmed.charCodeAt(3);
    if ((c3 | 32) === 97) {
        if (trimmed.charCodeAt(4) !== 40) return null;
        cursor = 5;
    } else if (c3 === 40) {
        cursor = 4;
    } else {
        return null;
    }
    const end = len - 1;
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 1;
    for (let comp = 0; comp < 4; comp++) {
        while (cursor < end && trimmed.charCodeAt(cursor) <= 32) cursor++;
        let mantissa = 0;
        let fracDiv = 1;
        let hasDigits = false;
        while (cursor < end) {
            const ch = trimmed.charCodeAt(cursor);
            if (ch >= 48 && ch <= 57) {
                mantissa = mantissa * 10 + (ch - 48);
                hasDigits = true;
                cursor++;
            } else {
                break;
            }
        }
        if (cursor < end && trimmed.charCodeAt(cursor) === 46) {
            cursor++;
            hasDigits = false;
            while (cursor < end) {
                const ch = trimmed.charCodeAt(cursor);
                if (ch >= 48 && ch <= 57) {
                    mantissa = mantissa * 10 + (ch - 48);
                    fracDiv *= 10;
                    hasDigits = true;
                    cursor++;
                } else {
                    break;
                }
            }
        }
        if (!hasDigits) return null;
        // Round once. Let the strict parser handle digits beyond exact integer arithmetic.
        if (!Number.isSafeInteger(mantissa) || !Number.isSafeInteger(fracDiv)) return null;
        const val = mantissa / fracDiv;
        while (cursor < end && trimmed.charCodeAt(cursor) <= 32) cursor++;
        if (comp === 0) r = val;
        else if (comp === 1) g = val;
        else if (comp === 2) b = val;
        else a = val;
        if (comp < 2) {
            if (cursor >= end || trimmed.charCodeAt(cursor) !== 44) return null;
            cursor++;
        } else if (comp === 2) {
            if (cursor === end) break;
            if (trimmed.charCodeAt(cursor) !== 44) return null;
            cursor++;
        } else if (cursor !== end) {
            return null;
        }
    }
    return [clamp01(r / 255), clamp01(g / 255), clamp01(b / 255), clamp01(a)];
}

function parseLeafCssColorToRgba(colorStr: string): [number, number, number, number] | null {
    const trimmed = colorStr.trim();
    if (!trimmed) return null;
    const firstCode = trimmed.charCodeAt(0);
    if (firstCode === 35) {
        return parseHexColor(trimmed);
    }
    if (firstCode === 114 || firstCode === 82) {
        const fastRgb = parseFastCommaRgb(trimmed);
        if (fastRgb) return fastRgb;
    }
    const lower = trimmed.toLowerCase();
    if (lower === "transparent") {
        return [0, 0, 0, 0];
    }
    const named = NAMED_CSS_RGB[lower];
    if (named) {
        return [named[0], named[1], named[2], 1];
    }

    const openParen = trimmed.indexOf("(");
    const trimmedLen = trimmed.length;
    if (openParen <= 0 || trimmed.charCodeAt(trimmedLen - 1) !== 41) return null;
    for (let index = 0; index < openParen; index++) {
        const code = trimmed.charCodeAt(index);
        if (
            !((code >= 97 && code <= 122) || (code >= 65 && code <= 90) || code === 45)
        ) {
            return null;
        }
    }
    const rawInner = trimmed.slice(openParen + 1, trimmedLen - 1);
    if (!rawInner || rawInner.includes("(") || rawInner.includes(")")) return null;
    const fnName = trimmed.slice(0, openParen).toLowerCase();
    const parsedArgs = splitColorFunctionArgs(fnName, rawInner);
    if (!parsedArgs) return null;
    const { args, alpha } = parsedArgs;

    if (fnName === "rgb" || fnName === "rgba") {
        if (args.length !== 3) return null;
        const red = parseRgbChannel(args[0]!);
        const green = parseRgbChannel(args[1]!);
        const blue = parseRgbChannel(args[2]!);
        if (red === null || green === null || blue === null) return null;
        return [clamp01(red), clamp01(green), clamp01(blue), alpha];
    }

    if (fnName === "hsl" || fnName === "hsla") {
        if (args.length !== 3) return null;
        const hue = parseCssAngleDegreesStrict(args[0]!);
        const saturation = parseNumericOrPercent(args[1]!, 1, 0.01);
        const lightness = parseNumericOrPercent(args[2]!, 1, 0.01);
        if (hue === null || saturation === null || lightness === null) return null;
        const [red, green, blue] = hslToSrgb(hue, saturation, lightness);
        return [red, green, blue, alpha];
    }

    if (fnName === "hwb") {
        if (args.length !== 3) return null;
        const hue = parseCssAngleDegreesStrict(args[0]!);
        const whiteness = parseNumericOrPercent(args[1]!, 1, 0.01);
        const blackness = parseNumericOrPercent(args[2]!, 1, 0.01);
        if (hue === null || whiteness === null || blackness === null) return null;
        const [red, green, blue] = hwbToSrgb(hue, whiteness, blackness);
        return [red, green, blue, alpha];
    }

    const extended = parseWideColor(fnName, args, alpha);
    if (!extended) return null;
    const clipped = clipToSrgb(extended);
    if (clipped !== extended) extendedLeaves.set(clipped, extended);
    return clipped;
}

type Rgba = [number, number, number, number];

// Keep the extended form only for out-of-gamut leaves, for the lifetime of their cache entries.
const extendedLeaves = new WeakMap<Readonly<Rgba>, Rgba>();

function clipToSrgb(rgba: Rgba): Rgba;
function clipToSrgb(rgba: Readonly<Rgba>): Readonly<Rgba>;
function clipToSrgb(rgba: Readonly<Rgba>): Readonly<Rgba> {
    const [r, g, b, a] = rgba;
    if (r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1) return rgba;
    return [clamp01(r), clamp01(g), clamp01(b), a];
}

function parseWideColor(fnName: string, args: string[], alpha: number): Rgba | null {
    if (fnName === "oklab" || fnName === "oklch") {
        if (args.length !== 3) return null;
        const rawLightness = parseNumericOrPercent(args[0]!, 1, 1);
        if (rawLightness === null) return null;
        const lightness = clamp01(rawLightness);
        if (fnName === "oklab") {
            const labA = parseNumericOrPercent(args[1]!, 0.4, 1);
            const labB = parseNumericOrPercent(args[2]!, 0.4, 1);
            if (labA === null || labB === null) return null;
            const [red, green, blue] = oklabToSrgb(lightness, labA, labB);
            return [red, green, blue, alpha];
        }
        const rawChroma = parseNumericOrPercent(args[1]!, 0.4, 1);
        const hueDeg = parseCssAngleDegreesStrict(args[2]!);
        if (rawChroma === null || hueDeg === null) return null;
        const chroma = Math.max(0, rawChroma);
        const hueRad = (hueDeg * Math.PI) / 180;
        const [red, green, blue] = oklabToSrgb(
            lightness,
            chroma * Math.cos(hueRad),
            chroma * Math.sin(hueRad),
        );
        return [red, green, blue, alpha];
    }

    if (fnName === "lab" || fnName === "lch") {
        if (args.length !== 3) return null;
        const rawLightness = parseNumericOrPercent(args[0]!, 100, 1);
        if (rawLightness === null) return null;
        const lightness = Math.min(100, Math.max(0, rawLightness));
        if (fnName === "lab") {
            const labA = parseNumericOrPercent(args[1]!, 125, 1);
            const labB = parseNumericOrPercent(args[2]!, 125, 1);
            if (labA === null || labB === null) return null;
            const [red, green, blue] = cieLabD50ToSrgb(lightness, labA, labB);
            return [red, green, blue, alpha];
        }
        const rawChroma = parseNumericOrPercent(args[1]!, 150, 1);
        const hueDeg = parseCssAngleDegreesStrict(args[2]!);
        if (rawChroma === null || hueDeg === null) return null;
        const chroma = Math.max(0, rawChroma);
        const hueRad = (hueDeg * Math.PI) / 180;
        const [red, green, blue] = cieLabD50ToSrgb(
            lightness,
            chroma * Math.cos(hueRad),
            chroma * Math.sin(hueRad),
        );
        return [red, green, blue, alpha];
    }

    if (fnName === "color") {
        if (args.length !== 4) return null;
        const space = args[0]!.toLowerCase();
        const c1 = parseNumericOrPercent(args[1]!, 1, 1);
        const c2 = parseNumericOrPercent(args[2]!, 1, 1);
        const c3 = parseNumericOrPercent(args[3]!, 1, 1);
        if (c1 === null || c2 === null || c3 === null) return null;
        if (space === "srgb") {
            return [c1, c2, c3, alpha];
        }
        if (space === "srgb-linear") {
            return [
                encodeExtendedSrgb(c1),
                encodeExtendedSrgb(c2),
                encodeExtendedSrgb(c3),
                alpha,
            ];
        }
        if (space === "display-p3") {
            const [red, green, blue] = displayP3ToSrgb(c1, c2, c3);
            return [red, green, blue, alpha];
        }
        if (space === "a98-rgb") {
            const [red, green, blue] = a98RgbToSrgb(c1, c2, c3);
            return [red, green, blue, alpha];
        }
        if (space === "prophoto-rgb") {
            const [red, green, blue] = proPhotoToSrgb(c1, c2, c3);
            return [red, green, blue, alpha];
        }
        if (space === "rec2020") {
            const [red, green, blue] = rec2020ToSrgb(c1, c2, c3);
            return [red, green, blue, alpha];
        }
        if (space === "xyz" || space === "xyz-d65") {
            const [red, green, blue] = xyzD65ToSrgb(c1, c2, c3);
            return [red, green, blue, alpha];
        }
        if (space === "xyz-d50") {
            const [red, green, blue] = xyzD50ToD65Srgb(c1, c2, c3);
            return [red, green, blue, alpha];
        }
    }

    return null;
}

const COLOR_MIX_WRAPPER_RE = /^color-mix\(([\s\S]+)\)$/i;
const COLOR_MIX_METHOD_RE = /^in\s+(?:(srgb|srgb-linear|display-p3|lab|oklab|xyz|xyz-d50|xyz-d65)|(hsl|hwb|lch|oklch)(?:\s+(shorter|longer|increasing|decreasing)\s+hue)?)$/;

function resolveCachedLeafCssColor(colorStr: string): Readonly<Rgba> | null {
    const parsed = parseCssColorToRgbaReadonly(colorStr);
    return parsed && (extendedLeaves.get(parsed) ?? parsed);
}

function parseCssColorToRgbaUncached(trimmed: string): [number, number, number, number] | null {
    if (!trimmed) return null;
    const rootMixMatch =
        trimmed.length > 10 &&
        (trimmed.charCodeAt(0) === 99 || trimmed.charCodeAt(0) === 67 )
            ? trimmed.match(COLOR_MIX_WRAPPER_RE)
            : null;
    if (!rootMixMatch) {
        return parseLeafCssColorToRgba(trimmed);
    }

    const rootFrame = createColorMixFrame(rootMixMatch[1]!);
    if (!rootFrame) return null;
    const stack: ColorMixFrame[] = [rootFrame];

    while (stack.length > 0) {
        const frame = stack[stack.length - 1]!;
        if (frame.rgba1 === null) {
            const mixMatch = frame.expr1.match(COLOR_MIX_WRAPPER_RE);
            if (mixMatch) {
                if (stack.length >= MAX_COLOR_MIX_DEPTH) return null;
                const child = createColorMixFrame(mixMatch[1]!);
                if (!child) return null;
                stack.push(child);
                continue;
            }
            const parsed = resolveCachedLeafCssColor(frame.expr1);
            if (!parsed) return null;
            frame.rgba1 = parsed;
        }
        if (frame.rgba2 === null) {
            const mixMatch = frame.expr2.match(COLOR_MIX_WRAPPER_RE);
            if (mixMatch) {
                if (stack.length >= MAX_COLOR_MIX_DEPTH) return null;
                const child = createColorMixFrame(mixMatch[1]!);
                if (!child) return null;
                stack.push(child);
                continue;
            }
            const parsed = resolveCachedLeafCssColor(frame.expr2);
            if (!parsed) return null;
            frame.rgba2 = parsed;
        }

        const completed = stack.pop()!;
        const mixed = mixResolvedRgba(
            completed.space,
            completed.hueMode,
            completed.weight1,
            completed.weight2,
            completed.alphaMultiplier,
            completed.rgba1!,
            completed.rgba2!,
        );
        if (stack.length === 0) {
            return clipToSrgb(mixed);
        }
        const parent = stack[stack.length - 1]!;
        if (parent.rgba1 === null) {
            parent.rgba1 = mixed;
        } else {
            parent.rgba2 = mixed;
        }
    }

    return null;
}

export function parseCssColorToRgbaReadonly(
    colorStr = "#ffffff",
): readonly [number, number, number, number] | null {
    if (colorStr === "rgba(0, 0, 0, 0)" || colorStr === "transparent") return TRANSPARENT_RGBA;
    if (colorStr === "rgb(255, 255, 255)" || colorStr === "#ffffff") return WHITE_RGBA;
    if (colorStr === "rgb(0, 0, 0)" || colorStr === "#000000") return BLACK_RGBA;

    const currentHit = cssColorCacheCurrent.get(colorStr);
    if (currentHit !== undefined) {
        return currentHit;
    }
    const previousHit = cssColorCachePrevious.get(colorStr);
    if (previousHit !== undefined) {
        storeCssColorCache(colorStr, previousHit);
        return previousHit;
    }
    const len = colorStr.length;
    const needsTrim = len > 0 && (colorStr.charCodeAt(0) <= 32 || colorStr.charCodeAt(len - 1) <= 32);
    const parsed = parseCssColorToRgbaUncached(needsTrim ? colorStr.trim() : colorStr);
    storeCssColorCache(colorStr, parsed);
    return parsed;
}

export function parseCssColorToRgba(colorStr = "#ffffff"): [number, number, number, number] | null {
    const parsed = parseCssColorToRgbaReadonly(colorStr);
    return parsed ? [parsed[0], parsed[1], parsed[2], parsed[3]] : null;
}

export function parseCssColorToRgb(colorStr = "#ffffff"): [number, number, number] {
    if (colorStr === "transparent") return [1, 1, 1];
    const len = colorStr.length;
    if (len >= 11) {
        let start = 0;
        while (start < len && colorStr.charCodeAt(start) <= 32) start++;
        if (start < len && (colorStr.charCodeAt(start) | 32) === 116) {
            if (colorStr.trim().toLowerCase() === "transparent") {
                return [1, 1, 1];
            }
        }
    }
    const parsed = parseCssColorToRgbaReadonly(colorStr);
    return parsed ? [parsed[0], parsed[1], parsed[2]] : [1, 1, 1];
}
