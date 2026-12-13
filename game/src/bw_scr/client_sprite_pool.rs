//! Sprite and image records for what only the local client draws: fog sprites, and the pylon power
//! fields that local UI code makes for pylons that have none.
//!
//! SC:R takes those from the same free lists the simulation allocates from. How many exist depends
//! on what each client sees, selects and has set, so near a pool's limit the simulation's own
//! allocations succeed on one client and fail on another. With this pool in use they come from
//! records of their own instead, which leaves the shared free lists and the synced random number
//! generator functions of the simulation alone.
//!
//! The private records live in the sprite and image pool vectors' own allocations, past the largest
//! length SC:R ever gives those vectors: every stock loop over a pool is bounded by its length, so
//! none of them reaches the private records, while everything that copies a pool vector's whole
//! capacity (rollback snapshots, replay keyframes) carries them along. The first record of each
//! private tail is reserved to hold that list's first and last pointers, so those travel with the
//! records too.
//!
//! Stock code allocates and frees through the four free list globals. While a window
//! ([`PoolWindow`]) is open those globals hold the private lists' heads instead, so the stock
//! functions that only make or remove client-only sprites run inside one and allocate from, or free
//! to, the private lists without knowing it.

use std::mem::size_of;
use std::ptr::{self, null_mut};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};

use scr_analysis::{VirtualAddress, scarf};

use super::{BwScr, Value, hooks, scr};
use crate::app_messages::GameSetupInfo;
use crate::bw;
#[cfg(debug_assertions)]
use crate::bw::Bw;
use crate::bw::list::{BwListEntry, LinkedList};
use crate::game_thread;
use crate::replay::LogicFix;
use crate::rollback::ranges::CAPACITY_MASK;

/// Where the private sprite records start in the sprite pool vector: its extended limit, the largest
/// length SC:R gives it.
const SPRITE_TAIL_START: usize = 5000;
/// Where the private image records start in the image pool vector: its extended limit, the largest
/// length SC:R gives it.
const IMAGE_TAIL_START: usize = 10000;
/// Private sprite records reserved past [`SPRITE_TAIL_START`].
const PRIVATE_SPRITES: usize = 1200;
/// Private image records reserved past [`IMAGE_TAIL_START`].
const PRIVATE_IMAGES: usize = 4000;
/// Element capacity the sprite pool vector is given: the shared records, the record holding the
/// private list's heads, and the private records.
const SPRITE_POOL_CAPACITY: usize = SPRITE_TAIL_START + 1 + PRIVATE_SPRITES;
/// Element capacity the image pool vector is given, laid out as [`SPRITE_POOL_CAPACITY`] is.
const IMAGE_POOL_CAPACITY: usize = IMAGE_TAIL_START + 1 + PRIVATE_IMAGES;

// A sprite's draw order key holds the low 13 bits of its index, so every index has to fit in them.
const _: () = assert!(SPRITE_POOL_CAPACITY <= 0x2000);
const _: () = assert!(size_of::<scr::Sprite>() >= size_of::<ListHeads<scr::Sprite>>());
const _: () = assert!(size_of::<bw::Image>() >= size_of::<ListHeads<bw::Image>>());
// The audit reads a pylon's power field and its link in the pylon list straight off the unit.
#[cfg(target_arch = "x86_64")]
const _: () = assert!(
    std::mem::offset_of!(bw::Unit, unit_specific2) == 0x128
        && std::mem::offset_of!(bw::Unit, rally_pylon) == 0x170
);
#[cfg(target_arch = "x86")]
const _: () = assert!(
    std::mem::offset_of!(bw::Unit, unit_specific2) == 0xd0
        && std::mem::offset_of!(bw::Unit, rally_pylon) == 0xf8
);

/// Whether `index` is a sprite pool index in the private tail, past every index a shared record
/// can have.
pub(super) fn is_private_sprite_index(index: usize) -> bool {
    (SPRITE_TAIL_START + 1..SPRITE_POOL_CAPACITY).contains(&index)
}

/// Whether `index` is an image pool index in the private tail, past every index a shared record
/// can have.
pub(super) fn is_private_image_index(index: usize) -> bool {
    (IMAGE_TAIL_START + 1..IMAGE_POOL_CAPACITY).contains(&index)
}

/// What the reserved first record of a private tail holds: the private free list's ends.
#[repr(C)]
struct ListHeads<T> {
    first: *mut T,
    last: *mut T,
}

/// The private records of one pool, in the tail of its vector's allocation.
pub(super) struct PrivateRecords<T> {
    /// The reserved record holding the free list's ends. The private records follow it.
    heads: *mut ListHeads<T>,
    /// How many private records are in use this game.
    count: usize,
}

impl<T> Clone for PrivateRecords<T> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<T> Copy for PrivateRecords<T> {}

impl<T: BwListEntry> PrivateRecords<T> {
    /// The private records of the pool vector whose elements start at `data`: the reserved record
    /// at `tail_start` and `count` records after it.
    fn at(data: *mut T, tail_start: usize, count: usize) -> PrivateRecords<T> {
        PrivateRecords {
            heads: data.wrapping_add(tail_start) as *mut ListHeads<T>,
            count,
        }
    }

    fn first_record(&self) -> *mut T {
        (self.heads as *mut T).wrapping_add(1)
    }

    /// Whether `record` is one of the private records.
    pub(super) fn contains(&self, record: *const T) -> bool {
        let offset = (record as usize).wrapping_sub(self.first_record() as usize);
        offset < self.count * size_of::<T>() && offset.is_multiple_of(size_of::<T>())
    }

    /// Every private record, free or not.
    pub(super) fn records(self) -> impl Iterator<Item = *mut T> {
        let first = self.first_record();
        (0..self.count).map(move |i| first.wrapping_add(i))
    }

    /// The private free list.
    pub(super) unsafe fn free_list(&self) -> LinkedList<T> {
        unsafe {
            LinkedList {
                start: &raw mut (*self.heads).first,
                end: &raw mut (*self.heads).last,
            }
        }
    }

    /// Puts every private record on the free list in record order, after `init` has reset it
    /// (`init` gets the record and its position among the private records).
    unsafe fn rebuild(&self, mut init: impl FnMut(*mut T, usize)) {
        unsafe {
            let list = self.free_list();
            *list.start = null_mut();
            *list.end = null_mut();
            for (i, record) in self.records().enumerate() {
                init(record, i);
                list.append(record);
            }
        }
    }

    unsafe fn is_exhausted(&self) -> bool {
        unsafe { (*self.heads).first.is_null() }
    }

    /// How many records the free list holds, checking that each of them is a private record.
    unsafe fn checked_free_count(&self, name: &str) -> Result<usize, String> {
        unsafe {
            let first = *self.free_list().start;
            walk_free_list(name, first, self.count, |record| self.contains(record))
        }
    }
}

/// The private sprite and image records.
#[derive(Copy, Clone)]
pub(super) struct PrivatePools {
    pub(super) sprites: PrivateRecords<scr::Sprite>,
    pub(super) images: PrivateRecords<bw::Image>,
}

/// The free list globals the simulation allocates sprites and images through.
#[derive(Copy, Clone)]
struct FreeListGlobals {
    sprites: LinkedList<scr::Sprite>,
    images: LinkedList<bw::Image>,
}

/// The pool whose private records ran out.
#[derive(Copy, Clone)]
pub(super) enum PoolKind {
    Sprites,
    Images,
}

impl PoolKind {
    fn record_name(self) -> &'static str {
        match self {
            PoolKind::Sprites => "sprite",
            PoolKind::Images => "image",
        }
    }
}

/// The pool's per-process state, and what it hooks.
pub(super) struct ClientSpritePool {
    analysis: ClientSpritePoolAnalysis,
    /// Address of the sprite pool's reserved head record while the private records are in use
    /// this game, 0 while they aren't.
    sprite_heads: AtomicUsize,
    /// Address of the image pool's reserved head record, as `sprite_heads`.
    image_heads: AtomicUsize,
    /// How many private sprite records are in use this game.
    sprite_count: AtomicUsize,
    /// How many private image records are in use this game.
    image_count: AtomicUsize,
    /// How many windows are open, nested in one another.
    window_depth: AtomicU32,
    /// How many `add_pylon_aura` calls are running, nested in one another.
    add_pylon_aura_depth: AtomicU32,
    /// How many times this game each pool's private records were found to have run out.
    sprites_ran_out: AtomicU32,
    images_ran_out: AtomicU32,
    /// Whether this game's line about the pool has been logged, which a replay starting over
    /// doesn't repeat.
    game_logged: AtomicBool,
    /// The most private records seen in use at once this game, sprites and images.
    #[cfg(debug_assertions)]
    high_water: (AtomicUsize, AtomicUsize),
}

impl ClientSpritePool {
    pub(super) fn new(analysis: ClientSpritePoolAnalysis) -> ClientSpritePool {
        ClientSpritePool {
            analysis,
            sprite_heads: AtomicUsize::new(0),
            image_heads: AtomicUsize::new(0),
            sprite_count: AtomicUsize::new(0),
            image_count: AtomicUsize::new(0),
            window_depth: AtomicU32::new(0),
            add_pylon_aura_depth: AtomicU32::new(0),
            sprites_ran_out: AtomicU32::new(0),
            images_ran_out: AtomicU32::new(0),
            game_logged: AtomicBool::new(false),
            #[cfg(debug_assertions)]
            high_water: (AtomicUsize::new(0), AtomicUsize::new(0)),
        }
    }

    /// The sprite and image pool vectors, each `None` where the analysis did not find it.
    pub(super) unsafe fn pool_vectors(
        &self,
    ) -> (Option<*mut scr::BwVector>, Option<*mut scr::BwVector>) {
        unsafe {
            (
                self.analysis.sprites.as_ref().map(|x| x.resolve()),
                self.analysis.images.as_ref().map(|x| x.resolve()),
            )
        }
    }

    /// The private records, while they are in use this game.
    pub(super) fn private_pools(&self) -> Option<PrivatePools> {
        let sprite_heads = self.sprite_heads.load(Ordering::Relaxed);
        let image_heads = self.image_heads.load(Ordering::Relaxed);
        if sprite_heads == 0 || image_heads == 0 {
            return None;
        }
        Some(PrivatePools {
            sprites: PrivateRecords {
                heads: sprite_heads as *mut _,
                count: self.sprite_count.load(Ordering::Relaxed),
            },
            images: PrivateRecords {
                heads: image_heads as *mut _,
                count: self.image_count.load(Ordering::Relaxed),
            },
        })
    }

    fn activate(&self, pools: PrivatePools) {
        self.sprite_count
            .store(pools.sprites.count, Ordering::Relaxed);
        self.image_count
            .store(pools.images.count, Ordering::Relaxed);
        self.sprite_heads
            .store(pools.sprites.heads as usize, Ordering::Relaxed);
        self.image_heads
            .store(pools.images.heads as usize, Ordering::Relaxed);
    }

    fn deactivate(&self) {
        self.sprite_heads.store(0, Ordering::Relaxed);
        self.image_heads.store(0, Ordering::Relaxed);
    }

    /// Opens a window, in which the free list globals hold the private lists' heads. Only the
    /// outermost of nested windows swaps them.
    unsafe fn open_window(&self, globals: FreeListGlobals, pools: PrivatePools) -> PoolWindow<'_> {
        unsafe {
            let outermost = self.window_depth.fetch_add(1, Ordering::Relaxed) == 0;
            let stashed = outermost.then(|| StashedHeads {
                sprites: swap_in(globals.sprites, pools.sprites.free_list()),
                images: swap_in(globals.images, pools.images.free_list()),
            });
            PoolWindow {
                pool: self,
                globals,
                pools,
                stashed,
            }
        }
    }

    /// Notes that `kind`'s private records ran out, warning on the first time this game and then
    /// at every doubling of the count.
    pub(super) fn note_exhausted(&self, kind: PoolKind) {
        let counter = match kind {
            PoolKind::Sprites => &self.sprites_ran_out,
            PoolKind::Images => &self.images_ran_out,
        };
        let times = counter.fetch_add(1, Ordering::Relaxed).wrapping_add(1);
        if times.is_power_of_two() {
            warn!(
                "Client-only sprite pool: the private {} records ran out, {times} so far this \
                 game; fog sprites or pylon power fields go undrawn",
                kind.record_name(),
            );
        }
    }
}

/// The shared lists' ends the outermost window stashed while the private ones are in the globals.
struct StashedHeads {
    sprites: (*mut scr::Sprite, *mut scr::Sprite),
    images: (*mut bw::Image, *mut bw::Image),
}

/// While this lives the free list globals hold the private lists, unless an enclosing window
/// already put them there. Dropping the outermost window stores the globals back as the private
/// lists and puts the shared lists back in them.
pub(super) struct PoolWindow<'a> {
    pool: &'a ClientSpritePool,
    globals: FreeListGlobals,
    pools: PrivatePools,
    stashed: Option<StashedHeads>,
}

impl Drop for PoolWindow<'_> {
    fn drop(&mut self) {
        self.pool.window_depth.fetch_sub(1, Ordering::Relaxed);
        let Some(stashed) = self.stashed.take() else {
            return;
        };
        unsafe {
            swap_out(
                self.globals.sprites,
                self.pools.sprites.free_list(),
                stashed.sprites,
            );
            swap_out(
                self.globals.images,
                self.pools.images.free_list(),
                stashed.images,
            );
        }
    }
}

/// Puts `private`'s ends in `global`, returning what `global` held.
unsafe fn swap_in<T>(global: LinkedList<T>, private: LinkedList<T>) -> (*mut T, *mut T) {
    unsafe {
        let stashed = (*global.start, *global.end);
        *global.start = *private.start;
        *global.end = *private.end;
        stashed
    }
}

/// Stores `global`'s ends back as `private`'s and puts `stashed` back in `global`.
unsafe fn swap_out<T>(global: LinkedList<T>, private: LinkedList<T>, stashed: (*mut T, *mut T)) {
    unsafe {
        *private.start = *global.start;
        *private.end = *global.end;
        *global.start = stashed.0;
        *global.end = stashed.1;
    }
}

/// Sets the synced random number generator's enable flag to 0 while this lives, which keeps the
/// generator's seed and draw counts as they are through any draw, and restores the flag after.
struct SyncedRngDisabled<'a> {
    enable: &'a Value<u32>,
    previous: u32,
}

impl<'a> SyncedRngDisabled<'a> {
    unsafe fn new(enable: &'a Value<u32>) -> SyncedRngDisabled<'a> {
        unsafe {
            let previous = enable.resolve();
            enable.write(0);
            SyncedRngDisabled { enable, previous }
        }
    }
}

impl Drop for SyncedRngDisabled<'_> {
    fn drop(&mut self) {
        unsafe { self.enable.write(self.previous) };
    }
}

/// Walks a free list starting at `first`, checking each record with `belongs`. Returns how many
/// records it holds, or what is wrong with it: a record that doesn't belong, or more than `limit`
/// records (a list that loops).
unsafe fn walk_free_list<T: BwListEntry>(
    name: &str,
    first: *mut T,
    limit: usize,
    belongs: impl Fn(*mut T) -> bool,
) -> Result<usize, String> {
    unsafe {
        let mut count = 0;
        let mut record = first;
        while !record.is_null() {
            if !belongs(record) {
                return Err(format!(
                    "{name} free list holds record {record:p} at position {count}, which \
                     doesn't belong on it"
                ));
            }
            count += 1;
            if count > limit {
                return Err(format!(
                    "{name} free list holds more than its {limit} records"
                ));
            }
            record = *T::next(record);
        }
        Ok(count)
    }
}

/// What owns a client-only sprite the audit counts as in use.
#[cfg(debug_assertions)]
#[derive(Copy, Clone, Debug)]
enum SpriteOwner {
    FogSprite,
    PylonAura,
}

/// One pool vector's shared records: `[data, data + length)`.
#[cfg(debug_assertions)]
struct SharedRecords<T> {
    data: *mut T,
    length: usize,
}

#[cfg(debug_assertions)]
impl<T> SharedRecords<T> {
    fn contains(&self, record: *const T) -> bool {
        let offset = (record as usize).wrapping_sub(self.data as usize);
        offset < self.length * size_of::<T>() && offset.is_multiple_of(size_of::<T>())
    }
}

/// Private records the audit found in use, sprites and images.
#[cfg(debug_assertions)]
struct PrivateInUse {
    sprites: usize,
    images: usize,
}

/// Checks that every record on a shared free list is a shared record, every record on a private
/// free list is a private record, and that each pool's private records are all either free or in
/// use by one of `in_use` (every fog sprite, and every pylon's power field). Every fog sprite must
/// be a private record; a power field may be either, as the simulation makes its own from the
/// shared records. A private sprite's images must not be shared records.
#[cfg(debug_assertions)]
unsafe fn audit(
    globals: FreeListGlobals,
    shared_sprites: SharedRecords<scr::Sprite>,
    shared_images: SharedRecords<bw::Image>,
    pools: PrivatePools,
    in_use: impl Iterator<Item = (*mut scr::Sprite, SpriteOwner)>,
) -> Result<PrivateInUse, String> {
    unsafe {
        walk_free_list(
            "Shared sprite",
            *globals.sprites.start,
            shared_sprites.length,
            |record| shared_sprites.contains(record),
        )?;
        walk_free_list(
            "Shared image",
            *globals.images.start,
            shared_images.length,
            |record| shared_images.contains(record),
        )?;
        let free_sprites = pools.sprites.checked_free_count("Private sprite")?;
        let free_images = pools.images.checked_free_count("Private image")?;
        let mut used = PrivateInUse {
            sprites: 0,
            images: 0,
        };
        for (sprite, owner) in in_use {
            if !pools.sprites.contains(sprite) {
                if matches!(owner, SpriteOwner::FogSprite) {
                    return Err(format!(
                        "Fog sprite {sprite:p} is on a shared sprite record"
                    ));
                }
                continue;
            }
            used.sprites += 1;
            let mut image = (*sprite).first_image;
            while !image.is_null() {
                if pools.images.contains(image) {
                    used.images += 1;
                } else if shared_images.contains(image) {
                    return Err(format!(
                        "{owner:?} sprite {sprite:p} is a private record but its image \
                         {image:p} is a shared one"
                    ));
                }
                // Any other image is from the selection circle and health bar pools: a fog sprite
                // carries a circle while a click on it makes it flash.
                image = (*image).next;
            }
        }
        if free_sprites + used.sprites != pools.sprites.count {
            return Err(format!(
                "Private sprites: {free_sprites} free and {} in use of {}",
                used.sprites, pools.sprites.count,
            ));
        }
        if free_images + used.images != pools.images.count {
            return Err(format!(
                "Private images: {free_images} free and {} in use of {}",
                used.images, pools.images.count,
            ));
        }
        Ok(used)
    }
}

/// Environment variable that has a game use fewer private records than are reserved, as
/// `<sprites>,<images>`, so that running out of them can be tried. Debug builds only.
#[cfg(debug_assertions)]
const POOL_SIZE_ENV_VAR: &str = "SB_CLIENT_SPRITE_POOL_SIZE";

/// `<sprites>,<images>`, each capped at what is reserved.
#[cfg(debug_assertions)]
fn parse_pool_size(value: &str) -> Option<(usize, usize)> {
    let (sprites, images) = value.split_once(',')?;
    let sprites: usize = sprites.trim().parse().ok()?;
    let images: usize = images.trim().parse().ok()?;
    Some((sprites.min(PRIVATE_SPRITES), images.min(PRIVATE_IMAGES)))
}

/// Environment variable that has a game call one of StarCraft's two functions that make power
/// fields for pylons left without one, as `<show|refresh>:<frame>[,...]`, each once its frame has
/// been stepped. Only the building placement UI calls them, which a replay never shows, so this
/// is how a replay gets to try them. Debug builds only.
#[cfg(debug_assertions)]
const AURA_CALL_ENV_VAR: &str = "SB_CLIENT_SPRITE_POOL_AURA_CALL";

#[cfg(debug_assertions)]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
enum AuraCall {
    Show,
    Refresh,
}

/// `<show|refresh>:<frame>[,...]`.
#[cfg(debug_assertions)]
fn parse_aura_calls(value: &str) -> Option<Vec<(AuraCall, u32)>> {
    value
        .split(',')
        .map(|call| {
            let (which, frame) = call.split_once(':')?;
            let which = match which.trim() {
                "show" => AuraCall::Show,
                "refresh" => AuraCall::Refresh,
                _ => return None,
            };
            Some((which, frame.trim().parse().ok()?))
        })
        .collect()
}

/// How many private sprite and image records a game uses.
fn private_record_counts() -> (usize, usize) {
    #[cfg(debug_assertions)]
    {
        static FORCED: std::sync::OnceLock<Option<(usize, usize)>> = std::sync::OnceLock::new();
        let forced = *FORCED.get_or_init(|| {
            let value = std::env::var(POOL_SIZE_ENV_VAR).ok()?;
            let counts = parse_pool_size(&value);
            match counts {
                Some((sprites, images)) => {
                    warn!("{POOL_SIZE_ENV_VAR}: using {sprites} private sprites, {images} images")
                }
                None => error!("{POOL_SIZE_ENV_VAR}={value:?} is not `<sprites>,<images>`"),
            }
            counts
        });
        if let Some(counts) = forced {
            return counts;
        }
    }
    (PRIVATE_SPRITES, PRIVATE_IMAGES)
}

/// What the pool hooks and reads, each `None` where the analysis did not find it, which leaves the
/// pool unavailable.
pub(super) struct ClientSpritePoolAnalysis {
    sprites: Option<Value<*mut scr::BwVector>>,
    images: Option<Value<*mut scr::BwVector>>,
    first_pylon: Option<Value<*mut bw::Unit>>,
    sprite_pool_init: Option<VirtualAddress>,
    resize_sprite_pool: Option<VirtualAddress>,
    resize_image_pool: Option<VirtualAddress>,
    duplicate_sprite: Option<VirtualAddress>,
    destroy_sprite: Option<VirtualAddress>,
    add_pylon_aura: Option<VirtualAddress>,
    show_pylon_auras: Option<VirtualAddress>,
    refresh_pylon_aura_visibility: Option<VirtualAddress>,
}

impl ClientSpritePoolAnalysis {
    pub(super) fn analyze(
        analysis: &mut scr_analysis::Analysis<'_>,
        ctx: scarf::OperandCtx<'static>,
    ) -> ClientSpritePoolAnalysis {
        ClientSpritePoolAnalysis {
            sprites: analysis.sprites().map(|op| Value::new(ctx, op)),
            images: analysis.images().map(|op| Value::new(ctx, op)),
            first_pylon: analysis.first_pylon().map(|op| Value::new(ctx, op)),
            sprite_pool_init: analysis.sprite_pool_init(),
            resize_sprite_pool: analysis.resize_sprite_pool(),
            resize_image_pool: analysis.resize_image_pool(),
            duplicate_sprite: analysis.duplicate_sprite(),
            destroy_sprite: analysis.destroy_sprite(),
            add_pylon_aura: analysis.add_pylon_aura(),
            show_pylon_auras: analysis.show_pylon_auras(),
            refresh_pylon_aura_visibility: analysis.refresh_pylon_aura_visibility(),
        }
    }

    /// The names of what the pool needs and the analysis did not find.
    fn missing(&self) -> Vec<&'static str> {
        [
            ("sprites", self.sprites.is_some()),
            ("images", self.images.is_some()),
            ("first_pylon", self.first_pylon.is_some()),
            ("sprite_pool_init", self.sprite_pool_init.is_some()),
            ("resize_sprite_pool", self.resize_sprite_pool.is_some()),
            ("resize_image_pool", self.resize_image_pool.is_some()),
            ("duplicate_sprite", self.duplicate_sprite.is_some()),
            ("destroy_sprite", self.destroy_sprite.is_some()),
            ("add_pylon_aura", self.add_pylon_aura.is_some()),
            ("show_pylon_auras", self.show_pylon_auras.is_some()),
            (
                "refresh_pylon_aura_visibility",
                self.refresh_pylon_aura_visibility.is_some(),
            ),
        ]
        .into_iter()
        .filter(|&(_, found)| !found)
        .map(|(name, _)| name)
        .collect()
    }
}

/// Whether a game uses the private records.
enum PoolDecision {
    Active(PrivatePools),
    /// The game doesn't call for them, for the reason given.
    Off(&'static str),
    /// The game calls for them but they can't be used, for the reason given.
    Unavailable(String),
}

/// The free lists ShieldBattery's own fog sprite code takes records from and returns them to.
pub(super) struct FogSpriteFreeLists {
    pub(super) sprites: LinkedList<scr::Sprite>,
    pub(super) images: LinkedList<bw::Image>,
    /// Whether these are the private lists.
    pub(super) private: bool,
}

impl BwScr {
    fn free_list_globals(&self) -> FreeListGlobals {
        unsafe {
            FreeListGlobals {
                sprites: self.free_sprites.resolve(),
                images: self.free_images.resolve(),
            }
        }
    }

    /// Opens a window if the private records are in use this game.
    fn client_sprite_window(&self) -> Option<PoolWindow<'_>> {
        let pool = &self.client_sprite_pool;
        let pools = pool.private_pools()?;
        Some(unsafe { pool.open_window(self.free_list_globals(), pools) })
    }

    /// The free lists fog sprites take their records from.
    ///
    /// Not to be called inside a window: the private lists' ends are in the free list globals
    /// then, and the ones stored with the private records are stale.
    pub(super) fn fog_sprite_free_lists(&self) -> FogSpriteFreeLists {
        debug_assert_eq!(
            self.client_sprite_pool.window_depth.load(Ordering::Relaxed),
            0,
        );
        match self.client_sprite_pool.private_pools() {
            Some(pools) => unsafe {
                FogSpriteFreeLists {
                    sprites: pools.sprites.free_list(),
                    images: pools.images.free_list(),
                    private: true,
                }
            },
            None => {
                let globals = self.free_list_globals();
                FogSpriteFreeLists {
                    sprites: globals.sprites,
                    images: globals.images,
                    private: false,
                }
            }
        }
    }

    /// The free list `sprite` goes back to: the private one for a private record, the shared one
    /// otherwise.
    pub(super) fn sprite_free_list_of(
        &self,
        sprite: *const scr::Sprite,
    ) -> LinkedList<scr::Sprite> {
        match self.client_sprite_pool.private_pools() {
            Some(pools) if pools.sprites.contains(sprite) => unsafe { pools.sprites.free_list() },
            _ => self.free_list_globals().sprites,
        }
    }

    /// The free list `image` goes back to, as [`sprite_free_list_of`](Self::sprite_free_list_of).
    pub(super) fn image_free_list_of(&self, image: *const bw::Image) -> LinkedList<bw::Image> {
        match self.client_sprite_pool.private_pools() {
            Some(pools) if pools.images.contains(image) => unsafe { pools.images.free_list() },
            _ => self.free_list_globals().images,
        }
    }

    /// The private sprite records, while they are in use this game.
    pub(super) fn private_sprite_records(&self) -> Option<PrivateRecords<scr::Sprite>> {
        self.client_sprite_pool
            .private_pools()
            .map(|pools| pools.sprites)
    }

    pub(super) fn note_client_sprite_pool_exhausted(&self, kind: PoolKind) {
        self.client_sprite_pool.note_exhausted(kind);
    }

    /// Resizes a pool vector to `count` elements through `orig`, first growing its allocation to
    /// `capacity` elements if it is smaller. SC:R only ever shrinks a pool vector by setting its
    /// length, and grows one within its allocation by zeroing up to the new length, so neither
    /// touches the private records past the largest length.
    ///
    /// Growing past the allocation moves the vector, copying only up to its length, which leaves
    /// the private records behind. SC:R calls this before the pool's init for a game, so they are
    /// rebuilt before anything uses them again, but they stop being in use until then.
    unsafe fn resize_pool_vector(
        &self,
        vector: &Value<*mut scr::BwVector>,
        name: &str,
        capacity: usize,
        first_call: &AtomicBool,
        count: u32,
        orig: unsafe extern "C" fn(u32),
    ) {
        unsafe {
            let vector = vector.resolve();
            let data = (*vector).data;
            let current = (*vector).capacity & CAPACITY_MASK;
            if !first_call.swap(true, Ordering::Relaxed) {
                info!("{name} pool capacity was {current} at its first resize, to {count}");
            }
            if current < capacity {
                orig(capacity as u32);
            }
            orig(count);
            if (*vector).data != data {
                self.client_sprite_pool.deactivate();
            }
        }
    }

    /// Runs after the sprite pool's init, which happens on every game start and every time a replay
    /// starts over: decides whether this game uses the private records and, if it does, rebuilds
    /// them all as free.
    unsafe fn after_sprite_pool_init(&self) {
        unsafe {
            let pool = &self.client_sprite_pool;
            pool.deactivate();
            let decision = self.client_sprite_pool_decision();
            if let PoolDecision::Active(pools) = decision {
                self.rebuild_private_records(pools);
                pool.activate(pools);
            }
            if pool.game_logged.swap(true, Ordering::Relaxed) {
                return;
            }
            let capacity = |vector: &Option<Value<*mut scr::BwVector>>| {
                vector
                    .as_ref()
                    .map(|x| (*x.resolve()).capacity & CAPACITY_MASK)
            };
            let capacities = (
                capacity(&pool.analysis.sprites),
                capacity(&pool.analysis.images),
            );
            match decision {
                PoolDecision::Active(pools) => info!(
                    "Client-only sprite pool in use: {} private sprites, {} private images \
                     (sprite and image pool capacities {:?})",
                    pools.sprites.count, pools.images.count, capacities,
                ),
                PoolDecision::Off(reason) => info!("Client-only sprite pool off: {reason}"),
                PoolDecision::Unavailable(reason) => {
                    error!("Client-only sprite pool unavailable: {reason}")
                }
            }
        }
    }

    unsafe fn client_sprite_pool_decision(&self) -> PoolDecision {
        unsafe {
            if !game_thread::logic_fix_active(LogicFix::ClientOnlySpritePool) {
                return PoolDecision::Off("the game logic version predates it");
            }
            if game_thread::setup_info().is_some_and(GameSetupInfo::runs_eud_triggers) {
                return PoolDecision::Off("the game runs EUD triggers");
            }
            let analysis = &self.client_sprite_pool.analysis;
            let missing = analysis.missing();
            let (Some(sprites), Some(images), true) =
                (&analysis.sprites, &analysis.images, missing.is_empty())
            else {
                return PoolDecision::Unavailable(format!(
                    "the analysis is missing {}",
                    missing.join(", ")
                ));
            };
            let sprites = sprites.resolve();
            let images = images.resolve();
            let room = |vector: *mut scr::BwVector, tail_start, capacity| {
                let current = (*vector).capacity & CAPACITY_MASK;
                match (*vector).length <= tail_start && current >= capacity {
                    true => Ok(()),
                    false => Err(format!(
                        "length {} and capacity {current}, where the private records need a \
                         length of at most {tail_start} and a capacity of {capacity}",
                        (*vector).length
                    )),
                }
            };
            if let Err(e) = room(sprites, SPRITE_TAIL_START, SPRITE_POOL_CAPACITY) {
                return PoolDecision::Unavailable(format!("the sprite pool has {e}"));
            }
            if let Err(e) = room(images, IMAGE_TAIL_START, IMAGE_POOL_CAPACITY) {
                return PoolDecision::Unavailable(format!("the image pool has {e}"));
            }
            let (sprite_count, image_count) = private_record_counts();
            PoolDecision::Active(PrivatePools {
                sprites: PrivateRecords::at(
                    (*sprites).data as *mut scr::Sprite,
                    SPRITE_TAIL_START,
                    sprite_count,
                ),
                images: PrivateRecords::at(
                    (*images).data as *mut bw::Image,
                    IMAGE_TAIL_START,
                    image_count,
                ),
            })
        }
    }

    /// Resets every private record and puts it on its free list, as the pools' inits do for the
    /// shared ones: an image is all zero, and a sprite is what the sprite pool's init leaves (whose
    /// position fields hold an encoded zero rather than zero bytes) apart from its own index.
    unsafe fn rebuild_private_records(&self, pools: PrivatePools) {
        unsafe {
            let Some(sprites) = &self.client_sprite_pool.analysis.sprites else {
                return;
            };
            // Any shared record is as the init left it, which has just run.
            let template = ptr::read((*sprites.resolve()).data as *const scr::Sprite);
            pools.sprites.rebuild(|sprite, i| {
                ptr::write(
                    sprite,
                    scr::Sprite {
                        index: (SPRITE_TAIL_START + 1 + i) as u16,
                        ..ptr::read(&template)
                    },
                );
            });
            pools
                .images
                .rebuild(|image, _| ptr::write_bytes(image, 0, 1));
        }
    }

    /// Logs how many private records the game ended with in use, and resets the per-game counts.
    pub(super) unsafe fn finish_client_sprite_pool_game(&self) {
        unsafe {
            let pool = &self.client_sprite_pool;
            pool.game_logged.store(false, Ordering::Relaxed);
            pool.sprites_ran_out.store(0, Ordering::Relaxed);
            pool.images_ran_out.store(0, Ordering::Relaxed);
            #[cfg(debug_assertions)]
            let high_water = (
                pool.high_water.0.swap(0, Ordering::Relaxed),
                pool.high_water.1.swap(0, Ordering::Relaxed),
            );
            let Some(pools) = pool.private_pools() else {
                return;
            };
            let in_use = |free: Result<usize, String>, count: usize| match free {
                Ok(free) => count.saturating_sub(free).to_string(),
                Err(e) => e,
            };
            let sprites = in_use(
                pools.sprites.checked_free_count("Private sprite"),
                pools.sprites.count,
            );
            let images = in_use(
                pools.images.checked_free_count("Private image"),
                pools.images.count,
            );
            info!(
                "Client-only sprite pool at game end: {sprites} sprites and {images} images in use"
            );
            #[cfg(debug_assertions)]
            info!(
                "Client-only sprite pool high-water marks: {} sprites, {} images",
                high_water.0, high_water.1
            );
        }
    }

    /// Makes the calls `SB_CLIENT_SPRITE_POOL_AURA_CALL` asks for at the frame that was just
    /// stepped.
    #[cfg(debug_assertions)]
    pub(super) unsafe fn call_pylon_aura_function_if_asked(&self) {
        static CALLS: std::sync::OnceLock<Vec<(AuraCall, u32)>> = std::sync::OnceLock::new();
        let calls = CALLS.get_or_init(|| {
            let Ok(value) = std::env::var(AURA_CALL_ENV_VAR) else {
                return Vec::new();
            };
            parse_aura_calls(&value).unwrap_or_else(|| {
                error!("{AURA_CALL_ENV_VAR}={value:?} is not `<show|refresh>:<frame>[,...]`");
                Vec::new()
            })
        });
        if calls.is_empty() {
            return;
        }
        unsafe {
            let frame = (*self.game()).frame_count;
            let analysis = &self.client_sprite_pool.analysis;
            for &(which, _) in calls.iter().filter(|call| call.1 == frame) {
                let address = match which {
                    AuraCall::Show => analysis.show_pylon_auras,
                    AuraCall::Refresh => analysis.refresh_pylon_aura_visibility,
                };
                let Some(address) = address else {
                    continue;
                };
                warn!("{AURA_CALL_ENV_VAR}: calling {which:?} after frame {frame}");
                let function: unsafe extern "C" fn() = std::mem::transmute(address.0 as usize);
                function();
            }
        }
    }

    /// Checks the free lists and the private records' accounting after a simulation step, and
    /// panics with what is wrong if they don't add up.
    #[cfg(debug_assertions)]
    pub(super) unsafe fn audit_client_sprite_pool(&self) {
        unsafe {
            let pool = &self.client_sprite_pool;
            let analysis = &pool.analysis;
            let (Some(pools), Some(sprites), Some(images), Some(first_pylon)) = (
                pool.private_pools(),
                &analysis.sprites,
                &analysis.images,
                &analysis.first_pylon,
            ) else {
                return;
            };
            let sprites = sprites.resolve();
            let images = images.resolve();
            let fog_sprites = self
                .fow_sprites()
                .map(|fow| (*fow).sprite as *mut scr::Sprite)
                .filter(|sprite| !sprite.is_null())
                .map(|sprite| (sprite, SpriteOwner::FogSprite));
            let mut pylon = first_pylon.resolve();
            let auras = std::iter::from_fn(move || {
                while !pylon.is_null() {
                    let aura = (*pylon).unit_specific2.pylon.aura as *mut scr::Sprite;
                    pylon = (*pylon).rally_pylon.pylon.next;
                    if !aura.is_null() {
                        return Some((aura, SpriteOwner::PylonAura));
                    }
                }
                None
            });
            let result = audit(
                self.free_list_globals(),
                SharedRecords {
                    data: (*sprites).data as *mut scr::Sprite,
                    length: (*sprites).length,
                },
                SharedRecords {
                    data: (*images).data as *mut bw::Image,
                    length: (*images).length,
                },
                pools,
                fog_sprites.chain(auras),
            );
            match result {
                Ok(used) => {
                    pool.high_water.0.fetch_max(used.sprites, Ordering::Relaxed);
                    pool.high_water.1.fetch_max(used.images, Ordering::Relaxed);
                }
                Err(e) => panic!("Client-only sprite pool audit failed: {e}"),
            }
        }
    }

    /// Installs the hooks the pool works through. Each one leaves the hooked function as it is
    /// while the private records aren't in use.
    pub(super) unsafe fn install_client_sprite_pool_hooks(
        &'static self,
        exe: &mut whack::ModulePatcher<'_>,
        base: usize,
    ) {
        unsafe {
            let analysis = &self.client_sprite_pool.analysis;
            let missing = analysis.missing();
            if !missing.is_empty() {
                warn!(
                    "Client-only sprite pool can't be used: the analysis is missing {}",
                    missing.join(", ")
                );
            }
            let offset = |address: VirtualAddress| address.0 as usize - base;

            if let (Some(address), Some(vector)) = (analysis.resize_sprite_pool, &analysis.sprites)
            {
                static FIRST_CALL: AtomicBool = AtomicBool::new(false);
                exe.hook_closure_address(
                    hooks::ResizeSpritePool,
                    move |count, orig| {
                        self.resize_pool_vector(
                            vector,
                            "Sprite",
                            SPRITE_POOL_CAPACITY,
                            &FIRST_CALL,
                            count,
                            orig,
                        )
                    },
                    offset(address),
                );
            }
            if let (Some(address), Some(vector)) = (analysis.resize_image_pool, &analysis.images) {
                static FIRST_CALL: AtomicBool = AtomicBool::new(false);
                exe.hook_closure_address(
                    hooks::ResizeImagePool,
                    move |count, orig| {
                        self.resize_pool_vector(
                            vector,
                            "Image",
                            IMAGE_POOL_CAPACITY,
                            &FIRST_CALL,
                            count,
                            orig,
                        )
                    },
                    offset(address),
                );
            }
            if let Some(address) = analysis.sprite_pool_init {
                exe.hook_closure_address(
                    hooks::SpritePoolInit,
                    move |orig| {
                        orig();
                        self.after_sprite_pool_init();
                    },
                    offset(address),
                );
            }
            // Makes a stock fog sprite. Making it runs the Init script of the sprite's default
            // image, which may draw from the synced random number generator; the fog sprite's
            // images are never stepped again, so the draw only ever happened on the clients that
            // lost sight of the unit.
            if let Some(address) = analysis.duplicate_sprite {
                exe.hook_closure_address(
                    hooks::DuplicateSprite,
                    move |sprite, orig| {
                        let Some(pools) = self.client_sprite_pool.private_pools() else {
                            return orig(sprite);
                        };
                        let duplicate = self.run_in_client_sprite_window(|| orig(sprite));
                        if duplicate.is_null() {
                            // A sprite with no free record fails outright; one that got a record
                            // and then no image gives the record back.
                            let kind = match pools.sprites.is_exhausted() {
                                true => PoolKind::Sprites,
                                false => PoolKind::Images,
                            };
                            self.client_sprite_pool.note_exhausted(kind);
                        }
                        duplicate
                    },
                    offset(address),
                );
            }
            // Removes a fog sprite, a pylon's power field, or a sprite whose making failed partway.
            if let Some(address) = analysis.destroy_sprite {
                exe.hook_closure_address(
                    hooks::DestroySprite,
                    move |sprite, orig| {
                        let private = self
                            .private_sprite_records()
                            .is_some_and(|records| records.contains(sprite));
                        let _window = match private {
                            true => self.client_sprite_window(),
                            false => None,
                        };
                        orig(sprite);
                    },
                    offset(address),
                );
            }
            // Local UI code (selection, building placement), which makes power fields for the
            // pylons that have none. Their Init scripts run as they are made, so the synced
            // random number generator is kept from drawing as well.
            if let Some(address) = analysis.show_pylon_auras {
                exe.hook_closure_address(
                    hooks::ShowPylonAuras,
                    move |orig| self.run_in_client_sprite_window(|| orig()),
                    offset(address),
                );
            }
            if let Some(address) = analysis.refresh_pylon_aura_visibility {
                exe.hook_closure_address(
                    hooks::RefreshPylonAuraVisibility,
                    move |orig| self.run_in_client_sprite_window(|| orig()),
                    offset(address),
                );
            }
            // The simulation's pylon order calls this for a finished pylon, which makes its power
            // field from the shared records on every client. For the local player's selected
            // pylon it then calls itself for the local player's other pylons left without one,
            // which only this client does: those calls run in a window.
            if let Some(address) = analysis.add_pylon_aura {
                exe.hook_closure_address(
                    hooks::AddPylonAura,
                    move |unit, orig| {
                        let depth = &self.client_sprite_pool.add_pylon_aura_depth;
                        if depth.fetch_add(1, Ordering::Relaxed) == 0 {
                            let result = orig(unit);
                            depth.fetch_sub(1, Ordering::Relaxed);
                            return result;
                        }
                        let result = self.run_in_client_sprite_window(|| orig(unit));
                        depth.fetch_sub(1, Ordering::Relaxed);
                        result
                    },
                    offset(address),
                );
            }
        }
    }

    /// Runs `f` in a window with the synced random number generator kept from drawing, if the
    /// private records are in use this game, or just runs it otherwise.
    unsafe fn run_in_client_sprite_window<R>(&self, f: impl FnOnce() -> R) -> R {
        unsafe {
            let Some(_window) = self.client_sprite_window() else {
                return f();
            };
            let _rng = SyncedRngDisabled::new(&self.enable_rng);
            f()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fake pool vector allocation with room for `shared` records and a private tail of `count`.
    fn fake_records<T>(shared: usize, count: usize) -> Vec<T> {
        let len = shared + 1 + count;
        let mut records = Vec::with_capacity(len);
        unsafe {
            ptr::write_bytes(records.as_mut_ptr(), 0, len);
            records.set_len(len);
        }
        records
    }

    struct FakeGlobals {
        sprites: [*mut scr::Sprite; 2],
        images: [*mut bw::Image; 2],
    }

    impl FakeGlobals {
        fn lists(&mut self) -> FreeListGlobals {
            FreeListGlobals {
                sprites: LinkedList {
                    start: &mut self.sprites[0],
                    end: &mut self.sprites[1],
                },
                images: LinkedList {
                    start: &mut self.images[0],
                    end: &mut self.images[1],
                },
            }
        }
    }

    /// Takes the first record off `list` for good.
    unsafe fn take<T: BwListEntry>(list: LinkedList<T>) -> *mut T {
        unsafe {
            let allocation = list.alloc().unwrap();
            let record = allocation.value();
            std::mem::forget(allocation);
            record
        }
    }

    unsafe fn list_records<T: BwListEntry>(list: LinkedList<T>) -> Vec<*mut T> {
        unsafe {
            let mut out = Vec::new();
            let mut record = *list.start;
            while !record.is_null() {
                out.push(record);
                record = *T::next(record);
            }
            out
        }
    }

    #[test]
    fn rebuild_links_every_record_in_order() {
        let mut sprites = fake_records::<scr::Sprite>(4, 3);
        let records = PrivateRecords::at(sprites.as_mut_ptr(), 4, 3);
        unsafe {
            records.rebuild(|sprite, i| (*sprite).index = (5 + i) as u16);
            let list = list_records(records.free_list());
            let expected: Vec<_> = (5..8).map(|i| &raw mut sprites[i]).collect();
            assert_eq!(list, expected);
            assert_eq!(*records.free_list().end, &raw mut sprites[7]);
            assert_eq!(sprites[4].prev as usize, list[0] as usize, "heads' first");
            assert_eq!(sprites[4].next as usize, list[2] as usize, "heads' last");
            assert!(sprites[5].prev.is_null() && sprites[7].next.is_null());
            assert_eq!(
                [sprites[5].index, sprites[6].index, sprites[7].index],
                [5, 6, 7]
            );
            assert_eq!(records.checked_free_count("Test").unwrap(), 3);
        }
    }

    #[test]
    fn private_region_excludes_shared_and_reserved_records() {
        let mut images = fake_records::<bw::Image>(4, 3);
        let records = PrivateRecords::at(images.as_mut_ptr(), 4, 3);
        for (i, image) in images.iter().enumerate() {
            // The four shared records and the reserved one aren't private.
            assert_eq!(records.contains(image), i >= 5, "{i}");
        }
        let misaligned = (&raw const images[5] as usize + 8) as *const bw::Image;
        assert!(!records.contains(misaligned));
        assert!(!records.contains(images.as_ptr().wrapping_add(8)));
        assert_eq!(records.records().count(), 3);
    }

    #[test]
    fn windows_swap_heads_once_and_restore_them() {
        let mut sprites = fake_records::<scr::Sprite>(2, 2);
        let mut images = fake_records::<bw::Image>(2, 2);
        let pools = PrivatePools {
            sprites: PrivateRecords::at(sprites.as_mut_ptr(), 2, 2),
            images: PrivateRecords::at(images.as_mut_ptr(), 2, 2),
        };
        let shared_sprite = &raw mut sprites[0];
        let shared_image = &raw mut images[1];
        let mut globals = FakeGlobals {
            sprites: [shared_sprite, shared_sprite],
            images: [shared_image, shared_image],
        };
        let lists = globals.lists();
        let pool = ClientSpritePool::new(ClientSpritePoolAnalysis {
            sprites: None,
            images: None,
            first_pylon: None,
            sprite_pool_init: None,
            resize_sprite_pool: None,
            resize_image_pool: None,
            duplicate_sprite: None,
            destroy_sprite: None,
            add_pylon_aura: None,
            show_pylon_auras: None,
            refresh_pylon_aura_visibility: None,
        });
        unsafe {
            pools.sprites.rebuild(|_, _| ());
            pools.images.rebuild(|_, _| ());
            let outer = pool.open_window(lists, pools);
            assert_eq!(*lists.sprites.start, &raw mut sprites[3]);
            assert_eq!(*lists.images.end, &raw mut images[4]);
            // Code in the window allocates through the globals.
            let taken = take(lists.sprites);
            {
                let inner = pool.open_window(lists, pools);
                assert!(inner.stashed.is_none());
                assert_eq!(*lists.sprites.start, &raw mut sprites[4]);
                take(lists.images);
                drop(inner);
            }
            // Closing the inner window leaves the private lists in the globals.
            assert_eq!(*lists.sprites.start, &raw mut sprites[4]);
            drop(outer);
            assert_eq!(globals.sprites, [shared_sprite, shared_sprite]);
            assert_eq!(globals.images, [shared_image, shared_image]);
            assert_eq!(pool.window_depth.load(Ordering::Relaxed), 0);
            // The allocations are gone from the private lists for good.
            assert_eq!(
                list_records(pools.sprites.free_list()),
                [&raw mut sprites[4]]
            );
            assert_eq!(list_records(pools.images.free_list()), [&raw mut images[4]]);
            // And a free in a later window returns the record there.
            let window = pool.open_window(globals.lists(), pools);
            globals.lists().sprites.add(taken);
            drop(window);
            assert_eq!(
                list_records(pools.sprites.free_list()),
                [&raw mut sprites[3], &raw mut sprites[4]]
            );
            assert!(!pools.images.is_exhausted());
            // Taking the last image leaves the private list empty once the window has closed.
            let window = pool.open_window(globals.lists(), pools);
            take(globals.lists().images);
            drop(window);
            assert!(pools.images.is_exhausted());
        }
    }

    #[cfg(debug_assertions)]
    #[test]
    fn audit_counts_free_and_used_records() {
        let mut sprites = fake_records::<scr::Sprite>(2, 3);
        let mut images = fake_records::<bw::Image>(2, 3);
        let pools = PrivatePools {
            sprites: PrivateRecords::at(sprites.as_mut_ptr(), 2, 3),
            images: PrivateRecords::at(images.as_mut_ptr(), 2, 3),
        };
        let mut globals = FakeGlobals {
            sprites: [null_mut(); 2],
            images: [null_mut(); 2],
        };
        let lists = globals.lists();
        let shared = |sprites: &mut Vec<scr::Sprite>, images: &mut Vec<bw::Image>| {
            (
                SharedRecords {
                    data: sprites.as_mut_ptr(),
                    length: 2,
                },
                SharedRecords {
                    data: images.as_mut_ptr(),
                    length: 2,
                },
            )
        };
        unsafe {
            lists.sprites.add(&raw mut sprites[1]);
            lists.images.add(&raw mut images[0]);
            pools.sprites.rebuild(|_, _| ());
            pools.images.rebuild(|_, _| ());
            // A fog sprite with two images.
            let fog = take(pools.sprites.free_list());
            for _ in 0..2 {
                let image = take(pools.images.free_list());
                let image_list = LinkedList {
                    start: &raw mut (*fog).first_image,
                    end: &raw mut (*fog).last_image,
                };
                image_list.add(image);
            }
            let aura = &raw mut sprites[0];
            let (shared_sprites, shared_images) = shared(&mut sprites, &mut images);
            let used = audit(
                lists,
                shared_sprites,
                shared_images,
                pools,
                [
                    (fog, SpriteOwner::FogSprite),
                    (aura, SpriteOwner::PylonAura),
                ]
                .into_iter(),
            )
            .unwrap();
            assert_eq!((used.sprites, used.images), (1, 2));

            // An image from another pool (a selection circle) on a private sprite isn't counted.
            let mut circle: bw::Image = std::mem::zeroed();
            let fog_images = LinkedList {
                start: &raw mut (*fog).first_image,
                end: &raw mut (*fog).last_image,
            };
            fog_images.add(&raw mut circle);
            let (shared_sprites, shared_images) = shared(&mut sprites, &mut images);
            let used = audit(
                lists,
                shared_sprites,
                shared_images,
                pools,
                std::iter::once((fog, SpriteOwner::FogSprite)),
            )
            .unwrap();
            assert_eq!((used.sprites, used.images), (1, 2));
            fog_images.remove(&raw mut circle);

            // A shared image on a private sprite is a mix-up.
            let shared_image = &raw mut images[1];
            fog_images.add(shared_image);
            let (shared_sprites, shared_images) = shared(&mut sprites, &mut images);
            let error = audit(
                lists,
                shared_sprites,
                shared_images,
                pools,
                std::iter::once((fog, SpriteOwner::FogSprite)),
            )
            .err()
            .unwrap();
            assert!(error.contains("is a shared one"), "{error}");
            fog_images.remove(shared_image);

            // A private record that is neither free nor used is a leak.
            let (shared_sprites, shared_images) = shared(&mut sprites, &mut images);
            let error = audit(
                lists,
                shared_sprites,
                shared_images,
                pools,
                std::iter::empty(),
            )
            .err()
            .unwrap();
            assert!(
                error.starts_with("Private sprites: 2 free and 0 in use of 3"),
                "{error}"
            );

            // A private record on the shared list, named in the error.
            let leaked = take(pools.sprites.free_list());
            lists.sprites.add(leaked);
            let (shared_sprites, shared_images) = shared(&mut sprites, &mut images);
            let error = audit(
                lists,
                shared_sprites,
                shared_images,
                pools,
                std::iter::once((fog, SpriteOwner::FogSprite)),
            )
            .err()
            .unwrap();
            assert!(error.starts_with("Shared sprite free list"), "{error}");
            assert!(error.contains(&format!("{leaked:p}")), "{error}");
            lists.sprites.remove(leaked);

            // A fog sprite on a shared record.
            let shared_fog = &raw mut sprites[1];
            lists.sprites.remove(shared_fog);
            pools.sprites.free_list().add(leaked);
            let (shared_sprites, shared_images) = shared(&mut sprites, &mut images);
            let error = audit(
                lists,
                shared_sprites,
                shared_images,
                pools,
                [
                    (fog, SpriteOwner::FogSprite),
                    (shared_fog, SpriteOwner::FogSprite),
                ]
                .into_iter(),
            )
            .err()
            .unwrap();
            assert!(error.starts_with("Fog sprite"), "{error}");
        }
    }

    #[cfg(debug_assertions)]
    #[test]
    fn pool_size_override_parses_and_caps() {
        assert_eq!(parse_pool_size("10, 20"), Some((10, 20)));
        assert_eq!(
            parse_pool_size("99999,99999"),
            Some((PRIVATE_SPRITES, PRIVATE_IMAGES))
        );
        assert_eq!(parse_pool_size("10"), None);
        assert_eq!(parse_pool_size("a,1"), None);
    }

    #[cfg(debug_assertions)]
    #[test]
    fn aura_calls_parse() {
        assert_eq!(
            parse_aura_calls("show:650"),
            Some(vec![(AuraCall::Show, 650)])
        );
        assert_eq!(
            parse_aura_calls("refresh: 12,show:40"),
            Some(vec![(AuraCall::Refresh, 12), (AuraCall::Show, 40)])
        );
        assert_eq!(parse_aura_calls("hide:12"), None);
        assert_eq!(parse_aura_calls("show:1,show"), None);
    }

    #[test]
    fn private_sprite_indices_are_past_every_shared_one() {
        assert!(!is_private_sprite_index(SPRITE_TAIL_START - 1));
        assert!(!is_private_sprite_index(SPRITE_TAIL_START));
        assert!(is_private_sprite_index(SPRITE_TAIL_START + 1));
        assert!(is_private_sprite_index(SPRITE_POOL_CAPACITY - 1));
        assert!(!is_private_sprite_index(SPRITE_POOL_CAPACITY));
    }
}
