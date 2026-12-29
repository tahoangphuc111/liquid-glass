use super::{
    bmp_buffer_ptr, sqrt_f32, write_bmp_header, write_max_displacement, write_u16_le, write_u32_le,
    MAX_BMP_BYTES,
};

pub(super) const HEADER: usize = 54 + 256 * 4;
pub(super) const REGULAR: i32 = 16;
pub(super) const CLEAR: i32 = 32;

#[inline(always)]
fn channel(value: f32) -> u32 {
    (128.0 + 127.5 * value) as u32
}

#[inline(always)]
fn opposite(value: u8) -> u8 {
    if value == 127 || value == 128 {
        value
    } else {
        255 - value
    }
}

#[inline(always)]
fn vertical_ray(y: f32) -> (u32, u32) {
    let steps = (127.5 * y + 0.5) as u32;
    let alpha = 128 - (steps & 1);
    let gray = (alpha + steps) * 255;
    (alpha, ((gray + alpha) / (2 * alpha)).min(255))
}

#[inline(always)]
fn gray_at(alpha: u32, y: f32) -> u32 {
    if alpha == 0 {
        return 128;
    }
    let n = (alpha as f32 * (0.5 + 0.5 * y) + 0.5) as u32;
    ((n * 255 + alpha / 2) / alpha).min(255)
}

#[inline(always)]
fn straight_alpha(dx: u32, y: f32, travel: f32) -> u32 {
    if dx <= 128 || y == 0. {
        return dx;
    }
    let pitch = travel / 127.5;
    let pos = (dx as f32 - 127.5) * pitch;
    let target = (pos + 0.5) as u32;
    let other = if pos < target as f32 { dx + 1 } else { dx - 1 };
    if other <= 128 || other >= 255 || ((other as f32 - 127.5) * pitch + 0.5) as u32 != target {
        return dx;
    }
    let misses = |a: u32| {
        let v = (a as f32) * (0.5 + 0.5 * y);
        let error = ((v + 0.5) as u32 as f32 - v).abs();
        (4. * travel * error >= a as f32) as u32
    };
    let score = |a| misses(a) + misses(255 - a);
    let count = score(dx);
    if count > 0 && score(other) < count {
        other
    } else {
        dx
    }
}

#[inline(always)]
fn ramp(x: f32) -> f32 {
    let t = x.clamp(0., 1.);
    t * t * (3. - 2. * t)
}

#[inline(always)]
fn illumination(d: f32, ny: f32) -> f32 {
    if d >= 8. || ny < 0.14 {
        return 0.;
    }
    let peak = (1. - 1.17 * (1. - ny)).max(0.);
    let haze = (1. - 2.70 * (1. - ny)).max(0.);
    let line = 1. - ramp((d - 0.11) / 1.195);
    let a = 1. / (1. + 0.06 * d);
    let a4 = a * a * a * a;
    let skirt = a4 * a4 * (1. - ramp((d - 5.) / 3.));
    255. * (0.694 * line * peak * peak + 0.343 * skirt * haze * haze)
}

#[inline(always)]
fn encode(code: u32, y: f32) -> (u8, u8, u8) {
    if code == 128 {
        let (a, gray) = vertical_ray(y);
        (a as u8, gray as u8, gray as u8)
    } else if y == 0. {
        (code as u8, 128, 128)
    } else {
        (
            code as u8,
            gray_at(code, y) as u8,
            gray_at(255 - code, y) as u8,
        )
    }
}

// Past both corners, portrait stretch only modulates the Y component.
// Compute the wall profile once per column instead of once per texel.
// The X plane can be copied as usual: a channel code of 128 here implies
// sag < 1/127.5, hence the 0.468 stretch rounds to zero vertical steps.
#[inline(never)]
fn stretch_wall(
    ys: &mut [u8],
    w: usize,
    h: usize,
    first: usize,
    radius: f32,
    inv_depth: f32,
    lateral_y: f32,
) {
    let stride = ys.len() / h;
    let hh = h as f32 * 0.5;
    for i in 0..w / 2 {
        let u = radius - (i as f32 + 0.5);
        let a = u.max(0.);
        let len = sqrt_f32(a * a);
        let d = radius - len - u.min(0.);
        let t = (1. - d.max(0.) * inv_depth).max(0.);
        let sag = 1. - sqrt_f32(1. - t * t);
        if sag == 0. {
            break;
        }
        let nx = if len > 0. { a / len } else { 1. };
        let code = channel(nx * sag);
        let right = w - i - 1;
        for row in first..h.div_ceil(2) {
            let vertical = lateral_y * (hh - row as f32 - 0.5) * sag;
            let (_, ly, ry) = encode(code, vertical);
            let top = row * stride;
            let bottom = (h - row - 1) * stride;
            ys[top + i] = ly;
            ys[bottom + i] = opposite(ly);
            ys[top + right] = ry;
            ys[bottom + right] = opposite(ry);
        }
    }
}

pub(super) unsafe fn generate(
    w: usize,
    h: usize,
    radius: f32,
    depth: f32,
    scale: f32,
    clear: bool,
) -> i32 {
    let stride = (w + 3) & !3;
    let size = stride * h * 3;
    if HEADER + size > MAX_BMP_BYTES {
        write_max_displacement(0.0);
        return 0;
    }
    let bmp = bmp_buffer_ptr();
    write_bmp_header(bmp, w as i32, (h * 3) as i32, size as u32);
    write_u32_le(bmp, 2, (HEADER + size) as u32);
    write_u32_le(bmp, 10, HEADER as u32);
    write_u16_le(bmp, 28, 8);
    for i in 0..256 {
        write_u32_le(bmp, 54 + i * 4, i as u32 * 0x010101);
    }
    write_max_displacement(1.0);
    let data = core::slice::from_raw_parts_mut(bmp.add(HEADER), size);
    let (xs, rest) = data.split_at_mut(stride * h);
    let (ys, light) = rest.split_at_mut(stride * h);
    let half_rows = h.div_ceil(2);
    let half_stride = stride * half_rows;
    xs[..half_stride].fill(128);
    ys.fill(128);
    light[..half_stride].fill(0);
    let inv_scale = 1.0 / scale;
    let travel = (if clear { 52.0 } else { 40.0 }) * scale.min((w.min(h) as f32) / 80.);
    let inv_travel = 1.0 / travel.max(1.);
    let flat = depth.max(8. * scale);
    let hw = w as f32 * 0.5;
    let hh = h as f32 * 0.5;
    let r = radius.min(hw.min(hh));
    let inv_depth = 1.0 / depth.max(0.5);
    let k = if clear { 0.0 } else { 0.468 };
    let lateral_x = if w > h { k / hw } else { 0.0 };
    let lateral_y = if h > w { k / hh } else { 0.0 };
    let guard = r + 2. * scale.max(1.);
    let inv_along = 1. / (hw * 0.74);
    for j in 0..half_rows {
        let y = hh - j as f32 - 0.5;
        let v = y - hh + r;
        let b = v.max(0.0);
        let top = j * stride;
        let bottom = (h - j - 1) * stride;
        let row_d = j as f32 + 0.5;
        let row_t = (1.0 - row_d * inv_depth).max(0.0);
        let row_sag = if y == 0. {
            0.
        } else {
            1.0 - sqrt_f32(1.0 - row_t * row_t)
        };
        let row_gain = illumination(row_d * inv_scale, 1.);
        let row_vertical = if travel < 1. {
            row_sag
        } else {
            (((row_sag * travel + 0.5) as u32) as f32 * inv_travel).min(1.)
        };
        let mut last_code = 0;
        let mut last_ray = (0, 0, 0);
        let start = (r - sqrt_f32(guard * guard - b * b)).max(0.) as usize;
        for i in start..w.div_ceil(2) {
            let x = hw - i as f32 - 0.5;
            let u = x - hw + r;
            let a = u.max(0.0);
            let right = w - i - 1;
            let straight = u <= 0.0 && v >= u;
            let (d, ny, x_ray, vertical) = if straight {
                if row_d >= flat {
                    break;
                }
                let x_ray = lateral_x * x * row_sag;
                if clear || (row_gain == 0. && channel(x_ray) == 128) {
                    let (dx, dy) = vertical_ray(row_vertical);
                    let gain = (row_gain + 0.5) as u8;
                    if dx != 128 {
                        xs[top + i..=top + right].fill(dx as u8);
                    }
                    if gain != 0 {
                        light[top + i..=top + right].fill(gain);
                    }
                    if dy != 128 {
                        ys[top + i..=top + right].fill(dy as u8);
                        ys[bottom + i..=bottom + right].fill(opposite(dy as u8));
                    }
                    break;
                }
                (row_d, 1., x_ray, row_vertical)
            } else {
                let len = sqrt_f32(a * a + b * b);
                let d = r - len - u.max(v).min(0.0);
                if d >= flat {
                    break;
                }
                let (nx, ny) = if len > 0.0 {
                    (a / len, b / len)
                } else {
                    (1.0, 0.0)
                };
                let t = (1.0 - d.max(0.0) * inv_depth).max(0.0);
                let sag = 1.0 - sqrt_f32(1.0 - t * t);
                let x_ray = if x == 0.0 {
                    0.0
                } else {
                    (nx + lateral_x * x * (1.0 - nx)) * sag
                };
                let y_ray = if y == 0.0 {
                    0.0
                } else {
                    (ny + lateral_y * y * (1.0 - ny)) * sag
                };
                (d, ny, x_ray, y_ray)
            };
            let code = channel(x_ray);
            let (dx, left_y, right_y) = if straight && code == last_code {
                last_ray
            } else {
                let dx = if straight {
                    straight_alpha(code, vertical, travel)
                } else {
                    code
                };
                let ray = encode(dx, vertical);
                if straight {
                    last_code = code;
                    last_ray = ray;
                }
                ray
            };
            let reflection = if straight {
                row_gain
            } else {
                illumination(d.max(0.) * inv_scale, ny)
            };
            let gain = if clear || reflection == 0. {
                reflection
            } else {
                reflection * (1. - 0.271 * ramp(x * inv_along))
            };
            let gain = (gain + 0.5) as u8;
            xs[top + i] = dx;
            xs[top + right] = opposite(dx);
            light[top + i] = gain;
            light[top + right] = gain;
            ys[top + i] = left_y;
            ys[bottom + i] = opposite(left_y);
            ys[top + right] = right_y;
            ys[bottom + right] = opposite(right_y);
        }
        if top != bottom {
            xs.copy_within(top..top + stride, bottom);
            light.copy_within(top..top + stride, bottom);
        }
        // Reuse identical X rows (including padding) and zero illumination.
        // A single column can encode a varying Y step in the alpha channel.
        if v <= 0. && row_d >= flat && (lateral_y == 0. || w > 1) {
            if lateral_y != 0. {
                stretch_wall(ys, w, h, j + 1, r, inv_depth, lateral_y);
            }
            for dst in (top + stride..bottom).step_by(stride) {
                xs.copy_within(top..top + stride, dst);
            }
            if half_stride < bottom {
                light[half_stride..bottom].fill(0);
            }
            break;
        }
    }
    (HEADER + size) as i32
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::generateDirectionalDisplacementBmp;

    #[test]
    fn padded_planes_reset_peak_when_they_exceed_capacity() {
        let generate =
            |h| generateDirectionalDisplacementBmp(5, h, 2., 1., 48., 1., 2.15, 0, REGULAR, 0, 0.);
        let rows = ((MAX_BMP_BYTES - HEADER) / (8 * 3)) as i32;
        assert_eq!(generate(rows) as usize, HEADER + rows as usize * 24);
        assert_eq!(unsafe { *crate::max_displacement_ptr() }, 1.);
        assert_eq!(generate(rows + 1), 0);
        assert_eq!(unsafe { *crate::max_displacement_ptr() }, 0.);
    }

    #[test]
    fn straight_wall_rows_preserve_padding_and_portrait_stretch() {
        for (w, h, flags) in [(81, 45, REGULAR), (45, 81, CLEAR), (45, 81, REGULAR)] {
            let stride = (w + 3) & !3;
            let plane = stride * h;
            unsafe { bmp_buffer_ptr().add(HEADER).write_bytes(0x55, 3 * plane) };
            let n = generateDirectionalDisplacementBmp(
                w as i32, h as i32, 10., 8., 48., 1., 2.15, 0, flags, 0, 0.,
            );
            assert_eq!(n as usize, HEADER + 3 * plane);
            let data =
                unsafe { core::slice::from_raw_parts(bmp_buffer_ptr().add(HEADER), 3 * plane) };
            let row = |p: usize, y: usize| {
                let start = p * plane + y * stride;
                &data[start..start + stride]
            };
            let stretch = flags == REGULAR && h > w;
            assert!(row(0, 10)[0] > 128);
            assert_eq!(row(1, 10)[0] > 128, stretch);
            assert_eq!(row(1, h / 2)[0], 128);
            for y in 10..h - 10 {
                assert_eq!(row(0, y), row(0, 10));
                assert!(row(0, y)[w..].iter().all(|&x| x == 128));
                assert!(row(2, y).iter().all(|&x| x == 0));
                if !stretch {
                    assert!(row(1, y).iter().all(|&x| x == 128));
                }
            }
        }
    }

    #[test]
    fn portrait_wall_matches_per_pixel_encoding() {
        for w in [1usize, 2, 17, 80, 127] {
            let h = 319;
            let stride = (w + 3) & !3;
            let plane = stride * h;
            let hw = w as f32 * 0.5;
            let hh = h as f32 * 0.5;
            let depth = hw.clamp(1., 14.25);
            let radius = hw.min(20.75);
            unsafe { bmp_buffer_ptr().add(HEADER).write_bytes(0x55, 3 * plane) };
            let n = generateDirectionalDisplacementBmp(
                w as i32, h as i32, radius, depth, 48., 1., 2.15, 0, REGULAR, 0, 0.,
            );
            assert_eq!(n as usize, HEADER + 3 * plane);
            let data =
                unsafe { core::slice::from_raw_parts(bmp_buffer_ptr().add(HEADER), 3 * plane) };
            for j in 24..h.div_ceil(2) {
                for i in 0..w.div_ceil(2) {
                    let t = (1. - (i as f32 + 0.5) * (1. / depth)).max(0.);
                    let sag = 1. - sqrt_f32(1. - t * t);
                    let y = (0.468 / hh) * (hh - j as f32 - 0.5) * sag;
                    let code = if i * 2 + 1 == w { 128 } else { channel(sag) };
                    let (alpha, left, right) = encode(code, y);
                    let top = j * stride;
                    let bottom = (h - j - 1) * stride;
                    assert_eq!(data[top + i], alpha);
                    assert_eq!(data[plane + top + i], left);
                    assert_eq!(data[plane + top + w - i - 1], right);
                    assert_eq!(data[plane + bottom + i], opposite(left));
                    assert_eq!(data[2 * plane + top + i], 0);
                }
            }
        }
    }

    #[test]
    fn vertical_steps_survive_alpha_rounding() {
        for step in 0..=127 {
            let (a, y) = vertical_ray(step as f32 / 127.5);
            let premul = |v| (a * v + 127) / 255;
            assert_eq!(2 * premul(y) - a, step);
            assert_eq!(a - 2 * premul(opposite(y as u8) as u32), step);
            assert_eq!(opposite(a as u8) as u32, a);
        }
    }

    #[test]
    fn alpha_adjustment_preserves_horizontal_texels() {
        for travel in [20., 40., 60., 80.] {
            let projected = |a: u32| ((a as f32 - 127.5) * (travel / 127.5)).round();
            for dx in 128..=188 {
                for step in 0..=travel as u32 {
                    let adjusted = straight_alpha(dx, step as f32 / travel, travel);
                    assert_eq!(projected(dx), projected(adjusted));
                    assert_eq!(projected(255 - dx), projected(255 - adjusted));
                }
            }
        }
    }

    #[test]
    fn symmetric_profile_uses_independent_coordinates() {
        for flags in [REGULAR, CLEAR] {
            for (w, h) in [(624, 160), (235, 73), (73, 235), (41, 41), (1, 1)] {
                let n = generateDirectionalDisplacementBmp(
                    w,
                    h,
                    40.,
                    20.,
                    48.,
                    2.,
                    2.15,
                    0,
                    flags | 1,
                    0,
                    0.,
                );
                let (w, h) = (w as usize, h as usize);
                let stride = (w + 3) & !3;
                assert_eq!(n as usize, HEADER + stride * h * 3);
                let bytes = unsafe { core::slice::from_raw_parts(bmp_buffer_ptr(), n as usize) };
                let at = |x: usize, y: usize, plane: usize| {
                    bytes[HEADER + (y + plane * h) * stride + x] as usize
                };
                for y in 0..h {
                    for x in 0..w {
                        for (a, b) in [
                            (at(x, y, 0), at(w - 1 - x, y, 0)),
                            (at(x, y, 1), at(x, h - 1 - y, 1)),
                        ] {
                            if a != b {
                                assert_eq!(a + b, 255);
                            } else {
                                assert!((127..=128).contains(&a));
                            }
                        }
                        assert_eq!(at(x, y, 0), at(x, h - 1 - y, 0));
                        assert_eq!(at(x, y, 2), at(x, h - 1 - y, 2));
                        assert_eq!(at(x, y, 2), at(w - 1 - x, y, 2));
                    }
                }
                if w == 624 {
                    assert_eq!(at(w / 2, h / 2, 0), 128);
                    assert_eq!(at(w / 4, 3, 0) > 128, flags == REGULAR);
                    assert!(at(w / 4, 3, 1) > 190);
                    assert!(at(w / 2, 0, 2) > 230);
                    assert_eq!(at(0, h / 2, 2), 0);
                }
            }
        }
    }
}
