#![cfg_attr(not(test), no_std)]

use core::cell::UnsafeCell;

mod material;

const BMP_HEADER_BYTES: usize = 64;
const MAX_TEXELS: usize = 136_000;
const MAX_BMP_BYTES: usize = material::HEADER + MAX_TEXELS * 4;
const HALF_TEXEL_DIAGONAL: f32 = core::f32::consts::FRAC_1_SQRT_2;
const NEUTRAL_BGRA_PIXEL: u32 = 0xff80_8080;

const LUT_LEN: usize = 512;
const DISP_TABLE_LEN: usize = LUT_LEN + 1;
const SURFACE_COUNT: usize = 5;
const OPTICAL_BASIS_SLOTS: usize = 4;
const REFRACTION_CACHE_SLOTS: usize = 8;
const FEATHER_SCRATCH_LEN: usize = 2048;

const SURFACE_CONVEX_SQUIRCLE: i32 = 0;
const SURFACE_CONVEX_CIRCLE: i32 = 1;
const SURFACE_LINEAR: i32 = 2;
const SURFACE_LIP: i32 = 3;
const SURFACE_CONCAVE: i32 = 4;

const FLAG_PILL: i32 = 1;
const FLAG_AXIS_X: i32 = 2;
const FLAG_SQUIRCLE: i32 = 4;
const DIRECTION_HORIZONTAL: i32 = 1;
const DIRECTION_VERTICAL: i32 = 2;

#[cfg(not(test))]
struct SyncCell<T>(UnsafeCell<T>);

#[cfg(not(test))]
unsafe impl<T> Sync for SyncCell<T> {}

macro_rules! define_static_slot {
    ($accessor:ident, $static_sym:ident, $thread_sym:ident, $ty:ty, $init:expr) => {
        #[cfg(not(test))]
        static $static_sym: SyncCell<$ty> = SyncCell(UnsafeCell::new($init));
        #[cfg(test)]
        std::thread_local! {
            static $thread_sym: UnsafeCell<$ty> = const { UnsafeCell::new($init) };
        }
        #[inline(always)]
        fn $accessor() -> *mut $ty {
            #[cfg(test)]
            {
                $thread_sym.with(|cell| cell.get())
            }
            #[cfg(not(test))]
            {
                $static_sym.0.get()
            }
        }
    };
}

struct SurfaceLut {
    initialized: bool,
    taper_mask: [f32; LUT_LEN],
    height: [[f32; LUT_LEN]; SURFACE_COUNT],
    sin_i: [[f32; LUT_LEN]; SURFACE_COUNT],
    cos_i: [[f32; LUT_LEN]; SURFACE_COUNT],
}

const EMPTY_SURFACE_LUT: SurfaceLut = SurfaceLut {
    initialized: false,
    taper_mask: [0.0; LUT_LEN],
    height: [[0.0; LUT_LEN]; SURFACE_COUNT],
    sin_i: [[0.0; LUT_LEN]; SURFACE_COUNT],
    cos_i: [[0.0; LUT_LEN]; SURFACE_COUNT],
};

#[derive(Copy, Clone)]
struct OpticalBasisSlot {
    valid: bool,
    surface_id: i32,
    ior_bits: u32,
    last_used_stamp: u32,
    height_tan: [f32; LUT_LEN],
    unit_tan: [f32; LUT_LEN],
}

const EMPTY_OPTICAL_BASIS_SLOT: OpticalBasisSlot = OpticalBasisSlot {
    valid: false,
    surface_id: 0,
    ior_bits: 0,
    last_used_stamp: 0,
    height_tan: [0.0; LUT_LEN],
    unit_tan: [0.0; LUT_LEN],
};

struct OpticalBasisCache {
    slots: [OpticalBasisSlot; OPTICAL_BASIS_SLOTS],
    stamp_counter: u32,
    mru_slot: usize,
}

const EMPTY_OPTICAL_BASIS_CACHE: OpticalBasisCache = OpticalBasisCache {
    slots: [EMPTY_OPTICAL_BASIS_SLOT; OPTICAL_BASIS_SLOTS],
    stamp_counter: 0,
    mru_slot: 0,
};

type DispQTable = [f32; DISP_TABLE_LEN];

#[repr(C, align(16))]
#[derive(Copy, Clone)]
struct CachedRefractionLut {
    disp_q_table: DispQTable,
    valid: bool,
    scale_invariant: bool,
    surface_id: i32,
    ratio_bits: u32,
    last_bezel_bits: u32,
    last_thickness_bits: u32,
    ior_bits: u32,
    last_used_stamp: u32,
    peak_pos_idx: u16,
    peak_neg_idx: u16,
    max_disp: f32,
}

const EMPTY_CACHED_REFRACTION_LUT: CachedRefractionLut = CachedRefractionLut {
    disp_q_table: [0.0; DISP_TABLE_LEN],
    valid: false,
    scale_invariant: false,
    surface_id: 0,
    ratio_bits: 0,
    last_bezel_bits: 0,
    last_thickness_bits: 0,
    ior_bits: 0,
    last_used_stamp: 0,
    peak_pos_idx: 0,
    peak_neg_idx: 0,
    max_disp: 0.0,
};

struct RefractionCache {
    slots: [CachedRefractionLut; REFRACTION_CACHE_SLOTS],
    stamp_counter: u32,
    mru_slot: usize,
}

const EMPTY_REFRACTION_CACHE: RefractionCache = RefractionCache {
    slots: [EMPTY_CACHED_REFRACTION_LUT; REFRACTION_CACHE_SLOTS],
    stamp_counter: 0,
    mru_slot: 0,
};

#[repr(C, align(16))]
struct AlignedBmpBuffer([u8; MAX_BMP_BYTES]);

define_static_slot!(
    surface_lut_ptr,
    SURFACE_LUT,
    TEST_SURFACE_LUT,
    SurfaceLut,
    EMPTY_SURFACE_LUT
);
define_static_slot!(
    optical_basis_cache_ptr,
    OPTICAL_BASIS_CACHE,
    TEST_OPTICAL_BASIS_CACHE,
    OpticalBasisCache,
    EMPTY_OPTICAL_BASIS_CACHE
);
define_static_slot!(
    refraction_cache_ptr,
    REFRACTION_CACHE,
    TEST_REFRACTION_CACHE,
    RefractionCache,
    EMPTY_REFRACTION_CACHE
);
define_static_slot!(
    max_displacement_ptr,
    MAX_DISPLACEMENT,
    TEST_MAX_DISPLACEMENT,
    f32,
    0.0
);
define_static_slot!(
    bmp_array_ptr,
    BMP_BUFFER,
    TEST_BMP_BUFFER,
    AlignedBmpBuffer,
    AlignedBmpBuffer([0u8; MAX_BMP_BYTES])
);
define_static_slot!(
    feather_scratch_ptr,
    FEATHER_SCRATCH,
    TEST_FEATHER_SCRATCH,
    [f32; FEATHER_SCRATCH_LEN],
    [0.0; FEATHER_SCRATCH_LEN]
);

#[inline(always)]
fn bmp_buffer_ptr() -> *mut u8 {
    unsafe { (*bmp_array_ptr()).0.as_mut_ptr() }
}

#[cfg(not(test))]
#[panic_handler]
fn panic_handler(_info: &core::panic::PanicInfo) -> ! {
    loop {}
}

#[no_mangle]
pub extern "C" fn getMaxDisplacementOffset() -> usize {
    max_displacement_ptr() as usize
}

#[no_mangle]
pub extern "C" fn getBmpOffset() -> usize {
    bmp_buffer_ptr() as usize
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
fn sqrt_f32(value: f32) -> f32 {
    use core::arch::wasm32::{f32x4_extract_lane, f32x4_splat, f32x4_sqrt};
    if value <= 0.0 {
        return 0.0;
    }
    f32x4_extract_lane::<0>(f32x4_sqrt(f32x4_splat(value)))
}

#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
#[inline(always)]
fn sqrt_f32(value: f32) -> f32 {
    if value <= 0.0 {
        return 0.0;
    }
    #[cfg(test)]
    {
        value.sqrt()
    }
    #[cfg(not(test))]
    {
        let mut guess = f32::from_bits((value.to_bits() >> 1) + 0x1fc0_0000);
        guess = 0.5 * (guess + value / guess);
        guess = 0.5 * (guess + value / guess);
        0.5 * (guess + value / guess)
    }
}

#[inline(always)]
fn clamp_f32(value: f32, min_val: f32, max_val: f32) -> f32 {
    if value.is_nan() || value < min_val {
        min_val
    } else if value > max_val {
        max_val
    } else {
        value
    }
}

#[inline(always)]
fn sanitize_finite_f32(value: f32, fallback: f32) -> f32 {
    if value.is_finite() {
        value
    } else {
        fallback
    }
}

#[inline(always)]
fn normalize_cache_key_f32(value: f32) -> u32 {
    let bits = value.to_bits();
    if bits == 0x8000_0000 {
        0
    } else {
        bits
    }
}

#[inline(always)]
fn sanitize_surface_id(surface_id: i32) -> i32 {
    if (0..SURFACE_COUNT as i32).contains(&surface_id) {
        surface_id
    } else {
        0
    }
}

#[inline(always)]
fn quintic_smootherstep(unit_t: f32) -> f32 {
    unit_t * unit_t * unit_t * (unit_t * (6.0 * unit_t - 15.0) + 10.0)
}

#[inline(always)]
fn ceil_half_offset(limit_float: f32) -> usize {
    if limit_float > 0.5 {
        let approx = (limit_float - 0.5) as usize;
        if (approx as f32) + 0.5 < limit_float {
            approx + 1
        } else {
            approx
        }
    } else {
        0
    }
}

#[inline(always)]
fn normalize_slope_sin_cos(slope: f32) -> (f32, f32) {
    let norm = sqrt_f32(1.0 + slope * slope);
    (slope / norm, 1.0 / norm)
}

#[cfg(test)]
#[inline]
fn eval_surface_height_and_slope(surface_id: i32, normalized_depth: f32) -> (f32, f32) {
    let clamped_depth = clamp_f32(normalized_depth, 0.001, 0.999);
    let complement = 1.0 - clamped_depth;

    match surface_id {
        SURFACE_CONVEX_SQUIRCLE => {
            let complement_sq = complement * complement;
            let one_minus_comp_sq = (clamped_depth * (2.0 - clamped_depth)).max(1e-6);
            let one_minus_comp_q4 = (one_minus_comp_sq * (1.0 + complement_sq)).max(1e-6);

            let circle_height = sqrt_f32(one_minus_comp_sq);
            let squircle_root = sqrt_f32(one_minus_comp_q4);
            let squircle_height = sqrt_f32(squircle_root);
            let height = 0.30 * circle_height + 0.70 * squircle_height;

            let inv_circle = 1.0 / circle_height;
            let inv_squircle_cube = 1.0 / (squircle_root * squircle_height);
            let slope = complement * (0.30 * inv_circle + 0.70 * complement_sq * inv_squircle_cube);
            (height, slope)
        }
        SURFACE_CONVEX_CIRCLE => {
            let one_minus_comp_sq = (clamped_depth * (2.0 - clamped_depth)).max(1e-6);
            let height = sqrt_f32(one_minus_comp_sq);
            let slope = complement / height;
            (height, slope)
        }
        SURFACE_LINEAR => (clamped_depth, 1.0),
        SURFACE_LIP => {
            let height = clamped_depth * (1.2 + clamped_depth * (1.8 - 2.0 * clamped_depth));
            let slope = 1.2 + clamped_depth * (3.6 - 6.0 * clamped_depth);
            (height.max(0.0), slope)
        }
        SURFACE_CONCAVE => {
            let one_minus_comp_sq = (clamped_depth * (2.0 - clamped_depth)).max(1e-6);
            let convex_height = sqrt_f32(one_minus_comp_sq);
            let height = (1.0 - convex_height).max(0.0);
            let slope = -(complement / convex_height);
            (height, slope)
        }
        _ => (clamped_depth, 1.0),
    }
}

#[no_mangle]
pub extern "C" fn initTables() {
    let surface_lut = unsafe { &mut *surface_lut_ptr() };
    if surface_lut.initialized {
        return;
    }
    let inv_steps = 1.0 / ((LUT_LEN - 1) as f32);

    let mut step_index = 0usize;
    while step_index < LUT_LEN {
        let duffy_s = (step_index as f32) * inv_steps;
        let depth_t = duffy_s * duffy_s;
        let fade = clamp_f32((depth_t - 0.90) * 10.0, 0.0, 1.0);
        surface_lut.taper_mask[step_index] = 1.0 - fade * fade * (3.0 - 2.0 * fade);

        let clamped_depth = clamp_f32(depth_t, 0.001, 0.999);
        let complement = 1.0 - clamped_depth;
        let complement_sq = complement * complement;
        let one_minus_comp_sq = (clamped_depth * (2.0 - clamped_depth)).max(1e-6);
        let one_minus_comp_q4 = (one_minus_comp_sq * (1.0 + complement_sq)).max(1e-6);

        let circle_height = sqrt_f32(one_minus_comp_sq);
        let circle_sin = complement;
        let circle_cos = circle_height;

        surface_lut.height[SURFACE_CONVEX_CIRCLE as usize][step_index] = circle_height;
        surface_lut.sin_i[SURFACE_CONVEX_CIRCLE as usize][step_index] = circle_sin;
        surface_lut.cos_i[SURFACE_CONVEX_CIRCLE as usize][step_index] = circle_cos;

        surface_lut.height[SURFACE_CONCAVE as usize][step_index] = (1.0 - circle_height).max(0.0);
        surface_lut.sin_i[SURFACE_CONCAVE as usize][step_index] = -circle_sin;
        surface_lut.cos_i[SURFACE_CONCAVE as usize][step_index] = circle_cos;

        let squircle_root = sqrt_f32(one_minus_comp_q4);
        let squircle_height = sqrt_f32(squircle_root);
        let squircle_slope =
            complement * (0.30 / circle_height + 0.70 * complement_sq / (squircle_root * squircle_height));
        let (squircle_sin, squircle_cos) = normalize_slope_sin_cos(squircle_slope);
        surface_lut.height[SURFACE_CONVEX_SQUIRCLE as usize][step_index] =
            0.30 * circle_height + 0.70 * squircle_height;
        surface_lut.sin_i[SURFACE_CONVEX_SQUIRCLE as usize][step_index] = squircle_sin;
        surface_lut.cos_i[SURFACE_CONVEX_SQUIRCLE as usize][step_index] = squircle_cos;

        surface_lut.height[SURFACE_LINEAR as usize][step_index] = clamped_depth;
        surface_lut.sin_i[SURFACE_LINEAR as usize][step_index] = HALF_TEXEL_DIAGONAL;
        surface_lut.cos_i[SURFACE_LINEAR as usize][step_index] = HALF_TEXEL_DIAGONAL;

        let lip_height = clamped_depth * (1.2 + clamped_depth * (1.8 - 2.0 * clamped_depth));
        let lip_slope = 1.2 + clamped_depth * (3.6 - 6.0 * clamped_depth);
        let (lip_sin, lip_cos) = normalize_slope_sin_cos(lip_slope);
        surface_lut.height[SURFACE_LIP as usize][step_index] = lip_height.max(0.0);
        surface_lut.sin_i[SURFACE_LIP as usize][step_index] = lip_sin;
        surface_lut.cos_i[SURFACE_LIP as usize][step_index] = lip_cos;

        step_index += 1;
    }

    surface_lut.initialized = true;
    unsafe {
        let basis_cache = &mut *optical_basis_cache_ptr();
        basis_cache.mru_slot = 0;
        for slot in basis_cache.slots.iter_mut() {
            slot.valid = false;
        }
        let refraction_cache = &mut *refraction_cache_ptr();
        refraction_cache.mru_slot = 0;
        for slot in refraction_cache.slots.iter_mut() {
            slot.valid = false;
        }
    }
}

#[inline(always)]
unsafe fn ensure_surface_lut_ptr() -> *const SurfaceLut {
    if !(*surface_lut_ptr()).initialized {
        initTables();
    }
    surface_lut_ptr() as *const SurfaceLut
}

fn compute_optical_basis_slot(
    surface_lut: &SurfaceLut,
    safe_surface: usize,
    clamped_ior: f32,
    slot: &mut OpticalBasisSlot,
) {
    let eta = 1.0 / clamped_ior;
    let mut index = 0usize;

    if safe_surface == SURFACE_LINEAR as usize {
        let sin_t = clamp_f32(eta * HALF_TEXEL_DIAGONAL, -0.999, 0.999);
        let cos_t = sqrt_f32((1.0 - sin_t * sin_t).max(1e-6));
        let sin_delta = HALF_TEXEL_DIAGONAL * (cos_t - sin_t);
        let cos_delta = (HALF_TEXEL_DIAGONAL * (cos_t + sin_t)).max(1e-4);
        let base_tan = sin_delta / cos_delta;

        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        {
            use core::arch::wasm32::*;
            let base_tan_v = f32x4_splat(base_tan);
            let height_ptr = surface_lut.height[safe_surface].as_ptr();
            let mask_ptr = surface_lut.taper_mask.as_ptr();
            let h_tan_ptr = slot.height_tan.as_mut_ptr();
            let u_tan_ptr = slot.unit_tan.as_mut_ptr();

            while index + 4 <= LUT_LEN {
                unsafe {
                    let height_v = v128_load(height_ptr.add(index) as *const v128);
                    let mask_v = v128_load(mask_ptr.add(index) as *const v128);
                    let unit_tan_v = f32x4_mul(base_tan_v, mask_v);
                    let height_tan_v = f32x4_mul(height_v, unit_tan_v);
                    v128_store(u_tan_ptr.add(index) as *mut v128, unit_tan_v);
                    v128_store(h_tan_ptr.add(index) as *mut v128, height_tan_v);
                }
                index += 4;
            }
        }

        while index < LUT_LEN {
            let unit_tan = base_tan * surface_lut.taper_mask[index];
            slot.unit_tan[index] = unit_tan;
            slot.height_tan[index] = surface_lut.height[safe_surface][index] * unit_tan;
            index += 1;
        }
        return;
    }

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::*;
        let eta_v = f32x4_splat(eta);
        let one_v = f32x4_splat(1.0);
        let min_sin_v = f32x4_splat(-0.999);
        let max_sin_v = f32x4_splat(0.999);
        let min_sq_v = f32x4_splat(1e-6);
        let min_cos_v = f32x4_splat(1e-4);

        let height_ptr = surface_lut.height[safe_surface].as_ptr();
        let sin_ptr = surface_lut.sin_i[safe_surface].as_ptr();
        let cos_ptr = surface_lut.cos_i[safe_surface].as_ptr();
        let mask_ptr = surface_lut.taper_mask.as_ptr();
        let h_tan_ptr = slot.height_tan.as_mut_ptr();
        let u_tan_ptr = slot.unit_tan.as_mut_ptr();

        while index + 4 <= LUT_LEN {
            unsafe {
                let height_v = v128_load(height_ptr.add(index) as *const v128);
                let sin_i_v = v128_load(sin_ptr.add(index) as *const v128);
                let cos_i_v = v128_load(cos_ptr.add(index) as *const v128);
                let mask_v = v128_load(mask_ptr.add(index) as *const v128);

                let sin_t_v = f32x4_pmin(f32x4_pmax(f32x4_mul(eta_v, sin_i_v), min_sin_v), max_sin_v);
                let cos_t_v = f32x4_sqrt(f32x4_pmax(
                    f32x4_sub(one_v, f32x4_mul(sin_t_v, sin_t_v)),
                    min_sq_v,
                ));
                let sin_delta_v =
                    f32x4_sub(f32x4_mul(sin_i_v, cos_t_v), f32x4_mul(cos_i_v, sin_t_v));
                let cos_delta_v = f32x4_pmax(
                    f32x4_add(f32x4_mul(cos_i_v, cos_t_v), f32x4_mul(sin_i_v, sin_t_v)),
                    min_cos_v,
                );
                let unit_tan_v = f32x4_mul(f32x4_div(sin_delta_v, cos_delta_v), mask_v);
                let height_tan_v = f32x4_mul(height_v, unit_tan_v);

                v128_store(u_tan_ptr.add(index) as *mut v128, unit_tan_v);
                v128_store(h_tan_ptr.add(index) as *mut v128, height_tan_v);
            }
            index += 4;
        }
    }

    while index < LUT_LEN {
        let height = surface_lut.height[safe_surface][index];
        let sin_i = surface_lut.sin_i[safe_surface][index];
        let cos_i = surface_lut.cos_i[safe_surface][index];
        let mask = surface_lut.taper_mask[index];

        let sin_t = clamp_f32(eta * sin_i, -0.999, 0.999);
        let cos_t = sqrt_f32((1.0 - sin_t * sin_t).max(1e-6));
        let sin_delta = sin_i * cos_t - cos_i * sin_t;
        let cos_delta = (cos_i * cos_t + sin_i * sin_t).max(1e-4);
        let unit_tan = (sin_delta / cos_delta) * mask;
        slot.unit_tan[index] = unit_tan;
        slot.height_tan[index] = height * unit_tan;
        index += 1;
    }
}

unsafe fn get_or_build_optical_basis(surface_id: i32, ior: f32) -> *const OpticalBasisSlot {
    let safe_surface = sanitize_surface_id(surface_id);
    let clamped_ior = ior.max(1.01);
    let ior_bits = normalize_cache_key_f32(clamped_ior);
    let cache = &mut *optical_basis_cache_ptr();

    let mru_idx = cache.mru_slot;
    let mru_slot = cache.slots.get_unchecked(mru_idx);
    if mru_slot.valid && mru_slot.surface_id == safe_surface && mru_slot.ior_bits == ior_bits {
        return (cache.slots.as_ptr()).add(mru_idx);
    }

    let surface_lut = &*ensure_surface_lut_ptr();
    if cache.stamp_counter == u32::MAX {
        cache.stamp_counter = 1;
        for slot in cache.slots.iter_mut() {
            if slot.valid {
                slot.last_used_stamp = 1;
            }
        }
    } else {
        cache.stamp_counter += 1;
    }
    let stamp = cache.stamp_counter;

    let mut victim_slot_idx = 0usize;
    let mut oldest_stamp = u32::MAX;

    for slot_idx in 0..OPTICAL_BASIS_SLOTS {
        let slot = &mut cache.slots[slot_idx];
        if slot.valid && slot.surface_id == safe_surface && slot.ior_bits == ior_bits {
            slot.last_used_stamp = stamp;
            cache.mru_slot = slot_idx;
            return (cache.slots.as_ptr()).add(slot_idx);
        }
        if !slot.valid {
            victim_slot_idx = slot_idx;
            oldest_stamp = 0;
        } else if oldest_stamp > 0 && slot.last_used_stamp < oldest_stamp {
            oldest_stamp = slot.last_used_stamp;
            victim_slot_idx = slot_idx;
        }
    }

    let slot = &mut cache.slots[victim_slot_idx];
    compute_optical_basis_slot(surface_lut, safe_surface as usize, clamped_ior, slot);
    slot.valid = true;
    slot.surface_id = safe_surface;
    slot.ior_bits = ior_bits;
    slot.last_used_stamp = stamp;
    cache.mru_slot = victim_slot_idx;
    (cache.slots.as_ptr()).add(victim_slot_idx)
}

#[cfg(test)]
fn build_refraction_lut(
    surface_id: i32,
    scaled_bezel: f32,
    glass_thickness: f32,
    ior: f32,
    out_disp: &mut [f32; LUT_LEN],
) -> f32 {
    let basis = unsafe { &*get_or_build_optical_basis(surface_id, ior) };
    let mut max_abs_disp = 0.0_f32;
    for index in 0..LUT_LEN {
        let disp = scaled_bezel * basis.height_tan[index] + glass_thickness * basis.unit_tan[index];
        out_disp[index] = disp;
        let abs_disp = if disp < 0.0 { -disp } else { disp };
        if abs_disp > max_abs_disp {
            max_abs_disp = abs_disp;
        }
    }
    max_abs_disp.max(1e-4)
}

#[inline(always)]
fn eval_exact_peak_neighborhood(
    basis: &OpticalBasisSlot,
    scaled_bezel: f32,
    glass_thickness: f32,
    peak_pos_idx: u16,
    peak_neg_idx: u16,
) -> f32 {
    let mut max_abs = 0.0_f32;
    let centers = [peak_pos_idx as usize, peak_neg_idx as usize];
    for &center in &centers {
        let start = center.saturating_sub(2);
        let end = (center + 2).min(LUT_LEN - 1);
        let mut idx = start;
        while idx <= end {
            let disp =
                scaled_bezel * basis.height_tan[idx] + glass_thickness * basis.unit_tan[idx];
            let abs_disp = if disp < 0.0 { -disp } else { disp };
            if abs_disp > max_abs {
                max_abs = abs_disp;
            }
            idx += 1;
        }
    }
    max_abs.max(1e-4)
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn populate_refraction_lut_simd(
    basis: &OpticalBasisSlot,
    coeff_bezel: f32,
    coeff_thickness: f32,
    entries: &mut DispQTable,
) -> (f32, u16, u16) {
    use core::arch::wasm32::*;
    let bezel_v = f32x4_splat(coeff_bezel);
    let thickness_v = f32x4_splat(coeff_thickness);
    let h_tan_ptr = basis.height_tan.as_ptr();
    let u_tan_ptr = basis.unit_tan.as_ptr();
    let entries_ptr = entries.as_mut_ptr();

    let mut max_pos_v = f32x4_splat(0.0);
    let mut min_neg_v = f32x4_splat(0.0);
    let mut peak_pos_idx_v = i32x4_splat(0);
    let mut peak_neg_idx_v = i32x4_splat(0);
    let mut idx_v = i32x4(0, 1, 2, 3);
    let step4_v = i32x4_splat(4);

    let mut index = 0usize;
    while index + 4 <= LUT_LEN {
        let h_tan_v = v128_load(h_tan_ptr.add(index) as *const v128);
        let u_tan_v = v128_load(u_tan_ptr.add(index) as *const v128);
        let disp_v = f32x4_add(f32x4_mul(bezel_v, h_tan_v), f32x4_mul(thickness_v, u_tan_v));
        v128_store(entries_ptr.add(index) as *mut v128, disp_v);

        let gt_mask = f32x4_gt(disp_v, max_pos_v);
        max_pos_v = v128_bitselect(disp_v, max_pos_v, gt_mask);
        peak_pos_idx_v = v128_bitselect(idx_v, peak_pos_idx_v, gt_mask);

        let lt_mask = f32x4_lt(disp_v, min_neg_v);
        min_neg_v = v128_bitselect(disp_v, min_neg_v, lt_mask);
        peak_neg_idx_v = v128_bitselect(idx_v, peak_neg_idx_v, lt_mask);

        idx_v = i32x4_add(idx_v, step4_v);
        index += 4;
    }

    let mut max_vals = [0.0_f32; 4];
    let mut min_vals = [0.0_f32; 4];
    let mut pos_idxs = [0i32; 4];
    let mut neg_idxs = [0i32; 4];
    v128_store(max_vals.as_mut_ptr() as *mut v128, max_pos_v);
    v128_store(min_vals.as_mut_ptr() as *mut v128, min_neg_v);
    v128_store(pos_idxs.as_mut_ptr() as *mut v128, peak_pos_idx_v);
    v128_store(neg_idxs.as_mut_ptr() as *mut v128, peak_neg_idx_v);

    let mut max_pos = 0.0_f32;
    let mut min_neg = 0.0_f32;
    let mut peak_pos_idx = 0usize;
    let mut peak_neg_idx = 0usize;
    for lane in 0..4 {
        let mv = max_vals[lane];
        let pi = pos_idxs[lane] as usize;
        if mv > max_pos || (mv == max_pos && mv > 0.0 && pi < peak_pos_idx) {
            max_pos = mv;
            peak_pos_idx = pi;
        }
        let nv = min_vals[lane];
        let ni = neg_idxs[lane] as usize;
        if nv < min_neg || (nv == min_neg && nv < 0.0 && ni < peak_neg_idx) {
            min_neg = nv;
            peak_neg_idx = ni;
        }
    }

    let max_abs_disp = if -min_neg > max_pos { -min_neg } else { max_pos };
    let max_disp = max_abs_disp.max(1e-4);
    let scale_q = 127.5 / max_disp;
    let scale_v = f32x4_splat(scale_q);
    let mut scale_idx = 0usize;
    while scale_idx + 4 <= LUT_LEN {
        let chunk_ptr = entries_ptr.add(scale_idx) as *mut v128;
        v128_store(chunk_ptr, f32x4_mul(v128_load(chunk_ptr), scale_v));
        scale_idx += 4;
    }
    *entries_ptr.add(LUT_LEN) = *entries_ptr.add(LUT_LEN - 1);

    (max_disp, peak_pos_idx as u16, peak_neg_idx as u16)
}

unsafe fn populate_refraction_lut_from_basis(
    basis: &OpticalBasisSlot,
    coeff_bezel: f32,
    coeff_thickness: f32,
    entries: &mut DispQTable,
) -> (f32, u16, u16) {
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        return populate_refraction_lut_simd(basis, coeff_bezel, coeff_thickness, entries);
    }

    #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
    {
        let mut index = 0usize;
        let mut max_pos = 0.0_f32;
        let mut min_neg = 0.0_f32;
        let mut peak_pos_idx = 0usize;
        let mut peak_neg_idx = 0usize;

        while index < LUT_LEN {
            let disp = coeff_bezel * basis.height_tan[index] + coeff_thickness * basis.unit_tan[index];
            entries[index] = disp;
            if disp > max_pos {
                max_pos = disp;
                peak_pos_idx = index;
            }
            if disp < min_neg {
                min_neg = disp;
                peak_neg_idx = index;
            }
            index += 1;
        }

        let max_abs_disp = if -min_neg > max_pos { -min_neg } else { max_pos };
        let max_disp = max_abs_disp.max(1e-4);
        let scale_q = 127.5 / max_disp;
        for entry in entries[..LUT_LEN].iter_mut() {
            *entry *= scale_q;
        }
        entries[LUT_LEN] = entries[LUT_LEN - 1];

        (max_disp, peak_pos_idx as u16, peak_neg_idx as u16)
    }
}

#[cfg(test)]
unsafe fn get_or_build_refraction_lut(
    surface_id: i32,
    scaled_bezel: f32,
    glass_thickness: f32,
    ior: f32,
) -> *const CachedRefractionLut {
    get_or_build_refraction_lut_with_ratio(
        surface_id,
        scaled_bezel,
        glass_thickness,
        ior,
        None,
    )
}

unsafe fn get_or_build_refraction_lut_with_ratio(
    surface_id: i32,
    scaled_bezel: f32,
    glass_thickness: f32,
    ior: f32,
    ratio_override: Option<f32>,
) -> *const CachedRefractionLut {
    let cache = &mut *refraction_cache_ptr();
    let safe_surface = sanitize_surface_id(surface_id);
    let clamped_ior = ior.max(1.01);
    let bezel_bits = normalize_cache_key_f32(scaled_bezel);
    let thickness_bits = normalize_cache_key_f32(glass_thickness);
    let ior_bits = normalize_cache_key_f32(clamped_ior);
    let scale_invariant = scaled_bezel > 1e-6;
    let ratio = if scale_invariant {
        ratio_override.unwrap_or(glass_thickness / scaled_bezel)
    } else {
        glass_thickness
    };
    let ratio_bits = normalize_cache_key_f32(ratio);

    let mru_idx = cache.mru_slot;
    let mru_slot = cache.slots.get_unchecked_mut(mru_idx);
    if mru_slot.valid
        && mru_slot.surface_id == safe_surface
        && mru_slot.ior_bits == ior_bits
        && mru_slot.scale_invariant == scale_invariant
        && mru_slot.ratio_bits == ratio_bits
    {
        if mru_slot.last_bezel_bits != bezel_bits || mru_slot.last_thickness_bits != thickness_bits
        {
            let basis = &*get_or_build_optical_basis(safe_surface, clamped_ior);
            mru_slot.max_disp = eval_exact_peak_neighborhood(
                basis,
                scaled_bezel,
                glass_thickness,
                mru_slot.peak_pos_idx,
                mru_slot.peak_neg_idx,
            );
            mru_slot.last_bezel_bits = bezel_bits;
            mru_slot.last_thickness_bits = thickness_bits;
        }
        return (cache.slots.as_ptr()).add(mru_idx);
    }

    if cache.stamp_counter == u32::MAX {
        cache.stamp_counter = 1;
        for slot in cache.slots.iter_mut() {
            if slot.valid {
                slot.last_used_stamp = 1;
            }
        }
    } else {
        cache.stamp_counter += 1;
    }
    let stamp = cache.stamp_counter;

    let mut victim_slot_idx = 0usize;
    let mut oldest_stamp = u32::MAX;

    for slot_idx in 0..REFRACTION_CACHE_SLOTS {
        let slot = &mut cache.slots[slot_idx];
        if slot.valid
            && slot.surface_id == safe_surface
            && slot.ior_bits == ior_bits
            && slot.scale_invariant == scale_invariant
            && slot.ratio_bits == ratio_bits
        {
            if slot.last_bezel_bits != bezel_bits || slot.last_thickness_bits != thickness_bits {
                let basis = &*get_or_build_optical_basis(safe_surface, clamped_ior);
                slot.max_disp = eval_exact_peak_neighborhood(
                    basis,
                    scaled_bezel,
                    glass_thickness,
                    slot.peak_pos_idx,
                    slot.peak_neg_idx,
                );
                slot.last_bezel_bits = bezel_bits;
                slot.last_thickness_bits = thickness_bits;
            }
            slot.last_used_stamp = stamp;
            cache.mru_slot = slot_idx;
            return (cache.slots.as_ptr()).add(slot_idx);
        }
        if !slot.valid {
            victim_slot_idx = slot_idx;
            oldest_stamp = 0;
        } else if oldest_stamp > 0 && slot.last_used_stamp < oldest_stamp {
            oldest_stamp = slot.last_used_stamp;
            victim_slot_idx = slot_idx;
        }
    }

    let basis = &*get_or_build_optical_basis(safe_surface, clamped_ior);
    let slot = &mut cache.slots[victim_slot_idx];
    let (coeff_bezel, coeff_thickness) = if scale_invariant {
        (1.0_f32, ratio)
    } else {
        (scaled_bezel, glass_thickness)
    };
    let (_unit_max_disp, peak_pos_idx, peak_neg_idx) = populate_refraction_lut_from_basis(
        basis,
        coeff_bezel,
        coeff_thickness,
        &mut slot.disp_q_table,
    );
    slot.valid = true;
    slot.scale_invariant = scale_invariant;
    slot.surface_id = safe_surface;
    slot.ratio_bits = ratio_bits;
    slot.last_bezel_bits = bezel_bits;
    slot.last_thickness_bits = thickness_bits;
    slot.ior_bits = ior_bits;
    slot.last_used_stamp = stamp;
    slot.peak_pos_idx = peak_pos_idx;
    slot.peak_neg_idx = peak_neg_idx;
    slot.max_disp = eval_exact_peak_neighborhood(
        basis,
        scaled_bezel,
        glass_thickness,
        peak_pos_idx,
        peak_neg_idx,
    );
    cache.mru_slot = victim_slot_idx;
    (cache.slots.as_ptr()).add(victim_slot_idx)
}

#[cfg(test)]
#[inline(always)]
fn sample_duffy_slice(disp_slice: &[f32], depth_norm: f32) -> f32 {
    let duffy_s = sqrt_f32(clamp_f32(depth_norm, 0.0, 1.0));
    let scaled = duffy_s * ((LUT_LEN - 1) as f32);
    let idx = (scaled as usize).min(disp_slice.len().saturating_sub(2));
    let base = disp_slice[idx];
    base + (disp_slice[idx + 1] - base) * (scaled - (idx as f32))
}

#[inline(always)]
fn sample_disp_q_table(disp_q_table: &DispQTable, depth_norm: f32) -> f32 {
    let duffy_s = sqrt_f32(clamp_f32(depth_norm, 0.0, 1.0));
    let scaled = duffy_s * ((LUT_LEN - 1) as f32);
    let idx = (scaled as usize).min(LUT_LEN - 1);
    let (base_disp, next_disp) = unsafe {
        (
            *disp_q_table.get_unchecked(idx),
            *disp_q_table.get_unchecked(idx + 1),
        )
    };
    base_disp + (next_disp - base_disp) * (scaled - (idx as f32))
}

#[cfg(test)]
#[inline(always)]
fn sample_disp_lut(disp_lut: &[f32; LUT_LEN], depth_norm: f32) -> f32 {
    sample_duffy_slice(disp_lut, depth_norm)
}

#[inline(always)]
fn encode_quantized_channel(offset_q: f32) -> u8 {
    clamp_f32(128.0 + offset_q, 0.0, 255.0) as u8
}

#[inline(always)]
fn pack_bgra_u32(offset_x_q: f32, offset_y_q: f32) -> u32 {
    let red = encode_quantized_channel(offset_x_q) as u32;
    let green = encode_quantized_channel(offset_y_q) as u32;
    0xff00_0080 | (red << 16) | (green << 8)
}

#[inline(always)]
unsafe fn write_bgra_pixel_q(pixel_ptr: *mut u8, offset_x_q: f32, offset_y_q: f32) {
    (pixel_ptr as *mut u32).write_unaligned(pack_bgra_u32(offset_x_q, offset_y_q).to_le());
}

#[inline(always)]
unsafe fn write_reflected_pixel_q(
    row_ptr: *mut u8,
    width: usize,
    col_idx: usize,
    offset_x_q: f32,
    offset_y_q: f32,
) {
    write_bgra_pixel_q(row_ptr.add(col_idx * 4), offset_x_q, offset_y_q);
    let reflected = width - 1 - col_idx;
    if reflected != col_idx {
        write_bgra_pixel_q(row_ptr.add(reflected * 4), -offset_x_q, offset_y_q);
    }
}

#[inline(always)]
unsafe fn write_u16_le(ptr: *mut u8, offset: usize, value: u16) {
    (ptr.add(offset) as *mut u16).write_unaligned(value.to_le());
}

#[inline(always)]
unsafe fn write_u32_le(ptr: *mut u8, offset: usize, value: u32) {
    (ptr.add(offset) as *mut u32).write_unaligned(value.to_le());
}

#[inline(always)]
unsafe fn write_i32_le(ptr: *mut u8, offset: usize, value: i32) {
    (ptr.add(offset) as *mut i32).write_unaligned(value.to_le());
}

unsafe fn write_bmp_header(header_ptr: *mut u8, width: i32, height: i32, pixel_bytes: u32) {
    core::ptr::write_bytes(header_ptr, 0, BMP_HEADER_BYTES);
    *header_ptr = b'B';
    *header_ptr.add(1) = b'M';
    write_u32_le(header_ptr, 2, BMP_HEADER_BYTES as u32 + pixel_bytes);
    write_u32_le(header_ptr, 10, BMP_HEADER_BYTES as u32);
    write_u32_le(header_ptr, 14, 40);
    write_i32_le(header_ptr, 18, width);
    write_i32_le(header_ptr, 22, -height);
    write_u16_le(header_ptr, 26, 1);
    write_u16_le(header_ptr, 28, 32);
    write_u32_le(header_ptr, 34, pixel_bytes);
    write_i32_le(header_ptr, 38, 2835);
    write_i32_le(header_ptr, 42, 2835);
}

#[inline(always)]
unsafe fn write_max_displacement(value: f32) {
    max_displacement_ptr().write_unaligned(value);
}

#[inline]
unsafe fn fill_pixels(row_ptr: *mut u8, count: usize, pixel: u32) {
    if count == 0 {
        return;
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    if count >= 4 {
        use core::arch::wasm32::*;
        let packed = u32x4_splat(pixel);
        let mut dst = row_ptr;
        let end_ptr = row_ptr.add(count * 4);
        let mut rem = count;
        while rem >= 16 {
            let chunk = dst as *mut v128;
            v128_store(chunk, packed);
            v128_store(chunk.add(1), packed);
            v128_store(chunk.add(2), packed);
            v128_store(chunk.add(3), packed);
            dst = dst.add(64);
            rem -= 16;
        }
        while rem >= 4 {
            v128_store(dst as *mut v128, packed);
            dst = dst.add(16);
            rem -= 4;
        }
        if rem > 0 {
            v128_store(end_ptr.sub(16) as *mut v128, packed);
        }
        return;
    }
    let pixel_le = pixel.to_le();
    let mut col_idx = 0usize;
    while col_idx < count {
        (row_ptr.add(col_idx * 4) as *mut u32).write_unaligned(pixel_le);
        col_idx += 1;
    }
}

#[inline]
unsafe fn copy_pixels_simd(src_ptr: *const u8, dst_ptr: *mut u8, count: usize) {
    if count == 0 || src_ptr == dst_ptr as *const u8 {
        return;
    }
    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    if count >= 4 {
        use core::arch::wasm32::*;
        let mut src = src_ptr;
        let mut dst = dst_ptr;
        let mut rem = count;
        while rem >= 16 {
            let src_vec_ptr = src as *const v128;
            let dst_vec_ptr = dst as *mut v128;
            v128_store(dst_vec_ptr, v128_load(src_vec_ptr));
            v128_store(dst_vec_ptr.add(1), v128_load(src_vec_ptr.add(1)));
            v128_store(dst_vec_ptr.add(2), v128_load(src_vec_ptr.add(2)));
            v128_store(dst_vec_ptr.add(3), v128_load(src_vec_ptr.add(3)));
            src = src.add(64);
            dst = dst.add(64);
            rem -= 16;
        }
        while rem >= 4 {
            v128_store(dst as *mut v128, v128_load(src as *const v128));
            src = src.add(16);
            dst = dst.add(16);
            rem -= 4;
        }
        if rem > 0 {
            v128_store(
                dst_ptr.add((count - 4) * 4) as *mut v128,
                v128_load(src_ptr.add((count - 4) * 4) as *const v128),
            );
        }
        return;
    }
    core::ptr::copy_nonoverlapping(src_ptr, dst_ptr, count * 4);
}

unsafe fn repeat_template_rows(template: *const u8, first: *mut u8, rows: usize, width: usize) {
    let stride = width * 4;
    let mut dst = first;
    for _ in 0..rows {
        copy_pixels_simd(template, dst, width);
        dst = dst.add(stride);
    }
}

#[inline(always)]
fn edge_coverage(signed_dist: f32, normal_x: f32, normal_y: f32) -> f32 {
    let major = normal_x.max(normal_y).max(1e-5);
    let minor = normal_x.min(normal_y);
    let abs_sd = signed_dist.abs();
    if abs_sd <= (major - minor) * 0.5 {
        return 0.5 - signed_dist / major;
    }
    let tail = ((major + minor) * 0.5 - abs_sd).max(0.0);
    let coverage = tail * tail / (2.0 * major * minor.max(1e-5));
    if signed_dist > 0.0 {
        coverage
    } else {
        1.0 - coverage
    }
}

#[inline(always)]
fn curved_edge_coverage(signed_dist: f32, normal_x: f32, normal_y: f32) -> f32 {
    let linear_cov = clamp_f32(edge_coverage(signed_dist, normal_x, normal_y), 0.0, 1.0);
    let major = normal_x.max(normal_y).max(1e-5);
    let minor = normal_x.min(normal_y);
    let curve_t = clamp_f32((minor / major) * (1.0 / 0.35), 0.0, 1.0);
    let curve_blend = curve_t * curve_t * (3.0 - 2.0 * curve_t);
    let smooth_cov = linear_cov * linear_cov * (3.0 - 2.0 * linear_cov);
    linear_cov + (smooth_cov - linear_cov) * (0.55 * curve_blend)
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline]
fn curved_edge_coverage_simd(
    signed_dist_v: core::arch::wasm32::v128,
    raw_main_v: core::arch::wasm32::v128,
    raw_cross_v: core::arch::wasm32::v128,
    inv_norm_v: core::arch::wasm32::v128,
) -> core::arch::wasm32::v128 {
    use core::arch::wasm32::*;
    let half = f32x4_splat(0.5);
    let zero = f32x4_splat(0.0);
    let one = f32x4_splat(1.0);
    let two = f32x4_splat(2.0);
    let three = f32x4_splat(3.0);
    let epsilon = f32x4_splat(1e-5);

    let normal_x_v = f32x4_mul(raw_main_v, inv_norm_v);
    let normal_y_v = f32x4_mul(raw_cross_v, inv_norm_v);
    let major = f32x4_pmax(f32x4_pmax(normal_x_v, normal_y_v), epsilon);
    let minor = f32x4_pmin(normal_x_v, normal_y_v);
    let inv_major = f32x4_div(one, major);
    let abs_sd = f32x4_abs(signed_dist_v);
    let central = f32x4_le(abs_sd, f32x4_mul(f32x4_sub(major, minor), half));
    let linear = f32x4_sub(half, f32x4_mul(signed_dist_v, inv_major));

    let raw_cov = if i32x4_bitmask(central) == 0xF {
        linear
    } else {
        let tail = f32x4_pmax(
            zero,
            f32x4_sub(f32x4_mul(f32x4_add(major, minor), half), abs_sd),
        );
        let area = f32x4_div(
            f32x4_mul(half, f32x4_mul(tail, tail)),
            f32x4_mul(major, f32x4_pmax(minor, epsilon)),
        );
        let corner = v128_bitselect(area, f32x4_sub(one, area), f32x4_gt(signed_dist_v, zero));
        v128_bitselect(linear, corner, central)
    };

    let linear_cov = f32x4_pmin(f32x4_pmax(raw_cov, zero), one);
    let curve_t = f32x4_pmin(
        f32x4_pmax(
            f32x4_mul(f32x4_mul(minor, inv_major), f32x4_splat(1.0 / 0.35)),
            zero,
        ),
        one,
    );
    let curve_blend = f32x4_mul(
        f32x4_mul(curve_t, curve_t),
        f32x4_sub(three, f32x4_mul(two, curve_t)),
    );
    let smooth_cov = f32x4_mul(
        f32x4_mul(linear_cov, linear_cov),
        f32x4_sub(three, f32x4_mul(two, linear_cov)),
    );
    f32x4_add(
        linear_cov,
        f32x4_mul(
            f32x4_sub(smooth_cov, linear_cov),
            f32x4_mul(f32x4_splat(0.55), curve_blend),
        ),
    )
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn sample_disp_q_simd(
    nonneg_depth_v: core::arch::wasm32::v128,
    inv_bezel_v: core::arch::wasm32::v128,
    disp_table_ptr: *const f32,
) -> core::arch::wasm32::v128 {
    use core::arch::wasm32::*;
    let one = f32x4_splat(1.0);
    let lut_scale_v = f32x4_splat((LUT_LEN - 1) as f32);

    let norm_t_v = f32x4_pmin(f32x4_mul(nonneg_depth_v, inv_bezel_v), one);
    let duffy_s_v = f32x4_sqrt(norm_t_v);
    let scaled_lut_v = f32x4_mul(duffy_s_v, lut_scale_v);
    let idx_v = i32x4_trunc_sat_f32x4(scaled_lut_v);
    let frac_v = f32x4_sub(scaled_lut_v, f32x4_convert_i32x4(idx_v));

    let idx0 = i32x4_extract_lane::<0>(idx_v) as usize;
    let idx1 = i32x4_extract_lane::<1>(idx_v) as usize;
    let idx2 = i32x4_extract_lane::<2>(idx_v) as usize;
    let idx3 = i32x4_extract_lane::<3>(idx_v) as usize;
    let pair01_low = v128_load64_zero(disp_table_ptr.add(idx0) as *const u64);
    let pair01_v = v128_load64_lane::<1>(pair01_low, disp_table_ptr.add(idx1) as *const u64);
    let pair23_low = v128_load64_zero(disp_table_ptr.add(idx2) as *const u64);
    let pair23_v = v128_load64_lane::<1>(pair23_low, disp_table_ptr.add(idx3) as *const u64);
    let base_disp_v = i32x4_shuffle::<0, 2, 4, 6>(pair01_v, pair23_v);
    let next_disp_v = i32x4_shuffle::<1, 3, 5, 7>(pair01_v, pair23_v);
    let delta_v = f32x4_sub(next_disp_v, base_disp_v);
    f32x4_add(base_disp_v, f32x4_mul(delta_v, frac_v))
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
fn eval_squircle_sdf_precomputed_simd(
    q_main_cube_v: core::arch::wasm32::v128,
    q_main_4th_v: core::arch::wasm32::v128,
    q_main_6th_v: core::arch::wasm32::v128,
    q_cross_cube_v: core::arch::wasm32::v128,
    q_cross_4th_v: core::arch::wasm32::v128,
    q_cross_6th_v: core::arch::wasm32::v128,
    radius_v: core::arch::wasm32::v128,
    outer_4th_v: core::arch::wasm32::v128,
    inner_4th_v: core::arch::wasm32::v128,
) -> (
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    bool,
) {
    use core::arch::wasm32::*;
    let zero = f32x4_splat(0.0);
    let norm_4th_v = f32x4_add(q_main_4th_v, q_cross_4th_v);
    let in_bezel_bounds = v128_and(
        f32x4_lt(norm_4th_v, outer_4th_v),
        f32x4_gt(norm_4th_v, inner_4th_v),
    );
    if i32x4_bitmask(in_bezel_bounds) == 0 {
        return (zero, zero, zero, zero, false);
    }

    let one = f32x4_splat(1.0);
    let norm_m2_v = f32x4_sqrt(norm_4th_v);
    let grad_sq_v = f32x4_pmax(f32x4_add(q_main_6th_v, q_cross_6th_v), f32x4_splat(1e-36));
    let len_v = f32x4_sqrt(norm_m2_v);
    let grad_len_v = f32x4_sqrt(grad_sq_v);
    let inv_grad_v = f32x4_div(one, grad_len_v);
    let sd_v = f32x4_mul(
        f32x4_sub(len_v, radius_v),
        f32x4_mul(f32x4_mul(norm_m2_v, len_v), inv_grad_v),
    );

    (sd_v, q_main_cube_v, q_cross_cube_v, inv_grad_v, true)
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
fn eval_squircle_sdf_core_simd(
    q_main_v: core::arch::wasm32::v128,
    q_main_sq_v: core::arch::wasm32::v128,
    q_cross_v: core::arch::wasm32::v128,
    q_cross_sq_v: core::arch::wasm32::v128,
    radius_v: core::arch::wasm32::v128,
    outer_4th_v: core::arch::wasm32::v128,
    inner_4th_v: core::arch::wasm32::v128,
) -> (
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    bool,
) {
    use core::arch::wasm32::*;
    let q_main_cube_v = f32x4_mul(q_main_v, q_main_sq_v);
    let q_cross_cube_v = f32x4_mul(q_cross_v, q_cross_sq_v);
    let q_main_4th_v = f32x4_mul(q_main_sq_v, q_main_sq_v);
    let q_cross_4th_v = f32x4_mul(q_cross_sq_v, q_cross_sq_v);
    let q_main_6th_v = f32x4_mul(q_main_cube_v, q_main_cube_v);
    let q_cross_6th_v = f32x4_mul(q_cross_cube_v, q_cross_cube_v);
    eval_squircle_sdf_precomputed_simd(
        q_main_cube_v,
        q_main_4th_v,
        q_main_6th_v,
        q_cross_cube_v,
        q_cross_4th_v,
        q_cross_6th_v,
        radius_v,
        outer_4th_v,
        inner_4th_v,
    )
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
fn eval_circle_sdf_core_simd(
    q_main_v: core::arch::wasm32::v128,
    q_main_sq_v: core::arch::wasm32::v128,
    q_cross_v: core::arch::wasm32::v128,
    q_cross_sq_v: core::arch::wasm32::v128,
    radius_v: core::arch::wasm32::v128,
    outer_sq_v: core::arch::wasm32::v128,
    inner_sq_v: core::arch::wasm32::v128,
) -> (
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    bool,
) {
    use core::arch::wasm32::*;
    let zero = f32x4_splat(0.0);
    let len_sq_v = f32x4_add(q_main_sq_v, q_cross_sq_v);
    let in_bezel_bounds = v128_and(
        f32x4_lt(len_sq_v, outer_sq_v),
        f32x4_gt(len_sq_v, inner_sq_v),
    );
    if i32x4_bitmask(in_bezel_bounds) == 0 {
        return (zero, zero, zero, zero, false);
    }
    let one = f32x4_splat(1.0);
    let len_v = f32x4_sqrt(f32x4_pmax(len_sq_v, f32x4_splat(1e-20)));
    let inv_len_v = f32x4_div(one, len_v);
    (
        f32x4_sub(len_v, radius_v),
        q_main_v,
        q_cross_v,
        inv_len_v,
        true,
    )
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
fn clamp_signed_offset_simd(offset_v: core::arch::wasm32::v128) -> core::arch::wasm32::v128 {
    use core::arch::wasm32::*;
    let max_q = f32x4_splat(127.99);
    let min_q = f32x4_splat(-127.99);
    f32x4_pmax(f32x4_pmin(offset_v, max_q), min_q)
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
fn pack_bgra_pair_from_signed_offset(
    offset_v: core::arch::wasm32::v128,
    shift_bits: u32,
    base_bgra_v: core::arch::wasm32::v128,
) -> (core::arch::wasm32::v128, core::arch::wasm32::v128) {
    use core::arch::wasm32::*;
    let c128_v = f32x4_splat(128.0);
    let clamped_v = clamp_signed_offset_simd(offset_v);
    let pos_i = i32x4_trunc_sat_f32x4(f32x4_add(c128_v, clamped_v));
    let neg_i = i32x4_trunc_sat_f32x4(f32x4_sub(c128_v, clamped_v));
    (
        v128_or(base_bgra_v, i32x4_shl(pos_i, shift_bits)),
        v128_or(base_bgra_v, i32x4_shl(neg_i, shift_bits)),
    )
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn store_horizontal_mirror_simd(
    row_ptr: *mut u8,
    width: usize,
    col_idx: usize,
    left_vec: core::arch::wasm32::v128,
    right_vec: core::arch::wasm32::v128,
) {
    use core::arch::wasm32::*;
    let right_reversed = i32x4_shuffle::<3, 2, 1, 0>(right_vec, right_vec);
    core::ptr::write_unaligned(row_ptr.add(col_idx * 4) as *mut v128, left_vec);
    core::ptr::write_unaligned(
        row_ptr.add((width - 4 - col_idx) * 4) as *mut v128,
        right_reversed,
    );
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn eval_corner_core_precomputed_simd<const IS_SQUIRCLE: bool>(
    q_main_v: core::arch::wasm32::v128,
    q_main_sq_v: core::arch::wasm32::v128,
    q_main_cube_v: core::arch::wasm32::v128,
    q_main_4th_v: core::arch::wasm32::v128,
    q_main_6th_v: core::arch::wasm32::v128,
    q_cross_v: core::arch::wasm32::v128,
    q_cross_sq_v: core::arch::wasm32::v128,
    q_cross_cube_v: core::arch::wasm32::v128,
    q_cross_4th_v: core::arch::wasm32::v128,
    q_cross_6th_v: core::arch::wasm32::v128,
    radius_v: core::arch::wasm32::v128,
    bezel_v: core::arch::wasm32::v128,
    inv_bezel_v: core::arch::wasm32::v128,
    outer_pow_v: core::arch::wasm32::v128,
    inner_pow_v: core::arch::wasm32::v128,
    disp_table_ptr: *const f32,
) -> (
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    u8,
) {
    use core::arch::wasm32::*;
    let zero = f32x4_splat(0.0);
    let aa_limit_v = f32x4_splat(HALF_TEXEL_DIAGONAL);
    let neg_aa_limit_v = f32x4_neg(aa_limit_v);

    let (sd_v, raw_main_v, raw_cross_v, inv_norm_v, norm_in_bounds) = if IS_SQUIRCLE {
        eval_squircle_sdf_precomputed_simd(
            q_main_cube_v,
            q_main_4th_v,
            q_main_6th_v,
            q_cross_cube_v,
            q_cross_4th_v,
            q_cross_6th_v,
            radius_v,
            outer_pow_v,
            inner_pow_v,
        )
    } else {
        eval_circle_sdf_core_simd(
            q_main_v,
            q_main_sq_v,
            q_cross_v,
            q_cross_sq_v,
            radius_v,
            outer_pow_v,
            inner_pow_v,
        )
    };
    if !norm_in_bounds {
        return (zero, zero, zero, zero, 0);
    }

    let neg_bezel_v = f32x4_neg(bezel_v);
    let active_v = v128_and(
        f32x4_lt(sd_v, aa_limit_v),
        f32x4_gt(sd_v, neg_bezel_v),
    );
    let active_mask = i32x4_bitmask(active_v) as u8;
    if active_mask == 0 {
        return (zero, zero, zero, zero, 0);
    }

    let nonneg_depth_v = f32x4_pmax(f32x4_neg(sd_v), zero);
    let raw_disp_q_v = sample_disp_q_simd(nonneg_depth_v, inv_bezel_v, disp_table_ptr);
    let aa_need_v = f32x4_gt(sd_v, neg_aa_limit_v);
    let disp_q_v = if i32x4_bitmask(aa_need_v) != 0 {
        let cov_v = curved_edge_coverage_simd(sd_v, raw_main_v, raw_cross_v, inv_norm_v);
        f32x4_mul(raw_disp_q_v, v128_bitselect(cov_v, f32x4_splat(1.0), aa_need_v))
    } else {
        raw_disp_q_v
    };

    let masked_disp_q_v = v128_and(disp_q_v, active_v);
    (masked_disp_q_v, raw_main_v, raw_cross_v, inv_norm_v, active_mask)
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn eval_corner_core_simd<const IS_SQUIRCLE: bool>(
    q_main_v: core::arch::wasm32::v128,
    q_main_sq_v: core::arch::wasm32::v128,
    q_cross_v: core::arch::wasm32::v128,
    q_cross_sq_v: core::arch::wasm32::v128,
    radius_v: core::arch::wasm32::v128,
    bezel_v: core::arch::wasm32::v128,
    inv_bezel_v: core::arch::wasm32::v128,
    outer_pow_v: core::arch::wasm32::v128,
    inner_pow_v: core::arch::wasm32::v128,
    disp_table_ptr: *const f32,
) -> (
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    u8,
) {
    use core::arch::wasm32::*;
    let zero = f32x4_splat(0.0);
    let aa_limit_v = f32x4_splat(HALF_TEXEL_DIAGONAL);
    let neg_aa_limit_v = f32x4_neg(aa_limit_v);

    let (sd_v, raw_main_v, raw_cross_v, inv_norm_v, norm_in_bounds) = if IS_SQUIRCLE {
        eval_squircle_sdf_core_simd(
            q_main_v,
            q_main_sq_v,
            q_cross_v,
            q_cross_sq_v,
            radius_v,
            outer_pow_v,
            inner_pow_v,
        )
    } else {
        eval_circle_sdf_core_simd(
            q_main_v,
            q_main_sq_v,
            q_cross_v,
            q_cross_sq_v,
            radius_v,
            outer_pow_v,
            inner_pow_v,
        )
    };
    if !norm_in_bounds {
        return (zero, zero, zero, zero, 0);
    }

    let depth_v = f32x4_neg(sd_v);
    let inside_lane_mask = v128_and(f32x4_lt(sd_v, aa_limit_v), f32x4_lt(depth_v, bezel_v));
    let active_mask = i32x4_bitmask(inside_lane_mask);
    if active_mask == 0 {
        return (zero, zero, zero, zero, 0);
    }

    let safe_depth_v = f32x4_pmax(depth_v, zero);
    let interp_disp_q_v = sample_disp_q_simd(safe_depth_v, inv_bezel_v, disp_table_ptr);
    let edge_lanes = v128_and(inside_lane_mask, f32x4_gt(sd_v, neg_aa_limit_v));
    let disp_q_v = if i32x4_bitmask(edge_lanes) != 0 {
        let edge_cov_v = curved_edge_coverage_simd(sd_v, raw_main_v, raw_cross_v, inv_norm_v);
        v128_and(f32x4_mul(interp_disp_q_v, edge_cov_v), inside_lane_mask)
    } else {
        v128_and(interp_disp_q_v, inside_lane_mask)
    };

    (disp_q_v, raw_main_v, raw_cross_v, inv_norm_v, active_mask)
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
const CORNER_MASK_TL: core::arch::wasm32::v128 = core::arch::wasm32::u8x16(
    0x80, 2, 0, 0x80, 0x80, 6, 4, 0x80, 0x80, 10, 8, 0x80, 0x80, 14, 12, 0x80,
);
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
const CORNER_MASK_TR_REV: core::arch::wasm32::v128 = core::arch::wasm32::u8x16(
    0x80, 14, 13, 0x80, 0x80, 10, 9, 0x80, 0x80, 6, 5, 0x80, 0x80, 2, 1, 0x80,
);
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
const CORNER_MASK_BL: core::arch::wasm32::v128 = core::arch::wasm32::u8x16(
    0x80, 3, 0, 0x80, 0x80, 7, 4, 0x80, 0x80, 11, 8, 0x80, 0x80, 15, 12, 0x80,
);
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
const CORNER_MASK_BR_REV: core::arch::wasm32::v128 = core::arch::wasm32::u8x16(
    0x80, 15, 13, 0x80, 0x80, 11, 9, 0x80, 0x80, 7, 5, 0x80, 0x80, 3, 1, 0x80,
);
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
const TRANSPOSE_MASK_TL: core::arch::wasm32::v128 = core::arch::wasm32::u8x16(
    0x80, 0, 2, 0x80, 0x80, 4, 6, 0x80, 0x80, 8, 10, 0x80, 0x80, 12, 14, 0x80,
);
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
const TRANSPOSE_MASK_TR_REV: core::arch::wasm32::v128 = core::arch::wasm32::u8x16(
    0x80, 12, 15, 0x80, 0x80, 8, 11, 0x80, 0x80, 4, 7, 0x80, 0x80, 0, 3, 0x80,
);
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
const TRANSPOSE_MASK_BL: core::arch::wasm32::v128 = core::arch::wasm32::u8x16(
    0x80, 1, 2, 0x80, 0x80, 5, 6, 0x80, 0x80, 9, 10, 0x80, 0x80, 13, 14, 0x80,
);
#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
const TRANSPOSE_MASK_BR_REV: core::arch::wasm32::v128 = core::arch::wasm32::u8x16(
    0x80, 13, 15, 0x80, 0x80, 9, 11, 0x80, 0x80, 5, 7, 0x80, 0x80, 1, 3, 0x80,
);

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
fn pack_offset_quad_u8x4(
    off_x_q_v: core::arch::wasm32::v128,
    off_y_q_v: core::arch::wasm32::v128,
    c128_v: core::arch::wasm32::v128,
) -> core::arch::wasm32::v128 {
    use core::arch::wasm32::*;
    let clamped_x = clamp_signed_offset_simd(off_x_q_v);
    let clamped_y = clamp_signed_offset_simd(off_y_q_v);

    let qx_pos_i = i32x4_trunc_sat_f32x4(f32x4_add(c128_v, clamped_x));
    let qx_neg_i = i32x4_trunc_sat_f32x4(f32x4_sub(c128_v, clamped_x));
    let qy_pos_i = i32x4_trunc_sat_f32x4(f32x4_add(c128_v, clamped_y));
    let qy_neg_i = i32x4_trunc_sat_f32x4(f32x4_sub(c128_v, clamped_y));

    v128_or(
        v128_or(qx_pos_i, i32x4_shl(qx_neg_i, 8)),
        v128_or(i32x4_shl(qy_pos_i, 16), i32x4_shl(qy_neg_i, 24)),
    )
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
fn transpose_4x4_u32_simd(
    row_0: core::arch::wasm32::v128,
    row_1: core::arch::wasm32::v128,
    row_2: core::arch::wasm32::v128,
    row_3: core::arch::wasm32::v128,
) -> (
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
    core::arch::wasm32::v128,
) {
    use core::arch::wasm32::*;
    let interleave_0 = i32x4_shuffle::<0, 4, 1, 5>(row_0, row_1);
    let interleave_1 = i32x4_shuffle::<0, 4, 1, 5>(row_2, row_3);
    let interleave_2 = i32x4_shuffle::<2, 6, 3, 7>(row_0, row_1);
    let interleave_3 = i32x4_shuffle::<2, 6, 3, 7>(row_2, row_3);
    (
        i32x4_shuffle::<0, 1, 4, 5>(interleave_0, interleave_1),
        i32x4_shuffle::<2, 3, 6, 7>(interleave_0, interleave_1),
        i32x4_shuffle::<0, 1, 4, 5>(interleave_2, interleave_3),
        i32x4_shuffle::<2, 3, 6, 7>(interleave_2, interleave_3),
    )
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn store_symmetric_pre_reversed_quad_simd(
    top_row: *mut u8,
    bottom_row: *mut u8,
    left_byte_off: usize,
    right_byte_off: usize,
    packed_u8x4: core::arch::wasm32::v128,
    base_bgra_v: core::arch::wasm32::v128,
    mask_tl: core::arch::wasm32::v128,
    mask_tr_rev: core::arch::wasm32::v128,
    mask_bl: core::arch::wasm32::v128,
    mask_br_rev: core::arch::wasm32::v128,
) {
    use core::arch::wasm32::*;
    let tl = v128_or(base_bgra_v, u8x16_swizzle(packed_u8x4, mask_tl));
    let tr_rev = v128_or(base_bgra_v, u8x16_swizzle(packed_u8x4, mask_tr_rev));
    let bl = v128_or(base_bgra_v, u8x16_swizzle(packed_u8x4, mask_bl));
    let br_rev = v128_or(base_bgra_v, u8x16_swizzle(packed_u8x4, mask_br_rev));
    core::ptr::write_unaligned(top_row.add(left_byte_off) as *mut v128, tl);
    core::ptr::write_unaligned(top_row.add(right_byte_off) as *mut v128, tr_rev);
    core::ptr::write_unaligned(bottom_row.add(left_byte_off) as *mut v128, bl);
    core::ptr::write_unaligned(bottom_row.add(right_byte_off) as *mut v128, br_rev);
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn store_symmetric_quad_direct_simd(
    top_row: *mut u8,
    bottom_row: *mut u8,
    left_byte_off: usize,
    right_byte_off: usize,
    off_x_q_v: core::arch::wasm32::v128,
    off_y_q_v: core::arch::wasm32::v128,
    base_bgra_v: core::arch::wasm32::v128,
    c128_v: core::arch::wasm32::v128,
) {
    use core::arch::wasm32::*;
    let clamped_x = clamp_signed_offset_simd(off_x_q_v);
    let clamped_y = clamp_signed_offset_simd(off_y_q_v);

    let qx_pos = i32x4_shl(i32x4_trunc_sat_f32x4(f32x4_add(c128_v, clamped_x)), 16);
    let qx_neg = i32x4_shl(i32x4_trunc_sat_f32x4(f32x4_sub(c128_v, clamped_x)), 16);
    let g_top = v128_or(
        base_bgra_v,
        i32x4_shl(i32x4_trunc_sat_f32x4(f32x4_add(c128_v, clamped_y)), 8),
    );
    let g_bot = v128_or(
        base_bgra_v,
        i32x4_shl(i32x4_trunc_sat_f32x4(f32x4_sub(c128_v, clamped_y)), 8),
    );

    let top_left = v128_or(g_top, qx_pos);
    let top_right = v128_or(g_top, qx_neg);
    let top_right_rev = i32x4_shuffle::<3, 2, 1, 0>(top_right, top_right);
    let bot_left = v128_or(g_bot, qx_pos);
    let bot_right = v128_or(g_bot, qx_neg);
    let bot_right_rev = i32x4_shuffle::<3, 2, 1, 0>(bot_right, bot_right);

    core::ptr::write_unaligned(top_row.add(left_byte_off) as *mut v128, top_left);
    core::ptr::write_unaligned(top_row.add(right_byte_off) as *mut v128, top_right_rev);
    core::ptr::write_unaligned(bottom_row.add(left_byte_off) as *mut v128, bot_left);
    core::ptr::write_unaligned(bottom_row.add(right_byte_off) as *mut v128, bot_right_rev);
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn step_band_sweep_row(
    band_row: usize,
    half_h: f32,
    radius: f32,
    sweep: &mut MonotonicArcSweep,
) -> (usize, usize) {
    let pixel_y = band_row as f32 + 0.5 - half_h;
    let coord_y = pixel_y.abs() - half_h + radius;
    sweep.step(coord_y)
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn finish_band_corner_scalar_tail(
    pixel_base: *mut u8,
    width: usize,
    height: usize,
    band_row: usize,
    scalar_floor: usize,
    bound_start: usize,
    bound_end: usize,
    tile_limit: usize,
    half_w: f32,
    half_h: f32,
    radius: f32,
    bezel: f32,
    inv_bezel: f32,
    disp_q_table: &DispQTable,
    is_squircle: bool,
    write_neutral: bool,
) {
    let span_start = bound_start.max(scalar_floor);
    if span_start < bound_end {
        let pixel_y = band_row as f32 + 0.5 - half_h;
        let coord_y = pixel_y.abs() - half_h + radius;
        write_symmetric_corner_scalar_span(
            pixel_base,
            width,
            height,
            band_row,
            span_start,
            bound_end,
            tile_limit,
            coord_y,
            half_w,
            if pixel_y < 0.0 { -1.0 } else { 0.0 },
            radius,
            bezel,
            inv_bezel,
            disp_q_table,
            is_squircle,
            write_neutral,
        );
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn eval_band_lane_4x4<const IS_SQUIRCLE: bool>(
    col_idx: usize,
    arc_start: usize,
    arc_end: usize,
    q_x_v: core::arch::wasm32::v128,
    q_x_sq_v: core::arch::wasm32::v128,
    q_x_cube_v: core::arch::wasm32::v128,
    q_x_4th_v: core::arch::wasm32::v128,
    q_x_6th_v: core::arch::wasm32::v128,
    q_y_v: core::arch::wasm32::v128,
    q_y_sq_v: core::arch::wasm32::v128,
    q_y_cube_v: core::arch::wasm32::v128,
    q_y_4th_v: core::arch::wasm32::v128,
    q_y_6th_v: core::arch::wasm32::v128,
    radius_v: core::arch::wasm32::v128,
    bezel_v: core::arch::wasm32::v128,
    inv_bezel_v: core::arch::wasm32::v128,
    outer_pow_v: core::arch::wasm32::v128,
    inner_pow_v: core::arch::wasm32::v128,
    disp_table_ptr: *const f32,
    top_row: *mut u8,
    bot_row: *mut u8,
    left_byte_off: usize,
    right_byte_off: usize,
    neutral_packed_v: core::arch::wasm32::v128,
    neutral_px_v: core::arch::wasm32::v128,
    base_bgra_v: core::arch::wasm32::v128,
    c128_v: core::arch::wasm32::v128,
    write_neutral: bool,
) -> (core::arch::wasm32::v128, u8) {
    use core::arch::wasm32::*;
    if col_idx + 4 <= arc_start || col_idx >= arc_end {
        if write_neutral {
            core::ptr::write_unaligned(top_row.add(left_byte_off) as *mut v128, neutral_px_v);
            core::ptr::write_unaligned(top_row.add(right_byte_off) as *mut v128, neutral_px_v);
            core::ptr::write_unaligned(bot_row.add(left_byte_off) as *mut v128, neutral_px_v);
            core::ptr::write_unaligned(bot_row.add(right_byte_off) as *mut v128, neutral_px_v);
            return (neutral_packed_v, 1);
        }
        return (neutral_packed_v, 0);
    }

    let (disp_q_v, raw_nx_v, raw_ny_v, inv_norm_v, active_mask) =
        eval_corner_core_precomputed_simd::<IS_SQUIRCLE>(
            q_x_v,
            q_x_sq_v,
            q_x_cube_v,
            q_x_4th_v,
            q_x_6th_v,
            q_y_v,
            q_y_sq_v,
            q_y_cube_v,
            q_y_4th_v,
            q_y_6th_v,
            radius_v,
            bezel_v,
            inv_bezel_v,
            outer_pow_v,
            inner_pow_v,
            disp_table_ptr,
        );

    if active_mask == 0 {
        if write_neutral {
            core::ptr::write_unaligned(top_row.add(left_byte_off) as *mut v128, neutral_px_v);
            core::ptr::write_unaligned(top_row.add(right_byte_off) as *mut v128, neutral_px_v);
            core::ptr::write_unaligned(bot_row.add(left_byte_off) as *mut v128, neutral_px_v);
            core::ptr::write_unaligned(bot_row.add(right_byte_off) as *mut v128, neutral_px_v);
            return (neutral_packed_v, 1);
        }
        return (neutral_packed_v, 0);
    }

    let scale_norm_v = f32x4_mul(disp_q_v, inv_norm_v);
    let off_x_q_v = f32x4_mul(raw_nx_v, scale_norm_v);
    let off_y_q_v = f32x4_mul(raw_ny_v, scale_norm_v);
    let packed = pack_offset_quad_u8x4(off_x_q_v, off_y_q_v, c128_v);
    store_symmetric_pre_reversed_quad_simd(
        top_row,
        bot_row,
        left_byte_off,
        right_byte_off,
        packed,
        base_bgra_v,
        CORNER_MASK_TL,
        CORNER_MASK_TR_REV,
        CORNER_MASK_BL,
        CORNER_MASK_BR_REV,
    );
    (packed, active_mask)
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn eval_interior_lane_4x4<const IS_SQUIRCLE: bool>(
    q_x_v: core::arch::wasm32::v128,
    q_x_sq_v: core::arch::wasm32::v128,
    q_x_cube_v: core::arch::wasm32::v128,
    q_x_4th_v: core::arch::wasm32::v128,
    q_x_6th_v: core::arch::wasm32::v128,
    q_y_v: core::arch::wasm32::v128,
    q_y_sq_v: core::arch::wasm32::v128,
    y_cube_v: core::arch::wasm32::v128,
    y_4th_v: core::arch::wasm32::v128,
    y_6th_v: core::arch::wasm32::v128,
    radius_v: core::arch::wasm32::v128,
    inv_bezel_v: core::arch::wasm32::v128,
    disp_table_ptr: *const f32,
    top_row: *mut u8,
    bot_row: *mut u8,
    left_byte_off: usize,
    right_byte_off: usize,
    base_bgra_v: core::arch::wasm32::v128,
    c128_v: core::arch::wasm32::v128,
) -> core::arch::wasm32::v128 {
    use core::arch::wasm32::*;
    let one = f32x4_splat(1.0);
    let (sd_v, raw_main_v, raw_cross_v, inv_norm_v) = if IS_SQUIRCLE {
        let norm_4th_v = f32x4_add(q_x_4th_v, y_4th_v);
        let norm_m2_v = f32x4_sqrt(norm_4th_v);
        let len_v = f32x4_sqrt(norm_m2_v);
        let grad_sq_v = f32x4_add(q_x_6th_v, y_6th_v);
        let inv_grad_v = f32x4_div(one, f32x4_sqrt(grad_sq_v));
        let sd_v = f32x4_mul(
            f32x4_sub(len_v, radius_v),
            f32x4_mul(f32x4_mul(norm_m2_v, len_v), inv_grad_v),
        );
        (sd_v, q_x_cube_v, y_cube_v, inv_grad_v)
    } else {
        let len_v = f32x4_sqrt(f32x4_add(q_x_sq_v, q_y_sq_v));
        let inv_len_v = f32x4_div(one, len_v);
        (f32x4_sub(len_v, radius_v), q_x_v, q_y_v, inv_len_v)
    };

    let disp_q_v = sample_disp_q_simd(f32x4_neg(sd_v), inv_bezel_v, disp_table_ptr);
    let scale_norm_v = f32x4_mul(disp_q_v, inv_norm_v);
    let off_x_q_v = f32x4_mul(raw_main_v, scale_norm_v);
    let off_y_q_v = f32x4_mul(raw_cross_v, scale_norm_v);
    let packed = pack_offset_quad_u8x4(off_x_q_v, off_y_q_v, c128_v);
    store_symmetric_pre_reversed_quad_simd(
        top_row,
        bot_row,
        left_byte_off,
        right_byte_off,
        packed,
        base_bgra_v,
        CORNER_MASK_TL,
        CORNER_MASK_TR_REV,
        CORNER_MASK_BL,
        CORNER_MASK_BR_REV,
    );
    packed
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(never)]
unsafe fn write_band_rim_tiles_4x4<const IS_SQUIRCLE: bool>(
    pixel_base: *mut u8,
    width: usize,
    height: usize,
    stride_bytes: usize,
    row_base: usize,
    col_start: usize,
    col_limit: usize,
    transpose_start: usize,
    start_r0: usize,
    end_r0: usize,
    start_r1: usize,
    end_r1: usize,
    start_r2: usize,
    end_r2: usize,
    start_r3: usize,
    end_r3: usize,
    radius: f32,
    bezel: f32,
    inv_bezel: f32,
    outer_pow_limit: f32,
    inner_pow_bound: f32,
    disp_table_ptr: *const f32,
    write_neutral: bool,
) -> usize {
    use core::arch::wasm32::*;
    let four_v = f32x4_splat(4.0);
    let c128_v = f32x4_splat(128.0);
    let step_x_v = f32x4(0.5, 1.5, 2.5, 3.5);
    let neutral_packed_v = u8x16_splat(128);
    let neutral_px_v = u32x4_splat(NEUTRAL_BGRA_PIXEL);
    let base_bgra_v = i32x4_splat(0xff00_0080_u32 as i32);
    let radius_v = f32x4_splat(radius);
    let bezel_v = f32x4_splat(bezel);
    let inv_bezel_v = f32x4_splat(inv_bezel);
    let outer_pow_v = f32x4_splat(outer_pow_limit);
    let inner_pow_v = f32x4_splat(inner_pow_bound);
    let zero_v = f32x4_splat(0.0);

    let arc_starts = [start_r0, start_r1, start_r2, start_r3];
    let arc_ends = [end_r0, end_r1, end_r2, end_r3];
    let mut q_y_rows = [zero_v; 4];
    let mut q_y_sq_rows = [zero_v; 4];
    let mut q_y_cube_rows = [zero_v; 4];
    let mut q_y_4th_rows = [zero_v; 4];
    let mut q_y_6th_rows = [zero_v; 4];
    let mut top_rows = [core::ptr::null_mut::<u8>(); 4];
    let mut bot_rows = [core::ptr::null_mut::<u8>(); 4];

    for lane in 0..4 {
        let qy = radius - (row_base as f32 + lane as f32 + 0.5);
        let qy_sq = qy * qy;
        q_y_rows[lane] = f32x4_splat(qy);
        q_y_sq_rows[lane] = f32x4_splat(qy_sq);
        if IS_SQUIRCLE {
            let qy_cube = qy * qy_sq;
            q_y_cube_rows[lane] = f32x4_splat(qy_cube);
            q_y_4th_rows[lane] = f32x4_splat(qy_sq * qy_sq);
            q_y_6th_rows[lane] = f32x4_splat(qy_cube * qy_cube);
        }
        top_rows[lane] = pixel_base.add((row_base + lane) * stride_bytes);
        bot_rows[lane] = pixel_base.add((height - 1 - (row_base + lane)) * stride_bytes);
    }

    let trans_left_off = row_base * 4;
    let trans_right_off = (width - 4 - row_base) * 4;

    let mut col_idx = col_start;
    let mut q_x_v = f32x4_sub(radius_v, f32x4_add(f32x4_splat(col_start as f32), step_x_v));

    while col_idx + 4 <= col_limit {
        let q_x_sq_v = f32x4_mul(q_x_v, q_x_v);
        let (q_x_cube_v, q_x_4th_v, q_x_6th_v) = if IS_SQUIRCLE {
            let cube = f32x4_mul(q_x_v, q_x_sq_v);
            (cube, f32x4_mul(q_x_sq_v, q_x_sq_v), f32x4_mul(cube, cube))
        } else {
            (zero_v, zero_v, zero_v)
        };
        let left_byte_off = col_idx * 4;
        let right_byte_off = (width - 4 - col_idx) * 4;

        let mut packed_rows = [neutral_packed_v; 4];
        let mut any_mask = 0u8;
        for lane in 0..4 {
            let (packed, mask) = eval_band_lane_4x4::<IS_SQUIRCLE>(
                col_idx,
                arc_starts[lane],
                arc_ends[lane],
                q_x_v,
                q_x_sq_v,
                q_x_cube_v,
                q_x_4th_v,
                q_x_6th_v,
                q_y_rows[lane],
                q_y_sq_rows[lane],
                q_y_cube_rows[lane],
                q_y_4th_rows[lane],
                q_y_6th_rows[lane],
                radius_v,
                bezel_v,
                inv_bezel_v,
                outer_pow_v,
                inner_pow_v,
                disp_table_ptr,
                top_rows[lane],
                bot_rows[lane],
                left_byte_off,
                right_byte_off,
                neutral_packed_v,
                neutral_px_v,
                base_bgra_v,
                c128_v,
                write_neutral,
            );
            packed_rows[lane] = packed;
            any_mask |= mask;
        }

        if col_idx >= transpose_start && any_mask != 0 {
            let (pt0, pt1, pt2, pt3) = transpose_4x4_u32_simd(
                packed_rows[0],
                packed_rows[1],
                packed_rows[2],
                packed_rows[3],
            );
            let pts = [pt0, pt1, pt2, pt3];
            let t_top_base = pixel_base.add(col_idx * stride_bytes);
            let t_bot_base = pixel_base.add((height - 1 - col_idx) * stride_bytes);
            for lane in 0..4 {
                let pt = pts[lane];
                if write_neutral || v128_any_true(v128_xor(pt, neutral_packed_v)) {
                    let t_top = t_top_base.add(lane * stride_bytes);
                    let t_bot = t_bot_base.sub(lane * stride_bytes);
                    store_symmetric_pre_reversed_quad_simd(
                        t_top,
                        t_bot,
                        trans_left_off,
                        trans_right_off,
                        pt,
                        base_bgra_v,
                        TRANSPOSE_MASK_TL,
                        TRANSPOSE_MASK_TR_REV,
                        TRANSPOSE_MASK_BL,
                        TRANSPOSE_MASK_BR_REV,
                    );
                }
            }
        }

        q_x_v = f32x4_sub(q_x_v, four_v);
        col_idx += 4;
    }

    col_idx
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(never)]
unsafe fn write_symmetric_corner_trailing_rows<const IS_SQUIRCLE: bool>(
    pixel_base: *mut u8,
    width: usize,
    height: usize,
    row_start: usize,
    corner_rows: usize,
    straight_start: usize,
    half_w: f32,
    half_h: f32,
    radius: f32,
    bezel: f32,
    inv_bezel: f32,
    outer_r_limit: f32,
    inner_r_limit: f32,
    has_inner_arc: bool,
    disp_q_table: &DispQTable,
    outer_floor_init: usize,
    inner_floor_init: usize,
) {
    use core::arch::wasm32::*;
    if row_start >= corner_rows {
        return;
    }

    let mut sweep = MonotonicArcSweep {
        radius,
        outer_radius_limit: outer_r_limit,
        inner_radius_limit: inner_r_limit,
        has_inner_arc,
        is_squircle: IS_SQUIRCLE,
        limit_end: straight_start,
        outer_floor: outer_floor_init,
        inner_floor: inner_floor_init,
    };

    let four_v = f32x4_splat(4.0);
    let c128_v = f32x4_splat(128.0);
    let step_x_v = f32x4(0.5, 1.5, 2.5, 3.5);
    let base_bgra_v = i32x4_splat(0xff00_0080_u32 as i32);
    let radius_v = f32x4_splat(radius);
    let bezel_v = f32x4_splat(bezel);
    let inv_bezel_v = f32x4_splat(inv_bezel);
    let (outer_pow_limit, inner_pow_bound) = sweep.simd_pow_bounds();
    let outer_pow_v = f32x4_splat(outer_pow_limit);
    let inner_pow_v = f32x4_splat(inner_pow_bound);
    let disp_table_ptr = disp_q_table.as_ptr();
    let stride_bytes = width * 4;
    let half_w_cols = width / 2;

    for row_idx in row_start..corner_rows {
        let pixel_y = row_idx as f32 + 0.5 - half_h;
        let coord_y = pixel_y.abs() - half_h + radius;
        let (arc_start, arc_end) = sweep.step(coord_y);
        let top_row = pixel_base.add(row_idx * stride_bytes);
        let bottom_row = pixel_base.add((height - 1 - row_idx) * stride_bytes);
        let sign_y = if pixel_y < 0.0 { -1.0 } else { 0.0 };
        let mut col_idx = arc_start;
        if sign_y < 0.0 && coord_y > 1e-5 {
            let simd_end = arc_end.min(half_w_cols);
            if col_idx + 4 <= simd_end {
                let q_y_v = f32x4_splat(coord_y);
                let q_y_sq_v = f32x4_mul(q_y_v, q_y_v);
                let mut q_x_v = f32x4_sub(
                    radius_v,
                    f32x4_add(f32x4_splat(col_idx as f32), step_x_v),
                );
                while col_idx + 4 <= simd_end {
                    let q_x_sq_v = f32x4_mul(q_x_v, q_x_v);
                    let (disp_q_v, raw_nx_v, raw_ny_v, inv_norm_v, active_mask) =
                        eval_corner_core_simd::<IS_SQUIRCLE>(
                            q_x_v, q_x_sq_v, q_y_v, q_y_sq_v, radius_v, bezel_v, inv_bezel_v,
                            outer_pow_v, inner_pow_v, disp_table_ptr,
                        );
                    if active_mask != 0 {
                        let scale_norm_v = f32x4_mul(disp_q_v, inv_norm_v);
                        let off_x_q_v = f32x4_mul(raw_nx_v, scale_norm_v);
                        let off_y_q_v = f32x4_mul(raw_ny_v, scale_norm_v);
                        store_symmetric_quad_direct_simd(
                            top_row, bottom_row, col_idx * 4, (width - 4 - col_idx) * 4,
                            off_x_q_v, off_y_q_v, base_bgra_v, c128_v,
                        );
                    }
                    q_x_v = f32x4_sub(q_x_v, four_v);
                    col_idx += 4;
                }
            }
        }

        if col_idx < arc_end {
            write_symmetric_corner_scalar_span(
                pixel_base, width, height, row_idx, col_idx, arc_end, 0,
                coord_y, half_w, sign_y, radius, bezel, inv_bezel, disp_q_table, IS_SQUIRCLE,
                false,
            );
        }
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(never)]
unsafe fn write_symmetric_corner_region_4x4<const IS_SQUIRCLE: bool>(
    pixel_base: *mut u8,
    width: usize,
    height: usize,
    corner_rows: usize,
    straight_start: usize,
    write_corner_neutral: bool,
    half_w: f32,
    half_h: f32,
    radius: f32,
    bezel: f32,
    inv_bezel: f32,
    outer_r_limit: f32,
    inner_r_limit: f32,
    has_inner_arc: bool,
    disp_q_table: &DispQTable,
) {
    use core::arch::wasm32::*;

    let mut sweep = MonotonicArcSweep::new(
        radius,
        outer_r_limit,
        inner_r_limit,
        has_inner_arc,
        IS_SQUIRCLE,
        straight_start,
    );

    let four_v = f32x4_splat(4.0);
    let c128_v = f32x4_splat(128.0);
    let step_x_v = f32x4(0.5, 1.5, 2.5, 3.5);
    let base_bgra_v = i32x4_splat(0xff00_0080_u32 as i32);
    let radius_v = f32x4_splat(radius);
    let inv_bezel_v = f32x4_splat(inv_bezel);
    let (outer_pow_limit, inner_pow_bound) = sweep.simd_pow_bounds();
    let disp_table_ptr = disp_q_table.as_ptr();
    let stride_bytes = width * 4;
    let half_w_cols = width / 2;

    let corner_diag = corner_rows.min(straight_start);
    let mut tile_limit = (corner_diag & !3).min(half_w_cols).min(height / 2);
    while tile_limit >= 4 && (radius - (tile_limit as f32 - 0.5)) <= 1e-5 {
        tile_limit -= 4;
    }

    let can_split_interior = bezel >= 2.0 && tile_limit >= 12;
    let safe_outer_pow = if can_split_interior {
        MonotonicArcSweep::pow_norm((radius - 1.0).max(0.0), IS_SQUIRCLE)
    } else {
        -1.0
    };
    let safe_inner_r = if can_split_interior {
        let margin_r = if IS_SQUIRCLE {
            radius - bezel * (1.0 / 1.42) + 0.05
        } else {
            radius - bezel + 0.25
        };
        margin_r.max(0.0)
    } else {
        0.0
    };
    let safe_inner_pow = if safe_inner_r > 0.0 {
        MonotonicArcSweep::pow_norm(safe_inner_r, IS_SQUIRCLE)
    } else {
        -1.0
    };
    let mut safe_outer_col = tile_limit;
    let mut safe_inner_col = tile_limit;

    let mut row_base = 0usize;
    while row_base < tile_limit {
        let (start_r0, end_r0) = step_band_sweep_row(row_base, half_h, radius, &mut sweep);
        let (start_r1, end_r1) = step_band_sweep_row(row_base + 1, half_h, radius, &mut sweep);
        let (start_r2, end_r2) = step_band_sweep_row(row_base + 2, half_h, radius, &mut sweep);
        let (start_r3, end_r3) = step_band_sweep_row(row_base + 3, half_h, radius, &mut sweep);

        let transpose_start = row_base + 4;
        if can_split_interior {
            let q_y_outer = radius - (row_base as f32 + 0.5);
            let q_y_outer_pow = MonotonicArcSweep::pow_norm(q_y_outer.max(0.0), IS_SQUIRCLE);
            if safe_outer_pow > q_y_outer_pow {
                let rem_outer = safe_outer_pow - q_y_outer_pow;
                while safe_outer_col > transpose_start {
                    let candidate_q = radius - ((safe_outer_col - 1) as f32 + 0.5);
                    if candidate_q >= 0.0
                        && MonotonicArcSweep::pow_norm(candidate_q, IS_SQUIRCLE) <= rem_outer
                    {
                        safe_outer_col -= 1;
                    } else {
                        break;
                    }
                }
            } else {
                safe_outer_col = tile_limit;
            }

            if safe_inner_pow > 0.0 {
                let q_y_inner = radius - ((row_base + 3) as f32 + 0.5);
                let q_y_inner_pow = MonotonicArcSweep::pow_norm(q_y_inner.max(0.0), IS_SQUIRCLE);
                if safe_inner_pow > q_y_inner_pow {
                    let rem_inner = safe_inner_pow - q_y_inner_pow;
                    while safe_inner_col > 0 {
                        let candidate_q = radius - ((safe_inner_col - 1) as f32 + 0.5);
                        if candidate_q <= 0.0
                            || MonotonicArcSweep::pow_norm(candidate_q, IS_SQUIRCLE) <= rem_inner
                        {
                            safe_inner_col -= 1;
                        } else {
                            break;
                        }
                    }
                }
            }
        }

        let min_start = start_r0.min(start_r1).min(start_r2).min(start_r3);
        let max_end = end_r0.max(end_r1).max(end_r2).max(end_r3);
        let has_diag_tile = min_start < transpose_start && max_end > row_base;
        let off_start = min_start.max(transpose_start);
        let off_end = max_end.min(tile_limit);
        let has_off_tiles = off_start < off_end;
        let loop_col_start = if has_diag_tile { row_base } else { off_start };
        let loop_col_end = if has_off_tiles {
            off_end
        } else if has_diag_tile {
            transpose_start
        } else {
            loop_col_start
        };

        let tail_col = if loop_col_start + 4 <= loop_col_end {
            let safe_col_start = if can_split_interior {
                let candidate = safe_outer_col.max(transpose_start).max(loop_col_start);
                let rem4 = (candidate - loop_col_start) & 3;
                if rem4 == 0 { candidate } else { candidate + (4 - rem4) }
            } else {
                loop_col_end
            };
            let safe_col_limit = loop_col_end.min(safe_inner_col);

            if safe_col_start + 4 <= safe_col_limit {
                if loop_col_start + 4 <= safe_col_start {
                    write_band_rim_tiles_4x4::<IS_SQUIRCLE>(
                        pixel_base, width, height, stride_bytes, row_base, loop_col_start,
                        safe_col_start, transpose_start, start_r0, end_r0, start_r1, end_r1,
                        start_r2, end_r2, start_r3, end_r3, radius, bezel, inv_bezel,
                        outer_pow_limit, inner_pow_bound, disp_table_ptr, write_corner_neutral,
                    );
                }

                let zero_v = f32x4_splat(0.0);
                let mut q_y_rows = [zero_v; 4];
                let mut q_y_sq_rows = [zero_v; 4];
                let mut q_y_cube_rows = [zero_v; 4];
                let mut q_y_4th_rows = [zero_v; 4];
                let mut q_y_6th_rows = [zero_v; 4];
                let mut top_rows = [core::ptr::null_mut::<u8>(); 4];
                let mut bot_rows = [core::ptr::null_mut::<u8>(); 4];
                for lane in 0..4 {
                    let qy = radius - (row_base as f32 + lane as f32 + 0.5);
                    let qy_sq = qy * qy;
                    q_y_rows[lane] = f32x4_splat(qy);
                    q_y_sq_rows[lane] = f32x4_splat(qy_sq);
                    if IS_SQUIRCLE {
                        let qy_cube = qy * qy_sq;
                        q_y_cube_rows[lane] = f32x4_splat(qy_cube);
                        q_y_4th_rows[lane] = f32x4_splat(qy_sq * qy_sq);
                        q_y_6th_rows[lane] = f32x4_splat(qy_cube * qy_cube);
                    }
                    top_rows[lane] = pixel_base.add((row_base + lane) * stride_bytes);
                    bot_rows[lane] = pixel_base.add((height - 1 - (row_base + lane)) * stride_bytes);
                }
                let trans_left_off = row_base * 4;
                let trans_right_off = (width - 4 - row_base) * 4;

                let mut col_idx = safe_col_start;
                let mut q_x_v = f32x4_sub(
                    radius_v,
                    f32x4_add(f32x4_splat(col_idx as f32), step_x_v),
                );
                while col_idx + 4 <= safe_col_limit {
                    let q_x_sq_v = f32x4_mul(q_x_v, q_x_v);
                    let (q_x_cube_v, q_x_4th_v, q_x_6th_v) = if IS_SQUIRCLE {
                        let cube = f32x4_mul(q_x_v, q_x_sq_v);
                        (cube, f32x4_mul(q_x_sq_v, q_x_sq_v), f32x4_mul(cube, cube))
                    } else {
                        (zero_v, zero_v, zero_v)
                    };
                    let left_byte_off = col_idx * 4;
                    let right_byte_off = (width - 4 - col_idx) * 4;

                    let mut packed_rows = [zero_v; 4];
                    for lane in 0..4 {
                        packed_rows[lane] = eval_interior_lane_4x4::<IS_SQUIRCLE>(
                            q_x_v,
                            q_x_sq_v,
                            q_x_cube_v,
                            q_x_4th_v,
                            q_x_6th_v,
                            q_y_rows[lane],
                            q_y_sq_rows[lane],
                            q_y_cube_rows[lane],
                            q_y_4th_rows[lane],
                            q_y_6th_rows[lane],
                            radius_v,
                            inv_bezel_v,
                            disp_table_ptr,
                            top_rows[lane],
                            bot_rows[lane],
                            left_byte_off,
                            right_byte_off,
                            base_bgra_v,
                            c128_v,
                        );
                    }

                    let (pt0, pt1, pt2, pt3) = transpose_4x4_u32_simd(
                        packed_rows[0],
                        packed_rows[1],
                        packed_rows[2],
                        packed_rows[3],
                    );
                    let pts = [pt0, pt1, pt2, pt3];
                    let t_top_base = pixel_base.add(col_idx * stride_bytes);
                    let t_bot_base = pixel_base.add((height - 1 - col_idx) * stride_bytes);
                    for lane in 0..4 {
                        store_symmetric_pre_reversed_quad_simd(
                            t_top_base.add(lane * stride_bytes),
                            t_bot_base.sub(lane * stride_bytes),
                            trans_left_off,
                            trans_right_off,
                            pts[lane],
                            base_bgra_v,
                            TRANSPOSE_MASK_TL,
                            TRANSPOSE_MASK_TR_REV,
                            TRANSPOSE_MASK_BL,
                            TRANSPOSE_MASK_BR_REV,
                        );
                    }

                    q_x_v = f32x4_sub(q_x_v, four_v);
                    col_idx += 4;
                }

                if col_idx + 4 <= loop_col_end {
                    write_band_rim_tiles_4x4::<IS_SQUIRCLE>(
                        pixel_base, width, height, stride_bytes, row_base, col_idx,
                        loop_col_end, transpose_start, start_r0, end_r0, start_r1, end_r1,
                        start_r2, end_r2, start_r3, end_r3, radius, bezel, inv_bezel,
                        outer_pow_limit, inner_pow_bound, disp_table_ptr, write_corner_neutral,
                    )
                } else {
                    col_idx
                }
            } else {
                write_band_rim_tiles_4x4::<IS_SQUIRCLE>(
                    pixel_base, width, height, stride_bytes, row_base, loop_col_start,
                    loop_col_end, transpose_start, start_r0, end_r0, start_r1, end_r1,
                    start_r2, end_r2, start_r3, end_r3, radius, bezel, inv_bezel,
                    outer_pow_limit, inner_pow_bound, disp_table_ptr, write_corner_neutral,
                )
            }
        } else {
            off_start
        };

        let scalar_floor = tail_col.max(transpose_start);
        finish_band_corner_scalar_tail(
            pixel_base, width, height, row_base, scalar_floor, start_r0, end_r0, tile_limit,
            half_w, half_h, radius, bezel, inv_bezel, disp_q_table, IS_SQUIRCLE, write_corner_neutral,
        );
        finish_band_corner_scalar_tail(
            pixel_base, width, height, row_base + 1, scalar_floor, start_r1, end_r1, tile_limit,
            half_w, half_h, radius, bezel, inv_bezel, disp_q_table, IS_SQUIRCLE, write_corner_neutral,
        );
        finish_band_corner_scalar_tail(
            pixel_base, width, height, row_base + 2, scalar_floor, start_r2, end_r2, tile_limit,
            half_w, half_h, radius, bezel, inv_bezel, disp_q_table, IS_SQUIRCLE, write_corner_neutral,
        );
        finish_band_corner_scalar_tail(
            pixel_base, width, height, row_base + 3, scalar_floor, start_r3, end_r3, tile_limit,
            half_w, half_h, radius, bezel, inv_bezel, disp_q_table, IS_SQUIRCLE, write_corner_neutral,
        );

        row_base += 4;
    }

    if tile_limit < corner_rows {
        write_symmetric_corner_trailing_rows::<IS_SQUIRCLE>(
            pixel_base, width, height, tile_limit, corner_rows, straight_start,
            half_w, half_h, radius, bezel, inv_bezel, outer_r_limit, inner_r_limit,
            has_inner_arc, disp_q_table, sweep.outer_floor, sweep.inner_floor,
        );
    }
}

#[inline(never)]
fn eval_distance_pixel_q(
    q_x: f32,
    q_y: f32,
    sign_x: f32,
    sign_y: f32,
    radius: f32,
    scaled_bezel: f32,
    inv_bezel: f32,
    disp_q_table: &DispQTable,
    scale_mul: f32,
    is_squircle: bool,
) -> (f32, f32) {
    let q_plus_x = q_x.max(0.0);
    let q_plus_y = q_y.max(0.0);
    let (signed_dist, out_len, raw_norm_x, raw_norm_y) = if is_squircle
        && q_plus_x > 0.0
        && q_plus_y > 0.0
    {
        let x_major = q_plus_x >= q_plus_y;
        let (major, minor) = if x_major {
            (q_plus_x, q_plus_y)
        } else {
            (q_plus_y, q_plus_x)
        };
        let ratio = minor / major;
        let ratio_sq = ratio * ratio;
        let ratio_cube = ratio * ratio_sq;
        let ratio_q4 = ratio_sq * ratio_sq;
        let norm2 = sqrt_f32(1.0 + ratio_q4);
        let norm4 = sqrt_f32(norm2);
        let norm3 = norm2 * norm4;
        let inv_grad = 1.0 / sqrt_f32(1.0 + ratio_cube * ratio_cube);
        let len = major * norm4;
        let sd_val = (len - radius) * (norm3 * inv_grad);
        let minor_norm = ratio_cube * inv_grad;
        if x_major {
            (sd_val, len, inv_grad, minor_norm)
        } else {
            (sd_val, len, minor_norm, inv_grad)
        }
    } else {
        let len = sqrt_f32(q_plus_x * q_plus_x + q_plus_y * q_plus_y);
        let sd_val = len + q_x.max(q_y).min(0.0) - radius;
        let inv_len = if len > 1e-5 { 1.0 / len } else { 0.0 };
        (sd_val, len, q_plus_x * inv_len, q_plus_y * inv_len)
    };

    let depth = -signed_dist;
    if signed_dist >= HALF_TEXEL_DIAGONAL || depth >= scaled_bezel {
        return (0.0, 0.0);
    }
    let edge_cov = if signed_dist > -HALF_TEXEL_DIAGONAL {
        if out_len > 1e-5 {
            curved_edge_coverage(signed_dist, raw_norm_x, raw_norm_y)
        } else {
            clamp_f32(0.5 - signed_dist, 0.0, 1.0)
        }
    } else {
        1.0
    };
    let sample_depth = if depth > 0.0 { depth } else { 0.0 };
    let disp_q = sample_disp_q_table(disp_q_table, sample_depth * inv_bezel) * scale_mul * edge_cov;
    let (norm_x, norm_y) = if out_len > 1e-5 {
        (-sign_x * raw_norm_x, -sign_y * raw_norm_y)
    } else if q_x > q_y {
        (-sign_x, 0.0)
    } else {
        (0.0, -sign_y)
    };
    (norm_x * disp_q, norm_y * disp_q)
}

#[inline(always)]
fn column_q(col_idx: usize, half_width: f32, radius: f32) -> f32 {
    let abs_x = (col_idx as f32 + 0.5 - half_width).abs();
    abs_x - half_width + radius
}

#[inline]
fn first_column_at_most(width: usize, half_width: f32, radius: f32, target_q: f32) -> usize {
    let limit = (width + 1) / 2;
    let mut col_idx = ((radius - target_q - 0.5).max(0.0) as usize).min(limit);
    while col_idx > 0 && column_q(col_idx - 1, half_width, radius) <= target_q {
        col_idx -= 1;
    }
    while col_idx < limit && column_q(col_idx, half_width, radius) > target_q {
        col_idx += 1;
    }
    col_idx
}

struct MonotonicArcSweep {
    radius: f32,
    outer_radius_limit: f32,
    inner_radius_limit: f32,
    has_inner_arc: bool,
    is_squircle: bool,
    limit_end: usize,
    outer_floor: usize,
    inner_floor: usize,
}

impl MonotonicArcSweep {
    #[inline(always)]
    fn new(
        radius: f32,
        outer_radius_limit: f32,
        inner_radius_limit: f32,
        has_inner_arc: bool,
        is_squircle: bool,
        limit_end: usize,
    ) -> Self {
        let clamped_radius = radius.max(0.0) as usize;
        Self {
            radius,
            outer_radius_limit,
            inner_radius_limit,
            has_inner_arc,
            is_squircle,
            limit_end,
            outer_floor: clamped_radius.min(limit_end.saturating_add(1)),
            inner_floor: clamped_radius.min(limit_end),
        }
    }

    #[inline(always)]
    fn pow_norm(coord: f32, is_squircle: bool) -> f32 {
        let coord_sq = coord * coord;
        if is_squircle {
            coord_sq * coord_sq
        } else {
            coord_sq
        }
    }

    #[inline(always)]
    fn step(&mut self, q_fixed: f32) -> (usize, usize) {
        let q_pow = Self::pow_norm(q_fixed.max(0.0), self.is_squircle);
        if self.outer_radius_limit > q_pow {
            let remaining_outer = self.outer_radius_limit - q_pow;
            while self.outer_floor > 0 {
                let offset = self.radius - self.outer_floor as f32;
                if offset <= 0.0 || Self::pow_norm(offset, self.is_squircle) < remaining_outer {
                    self.outer_floor -= 1;
                } else {
                    break;
                }
            }
        }
        if self.has_inner_arc && self.inner_radius_limit > q_pow {
            let remaining_inner = self.inner_radius_limit - q_pow;
            while self.inner_floor > 0 {
                let offset = self.radius - self.inner_floor as f32;
                if offset <= 0.0 || Self::pow_norm(offset, self.is_squircle) < remaining_inner {
                    self.inner_floor -= 1;
                } else {
                    break;
                }
            }
        }
        let arc_start = self.outer_floor.saturating_sub(1);
        let arc_end = (self.inner_floor + 2).min(self.limit_end);
        (arc_start.min(arc_end), arc_end)
    }

    #[inline(always)]
    fn simd_pow_bounds(&self) -> (f32, f32) {
        (
            self.outer_radius_limit,
            if self.has_inner_arc {
                self.inner_radius_limit
            } else {
                -1.0
            },
        )
    }
}

#[cfg(test)]
#[inline(always)]
fn corner_arc_bounds(
    q_fixed: f32,
    radius: f32,
    outer_radius_limit: f32,
    inner_radius_limit: f32,
    has_inner_arc: bool,
    is_squircle: bool,
    limit_end: usize,
) -> (usize, usize) {
    let q_sq = q_fixed * q_fixed;
    if is_squircle {
        let q_4 = q_sq * q_sq;
        let outer_offset = if outer_radius_limit > q_4 {
            sqrt_f32(sqrt_f32(outer_radius_limit - q_4))
        } else {
            0.0
        };
        let start = ((radius - outer_offset).max(0.0) as usize).saturating_sub(1);
        let inner_offset = if has_inner_arc && inner_radius_limit > q_4 {
            sqrt_f32(sqrt_f32(inner_radius_limit - q_4))
        } else {
            0.0
        };
        let end = ((radius - inner_offset).max(0.0) as usize + 2).min(limit_end);
        (start.min(end), end)
    } else {
        let outer_offset = if outer_radius_limit > q_sq {
            sqrt_f32(outer_radius_limit - q_sq)
        } else {
            0.0
        };
        let start = ((radius - outer_offset).max(0.0) as usize).saturating_sub(1);
        let inner_offset = if has_inner_arc && inner_radius_limit > q_sq {
            sqrt_f32(inner_radius_limit - q_sq)
        } else {
            0.0
        };
        let end = ((radius - inner_offset).max(0.0) as usize + 2).min(limit_end);
        (start.min(end), end)
    }
}

#[inline(always)]
fn compute_arc_limits(radius: f32, bezel: f32, is_squircle: bool) -> (f32, f32, bool) {
    let inner_r = (radius - bezel).max(0.0);
    let has_inner_arc = inner_r > 0.0;
    let outer_r = radius + HALF_TEXEL_DIAGONAL;
    if is_squircle {
        let outer_sq = outer_r * outer_r;
        let inner_sq = inner_r * inner_r;
        (outer_sq * outer_sq, inner_sq * inner_sq, has_inner_arc)
    } else {
        (outer_r * outer_r, inner_r * inner_r, has_inner_arc)
    }
}

unsafe fn write_straight_x_span(
    pixel_base: *mut u8,
    target_w: usize,
    scaled_bezel: f32,
    disp_q_table: &DispQTable,
    col_limit: usize,
    fill_neutral_mid: bool,
) {
    let half_w = target_w as f32 * 0.5;
    let inv_bezel = 1.0 / scaled_bezel.max(1e-4);
    let mut col_idx = 0usize;

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::*;
        let simd_end = ceil_half_offset(scaled_bezel).min(col_limit).min(target_w / 2);
        if simd_end >= 4 {
            let four_v = f32x4_splat(4.0);
            let inv_bezel_v = f32x4_splat(inv_bezel);
            let base_bgra_v = i32x4_splat(0xff00_8080_u32 as i32);
            let disp_table_ptr = disp_q_table.as_ptr();
            let mut depth_v = f32x4(0.5, 1.5, 2.5, 3.5);

            while col_idx + 4 <= simd_end {
                let disp_q_v = sample_disp_q_simd(depth_v, inv_bezel_v, disp_table_ptr);
                let (left_bgra, right_bgra) =
                    pack_bgra_pair_from_signed_offset(disp_q_v, 16, base_bgra_v);
                store_horizontal_mirror_simd(pixel_base, target_w, col_idx, left_bgra, right_bgra);
                depth_v = f32x4_add(depth_v, four_v);
                col_idx += 4;
            }
        }
    }

    while col_idx < col_limit {
        let pixel_x = col_idx as f32 + 0.5;
        if pixel_x >= scaled_bezel {
            break;
        }
        let disp_q = sample_disp_q_table(disp_q_table, pixel_x * inv_bezel);
        let sign = if pixel_x < half_w {
            1.0
        } else if pixel_x > half_w {
            -1.0
        } else {
            0.0
        };
        write_reflected_pixel_q(pixel_base, target_w, col_idx, sign * disp_q, 0.0);
        col_idx += 1;
    }

    if fill_neutral_mid && col_idx < target_w - col_idx {
        fill_pixels(
            pixel_base.add(col_idx * 4),
            target_w - 2 * col_idx,
            NEUTRAL_BGRA_PIXEL,
        );
    }
}

#[inline]
unsafe fn write_symmetric_corner_scalar_span(
    pixel_base: *mut u8,
    width: usize,
    height: usize,
    row_idx: usize,
    start_col: usize,
    end_col: usize,
    d4_transpose_limit: usize,
    coord_y: f32,
    half_width: f32,
    sign_y: f32,
    radius: f32,
    bezel: f32,
    inv_bezel: f32,
    disp_q_table: &DispQTable,
    is_squircle: bool,
    write_neutral: bool,
) {
    let stride_bytes = width * 4;
    let top_row = pixel_base.add(row_idx * stride_bytes);
    let reflected_row_idx = height - 1 - row_idx;
    let bottom_row = pixel_base.add(reflected_row_idx * stride_bytes);

    for col_idx in start_col..end_col {
        let pixel_x = col_idx as f32 + 0.5 - half_width;
        let sign_x = if pixel_x < 0.0 { -1.0 } else { 0.0 };
        let (off_x_q, off_y_q) = eval_distance_pixel_q(
            column_q(col_idx, half_width, radius),
            coord_y,
            sign_x,
            sign_y,
            radius,
            bezel,
            inv_bezel,
            disp_q_table,
            1.0,
            is_squircle,
        );
        if write_neutral || off_x_q != 0.0 || off_y_q != 0.0 {
            write_reflected_pixel_q(top_row, width, col_idx, off_x_q, off_y_q);
            if bottom_row != top_row {
                write_reflected_pixel_q(bottom_row, width, col_idx, off_x_q, -off_y_q);
            }
            if col_idx > row_idx && col_idx < d4_transpose_limit {
                let trans_top = pixel_base.add(col_idx * stride_bytes);
                let trans_bot = pixel_base.add((height - 1 - col_idx) * stride_bytes);
                write_reflected_pixel_q(trans_top, width, row_idx, off_y_q, off_x_q);
                write_reflected_pixel_q(trans_bot, width, row_idx, off_y_q, -off_x_q);
            }
        }
    }
}

#[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
#[inline(always)]
unsafe fn write_symmetric_corner_full_row(
    pixel_base: *mut u8,
    width: usize,
    height: usize,
    row_idx: usize,
    straight_start: usize,
    corner_diag: usize,
    has_middle_straight: bool,
    half_w: f32,
    half_h: f32,
    radius: f32,
    bezel: f32,
    inv_bezel: f32,
    disp_q_table: &DispQTable,
    sweep: &mut MonotonicArcSweep,
    prefilled_neutral: bool,
) {
    let stride_bytes = width * 4;
    let pixel_y = row_idx as f32 + 0.5 - half_h;
    let coord_y = pixel_y.abs() - half_h + radius;
    let top_row = pixel_base.add(row_idx * stride_bytes);
    let bottom_row = pixel_base.add((height - 1 - row_idx) * stride_bytes);
    let (arc_start, arc_end) = sweep.step(coord_y);
    if !prefilled_neutral && arc_start > 0 {
        fill_pixels(top_row, arc_start, NEUTRAL_BGRA_PIXEL);
        fill_pixels(
            top_row.add((width - arc_start) * 4),
            arc_start,
            NEUTRAL_BGRA_PIXEL,
        );
        if bottom_row != top_row {
            fill_pixels(bottom_row, arc_start, NEUTRAL_BGRA_PIXEL);
            fill_pixels(
                bottom_row.add((width - arc_start) * 4),
                arc_start,
                NEUTRAL_BGRA_PIXEL,
            );
        }
    }
    if has_middle_straight {
        fill_symmetric_corner_straight_wall(
            top_row,
            bottom_row,
            width,
            straight_start,
            pixel_y,
            coord_y,
            radius,
            bezel,
            inv_bezel,
            disp_q_table,
            !prefilled_neutral,
        );
    }
    let sign_y = if pixel_y < 0.0 { -1.0 } else { 0.0 };
    let d4_transpose_limit = if sign_y < 0.0 && row_idx < corner_diag {
        corner_diag
    } else {
        0
    };
    let octant_start = if d4_transpose_limit > 0 {
        arc_start.max(row_idx)
    } else {
        arc_start
    };
    if octant_start < arc_end {
        write_symmetric_corner_scalar_span(
            pixel_base,
            width,
            height,
            row_idx,
            octant_start,
            arc_end,
            d4_transpose_limit,
            coord_y,
            half_w,
            sign_y,
            radius,
            bezel,
            inv_bezel,
            disp_q_table,
            sweep.is_squircle,
            !prefilled_neutral,
        );
    }
}

#[inline(never)]
unsafe fn fill_symmetric_corner_straight_wall(
    top_row: *mut u8,
    bottom_row: *mut u8,
    width: usize,
    straight_start: usize,
    pixel_y: f32,
    coord_y: f32,
    radius: f32,
    bezel: f32,
    inv_bezel: f32,
    disp_q_table: &DispQTable,
    write_neutral: bool,
) {
    let depth = radius - coord_y;
    let mid_count = width - 2 * straight_start;
    if pixel_y < 0.0 && depth < bezel && depth > -0.5 {
        let (top_px, bot_px) =
            eval_straight_wall_y_pixels(pixel_y, depth, bezel, inv_bezel, disp_q_table);
        fill_pixels(top_row.add(straight_start * 4), mid_count, top_px);
        if bottom_row != top_row {
            fill_pixels(bottom_row.add(straight_start * 4), mid_count, bot_px);
        }
    } else if write_neutral {
        fill_pixels(top_row.add(straight_start * 4), mid_count, NEUTRAL_BGRA_PIXEL);
        if bottom_row != top_row {
            fill_pixels(bottom_row.add(straight_start * 4), mid_count, NEUTRAL_BGRA_PIXEL);
        }
    }
}

#[inline(always)]
fn eval_straight_wall_y_pixels(
    pixel_y: f32,
    depth: f32,
    bezel: f32,
    inv_bezel: f32,
    disp_q_table: &DispQTable,
) -> (u32, u32) {
    if pixel_y < 0.0 && depth < bezel && depth > -0.5 {
        let edge_cov = clamp_f32(0.5 + depth, 0.0, 1.0);
        let offset_y_q = sample_disp_q_table(disp_q_table, depth.max(0.0) * inv_bezel) * edge_cov;
        (pack_bgra_u32(0.0, offset_y_q), pack_bgra_u32(0.0, -offset_y_q))
    } else {
        (NEUTRAL_BGRA_PIXEL, NEUTRAL_BGRA_PIXEL)
    }
}

#[inline(never)]
unsafe fn copy_symmetric_edge_caps(
    pixel_base: *mut u8,
    template_row: *const u8,
    template_row_idx: usize,
    row_start: usize,
    row_end: usize,
    stride_bytes: usize,
    width: usize,
    edge_limit: usize,
) {
    let right_edge_off = (width - edge_limit) * 4;
    let src_right = template_row.add(right_edge_off);
    for fill_row in row_start..row_end {
        if fill_row == template_row_idx {
            continue;
        }
        let dst_row = pixel_base.add(fill_row * stride_bytes);
        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        if edge_limit >= 4 {
            use core::arch::wasm32::*;
            let mut dst_l = dst_row;
            let mut src_l = template_row;
            let mut dst_r = dst_row.add(right_edge_off);
            let mut src_r = src_right;
            let mut rem = edge_limit;
            while rem >= 4 {
                v128_store(dst_l as *mut v128, v128_load(src_l as *const v128));
                v128_store(dst_r as *mut v128, v128_load(src_r as *const v128));
                src_l = src_l.add(16);
                dst_l = dst_l.add(16);
                src_r = src_r.add(16);
                dst_r = dst_r.add(16);
                rem -= 4;
            }
            if rem > 0 {
                let tail_off = (edge_limit - 4) * 4;
                v128_store(
                    dst_row.add(tail_off) as *mut v128,
                    v128_load(template_row.add(tail_off) as *const v128),
                );
                v128_store(
                    dst_row.add(right_edge_off + tail_off) as *mut v128,
                    v128_load(src_right.add(tail_off) as *const v128),
                );
            }
            continue;
        }
        core::ptr::copy_nonoverlapping(template_row, dst_row, edge_limit * 4);
        core::ptr::copy_nonoverlapping(src_right, dst_row.add(right_edge_off), edge_limit * 4);
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn prefill_partial_orb_outer_neutral(
    pixel_base: *mut u8,
    width: usize,
    height: usize,
    stride_bytes: usize,
    corner_rows: usize,
    straight_start: usize,
    half_h: f32,
    radius: f32,
    outer_r_limit: f32,
    inner_r_limit: f32,
    has_inner_arc: bool,
    is_squircle: bool,
) {
    let mut sweep = MonotonicArcSweep::new(
        radius,
        outer_r_limit,
        inner_r_limit,
        has_inner_arc,
        is_squircle,
        straight_start,
    );
    for row_idx in 0..corner_rows {
        let pixel_y = row_idx as f32 + 0.5 - half_h;
        let coord_y = pixel_y.abs() - half_h + radius;
        let (arc_start, _) = sweep.step(coord_y);
        let fill_end = (arc_start + 2).min(straight_start);
        if fill_end == 0 {
            continue;
        }
        let right_off = (width - fill_end) * 4;
        let top_row = pixel_base.add(row_idx * stride_bytes);
        fill_pixels(top_row, fill_end, NEUTRAL_BGRA_PIXEL);
        fill_pixels(top_row.add(right_off), fill_end, NEUTRAL_BGRA_PIXEL);
        let bot_row = pixel_base.add((height - 1 - row_idx) * stride_bytes);
        fill_pixels(bot_row, fill_end, NEUTRAL_BGRA_PIXEL);
        fill_pixels(bot_row.add(right_off), fill_end, NEUTRAL_BGRA_PIXEL);
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn fill_symmetric_middle_straight_rows(
    pixel_base: *mut u8,
    width: usize,
    height: usize,
    stride_bytes: usize,
    straight_start: usize,
    straight_wall_limit: usize,
    write_wall_neutral: bool,
    half_h: f32,
    radius: f32,
    bezel: f32,
    inv_bezel: f32,
    disp_q_table: &DispQTable,
) {
    for band_row in 0..straight_wall_limit {
        let pixel_y = band_row as f32 + 0.5 - half_h;
        let coord_y = pixel_y.abs() - half_h + radius;
        let top_r = pixel_base.add(band_row * stride_bytes);
        let bot_r = pixel_base.add((height - 1 - band_row) * stride_bytes);
        fill_symmetric_corner_straight_wall(
            top_r,
            bot_r,
            width,
            straight_start,
            pixel_y,
            coord_y,
            radius,
            bezel,
            inv_bezel,
            disp_q_table,
            write_wall_neutral,
        );
    }
}

#[inline(always)]
fn compute_first_interior_row(half_rows: usize, bezel: f32) -> usize {
    let mut row_idx = ((bezel - 0.5).max(0.0) as usize).min(half_rows);
    while row_idx < half_rows && (row_idx as f32 + 0.5) < bezel {
        row_idx += 1;
    }
    row_idx
}

#[inline(never)]
unsafe fn write_symmetric_map(
    pixel_base: *mut u8,
    width: usize,
    height: usize,
    radius: f32,
    bezel: f32,
    disp_q_table: &DispQTable,
    is_squircle: bool,
) {
    let half_w = width as f32 * 0.5;
    let half_h = height as f32 * 0.5;
    let inv_bezel = 1.0 / bezel.max(1e-4);
    let stride_bytes = width * 4;
    let half_rows = height.div_ceil(2);
    let half_col_limit = width.div_ceil(2);
    let edge_limit = (bezel as usize + 2).min(half_col_limit);

    let mut corner_rows = 0usize;
    while corner_rows < half_rows {
        let pixel_y = corner_rows as f32 + 0.5 - half_h;
        let coord_y = pixel_y.abs() - half_h + radius;
        if coord_y <= 0.0 {
            break;
        }
        corner_rows += 1;
    }

    let (outer_r_limit, inner_r_limit, has_inner_arc) = if corner_rows > 0 {
        compute_arc_limits(radius, bezel, is_squircle)
    } else {
        (0.0, 0.0, false)
    };

    let template_row_idx = height / 2;
    let straight_start = if corner_rows > 0 {
        first_column_at_most(width, half_w, radius, 0.0)
    } else {
        0
    };
    let has_middle_straight = corner_rows > 0 && straight_start < width - straight_start;
    let orb_tile_rows = corner_rows.min(straight_start) & !3;
    let partial_orb_prefill = cfg!(all(target_arch = "wasm32", target_feature = "simd128"))
        && corner_rows > 0
        && !has_middle_straight
        && !has_inner_arc
        && corner_rows == half_rows
        && corner_rows == straight_start
        && orb_tile_rows == corner_rows
        && orb_tile_rows >= 4
        && width == height
        && width / 2 == corner_rows
        && (radius - (orb_tile_rows as f32 - 0.5)) > 1e-5;

    let mut interior_neutral_start = usize::MAX;
    let prefilled_neutral = if corner_rows > 0 && !has_middle_straight {
        if !partial_orb_prefill {
            fill_pixels(pixel_base, width * height, NEUTRAL_BGRA_PIXEL);
            true
        } else {
            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            prefill_partial_orb_outer_neutral(
                pixel_base,
                width,
                height,
                stride_bytes,
                corner_rows,
                straight_start,
                half_h,
                radius,
                outer_r_limit,
                inner_r_limit,
                has_inner_arc,
                is_squircle,
            );
            false
        }
    } else if corner_rows > 0 {
        let first_interior = if bezel + 1.0 < half_rows as f32 {
            compute_first_interior_row(half_rows, bezel)
        } else {
            half_rows
        };
        if first_interior < half_rows
            && template_row_idx >= first_interior
            && template_row_idx < height - first_interior
        {
            let interior_rows = height - 2 * first_interior;
            fill_pixels(
                pixel_base.add(first_interior * stride_bytes),
                interior_rows * width,
                NEUTRAL_BGRA_PIXEL,
            );
            interior_neutral_start = first_interior;
        }
        let corner_fill_rows = if interior_neutral_start != usize::MAX {
            corner_rows.min(interior_neutral_start)
        } else {
            corner_rows
        };
        if straight_start > 0 {
            let right_corner_off = (width - straight_start) * 4;
            for fill_row in 0..corner_fill_rows {
                let top_row = pixel_base.add(fill_row * stride_bytes);
                fill_pixels(top_row, straight_start, NEUTRAL_BGRA_PIXEL);
                fill_pixels(
                    top_row.add(right_corner_off),
                    straight_start,
                    NEUTRAL_BGRA_PIXEL,
                );
                let bottom_row = pixel_base.add((height - 1 - fill_row) * stride_bytes);
                if bottom_row != top_row {
                    fill_pixels(bottom_row, straight_start, NEUTRAL_BGRA_PIXEL);
                    fill_pixels(
                        bottom_row.add(right_corner_off),
                        straight_start,
                        NEUTRAL_BGRA_PIXEL,
                    );
                }
            }
        }
        false
    } else if edge_limit * 3 < width && bezel + 1.0 < half_rows as f32 {
        let first_interior = compute_first_interior_row(half_rows, bezel);
        if first_interior < half_rows
            && template_row_idx >= first_interior
            && template_row_idx < height - first_interior
        {
            let interior_rows = height - 2 * first_interior;
            fill_pixels(
                pixel_base.add(first_interior * stride_bytes),
                interior_rows * width,
                NEUTRAL_BGRA_PIXEL,
            );
            interior_neutral_start = first_interior;
            true
        } else {
            false
        }
    } else {
        false
    };

    if corner_rows > 0 {
        let straight_wall_limit = if interior_neutral_start != usize::MAX {
            corner_rows.min(interior_neutral_start)
        } else {
            corner_rows
        };
        let write_wall_neutral = interior_neutral_start == usize::MAX;

        #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
        {
            if has_middle_straight && straight_wall_limit > 0 {
                fill_symmetric_middle_straight_rows(
                    pixel_base,
                    width,
                    height,
                    stride_bytes,
                    straight_start,
                    straight_wall_limit,
                    write_wall_neutral,
                    half_h,
                    radius,
                    bezel,
                    inv_bezel,
                    disp_q_table,
                );
            }
            if is_squircle {
                write_symmetric_corner_region_4x4::<true>(
                    pixel_base,
                    width,
                    height,
                    corner_rows,
                    straight_start,
                    partial_orb_prefill,
                    half_w,
                    half_h,
                    radius,
                    bezel,
                    inv_bezel,
                    outer_r_limit,
                    inner_r_limit,
                    has_inner_arc,
                    disp_q_table,
                );
            } else {
                write_symmetric_corner_region_4x4::<false>(
                    pixel_base,
                    width,
                    height,
                    corner_rows,
                    straight_start,
                    partial_orb_prefill,
                    half_w,
                    half_h,
                    radius,
                    bezel,
                    inv_bezel,
                    outer_r_limit,
                    inner_r_limit,
                    has_inner_arc,
                    disp_q_table,
                );
            }
        }

        #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
        {
            let _ = (straight_wall_limit, write_wall_neutral);
            let mut corner_sweep = MonotonicArcSweep::new(
                radius,
                outer_r_limit,
                inner_r_limit,
                has_inner_arc,
                is_squircle,
                straight_start,
            );
            let corner_diag = corner_rows.min(straight_start).min(width / 2).min(height / 2);
            for row_idx in 0..corner_rows {
                write_symmetric_corner_full_row(
                    pixel_base,
                    width,
                    height,
                    row_idx,
                    straight_start,
                    corner_diag,
                    has_middle_straight,
                    half_w,
                    half_h,
                    radius,
                    bezel,
                    inv_bezel,
                    disp_q_table,
                    &mut corner_sweep,
                    prefilled_neutral || (has_middle_straight && row_idx >= interior_neutral_start),
                );
            }
        }
    }

    if corner_rows >= half_rows {
        return;
    }

    let template_row = pixel_base.add(template_row_idx * stride_bytes);
    let template_has_neutral = prefilled_neutral || template_row_idx >= interior_neutral_start;
    write_straight_x_span(
        template_row,
        width,
        bezel,
        disp_q_table,
        edge_limit,
        !template_has_neutral,
    );

    let mut monotone_start_col = if corner_rows > 0 {
        let first_pixel_y = corner_rows as f32 + 0.5 - half_h;
        let first_coord_y = first_pixel_y.abs() - half_h + radius;
        first_column_at_most(width, half_w, radius, first_coord_y)
    } else {
        0
    };

    for row_idx in corner_rows..half_rows {
        let pixel_y = row_idx as f32 + 0.5 - half_h;
        let coord_y = pixel_y.abs() - half_h + radius;
        let top_row = pixel_base.add(row_idx * stride_bytes);
        let depth = radius - coord_y;

        if depth < bezel {
            while monotone_start_col < half_col_limit
                && column_q(monotone_start_col, half_w, radius) > coord_y
            {
                monotone_start_col += 1;
            }
            let start_col = monotone_start_col;
            let bottom_row = pixel_base.add((height - 1 - row_idx) * stride_bytes);
            let row_prefilled = prefilled_neutral || row_idx >= interior_neutral_start;
            if start_col < width - start_col {
                if start_col > 0 {
                    let right_edge_off = (width - start_col) * 4;
                    if top_row != template_row {
                        copy_pixels_simd(template_row, top_row, start_col);
                        copy_pixels_simd(
                            template_row.add(right_edge_off),
                            top_row.add(right_edge_off),
                            start_col,
                        );
                    }
                    if bottom_row != top_row && bottom_row != template_row {
                        copy_pixels_simd(template_row, bottom_row, start_col);
                        copy_pixels_simd(
                            template_row.add(right_edge_off),
                            bottom_row.add(right_edge_off),
                            start_col,
                        );
                    }
                }
                let mid_count = width - 2 * start_col;
                if pixel_y < 0.0 && depth > -0.5 {
                    let (top_px, bot_px) =
                        eval_straight_wall_y_pixels(pixel_y, depth, bezel, inv_bezel, disp_q_table);
                    let edge_bytes = start_col * 4;
                    fill_pixels(top_row.add(edge_bytes), mid_count, top_px);
                    if bottom_row != top_row {
                        fill_pixels(bottom_row.add(edge_bytes), mid_count, bot_px);
                    }
                } else if !row_prefilled || top_row == template_row {
                    let edge_bytes = start_col * 4;
                    if top_row == template_row || !row_prefilled {
                        fill_pixels(top_row.add(edge_bytes), mid_count, NEUTRAL_BGRA_PIXEL);
                    }
                    if !row_prefilled && bottom_row != top_row {
                        fill_pixels(bottom_row.add(edge_bytes), mid_count, NEUTRAL_BGRA_PIXEL);
                    }
                }
            } else {
                if top_row != template_row {
                    copy_pixels_simd(template_row, top_row, width);
                }
                if bottom_row != top_row && bottom_row != template_row {
                    copy_pixels_simd(template_row, bottom_row, width);
                }
            }
        } else {
            let remaining_rows = height - 2 * row_idx;
            if (prefilled_neutral || row_idx >= interior_neutral_start) && edge_limit < width - edge_limit {
                copy_symmetric_edge_caps(
                    pixel_base,
                    template_row,
                    template_row_idx,
                    row_idx,
                    height - row_idx,
                    stride_bytes,
                    width,
                    edge_limit,
                );
            } else {
                repeat_template_rows(template_row, top_row, remaining_rows, width);
            }
            break;
        }
    }
}

unsafe fn prepare_straight_disp_scratch(
    straight_limit: usize,
    inv_bezel: f32,
    disp_q_table: &DispQTable,
) -> Option<*const f32> {
    if straight_limit > FEATHER_SCRATCH_LEN {
        return None;
    }
    let buf_ptr = (*feather_scratch_ptr()).as_mut_ptr();
    let mut main_idx = 0usize;

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::*;
        let four_v = f32x4_splat(4.0);
        let inv_bezel_v = f32x4_splat(inv_bezel);
        let disp_table_ptr = disp_q_table.as_ptr();
        let mut depth_v = f32x4(0.5, 1.5, 2.5, 3.5);
        while main_idx + 4 <= straight_limit {
            let disp_q_v = sample_disp_q_simd(depth_v, inv_bezel_v, disp_table_ptr);
            v128_store(buf_ptr.add(main_idx) as *mut v128, disp_q_v);
            depth_v = f32x4_add(depth_v, four_v);
            main_idx += 4;
        }
    }

    while main_idx < straight_limit {
        let depth = main_idx as f32 + 0.5;
        *buf_ptr.add(main_idx) = sample_disp_q_table(disp_q_table, depth * inv_bezel);
        main_idx += 1;
    }
    Some(buf_ptr as *const f32)
}

unsafe fn write_directional_horizontal_straight_row(
    near_row: *mut u8,
    far_row: *mut u8,
    width: usize,
    straight_limit: usize,
    inv_bezel: f32,
    feather: f32,
    disp_q_table: &DispQTable,
    straight_disp_ptr: Option<*const f32>,
) {
    let mut main_idx = 0usize;

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::*;
        if straight_limit >= 4 {
            let feather_v = f32x4_splat(feather);
            let base_bgra_v = i32x4_splat(0xff00_8080_u32 as i32);

            if let Some(cache_ptr) = straight_disp_ptr {
                while main_idx + 4 <= straight_limit {
                    let base_disp_v = v128_load(cache_ptr.add(main_idx) as *const v128);
                    let disp_q_v = f32x4_mul(base_disp_v, feather_v);
                    let (left_bgra, right_bgra) =
                        pack_bgra_pair_from_signed_offset(disp_q_v, 16, base_bgra_v);
                    store_horizontal_mirror_simd(near_row, width, main_idx, left_bgra, right_bgra);
                    main_idx += 4;
                }
            } else {
                let four_v = f32x4_splat(4.0);
                let inv_bezel_v = f32x4_splat(inv_bezel);
                let disp_table_ptr = disp_q_table.as_ptr();
                let mut depth_v = f32x4(0.5, 1.5, 2.5, 3.5);
                while main_idx + 4 <= straight_limit {
                    let disp_q_v = f32x4_mul(
                        sample_disp_q_simd(depth_v, inv_bezel_v, disp_table_ptr),
                        feather_v,
                    );
                    let (left_bgra, right_bgra) =
                        pack_bgra_pair_from_signed_offset(disp_q_v, 16, base_bgra_v);
                    store_horizontal_mirror_simd(near_row, width, main_idx, left_bgra, right_bgra);
                    depth_v = f32x4_add(depth_v, four_v);
                    main_idx += 4;
                }
            }
        }
    }

    while main_idx < straight_limit {
        let base_disp = match straight_disp_ptr {
            Some(cache_ptr) => *cache_ptr.add(main_idx),
            None => sample_disp_q_table(disp_q_table, (main_idx as f32 + 0.5) * inv_bezel),
        };
        write_reflected_pixel_q(near_row, width, main_idx, base_disp * feather, 0.0);
        main_idx += 1;
    }

    if near_row != far_row && straight_limit > 0 {
        let right_offset = (width - straight_limit) * 4;
        copy_pixels_simd(near_row, far_row, straight_limit);
        copy_pixels_simd(
            near_row.add(right_offset),
            far_row.add(right_offset),
            straight_limit,
        );
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn eval_directional_corner_disp_q_precomputed_simd<const IS_SQUIRCLE: bool>(
    q_main_v: core::arch::wasm32::v128,
    q_main_sq_v: core::arch::wasm32::v128,
    q_main_cube_v: core::arch::wasm32::v128,
    q_main_4th_v: core::arch::wasm32::v128,
    q_main_6th_v: core::arch::wasm32::v128,
    q_cross_v: core::arch::wasm32::v128,
    q_cross_sq_v: core::arch::wasm32::v128,
    q_cross_cube_v: core::arch::wasm32::v128,
    q_cross_4th_v: core::arch::wasm32::v128,
    q_cross_6th_v: core::arch::wasm32::v128,
    radius_v: core::arch::wasm32::v128,
    bezel_v: core::arch::wasm32::v128,
    inv_bezel_v: core::arch::wasm32::v128,
    outer_pow_v: core::arch::wasm32::v128,
    inner_pow_v: core::arch::wasm32::v128,
    feather_v: core::arch::wasm32::v128,
    disp_table_ptr: *const f32,
) -> (core::arch::wasm32::v128, u8) {
    use core::arch::wasm32::f32x4_mul;
    let (disp_q_v, raw_main_v, _, inv_norm_v, active_mask) =
        eval_corner_core_precomputed_simd::<IS_SQUIRCLE>(
            q_main_v,
            q_main_sq_v,
            q_main_cube_v,
            q_main_4th_v,
            q_main_6th_v,
            q_cross_v,
            q_cross_sq_v,
            q_cross_cube_v,
            q_cross_4th_v,
            q_cross_6th_v,
            radius_v,
            bezel_v,
            inv_bezel_v,
            outer_pow_v,
            inner_pow_v,
            disp_table_ptr,
        );
    let scale_v = f32x4_mul(f32x4_mul(disp_q_v, feather_v), inv_norm_v);
    (f32x4_mul(raw_main_v, scale_v), active_mask)
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(never)]
unsafe fn write_directional_horizontal_corner_simd<const IS_SQUIRCLE: bool>(
    near_row: *mut u8,
    far_row: *mut u8,
    width: usize,
    main_start: usize,
    main_end: usize,
    q_cross: f32,
    radius: f32,
    bezel: f32,
    inv_bezel: f32,
    outer_pow_limit: f32,
    inner_pow_bound: f32,
    feather: f32,
    disp_q_table: &DispQTable,
) -> usize {
    use core::arch::wasm32::*;
    let zero_v = f32x4_splat(0.0);
    let mirror_row = near_row != far_row;
    let four_v = f32x4_splat(4.0);
    let radius_v = f32x4_splat(radius);
    let bezel_v = f32x4_splat(bezel);
    let inv_bezel_v = f32x4_splat(inv_bezel);
    let outer_pow_v = f32x4_splat(outer_pow_limit);
    let inner_pow_v = f32x4_splat(inner_pow_bound);
    let feather_v = f32x4_splat(feather);
    let q_cross_v = f32x4_splat(q_cross);
    let q_cross_sq_v = f32x4_mul(q_cross_v, q_cross_v);
    let (q_cross_cube_v, q_cross_4th_v, q_cross_6th_v) = if IS_SQUIRCLE {
        let cube = f32x4_mul(q_cross_v, q_cross_sq_v);
        (cube, f32x4_mul(q_cross_sq_v, q_cross_sq_v), f32x4_mul(cube, cube))
    } else {
        (zero_v, zero_v, zero_v)
    };
    let base_bgra_v = i32x4_splat(0xff00_8080_u32 as i32);
    let disp_table_ptr = disp_q_table.as_ptr();

    let mut main_idx = main_start;
    let mut q_main_v = f32x4_sub(
        radius_v,
        f32x4_add(f32x4_splat(main_start as f32), f32x4(0.5, 1.5, 2.5, 3.5)),
    );

    while main_idx + 4 <= main_end {
        let q_main_sq_v = f32x4_mul(q_main_v, q_main_v);
        let (q_main_cube_v, q_main_4th_v, q_main_6th_v) = if IS_SQUIRCLE {
            let cube = f32x4_mul(q_main_v, q_main_sq_v);
            (cube, f32x4_mul(q_main_sq_v, q_main_sq_v), f32x4_mul(cube, cube))
        } else {
            (zero_v, zero_v, zero_v)
        };
        let (off_x_q_v, active_mask) =
            eval_directional_corner_disp_q_precomputed_simd::<IS_SQUIRCLE>(
                q_main_v,
                q_main_sq_v,
                q_main_cube_v,
                q_main_4th_v,
                q_main_6th_v,
                q_cross_v,
                q_cross_sq_v,
                q_cross_cube_v,
                q_cross_4th_v,
                q_cross_6th_v,
                radius_v,
                bezel_v,
                inv_bezel_v,
                outer_pow_v,
                inner_pow_v,
                feather_v,
                disp_table_ptr,
            );
        if active_mask != 0 {
            let (left_bgra, right_bgra) =
                pack_bgra_pair_from_signed_offset(off_x_q_v, 16, base_bgra_v);
            store_horizontal_mirror_simd(near_row, width, main_idx, left_bgra, right_bgra);
            if mirror_row {
                store_horizontal_mirror_simd(far_row, width, main_idx, left_bgra, right_bgra);
            }
        }
        q_main_v = f32x4_sub(q_main_v, four_v);
        main_idx += 4;
    }

    main_idx
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(always)]
unsafe fn eval_feather_simd(
    cross_idx_v: core::arch::wasm32::v128,
    inv_fade_v: core::arch::wasm32::v128,
) -> core::arch::wasm32::v128 {
    use core::arch::wasm32::*;
    let one = f32x4_splat(1.0);
    let unit_t = f32x4_pmin(f32x4_mul(cross_idx_v, inv_fade_v), one);
    let unit_t_sq_v = f32x4_mul(unit_t, unit_t);
    let inner_v = f32x4_add(
        f32x4_mul(
            unit_t,
            f32x4_sub(f32x4_mul(unit_t, f32x4_splat(6.0)), f32x4_splat(15.0)),
        ),
        f32x4_splat(10.0),
    );
    f32x4_mul(f32x4_mul(unit_t_sq_v, unit_t), inner_v)
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
unsafe fn write_directional_vertical_straight_row_simd(
    top_row: *mut u8,
    bottom_row: *mut u8,
    width: usize,
    cross_start: usize,
    cross_end: usize,
    inv_fade: f32,
    row_disp_q_base: f32,
    feather_ptr: Option<*const f32>,
    feather_len: usize,
) -> usize {
    use core::arch::wasm32::*;
    let row_disp_q_v = f32x4_splat(row_disp_q_base);
    let base_bgra_v = i32x4_splat(0xff80_0080_u32 as i32);
    let mut cross_idx = cross_start;

    match feather_ptr {
        Some(buf) if cross_end <= feather_len => {
            while cross_idx + 4 <= cross_end {
                let feather_v = v128_load(buf.add(cross_idx) as *const v128);
                let disp_q_v = f32x4_mul(feather_v, row_disp_q_v);
                let (top_bgra, bottom_bgra) =
                    pack_bgra_pair_from_signed_offset(disp_q_v, 8, base_bgra_v);
                store_horizontal_mirror_simd(top_row, width, cross_idx, top_bgra, top_bgra);
                store_horizontal_mirror_simd(bottom_row, width, cross_idx, bottom_bgra, bottom_bgra);
                cross_idx += 4;
            }
        }
        _ => {
            let four_v = f32x4_splat(4.0);
            let inv_fade_v = f32x4_splat(inv_fade);
            let mut cross_idx_v =
                f32x4_add(f32x4_splat(cross_start as f32), f32x4(0.0, 1.0, 2.0, 3.0));
            while cross_idx + 4 <= cross_end {
                let feather_v = eval_feather_simd(cross_idx_v, inv_fade_v);
                let disp_q_v = f32x4_mul(feather_v, row_disp_q_v);
                let (top_bgra, bottom_bgra) =
                    pack_bgra_pair_from_signed_offset(disp_q_v, 8, base_bgra_v);
                store_horizontal_mirror_simd(top_row, width, cross_idx, top_bgra, top_bgra);
                store_horizontal_mirror_simd(bottom_row, width, cross_idx, bottom_bgra, bottom_bgra);
                cross_idx_v = f32x4_add(cross_idx_v, four_v);
                cross_idx += 4;
            }
        }
    }

    cross_idx
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
#[inline(never)]
unsafe fn write_directional_vertical_corner_simd<const IS_SQUIRCLE: bool>(
    top_row: *mut u8,
    bottom_row: *mut u8,
    width: usize,
    cross_start: usize,
    cross_end: usize,
    q_main: f32,
    radius: f32,
    bezel: f32,
    inv_bezel: f32,
    outer_pow_limit: f32,
    inner_pow_bound: f32,
    inv_fade: f32,
    disp_q_table: &DispQTable,
    feather_ptr: Option<*const f32>,
    feather_len: usize,
) -> usize {
    use core::arch::wasm32::*;
    let zero_v = f32x4_splat(0.0);
    let four_v = f32x4_splat(4.0);
    let radius_v = f32x4_splat(radius);
    let bezel_v = f32x4_splat(bezel);
    let inv_bezel_v = f32x4_splat(inv_bezel);
    let outer_pow_v = f32x4_splat(outer_pow_limit);
    let inner_pow_v = f32x4_splat(inner_pow_bound);
    let inv_fade_v = f32x4_splat(inv_fade);
    let q_main_v = f32x4_splat(q_main);
    let q_main_sq_v = f32x4_mul(q_main_v, q_main_v);
    let (q_main_cube_v, q_main_4th_v, q_main_6th_v) = if IS_SQUIRCLE {
        let cube = f32x4_mul(q_main_v, q_main_sq_v);
        (cube, f32x4_mul(q_main_sq_v, q_main_sq_v), f32x4_mul(cube, cube))
    } else {
        (zero_v, zero_v, zero_v)
    };
    let base_bgra_v = i32x4_splat(0xff80_0080_u32 as i32);
    let disp_table_ptr = disp_q_table.as_ptr();

    let mut cross_idx = cross_start;
    let mut cross_idx_v = f32x4_add(f32x4_splat(cross_start as f32), f32x4(0.0, 1.0, 2.0, 3.0));
    let mut q_cross_v = f32x4_sub(radius_v, f32x4_add(cross_idx_v, f32x4_splat(0.5)));

    match feather_ptr {
        Some(buf) if cross_end <= feather_len => {
            while cross_idx + 4 <= cross_end {
                let feather_v = v128_load(buf.add(cross_idx) as *const v128);
                let q_cross_sq_v = f32x4_mul(q_cross_v, q_cross_v);
                let (q_cross_cube_v, q_cross_4th_v, q_cross_6th_v) = if IS_SQUIRCLE {
                    let cube = f32x4_mul(q_cross_v, q_cross_sq_v);
                    (cube, f32x4_mul(q_cross_sq_v, q_cross_sq_v), f32x4_mul(cube, cube))
                } else {
                    (zero_v, zero_v, zero_v)
                };
                let (off_y_q_v, active_mask) =
                    eval_directional_corner_disp_q_precomputed_simd::<IS_SQUIRCLE>(
                        q_main_v, q_main_sq_v, q_main_cube_v, q_main_4th_v, q_main_6th_v,
                        q_cross_v, q_cross_sq_v, q_cross_cube_v, q_cross_4th_v, q_cross_6th_v,
                        radius_v, bezel_v, inv_bezel_v, outer_pow_v, inner_pow_v, feather_v,
                        disp_table_ptr,
                    );
                if active_mask != 0 {
                    let (top_bgra, bottom_bgra) =
                        pack_bgra_pair_from_signed_offset(off_y_q_v, 8, base_bgra_v);
                    store_horizontal_mirror_simd(top_row, width, cross_idx, top_bgra, top_bgra);
                    store_horizontal_mirror_simd(
                        bottom_row, width, cross_idx, bottom_bgra, bottom_bgra,
                    );
                }
                q_cross_v = f32x4_sub(q_cross_v, four_v);
                cross_idx += 4;
            }
        }
        _ => {
            while cross_idx + 4 <= cross_end {
                let feather_v = eval_feather_simd(cross_idx_v, inv_fade_v);
                let q_cross_sq_v = f32x4_mul(q_cross_v, q_cross_v);
                let (q_cross_cube_v, q_cross_4th_v, q_cross_6th_v) = if IS_SQUIRCLE {
                    let cube = f32x4_mul(q_cross_v, q_cross_sq_v);
                    (cube, f32x4_mul(q_cross_sq_v, q_cross_sq_v), f32x4_mul(cube, cube))
                } else {
                    (zero_v, zero_v, zero_v)
                };
                let (off_y_q_v, active_mask) =
                    eval_directional_corner_disp_q_precomputed_simd::<IS_SQUIRCLE>(
                        q_main_v, q_main_sq_v, q_main_cube_v, q_main_4th_v, q_main_6th_v,
                        q_cross_v, q_cross_sq_v, q_cross_cube_v, q_cross_4th_v, q_cross_6th_v,
                        radius_v, bezel_v, inv_bezel_v, outer_pow_v, inner_pow_v, feather_v,
                        disp_table_ptr,
                    );
                if active_mask != 0 {
                    let (top_bgra, bottom_bgra) =
                        pack_bgra_pair_from_signed_offset(off_y_q_v, 8, base_bgra_v);
                    store_horizontal_mirror_simd(top_row, width, cross_idx, top_bgra, top_bgra);
                    store_horizontal_mirror_simd(
                        bottom_row, width, cross_idx, bottom_bgra, bottom_bgra,
                    );
                }
                cross_idx_v = f32x4_add(cross_idx_v, four_v);
                q_cross_v = f32x4_sub(q_cross_v, four_v);
                cross_idx += 4;
            }
        }
    }

    cross_idx
}

#[inline(always)]
unsafe fn write_directional_pixel_quad_full_u32(
    pixel_base: *mut u8,
    near_row_offset: usize,
    far_row_offset: usize,
    low_offset: usize,
    high_offset: usize,
    is_vertical: bool,
    disp_q: f32,
) {
    let (pos_px, neg_px) = if is_vertical {
        (pack_bgra_u32(0.0, disp_q).to_le(), pack_bgra_u32(0.0, -disp_q).to_le())
    } else {
        (pack_bgra_u32(disp_q, 0.0).to_le(), pack_bgra_u32(-disp_q, 0.0).to_le())
    };
    (pixel_base.add((near_row_offset + low_offset) * 4) as *mut u32).write_unaligned(pos_px);
    (pixel_base.add((near_row_offset + high_offset) * 4) as *mut u32).write_unaligned(neg_px);
    if near_row_offset != far_row_offset {
        (pixel_base.add((far_row_offset + low_offset) * 4) as *mut u32).write_unaligned(pos_px);
        (pixel_base.add((far_row_offset + high_offset) * 4) as *mut u32).write_unaligned(neg_px);
    }
}

unsafe fn prepare_feather_scratch(
    varied_cross_end: usize,
    inv_fade: f32,
) -> Option<(*const f32, usize)> {
    if varied_cross_end > FEATHER_SCRATCH_LEN {
        return None;
    }
    let buf_ptr = (*feather_scratch_ptr()).as_mut_ptr();
    let mut idx = 0usize;

    #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
    {
        use core::arch::wasm32::*;
        let four_v = f32x4_splat(4.0);
        let inv_fade_v = f32x4_splat(inv_fade);
        let mut idx_v = f32x4(0.0, 1.0, 2.0, 3.0);
        while idx + 4 <= varied_cross_end {
            let feather_v = eval_feather_simd(idx_v, inv_fade_v);
            v128_store(buf_ptr.add(idx) as *mut v128, feather_v);
            idx_v = f32x4_add(idx_v, four_v);
            idx += 4;
        }
    }

    while idx < varied_cross_end {
        *buf_ptr.add(idx) = quintic_smootherstep((idx as f32 * inv_fade).min(1.0));
        idx += 1;
    }
    Some((buf_ptr as *const f32, varied_cross_end))
}

#[inline(always)]
unsafe fn eval_feather_value(
    cross_idx: usize,
    inv_fade: f32,
    feather_cache: Option<(*const f32, usize)>,
) -> f32 {
    if let Some((buf_ptr, len)) = feather_cache {
        if cross_idx < len {
            return *buf_ptr.add(cross_idx);
        }
    }
    quintic_smootherstep((cross_idx as f32 * inv_fade).min(1.0))
}

#[inline(never)]
unsafe fn write_directional_map(
    pixel_base: *mut u8,
    width: usize,
    height: usize,
    radius: f32,
    bezel: f32,
    disp_q_table: &DispQTable,
    is_squircle: bool,
    vertical: bool,
    edge_fade: f32,
) {
    let (main_len, cross_len) = if vertical { (height, width) } else { (width, height) };
    let half_cross = cross_len as f32 * 0.5;
    let cap_end = ((radius.max(bezel) + 1.0) as usize).min(main_len / 2);
    let inv_bezel = 1.0 / bezel.max(1e-4);
    let fade_len = (half_cross * edge_fade - 0.5).max(1.0);
    let inv_fade = 1.0 / fade_len;
    let stride_bytes = width * 4;

    if cap_end == 0 || cross_len < 2 {
        fill_pixels(pixel_base, width * height, NEUTRAL_BGRA_PIXEL);
        return;
    }

    let straight_bezel_end = ceil_half_offset(bezel).min(cap_end);
    let corner_limit_unclamped = ceil_half_offset(radius);
    let corner_main_end = corner_limit_unclamped.min(cap_end);
    let (outer_radius_limit, inner_radius_limit, has_inner_arc) =
        compute_arc_limits(radius, bezel, is_squircle);

    let cross_limit = cross_len.div_ceil(2);
    let mut flat_cross_start = straight_bezel_end.max(1).max(fade_len as usize);
    if radius > 0.5 {
        flat_cross_start = flat_cross_start.max((radius - 0.5) as usize);
    }
    while flat_cross_start < cross_limit
        && (radius - (flat_cross_start as f32 + 0.5) > 0.0
            || (flat_cross_start as f32) * inv_fade < 1.0)
    {
        flat_cross_start += 1;
    }
    let varied_cross_end = flat_cross_start.min(cross_limit);

    let horizontal_streaming =
        !vertical && flat_cross_start < cross_limit && straight_bezel_end > 0 && straight_bezel_end * 2 < width;

    if vertical && cap_end * 2 < height && flat_cross_start < cross_limit && straight_bezel_end > 0
    {
        let middle_rows = height - 2 * cap_end;
        fill_pixels(
            pixel_base.add(cap_end * stride_bytes),
            middle_rows * width,
            NEUTRAL_BGRA_PIXEL,
        );
        if cap_end > straight_bezel_end {
            let cap_tail_rows = cap_end - straight_bezel_end;
            fill_pixels(
                pixel_base.add(straight_bezel_end * stride_bytes),
                cap_tail_rows * width,
                NEUTRAL_BGRA_PIXEL,
            );
            fill_pixels(
                pixel_base.add((height - cap_end) * stride_bytes),
                cap_tail_rows * width,
                NEUTRAL_BGRA_PIXEL,
            );
        }
        let right_edge_off = (width - flat_cross_start) * 4;
        for main_idx in 0..straight_bezel_end {
            let top_row = pixel_base.add(main_idx * stride_bytes);
            fill_pixels(top_row, flat_cross_start, NEUTRAL_BGRA_PIXEL);
            fill_pixels(top_row.add(right_edge_off), flat_cross_start, NEUTRAL_BGRA_PIXEL);
            let bot_row = pixel_base.add((height - 1 - main_idx) * stride_bytes);
            if bot_row != top_row {
                fill_pixels(bot_row, flat_cross_start, NEUTRAL_BGRA_PIXEL);
                fill_pixels(bot_row.add(right_edge_off), flat_cross_start, NEUTRAL_BGRA_PIXEL);
            }
        }
    } else if horizontal_streaming {
        fill_pixels(pixel_base, width, NEUTRAL_BGRA_PIXEL);
        if cross_len > 1 {
            fill_pixels(
                pixel_base.add((cross_len - 1) * stride_bytes),
                width,
                NEUTRAL_BGRA_PIXEL,
            );
        }
    } else {
        fill_pixels(pixel_base, width * height, NEUTRAL_BGRA_PIXEL);
    }

    if !vertical {
        let horizontal_straight_ptr = if straight_bezel_end > 0 {
            prepare_straight_disp_scratch(straight_bezel_end, inv_bezel, disp_q_table)
        } else {
            None
        };

        let mut horizontal_sweep = MonotonicArcSweep::new(
            radius,
            outer_radius_limit,
            inner_radius_limit,
            has_inner_arc,
            is_squircle,
            corner_main_end,
        );
        for cross_idx in 1..varied_cross_end {
            let feather = quintic_smootherstep((cross_idx as f32 * inv_fade).min(1.0));
            let near_row_offset = cross_idx * width;
            let far_row_offset = (cross_len - 1 - cross_idx) * width;
            let near_row = pixel_base.add(near_row_offset * 4);
            let far_row = pixel_base.add(far_row_offset * 4);
            let q_cross = radius - (cross_idx as f32 + 0.5);

            if q_cross <= 0.0 {
                let straight_limit = straight_bezel_end.min(cross_idx);
                if horizontal_streaming {
                    if straight_limit * 2 < width {
                        let middle_span = width - 2 * straight_limit;
                        let middle_off = straight_limit * 4;
                        fill_pixels(near_row.add(middle_off), middle_span, NEUTRAL_BGRA_PIXEL);
                        if far_row != near_row {
                            fill_pixels(far_row.add(middle_off), middle_span, NEUTRAL_BGRA_PIXEL);
                        }
                    }
                }
                if straight_limit > 0 {
                    write_directional_horizontal_straight_row(
                        near_row,
                        far_row,
                        width,
                        straight_limit,
                        inv_bezel,
                        feather,
                        disp_q_table,
                        horizontal_straight_ptr,
                    );
                }
                continue;
            }

            if horizontal_streaming {
                fill_pixels(near_row, width, NEUTRAL_BGRA_PIXEL);
                if far_row != near_row {
                    fill_pixels(far_row, width, NEUTRAL_BGRA_PIXEL);
                }
            }
            if corner_main_end == 0 {
                continue;
            }
            let (main_start, main_end) = horizontal_sweep.step(q_cross);
            if main_start >= main_end {
                continue;
            }

            let (outer_pow_limit, inner_pow_bound) = horizontal_sweep.simd_pow_bounds();
            #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
            let scalar_start = if main_end - main_start >= 4 && q_cross > 1e-5 {
                if is_squircle {
                    write_directional_horizontal_corner_simd::<true>(
                        near_row,
                        far_row,
                        width,
                        main_start,
                        main_end,
                        q_cross,
                        radius,
                        bezel,
                        inv_bezel,
                        outer_pow_limit,
                        inner_pow_bound,
                        feather,
                        disp_q_table,
                    )
                } else {
                    write_directional_horizontal_corner_simd::<false>(
                        near_row,
                        far_row,
                        width,
                        main_start,
                        main_end,
                        q_cross,
                        radius,
                        bezel,
                        inv_bezel,
                        outer_pow_limit,
                        inner_pow_bound,
                        feather,
                        disp_q_table,
                    )
                }
            } else {
                main_start
            };
            #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
            let scalar_start = {
                let _ = (outer_pow_limit, inner_pow_bound);
                main_start
            };

            for main_idx in scalar_start..main_end {
                let q_main = radius - (main_idx as f32 + 0.5);
                let (disp_q, _) = eval_distance_pixel_q(
                    q_main,
                    q_cross,
                    -1.0,
                    0.0,
                    radius,
                    bezel,
                    inv_bezel,
                    disp_q_table,
                    feather,
                    is_squircle,
                );
                if disp_q != 0.0 {
                    write_directional_pixel_quad_full_u32(
                        pixel_base,
                        near_row_offset,
                        far_row_offset,
                        main_idx,
                        main_len - 1 - main_idx,
                        false,
                        disp_q,
                    );
                }
            }
        }

        if flat_cross_start < cross_limit && straight_bezel_end > 0 {
            let right_cap_off = (width - straight_bezel_end) * 4;
            let middle_off = straight_bezel_end * 4;
            let middle_span = width.saturating_sub(2 * straight_bezel_end);
            let template_row = pixel_base.add(flat_cross_start * stride_bytes);
            let first_far_row = pixel_base.add((cross_len - 1 - flat_cross_start) * stride_bytes);
            write_directional_horizontal_straight_row(
                template_row,
                first_far_row,
                width,
                straight_bezel_end,
                inv_bezel,
                1.0,
                disp_q_table,
                horizontal_straight_ptr,
            );
            if horizontal_streaming && middle_span > 0 {
                fill_pixels(template_row.add(middle_off), middle_span, NEUTRAL_BGRA_PIXEL);
                if first_far_row != template_row {
                    fill_pixels(first_far_row.add(middle_off), middle_span, NEUTRAL_BGRA_PIXEL);
                }
            }
            for cross_idx in (flat_cross_start + 1)..cross_limit {
                let near_row = pixel_base.add(cross_idx * stride_bytes);
                copy_pixels_simd(template_row, near_row, straight_bezel_end);
                copy_pixels_simd(
                    template_row.add(right_cap_off),
                    near_row.add(right_cap_off),
                    straight_bezel_end,
                );
                if horizontal_streaming && middle_span > 0 {
                    fill_pixels(near_row.add(middle_off), middle_span, NEUTRAL_BGRA_PIXEL);
                }
                let far_idx = cross_len - 1 - cross_idx;
                if far_idx != cross_idx {
                    let far_row = pixel_base.add(far_idx * stride_bytes);
                    copy_pixels_simd(template_row, far_row, straight_bezel_end);
                    copy_pixels_simd(
                        template_row.add(right_cap_off),
                        far_row.add(right_cap_off),
                        straight_bezel_end,
                    );
                    if horizontal_streaming && middle_span > 0 {
                        fill_pixels(far_row.add(middle_off), middle_span, NEUTRAL_BGRA_PIXEL);
                    }
                }
            }
        }
    } else {
        if flat_cross_start < cross_limit && straight_bezel_end > 0 {
            let span_count = width - 2 * flat_cross_start;
            for main_idx in 0..straight_bezel_end {
                let top_row = pixel_base.add(main_idx * stride_bytes);
                let bot_row = pixel_base.add((height - 1 - main_idx) * stride_bytes);
                let disp_q = sample_disp_q_table(disp_q_table, (main_idx as f32 + 0.5) * inv_bezel);
                let top_pixel = pack_bgra_u32(0.0, disp_q);
                let bottom_pixel = pack_bgra_u32(0.0, -disp_q);
                fill_pixels(top_row.add(flat_cross_start * 4), span_count, top_pixel);
                if bot_row != top_row {
                    fill_pixels(bot_row.add(flat_cross_start * 4), span_count, bottom_pixel);
                }
            }
        }

        let feather_cache = prepare_feather_scratch(varied_cross_end, inv_fade);
        let (feather_ptr, feather_len) = match feather_cache {
            Some((buf_ptr, len)) => (Some(buf_ptr), len),
            None => (None, 0),
        };
        let first_straight_cross = corner_limit_unclamped.max(1).min(varied_cross_end);

        if corner_main_end > 0 && 1 < first_straight_cross {
            let mut vertical_sweep = MonotonicArcSweep::new(
                radius,
                outer_radius_limit,
                inner_radius_limit,
                has_inner_arc,
                is_squircle,
                first_straight_cross,
            );
            for main_idx in 0..corner_main_end {
                let q_main = radius - (main_idx as f32 + 0.5);
                let (raw_start, cross_end) = vertical_sweep.step(q_main);
                let cross_start = raw_start.max(1).min(cross_end);
                if cross_start >= cross_end {
                    continue;
                }

                let low_row_offset = main_idx * width;
                let high_row_offset = (main_len - 1 - main_idx) * width;

                let (outer_pow_limit, inner_pow_bound) = vertical_sweep.simd_pow_bounds();
                #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
                let scalar_start = if cross_end - cross_start >= 4 && q_main > 1e-5 {
                    if is_squircle {
                        write_directional_vertical_corner_simd::<true>(
                            pixel_base.add(low_row_offset * 4),
                            pixel_base.add(high_row_offset * 4),
                            width,
                            cross_start,
                            cross_end,
                            q_main,
                            radius,
                            bezel,
                            inv_bezel,
                            outer_pow_limit,
                            inner_pow_bound,
                            inv_fade,
                            disp_q_table,
                            feather_ptr,
                            feather_len,
                        )
                    } else {
                        write_directional_vertical_corner_simd::<false>(
                            pixel_base.add(low_row_offset * 4),
                            pixel_base.add(high_row_offset * 4),
                            width,
                            cross_start,
                            cross_end,
                            q_main,
                            radius,
                            bezel,
                            inv_bezel,
                            outer_pow_limit,
                            inner_pow_bound,
                            inv_fade,
                            disp_q_table,
                            feather_ptr,
                            feather_len,
                        )
                    }
                } else {
                    cross_start
                };
                #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
                let scalar_start = {
                    let _ = (outer_pow_limit, inner_pow_bound, feather_ptr, feather_len);
                    cross_start
                };

                for cross_idx in scalar_start..cross_end {
                    let q_cross = radius - (cross_idx as f32 + 0.5);
                    let feather = eval_feather_value(cross_idx, inv_fade, feather_cache);
                    let (disp_q, _) = eval_distance_pixel_q(
                        q_main,
                        q_cross,
                        -1.0,
                        0.0,
                        radius,
                        bezel,
                        inv_bezel,
                        disp_q_table,
                        feather,
                        is_squircle,
                    );
                    if disp_q != 0.0 {
                        write_directional_pixel_quad_full_u32(
                            pixel_base,
                            cross_idx,
                            cross_len - 1 - cross_idx,
                            low_row_offset,
                            high_row_offset,
                            true,
                            disp_q,
                        );
                    }
                }
            }
        }

        if first_straight_cross < varied_cross_end && straight_bezel_end > 0 {
            for main_idx in 0..straight_bezel_end {
                let row_cross_start = first_straight_cross.max(main_idx + 1);
                if row_cross_start >= varied_cross_end {
                    break;
                }
                let depth_norm = (main_idx as f32 + 0.5) * inv_bezel;
                let row_disp_q = sample_disp_q_table(disp_q_table, depth_norm);
                let low_row_offset = main_idx * width;
                let high_row_offset = (main_len - 1 - main_idx) * width;

                #[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
                let scalar_start = if varied_cross_end - row_cross_start >= 4 {
                    write_directional_vertical_straight_row_simd(
                        pixel_base.add(low_row_offset * 4),
                        pixel_base.add(high_row_offset * 4),
                        width,
                        row_cross_start,
                        varied_cross_end,
                        inv_fade,
                        row_disp_q,
                        feather_ptr,
                        feather_len,
                    )
                } else {
                    row_cross_start
                };
                #[cfg(not(all(target_arch = "wasm32", target_feature = "simd128")))]
                let scalar_start = row_cross_start;

                for cross_idx in scalar_start..varied_cross_end {
                    let feather = eval_feather_value(cross_idx, inv_fade, feather_cache);
                    write_directional_pixel_quad_full_u32(
                        pixel_base,
                        cross_idx,
                        cross_len - 1 - cross_idx,
                        low_row_offset,
                        high_row_offset,
                        true,
                        row_disp_q * feather,
                    );
                }
            }
        }
    }
}

#[no_mangle]
pub extern "C" fn generateDisplacementBmp(
    target_w: i32,
    target_h: i32,
    radius: f32,
    clamped_bezel: f32,
    glass_thickness: f32,
    scale_factor: f32,
    ior: f32,
    surface_id: i32,
    flags: i32,
) -> i32 {
    generateDirectionalDisplacementBmp(
        target_w,
        target_h,
        radius,
        clamped_bezel,
        glass_thickness,
        scale_factor,
        ior,
        surface_id,
        flags,
        0,
        0.0,
    )
}

#[no_mangle]
pub extern "C" fn generateDirectionalDisplacementBmp(
    target_w: i32,
    target_h: i32,
    radius: f32,
    clamped_bezel: f32,
    glass_thickness: f32,
    scale_factor: f32,
    ior: f32,
    surface_id: i32,
    flags: i32,
    direction: i32,
    edge_fade: f32,
) -> i32 {
    if target_w <= 0 || target_h <= 0 {
        unsafe { write_max_displacement(0.0) };
        return 0;
    }

    let width = target_w as usize;
    let height = target_h as usize;
    let pixel_bytes = width.saturating_mul(height).saturating_mul(4);
    let total_bytes = BMP_HEADER_BYTES.saturating_add(pixel_bytes);
    if pixel_bytes > MAX_TEXELS * 4 {
        unsafe { write_max_displacement(0.0) };
        return 0;
    }

    let safe_scale = sanitize_finite_f32(scale_factor, 1.0).max(1e-4);
    let safe_radius = sanitize_finite_f32(radius, 0.0);
    let safe_bezel = sanitize_finite_f32(clamped_bezel, 14.0);
    let safe_thickness = sanitize_finite_f32(glass_thickness, 48.0);
    let safe_ior = sanitize_finite_f32(ior, 1.49);
    let half_w = (width as f32) * 0.5;
    let half_h = (height as f32) * 0.5;
    let half_min = if half_w < half_h { half_w } else { half_h };

    let is_pill = (flags & FLAG_PILL) != 0;
    let is_axis_x = (flags & FLAG_AXIS_X) != 0;
    let is_squircle = (flags & FLAG_SQUIRCLE) != 0;

    let raw_scaled_bezel = safe_bezel * safe_scale;
    let max_bezel = if is_axis_x { half_w.max(1.0) } else { half_min.max(1.0) };
    let scaled_bezel = clamp_f32(raw_scaled_bezel, 1.0, max_bezel);
    let thickness_limit = (f32::MAX / 16_384.0) * safe_scale.min(1.0);
    let raw_scaled_thickness = safe_thickness * safe_scale;
    let scaled_thickness = clamp_f32(
        raw_scaled_thickness,
        -thickness_limit,
        thickness_limit,
    );
    let bezel_unclamped = raw_scaled_bezel >= 1.0 && raw_scaled_bezel <= max_bezel;
    let thickness_unclamped = raw_scaled_thickness >= -thickness_limit && raw_scaled_thickness <= thickness_limit;
    let ratio_override = if bezel_unclamped && thickness_unclamped && safe_bezel > 1e-6 {
        Some(safe_thickness / safe_bezel)
    } else {
        None
    };
    let scaled_radius = if is_pill {
        half_min
    } else {
        clamp_f32(safe_radius * safe_scale, 0.0, half_min)
    };

    if flags & (material::REGULAR | material::CLEAR) != 0 && direction == 0 && !is_axis_x {
        return unsafe {
            material::generate(width, height, scaled_radius, scaled_bezel, safe_scale, flags & material::CLEAR != 0)
        };
    }

    unsafe {
        let cached_ptr = get_or_build_refraction_lut_with_ratio(
            surface_id,
            scaled_bezel,
            scaled_thickness,
            safe_ior,
            ratio_override,
        );
        let max_displacement_css = (*cached_ptr).max_disp / safe_scale;
        write_max_displacement(max_displacement_css);

        let bmp_ptr = bmp_buffer_ptr();
        write_bmp_header(bmp_ptr, target_w, target_h, pixel_bytes as u32);
        let pixel_base = bmp_ptr.add(BMP_HEADER_BYTES);
        let disp_q_table = &(*cached_ptr).disp_q_table;

        if is_axis_x && height == 1 {
            write_straight_x_span(
                pixel_base,
                width,
                scaled_bezel,
                disp_q_table,
                width.div_ceil(2),
                true,
            );
            return total_bytes as i32;
        }

        if direction == DIRECTION_HORIZONTAL || direction == DIRECTION_VERTICAL {
            write_directional_map(
                pixel_base,
                width,
                height,
                scaled_radius,
                scaled_bezel,
                disp_q_table,
                is_squircle && scaled_radius > 0.0,
                direction == DIRECTION_VERTICAL,
                clamp_f32(sanitize_finite_f32(edge_fade, 0.35), 0.0, 1.0),
            );
            return total_bytes as i32;
        }

        write_symmetric_map(
            pixel_base,
            width,
            height,
            scaled_radius,
            scaled_bezel,
            disp_q_table,
            is_squircle && scaled_radius > 0.0,
        );
    }

    total_bytes as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[inline(always)]
    fn encode_channel_unit(normalized_offset: f32) -> u8 {
        clamp_f32(128.0 + normalized_offset * 127.5, 0.0, 255.0) as u8
    }

    #[inline(always)]
    fn eval_distance_pixel_scalar_ref(
        q_x: f32,
        q_y: f32,
        sign_x: f32,
        sign_y: f32,
        radius: f32,
        scaled_bezel: f32,
        inv_bezel: f32,
        disp_lut: &[f32; LUT_LEN],
        inv_max_disp: f32,
        is_squircle: bool,
    ) -> (f32, f32) {
        let q_plus_x = q_x.max(0.0);
        let q_plus_y = q_y.max(0.0);
        let (signed_dist, out_len, raw_nx, raw_ny) = if is_squircle && q_plus_x > 0.0 && q_plus_y > 0.0 {
            let x_major = q_plus_x >= q_plus_y;
            let (major, minor) = if x_major {
                (q_plus_x, q_plus_y)
            } else {
                (q_plus_y, q_plus_x)
            };
            let ratio = minor / major;
            let ratio2 = ratio * ratio;
            let ratio3 = ratio * ratio2;
            let ratio4 = ratio2 * ratio2;
            let norm2 = sqrt_f32(1.0 + ratio4);
            let norm4 = sqrt_f32(norm2);
            let norm3 = norm2 * norm4;
            let inv_g = 1.0 / sqrt_f32(1.0 + ratio3 * ratio3);
            let len = major * norm4;
            let sd_val = (len - radius) * (norm3 * inv_g);
            let minor_n = ratio3 * inv_g;
            if x_major {
                (sd_val, len, inv_g, minor_n)
            } else {
                (sd_val, len, minor_n, inv_g)
            }
        } else {
            let len = sqrt_f32(q_plus_x * q_plus_x + q_plus_y * q_plus_y);
            let sd_val = len + q_x.max(q_y).min(0.0) - radius;
            let inv_len = if len > 1e-5 { 1.0 / len } else { 0.0 };
            (sd_val, len, q_plus_x * inv_len, q_plus_y * inv_len)
        };
        let depth = -signed_dist;
        if signed_dist >= HALF_TEXEL_DIAGONAL || depth >= scaled_bezel {
            return (0.0, 0.0);
        }
        let edge_cov = if signed_dist > -HALF_TEXEL_DIAGONAL {
            if out_len > 1e-5 {
                curved_edge_coverage(signed_dist, raw_nx, raw_ny)
            } else {
                clamp_f32(0.5 - signed_dist, 0.0, 1.0)
            }
        } else {
            1.0
        };
        let sample_depth = if depth > 0.0 { depth } else { 0.0 };
        let disp = sample_disp_lut(disp_lut, sample_depth * inv_bezel) * inv_max_disp * edge_cov;
        let (norm_x, norm_y) = if out_len > 1e-5 {
            (-sign_x * raw_nx, -sign_y * raw_ny)
        } else if q_x > q_y {
            (-sign_x, 0.0)
        } else {
            (0.0, -sign_y)
        };
        (norm_x * disp, norm_y * disp)
    }

    #[inline(always)]
    fn eval_scalar_pixel(
        pixel_x: f32,
        pixel_y: f32,
        half_w: f32,
        half_h: f32,
        radius: f32,
        scaled_bezel: f32,
        inv_bezel: f32,
        disp_lut: &[f32; LUT_LEN],
        inv_max_disp: f32,
        is_squircle: bool,
    ) -> (f32, f32) {
        let abs_x = if pixel_x < 0.0 { -pixel_x } else { pixel_x };
        let abs_y = if pixel_y < 0.0 { -pixel_y } else { pixel_y };
        let q_x = abs_x - half_w + radius;
        let q_y = abs_y - half_h + radius;
        let sign_x = if pixel_x < 0.0 {
            -1.0
        } else if pixel_x > 0.0 {
            1.0
        } else {
            0.0
        };
        let sign_y = if pixel_y < 0.0 {
            -1.0
        } else if pixel_y > 0.0 {
            1.0
        } else {
            0.0
        };
        eval_distance_pixel_scalar_ref(
            q_x,
            q_y,
            sign_x,
            sign_y,
            radius,
            scaled_bezel,
            inv_bezel,
            disp_lut,
            inv_max_disp,
            is_squircle,
        )
    }

    #[test]
    fn edge_coverage_resolves_axis_aligned_and_diagonal_texels() {
        assert_eq!(edge_coverage(0.25, 1.0, 0.0), 0.25);
        assert_eq!(edge_coverage(-0.25, 0.0, 1.0), 0.75);

        let diagonal = HALF_TEXEL_DIAGONAL;
        assert!((edge_coverage(diagonal * 0.5, diagonal, diagonal) - 0.125).abs() < 1e-6);
        assert!((edge_coverage(-diagonal * 0.5, diagonal, diagonal) - 0.875).abs() < 1e-6);
        assert_eq!(edge_coverage(diagonal, diagonal, diagonal), 0.0);

        assert_eq!(curved_edge_coverage(0.25, 1.0, 0.0), 0.25);
        assert_eq!(curved_edge_coverage(diagonal, diagonal, diagonal), 0.0);
        let curved_outer = curved_edge_coverage(diagonal * 0.5, diagonal, diagonal);
        let curved_inner = curved_edge_coverage(-diagonal * 0.5, diagonal, diagonal);
        assert!(curved_outer < 0.125);
        assert!((curved_outer + curved_inner - 1.0).abs() < 1e-6);
    }

    fn read_max_displacement() -> f32 {
        unsafe { max_displacement_ptr().read_unaligned() }
    }

    fn read_bmp_slice(len: usize) -> Vec<u8> {
        unsafe { core::slice::from_raw_parts(bmp_buffer_ptr(), len).to_vec() }
    }

    fn assert_matches_scalar(
        width: i32,
        height: i32,
        radius: f32,
        bezel: f32,
        thickness: f32,
        scale: f32,
        ior: f32,
        surface: i32,
        flags: i32,
    ) {
        let half_w = width as f32 * 0.5;
        let half_h = height as f32 * 0.5;
        let safe_scale = scale.max(1e-4);
        let axis = flags & FLAG_AXIS_X != 0;
        let scaled_bezel = clamp_f32(
            bezel * safe_scale,
            1.0,
            if axis {
                half_w.max(1.0)
            } else {
                half_w.min(half_h).max(1.0)
            },
        );
        let scaled_radius = if flags & FLAG_PILL != 0 {
            half_w.min(half_h)
        } else {
            clamp_f32(radius * safe_scale, 0.0, half_w.min(half_h))
        };
        let mut lut = [0.0; LUT_LEN];
        let max_disp =
            build_refraction_lut(surface, scaled_bezel, thickness * safe_scale, ior, &mut lut);
        let inv_max = 1.0 / max_disp;
        let inv_bezel = 1.0 / scaled_bezel.max(1e-4);
        let len = generateDisplacementBmp(
            width, height, radius, bezel, thickness, scale, ior, surface, flags,
        );
        assert_eq!(len, 64 + width * height * 4);
        assert_eq!(
            read_max_displacement().to_bits(),
            (max_disp / safe_scale).to_bits()
        );
        let bmp = read_bmp_slice(len as usize);
        for row_idx in 0..height {
            for col_idx in 0..width {
                let (offset_x, offset_y) = if axis && height == 1 {
                    let pixel_pos = col_idx as f32 + 0.5;
                    let depth = pixel_pos.min(width as f32 - pixel_pos);
                    let edge_disp_x = if depth < scaled_bezel {
                        let sign = if pixel_pos < half_w {
                            1.0
                        } else if pixel_pos > half_w {
                            -1.0
                        } else {
                            0.0
                        };
                        sign * sample_disp_lut(&lut, depth * inv_bezel) * inv_max
                    } else {
                        0.0
                    };
                    (edge_disp_x, 0.0)
                } else {
                    eval_scalar_pixel(
                        col_idx as f32 + 0.5 - half_w,
                        row_idx as f32 + 0.5 - half_h,
                        half_w,
                        half_h,
                        scaled_radius,
                        scaled_bezel,
                        inv_bezel,
                        &lut,
                        inv_max,
                        (flags & FLAG_SQUIRCLE) != 0 && scaled_radius > 0.0,
                    )
                };
                let offset = 64 + (row_idx * width + col_idx) as usize * 4;
                let expected = [
                    128,
                    encode_channel_unit(offset_y),
                    encode_channel_unit(offset_x),
                    255,
                ];
                for channel in 0..4 {
                    assert!(
                        bmp[offset + channel].abs_diff(expected[channel]) <= 1,
                        "{width}x{height}, radius {radius}, bezel {bezel}, scale {scale}, \
                         surface {surface}, flags {flags}, pixel ({col_idx}, {row_idx}), \
                         actual {:?}, expected {expected:?}",
                        &bmp[offset..offset + 4],
                    );
                }
            }
        }
    }

    #[test]
    fn matches_scalar_for_all_surfaces_flags_and_degenerate_shapes() {
        for (width, height) in [
            (1, 1),
            (1, 9),
            (9, 1),
            (2, 2),
            (3, 5),
            (5, 3),
            (7, 9),
            (16, 17),
            (31, 19),
            (64, 32),
            (65, 33),
            (81, 81),
            (301, 93),
        ] {
            for radius in [0.0, 0.000001, 0.5, 1.0, core::f32::consts::PI, 12.75, 999.0] {
                for bezel in [0.0, 1.0, 3.125, 999.0] {
                    for surface in 0..SURFACE_COUNT as i32 {
                        for flags in 0..8 {
                            assert_matches_scalar(
                                width, height, radius, bezel, 42.0, 1.0, 2.05, surface, flags,
                            );
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn matches_scalar_for_fractional_scaling_and_signed_refraction() {
        let mut seed = 81281u32;
        let mut random = || {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            seed as f32 / u32::MAX as f32
        };
        for _ in 0..500 {
            assert_matches_scalar(
                1 + (random() * 100.0) as i32,
                1 + (random() * 100.0) as i32,
                random() * 100.0,
                random() * 100.0,
                random() * 200.0 - 25.0,
                random() * 3.0,
                random() * 4.0,
                (random() * 7.0) as i32 - 1,
                (random() * 12.0) as i32,
            );
        }
    }

    #[test]
    fn handles_capacity_limits_and_rejects_invalid_dimensions() {
        assert_matches_scalar(136_000, 1, 0.0, 18.0, 42.0, 1.0, 2.05, 0, FLAG_AXIS_X);
        assert_matches_scalar(1, 136_000, 0.5, 18.0, 42.0, 1.0, 2.05, 3, FLAG_PILL);
        for (width, height) in [
            (0, 1),
            (1, 0),
            (-1, 1),
            (1, -1),
            (136_001, 1),
            (i32::MAX, i32::MAX),
        ] {
            assert_eq!(
                generateDisplacementBmp(width, height, 0.0, 1.0, 42.0, 1.0, 2.05, 0, 0),
                0
            );
            assert_eq!(read_max_displacement(), 0.0);
        }
    }

    #[test]
    fn generates_valid_bmp_and_symmetric_displacement_for_all_surfaces() {
        initTables();
        for surface_id in 0..SURFACE_COUNT as i32 {
            let len = generateDisplacementBmp(64, 32, 16.0, 12.0, 42.0, 1.0, 2.05, surface_id, 0);
            assert_eq!(len, 64 + 64 * 32 * 4);
            assert!(read_max_displacement() > 0.0);

            let bmp = read_bmp_slice(len as usize);
            assert_eq!(bmp[0], b'B');
            assert_eq!(bmp[1], b'M');
            assert_eq!(u32::from_le_bytes([bmp[10], bmp[11], bmp[12], bmp[13]]), 64);
            assert_eq!(i32::from_le_bytes([bmp[18], bmp[19], bmp[20], bmp[21]]), 64);
            assert_eq!(
                i32::from_le_bytes([bmp[22], bmp[23], bmp[24], bmp[25]]),
                -32
            );

            let center = 64 + (16 * 64 + 32) * 4;
            assert_eq!(&bmp[center..center + 4], &[128, 128, 128, 255]);

            let left = 64 + (16 * 64) * 4;
            let right = 64 + (16 * 64 + 63) * 4;
            if surface_id == SURFACE_CONCAVE {
                assert!(bmp[left + 2] < 128);
                assert!(bmp[right + 2] > 128);
            } else {
                assert!(bmp[left + 2] > 128);
                assert!(bmp[right + 2] < 128);
            }
        }
    }

    #[test]
    fn squircle_corners_match_scalar_and_soften_corner_norm() {
        assert_matches_scalar(64, 64, 24.0, 14.0, 42.0, 1.0, 2.05, 0, FLAG_SQUIRCLE);
        initTables();
        let len_circ = generateDisplacementBmp(64, 64, 24.0, 14.0, 42.0, 1.0, 2.05, 0, 0);
        let circ_bmp = read_bmp_slice(len_circ as usize);
        let len_sq =
            generateDisplacementBmp(64, 64, 24.0, 14.0, 42.0, 1.0, 2.05, 0, FLAG_SQUIRCLE);
        let sq_bmp = read_bmp_slice(len_sq as usize);
        let corner_sample = 64 + (4 * 64 + 4) * 4;
        assert_ne!(
            &circ_bmp[corner_sample..corner_sample + 4],
            &sq_bmp[corner_sample..corner_sample + 4]
        );
    }

    #[test]
    fn narrows_directional_displacement_to_the_caps_on_a_small_lens() {
        let (width, height) = (80, 20);
        let len = generateDirectionalDisplacementBmp(
            width,
            height,
            0.0,
            6.0,
            28.0,
            1.0,
            1.48,
            SURFACE_CONVEX_SQUIRCLE,
            FLAG_PILL,
            DIRECTION_HORIZONTAL,
            0.35,
        );
        let bmp = read_bmp_slice(len as usize);
        let red = |col_idx, row_idx| bmp[BMP_HEADER_BYTES + ((row_idx * width + col_idx) * 4 + 2) as usize];
        assert!(red(1, height / 2) > 150);
        assert!(red(width - 2, height / 2) < 105);
        assert_eq!(red(width / 2, 0), 128);
        assert_eq!(red(1, 0), 128);
        assert_eq!(red(1, height - 1), 128);
        assert!(bmp[BMP_HEADER_BYTES..].chunks_exact(4).all(|px| px[1] == 128));
    }

    #[test]
    fn generates_1d_horizontal_strip_for_axis_x_mode() {
        initTables();
        let len = generateDisplacementBmp(
            128,
            1,
            20.0,
            18.0,
            60.0,
            1.0,
            2.05,
            0,
            FLAG_PILL | FLAG_AXIS_X,
        );
        assert_eq!(len, 64 + 128 * 4);
        assert!(read_max_displacement() > 0.0);

        let bmp = read_bmp_slice(len as usize);
        let left = 64;
        let center = 64 + 64 * 4;
        let right = 64 + 127 * 4;
        assert!(bmp[left + 2] > 128);
        assert_eq!(bmp[left + 1], 128);
        assert_eq!(&bmp[center..center + 4], &[128, 128, 128, 255]);
        assert!(bmp[right + 2] < 128);
    }

    #[test]
    fn sanitizes_nan_inputs_without_corrupting_bmp() {
        initTables();
        assert_eq!(clamp_f32(f32::NAN, 1.0, 5.0), 1.0);
        let len = generateDisplacementBmp(
            48,
            24,
            f32::NAN,
            f32::NAN,
            f32::NAN,
            f32::NAN,
            f32::NAN,
            0,
            0,
        );
        assert_eq!(len, 64 + 48 * 24 * 4);
        assert!(read_max_displacement().is_finite() && read_max_displacement() > 0.0);
    }

    #[test]
    fn tapers_inner_bezel_boundary_smoothly_to_zero() {
        initTables();
        for surface_id in 0..SURFACE_COUNT as i32 {
            let mut lut = [1.0_f32; LUT_LEN];
            build_refraction_lut(surface_id, 14.0, 48.0, 2.15, &mut lut);
            assert!(
                lut[LUT_LEN - 1].abs() < 1e-6,
                "surface {surface_id} end displacement {} did not taper to 0",
                lut[LUT_LEN - 1]
            );
        }
    }

    #[test]
    fn duffy_transform_achieves_high_rim_accuracy() {
        initTables();
        let bezel = 14.0_f32;
        let thickness = 48.0_f32;
        let ior = 2.15_f32;
        let eta = 1.0 / ior;
        for surface_id in [SURFACE_CONVEX_SQUIRCLE, SURFACE_CONVEX_CIRCLE] {
            let mut lut = [0.0_f32; LUT_LEN];
            let max_disp = build_refraction_lut(surface_id, bezel, thickness, ior, &mut lut);
            for depth_t in [0.004_f32, 0.015_f32, 0.05_f32, 0.25_f32] {
                let (height, slope) = eval_surface_height_and_slope(surface_id, depth_t);
                let norm = sqrt_f32(1.0 + slope * slope);
                let sin_i = slope / norm;
                let cos_i = 1.0 / norm;
                let sin_t = clamp_f32(eta * sin_i, -0.999, 0.999);
                let cos_t = sqrt_f32((1.0 - sin_t * sin_t).max(1e-6));
                let sin_d = sin_i * cos_t - cos_i * sin_t;
                let cos_d = (cos_i * cos_t + sin_i * sin_t).max(1e-4);
                let exact = (bezel * height + thickness) * (sin_d / cos_d);
                let sampled = sample_disp_lut(&lut, depth_t);
                let rel_err = (sampled - exact).abs() / max_disp;
                assert!(
                    rel_err < 2e-3,
                    "surface {surface_id} at t={depth_t}: sampled={sampled}, exact={exact}, rel_err={rel_err}"
                );
            }
        }
    }

    #[test]
    fn caches_refraction_lut_with_lru_and_invalidates_on_parameter_change() {
        initTables();
        unsafe {
            let first = get_or_build_refraction_lut(SURFACE_CONVEX_SQUIRCLE, 14.0, 48.0, 1.5);
            let first_max = (*first).max_disp;
            let first_mid = (*first).disp_q_table[128];

            let second = get_or_build_refraction_lut(SURFACE_CONVEX_CIRCLE, 16.0, 32.0, 1.8);
            let third = get_or_build_refraction_lut(SURFACE_LINEAR, 12.0, 24.0, 1.4);
            let fourth = get_or_build_refraction_lut(SURFACE_LIP, 10.0, 20.0, 1.6);
            assert!((*second).max_disp > 0.0 && (*third).max_disp > 0.0 && (*fourth).max_disp > 0.0);

            let cached = get_or_build_refraction_lut(SURFACE_CONVEX_SQUIRCLE, 14.0, 48.0, 1.5);
            assert_eq!((*cached).max_disp.to_bits(), first_max.to_bits());
            assert_eq!((*cached).disp_q_table[128].to_bits(), first_mid.to_bits());

            let changed_ior = get_or_build_refraction_lut(SURFACE_CONVEX_SQUIRCLE, 14.0, 48.0, 2.05);
            assert_ne!((*changed_ior).max_disp.to_bits(), first_max.to_bits());

            let changed_surface =
                get_or_build_refraction_lut(SURFACE_CONCAVE, 14.0, 48.0, 2.05);
            assert!((*changed_surface).disp_q_table[128] < 0.0);
        }
    }

    #[test]
    fn optical_basis_cache_uses_lru_eviction_and_handles_invalid_surface_ids() {
        initTables();
        unsafe {
            let slot_a = get_or_build_optical_basis(SURFACE_CONVEX_SQUIRCLE, 1.5);
            let slot_b = get_or_build_optical_basis(SURFACE_CONVEX_CIRCLE, 1.6);
            let slot_c = get_or_build_optical_basis(SURFACE_LINEAR, 1.7);
            assert!(!core::ptr::eq(slot_a, slot_b));
            assert!(!core::ptr::eq(slot_b, slot_c));

            let promoted_a = get_or_build_optical_basis(SURFACE_CONVEX_SQUIRCLE, 1.5);
            assert!(core::ptr::eq(slot_a, promoted_a));

            let slot_d = get_or_build_optical_basis(SURFACE_LIP, 1.8);
            let slot_e = get_or_build_optical_basis(SURFACE_CONCAVE, 1.9);
            assert!(!core::ptr::eq(slot_d, slot_e));

            let still_a = get_or_build_optical_basis(SURFACE_CONVEX_SQUIRCLE, 1.5);
            assert!(core::ptr::eq(slot_a, still_a));

            let fallback = get_or_build_optical_basis(-99, 1.5);
            assert!(core::ptr::eq(fallback, still_a));
        }
    }

    #[test]
    fn directional_map_matches_scalar_reference_across_shapes_and_orientations() {
        initTables();
        let assert_directional_matches = |width: i32,
                                          height: i32,
                                          radius: f32,
                                          bezel: f32,
                                          thickness: f32,
                                          scale: f32,
                                          ior: f32,
                                          surface: i32,
                                          flags: i32,
                                          direction: i32,
                                          edge_fade: f32| {
            let safe_scale = scale.max(1e-4);
            let width_usize = width as usize;
            let height_usize = height as usize;
            let half_min = (width_usize as f32 * 0.5).min(height_usize as f32 * 0.5);
            let scaled_bezel = clamp_f32(bezel * safe_scale, 1.0, half_min.max(1.0));
            let scaled_radius = if flags & FLAG_PILL != 0 {
                half_min
            } else {
                clamp_f32(radius * safe_scale, 0.0, half_min)
            };
            let is_squircle = (flags & FLAG_SQUIRCLE) != 0 && scaled_radius > 0.0;
            let vertical = direction == DIRECTION_VERTICAL;
            let safe_fade = clamp_f32(edge_fade, 0.0, 1.0);

            let mut lut = [0.0_f32; LUT_LEN];
            let max_disp =
                build_refraction_lut(surface, scaled_bezel, thickness * safe_scale, ior, &mut lut);
            let inv_bezel = 1.0 / scaled_bezel.max(1e-4);
            let inv_max_disp = 1.0 / max_disp;

            let mut expected = vec![0u8; width_usize * height_usize * 4];
            for pixel in expected.chunks_exact_mut(4) {
                pixel.copy_from_slice(&[128, 128, 128, 255]);
            }
            let (main_len, cross_len, main_stride, cross_stride) = if vertical {
                (height_usize, width_usize, width_usize, 1)
            } else {
                (width_usize, height_usize, 1, width_usize)
            };
            let cap_end = ((scaled_radius.max(scaled_bezel) + 1.0) as usize).min(main_len / 2);
            let inv_fade = 1.0 / (cross_len as f32 * 0.5 * safe_fade - 0.5).max(1.0);
            let channel = if vertical { 1 } else { 2 };
            for cross_idx in 1..cross_len.div_ceil(2) {
                let unit_t = (cross_idx as f32 * inv_fade).min(1.0);
                let feather = quintic_smootherstep(unit_t);
                let gain = feather * inv_max_disp;
                let near = cross_idx * cross_stride;
                let far = (cross_len - 1 - cross_idx) * cross_stride;
                let q_cross = scaled_radius - (cross_idx as f32 + 0.5);
                for main_idx in 0..cap_end {
                    let q_main = scaled_radius - (main_idx as f32 + 0.5);
                    if q_main <= 0.0 && q_main <= q_cross {
                        break;
                    }
                    let (displacement, _) = eval_distance_pixel_scalar_ref(
                        q_main,
                        q_cross,
                        -1.0,
                        0.0,
                        scaled_radius,
                        scaled_bezel,
                        inv_bezel,
                        &lut,
                        gain,
                        is_squircle,
                    );
                    let low = main_idx * main_stride;
                    let high = (main_len - 1 - main_idx) * main_stride;
                    let pos_byte = encode_channel_unit(displacement);
                    let neg_byte = encode_channel_unit(-displacement);
                    expected[(near + low) * 4 + channel] = pos_byte;
                    expected[(near + high) * 4 + channel] = neg_byte;
                    if near != far {
                        expected[(far + low) * 4 + channel] = pos_byte;
                        expected[(far + high) * 4 + channel] = neg_byte;
                    }
                }
            }

            let len = generateDirectionalDisplacementBmp(
                width, height, radius, bezel, thickness, scale, ior, surface, flags, direction,
                edge_fade,
            );
            assert_eq!(len as usize, BMP_HEADER_BYTES + width_usize * height_usize * 4);
            let bmp = read_bmp_slice(len as usize);
            let actual = &bmp[BMP_HEADER_BYTES..];
            for idx in 0..actual.len() {
                assert!(
                    actual[idx].abs_diff(expected[idx]) <= 1,
                    "mismatch at byte {idx} for {width}x{height} r={radius} b={bezel} flags={flags} dir={direction} fade={edge_fade}: actual={} expected={}",
                    actual[idx],
                    expected[idx]
                );
            }
        };

        for (width, height) in [(1, 1), (2, 2), (7, 9), (16, 17), (64, 24), (25, 65), (96, 48), (64, 128)] {
            for radius in [0.0, 0.5, 4.25, 16.0, 999.0] {
                for bezel in [1.0, 4.5, 20.0, 999.0] {
                    for flags in [0, FLAG_PILL, FLAG_SQUIRCLE, FLAG_PILL | FLAG_SQUIRCLE] {
                        for direction in [DIRECTION_HORIZONTAL, DIRECTION_VERTICAL] {
                            for fade in [0.0, 0.25, 0.35, 1.0] {
                                assert_directional_matches(
                                    width,
                                    height,
                                    radius,
                                    bezel,
                                    36.0,
                                    1.0,
                                    1.55,
                                    SURFACE_CONVEX_SQUIRCLE,
                                    flags,
                                    direction,
                                    fade,
                                );
                            }
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn uniform_refraction_lut_matches_exact_snell_displacement_within_one_lsb() {
        initTables();
        for surface_id in 0..SURFACE_COUNT as i32 {
            for (bezel, thickness, ior) in [
                (14.0_f32, 48.0_f32, 1.49_f32),
                (100.0_f32, 180.0_f32, 1.55_f32),
                (4.0_f32, -16.0_f32, 1.85_f32),
            ] {
                let mut ref_lut = [0.0_f32; LUT_LEN];
                let ref_max = build_refraction_lut(surface_id, bezel, thickness, ior, &mut ref_lut);
                let cached = unsafe { &*get_or_build_refraction_lut(surface_id, bezel, thickness, ior) };
                assert!((cached.max_disp - ref_max).abs() / ref_max < 1e-5);
                let scale_q = 127.5 / ref_max;
                let eta = 1.0 / ior;
                for step in 0..=400 {
                    let depth_t = step as f32 / 400.0;
                    let (height, slope) = eval_surface_height_and_slope(surface_id, depth_t);
                    let norm = sqrt_f32(1.0 + slope * slope);
                    let sin_i = slope / norm;
                    let cos_i = 1.0 / norm;
                    let sin_t = clamp_f32(eta * sin_i, -0.999, 0.999);
                    let cos_t = sqrt_f32((1.0 - sin_t * sin_t).max(1e-6));
                    let fade = clamp_f32((depth_t - 0.90) * 10.0, 0.0, 1.0);
                    let taper = 1.0 - fade * fade * (3.0 - 2.0 * fade);
                    let unit_tan =
                        ((sin_i * cos_t - cos_i * sin_t) / (cos_i * cos_t + sin_i * sin_t).max(1e-4))
                            * taper;
                    let exact_q = (bezel * height + thickness) * unit_tan * scale_q;
                    let sampled_q = sample_disp_q_table(&cached.disp_q_table, depth_t);
                    assert!(
                        (sampled_q - exact_q).abs() <= 0.5,
                        "surface {surface_id} b={bezel} th={thickness} ior={ior} t={depth_t}: sampled_q={sampled_q}, exact_q={exact_q}"
                    );
                }
            }
        }

        unsafe {
            let entry_a = get_or_build_refraction_lut(SURFACE_CONVEX_SQUIRCLE, 14.0, 48.0, 1.49);
            let max_a = (*entry_a).max_disp;
            let sample_a = (*entry_a).disp_q_table[256];
            for idx in 1..=(REFRACTION_CACHE_SLOTS + 2) {
                let extra = get_or_build_refraction_lut(
                    SURFACE_CONVEX_CIRCLE,
                    10.0 + idx as f32 * 3.0,
                    20.0 + idx as f32 * 5.0,
                    1.5,
                );
                assert!((*extra).max_disp > 0.0);
            }
            let rebuilt_a =
                get_or_build_refraction_lut(SURFACE_CONVEX_SQUIRCLE, 14.0, 48.0, 1.49);
            assert_eq!((*rebuilt_a).max_disp.to_bits(), max_a.to_bits());
            assert_eq!((*rebuilt_a).disp_q_table[256].to_bits(), sample_a.to_bits());
        }
    }

    #[test]
    fn buffer_hygiene_prevents_stale_pixel_bleed_across_consecutive_calls() {
        initTables();
        let orb_len = generateDisplacementBmp(
            128,
            128,
            64.0,
            64.0,
            120.0,
            1.0,
            1.65,
            SURFACE_CONVEX_SQUIRCLE,
            FLAG_PILL | FLAG_SQUIRCLE,
        );
        assert_eq!(orb_len, 64 + 128 * 128 * 4);

        for (radius, bezel, flags) in [
            (0.0, 1.0, 0),
            (6.0, 2.0, FLAG_SQUIRCLE),
            (18.0, 4.0, 0),
            (32.0, 8.0, FLAG_SQUIRCLE),
        ] {
            assert_matches_scalar(
                96,
                96,
                radius,
                bezel,
                40.0,
                1.0,
                1.49,
                SURFACE_CONVEX_SQUIRCLE,
                flags,
            );
        }

        let wide_dir = generateDirectionalDisplacementBmp(
            1400,
            40,
            16.0,
            12.0,
            48.0,
            1.0,
            1.6,
            SURFACE_CONVEX_SQUIRCLE,
            FLAG_SQUIRCLE,
            DIRECTION_VERTICAL,
            0.5,
        );
        assert_eq!(wide_dir, 64 + 1400 * 40 * 4);
        assert_matches_scalar(24, 24, 6.0, 4.0, 24.0, 1.0, 1.49, SURFACE_CONVEX_CIRCLE, 0);
    }

    #[test]
    fn d4_octant_tiled_corner_bands_match_scalar_at_all_tile_boundaries() {
        for (width, height) in [(41, 41), (44, 44), (99, 57), (128, 128)] {
            for radius in [4.0, 7.5, 8.0, 13.0, 16.0, 17.0, 20.0, 999.0] {
                for bezel in [3.0, 9.0, 999.0] {
                    for flags in [0, FLAG_SQUIRCLE, FLAG_PILL | FLAG_SQUIRCLE] {
                        assert_matches_scalar(
                            width,
                            height,
                            radius,
                            bezel,
                            48.0,
                            1.0,
                            1.49,
                            SURFACE_CONVEX_SQUIRCLE,
                            flags,
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn monotonic_arc_sweep_encloses_analytical_bounds_and_active_corner_pixels() {
        for radius in [4.0_f32, 7.5, 16.0, 27.3, 44.0] {
            for bezel in [2.0_f32, 8.5, 22.0, 60.0] {
                let clamped_bezel = bezel.min(radius);
                for is_squircle in [false, true] {
                    let limit_end = (radius.ceil() as usize) + 2;
                    let (outer_limit, inner_limit, has_inner) =
                        compute_arc_limits(radius, clamped_bezel, is_squircle);
                    let mut sweep = MonotonicArcSweep::new(
                        radius,
                        outer_limit,
                        inner_limit,
                        has_inner,
                        is_squircle,
                        limit_end,
                    );
                    let rows = radius.ceil() as usize;
                    for row_idx in 0..rows {
                        let q_fixed = radius - (row_idx as f32 + 0.5);
                        if q_fixed <= 0.0 {
                            break;
                        }
                        let (sweep_start, sweep_end) = sweep.step(q_fixed);
                        let (exact_start, exact_end) = corner_arc_bounds(
                            q_fixed,
                            radius,
                            outer_limit,
                            inner_limit,
                            has_inner,
                            is_squircle,
                            limit_end,
                        );
                        assert!(
                            sweep_start <= exact_start && sweep_end >= exact_end,
                            "sweep [{sweep_start}, {sweep_end}) did not enclose exact [{exact_start}, {exact_end}) for r={radius}, b={clamped_bezel}, sq={is_squircle}, row={row_idx}"
                        );
                        assert!(
                            exact_start.abs_diff(sweep_start) <= 1 && sweep_end.abs_diff(exact_end) <= 1,
                            "sweep drifted by >1px: sweep [{sweep_start}, {sweep_end}) vs exact [{exact_start}, {exact_end})"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn init_tables_factorized_surfaces_and_cache_key_normalization_stay_exact() {
        initTables();
        let surface_lut = unsafe { &*surface_lut_ptr() };
        let inv_steps = 1.0 / ((LUT_LEN - 1) as f32);
        for step_index in 0..LUT_LEN {
            let duffy_s = (step_index as f32) * inv_steps;
            let depth_t = duffy_s * duffy_s;
            for surface_id in 0..SURFACE_COUNT as i32 {
                let (expected_h, expected_slope) =
                    eval_surface_height_and_slope(surface_id, depth_t);
                let (expected_sin, expected_cos) = normalize_slope_sin_cos(expected_slope);
                let idx = surface_id as usize;
                assert!(
                    (surface_lut.height[idx][step_index] - expected_h).abs() <= 1e-6,
                    "height mismatch surface={surface_id} step={step_index}"
                );
                assert!(
                    (surface_lut.sin_i[idx][step_index] - expected_sin).abs() <= 1e-6,
                    "sin_i mismatch surface={surface_id} step={step_index}"
                );
                assert!(
                    (surface_lut.cos_i[idx][step_index] - expected_cos).abs() <= 1e-6,
                    "cos_i mismatch surface={surface_id} step={step_index}"
                );
            }
        }

        unsafe {
            let neg_zero = get_or_build_refraction_lut(SURFACE_CONVEX_SQUIRCLE, 12.0, -0.0, 0.85);
            let pos_zero = get_or_build_refraction_lut(SURFACE_CONVEX_SQUIRCLE, 12.0, 0.0, 1.01);
            assert!(core::ptr::eq(neg_zero, pos_zero));
            let neg_ior_basis = get_or_build_optical_basis(SURFACE_LINEAR, 0.5);
            let min_ior_basis = get_or_build_optical_basis(SURFACE_LINEAR, 1.01);
            assert!(core::ptr::eq(neg_ior_basis, min_ior_basis));
        }
    }

    #[test]
    fn refraction_cache_reuses_scale_invariant_lut_with_bit_exact_peak() {
        initTables();
        for surface_id in 0..SURFACE_COUNT as i32 {
            unsafe {
                let slot_1x = get_or_build_refraction_lut(surface_id, 14.0, 48.0, 1.55);
                let max_1x = (*slot_1x).max_disp;
                let sample_1x = (*slot_1x).disp_q_table[180];

                let slot_2x = get_or_build_refraction_lut(surface_id, 28.0, 96.0, 1.55);
                assert!(core::ptr::eq(slot_1x, slot_2x));
                assert_eq!((*slot_2x).disp_q_table[180].to_bits(), sample_1x.to_bits());

                let mut ref_lut = [0.0_f32; LUT_LEN];
                let ref_max_2x = build_refraction_lut(surface_id, 28.0, 96.0, 1.55, &mut ref_lut);
                assert_eq!((*slot_2x).max_disp.to_bits(), ref_max_2x.to_bits());
                assert!(((*slot_2x).max_disp - max_1x * 2.0).abs() / ref_max_2x < 1e-6);
            }
        }
    }
}
